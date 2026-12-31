import type {
  AmazonCreatorsItemSummary,
  AmazonCuratedDealItem,
  AmazonCuratedDealsResponse,
  AmazonCuratedLiveCheck,
} from "../../shared/types";
import type { WorkerEnv } from "../types";
import { writeLog } from "../lib/logger";
import {
  applyAmazonPartnerTagToUrl,
  getAmazonCreatorsItemsBatch,
  retagCreatorsItem,
} from "./amazonCreators";
import { getAmazonPublishCountsByAsin } from "./amazonHistory";

export const SOFARSOCHEAP_SOURCE_NAME = "SoFarSoCheap 精選情報";
export const SOFARSOCHEAP_PAGE_URL = "https://www.sofarsocheap.com/category/latest-deals";
const SOFARSOCHEAP_WP_API_URL =
  "https://www.sofarsocheap.com/wp-json/wp/v2/posts?categories=1554&per_page=30&_embed=wp:featuredmedia&_fields=id,date_gmt,link,title,content,categories,_links,_embedded";
const CURATED_CACHE_KEY = "sofarsocheap_amazon_v2";

const CURATED_CACHE_TTL_MS = 10 * 60 * 1000;
const CURATED_LIVE_CHECK_TTL_MS = 30 * 60 * 1000;
const CURATED_MANUAL_REFRESH_COOLDOWN_MS = 15 * 1000;
const CURATED_FETCH_TIMEOUT_MS = 15_000;
const PRICE_TOLERANCE = 0.05;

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

const CHINESE_DIGIT_MAP: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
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

function parseDisplayPrice(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) && n > 0 ? roundCurrency(n) : null;
}

/**
 * Parses Chinese/English discount percentage expressions inside coupon labels:
 * - "Apply 25% coupon" -> 25
 * - "Apply 七二折coupon" -> 28 (100 - 72)
 * - "Apply 八折coupon" -> 20 (100 - 80)
 * - "Apply 85折coupon" -> 15 (100 - 85)
 */
function parseCouponPercentOff(label: string): number | null {
  const pctMatch = label.match(/(\d+(?:\.\d+)?)\s*%/);
  if (pctMatch?.[1]) {
    const val = Number.parseFloat(pctMatch[1]);
    if (Number.isFinite(val) && val > 0 && val < 100) return val;
  }

  const numZheMatch = label.match(/(\d{1,2})\s*折/);
  if (numZheMatch?.[1]) {
    const raw = Number.parseInt(numZheMatch[1], 10);
    const keepPct = raw < 10 ? raw * 10 : raw;
    if (keepPct > 0 && keepPct < 100) return 100 - keepPct;
  }

  const cnZheMatch = label.match(/([一二兩三四五六七八九])([一二三四五六七八九])?\s*折/);
  if (cnZheMatch?.[1]) {
    const d1 = CHINESE_DIGIT_MAP[cnZheMatch[1]];
    const d2 = cnZheMatch[2] ? CHINESE_DIGIT_MAP[cnZheMatch[2]] : 0;
    if (typeof d1 === "number") {
      const keepPct = d1 * 10 + (typeof d2 === "number" ? d2 : 0);
      if (keepPct > 0 && keepPct < 100) return 100 - keepPct;
    }
  }

  return null;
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
  t = t.replace(/^amazon\s*[:：\-–—]\s*/i, "");
  t = t.replace(/[（(]\s*只限\s*Amazon\s*Prime[^)）]*[)）]\s*$/i, "");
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
  let couponPercentOff: number | null = null;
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
    couponPercentOff = parseCouponPercentOff(extraPctCouponMatch[1]);
    couponNote = `頁面優惠券 ${extraPctCouponMatch[1]} OFF`;
  } else if (applyCouponMatch?.[1]) {
    hasCoupon = true;
    const rawCouponLabel = applyCouponMatch[1].trim();
    couponNote = rawCouponLabel;
    const amtMatch = rawCouponLabel.match(/(?:CDN|CA)?\$\s*([\d,.]+)/i);
    if (amtMatch?.[1]) {
      couponAmount = parsePositiveNum(amtMatch[1]);
    } else {
      couponPercentOff = parseCouponPercentOff(rawCouponLabel);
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
  // When "方法如下" is used (coupon + promo code), bodyListedPrice is the final stacked price (e.g. $39.89),
  // NOT the pre-coupon Amazon listing price! Only treat bodyListedPrice as listingPrice when it's strictly
  // higher than dealPrice or accompanied by "(另加$X coupon)".
  let listingPrice: number | null =
    bodyListedPrice !== null &&
    ((hasCoupon && couponAmount !== null && !promoCode) ||
      (dealPrice !== null && bodyListedPrice > dealPrice + PRICE_TOLERANCE))
      ? bodyListedPrice
      : null;

  if (
    hasCoupon &&
    couponAmount !== null &&
    listingPrice !== null &&
    listingPrice > couponAmount
  ) {
    const expectedAfterCoupon = roundCurrency(listingPrice - couponAmount);
    if (dealPrice === null || Math.abs(dealPrice - listingPrice) < 0.01) {
      dealPrice = expectedAfterCoupon;
    }
  }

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

  // Coupon final price: only pre-fill directly here when there is NO checkout promo code stacking on top
  // (for stacked coupon + promoCode, AmazonEditorModal computes exact couponFinalPrice = livePrice - couponAmount
  // and promoDiscountAmount = couponFinalPrice - dealPrice cleanly!).
  const couponFinalPrice =
    hasCoupon && !promoCode && dealPrice !== null ? formatNumericInput(dealPrice) : null;

  // 7. Other promo notes: ONLY genuine non-coupon/non-code special rules (auto checkout discount, gift card rules, Prime-only).
  //    Never duplicate standard coupon + promoCode stacks into "其他優惠".
  const otherNotes: string[] = [];
  if (noCodeNeeded) {
    const parenMatch = summaryText.match(/[（(]([^)）]*自動調整價錢[^)）]*)[)）]/);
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
    couponPercentOff,
    couponNote,
    promoCode,
    otherPromoNote,
    primeOnly,
    summaryText,
    liveCheck: null,
  };
}

function isOutOfStockCreatorsItem(item: AmazonCreatorsItemSummary): boolean {
  const avail = (item.availability ?? "").trim();
  if (/out\s*of\s*stock|unavailable|temporarily\s*out/i.test(avail)) return true;
  if (item.priceAmount === null && !/in\s*stock|usually\s*ships/i.test(avail)) return true;
  return false;
}

/**
 * Compares live Amazon Creators API price & stock status against SoFarSoCheap's reported deal data.
 * Carefully distinguishes direct price drops vs page-coupon / checkout promo-code / auto-discount deals.
 */
export function evaluateCuratedLiveCheck(
  deal: AmazonCuratedDealItem,
  creatorsItem: AmazonCreatorsItemSummary | undefined,
  wasQueried: boolean,
  checkedAtIso: string
): AmazonCuratedLiveCheck {
  if (!wasQueried) {
    return {
      status: "unchecked",
      checkedAt: checkedAtIso,
      livePrice: null,
      livePriceDisplay: null,
      liveOriginalPrice: null,
      liveOriginalPriceDisplay: null,
      liveSavingsPercent: null,
      isOutOfStock: false,
      availability: null,
      priceDelta: null,
      statusNote: "尚未核對即時價格",
      creatorsItem: null,
    };
  }

  if (!creatorsItem) {
    return {
      status: "out_of_stock",
      checkedAt: checkedAtIso,
      livePrice: null,
      livePriceDisplay: null,
      liveOriginalPrice: null,
      liveOriginalPriceDisplay: null,
      liveSavingsPercent: null,
      isOutOfStock: true,
      availability: null,
      priceDelta: null,
      statusNote: "Amazon 查無在售報價，可能已缺貨或下架",
      creatorsItem: null,
    };
  }

  const isOos = isOutOfStockCreatorsItem(creatorsItem);
  const livePrice = creatorsItem.priceAmount ?? parseDisplayPrice(creatorsItem.priceDisplay);
  const livePriceDisplay = creatorsItem.priceDisplay?.trim() || formatPriceDisplay(livePrice);
  const liveOriginalPrice = parseDisplayPrice(creatorsItem.savingBasisDisplay);
  const liveOriginalPriceDisplay =
    creatorsItem.savingBasisDisplay?.trim() || formatPriceDisplay(liveOriginalPrice);
  const liveSavingsPercent =
    typeof creatorsItem.savingsPercent === "number" && Number.isFinite(creatorsItem.savingsPercent)
      ? Math.round(creatorsItem.savingsPercent)
      : livePrice !== null && liveOriginalPrice !== null && liveOriginalPrice > livePrice
        ? Math.round(((liveOriginalPrice - livePrice) / liveOriginalPrice) * 100)
        : null;

  if (isOos || livePrice === null) {
    return {
      status: "out_of_stock",
      checkedAt: checkedAtIso,
      livePrice,
      livePriceDisplay,
      liveOriginalPrice,
      liveOriginalPriceDisplay,
      liveSavingsPercent,
      isOutOfStock: true,
      availability: creatorsItem.availability ?? null,
      priceDelta: null,
      statusNote: creatorsItem.availability
        ? `目前缺貨／暫無售價（${creatorsItem.availability}）`
        : "目前缺貨或暫無售價",
      creatorsItem,
    };
  }

  const isCheckoutAutoDiscount = Boolean(
    deal.otherPromoNote && /自動調整價錢|Gift\s*Card/i.test(deal.otherPromoNote)
  );
  const hasUnpricedExtraPromo = Boolean(deal.promoCode) || (deal.hasCoupon && deal.listingPrice === null);

  // Case 1: Stacked coupon + promo code, or coupon/code without a reported pre-coupon listing price
  // (Creators API returns the pre-coupon, pre-promo Amazon Items price, e.g. $189.99 for Monster Headphones)
  if (hasUnpricedExtraPromo) {
    if (deal.dealPrice !== null && livePrice <= deal.dealPrice + PRICE_TOLERANCE) {
      return {
        status: "active",
        checkedAt: checkedAtIso,
        livePrice,
        livePriceDisplay,
        liveOriginalPrice,
        liveOriginalPriceDisplay,
        liveSavingsPercent,
        isOutOfStock: false,
        availability: creatorsItem.availability ?? "In Stock",
        priceDelta: roundCurrency(livePrice - deal.dealPrice),
        statusNote: `有現貨・Amazon 現價 ${livePriceDisplay} 已達情報價`,
        creatorsItem,
      };
    }

    const promoParts: string[] = [];
    if (deal.hasCoupon) promoParts.push("頁面優惠券");
    if (deal.promoCode) promoParts.push(`優惠碼 ${deal.promoCode}`);
    return {
      status: "verify_promo",
      checkedAt: checkedAtIso,
      livePrice,
      livePriceDisplay,
      liveOriginalPrice,
      liveOriginalPriceDisplay,
      liveSavingsPercent,
      isOutOfStock: false,
      availability: creatorsItem.availability ?? "In Stock",
      priceDelta: null,
      statusNote: `有現貨・Amazon 現價 ${livePriceDisplay}，需於頁面／結帳確認${promoParts.join("＋")}仍有效${deal.dealPriceDisplay ? `（情報目標價 ${deal.dealPriceDisplay}）` : ""}`,
      creatorsItem,
    };
  }

  // Case 2: Checkout auto-discount (e.g. "價錢顯示為$26.99，於Checkout時自動調整價錢至$22.94")
  if (isCheckoutAutoDiscount) {
    const expectedShown = deal.originalPrice;
    if (expectedShown !== null && livePrice > expectedShown + PRICE_TOLERANCE) {
      const delta = roundCurrency(livePrice - expectedShown);
      return {
        status: "price_increased",
        checkedAt: checkedAtIso,
        livePrice,
        livePriceDisplay,
        liveOriginalPrice,
        liveOriginalPriceDisplay,
        liveSavingsPercent,
        isOutOfStock: false,
        availability: creatorsItem.availability ?? "In Stock",
        priceDelta: delta,
        statusNote: `有現貨，但 Amazon 現價已升至 ${livePriceDisplay}（高於情報標示 ${formatPriceDisplay(expectedShown)}）`,
        creatorsItem,
      };
    }
    return {
      status: "verify_promo",
      checkedAt: checkedAtIso,
      livePrice,
      livePriceDisplay,
      liveOriginalPrice,
      liveOriginalPriceDisplay,
      liveSavingsPercent,
      isOutOfStock: false,
      availability: creatorsItem.availability ?? "In Stock",
      priceDelta: null,
      statusNote: `有現貨・Amazon 現價 ${livePriceDisplay}，結帳時系統自動折價${deal.dealPriceDisplay ? `至 ${deal.dealPriceDisplay}` : ""}`,
      creatorsItem,
    };
  }

  // Case 3: Page coupon only WITH known pre-coupon listingPrice (e.g. Peppa Pig $19.44 + $5.23 coupon -> $14.21)
  if (deal.hasCoupon && deal.listingPrice !== null) {
    const delta = roundCurrency(livePrice - deal.listingPrice);
    if (livePrice <= deal.listingPrice + PRICE_TOLERANCE) {
      return {
        status: "active",
        checkedAt: checkedAtIso,
        livePrice,
        livePriceDisplay,
        liveOriginalPrice,
        liveOriginalPriceDisplay,
        liveSavingsPercent,
        isOutOfStock: false,
        availability: creatorsItem.availability ?? "In Stock",
        priceDelta: delta,
        statusNote:
          delta < -PRICE_TOLERANCE
            ? `有現貨・Amazon 現價降至 ${livePriceDisplay}（較情報 ${deal.listingPriceDisplay} 更低，另可核對頁面券）`
            : `有現貨・Amazon 現價 ${livePriceDisplay} 與情報相符（另需勾選頁面優惠券）`,
        creatorsItem,
      };
    }
    const isMajorJump = livePrice >= deal.listingPrice * 1.15;
    return {
      status: isMajorJump ? "expired" : "price_increased",
      checkedAt: checkedAtIso,
      livePrice,
      livePriceDisplay,
      liveOriginalPrice,
      liveOriginalPriceDisplay,
      liveSavingsPercent,
      isOutOfStock: false,
      availability: creatorsItem.availability ?? "In Stock",
      priceDelta: delta,
      statusNote: isMajorJump
        ? `Amazon 現價已漲至 ${livePriceDisplay}（情報券前價 ${deal.listingPriceDisplay}），優惠疑已完結`
        : `Amazon 現價已升至 ${livePriceDisplay}（情報券前價 ${deal.listingPriceDisplay}，+${formatPriceDisplay(delta)}）`,
      creatorsItem,
    };
  }

  // Case 4: Standard direct discount deal (compare livePrice directly against dealPrice)
  if (deal.dealPrice !== null) {
    const delta = roundCurrency(livePrice - deal.dealPrice);
    if (livePrice <= deal.dealPrice + PRICE_TOLERANCE) {
      return {
        status: "active",
        checkedAt: checkedAtIso,
        livePrice,
        livePriceDisplay,
        liveOriginalPrice,
        liveOriginalPriceDisplay,
        liveSavingsPercent,
        isOutOfStock: false,
        availability: creatorsItem.availability ?? "In Stock",
        priceDelta: delta,
        statusNote:
          delta < -PRICE_TOLERANCE
            ? `有現貨・更低價 ${livePriceDisplay}（較情報再省 ${formatPriceDisplay(Math.abs(delta))}）`
            : `有現貨・實測現價 ${livePriceDisplay} 與情報相符，優惠有效`,
        creatorsItem,
      };
    }

    const backToOriginal =
      (deal.originalPrice !== null && livePrice >= deal.originalPrice - PRICE_TOLERANCE) ||
      livePrice >= deal.dealPrice * 1.15;
    return {
      status: backToOriginal ? "expired" : "price_increased",
      checkedAt: checkedAtIso,
      livePrice,
      livePriceDisplay,
      liveOriginalPrice,
      liveOriginalPriceDisplay,
      liveSavingsPercent,
      isOutOfStock: false,
      availability: creatorsItem.availability ?? "In Stock",
      priceDelta: delta,
      statusNote: backToOriginal
        ? `優惠疑已完結：Amazon 現價已恢復至 ${livePriceDisplay}（情報特價 ${deal.dealPriceDisplay}）`
        : `Amazon 現價已上漲至 ${livePriceDisplay}（情報特價 ${deal.dealPriceDisplay}，+${formatPriceDisplay(delta)}）`,
      creatorsItem,
    };
  }

  return {
    status: "active",
    checkedAt: checkedAtIso,
    livePrice,
    livePriceDisplay,
    liveOriginalPrice,
    liveOriginalPriceDisplay,
    liveSavingsPercent,
    isOutOfStock: false,
    availability: creatorsItem.availability ?? "In Stock",
    priceDelta: null,
    statusNote: `有現貨・Amazon 現價 ${livePriceDisplay}`,
    creatorsItem,
  };
}

function applyRetentionFilter(
  items: AmazonCuratedDealItem[],
  retentionDays: number,
  nowMs: number
): AmazonCuratedDealItem[] {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return items;
  }
  const cutoffMs = nowMs - retentionDays * 24 * 60 * 60 * 1000;
  return items.filter((item) => {
    const ts = Date.parse(item.publishedAt);
    return !Number.isFinite(ts) || ts >= cutoffMs;
  });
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

function retagLiveCheck(
  liveCheck: AmazonCuratedLiveCheck | null | undefined,
  partnerTag?: string | null
): AmazonCuratedLiveCheck | null {
  if (!liveCheck) return null;
  if (!liveCheck.creatorsItem) return liveCheck;
  const retaggedCreators = retagCreatorsItem(liveCheck.creatorsItem, partnerTag);
  if (retaggedCreators === liveCheck.creatorsItem) return liveCheck;
  return {
    ...liveCheck,
    creatorsItem: retaggedCreators,
  };
}

function parseCachedItems(
  payloadJson: string,
  partnerTag?: string | null
): AmazonCuratedDealItem[] {
  try {
    const parsed = JSON.parse(payloadJson);
    if (!Array.isArray(parsed)) return [];
    return (parsed as AmazonCuratedDealItem[]).map((item) => {
      const liveCheck = retagLiveCheck(item.liveCheck, partnerTag);
      const preferredUrl =
        applyAmazonPartnerTagToUrl(
          liveCheck?.creatorsItem?.detailPageUrl || item.amazonUrl,
          item.asin,
          partnerTag
        ) ?? buildCleanAmazonCaUrl(item.asin, partnerTag);
      return {
        ...item,
        couponPercentOff: typeof item.couponPercentOff === "number" ? item.couponPercentOff : null,
        liveCheck,
        amazonUrl: preferredUrl,
      };
    });
  } catch {
    return [];
  }
}

async function enrichWithPublishHistory(
  db: D1Database,
  items: AmazonCuratedDealItem[],
  historyRetentionDays: number
): Promise<AmazonCuratedDealItem[]> {
  if (items.length === 0) return items;
  try {
    const { counts, lastPublishedAt } = await getAmazonPublishCountsByAsin(db, {
      retentionDays: historyRetentionDays,
    });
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

async function runBatchLiveCheckOnItems(
  env: WorkerEnv,
  db: D1Database,
  allItems: AmazonCuratedDealItem[],
  retentionDays: number,
  now: Date,
  options?: {
    previousItems?: AmazonCuratedDealItem[];
    forceLiveCheck?: boolean;
  }
): Promise<{
  items: AmazonCuratedDealItem[];
  liveCheckedCount: number;
  liveCheckNote: string | null;
}> {
  const nowMs = now.getTime();
  const checkedAtIso = now.toISOString();
  const partnerTag = env.AMAZON_PARTNER_TAG?.trim() || null;
  const forceLiveCheck = Boolean(options?.forceLiveCheck);
  const prevByAsin = new Map<string, AmazonCuratedDealItem>();
  for (const prev of options?.previousItems ?? []) {
    prevByAsin.set(prev.asin.toUpperCase(), prev);
  }

  const activeItems = applyRetentionFilter(allItems, retentionDays, nowMs);
  const activeAsinSet = new Set(activeItems.map((it) => it.asin.toUpperCase()));

  const reusableLiveChecks = new Map<string, AmazonCuratedLiveCheck>();
  const asinsToQuery: string[] = [];

  for (const item of activeItems) {
    const key = item.asin.toUpperCase();
    const prevLive = prevByAsin.get(key)?.liveCheck ?? null;
    const prevCheckedMs = prevLive?.checkedAt ? Date.parse(prevLive.checkedAt) : 0;
    const canReuse =
      !forceLiveCheck &&
      Boolean(prevLive) &&
      prevLive!.status !== "unchecked" &&
      Number.isFinite(prevCheckedMs) &&
      nowMs - prevCheckedMs < CURATED_LIVE_CHECK_TTL_MS;
    if (canReuse && prevLive) {
      reusableLiveChecks.set(key, prevLive);
    } else {
      asinsToQuery.push(key);
    }
  }

  let itemsByAsin = new Map<string, AmazonCreatorsItemSummary>();
  let queriedSet = new Set<string>();
  let liveCheckNote: string | null = null;

  if (asinsToQuery.length > 0) {
    const batchRes = await getAmazonCreatorsItemsBatch(env, db, asinsToQuery, {
      maxBatches: 3,
      interBatchDelayMs: 1100,
      now,
    });
    itemsByAsin = batchRes.itemsByAsin;
    queriedSet = new Set(batchRes.queriedAsins.map((a) => a.toUpperCase()));
    liveCheckNote = batchRes.degraded ? batchRes.fallbackReason : null;
  }

  const updated = allItems.map((item) => {
    const key = item.asin.toUpperCase();
    if (!activeAsinSet.has(key)) {
      return item;
    }
    const reused = reusableLiveChecks.get(key);
    if (reused) {
      const retaggedReused = retagLiveCheck(reused, partnerTag)!;
      return {
        ...item,
        amazonUrl:
          applyAmazonPartnerTagToUrl(
            retaggedReused.creatorsItem?.detailPageUrl || item.amazonUrl,
            item.asin,
            partnerTag
          ) ?? item.amazonUrl,
        liveCheck: retaggedReused,
      };
    }
    const wasQueried = queriedSet.has(key);
    const rawCreatorsItem = itemsByAsin.get(key);
    const creatorsItem = rawCreatorsItem
      ? retagCreatorsItem(rawCreatorsItem, partnerTag)
      : undefined;
    const liveCheck = evaluateCuratedLiveCheck(item, creatorsItem, wasQueried, checkedAtIso);
    return {
      ...item,
      amazonUrl:
        applyAmazonPartnerTagToUrl(
          creatorsItem?.detailPageUrl || item.amazonUrl,
          item.asin,
          partnerTag
        ) ?? item.amazonUrl,
      liveCheck,
    };
  });

  const liveCheckedCount = updated.filter(
    (it) => activeAsinSet.has(it.asin.toUpperCase()) && it.liveCheck && it.liveCheck.status !== "unchecked"
  ).length;

  return {
    items: updated,
    liveCheckedCount,
    liveCheckNote,
  };
}

export async function fetchAmazonCuratedDeals(
  env: WorkerEnv,
  db: D1Database,
  options?: {
    force?: boolean;
    historyRetentionDays?: number;
    curatedRetentionDays?: number;
  }
): Promise<AmazonCuratedDealsResponse> {
  const force = Boolean(options?.force);
  const historyRetentionDays = options?.historyRetentionDays ?? 0;
  const curatedRetentionDays = options?.curatedRetentionDays ?? 7;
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

  // 1. Fresh cache hit (respect current curatedRetentionDays immediately!)
  if (!force && cachedRow && cachedItems.length > 0 && expiresAtMs > nowMs) {
    const visibleCached = applyRetentionFilter(cachedItems, curatedRetentionDays, nowMs);
    const liveCheckedCount = visibleCached.filter(
      (it) => it.liveCheck && it.liveCheck.status !== "unchecked"
    ).length;
    return {
      ok: true,
      sourceName: SOFARSOCHEAP_SOURCE_NAME,
      sourceUrl: SOFARSOCHEAP_PAGE_URL,
      items: await enrichWithPublishHistory(db, visibleCached, historyRetentionDays),
      fetchedAt: cachedRow.fetched_at,
      expiresAt: cachedRow.expires_at,
      cached: true,
      retentionDays: curatedRetentionDays,
      liveCheckedCount,
      liveCheckNote: null,
      error: null,
    };
  }

  // 2. Manual refresh anti-spam guard (15s)
  if (
    force &&
    cachedRow &&
    cachedItems.length > 0 &&
    fetchedAtMs > 0 &&
    nowMs - fetchedAtMs < CURATED_MANUAL_REFRESH_COOLDOWN_MS
  ) {
    const visibleCached = applyRetentionFilter(cachedItems, curatedRetentionDays, nowMs);
    const liveCheckedCount = visibleCached.filter(
      (it) => it.liveCheck && it.liveCheck.status !== "unchecked"
    ).length;
    return {
      ok: true,
      sourceName: SOFARSOCHEAP_SOURCE_NAME,
      sourceUrl: SOFARSOCHEAP_PAGE_URL,
      items: await enrichWithPublishHistory(db, visibleCached, historyRetentionDays),
      fetchedAt: cachedRow.fetched_at,
      expiresAt: cachedRow.expires_at,
      cached: true,
      retentionDays: curatedRetentionDays,
      liveCheckedCount,
      liveCheckNote: null,
      error: null,
    };
  }

  // 3. Single-subrequest WordPress REST JSON fetch + smart delta batch Creators API live check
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

    // Batch-verify live price & stock via Amazon Creators API:
    // - Newly discovered deals are checked IMMEDIATELY
    // - Unchanged deals reuse their liveCheck for 30 min (unless manual force=true)
    const liveResult = await runBatchLiveCheckOnItems(
      env,
      db,
      parsedItems,
      curatedRetentionDays,
      now,
      {
        previousItems: cachedItems,
        forceLiveCheck: force,
      }
    );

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
        .bind(CURATED_CACHE_KEY, JSON.stringify(liveResult.items), nowIso, expiresAtIso)
        .run();
    } catch {
      // Non-fatal cache write error
    }

    const visibleItems = applyRetentionFilter(liveResult.items, curatedRetentionDays, nowMs);
    return {
      ok: true,
      sourceName: SOFARSOCHEAP_SOURCE_NAME,
      sourceUrl: SOFARSOCHEAP_PAGE_URL,
      items: await enrichWithPublishHistory(db, visibleItems, historyRetentionDays),
      fetchedAt: nowIso,
      expiresAt: expiresAtIso,
      cached: false,
      retentionDays: curatedRetentionDays,
      liveCheckedCount: liveResult.liveCheckedCount,
      liveCheckNote: liveResult.liveCheckNote,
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
      const visibleCached = applyRetentionFilter(cachedItems, curatedRetentionDays, nowMs);
      const liveCheckedCount = visibleCached.filter(
        (it) => it.liveCheck && it.liveCheck.status !== "unchecked"
      ).length;
      return {
        ok: true,
        sourceName: SOFARSOCHEAP_SOURCE_NAME,
        sourceUrl: SOFARSOCHEAP_PAGE_URL,
        items: await enrichWithPublishHistory(db, visibleCached, historyRetentionDays),
        fetchedAt: cachedRow.fetched_at,
        expiresAt: cachedRow.expires_at,
        cached: true,
        stale: true,
        retentionDays: curatedRetentionDays,
        liveCheckedCount,
        liveCheckNote: null,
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
      retentionDays: curatedRetentionDays,
      liveCheckedCount: 0,
      liveCheckNote: null,
      error: `暫時無法取得精選情報：${errMsg}`,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
