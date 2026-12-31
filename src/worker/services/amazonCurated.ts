import type {
  AmazonCuratedDealItem,
  AmazonCuratedDealsResponse,
} from "../../shared/types";
import type { WorkerEnv } from "../types";
import { writeLog } from "../lib/logger";
import { getAmazonPublishCountsByAsin } from "./amazonHistory";

export const SOFARSOCHEAP_SOURCE_NAME = "SoFarSoCheap 精選情報";
export const SOFARSOCHEAP_PAGE_URL = "https://www.sofarsocheap.com/category/latest-deals";
const SOFARSOCHEAP_WP_API_URL =
  "https://www.sofarsocheap.com/wp-json/wp/v2/posts?categories=1554&per_page=30&_embed=wp:featuredmedia&_fields=id,date_gmt,link,title,content,categories,_links,_embedded";
const CURATED_CACHE_KEY = "sofarsocheap_amazon_v1";

const CURATED_CACHE_TTL_MS = 60 * 60 * 1000;
const CURATED_MANUAL_REFRESH_COOLDOWN_MS = 30 * 1000;
const CURATED_FETCH_TIMEOUT_MS = 15_000;

const CURATED_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Known SoFarSoCheap WordPress category IDs (omits generic "Amazon精選" / "最新情報")
const WP_CATEGORY_LABELS: Record<number, string> = {
  2: "Back to School",
  3: "Cyber Monday",
  4: "Boxing Week",
  6: "免費",
  7: "其他",
  8: "旅遊",
  9: "編輯推薦",
  10: "服裝",
  12: "遊戲",
  13: "電器",
  14: "電腦",
  15: "飲食",
  1556: "兒童嬰孩用品",
};

interface CuratedCacheRow {
  cache_key: string;
  payload_json: string;
  fetched_at: string;
  expires_at: string;
  last_error: string | null;
}

interface WpFeaturedMedia {
  source_url?: string;
  media_details?: {
    sizes?: {
      medium_large?: { source_url?: string };
      large?: { source_url?: string };
      medium?: { source_url?: string };
    };
  };
}

interface WpPostRaw {
  id?: number;
  date_gmt?: string;
  link?: string;
  title?: { rendered?: string };
  content?: { rendered?: string };
  categories?: number[];
  _embedded?: {
    "wp:featuredmedia"?: WpFeaturedMedia[];
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&ndash;/gi, "–")
    .replace(/&mdash;/gi, "—")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&rdquo;|&ldquo;/gi, '"');
}

function stripHtml(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/(?:p|li|div|h[1-6])>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

function roundCurrency(val: number): number {
  return Math.round(val * 100) / 100;
}

function formatPriceDisplay(val: number | null): string | null {
  if (val === null || !Number.isFinite(val) || val <= 0) return null;
  const r = roundCurrency(val);
  return Math.abs(r - Math.round(r)) < 1e-9 ? `$${Math.round(r)}` : `$${r.toFixed(2)}`;
}

function formatNumericInput(val: number | null): string | null {
  if (val === null || !Number.isFinite(val) || val <= 0) return null;
  const r = roundCurrency(val);
  return Math.abs(r - Math.round(r)) < 1e-9 ? String(Math.round(r)) : r.toFixed(2);
}

function parsePositiveNum(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/,/g, "").trim();
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) && n > 0 ? roundCurrency(n) : null;
}

export function buildCleanAmazonCaUrl(asin: string, partnerTag?: string | null): string {
  const cleanAsin = asin.trim().toUpperCase();
  const cleanTag = partnerTag?.trim() ?? "";
  if (cleanTag) {
    return `https://www.amazon.ca/dp/${cleanAsin}?tag=${encodeURIComponent(cleanTag)}&linkCode=osi&th=1&psc=1`;
  }
  return `https://www.amazon.ca/dp/${cleanAsin}`;
}

function extractAmazonAsin(html: string): string | null {
  // Match canonical Amazon.ca /dp/<ASIN> or /gp/product/<ASIN>, ignoring Prime landing links
  const match = html.match(
    /https?:\/\/(?:www\.)?amazon\.ca\/(?:[^"'\s<>]*?\/)?(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?=[/?#"'&\s<>]|$)/i
  );
  if (!match?.[1]) return null;
  const asin = match[1].toUpperCase();
  return /\d/.test(asin) ? asin : null;
}

function extractFeaturedImage(post: WpPostRaw): string | null {
  const media = post._embedded?.["wp:featuredmedia"]?.[0];
  if (!media) return null;
  const candidate =
    media.source_url ||
    media.media_details?.sizes?.large?.source_url ||
    media.media_details?.sizes?.medium_large?.source_url ||
    media.media_details?.sizes?.medium?.source_url ||
    null;
  return candidate && /^https?:\/\//i.test(candidate) ? candidate.trim() : null;
}

function cleanProductTitle(rawTitle: string): string {
  let t = rawTitle.trim();
  // Remove leading "Amazon：" / "Amazon:" / "Amazon -"
  t = t.replace(/^amazon\s*[:：\-–—]\s*/i, "");
  // Remove trailing "(只限Amazon Prime會員)" etc.
  t = t.replace(/[（(]\s*只限\s*Amazon\s*Prime[^)）]*[)）]\s*$/i, "");
  // Remove trailing "只賣$XX.XX" / "特價$XX.XX" / "低至$XX.XX"
  t = t.replace(/\s*(?:只賣|特價|低至|只售)\s*(?:CDN|CA)?\$\s*[\d,.]+.*$/i, "");
  return t.trim() || rawTitle.trim();
}

export function parseSoFarSoCheapPost(
  post: WpPostRaw,
  partnerTag?: string | null
): AmazonCuratedDealItem | null {
  const id = typeof post.id === "number" ? post.id : 0;
  const html = post.content?.rendered ?? "";
  const asin = extractAmazonAsin(html);
  if (!id || !asin) return null;

  const rawTitle = decodeHtmlEntities(post.title?.rendered ?? "").replace(/\s+/g, " ").trim();
  if (!rawTitle) return null;

  const fullText = stripHtml(html);
  const summaryText = fullText
    .split(/詳情請按此|售完即止|另外，若你還未成為\s*Amazon\s*Prime/)[0]
    .replace(/\s+/g, " ")
    .trim();

  const primeOnly =
    /只限\s*Amazon\s*Prime/i.test(rawTitle) || /只限\s*Amazon\s*Prime/i.test(summaryText);

  // 1. Deal price from title (SoFarSoCheap title always shows final price after coupon/code)
  const titlePriceMatch = rawTitle.match(/(?:只賣|特價|低至|只售)\s*(?:CDN|CA)?\$\s*([\d,.]+)/i);
  const titleDealPrice = parsePositiveNum(titlePriceMatch?.[1]);

  // 2. Body listing price ("只賣$19.44") & checkout auto-adjusted price ("自動調整價錢至$22.94")
  const bodyPriceMatch = summaryText.match(/(?:只賣|特價|只售)\s*(?:CDN|CA)?\$\s*([\d,.]+)/i);
  const bodyListedPrice = parsePositiveNum(bodyPriceMatch?.[1]);
  const checkoutAdjustedMatch = summaryText.match(
    /自動調整價錢至\s*(?:CDN|CA)?\$\s*([\d,.]+)/i
  );
  const checkoutAdjustedPrice = parsePositiveNum(checkoutAdjustedMatch?.[1]);

  // 3. Original price: "(原價$319.99)" or "(價錢顯示為$26.99...)"
  const origMatch =
    summaryText.match(/原價\s*(?:約\s*)?(?:CDN|CA)?\$\s*([\d,.]+)/i) ??
    summaryText.match(/價錢顯示為\s*(?:CDN|CA)?\$\s*([\d,.]+)/i);
  let originalPrice = parsePositiveNum(origMatch?.[1]);

  // 4. Page Coupon detection:
  //    a) "(另加$5.23 coupon)" or "(另加10% coupon)"
  //    b) "先於產品網頁上揀選「Apply CDN$ 55.10 coupon」" / "「Apply 七二折coupon」"
  let hasCoupon = false;
  let couponAmount: number | null = null;
  let couponNote: string | null = null;

  const extraDollarCouponMatch = summaryText.match(
    /另加\s*(?:CDN|CA)?\$\s*([\d,.]+)\s*coupon/i
  );
  const extraPctCouponMatch = summaryText.match(/另加\s*(\d+(?:\.\d+)?%)\s*coupon/i);
  const applyCouponMatch = summaryText.match(
    /揀選\s*[「『"'(【]\s*([^」』"')】]+?coupon[^」』"')】]*)\s*[」』"')】]/i
  );

  if (extraDollarCouponMatch?.[1]) {
    hasCoupon = true;
    couponAmount = parsePositiveNum(extraDollarCouponMatch[1]);
    couponNote = `頁面優惠券省 ${formatPriceDisplay(couponAmount) ?? `$${extraDollarCouponMatch[1]}`}`;
  } else if (extraPctCouponMatch?.[1]) {
    hasCoupon = true;
    couponNote = `頁面優惠券 ${extraPctCouponMatch[1]} OFF`;
  } else if (applyCouponMatch?.[1]) {
    hasCoupon = true;
    const rawCouponLabel = applyCouponMatch[1].trim();
    couponNote = rawCouponLabel;
    const amtMatch = rawCouponLabel.match(/(?:CDN|CA)?\$\s*([\d,.]+)/i);
    if (amtMatch?.[1]) {
      couponAmount = parsePositiveNum(amtMatch[1]);
    }
  }

  // 5. Checkout Promo Code detection (explicitly ignore "不用任何Coupon Code")
  let promoCode: string | null = null;
  const noCodeNeeded = /不用任何\s*(?:Coupon|Promo)\s*Code/i.test(summaryText);
  if (!noCodeNeeded) {
    const codeMatch = summaryText.match(
      /輸入\s*(?:Coupon|Promo)\s*Code\s*[「『"'【(]\s*([A-Z0-9_-]{4,24})\s*[」』"'】)]/i
    );
    if (codeMatch?.[1]) {
      promoCode = codeMatch[1].trim().toUpperCase();
    }
  }

  // 6. Resolve dealPrice vs listingPrice cleanly
  let dealPrice = checkoutAdjustedPrice ?? titleDealPrice ?? bodyListedPrice;
  let listingPrice: number | null = bodyListedPrice;

  if (
    hasCoupon &&
    couponAmount !== null &&
    bodyListedPrice !== null &&
    bodyListedPrice > couponAmount
  ) {
    const expectedAfterCoupon = roundCurrency(bodyListedPrice - couponAmount);
    if (dealPrice === null || Math.abs(dealPrice - bodyListedPrice) < 0.01) {
      dealPrice = expectedAfterCoupon;
    }
  }

  // If no explicit originalPrice, fall back to listingPrice when listingPrice > dealPrice
  if (originalPrice === null && listingPrice !== null && dealPrice !== null && listingPrice > dealPrice) {
    originalPrice = listingPrice;
  }

  // For gift card deals like "$100 Gift Card只賣$80", treat $100 face value as reference price
  if (originalPrice === null && dealPrice !== null && /gift\s*card|禮券/i.test(rawTitle)) {
    const gcMatch = rawTitle.match(/\$\s*([\d,.]+)\s*(?:Email\s*)?(?:Gift\s*Card|禮券)/i);
    const faceVal = parsePositiveNum(gcMatch?.[1]);
    if (faceVal !== null && faceVal > dealPrice) {
      originalPrice = faceVal;
    }
  }

  // Coupon final price for AmazonEditorModal:
  // Populate couponFinalPrice when page coupon is present without a separate checkout promo code
  // (when both coupon & promo code stack, keep couponFinalPrice empty so user/editor sees couponNote clearly
  // without conflating promo code discount into the page coupon box).
  const couponFinalPrice =
    hasCoupon && !promoCode && dealPrice !== null ? formatNumericInput(dealPrice) : null;

  // 7. Other promo notes (checkout auto-discount, combined coupon+code instructions, Prime-only)
  const otherNotes: string[] = [];
  if (hasCoupon && promoCode) {
    const steps: string[] = [];
    if (couponNote) steps.push(`先勾選頁面優惠券「${couponNote}」`);
    steps.push(`結帳輸入優惠碼「${promoCode}」`);
    if (dealPrice !== null) {
      steps.push(`折後只需 ${formatPriceDisplay(dealPrice)}`);
    }
    otherNotes.push(steps.join("，"));
  } else if (noCodeNeeded) {
    const parenMatch = summaryText.match(
      /[（(]([^)）]*自動調整價錢[^)）]*)[)）]/
    );
    if (parenMatch?.[1]) {
      otherNotes.push(parenMatch[1].trim());
    } else if (dealPrice !== null) {
      otherNotes.push(`結帳時 Amazon 將自動調整價錢至 ${formatPriceDisplay(dealPrice)}，無需優惠碼`);
    }
  } else if (promoCode && /promotional\s*credit|禮券|gift\s*card/i.test(summaryText)) {
    const parenMatch = summaryText.match(/[（(]([^)）]*Coupon Code[^)）]*)[)）]/i);
    if (parenMatch?.[1]) {
      otherNotes.push(parenMatch[1].trim());
    }
  }
  if (primeOnly) {
    otherNotes.push("只限 Amazon Prime 會員");
  }
  const otherPromoNote = otherNotes.length > 0 ? otherNotes.join("；") : null;

  // 8. Savings & discount %
  const referencePrice =
    originalPrice !== null && dealPrice !== null && originalPrice > dealPrice
      ? originalPrice
      : listingPrice !== null && dealPrice !== null && listingPrice > dealPrice
        ? listingPrice
        : null;
  const savingsAmount =
    referencePrice !== null && dealPrice !== null
      ? roundCurrency(referencePrice - dealPrice)
      : null;
  const discountPercent =
    referencePrice !== null && savingsAmount !== null && referencePrice > 0
      ? Math.round((savingsAmount / referencePrice) * 100)
      : null;

  const categories = (post.categories ?? [])
    .map((cid) => WP_CATEGORY_LABELS[cid])
    .filter((label): label is string => Boolean(label));

  const publishedAt = post.date_gmt
    ? post.date_gmt.endsWith("Z")
      ? post.date_gmt
      : `${post.date_gmt}Z`
    : new Date().toISOString();

  return {
    id,
    asin,
    title: cleanProductTitle(rawTitle),
    rawTitle,
    postUrl: post.link?.trim() || SOFARSOCHEAP_PAGE_URL,
    amazonUrl: buildCleanAmazonCaUrl(asin, partnerTag),
    imageUrl: extractFeaturedImage(post),
    publishedAt,
    categories,
    dealPrice,
    dealPriceDisplay: formatPriceDisplay(dealPrice),
    listingPrice,
    listingPriceDisplay: formatPriceDisplay(listingPrice),
    originalPrice,
    originalPriceDisplay: formatPriceDisplay(originalPrice),
    savingsAmount,
    discountPercent,
    hasCoupon,
    couponFinalPrice,
    couponAmount,
    couponNote,
    promoCode,
    otherPromoNote,
    primeOnly,
    summaryText,
  };
}

async function ensureCuratedCacheTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS amazon_curated_deals_cache (
        cache_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_error TEXT
      )`
    )
    .run();
}

function parseCachedItems(
  payloadJson: string,
  partnerTag?: string | null
): AmazonCuratedDealItem[] {
  try {
    const parsed = JSON.parse(payloadJson);
    if (!Array.isArray(parsed)) return [];
    return (parsed as AmazonCuratedDealItem[]).map((item) => ({
      ...item,
      amazonUrl: buildCleanAmazonCaUrl(item.asin, partnerTag),
    }));
  } catch {
    return [];
  }
}

async function enrichWithPublishHistory(
  db: D1Database,
  items: AmazonCuratedDealItem[],
  retentionDays: number
): Promise<AmazonCuratedDealItem[]> {
  if (items.length === 0) return items;
  try {
    const { counts, lastPublishedAt } = await getAmazonPublishCountsByAsin(db, { retentionDays });
    return items.map((item) => {
      const key = item.asin.trim().toUpperCase();
      return {
        ...item,
        publishCount: counts[key] ?? 0,
        lastPublishedAt: lastPublishedAt[key] ?? null,
      };
    });
  } catch {
    return items;
  }
}

export async function fetchAmazonCuratedDeals(
  env: WorkerEnv,
  db: D1Database,
  options?: { force?: boolean; retentionDays?: number }
): Promise<AmazonCuratedDealsResponse> {
  const force = Boolean(options?.force);
  const retentionDays = options?.retentionDays ?? 0;
  const partnerTag = env.AMAZON_PARTNER_TAG?.trim() || null;
  const now = new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  try {
    await ensureCuratedCacheTable(db);
  } catch {
    // Continue even if DDL fails
  }

  let cachedRow: CuratedCacheRow | null = null;
  try {
    cachedRow = await db
      .prepare(`SELECT * FROM amazon_curated_deals_cache WHERE cache_key = ?`)
      .bind(CURATED_CACHE_KEY)
      .first<CuratedCacheRow>();
  } catch {
    cachedRow = null;
  }

  const cachedItems = cachedRow ? parseCachedItems(cachedRow.payload_json, partnerTag) : [];
  const fetchedAtMs = cachedRow?.fetched_at ? Date.parse(cachedRow.fetched_at) : 0;
  const expiresAtMs = cachedRow?.expires_at ? Date.parse(cachedRow.expires_at) : 0;

  // 1. Fresh cache hit
  if (!force && cachedRow && cachedItems.length > 0 && expiresAtMs > nowMs) {
    return {
      ok: true,
      sourceName: SOFARSOCHEAP_SOURCE_NAME,
      sourceUrl: SOFARSOCHEAP_PAGE_URL,
      items: await enrichWithPublishHistory(db, cachedItems, retentionDays),
      fetchedAt: cachedRow.fetched_at,
      expiresAt: cachedRow.expires_at,
      cached: true,
      error: null,
    };
  }

  // 2. Manual refresh anti-spam guard (30s)
  if (
    force &&
    cachedRow &&
    cachedItems.length > 0 &&
    fetchedAtMs > 0 &&
    nowMs - fetchedAtMs < CURATED_MANUAL_REFRESH_COOLDOWN_MS
  ) {
    return {
      ok: true,
      sourceName: SOFARSOCHEAP_SOURCE_NAME,
      sourceUrl: SOFARSOCHEAP_PAGE_URL,
      items: await enrichWithPublishHistory(db, cachedItems, retentionDays),
      fetchedAt: cachedRow.fetched_at,
      expiresAt: cachedRow.expires_at,
      cached: true,
      error: null,
    };
  }

  // 3. Single-subrequest WordPress REST JSON fetch
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CURATED_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(SOFARSOCHEAP_WP_API_URL, {
      method: "GET",
      headers: {
        "User-Agent": CURATED_USER_AGENT,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const rawPosts = (await res.json()) as unknown;
    if (!Array.isArray(rawPosts)) {
      throw new Error("回傳格式非預期 JSON 陣列");
    }

    const seenAsins = new Set<string>();
    const parsedItems: AmazonCuratedDealItem[] = [];
    for (const rawPost of rawPosts as WpPostRaw[]) {
      const item = parseSoFarSoCheapPost(rawPost, partnerTag);
      if (!item) continue;
      if (seenAsins.has(item.asin)) continue;
      seenAsins.add(item.asin);
      parsedItems.push(item);
    }

    const expiresAtIso = new Date(nowMs + CURATED_CACHE_TTL_MS).toISOString();
    try {
      await db
        .prepare(
          `INSERT INTO amazon_curated_deals_cache (cache_key, payload_json, fetched_at, expires_at, last_error)
           VALUES (?, ?, ?, ?, NULL)
           ON CONFLICT(cache_key) DO UPDATE SET
             payload_json = excluded.payload_json,
             fetched_at = excluded.fetched_at,
             expires_at = excluded.expires_at,
             last_error = NULL`
        )
        .bind(CURATED_CACHE_KEY, JSON.stringify(parsedItems), nowIso, expiresAtIso)
        .run();
    } catch {
      // Non-fatal cache write error
    }

    return {
      ok: true,
      sourceName: SOFARSOCHEAP_SOURCE_NAME,
      sourceUrl: SOFARSOCHEAP_PAGE_URL,
      items: await enrichWithPublishHistory(db, parsedItems, retentionDays),
      fetchedAt: nowIso,
      expiresAt: expiresAtIso,
      cached: false,
      error: null,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await writeLog(
      db,
      "warn",
      "amazon",
      `抓取 Amazon 精選情報失敗（SoFarSoCheap）：${errMsg}`
    );

    if (cachedItems.length > 0 && cachedRow) {
      return {
        ok: true,
        sourceName: SOFARSOCHEAP_SOURCE_NAME,
        sourceUrl: SOFARSOCHEAP_PAGE_URL,
        items: await enrichWithPublishHistory(db, cachedItems, retentionDays),
        fetchedAt: cachedRow.fetched_at,
        expiresAt: cachedRow.expires_at,
        cached: true,
        stale: true,
        error: `即時更新失敗（${errMsg}），已先顯示快取資料`,
      };
    }

    return {
      ok: false,
      sourceName: SOFARSOCHEAP_SOURCE_NAME,
      sourceUrl: SOFARSOCHEAP_PAGE_URL,
      items: [],
      fetchedAt: null,
      expiresAt: null,
      cached: false,
      error: `暫時無法取得精選情報：${errMsg}`,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
