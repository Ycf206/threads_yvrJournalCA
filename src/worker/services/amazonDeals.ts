import type { AmazonDeal, AmazonDealFeedKey } from "../../shared/types";
import { writeLog } from "../lib/logger";
import { upsertSettingsBatch } from "../lib/settings";
import { getVancouverDateString } from "../lib/time";
import { decodeHtmlEntities } from "./crawler";

export interface AmazonDealFeedConfig {
  key: AmazonDealFeedKey;
  label: string;
  url: string;
  /** Per-feed automatic refresh interval in minutes (manual sync refreshes all 3 feeds). */
  syncIntervalMinutes: number;
  /** system_settings key tracking this feed's last successful sync timestamp. */
  syncSettingKey: string;
  /**
   * When true, strictly keeps only items whose <pubDate> falls on today's Vancouver date.
   * When false (used for CamelCamelCamel's `t=daily` chart whose pubDate reflects when the drop began),
   * keeps all items currently listed on today's daily chart and clears yesterday's rows on date rollover.
   */
  strictTodayPubDate: boolean;
}

export const AMAZON_DEAL_FEEDS: readonly AmazonDealFeedConfig[] = [
  {
    key: "popular",
    label: "熱門商品",
    url: "https://ca.camelcamelcamel.com/popular.xml?deal=0",
    syncIntervalMinutes: 60,
    syncSettingKey: "amazon_deals_sync_at_popular",
    strictTodayPubDate: true,
  },
  {
    key: "recent",
    label: "即時降價",
    url: "https://ca.camelcamelcamel.com/top_drops/feed?t=recent",
    syncIntervalMinutes: 10,
    syncSettingKey: "amazon_deals_sync_at_recent",
    strictTodayPubDate: true,
  },
  {
    key: "daily",
    label: "每日降價",
    url: "https://ca.camelcamelcamel.com/top_drops/feed?t=daily",
    syncIntervalMinutes: 360,
    syncSettingKey: "amazon_deals_sync_at_daily",
    strictTodayPubDate: false,
  },
];

export const AMAZON_DEALS_SYNC_INTERVAL_MS = 10 * 60 * 1000; // Fastest feed cadence (recent = 10 min)
const FEED_DUE_GRACE_MS = 60 * 1000; // 60s grace so aligned 10-min Cron ticks never miss due feeds

export function isAmazonFeedDue(
  lastSyncedAt: string | null | undefined,
  intervalMinutes: number,
  nowMs: number = Date.now()
): boolean {
  if (!lastSyncedAt) return true;
  const parsed = Date.parse(lastSyncedAt);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed + FEED_DUE_GRACE_MS >= intervalMinutes * 60_000;
}
const CAMEL_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function extractXmlTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = block.match(re);
  if (!match) return "";
  return match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1").trim();
}

function stripTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function parseCamelPubDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Normalize North American timezone abbreviations so V8 & Workers Date.parse always resolve accurately
  const normalized = trimmed
    .replace(/\bPST\b/i, "-0800")
    .replace(/\bPDT\b/i, "-0700")
    .replace(/\bEST\b/i, "-0500")
    .replace(/\bEDT\b/i, "-0400")
    .replace(/\bUTC\b/i, "+0000")
    .replace(/\bGMT\b/i, "+0000");
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function extractAsinFromCamelUrl(url: string): string | null {
  const match = url.match(/\/product\/([A-Z0-9]{10})(?:[/?#]|$)/i);
  return match?.[1] ? match[1].toUpperCase() : null;
}

function parseDollarNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) && val > 0 ? val : null;
}

export interface ParsedCamelDeal {
  feedKey: AmazonDealFeedKey;
  guid: string;
  asin: string | null;
  title: string;
  priceSummary: string;
  discountPct: number | null;
  currentPrice: string | null;
  originalPrice: string | null;
  dealBadge: string | null;
  camelUrl: string;
  amazonUrl: string | null;
  pubDate: string;
  pubDateVancouver: string;
}

/**
 * Parses a CamelCamelCamel CA RSS 2.0 feed (`popular.xml?deal=0`, `top_drops/feed?t=recent`, `t=daily`).
 * - Extracts clean product title, ASIN, direct Amazon.ca URL, current/original prices, and discount %.
 * - Applies today-only pubDate filtering when `strictTodayPubDate` is true.
 * - Always returns items sorted newest -> oldest (`pubDate` DESC).
 */
export function parseCamelRssXml(
  xml: string,
  feedKey: AmazonDealFeedKey,
  options?: { todayDate?: string; strictTodayPubDate?: boolean; maxItems?: number }
): ParsedCamelDeal[] {
  const todayDate = options?.todayDate ?? getVancouverDateString();
  const strictToday =
    options?.strictTodayPubDate ??
    (AMAZON_DEAL_FEEDS.find((f) => f.key === feedKey)?.strictTodayPubDate ?? true);
  const maxItems = Math.max(1, Math.min(100, options?.maxItems ?? 50));

  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const parsed: ParsedCamelDeal[] = [];
  const seenGuids = new Set<string>();

  for (const block of itemMatches) {
    const rawTitle = decodeHtmlEntities(extractXmlTag(block, "title")).replace(/\s+/g, " ").trim();
    const link = decodeHtmlEntities(extractXmlTag(block, "link")).trim();
    const rawDesc = decodeHtmlEntities(extractXmlTag(block, "description"));
    const rawPubDate = extractXmlTag(block, "pubDate");
    const rawGuid = extractXmlTag(block, "guid").trim();

    if (!rawTitle || !link) continue;

    const pubDateIso = parseCamelPubDate(rawPubDate);
    if (!pubDateIso) continue;
    const pubDateVancouver = getVancouverDateString(new Date(pubDateIso));

    if (strictToday && pubDateVancouver !== todayDate) {
      continue;
    }

    const asin = extractAsinFromCamelUrl(link);
    const amazonUrl = asin ? `https://www.amazon.ca/dp/${asin}` : null;
    const guid = rawGuid || asin || link;
    if (seenGuids.has(guid)) continue;
    seenGuids.add(guid);

    let title = rawTitle;
    let discountPct: number | null = null;
    let currentPrice: string | null = null;
    let originalPrice: string | null = null;
    let dealBadge: string | null = null;
    let priceSummary = "";

    // Top Drops format: "Product Name - down 24.72% ($130.99) to $399.00 from $529.99"
    const dropMatch = rawTitle.match(
      /^(.+?)\s*-\s*down\s+([\d.]+)%\s*\(\$([\d,.]+)\)\s*to\s*\$([\d,.]+)\s*from\s*\$([\d,.]+)\s*$/i
    );
    if (dropMatch) {
      title = dropMatch[1].trim();
      const pctNum = Number.parseFloat(dropMatch[2]);
      discountPct = Number.isFinite(pctNum) ? Math.round(pctNum * 10) / 10 : null;
      const savedDollar = `$${dropMatch[3]}`;
      currentPrice = `$${dropMatch[4]}`;
      originalPrice = `$${dropMatch[5]}`;
      priceSummary = `現價 ${currentPrice}（原價 ${originalPrice}，減 ${dropMatch[2]}% / 省 ${savedDollar}）`;
    } else {
      // Popular Products description format:
      // "Current Price: $89.94 - Best Price / List Price: $136.89 / Avg. Price: $122.22"
      const descText = stripTags(rawDesc);
      const curMatch = descText.match(
        /Current Price:\s*(\$[\d,.]+)(?:\s*-\s*(Best Price|Good Deal))?/i
      );
      const listMatch = descText.match(/List Price:\s*(\$[\d,.]+)/i);
      const avgMatch = descText.match(/Avg\.?\s*Price:\s*(\$[\d,.]+)/i);

      if (curMatch?.[1]) {
        currentPrice = curMatch[1];
      }
      if (curMatch?.[2]) {
        dealBadge = curMatch[2];
      }

      const curNum = parseDollarNumber(currentPrice);
      const listNum = parseDollarNumber(listMatch?.[1]);
      const avgNum = parseDollarNumber(avgMatch?.[1]);

      if (listNum && (!curNum || listNum > curNum)) {
        originalPrice = listMatch![1];
      } else if (avgNum && (!curNum || avgNum > curNum)) {
        originalPrice = avgMatch![1];
      }

      const origNum = parseDollarNumber(originalPrice);
      if (curNum && origNum && origNum > curNum) {
        const pct = ((origNum - curNum) / origNum) * 100;
        if (pct >= 1 && pct < 99) {
          discountPct = Math.round(pct * 10) / 10;
        }
      }

      const summaryBits: string[] = [];
      if (currentPrice) {
        summaryBits.push(`現價 ${currentPrice}${dealBadge ? ` (${dealBadge})` : ""}`);
      }
      if (listNum && listMatch?.[1]) {
        summaryBits.push(`定價 ${listMatch[1]}`);
      }
      if (avgNum && avgMatch?.[1]) {
        summaryBits.push(`歷史均價 ${avgMatch[1]}`);
      }
      if (discountPct && discountPct > 0) {
        summaryBits.push(`約省 ${discountPct}%`);
      }
      priceSummary = summaryBits.join("｜");
    }

    parsed.push({
      feedKey,
      guid,
      asin,
      title: title.slice(0, 500),
      priceSummary: priceSummary.slice(0, 300),
      discountPct,
      currentPrice,
      originalPrice,
      dealBadge,
      camelUrl: link,
      amazonUrl,
      pubDate: pubDateIso,
      pubDateVancouver,
    });
  }

  // Fixed newest -> oldest order
  parsed.sort((a, b) => Date.parse(b.pubDate) - Date.parse(a.pubDate));
  return parsed.slice(0, maxItems);
}

export interface AmazonProductPageDetails {
  asin: string;
  url: string;
  fullTitle: string | null;
  currentPrice: string | null;
  originalPrice: string | null;
  bullets: string[];
  blockedByBotCheck?: boolean;
  httpStatus?: number;
  failureReason?: string;
}

function isAmazonBotCheckHtml(html: string): boolean {
  // If real productTitle is already present, this is a genuine product page (not a CAPTCHA interstitial)
  if (/<span[^>]*\bid=["']productTitle["']/i.test(html)) return false;
  const headSlice = html.slice(0, 35_000);
  return (
    /<form[^>]*validateCaptcha/i.test(headSlice) ||
    /Type the characters you see in this image/i.test(headSlice) ||
    /Click the button below to continue shopping/i.test(headSlice) ||
    /api-services-support@amazon\.com/i.test(headSlice) ||
    /<title>\s*(?:Robot Check|Sorry!\s*Something went wrong!?|503\b[^<]*)\s*<\/title>/i.test(headSlice)
  );
}

function normalizeAmazonPrice(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = raw.replace(/\s+/g, "").match(/(?:CA|CDN)?\$?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\d+(?:\.\d{2})?)/i);
  if (!match?.[1]) return null;
  const numeric = Number.parseFloat(match[1].replace(/,/g, ""));
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 100_000) return null;
  const formatted = numeric >= 1000
    ? numeric.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : numeric.toFixed(2);
  return `$${formatted}`;
}

function cleanAmazonMetaTitle(raw: string): string {
  return decodeHtmlEntities(raw)
    .replace(/\s+/g, " ")
    .replace(/^Amazon\.ca\s*[:|\-–—]\s*/i, "")
    .replace(/\s*[:|\-–—]\s*Amazon\.ca\b.*$/i, "")
    .trim();
}

function isUsableAmazonTitle(title: string | null | undefined): boolean {
  if (!title) return false;
  const clean = title.trim();
  if (clean.length < 4) return false;
  if (/^(?:amazon\.ca|page not found|sorry|503|robot check|sign in)/i.test(clean)) {
    return false;
  }
  return true;
}

function extractBalancedDivById(html: string, id: string, maxChars = 40_000): string | null {
  const startRe = new RegExp(`<div\\b[^>]*\\bid=["']${id}["'][^>]*>`, "i");
  const startMatch = startRe.exec(html);
  if (!startMatch) return null;
  const startIdx = startMatch.index;
  const slice = html.slice(startIdx, startIdx + maxChars);

  let depth = 0;
  const tagRe = /<\/?div\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(slice)) !== null) {
    if (m[0].startsWith("</")) {
      depth--;
      if (depth <= 0) {
        return slice.slice(0, m.index + m[0].length);
      }
    } else if (!m[0].endsWith("/>")) {
      depth++;
    }
  }
  return slice;
}

function extractListBulletsFromBlock(block: string): string[] {
  const bullets: string[] = [];
  const seen = new Set<string>();
  const liMatches = block.match(/<li\b[^>]*>[\s\S]*?<\/li>/gi) ?? [];

  for (const li of liMatches) {
    if (
      /replacementPartsFitmentBullet|aok-hidden|a-hidden|see-more-details/i.test(li) ||
      /display\s*:\s*none/i.test(li)
    ) {
      continue;
    }
    const innerSpan = li.match(/<span[^>]*class=["'][^"']*a-list-item[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const rawText = stripTags(innerSpan?.[1] ?? li)
      .replace(/^[•·\-–—▪▫]\s*/, "")
      .trim();
    if (rawText.length < 6) continue;
    if (
      /^(?:make sure this fits|see more product details|report an issue|brief content visible|full content visible)/i.test(
        rawText
      )
    ) {
      continue;
    }
    const dedupeKey = rawText.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    bullets.push(rawText.slice(0, 260));
    if (bullets.length >= 8) break;
  }
  return bullets;
}

/**
 * Extracts full product title, live Amazon.ca price (and list price when present), and key feature
 * highlights from an Amazon.ca product page HTML response — explicitly omitting product images.
 * Rejects anti-bot / CAPTCHA pages safely without bypassing or retrying challenges.
 */
export function extractAmazonProductFromHtml(
  html: string,
  asin: string,
  url: string
): AmazonProductPageDetails {
  const empty: AmazonProductPageDetails = {
    asin,
    url,
    fullTitle: null,
    currentPrice: null,
    originalPrice: null,
    bullets: [],
  };

  if (!html) {
    return { ...empty, failureReason: "empty_html" };
  }
  if (isAmazonBotCheckHtml(html)) {
    return { ...empty, blockedByBotCheck: true, failureReason: "bot_check" };
  }
  if (html.length < 200) {
    return { ...empty, failureReason: "empty_html" };
  }

  // 1. Full Product Title: prefer #productTitle -> #title -> <meta name="title"> -> <title>
  let fullTitle: string | null = null;
  const prodTitleMatch = html.match(
    /<span[^>]*\bid=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i
  );
  if (prodTitleMatch?.[1]) {
    const candidate = stripTags(prodTitleMatch[1]);
    if (isUsableAmazonTitle(candidate)) fullTitle = candidate;
  }
  if (!fullTitle) {
    const h1Match = html.match(/<h1[^>]*\bid=["']title["'][^>]*>([\s\S]*?)<\/h1>/i);
    if (h1Match?.[1]) {
      const candidate = stripTags(h1Match[1]);
      if (isUsableAmazonTitle(candidate)) fullTitle = candidate;
    }
  }
  if (!fullTitle) {
    const metaTitleMatch =
      html.match(/<meta[^>]*\bname=["']title["'][^>]*\bcontent=["']([^"']+)["']/i) ??
      html.match(/<meta[^>]*\bcontent=["']([^"']+)["'][^>]*\bname=["']title["']/i);
    if (metaTitleMatch?.[1]) {
      const candidate = cleanAmazonMetaTitle(metaTitleMatch[1]);
      if (isUsableAmazonTitle(candidate)) fullTitle = candidate;
    }
  }
  if (!fullTitle) {
    const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTagMatch?.[1]) {
      const candidate = cleanAmazonMetaTitle(titleTagMatch[1]);
      if (isUsableAmazonTitle(candidate)) fullTitle = candidate;
    }
  }

  // 2. Live Price & Original/List Price from primary buy-box containers
  let currentPrice: string | null = null;
  let originalPrice: string | null = null;

  const corePriceBlock =
    extractBalancedDivById(html, "corePriceDisplay_desktop_feature_div", 20_000) ??
    extractBalancedDivById(html, "corePrice_feature_div", 20_000) ??
    extractBalancedDivById(html, "corePrice_desktop", 20_000) ??
    extractBalancedDivById(html, "apex_desktop", 25_000);

  if (corePriceBlock) {
    // 2a. Explicit priceToPay block (whole + fraction or a-offscreen)
    const priceToPayMatch = corePriceBlock.match(
      /class=["'][^"']*priceToPay[^"']*["'][^>]*>([\s\S]{0,600}?)<\/span>\s*(?:<\/span>)?/i
    );
    if (priceToPayMatch?.[1]) {
      const wholeMatch = priceToPayMatch[1].match(
        /class=["'][^"']*a-price-whole[^"']*["'][^>]*>\s*([\d,]+)/i
      );
      const fracMatch = priceToPayMatch[1].match(
        /class=["'][^"']*a-price-fraction[^"']*["'][^>]*>\s*(\d{2})/i
      );
      if (wholeMatch?.[1]) {
        currentPrice = normalizeAmazonPrice(
          `${wholeMatch[1]}.${fracMatch?.[1] ?? "00"}`
        );
      } else {
        const offMatch = priceToPayMatch[1].match(
          /class=["'][^"']*a-offscreen[^"']*["'][^>]*>\s*([^<]+)</i
        );
        if (offMatch?.[1]) currentPrice = normalizeAmazonPrice(offMatch[1]);
      }
    }

    // 2b. First non-strikethrough a-price > a-offscreen inside corePriceBlock
    if (!currentPrice) {
      const priceSpanMatches =
        corePriceBlock.match(
          /<span[^>]*class=["'][^"']*a-price(?![^"']*a-text-price)[^"']*["'][^>]*>[\s\S]{0,400}?<span[^>]*class=["'][^"']*a-offscreen[^"']*["'][^>]*>\s*([^<]+)</gi
        ) ?? [];
      for (const span of priceSpanMatches) {
        if (/data-a-strike=["']true["']/i.test(span)) continue;
        const off = span.match(/class=["'][^"']*a-offscreen[^"']*["'][^>]*>\s*([^<]+)</i);
        const norm = normalizeAmazonPrice(off?.[1]);
        if (norm) {
          currentPrice = norm;
          break;
        }
      }
    }

    // 2c. Basis / List strikethrough price inside corePriceBlock
    const basisMatch =
      corePriceBlock.match(
        /(?:basisPrice|data-a-strike=["']true["'])[\s\S]{0,400}?class=["'][^"']*a-offscreen[^"']*["'][^>]*>\s*([^<]+)</i
      ) ??
      corePriceBlock.match(
        /class=["'][^"']*a-text-price[^"']*["'][^>]*>[\s\S]{0,300}?class=["'][^"']*a-offscreen[^"']*["'][^>]*>\s*([^<]+)</i
      );
    if (basisMatch?.[1]) {
      originalPrice = normalizeAmazonPrice(basisMatch[1]);
    }
  }

  // 2d. Fallbacks: hidden twister-plus price input, buybox JSON, legacy price IDs
  if (!currentPrice) {
    const twisterPriceMatch =
      html.match(/id=["']twister-plus-price-data-price["'][^>]*value=["']([\d,.]+)["']/i) ??
      html.match(/value=["']([\d,.]+)["'][^>]*id=["']twister-plus-price-data-price["']/i);
    if (twisterPriceMatch?.[1]) {
      currentPrice = normalizeAmazonPrice(twisterPriceMatch[1]);
    }
  }
  if (!currentPrice) {
    const jsonPriceMatch = html.match(
      /"desktop_buybox_group_1"\s*:\s*\[\s*\{[\s\S]{0,400}?"priceAmount"\s*:\s*([\d.]+)/i
    );
    if (jsonPriceMatch?.[1]) {
      currentPrice = normalizeAmazonPrice(jsonPriceMatch[1]);
    }
  }
  if (!currentPrice) {
    const legacyMatch = html.match(
      /id=["'](?:priceblock_dealprice|priceblock_ourprice|price_inside_buybox|newBuyBoxPrice)["'][^>]*>\s*([^<]+)</i
    );
    if (legacyMatch?.[1]) {
      currentPrice = normalizeAmazonPrice(legacyMatch[1]);
    }
  }

  // Only keep originalPrice when strictly greater than currentPrice
  const curNum = parseDollarNumber(currentPrice);
  const origNum = parseDollarNumber(originalPrice);
  if (curNum && origNum && origNum <= curNum) {
    originalPrice = null;
  }

  // 3. Key Feature Highlights (About this item / #feature-bullets -> #productFactsDesktopExpander -> #productDescription -> #bookDescription)
  let bullets: string[] = [];
  const featureBulletsBlock = extractBalancedDivById(html, "feature-bullets", 30_000);
  if (featureBulletsBlock) {
    bullets = extractListBulletsFromBlock(featureBulletsBlock);
  }

  if (bullets.length === 0) {
    const factsBlock =
      extractBalancedDivById(html, "productFactsDesktopExpander", 30_000) ??
      extractBalancedDivById(html, "productFactsDesktop_feature_div", 30_000);
    if (factsBlock) {
      bullets = extractListBulletsFromBlock(factsBlock);
    }
  }

  if (bullets.length === 0) {
    const descBlock =
      extractBalancedDivById(html, "productDescription", 20_000) ??
      extractBalancedDivById(html, "bookDescription_feature_div", 20_000);
    if (descBlock) {
      const cleanedDesc = stripTags(descBlock)
        .replace(/^Product\s+description\s*/i, "")
        .replace(/\s*Read\s+more\s*$/i, "")
        .trim();
      if (cleanedDesc.length >= 20) {
        bullets = [cleanedDesc.slice(0, 600)];
      }
    }
  }

  return {
    asin,
    url,
    fullTitle: fullTitle ? fullTitle.slice(0, 500) : null,
    currentPrice,
    originalPrice,
    bullets,
    ...(!fullTitle && !currentPrice && bullets.length === 0
      ? { failureReason: "parse_empty" }
      : {}),
  };
}

/**
 * Composes clean, Gemini-ready product info text combining live Amazon.ca price (+ original price/discount)
 * and extracted product feature highlights.
 */
export function buildEnrichedAmazonProductInfo(params: {
  fallbackPriceSummary?: string | null;
  fallbackOriginalPrice?: string | null;
  pageCurrentPrice?: string | null;
  pageOriginalPrice?: string | null;
  bullets: string[];
}): string {
  const sections: string[] = [];
  const pageCurrent = params.pageCurrentPrice?.trim() || null;
  const effectiveOriginal =
    params.pageOriginalPrice?.trim() || params.fallbackOriginalPrice?.trim() || null;

  if (pageCurrent) {
    const curNum = parseDollarNumber(pageCurrent);
    const origNum = parseDollarNumber(effectiveOriginal);
    if (curNum && origNum && origNum > curNum) {
      const pct = Math.round(((origNum - curNum) / origNum) * 100);
      const saved = (origNum - curNum).toFixed(2);
      const discountPart = pct >= 1 && pct < 99 ? `，減 ${pct}% / 省 $${saved}` : "";
      sections.push(`現價 ${pageCurrent}（原價 ${effectiveOriginal}${discountPart}）`);
    } else {
      sections.push(`現價 ${pageCurrent}`);
    }
  } else if (params.fallbackPriceSummary?.trim()) {
    sections.push(params.fallbackPriceSummary.trim());
  }

  const cleanBullets = params.bullets.map((b) => b.trim()).filter(Boolean).slice(0, 8);
  if (cleanBullets.length > 0) {
    const formattedBullets = cleanBullets.map((b) => `- ${b}`).join("\n");
    sections.push(`商品重點介紹：\n${formattedBullets}`);
  }

  return sections.join("\n\n").slice(0, 2200);
}

/**
 * Fetches a single Amazon.ca product page on demand (when user clicks Generate on a deal)
 * to recover the full untruncated title, live webpage price, and feature highlights (no images).
 * Fails gracefully without retrying or bypassing any anti-bot / CAPTCHA gates.
 */
export async function fetchAmazonCaProductDetails(
  asin: string,
  timeoutMs = 7_000
): Promise<AmazonProductPageDetails> {
  const normalizedAsin = asin.trim().toUpperCase();
  const url = `https://www.amazon.ca/dp/${encodeURIComponent(normalizedAsin)}`;
  const empty: AmazonProductPageDetails = {
    asin: normalizedAsin,
    url,
    fullTitle: null,
    currentPrice: null,
    originalPrice: null,
    bullets: [],
  };

  if (!/^[A-Z0-9]{10}$/.test(normalizedAsin)) return empty;

  try {
    const resp = await fetch(url, {
      headers: {
        "User-Agent": CAMEL_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-CA,en;q=0.9",
        "Cache-Control": "no-cache",
      },
      redirect: "follow",
      cf: { cacheTtl: 0, cacheEverything: false },
      signal: AbortSignal.timeout(timeoutMs),
    } as RequestInit);

    if (!resp.ok) {
      return {
        ...empty,
        httpStatus: resp.status,
        blockedByBotCheck: resp.status === 403 || resp.status === 429 || resp.status === 503,
        failureReason: `http_${resp.status}`,
      };
    }

    // Cap read to ~650 KB so huge Amazon pages never exceed Workers Free Tier CPU/memory limits
    let html = "";
    if (resp.body) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: false });
      const MAX_BYTES = 650_000;
      let received = 0;
      try {
        while (received < MAX_BYTES) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            received += value.byteLength;
            html += decoder.decode(value, { stream: true });
            // Stop streaming early if Amazon returned a small CAPTCHA / interstitial page
            if (received >= 10_000 && isAmazonBotCheckHtml(html)) {
              break;
            }
            if (
              received >= 160_000 &&
              html.includes('id="productTitle"') &&
              (html.includes('id="feature-bullets"') ||
                html.includes('id="productFactsDesktopExpander"') ||
                html.includes('id="productDescription"')) &&
              html.includes("</div>")
            ) {
              // Read one extra ~25KB tail past the marker so the closing tags of feature-bullets are captured
              const markerPos = Math.max(
                html.indexOf('id="feature-bullets"'),
                html.indexOf('id="productFactsDesktopExpander"'),
                html.indexOf('id="productDescription"')
              );
              if (markerPos >= 0 && html.length - markerPos >= 25_000) {
                break;
              }
            }
          }
        }
        html += decoder.decode();
      } catch {
        // Keep whatever HTML was already streamed before timeout/abort so <head>/<productTitle> can still parse
      } finally {
        void reader.cancel().catch(() => undefined);
      }
    } else {
      html = (await resp.text()).slice(0, 650_000);
    }

    const parsed = extractAmazonProductFromHtml(html, normalizedAsin, url);
    return {
      ...parsed,
      httpStatus: resp.status,
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    return {
      ...empty,
      failureReason: isTimeout ? "timeout" : "network_error",
    };
  }
}

export interface AmazonDealsSyncResult {
  todayDate: string;
  syncedAt: string;
  prunedExpired: number;
  feeds: Record<
    AmazonDealFeedKey,
    {
      ok: boolean;
      fetched: number;
      inserted: number;
      skipped?: boolean;
      error?: string;
    }
  >;
}

/**
 * Syncs due CamelCamelCamel CA RSS feeds into `amazon_deals`:
 * - Per-feed smart cadence: `recent` every 10m, `popular` every 1h, `daily` every 6h
 *   (all 3 feeds sync immediately on manual refresh or Vancouver midnight rollover).
 * - Purges previous-day rows (`fetched_date < today` and non-today pubDates for strict feeds).
 * - Preserves `is_deleted = 1` and `status = 'published'` tombstones so removed/published items never reappear.
 * - Safe inside Cloudflare Workers Free Tier (1-3 parallel XML fetches = max 3 subrequests).
 */
export async function syncAmazonDeals(
  db: D1Database,
  options?: { now?: Date; manual?: boolean }
): Promise<AmazonDealsSyncResult> {
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const todayDate = getVancouverDateString(now);

  // 1. Read per-feed sync state & prune previous days' deals on date rollover
  const [metaBatch, pruneRes] = await db.batch([
    db.prepare(
      `SELECT key, value FROM system_settings
       WHERE key IN (
         'amazon_deals_last_sync_date',
         'amazon_deals_last_synced_at',
         'amazon_deals_sync_at_popular',
         'amazon_deals_sync_at_recent',
         'amazon_deals_sync_at_daily'
       )`
    ),
    db
      .prepare(
        `DELETE FROM amazon_deals
         WHERE fetched_date < ?
            OR (feed_key IN ('popular', 'recent') AND pub_date_vancouver < ?)`
      )
      .bind(todayDate, todayDate),
  ]);

  const metaMap = new Map(
    ((metaBatch.results as unknown as Array<{ key: string; value: string }>) ?? []).map((r) => [
      r.key,
      r.value,
    ])
  );
  const lastSyncDate = metaMap.get("amazon_deals_last_sync_date") ?? null;
  const isNewDay = lastSyncDate !== todayDate;
  const prunedExpired = Number(pruneRes.meta?.changes ?? 0);

  const dueFeeds = AMAZON_DEAL_FEEDS.filter(
    (feed) =>
      Boolean(options?.manual) ||
      isNewDay ||
      isAmazonFeedDue(metaMap.get(feed.syncSettingKey), feed.syncIntervalMinutes, nowMs)
  );

  const feedSummary: AmazonDealsSyncResult["feeds"] = {
    popular: { ok: true, fetched: 0, inserted: 0, skipped: true },
    recent: { ok: true, fetched: 0, inserted: 0, skipped: true },
    daily: { ok: true, fetched: 0, inserted: 0, skipped: true },
  };

  if (dueFeeds.length === 0) {
    return {
      todayDate,
      syncedAt: metaMap.get("amazon_deals_last_synced_at") ?? nowIso,
      prunedExpired,
      feeds: feedSummary,
    };
  }

  // 2. Fetch only due CamelCamelCamel RSS feeds in parallel (1-3 subrequests)
  const settled = await Promise.all(
    dueFeeds.map(async (feed) => {
      try {
        const resp = await fetch(feed.url, {
          headers: {
            "User-Agent": CAMEL_USER_AGENT,
            Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
            "Accept-Language": "en-CA,en;q=0.9",
            "Cache-Control": "no-cache",
            Pragma: "no-cache",
          },
          cf: { cacheTtl: 0, cacheEverything: false },
          signal: AbortSignal.timeout(10_000),
        } as RequestInit);

        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const xml = await resp.text();
        const items = parseCamelRssXml(xml, feed.key, {
          todayDate,
          strictTodayPubDate: feed.strictTodayPubDate,
          maxItems: 50,
        });
        return { feed, ok: true as const, items };
      } catch (err) {
        return {
          feed,
          ok: false as const,
          items: [] as ParsedCamelDeal[],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })
  );

  // 3. Check existing (feed_key, guid) & hidden/published ASINs for today so deleted/published items stay hidden
  const existingKeys = new Set<string>();
  const hiddenAsins = new Set<string>();
  const { results: existingRows } = await db
    .prepare(
      `SELECT feed_key, guid, asin, is_deleted, status
       FROM amazon_deals
       WHERE fetched_date = ?`
    )
    .bind(todayDate)
    .all<{
      feed_key: string;
      guid: string;
      asin: string | null;
      is_deleted: number;
      status: string;
    }>();

  for (const row of existingRows) {
    existingKeys.add(`${row.feed_key}|${row.guid}`);
    if ((row.is_deleted === 1 || row.status === "published") && row.asin) {
      hiddenAsins.add(row.asin.toUpperCase());
    }
  }

  const upsertStmt = db.prepare(
    `INSERT INTO amazon_deals (
      id, feed_key, guid, asin, title, price_summary, discount_pct,
      current_price, original_price, deal_badge, camel_url, amazon_url,
      pub_date, pub_date_vancouver, fetched_date, fetched_at, status, is_deleted
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)
    ON CONFLICT(feed_key, guid) DO UPDATE SET
      title = CASE
        WHEN excluded.title LIKE '%...%' AND amazon_deals.title NOT LIKE '%...%' AND LENGTH(amazon_deals.title) > LENGTH(excluded.title)
        THEN amazon_deals.title
        ELSE excluded.title
      END,
      price_summary = excluded.price_summary,
      discount_pct = excluded.discount_pct,
      current_price = excluded.current_price,
      original_price = excluded.original_price,
      deal_badge = excluded.deal_badge,
      camel_url = excluded.camel_url,
      amazon_url = COALESCE(excluded.amazon_url, amazon_deals.amazon_url),
      pub_date = excluded.pub_date,
      pub_date_vancouver = excluded.pub_date_vancouver,
      fetched_date = excluded.fetched_date,
      fetched_at = excluded.fetched_at`
  );

  const writeStmts: D1PreparedStatement[] = [];
  const settingUpdates: Array<[string, string]> = [
    ["amazon_deals_last_synced_at", nowIso],
    ["amazon_deals_last_sync_date", todayDate],
  ];
  let totalInserted = 0;

  for (const res of settled) {
    const k = res.feed.key;
    if (!res.ok) {
      feedSummary[k] = { ok: false, fetched: 0, inserted: 0, skipped: false, error: res.error };
      continue;
    }

    settingUpdates.push([res.feed.syncSettingKey, nowIso]);
    let insertedForFeed = 0;
    for (const item of res.items) {
      const compositeKey = `${item.feedKey}|${item.guid}`;
      const isNew = !existingKeys.has(compositeKey);
      const alreadyHiddenByAsin = Boolean(item.asin && hiddenAsins.has(item.asin.toUpperCase()));
      if (isNew && !alreadyHiddenByAsin) {
        insertedForFeed++;
        totalInserted++;
      }
      writeStmts.push(
        upsertStmt.bind(
          `amz_${item.feedKey}_${item.guid.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}`,
          item.feedKey,
          item.guid,
          item.asin,
          item.title,
          item.priceSummary,
          item.discountPct,
          item.currentPrice,
          item.originalPrice,
          item.dealBadge,
          item.camelUrl,
          item.amazonUrl,
          item.pubDate,
          item.pubDateVancouver,
          todayDate,
          nowIso,
          alreadyHiddenByAsin ? 1 : 0
        )
      );
    }

    feedSummary[k] = {
      ok: true,
      fetched: res.items.length,
      inserted: insertedForFeed,
      skipped: false,
    };
  }

  for (let i = 0; i < writeStmts.length; i += 40) {
    await db.batch(writeStmts.slice(i, i + 40));
  }

  await upsertSettingsBatch(db, settingUpdates);

  const errors = Object.entries(feedSummary)
    .filter(([, v]) => !v.ok)
    .map(([k, v]) => `${k}: ${v.error}`);

  if (options?.manual || totalInserted > 0 || errors.length > 0) {
    const syncedLabels = dueFeeds.map((f) => `${f.label} ${feedSummary[f.key].fetched}`).join("、");
    await writeLog(
      db,
      errors.length > 0 ? "warn" : "success",
      "amazon",
      `Amazon Deals RSS 同步完成（${todayDate}）：新增 ${totalInserted} 項（${syncedLabels}）${
        errors.length > 0 ? `；異常：${errors.join(" / ")}` : ""
      }`,
      {
        manual: Boolean(options?.manual),
        todayDate,
        prunedExpired,
        dueFeeds: dueFeeds.map((f) => f.key),
        feeds: feedSummary,
      }
    );
  }

  return {
    todayDate,
    syncedAt: nowIso,
    prunedExpired,
    feeds: feedSummary,
  };
}

export async function listTodayAmazonDeals(
  db: D1Database,
  options?: { now?: Date; search?: string }
): Promise<{
  popular: AmazonDeal[];
  recent: AmazonDeal[];
  daily: AmazonDeal[];
  todayDate: string;
}> {
  const todayDate = getVancouverDateString(options?.now ?? new Date());
  const search = options?.search?.trim() ?? "";

  const where: string[] = [
    "is_deleted = 0",
    "status != 'published'",
    "fetched_date = ?",
    "(feed_key = 'daily' OR pub_date_vancouver = ?)",
  ];
  const params: unknown[] = [todayDate, todayDate];

  if (search) {
    where.push("(title LIKE ? OR price_summary LIKE ? OR COALESCE(asin, '') LIKE ?)");
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const { results } = await db
    .prepare(
      `SELECT *
       FROM amazon_deals
       WHERE ${where.join(" AND ")}
       ORDER BY pub_date DESC, fetched_at DESC
       LIMIT 180`
    )
    .bind(...params)
    .all<AmazonDeal>();

  const popular: AmazonDeal[] = [];
  const recent: AmazonDeal[] = [];
  const daily: AmazonDeal[] = [];

  for (const row of results) {
    if (row.feed_key === "popular") popular.push(row);
    else if (row.feed_key === "recent") recent.push(row);
    else if (row.feed_key === "daily") daily.push(row);
  }

  return { popular, recent, daily, todayDate };
}
