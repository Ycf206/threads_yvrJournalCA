import type {
  WalmartClearanceItem,
  WalmartClearanceResponse,
  WalmartFeedKind,
} from "../../shared/types";
import { writeLog } from "../lib/logger";
import { getWalmartPublishCountsByItemId } from "./productHistory";

export const WALMART_CLEARANCE_URL = "https://www.walmart.ca/en/shop/clearance/6000204800999";
export const WALMART_ROLLBACK_URL = "https://www.walmart.ca/en/shop/rollback/6000204800995";
const WALMART_BASE_URL = "https://www.walmart.ca";

const WALMART_COLLECTIONS: Record<
  WalmartFeedKind,
  { cacheKey: string; url: string; labelZh: string }
> = {
  clearance: {
    cacheKey: "clearance_6000204800999",
    url: WALMART_CLEARANCE_URL,
    labelZh: "清倉",
  },
  rollback: {
    cacheKey: "rollback_6000204800995",
    url: WALMART_ROLLBACK_URL,
    labelZh: "Rollback",
  },
};

// 60-min on-demand D1 cache TTL + 2-hour verification cooldown (no background prewarm to avoid triggering PerimeterX)
const WALMART_CACHE_TTL_MS = 60 * 60 * 1000;
const WALMART_VERIFICATION_COOLDOWN_MS = 2 * 60 * 60 * 1000;
const WALMART_MANUAL_REFRESH_COOLDOWN_MS = 15 * 1000;
const WALMART_MAX_HTML_BYTES = 2_500_000;

const WALMART_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface WalmartCacheRow {
  cache_key: string;
  payload_json: string;
  fetched_at: string;
  expires_at: string;
  cooldown_until: string | null;
  last_error: string | null;
}

interface ParsedWalmartResult {
  items: WalmartClearanceItem[];
  blockedByVerification: boolean;
  reason?: string;
}

async function readResponseTextCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = Math.max(0, maxBytes - total);
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
        }
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  const merged = new Uint8Array(chunks.reduce((acc, c) => acc + c.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

function parsePriceNumber(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : null;
  }
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 100) / 100 : null;
}

function formatCadPrice(amount: number | null, fallbackDisplay?: unknown): string | null {
  if (typeof fallbackDisplay === "string") {
    const trimmed = fallbackDisplay.trim();
    if (/^\$?\d[\d,]*(?:\.\d{1,2})?$/.test(trimmed)) {
      return trimmed.startsWith("$") ? trimmed : `$${trimmed}`;
    }
  }
  if (amount !== null && Number.isFinite(amount) && amount > 0) {
    return `$${amount.toFixed(2)}`;
  }
  return null;
}

export function normalizeWalmartProductUrl(canonicalUrl: unknown, usItemId: string): string {
  const cleanId = usItemId.trim();
  if (cleanId) {
    // Always use the short canonical `/ip/<usItemId>` URL (supported by Walmart.ca web and
    // iOS/Android App Links via `/.well-known/apple-app-site-association` `'/ip/*'`).
    // Walmart's raw `canonicalUrl` slugs for long product titles can be truncated or omit the
    // trailing `/<usItemId>`, which causes 404s on both web and mobile app.
    return `${WALMART_BASE_URL}/ip/${encodeURIComponent(cleanId)}`;
  }
  const raw = typeof canonicalUrl === "string" ? canonicalUrl.trim() : "";
  if (raw) {
    try {
      const parsed = new URL(raw, WALMART_BASE_URL);
      return `${WALMART_BASE_URL}${parsed.pathname}`;
    } catch {
      // fallback below
    }
  }
  return WALMART_CLEARANCE_URL;
}

export function normalizeWalmartImageUrl(raw: unknown): string | null {
  const str = typeof raw === "string" ? raw.trim() : "";
  if (!str) return null;
  const withProto = str.startsWith("//")
    ? `https:${str}`
    : /^http:\/\//i.test(str)
      ? str.replace(/^http:\/\//i, "https://")
      : str;
  if (!/^https:\/\//i.test(withProto)) return null;
  try {
    const parsed = new URL(withProto);
    // Walmart embeds ?odnHeight=180&odnWidth=180&odnBg=FFFFFF (tiny ~3 KB blurry thumbnails);
    // stripping odn* query params serves the crisp original HD image (~120 KB+) from Walmart CDN.
    if (/walmartimages\./i.test(parsed.hostname)) {
      parsed.searchParams.delete("odnHeight");
      parsed.searchParams.delete("odnWidth");
      parsed.searchParams.delete("odnBg");
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return withProto;
  }
}

export function extractWalmartItemIdFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = url.match(
    /walmart\.ca\/(?:(?:en|fr)\/)?ip\/(?:[^/?#]+\/)?([A-Za-z0-9]{6,24})(?:[/?#]|$)/i
  );
  return match?.[1]?.trim().toUpperCase() || null;
}

function extractFulfillmentBadgeTexts(raw: Record<string, unknown>): string[] {
  const texts: string[] = [];
  const pushStr = (v: unknown) => {
    if (typeof v === "string" && v.trim()) texts.push(v.trim());
  };
  pushStr(raw.fulfillmentBadge);
  pushStr(raw.availabilityStatusDisplayValue);
  if (Array.isArray(raw.fulfillmentBadgeGroups)) {
    for (const grp of raw.fulfillmentBadgeGroups) {
      if (!grp || typeof grp !== "object") continue;
      const g = grp as Record<string, unknown>;
      pushStr(g.text);
      pushStr(g.slaText);
      pushStr(g.fulfillmentText);
    }
  }
  if (Array.isArray(raw.fulfillmentSummary)) {
    for (const entry of raw.fulfillmentSummary) {
      if (typeof entry === "string") {
        pushStr(entry);
      } else if (entry && typeof entry === "object") {
        const e = entry as Record<string, unknown>;
        pushStr(e.text);
        pushStr(e.displayText);
        pushStr(e.fulfillment);
      }
    }
  }
  return texts;
}

function evaluateWalmartOnlineStock(
  raw: Record<string, unknown>,
  priceAmount: number | null
): { inStock: boolean; availabilityDisplay: string | null } {
  const availObj = (raw.availabilityStatusV2 as Record<string, unknown> | undefined) ?? {};
  const availValue = String(availObj.value ?? raw.availabilityStatus ?? "")
    .trim()
    .toUpperCase();
  const availDisplay =
    typeof availObj.display === "string" && availObj.display.trim()
      ? availObj.display.trim()
      : null;

  const imageInfo = (raw.imageInfo as Record<string, unknown> | undefined) ?? {};
  const hasVariants =
    Boolean(raw.showOptions) ||
    (Array.isArray(raw.variantList) && raw.variantList.length > 0);
  const checkStoreOnly = Boolean(raw.checkStoreAvailabilityATC);
  const fulfillmentType = String(raw.fulfillmentType ?? "").trim().toUpperCase();
  const isStoreOnlyFulfillment =
    fulfillmentType === "STORE" ||
    fulfillmentType === "IN_STORE" ||
    fulfillmentType === "STORE_ONLY";

  const badgeTexts = extractFulfillmentBadgeTexts(raw);
  const badgeCombined = badgeTexts.join(" | ");
  const hasShippingSignal =
    /\b(?:shipping|ship\b|deliver(?:y|ed)|arrives|tomorrow|\d+\+?\s*days?)\b/i.test(badgeCombined) &&
    !/not\s+available\s+for\s+shipping|shipping\s+out\s+of\s+stock/i.test(badgeCombined);
  const badgeShowsUnavailable =
    badgeTexts.length > 0 &&
    !hasShippingSignal &&
    /\b(?:out\s*of\s*stock|not\s*available|unavailable|check\s*availability|in[- ]?store\s*only|sold\s*out)\b/i.test(
      badgeCombined
    );

  const explicitOutOfStock =
    Boolean(raw.isOutOfStock) ||
    Boolean(imageInfo.isOutOfStock) ||
    availValue === "OUT_OF_STOCK" ||
    availValue === "NOT_AVAILABLE" ||
    availValue === "UNAVAILABLE" ||
    availValue === "ONLINE_OUT_OF_STOCK" ||
    (availDisplay !== null &&
      /\b(?:out\s*of\s*stock|not\s*available|unavailable|sold\s*out)\b/i.test(availDisplay));

  const storeOnly =
    checkStoreOnly ||
    availValue === "IN_STORE_ONLY" ||
    isStoreOnlyFulfillment ||
    (availDisplay !== null &&
      /\b(?:in[- ]?store\s*only|check\s*availability)\b/i.test(availDisplay)) ||
    badgeShowsUnavailable;

  const cannotAddToCart =
    !hasVariants && (raw.canAddToCart === false || raw.showAtc === false);

  const inStock =
    priceAmount !== null && !explicitOutOfStock && !storeOnly && !cannotAddToCart;

  let finalDisplay = availDisplay;
  if (!inStock) {
    if (storeOnly && !explicitOutOfStock) {
      finalDisplay = "僅限門市查詢";
    } else if (explicitOutOfStock || cannotAddToCart) {
      finalDisplay = finalDisplay || "缺貨";
    }
  }

  return { inStock, availabilityDisplay: finalDisplay };
}

/**
 * Parses Walmart.ca Clearance SSR HTML (`<script id="__NEXT_DATA__">`).
 * Does NOT attempt to bypass verification/bot challenges — detects and reports them cleanly.
 */
export function parseWalmartClearanceHtml(html: string): ParsedWalmartResult {
  const lowerHead = html.slice(0, 8000).toLowerCase();
  const isVerificationPage =
    /<title[^>]*>\s*verify your identity\s*<\/title>/i.test(html.slice(0, 4000)) ||
    lowerHead.includes("px-captcha") ||
    lowerHead.includes("robot or human");

  const nextDataMatch = html.match(
    /<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
  );

  if (!nextDataMatch?.[1]) {
    return {
      items: [],
      blockedByVerification: isVerificationPage || html.length < 25_000,
      reason: isVerificationPage
        ? "Walmart 暫時要求人機驗證（Verify Your Identity）"
        : "Walmart 頁面未包含商品資料結構（__NEXT_DATA__）",
    };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(nextDataMatch[1]) as Record<string, unknown>;
  } catch {
    return {
      items: [],
      blockedByVerification: false,
      reason: "無法解析 Walmart 頁面內嵌 JSON 資料",
    };
  }

  const props = (parsed.props as Record<string, unknown> | undefined) ?? {};
  const pageProps = (props.pageProps as Record<string, unknown> | undefined) ?? {};
  const initialData = (pageProps.initialData as Record<string, unknown> | undefined) ?? {};
  const searchResult = (initialData.searchResult as Record<string, unknown> | undefined) ?? {};
  const itemStacks = Array.isArray(searchResult.itemStacks)
    ? (searchResult.itemStacks as Array<Record<string, unknown>>)
    : [];

  const seenIds = new Set<string>();
  const items: WalmartClearanceItem[] = [];

  for (const stack of itemStacks) {
    const rawItems = Array.isArray(stack.items)
      ? (stack.items as Array<Record<string, unknown>>)
      : [];

    for (const raw of rawItems) {
      if (!raw || typeof raw !== "object") continue;
      if (raw.__typename && raw.__typename !== "Product") continue;

      const usItemId = String(raw.usItemId ?? raw.id ?? "").trim();
      const title = String(raw.name ?? "").replace(/\s+/g, " ").trim();
      if (!usItemId || !title) continue;
      const dedupeKey = usItemId.toUpperCase();
      if (seenIds.has(dedupeKey)) continue;
      seenIds.add(dedupeKey);

      const priceInfo = (raw.priceInfo as Record<string, unknown> | undefined) ?? {};
      const priceAmount =
        parsePriceNumber(raw.price) ??
        parsePriceNumber(priceInfo.linePrice) ??
        parsePriceNumber(priceInfo.itemPrice);
      const wasPriceAmount = parsePriceNumber(priceInfo.wasPrice);
      let savingsAmount = parsePriceNumber(priceInfo.savingsAmt);
      if (
        savingsAmount === null &&
        wasPriceAmount !== null &&
        priceAmount !== null &&
        wasPriceAmount > priceAmount
      ) {
        savingsAmount = Math.round((wasPriceAmount - priceAmount) * 100) / 100;
      }

      let discountPercent: number | null = null;
      if (wasPriceAmount !== null && priceAmount !== null && wasPriceAmount > priceAmount) {
        discountPercent = Math.round(((wasPriceAmount - priceAmount) / wasPriceAmount) * 100);
      } else if (
        savingsAmount !== null &&
        priceAmount !== null &&
        savingsAmount > 0 &&
        priceAmount > 0
      ) {
        const inferredWas = priceAmount + savingsAmount;
        discountPercent = Math.round((savingsAmount / inferredWas) * 100);
      }
      if (discountPercent !== null && (discountPercent <= 0 || discountPercent >= 100)) {
        discountPercent = discountPercent >= 100 ? 99 : null;
      }

      const sellerNameRaw =
        typeof raw.sellerName === "string" && raw.sellerName.trim()
          ? raw.sellerName.trim()
          : null;
      const soldByWalmart = sellerNameRaw
        ? /^walmart(?:\s+canada)?$/i.test(sellerNameRaw)
        : false;

      const { inStock, availabilityDisplay: availDisplay } = evaluateWalmartOnlineStock(
        raw,
        priceAmount
      );

      const imageInfo = (raw.imageInfo as Record<string, unknown> | undefined) ?? {};
      const imageUrl =
        normalizeWalmartImageUrl(imageInfo.thumbnailUrl) ??
        normalizeWalmartImageUrl(raw.image);

      const ratingRaw = Number(raw.averageRating);
      const averageRating =
        Number.isFinite(ratingRaw) && ratingRaw > 0
          ? Math.round(ratingRaw * 10) / 10
          : null;
      const reviewsRaw = Number(raw.numberOfReviews);
      const reviewCount =
        Number.isFinite(reviewsRaw) && reviewsRaw > 0 ? Math.round(reviewsRaw) : null;

      const flag =
        typeof raw.flag === "string" && raw.flag.trim() ? raw.flag.trim() : null;
      const brand =
        typeof raw.brand === "string" && raw.brand.trim() ? raw.brand.trim() : null;

      items.push({
        usItemId,
        title,
        brand,
        productUrl: normalizeWalmartProductUrl(raw.canonicalUrl, usItemId),
        imageUrl,
        priceAmount,
        priceDisplay: formatCadPrice(priceAmount, priceInfo.linePrice),
        wasPriceAmount,
        wasPriceDisplay: formatCadPrice(wasPriceAmount, priceInfo.wasPrice),
        savingsAmount,
        savingsDisplay: formatCadPrice(savingsAmount),
        discountPercent,
        sellerName: sellerNameRaw,
        soldByWalmart,
        inStock,
        availabilityDisplay: availDisplay,
        averageRating,
        reviewCount,
        flag,
      });
    }
  }

  return {
    items,
    blockedByVerification: false,
  };
}

function parseCachedItems(
  payloadJson: string | null | undefined,
  feedKind: WalmartFeedKind
): WalmartClearanceItem[] {
  if (!payloadJson) return [];
  try {
    const parsed = JSON.parse(payloadJson);
    if (!Array.isArray(parsed)) return [];
    return (parsed as WalmartClearanceItem[]).map((it) => ({
      ...it,
      productUrl: normalizeWalmartProductUrl(it.productUrl, it.usItemId),
      imageUrl: normalizeWalmartImageUrl(it.imageUrl),
      feedKind,
    }));
  } catch {
    return [];
  }
}

/**
 * Fetches a Walmart.ca collection page (`clearance` or `rollback`) with D1 60-minute caching
 * & graceful 2-hour verification cooldown. Zero extra cron triggers.
 */
export async function fetchWalmartCollection(
  db: D1Database,
  feedKind: WalmartFeedKind,
  options?: { force?: boolean; retentionDays?: number }
): Promise<WalmartClearanceResponse> {
  const collection = WALMART_COLLECTIONS[feedKind];
  const force = Boolean(options?.force);
  const nowMs = Date.now();

  const [cacheRow, historyStats] = await Promise.all([
    db
      .prepare(
        `SELECT cache_key, payload_json, fetched_at, expires_at, cooldown_until, last_error
           FROM walmart_clearance_cache
          WHERE cache_key = ?`
      )
      .bind(collection.cacheKey)
      .first<WalmartCacheRow>()
      .catch(() => null),
    getWalmartPublishCountsByItemId(db, { retentionDays: options?.retentionDays }),
  ]);
  const publishedCounts = historyStats.counts;
  const lastPublishedAt = historyStats.lastPublishedAt;

  const cachedItems = parseCachedItems(cacheRow?.payload_json, feedKind);
  const fetchedAtMs = cacheRow?.fetched_at ? Date.parse(cacheRow.fetched_at) : NaN;
  const expiresAtMs = cacheRow?.expires_at ? Date.parse(cacheRow.expires_at) : NaN;
  const cooldownUntilMs = cacheRow?.cooldown_until ? Date.parse(cacheRow.cooldown_until) : NaN;
  const inVerificationCooldown = Number.isFinite(cooldownUntilMs) && cooldownUntilMs > nowMs;

  // 1. Fresh cache hit (no force) -> instant response, 0 outbound fetches, 0 D1 writes
  if (
    !force &&
    cachedItems.length > 0 &&
    Number.isFinite(expiresAtMs) &&
    expiresAtMs > nowMs
  ) {
    return {
      ok: true,
      feedKind,
      items: cachedItems,
      publishedCounts,
      lastPublishedAt,
      cached: true,
      stale: false,
      fetchedAt: cacheRow?.fetched_at ?? null,
      expiresAt: cacheRow?.expires_at ?? null,
      blockedByVerification: false,
      cooldownUntil: null,
      error: null,
      sourceUrl: collection.url,
    };
  }

  // 2. Respect anti-spam cooldown on manual refresh (15s)
  if (
    force &&
    cachedItems.length > 0 &&
    Number.isFinite(fetchedAtMs) &&
    nowMs - fetchedAtMs < WALMART_MANUAL_REFRESH_COOLDOWN_MS
  ) {
    return {
      ok: true,
      feedKind,
      items: cachedItems,
      publishedCounts,
      lastPublishedAt,
      cached: true,
      stale: false,
      fetchedAt: cacheRow?.fetched_at ?? null,
      expiresAt: cacheRow?.expires_at ?? null,
      blockedByVerification: false,
      cooldownUntil: null,
      error: null,
      sourceUrl: collection.url,
    };
  }

  // 3. Respect verification cooldown when not explicitly forcing
  if (!force && inVerificationCooldown) {
    return {
      ok: cachedItems.length > 0,
      feedKind,
      items: cachedItems,
      publishedCounts,
      lastPublishedAt,
      cached: cachedItems.length > 0,
      stale: cachedItems.length > 0,
      fetchedAt: cacheRow?.fetched_at ?? null,
      expiresAt: cacheRow?.expires_at ?? null,
      blockedByVerification: true,
      cooldownUntil: cacheRow?.cooldown_until ?? null,
      error:
        cacheRow?.last_error ||
        `Walmart ${collection.labelZh}暫時觸發安全驗證，已進入冷卻保護並顯示上次快取資料。`,
      sourceUrl: collection.url,
    };
  }

  // 4. Perform single honest GET request to Walmart.ca collection page
  let html = "";
  let httpStatus = 0;
  let fetchError: string | null = null;
  let blockedByVerification = false;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(collection.url, {
        method: "GET",
        headers: {
          "User-Agent": WALMART_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-CA,en;q=0.9",
        },
        redirect: "follow",
        signal: controller.signal,
      });
      httpStatus = res.status;
      const redirectedToBlocked = /\/blocked(?:[/?#]|$)/i.test(res.url || "");
      if (redirectedToBlocked) {
        blockedByVerification = true;
        fetchError = `Walmart ${collection.labelZh}暫時要求人機驗證（Verify Your Identity），已進入 2 小時冷卻保護並保留快取資料。`;
        try {
          await res.body?.cancel();
        } catch {
          // ignore
        }
      } else if (res.status === 403 || res.status === 412 || res.status === 429) {
        blockedByVerification = true;
        fetchError = `Walmart ${collection.labelZh}暫時回傳 HTTP ${res.status}（安全驗證／限流），已進入 2 小時冷卻保護，請稍後再試或直接於瀏覽器開啟。`;
      } else if (!res.ok) {
        fetchError = `Walmart 伺服器回傳 HTTP ${res.status}`;
      } else {
        html = await readResponseTextCapped(res, WALMART_MAX_HTML_BYTES);
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    fetchError = `連線 Walmart ${collection.labelZh}失敗：${err instanceof Error ? err.message : String(err)}`;
  }

  if (!fetchError && html) {
    const parsed = parseWalmartClearanceHtml(html);
    if (parsed.blockedByVerification) {
      blockedByVerification = true;
      fetchError =
        parsed.reason ||
        `Walmart ${collection.labelZh}暫時要求人機驗證（Verify Your Identity），請稍後再試。`;
    } else if (parsed.items.length === 0) {
      fetchError = parsed.reason || `未能於 Walmart ${collection.labelZh}頁面解析到商品資料`;
    } else {
      const taggedItems: WalmartClearanceItem[] = parsed.items.map((it) => ({
        ...it,
        feedKind,
      }));
      const fetchedAtIso = new Date().toISOString();
      const expiresAtIso = new Date(Date.now() + WALMART_CACHE_TTL_MS).toISOString();

      try {
        await db
          .prepare(
            `INSERT INTO walmart_clearance_cache
               (cache_key, payload_json, fetched_at, expires_at, cooldown_until, last_error)
             VALUES (?, ?, ?, ?, NULL, NULL)
             ON CONFLICT(cache_key) DO UPDATE SET
               payload_json = excluded.payload_json,
               fetched_at = excluded.fetched_at,
               expires_at = excluded.expires_at,
               cooldown_until = NULL,
               last_error = NULL`
          )
          .bind(collection.cacheKey, JSON.stringify(taggedItems), fetchedAtIso, expiresAtIso)
          .run();
      } catch (dbErr) {
        console.warn(`Failed to persist walmart_clearance_cache (${collection.cacheKey}):`, dbErr);
      }

      return {
        ok: true,
        feedKind,
        items: taggedItems,
        publishedCounts,
        lastPublishedAt,
        cached: false,
        stale: false,
        fetchedAt: fetchedAtIso,
        expiresAt: expiresAtIso,
        blockedByVerification: false,
        cooldownUntil: null,
        error: null,
        sourceUrl: collection.url,
      };
    }
  }

  // On verification block or fetch failure: record cooldown without overwriting good cached items
  const nextCooldownIso = blockedByVerification
    ? new Date(Date.now() + WALMART_VERIFICATION_COOLDOWN_MS).toISOString()
    : null;

  try {
    if (cacheRow) {
      await db
        .prepare(
          `UPDATE walmart_clearance_cache
              SET cooldown_until = ?, last_error = ?
            WHERE cache_key = ?`
        )
        .bind(nextCooldownIso, fetchError, collection.cacheKey)
        .run();
    } else if (nextCooldownIso) {
      const nowIso = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO walmart_clearance_cache
             (cache_key, payload_json, fetched_at, expires_at, cooldown_until, last_error)
           VALUES (?, '[]', ?, ?, ?, ?)`
        )
        .bind(collection.cacheKey, nowIso, nowIso, nextCooldownIso, fetchError)
        .run();
    }
  } catch {
    // Ignore DB update errors
  }

  await writeLog(
    db,
    "warn",
    "walmart",
    fetchError || `讀取 Walmart ${collection.labelZh}商品失敗`,
    {
      feedKind,
      httpStatus,
      blockedByVerification,
      servedStaleCache: cachedItems.length > 0,
      cooldownUntil: nextCooldownIso,
    }
  );

  return {
    ok: cachedItems.length > 0,
    feedKind,
    items: cachedItems,
    publishedCounts,
    lastPublishedAt,
    cached: cachedItems.length > 0,
    stale: cachedItems.length > 0,
    fetchedAt: cacheRow?.fetched_at ?? null,
    expiresAt: cacheRow?.expires_at ?? null,
    blockedByVerification,
    cooldownUntil: nextCooldownIso,
    error: fetchError,
    sourceUrl: collection.url,
  };
}

export async function fetchWalmartClearance(
  db: D1Database,
  options?: { force?: boolean; retentionDays?: number }
): Promise<WalmartClearanceResponse> {
  return fetchWalmartCollection(db, "clearance", options);
}

export async function fetchWalmartRollback(
  db: D1Database,
  options?: { force?: boolean; retentionDays?: number }
): Promise<WalmartClearanceResponse> {
  return fetchWalmartCollection(db, "rollback", options);
}
