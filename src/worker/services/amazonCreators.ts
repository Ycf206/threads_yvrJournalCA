import {
  AMAZON_CA_VALID_SEARCH_INDICES,
  AMAZON_PREWARM_CATEGORIES,
  type AmazonCaSearchIndex,
  type AmazonCreatorsAuthVersion,
  type AmazonCreatorsCooldownReason,
  type AmazonCreatorsItemSummary,
  type AmazonCreatorsLookupResponse,
  type AmazonCreatorsOperation,
  type AmazonCreatorsRuntimeState,
  type AmazonCreatorsSearchResponse,
  type AmazonCreatorsSortBy,
  type AmazonCreatorsTestResult,
} from "../../shared/types";
import { writeLog } from "../lib/logger";
import { upsertSettingsBatch } from "../lib/settings";
import type { WorkerEnv } from "../types";

export const AMAZON_CA_MARKETPLACE = "www.amazon.ca";
export const CREATORS_CATALOG_BASE_URL = "https://creatorsapi.amazon/catalog/v1";

// North America (www.amazon.ca / www.amazon.com / www.amazon.com.mx) OAuth 2.0 endpoints
export const CREATORS_LWA_TOKEN_URL_NA = "https://api.amazon.com/auth/o2/token";
export const CREATORS_COGNITO_TOKEN_URL_NA =
  "https://creatorsapi.auth.us-east-1.amazoncognito.com/oauth2/token";

export const CREATORS_DEFAULT_RESOURCES = [
  "browseNodeInfo.browseNodes.salesRank",
  "browseNodeInfo.websiteSalesRank",
  "images.primary.large",
  "images.primary.medium",
  "itemInfo.title",
  "itemInfo.byLineInfo",
  "itemInfo.features",
  "offersV2.listings.price",
  "offersV2.listings.availability",
  "offersV2.listings.dealDetails",
  "offersV2.listings.isBuyBoxWinner",
  "offersV2.listings.merchantInfo",
  "parentASIN",
] as const;

// Resource projection for search list cards (includes HD image & seller info for rich cards)
export const CREATORS_SEARCH_RESOURCES = [
  "browseNodeInfo.browseNodes.salesRank",
  "browseNodeInfo.websiteSalesRank",
  "images.primary.large",
  "images.primary.medium",
  "itemInfo.title",
  "itemInfo.byLineInfo",
  "itemInfo.features",
  "offersV2.listings.price",
  "offersV2.listings.availability",
  "offersV2.listings.dealDetails",
  "offersV2.listings.isBuyBoxWinner",
  "offersV2.listings.merchantInfo",
] as const;

const AMAZON_CA_SEARCH_INDEX_SET = new Set<string>(AMAZON_CA_VALID_SEARCH_INDICES);

// Maps deprecated US-only SearchIndex values (e.g. from stale clients) to valid amazon.ca equivalents
const LEGACY_CA_SEARCH_INDEX_ALIASES: Record<string, AmazonCaSearchIndex> = {
  Kitchen: "HomeAndKitchen",
  Computers: "Electronics",
  Fashion: "Apparel",
};

export function normalizeAmazonCaSearchIndex(raw?: string): AmazonCaSearchIndex {
  const trimmed = (raw ?? "All").trim() || "All";
  if (AMAZON_CA_SEARCH_INDEX_SET.has(trimmed)) {
    return trimmed as AmazonCaSearchIndex;
  }
  return LEGACY_CA_SEARCH_INDEX_ALIASES[trimmed] ?? "All";
}

export const CATEGORY_FALLBACK_KEYWORDS: Record<AmazonCaSearchIndex, string> = {
  All: "deal",
  Electronics: "electronics",
  HomeAndKitchen: "home kitchen",
  GroceryAndGourmetFood: "grocery",
  Beauty: "beauty",
  HealthPersonalCare: "health",
  Apparel: "clothing",
  Shoes: "shoes",
  Luggage: "luggage suitcase travel bag",
  SportsAndOutdoors: "sports",
  GardenAndOutdoor: "garden",
  ToolsAndHomeImprovement: "tools",
  Automotive: "car",
  ToysAndGames: "toys",
  Baby: "baby",
  PetSupplies: "pet",
  OfficeProducts: "office",
  VideoGames: "video games",
  Books: "books",
  LuxuryBeauty: "luxury beauty skincare",
  Jewelry: "jewelry",
  Watches: "watch",
  Industrial: "industrial",
  MusicalInstruments: "musical instruments",
  Software: "software",
  MobileApps: "app",
  KindleStore: "kindle ebook",
  ForeignBooks: "books",
  MoviesAndTV: "blu-ray movie",
  Music: "vinyl cd music",
  Classical: "classical music",
  VHS: "vhs",
  Handmade: "handmade",
  GiftCards: "gift card",
  EverythingElse: "deal",
};

export const DEFAULT_CREATORS_TEST_KEYWORDS = "Sony headphones";

interface CachedToken {
  accessToken: string;
  authVersion: AmazonCreatorsAuthVersion;
  tokenEndpoint: string;
  expiresIn: number;
  expiresAtMs: number;
}

interface CachedSearchResponse {
  items: AmazonCreatorsItemSummary[];
  totalResultCount: number | null;
  itemPage: number;
  usedFallbackKeyword: string | null;
  fetchedAtIso: string;
  expiresAtMs: number;
}

const SEARCH_L1_CACHE_TTL_MS = 10 * 60 * 1000;
const SEARCH_D1_CACHE_TTL_MS = 30 * 60 * 1000;
const SEARCH_PREWARM_CACHE_TTL_MS = 35 * 60 * 1000;
const SEARCH_L1_CACHE_MAX_ENTRIES = 80;
const SUCCESS_PERSIST_INTERVAL_MS = 5 * 60 * 1000;
const MIN_ISOLATE_CATALOG_GAP_MS = 1150;

const tokenCache = new Map<string, CachedToken>();
const searchResponseCache = new Map<string, CachedSearchResponse>();

// Per-isolate serial gate so concurrent requests hitting the same Worker isolate never burst > 1 TPS
let isolateCatalogQueue: Promise<void> = Promise.resolve();
let lastIsolateCatalogFinishMs = 0;

export function clearAmazonCreatorsTokenCache(): void {
  tokenCache.clear();
  searchResponseCache.clear();
  isolateCatalogQueue = Promise.resolve();
  lastIsolateCatalogFinishMs = 0;
}

async function runWithIsolateCatalogGate<T>(
  fn: () => Promise<T>,
  minGapMs: number = MIN_ISOLATE_CATALOG_GAP_MS
): Promise<T> {
  const prev = isolateCatalogQueue;
  let release!: () => void;
  isolateCatalogQueue = new Promise<void>((resolve) => {
    release = resolve;
  });

  await prev.catch(() => {});
  try {
    if (minGapMs > 0 && lastIsolateCatalogFinishMs > 0) {
      const elapsed = Date.now() - lastIsolateCatalogFinishMs;
      if (elapsed < minGapMs) {
        await new Promise((resolve) => setTimeout(resolve, minGapMs - elapsed));
      }
    }
    return await fn();
  } finally {
    lastIsolateCatalogFinishMs = Date.now();
    release();
  }
}

function isStrictAsin(token: string): boolean {
  const upper = token.trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(upper)) return false;
  // Require at least one digit so 10-letter English words (e.g. "headphones") are not treated as ASINs
  return /\d/.test(upper);
}

/**
 * Extracts one or more ASINs from user input:
 * - Direct ASIN (e.g. "B09B2SBHQK") or comma/whitespace-separated ASINs (up to 10)
 * - Amazon product URLs containing /dp/ASIN, /gp/product/ASIN, /gp/aw/d/ASIN, /product/ASIN
 */
export function extractAmazonAsinsFromInput(input: string): string[] {
  const trimmed = input.trim();
  if (!trimmed) return [];

  // Check URL patterns first
  const urlMatch = trimmed.match(
    /(?:\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/ASIN|product)\/|asin=)([A-Za-z0-9]{10})(?:[/?#&]|$)/i
  );
  if (urlMatch && isStrictAsin(urlMatch[1])) {
    return [urlMatch[1].toUpperCase()];
  }

  // Direct single or comma/space-separated ASIN list (only if EVERY part is a valid ASIN)
  const parts = trimmed
    .split(/[\s,]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length > 0 && parts.length <= 10 && parts.every(isStrictAsin)) {
    return Array.from(new Set(parts.map((p) => p.toUpperCase())));
  }

  return [];
}

export function extractAmazonAsinFromInput(input: string): string | null {
  const asins = extractAmazonAsinsFromInput(input);
  return asins[0] ?? null;
}

export interface CreatorsCatalogRequestPlan {
  operation: AmazonCreatorsOperation;
  url: string;
  body: Record<string, unknown>;
  queryLabel: string;
}

export function buildCreatorsCatalogRequest(params: {
  partnerTag: string;
  marketplace?: string;
  query?: string;
  operation?: "auto" | AmazonCreatorsOperation;
  itemCount?: number;
  resources?: readonly string[];
}): CreatorsCatalogRequestPlan {
  const marketplace = params.marketplace || AMAZON_CA_MARKETPLACE;
  const partnerTag = params.partnerTag.trim();
  const rawQuery = (params.query ?? "").trim();
  const resources = [...(params.resources ?? CREATORS_DEFAULT_RESOURCES)];
  const itemCount = Math.max(1, Math.min(10, Math.round(params.itemCount ?? 3)));

  const extractedAsins = extractAmazonAsinsFromInput(rawQuery);
  const requestedOp = params.operation ?? "auto";

  const useGetItems =
    requestedOp === "getItems" || (requestedOp === "auto" && extractedAsins.length > 0);

  if (useGetItems) {
    const itemIds = extractedAsins.length > 0 ? extractedAsins : rawQuery ? [rawQuery.toUpperCase()] : [];
    return {
      operation: "getItems",
      url: `${CREATORS_CATALOG_BASE_URL}/getItems`,
      queryLabel: itemIds.join(", "),
      body: {
        itemIds,
        itemIdType: "ASIN",
        marketplace,
        partnerTag,
        resources,
      },
    };
  }

  const keywords = rawQuery || DEFAULT_CREATORS_TEST_KEYWORDS;
  return {
    operation: "searchItems",
    url: `${CREATORS_CATALOG_BASE_URL}/searchItems`,
    queryLabel: keywords,
    body: {
      keywords,
      searchIndex: "All",
      itemCount,
      marketplace,
      partnerTag,
      resources,
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function normalizeCreatorsItemSummary(rawItem: unknown): AmazonCreatorsItemSummary | null {
  const item = asRecord(rawItem);
  if (!item) return null;

  const asin = asString(item.asin) ?? asString(item.ASIN);
  if (!asin) return null;

  const itemInfo = asRecord(item.itemInfo);
  const titleObj = asRecord(itemInfo?.title);
  const byLineInfo = asRecord(itemInfo?.byLineInfo);
  const brandObj = asRecord(byLineInfo?.brand);
  const manufacturerObj = asRecord(byLineInfo?.manufacturer);
  const featuresObj = asRecord(itemInfo?.features);
  const featuresRaw = Array.isArray(featuresObj?.displayValues) ? featuresObj.displayValues : [];
  const features = featuresRaw
    .map((f) => asString(f))
    .filter((f): f is string => Boolean(f))
    .slice(0, 5);

  const images = asRecord(item.images);
  const primaryImages = asRecord(images?.primary);
  const largeImage = asRecord(primaryImages?.large);
  const mediumImage = asRecord(primaryImages?.medium);
  const imageUrl = asString(largeImage?.url) ?? asString(mediumImage?.url);

  const offersV2 = asRecord(item.offersV2);
  const listingsRaw = Array.isArray(offersV2?.listings) ? offersV2.listings : [];
  const listings = listingsRaw
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry));
  const preferredListing =
    listings.find((l) => l.isBuyBoxWinner === true) ?? listings[0] ?? null;

  const price = asRecord(preferredListing?.price);
  const priceMoney = asRecord(price?.money);
  const savingBasis = asRecord(price?.savingBasis);
  const savingBasisMoney = asRecord(savingBasis?.money);
  const savings = asRecord(price?.savings);
  const savingsMoney = asRecord(savings?.money);

  const availability = asRecord(preferredListing?.availability);
  const dealDetails = asRecord(preferredListing?.dealDetails);
  const merchantInfo = asRecord(preferredListing?.merchantInfo);

  // Extract official Best Sellers Rank from browseNodeInfo (prefer specific category rank, fallback to root websiteSalesRank)
  const browseNodeInfo = asRecord(item.browseNodeInfo);
  const websiteSalesRank = asRecord(browseNodeInfo?.websiteSalesRank);
  const browseNodesRaw = Array.isArray(browseNodeInfo?.browseNodes) ? browseNodeInfo.browseNodes : [];
  let salesRank: number | null = null;
  let salesRankCategory: string | null = null;
  for (const nodeEntry of browseNodesRaw) {
    const node = asRecord(nodeEntry);
    const rank = asNumber(node?.salesRank);
    if (rank !== null && rank > 0) {
      if (salesRank === null || rank < salesRank) {
        salesRank = Math.round(rank);
        salesRankCategory =
          asString(node?.displayName) ?? asString(node?.contextFreeName) ?? null;
      }
    }
  }
  const rootRank = asNumber(websiteSalesRank?.salesRank);
  if (salesRank === null && rootRank !== null && rootRank > 0) {
    salesRank = Math.round(rootRank);
    salesRankCategory =
      asString(websiteSalesRank?.displayName) ??
      asString(websiteSalesRank?.contextFreeName) ??
      null;
  }

  // Passively parse customerReviews if Amazon populates it for eligible accounts
  const customerReviews = asRecord(item.customerReviews);
  const starRatingObj = asRecord(customerReviews?.starRating);
  const starRating =
    asNumber(starRatingObj?.value) ?? asNumber(customerReviews?.starRating) ?? null;
  const reviewCount = asNumber(customerReviews?.count) ?? null;

  return {
    asin,
    parentAsin: asString(item.parentASIN) ?? asString(item.parentAsin),
    title: asString(titleObj?.displayValue) ?? asin,
    brand: asString(brandObj?.displayValue) ?? asString(manufacturerObj?.displayValue),
    detailPageUrl: asString(item.detailPageURL) ?? asString(item.detailPageUrl),
    imageUrl,
    priceDisplay: asString(priceMoney?.displayAmount) ?? asString(price?.displayAmount),
    priceAmount: asNumber(priceMoney?.amount) ?? asNumber(price?.amount),
    currency: asString(priceMoney?.currency) ?? asString(price?.currency),
    savingBasisDisplay:
      asString(savingBasisMoney?.displayAmount) ?? asString(savingBasis?.displayAmount),
    savingsAmountDisplay:
      asString(savingsMoney?.displayAmount) ?? asString(savings?.displayAmount),
    savingsPercent: asNumber(savings?.percentage),
    availability: asString(availability?.message) ?? asString(availability?.type),
    dealBadge: asString(dealDetails?.badge),
    dealStartTime: asString(dealDetails?.startTime),
    dealEndTime: asString(dealDetails?.endTime),
    dealPercentClaimed: asNumber(dealDetails?.percentClaimed),
    merchantName: asString(merchantInfo?.name),
    isBuyBoxWinner:
      typeof preferredListing?.isBuyBoxWinner === "boolean"
        ? preferredListing.isBuyBoxWinner
        : null,
    features,
    salesRank,
    salesRankCategory,
    starRating,
    reviewCount: reviewCount !== null ? Math.round(reviewCount) : null,
  };
}

/**
 * Ensures any Amazon.ca / Amazon.com product URL carries the currently configured AMAZON_PARTNER_TAG,
 * preventing stale cached store IDs from lingering after secret rotation.
 */
export function applyAmazonPartnerTagToUrl(
  rawUrl: string | null | undefined,
  asin?: string | null,
  partnerTag?: string | null
): string | null {
  const cleanTag = partnerTag?.trim() ?? "";
  const cleanAsin = asin?.trim().toUpperCase() ?? "";
  const raw = rawUrl?.trim() ?? "";

  if (!raw) {
    if (!cleanAsin) return null;
    return cleanTag
      ? `https://www.amazon.ca/dp/${cleanAsin}?tag=${encodeURIComponent(cleanTag)}&linkCode=osi&th=1&psc=1`
      : `https://www.amazon.ca/dp/${cleanAsin}`;
  }

  if (!cleanTag) return raw;

  try {
    const parsed = new URL(raw);
    if (/(^|\.)amazon\.(ca|com)$/i.test(parsed.hostname)) {
      for (const key of Array.from(parsed.searchParams.keys())) {
        if (key.toLowerCase() === "tag") parsed.searchParams.delete(key);
      }
      parsed.searchParams.set("tag", cleanTag);
      return parsed.toString();
    }
  } catch {
    if (cleanAsin) {
      return `https://www.amazon.ca/dp/${cleanAsin}?tag=${encodeURIComponent(cleanTag)}&linkCode=osi&th=1&psc=1`;
    }
  }
  return raw;
}

export function retagCreatorsItem(
  item: AmazonCreatorsItemSummary,
  partnerTag?: string | null
): AmazonCreatorsItemSummary {
  const nextUrl = applyAmazonPartnerTagToUrl(item.detailPageUrl, item.asin, partnerTag);
  if (nextUrl === item.detailPageUrl) return item;
  return {
    ...item,
    detailPageUrl: nextUrl,
  };
}

export function retagCreatorsItems(
  items: AmazonCreatorsItemSummary[],
  partnerTag?: string | null
): AmazonCreatorsItemSummary[] {
  const cleanTag = partnerTag?.trim() ?? "";
  if (!cleanTag || items.length === 0) return items;
  return items.map((it) => retagCreatorsItem(it, cleanTag));
}

interface TokenFetchSuccess {
  accessToken: string;
  expiresIn: number;
  authVersion: AmazonCreatorsAuthVersion;
  tokenEndpoint: string;
  fromCache: boolean;
}

function encodeBasicAuth(id: string, secret: string): string {
  const bytes = new TextEncoder().encode(`${id}:${secret}`);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function formatTokenError(status: number, bodyText: string): string {
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: string;
      error_description?: string;
      message?: string;
    };
    const parts = [parsed.error, parsed.error_description || parsed.message].filter(Boolean);
    if (parts.length > 0) return `HTTP ${status} (${parts.join(": ")})`;
  } catch {
    // ignore JSON parse failure
  }
  const snippet = bodyText.replace(/\s+/g, " ").trim().slice(0, 180);
  return snippet ? `HTTP ${status} (${snippet})` : `HTTP ${status}`;
}

export async function fetchAmazonCreatorsAccessToken(
  credentialId: string,
  credentialSecret: string,
  options?: { forceRefresh?: boolean }
): Promise<TokenFetchSuccess> {
  const cacheKey = `${credentialId}::${AMAZON_CA_MARKETPLACE}`;
  const now = Date.now();
  if (!options?.forceRefresh) {
    const cached = tokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs > now + 60_000) {
      return {
        accessToken: cached.accessToken,
        expiresIn: Math.max(0, Math.round((cached.expiresAtMs - now) / 1000)),
        authVersion: cached.authVersion,
        tokenEndpoint: cached.tokenEndpoint,
        fromCache: true,
      };
    }
  }

  // 1) Try Creators API v3.1 (Login with Amazon JSON client_credentials — default for NA in 2026)
  const v3Res = await fetch(CREATORS_LWA_TOKEN_URL_NA, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: credentialId,
      client_secret: credentialSecret,
      scope: "creatorsapi::default",
    }),
    signal: AbortSignal.timeout(12_000),
  });

  if (v3Res.ok) {
    const data = (await v3Res.json()) as { access_token?: string; expires_in?: number };
    if (data.access_token) {
      const expiresIn = typeof data.expires_in === "number" ? data.expires_in : 3600;
      tokenCache.set(cacheKey, {
        accessToken: data.access_token,
        authVersion: "3.1",
        tokenEndpoint: CREATORS_LWA_TOKEN_URL_NA,
        expiresIn,
        expiresAtMs: now + expiresIn * 1000,
      });
      return {
        accessToken: data.access_token,
        expiresIn,
        authVersion: "3.1",
        tokenEndpoint: CREATORS_LWA_TOKEN_URL_NA,
        fromCache: false,
      };
    }
  }

  const v3ErrText = await v3Res.text().catch(() => "");
  const v3ErrSummary = formatTokenError(v3Res.status, v3ErrText);

  // 2) Fallback to legacy Creators API v2.1 (Cognito OAuth2 Basic Auth) when v3.1 rejects client credentials
  if (v3Res.status === 400 || v3Res.status === 401) {
    const formBody = new URLSearchParams({
      grant_type: "client_credentials",
      scope: "creatorsapi/default",
    }).toString();

    const v2Res = await fetch(CREATORS_COGNITO_TOKEN_URL_NA, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${encodeBasicAuth(credentialId, credentialSecret)}`,
        Accept: "application/json",
      },
      body: formBody,
      signal: AbortSignal.timeout(12_000),
    });

    if (v2Res.ok) {
      const data = (await v2Res.json()) as { access_token?: string; expires_in?: number };
      if (data.access_token) {
        const expiresIn = typeof data.expires_in === "number" ? data.expires_in : 3600;
        tokenCache.set(cacheKey, {
          accessToken: data.access_token,
          authVersion: "2.1",
          tokenEndpoint: CREATORS_COGNITO_TOKEN_URL_NA,
          expiresIn,
          expiresAtMs: now + expiresIn * 1000,
        });
        return {
          accessToken: data.access_token,
          expiresIn,
          authVersion: "2.1",
          tokenEndpoint: CREATORS_COGNITO_TOKEN_URL_NA,
          fromCache: false,
        };
      }
    }

    const v2ErrText = await v2Res.text().catch(() => "");
    const v2ErrSummary = formatTokenError(v2Res.status, v2ErrText);
    throw new Error(
      `無法取得 Amazon Creators API Token（v3.1 LwA：${v3ErrSummary}；v2.1 Cognito：${v2ErrSummary}）`
    );
  }

  throw new Error(`無法取得 Amazon Creators API Token（v3.1 LwA：${v3ErrSummary}）`);
}

function buildCatalogAuthHeader(accessToken: string, authVersion: AmazonCreatorsAuthVersion): string {
  return authVersion === "2.1" ? `Bearer ${accessToken}, Version 2.1` : `Bearer ${accessToken}`;
}

function extractApiErrorMessage(raw: unknown, httpStatus: number): string {
  const obj = asRecord(raw);
  if (obj) {
    const directMessage = asString(obj.message) ?? asString(obj.Message);
    const directType = asString(obj.__type) ?? asString(obj.type) ?? asString(obj.reason);
    if (directMessage || directType) {
      return `HTTP ${httpStatus} — ${[directType, directMessage].filter(Boolean).join(": ")}`;
    }
    const errors = Array.isArray(obj.errors) ? obj.errors : [];
    const firstErr = asRecord(errors[0]);
    if (firstErr) {
      const code = asString(firstErr.code) ?? asString(firstErr.Code);
      const msg = asString(firstErr.message) ?? asString(firstErr.Message);
      if (code || msg) {
        return `HTTP ${httpStatus} — ${[code, msg].filter(Boolean).join(": ")}`;
      }
    }
  }
  return `Amazon Creators API 回傳 HTTP ${httpStatus}`;
}

export async function testAmazonCreatorsConnection(
  env: WorkerEnv,
  options?: {
    query?: string;
    operation?: "auto" | AmazonCreatorsOperation;
    itemCount?: number;
  }
): Promise<AmazonCreatorsTestResult> {
  const credentialId = env.AMAZON_CREDENTIAL_ID?.trim() || "";
  const credentialSecret = env.AMAZON_CREDENTIAL_SECRET?.trim() || "";
  const partnerTag = env.AMAZON_PARTNER_TAG?.trim() || "";

  const missing: string[] = [];
  if (!credentialId) missing.push("AMAZON_CREDENTIAL_ID");
  if (!credentialSecret) missing.push("AMAZON_CREDENTIAL_SECRET");
  if (!partnerTag) missing.push("AMAZON_PARTNER_TAG");

  const startedAt = Date.now();
  const plan = buildCreatorsCatalogRequest({
    partnerTag: partnerTag || "missing-tag",
    marketplace: AMAZON_CA_MARKETPLACE,
    query: options?.query,
    operation: options?.operation,
    itemCount: options?.itemCount ?? 3,
  });

  if (missing.length > 0) {
    return {
      ok: false,
      marketplace: AMAZON_CA_MARKETPLACE,
      partnerTag: partnerTag || null,
      authVersion: null,
      operation: plan.operation,
      query: plan.queryLabel,
      latencyMs: Date.now() - startedAt,
      tokenExpiresIn: null,
      httpStatus: null,
      itemCount: 0,
      items: [],
      rawResponse: null,
      error: `尚未設定必要 Secrets：${missing.join("、")}`,
    };
  }

  let token: TokenFetchSuccess;
  try {
    token = await fetchAmazonCreatorsAccessToken(credentialId, credentialSecret);
  } catch (err) {
    return {
      ok: false,
      marketplace: AMAZON_CA_MARKETPLACE,
      partnerTag,
      authVersion: null,
      operation: plan.operation,
      query: plan.queryLabel,
      latencyMs: Date.now() - startedAt,
      tokenExpiresIn: null,
      httpStatus: null,
      itemCount: 0,
      items: [],
      rawResponse: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const executeCatalogCall = async (tok: TokenFetchSuccess) =>
    fetch(plan.url, {
      method: "POST",
      headers: {
        Authorization: buildCatalogAuthHeader(tok.accessToken, tok.authVersion),
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-marketplace": AMAZON_CA_MARKETPLACE,
      },
      body: JSON.stringify(plan.body),
      signal: AbortSignal.timeout(12_000),
    });

  let apiRes = await executeCatalogCall(token);
  if (apiRes.status === 401 && token.fromCache) {
    try {
      token = await fetchAmazonCreatorsAccessToken(credentialId, credentialSecret, {
        forceRefresh: true,
      });
      apiRes = await executeCatalogCall(token);
    } catch (err) {
      return {
        ok: false,
        marketplace: AMAZON_CA_MARKETPLACE,
        partnerTag,
        authVersion: token.authVersion,
        operation: plan.operation,
        query: plan.queryLabel,
        latencyMs: Date.now() - startedAt,
        tokenExpiresIn: token.expiresIn,
        httpStatus: 401,
        itemCount: 0,
        items: [],
        rawResponse: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const rawText = await apiRes.text().catch(() => "");
  let rawJson: unknown = null;
  try {
    rawJson = rawText ? JSON.parse(rawText) : null;
  } catch {
    rawJson = rawText ? { rawText: rawText.slice(0, 2000) } : null;
  }

  const latencyMs = Date.now() - startedAt;

  if (!apiRes.ok) {
    return {
      ok: false,
      marketplace: AMAZON_CA_MARKETPLACE,
      partnerTag,
      authVersion: token.authVersion,
      operation: plan.operation,
      query: plan.queryLabel,
      latencyMs,
      tokenExpiresIn: token.expiresIn,
      httpStatus: apiRes.status,
      itemCount: 0,
      items: [],
      rawResponse: rawJson,
      error: extractApiErrorMessage(rawJson, apiRes.status),
    };
  }

  const root = asRecord(rawJson);
  const resultContainer =
    plan.operation === "getItems" ? asRecord(root?.itemsResult) : asRecord(root?.searchResult);
  const rawItems = Array.isArray(resultContainer?.items) ? resultContainer.items : [];
  const items = retagCreatorsItems(
    rawItems
      .map((entry) => normalizeCreatorsItemSummary(entry))
      .filter((entry): entry is AmazonCreatorsItemSummary => Boolean(entry)),
    partnerTag
  );

  const apiErrors = Array.isArray(root?.errors) ? root.errors : [];
  const totalResultCount = asNumber(resultContainer?.totalResultCount);

  return {
    ok: true,
    marketplace: AMAZON_CA_MARKETPLACE,
    partnerTag,
    authVersion: token.authVersion,
    operation: plan.operation,
    query: plan.queryLabel,
    latencyMs,
    tokenExpiresIn: token.expiresIn,
    httpStatus: apiRes.status,
    itemCount: items.length,
    totalResultCount,
    items,
    errors: apiErrors.length > 0 ? apiErrors : undefined,
    rawResponse: rawJson,
  };
}

// ========================
// Circuit Breaker & Graceful Fallback (when account loses Creators API eligibility or hits rate limits)
// ========================

const COOLDOWN_INELIGIBLE_MS = 24 * 60 * 60 * 1000; // 24 hours on 401/403 / AssociateNotEligible
const COOLDOWN_RATE_LIMIT_MS = 2 * 60 * 1000; // 2 minutes on non-search 429 TooManyRequests
const COOLDOWN_TRANSIENT_MS = 2 * 60 * 1000; // 2 minutes on transient network errors

export const AMAZON_CREATORS_SETTING_KEYS = [
  "amazon_creators_enabled",
  "amazon_creators_cooldown_until",
  "amazon_creators_cooldown_reason",
  "amazon_creators_last_error",
  "amazon_creators_last_success_at",
] as const;

export function hasAmazonCreatorsCredentials(env: Partial<WorkerEnv>): boolean {
  return Boolean(
    env.AMAZON_CREDENTIAL_ID?.trim() &&
      env.AMAZON_CREDENTIAL_SECRET?.trim() &&
      env.AMAZON_PARTNER_TAG?.trim()
  );
}

export function computeAmazonCreatorsRuntimeState(
  env: Partial<WorkerEnv>,
  raw: {
    enabled: boolean;
    cooldownUntil: string | null;
    cooldownReason: AmazonCreatorsCooldownReason | null;
    lastError: string | null;
    lastSuccessAt: string | null;
  },
  nowMs: number = Date.now()
): AmazonCreatorsRuntimeState {
  const configured = hasAmazonCreatorsCredentials(env);
  if (!configured) {
    return {
      status: "unconfigured",
      enabled: raw.enabled,
      configured: false,
      cooldownUntil: null,
      cooldownReason: null,
      lastError: null,
      lastSuccessAt: raw.lastSuccessAt,
    };
  }

  if (!raw.enabled) {
    return {
      status: "disabled",
      enabled: false,
      configured: true,
      cooldownUntil: null,
      cooldownReason: null,
      lastError: raw.lastError,
      lastSuccessAt: raw.lastSuccessAt,
    };
  }

  const cooldownMs = raw.cooldownUntil ? Date.parse(raw.cooldownUntil) : Number.NaN;
  if (Number.isFinite(cooldownMs) && cooldownMs > nowMs) {
    return {
      status: "cooldown",
      enabled: true,
      configured: true,
      cooldownUntil: raw.cooldownUntil,
      cooldownReason: raw.cooldownReason ?? "error",
      lastError: raw.lastError,
      lastSuccessAt: raw.lastSuccessAt,
    };
  }

  return {
    status: "active",
    enabled: true,
    configured: true,
    cooldownUntil: null,
    cooldownReason: null,
    lastError: raw.lastError,
    lastSuccessAt: raw.lastSuccessAt,
  };
}

export async function getAmazonCreatorsRuntimeState(
  db: D1Database,
  env: Partial<WorkerEnv>,
  nowMs: number = Date.now()
): Promise<AmazonCreatorsRuntimeState> {
  const { results } = await db
    .prepare(
      `SELECT key, value FROM system_settings
       WHERE key IN (
         'amazon_creators_enabled',
         'amazon_creators_cooldown_until',
         'amazon_creators_cooldown_reason',
         'amazon_creators_last_error',
         'amazon_creators_last_success_at'
       )`
    )
    .all<{ key: string; value: string }>();

  const map = new Map((results ?? []).map((r) => [r.key, r.value]));
  const reasonRaw = map.get("amazon_creators_cooldown_reason")?.trim();
  const cooldownReason: AmazonCreatorsCooldownReason | null =
    reasonRaw === "ineligible" || reasonRaw === "rate_limit" || reasonRaw === "error"
      ? reasonRaw
      : null;

  return computeAmazonCreatorsRuntimeState(
    env,
    {
      enabled: (map.get("amazon_creators_enabled") ?? "true") !== "false",
      cooldownUntil: map.get("amazon_creators_cooldown_until")?.trim() || null,
      cooldownReason,
      lastError: map.get("amazon_creators_last_error")?.trim() || null,
      lastSuccessAt: map.get("amazon_creators_last_success_at")?.trim() || null,
    },
    nowMs
  );
}

export function classifyAmazonCreatorsFailure(
  httpStatus: number | null,
  errorMessage: string
): { reason: AmazonCreatorsCooldownReason; cooldownMs: number } {
  const msg = errorMessage || "";
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    /AssociateNotEligible|AccessDenied|AccountNotApproved|InvalidAssociate|Unauthorized|Forbidden|NotEligible|InvalidPartnerTag|invalid_client|無法取得 Amazon Creators API Token/i.test(
      msg
    )
  ) {
    return { reason: "ineligible", cooldownMs: COOLDOWN_INELIGIBLE_MS };
  }

  if (httpStatus === 429 || /TooManyRequests|Throttled|RateLimit/i.test(msg)) {
    return { reason: "rate_limit", cooldownMs: COOLDOWN_RATE_LIMIT_MS };
  }

  return { reason: "error", cooldownMs: COOLDOWN_TRANSIENT_MS };
}

export async function recordAmazonCreatorsSuccess(
  db: D1Database,
  now: Date = new Date()
): Promise<void> {
  await upsertSettingsBatch(db, [
    ["amazon_creators_cooldown_until", ""],
    ["amazon_creators_cooldown_reason", ""],
    ["amazon_creators_last_error", ""],
    ["amazon_creators_last_success_at", now.toISOString()],
  ]);
}

export async function resetAmazonCreatorsCooldown(db: D1Database): Promise<void> {
  await upsertSettingsBatch(db, [
    ["amazon_creators_cooldown_until", ""],
    ["amazon_creators_cooldown_reason", ""],
    ["amazon_creators_last_error", ""],
  ]);
}

export async function recordAmazonCreatorsFailure(
  db: D1Database,
  httpStatus: number | null,
  errorMessage: string,
  now: Date = new Date()
): Promise<{ reason: AmazonCreatorsCooldownReason; cooldownUntil: string }> {
  const { reason, cooldownMs } = classifyAmazonCreatorsFailure(httpStatus, errorMessage);
  const cooldownUntil = new Date(now.getTime() + cooldownMs).toISOString();
  const safeMsg = errorMessage.slice(0, 400);

  await upsertSettingsBatch(db, [
    ["amazon_creators_cooldown_until", cooldownUntil],
    ["amazon_creators_cooldown_reason", reason],
    ["amazon_creators_last_error", safeMsg],
  ]);

  const notice =
    reason === "ineligible"
      ? `Amazon Creators API 權限／資格異常（${safeMsg}），已暫停呼叫 24 小時（可隨時於設定頁重新檢測恢復）`
      : reason === "rate_limit"
        ? `Amazon Creators API 觸發速率上限（${safeMsg}），暫停呼叫 2 分鐘後自動重試`
        : `Amazon Creators API 暫時異常（${safeMsg}），暫緩 2 分鐘後自動重試`;

  await writeLog(db, "warn", "amazon", notice, {
    reason,
    httpStatus,
    cooldownUntil,
  });

  return { reason, cooldownUntil };
}

export function describeCreatorsFallbackReason(state: AmazonCreatorsRuntimeState): string | null {
  if (state.status === "active") return null;
  if (state.status === "unconfigured") {
    return "尚未設定 Amazon Creators API 金鑰，請先於 Cloudflare Secrets 完成設定。";
  }
  if (state.status === "disabled") {
    return "已在設定頁手動停用 Amazon Creators API，可於「設定 → Amazon」隨時重新啟用。";
  }
  if (state.cooldownReason === "ineligible") {
    return "Amazon Creators API 目前未符使用資格或權限驗證失敗，已暫時進入冷卻（可於設定頁重新檢測恢復）。";
  }
  if (state.cooldownReason === "rate_limit") {
    return "Amazon Creators API 暫時達到速率上限，已自動暫緩 2 分鐘後恢復。";
  }
  return "Amazon Creators API 暫時無法連線，請稍後重試或於設定頁解除冷卻。";
}

// ========================
// Product Formatting & Stock Helpers
// ========================

export function isCreatorsItemOutOfStock(item: AmazonCreatorsItemSummary): boolean {
  const avail = (item.availability ?? "").trim();
  if (/out\s*of\s*stock|unavailable|temporarily\s*out/i.test(avail)) {
    return true;
  }
  // If no price is returned and availability does not explicitly indicate in stock, treat as unavailable
  if (item.priceAmount === null && !/in\s*stock|usually\s*ships/i.test(avail)) {
    return true;
  }
  return false;
}

export function buildCreatorsPriceSummary(item: AmazonCreatorsItemSummary): string {
  const parts: string[] = [];
  if (item.priceDisplay) {
    parts.push(`現價 ${item.priceDisplay}`);
  }
  if (item.savingBasisDisplay) {
    parts.push(`原價 ${item.savingBasisDisplay}`);
  }
  if (typeof item.savingsPercent === "number" && item.savingsPercent > 0) {
    const savedExtra = item.savingsAmountDisplay ? ` / 省 ${item.savingsAmountDisplay}` : "";
    parts.push(`減 ${Math.round(item.savingsPercent)}%${savedExtra}`);
  }
  if (item.dealBadge) {
    parts.push(item.dealBadge);
  }
  return parts.join("｜");
}

export function buildCreatorsFeaturesText(item: AmazonCreatorsItemSummary): string {
  if (!item.features || item.features.length === 0) return "";
  return item.features
    .slice(0, 5)
    .map((feat) => `- ${feat}`)
    .join("\n")
    .trim();
}

export function buildCreatorsProductInfoText(
  item: AmazonCreatorsItemSummary,
  fallbackPriceSummary?: string
): string {
  const lines: string[] = [];
  const priceLine = buildCreatorsPriceSummary(item) || (fallbackPriceSummary?.trim() ?? "");
  if (priceLine) lines.push(priceLine);

  const metaBits: string[] = [];
  if (item.brand) metaBits.push(`品牌：${item.brand}`);
  if (item.availability) metaBits.push(`庫存：${item.availability}`);
  if (item.merchantName) metaBits.push(`賣家：${item.merchantName}`);
  if (metaBits.length > 0) {
    lines.push(metaBits.join("｜"));
  }

  if (item.features.length > 0) {
    lines.push("商品重點：");
    for (const feat of item.features.slice(0, 5)) {
      lines.push(`- ${feat}`);
    }
  }

  return lines.join("\n").trim();
}

async function resolveShortAmazonLinkToAsin(input: string): Promise<string | null> {
  const trimmed = input.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== "amzn.to" && host !== "a.co") return null;

  try {
    const res = await fetch(parsed.toString(), {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; YvrJournalBot/1.0)",
      },
      signal: AbortSignal.timeout(5_000),
    });
    const loc = res.headers.get("location");
    if (loc) {
      return extractAmazonAsinFromInput(loc);
    }
  } catch {
    // ignore shortlink lookup errors and let caller fall back cleanly
  }
  return null;
}

async function invokeCreatorsCatalogEndpoint(
  env: WorkerEnv,
  endpoint: "getItems" | "searchItems" | "getVariations",
  body: Record<string, unknown>,
  options?: { gateGapMs?: number }
): Promise<{
  ok: boolean;
  httpStatus: number | null;
  rawJson: unknown;
  error?: string;
}> {
  const credentialId = env.AMAZON_CREDENTIAL_ID?.trim() || "";
  const credentialSecret = env.AMAZON_CREDENTIAL_SECRET?.trim() || "";
  const url = `${CREATORS_CATALOG_BASE_URL}/${endpoint}`;

  let token: TokenFetchSuccess;
  try {
    token = await fetchAmazonCreatorsAccessToken(credentialId, credentialSecret);
  } catch (err) {
    return {
      ok: false,
      httpStatus: 401,
      rawJson: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const gateGapMs = options?.gateGapMs ?? MIN_ISOLATE_CATALOG_GAP_MS;
  const doFetch = async (tok: TokenFetchSuccess) =>
    runWithIsolateCatalogGate(
      () =>
        fetch(url, {
          method: "POST",
          headers: {
            Authorization: buildCatalogAuthHeader(tok.accessToken, tok.authVersion),
            "Content-Type": "application/json",
            Accept: "application/json",
            "x-marketplace": AMAZON_CA_MARKETPLACE,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        }),
      gateGapMs
    );

  let res: Response;
  try {
    res = await doFetch(token);
    if (res.status === 401 && token.fromCache) {
      token = await fetchAmazonCreatorsAccessToken(credentialId, credentialSecret, {
        forceRefresh: true,
      });
      res = await doFetch(token);
    }
  } catch (err) {
    return {
      ok: false,
      httpStatus: null,
      rawJson: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const rawText = await res.text().catch(() => "");
  let rawJson: unknown = null;
  try {
    rawJson = rawText ? JSON.parse(rawText) : null;
  } catch {
    rawJson = null;
  }

  if (!res.ok) {
    return {
      ok: false,
      httpStatus: res.status,
      rawJson,
      error: extractApiErrorMessage(rawJson, res.status),
    };
  }

  return { ok: true, httpStatus: res.status, rawJson };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Batch-enriches up to 30 ASINs (3 batches x 10 ASINs) via Amazon Creators API `getItems`.
 * Respects circuit breaker, 1 TPS rate limit, and Cloudflare Workers Free Tier subrequest caps.
 * Never throws; failures gracefully trigger cooldown to avoid hitting API rate limits.
 */
export async function getAmazonCreatorsItemsBatch(
  env: WorkerEnv,
  db: D1Database,
  asins: string[],
  options?: {
    maxBatches?: number;
    interBatchDelayMs?: number;
    now?: Date;
  }
): Promise<{
  ok: boolean;
  itemsByAsin: Map<string, AmazonCreatorsItemSummary>;
  queriedAsins: string[];
  degraded: boolean;
  fallbackReason: string | null;
  error?: string;
}> {
  const now = options?.now ?? new Date();
  const state = await getAmazonCreatorsRuntimeState(db, env, now.getTime());
  if (state.status !== "active") {
    return {
      ok: false,
      itemsByAsin: new Map(),
      queriedAsins: [],
      degraded: true,
      fallbackReason: describeCreatorsFallbackReason(state),
    };
  }

  const uniqueAsins = Array.from(
    new Set(
      asins
        .map((a) => a.trim().toUpperCase())
        .filter((a) => isStrictAsin(a))
    )
  );
  const maxBatches = Math.max(1, Math.min(5, options?.maxBatches ?? 3));
  const cappedAsins = uniqueAsins.slice(0, maxBatches * 10);
  if (cappedAsins.length === 0) {
    return {
      ok: true,
      itemsByAsin: new Map(),
      queriedAsins: [],
      degraded: false,
      fallbackReason: null,
    };
  }

  const partnerTag = env.AMAZON_PARTNER_TAG!.trim();
  const itemsByAsin = new Map<string, AmazonCreatorsItemSummary>();
  const queriedAsins: string[] = [];
  const delayMs = options?.interBatchDelayMs ?? 1050;

  for (let i = 0; i < cappedAsins.length; i += 10) {
    if (i > 0 && delayMs > 0) {
      await sleepMs(delayMs);
    }
    const chunk = cappedAsins.slice(i, i + 10);
    const resp = await invokeCreatorsCatalogEndpoint(env, "getItems", {
      itemIds: chunk,
      itemIdType: "ASIN",
      marketplace: AMAZON_CA_MARKETPLACE,
      partnerTag,
      resources: [...CREATORS_DEFAULT_RESOURCES],
    });

    if (!resp.ok) {
      const errMsg = resp.error || `HTTP ${resp.httpStatus ?? "error"}`;
      await recordAmazonCreatorsFailure(db, resp.httpStatus, errMsg, now);
      return {
        ok: itemsByAsin.size > 0,
        itemsByAsin,
        queriedAsins,
        degraded: true,
        fallbackReason: errMsg,
        error: errMsg,
      };
    }

    queriedAsins.push(...chunk);
    const root = asRecord(resp.rawJson);
    const itemsResult = asRecord(root?.itemsResult);
    const rawItems = Array.isArray(itemsResult?.items) ? itemsResult.items : [];
    for (const rawItem of rawItems) {
      const normalized = normalizeCreatorsItemSummary(rawItem);
      if (normalized) {
        itemsByAsin.set(
          normalized.asin.toUpperCase(),
          retagCreatorsItem(normalized, partnerTag)
        );
      }
    }
  }

  await recordAmazonCreatorsSuccess(db, now);
  return {
    ok: true,
    itemsByAsin,
    queriedAsins,
    degraded: false,
    fallbackReason: null,
  };
}

/**
 * Looks up a single Amazon.ca product by ASIN or URL for real-time price/stock verification
 * and official features/affiliate link hydration inside AmazonEditorModal.
 */
export async function lookupAmazonCreatorsItem(
  env: WorkerEnv,
  db: D1Database,
  query: string,
  options?: { now?: Date; fallbackPriceSummary?: string }
): Promise<AmazonCreatorsLookupResponse> {
  const now = options?.now ?? new Date();
  const state = await getAmazonCreatorsRuntimeState(db, env, now.getTime());

  if (state.status !== "active") {
    return {
      ok: false,
      item: null,
      priceSummary: null,
      productInfoText: null,
      isOutOfStock: false,
      degraded: true,
      fallbackReason: describeCreatorsFallbackReason(state),
      creatorsState: state,
    };
  }

  let asin = extractAmazonAsinFromInput(query);
  if (!asin && /^https?:\/\/(?:amzn\.to|a\.co)\//i.test(query.trim())) {
    asin = await resolveShortAmazonLinkToAsin(query);
  }

  if (!asin) {
    return {
      ok: false,
      item: null,
      priceSummary: null,
      productInfoText: null,
      isOutOfStock: false,
      degraded: false,
      creatorsState: state,
      error: "無法從輸入內容辨識 ASIN，請貼上 10 碼 ASIN 或完整的 amazon.ca 商品網址。",
    };
  }

  const partnerTag = env.AMAZON_PARTNER_TAG!.trim();
  const resp = await invokeCreatorsCatalogEndpoint(env, "getItems", {
    itemIds: [asin],
    itemIdType: "ASIN",
    marketplace: AMAZON_CA_MARKETPLACE,
    partnerTag,
    resources: [...CREATORS_DEFAULT_RESOURCES],
  });

  if (!resp.ok) {
    const errMsg = resp.error || `HTTP ${resp.httpStatus ?? "error"}`;
    await recordAmazonCreatorsFailure(db, resp.httpStatus, errMsg, now);
    const nextState = await getAmazonCreatorsRuntimeState(db, env, now.getTime());
    return {
      ok: false,
      item: null,
      priceSummary: null,
      productInfoText: null,
      isOutOfStock: false,
      degraded: true,
      fallbackReason: describeCreatorsFallbackReason(nextState) ?? errMsg,
      creatorsState: nextState,
      error: errMsg,
    };
  }

  await recordAmazonCreatorsSuccess(db, now);
  const nextState = await getAmazonCreatorsRuntimeState(db, env, now.getTime());

  const root = asRecord(resp.rawJson);
  const itemsResult = asRecord(root?.itemsResult);
  const rawItems = Array.isArray(itemsResult?.items) ? itemsResult.items : [];
  const rawNormalized = rawItems.length > 0 ? normalizeCreatorsItemSummary(rawItems[0]) : null;
  const item = rawNormalized ? retagCreatorsItem(rawNormalized, partnerTag) : null;

  if (!item) {
    return {
      ok: false,
      item: null,
      priceSummary: null,
      productInfoText: null,
      isOutOfStock: false,
      degraded: false,
      creatorsState: nextState,
      error: `Amazon.ca 查無此商品 (${asin})，可能已下架或非加拿大站商品。`,
    };
  }

  return {
    ok: true,
    item,
    priceSummary: buildCreatorsPriceSummary(item) || null,
    productInfoText: buildCreatorsProductInfoText(item, options?.fallbackPriceSummary),
    featuresText: buildCreatorsFeaturesText(item) || null,
    isOutOfStock: isCreatorsItemOutOfStock(item),
    degraded: false,
    creatorsState: nextState,
  };
}

/**
 * Official Amazon.ca catalog search via Creators API `searchItems` (Scheme C).
 * Supports filter-only searches without keywords: sends a keyword-less request first,
 * and if Creators API requires a search term (HTTP 400 MissingParameter / InvalidParameterCombination),
 * transparently retries once with a category-matched broad keyword so dropdown filters work directly.
 */
function storeInL1SearchCache(key: string, entry: CachedSearchResponse): void {
  if (searchResponseCache.size >= SEARCH_L1_CACHE_MAX_ENTRIES) {
    const oldestKey = searchResponseCache.keys().next().value;
    if (oldestKey !== undefined) searchResponseCache.delete(oldestKey);
  }
  searchResponseCache.set(key, entry);
}

async function readAmazonSearchCacheD1(
  db: D1Database,
  cacheKey: string,
  nowMs: number
): Promise<CachedSearchResponse | null> {
  try {
    const stmt = db.prepare(
      `SELECT payload_json, fetched_at, expires_at
       FROM amazon_search_cache
       WHERE cache_key = ?`
    );
    const bound = stmt.bind(cacheKey);
    if (typeof bound.first !== "function") return null;
    const row = await bound.first<{
      payload_json: string;
      fetched_at: string;
      expires_at: string;
    }>();
    if (!row || !row.payload_json) return null;
    const expiresAtMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return null;

    const parsed = JSON.parse(row.payload_json) as {
      items?: AmazonCreatorsItemSummary[];
      totalResultCount?: number | null;
      itemPage?: number;
      usedFallbackKeyword?: string | null;
    };
    if (!Array.isArray(parsed.items)) return null;

    return {
      items: parsed.items,
      totalResultCount: typeof parsed.totalResultCount === "number" ? parsed.totalResultCount : null,
      itemPage: typeof parsed.itemPage === "number" ? parsed.itemPage : 1,
      usedFallbackKeyword:
        typeof parsed.usedFallbackKeyword === "string" ? parsed.usedFallbackKeyword : null,
      fetchedAtIso: row.fetched_at,
      expiresAtMs,
    };
  } catch {
    return null;
  }
}

async function writeAmazonSearchCacheD1(
  db: D1Database,
  params: {
    cacheKey: string;
    searchIndex: string;
    items: AmazonCreatorsItemSummary[];
    totalResultCount: number | null;
    itemPage: number;
    usedFallbackKeyword: string | null;
    fetchedAtIso: string;
    expiresAtIso: string;
  }
): Promise<void> {
  try {
    const payloadJson = JSON.stringify({
      items: params.items,
      totalResultCount: params.totalResultCount,
      itemPage: params.itemPage,
      usedFallbackKeyword: params.usedFallbackKeyword,
    });
    const bound = db
      .prepare(
        `INSERT INTO amazon_search_cache (cache_key, search_index, payload_json, fetched_at, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           search_index = excluded.search_index,
           payload_json = excluded.payload_json,
           fetched_at = excluded.fetched_at,
           expires_at = excluded.expires_at`
      )
      .bind(
        params.cacheKey,
        params.searchIndex,
        payloadJson,
        params.fetchedAtIso,
        params.expiresAtIso
      );
    if (typeof bound.run === "function") {
      await bound.run();
    }
  } catch {
    // Non-critical cache write failure must never break search responses
  }
}

export async function pruneExpiredAmazonSearchCache(
  db: D1Database,
  now: Date = new Date()
): Promise<number> {
  try {
    const bound = db
      .prepare(`DELETE FROM amazon_search_cache WHERE expires_at < ?`)
      .bind(now.toISOString());
    if (typeof bound.run !== "function") return 0;
    const res = await bound.run();
    return Number(res.meta?.changes ?? 0);
  } catch {
    return 0;
  }
}

export async function searchAmazonCreatorsItems(
  env: WorkerEnv,
  db: D1Database,
  params: {
    keywords?: string;
    brand?: string;
    searchIndex?: string;
    minSavingPercent?: number;
    sortBy?: AmazonCreatorsSortBy;
    itemCount?: number;
    itemPage?: number;
    forceRefresh?: boolean;
    cacheTtlMs?: number;
    retryDelayMs?: number;
    now?: Date;
  }
): Promise<AmazonCreatorsSearchResponse> {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const itemPage = Math.max(1, Math.min(10, Math.round(params.itemPage ?? 1)));
  const state = await getAmazonCreatorsRuntimeState(db, env, nowMs);

  if (state.status !== "active") {
    return {
      ok: false,
      items: [],
      totalResultCount: null,
      itemPage,
      degraded: true,
      fallbackReason: describeCreatorsFallbackReason(state),
      creatorsState: state,
    };
  }

  const keywords = (params.keywords ?? "").trim();
  const brand = (params.brand ?? "").trim();
  const searchIndex = normalizeAmazonCaSearchIndex(params.searchIndex);
  const hasMinDiscount =
    typeof params.minSavingPercent === "number" &&
    Number.isFinite(params.minSavingPercent) &&
    params.minSavingPercent >= 1 &&
    params.minSavingPercent <= 99;

  // Direct ASIN or Amazon.ca URL lookup so pasting a product code/link into the search bar finds it immediately
  if (keywords && !brand && itemPage === 1) {
    const directAsin = extractAmazonAsinFromInput(keywords);
    if (directAsin) {
      const lookupRes = await lookupAmazonCreatorsItem(env, db, directAsin, { now });
      if (!lookupRes.ok) {
        return {
          ok: false,
          items: [],
          totalResultCount: 0,
          itemPage: 1,
          usedFallbackKeyword: null,
          degraded: lookupRes.degraded,
          fallbackReason: lookupRes.fallbackReason,
          creatorsState: lookupRes.creatorsState,
          error: lookupRes.error,
        };
      }
      return {
        ok: true,
        items: lookupRes.item ? [lookupRes.item] : [],
        totalResultCount: lookupRes.item ? 1 : 0,
        itemPage: 1,
        usedFallbackKeyword: null,
        cached: false,
        cachedAt: now.toISOString(),
        degraded: false,
        creatorsState: lookupRes.creatorsState,
      };
    }
  }

  // Explicit sort: for keyword searches without an explicit sort, use "Relevance" so Amazon ranks
  // matching products first instead of falling back to category bestsellers ("Featured").
  const rawSort = (params.sortBy ?? "").trim();
  const effectiveSort = rawSort || (keywords ? "Relevance" : "");
  const itemCount = Math.max(1, Math.min(10, Math.round(params.itemCount ?? 10)));
  const normalizedMinSaving = hasMinDiscount ? Math.round(params.minSavingPercent!) : 0;

  let usedFallbackKeyword: string | null = null;
  let effectiveKeywords = keywords;
  if (!effectiveKeywords && !brand) {
    const fallbackKw = CATEGORY_FALLBACK_KEYWORDS[searchIndex] || "deal";
    effectiveKeywords = fallbackKw;
    usedFallbackKeyword = fallbackKw;
  }

  const currentPartnerTag = env.AMAZON_PARTNER_TAG!.trim();

  // Two-tier cache key: L1 in-isolate memory (5m) + L2 global D1 amazon_search_cache (30m / 35m pre-warmed)
  const edgeCacheKey = [
    searchIndex,
    effectiveKeywords.toLowerCase(),
    brand.toLowerCase(),
    String(normalizedMinSaving),
    effectiveSort,
    String(itemCount),
    String(itemPage),
  ].join("::");

  if (!params.forceRefresh) {
    const l1Cached = searchResponseCache.get(edgeCacheKey);
    if (l1Cached && l1Cached.expiresAtMs > nowMs) {
      return {
        ok: true,
        items: retagCreatorsItems(l1Cached.items, currentPartnerTag),
        totalResultCount: l1Cached.totalResultCount,
        itemPage: l1Cached.itemPage,
        usedFallbackKeyword: l1Cached.usedFallbackKeyword,
        cached: true,
        cachedAt: l1Cached.fetchedAtIso,
        degraded: false,
        creatorsState: state,
      };
    }

    const d1Cached = await readAmazonSearchCacheD1(db, edgeCacheKey, nowMs);
    if (d1Cached) {
      const retaggedItems = retagCreatorsItems(d1Cached.items, currentPartnerTag);
      storeInL1SearchCache(edgeCacheKey, {
        ...d1Cached,
        items: retaggedItems,
        expiresAtMs: Math.min(d1Cached.expiresAtMs, nowMs + SEARCH_L1_CACHE_TTL_MS),
      });
      return {
        ok: true,
        items: retaggedItems,
        totalResultCount: d1Cached.totalResultCount,
        itemPage: d1Cached.itemPage,
        usedFallbackKeyword: d1Cached.usedFallbackKeyword,
        cached: true,
        cachedAt: d1Cached.fetchedAtIso,
        degraded: false,
        creatorsState: state,
      };
    }
  }

  // Amazon.ca's Luggage SearchIndex shard persistently returns HTTP 500 on Creators API,
  // which previously triggered 2-3 back-to-back retries and tripped the 1-TPS HTTP 429 limit.
  // Route it directly to searchIndex="All" with targeted luggage keywords in a single call.
  const useDirectAllFallback = searchIndex === "Luggage";
  const effectiveApiSearchIndex = useDirectAllFallback ? "All" : searchIndex;
  let effectiveApiKeywords = effectiveKeywords;
  if (useDirectAllFallback) {
    const categoryKw = CATEGORY_FALLBACK_KEYWORDS[searchIndex] || "luggage suitcase travel bag";
    effectiveApiKeywords = keywords
      ? /\bluggage|suitcase|carry[- ]?on|travel\s*bag|backpack\b/i.test(keywords)
        ? keywords
        : `${keywords} luggage`
      : categoryKw;
  }

  const baseBody: Record<string, unknown> = {
    searchIndex: effectiveApiSearchIndex,
    itemCount,
    itemPage,
    marketplace: AMAZON_CA_MARKETPLACE,
    partnerTag: currentPartnerTag,
    resources: [...CREATORS_SEARCH_RESOURCES],
  };

  if (effectiveApiKeywords) {
    baseBody.keywords = effectiveApiKeywords;
  }
  if (brand) {
    baseBody.brand = brand;
  }
  if (normalizedMinSaving >= 1) {
    baseBody.minSavingPercent = normalizedMinSaving;
  }
  if (effectiveSort && !useDirectAllFallback) {
    baseBody.sortBy = effectiveSort;
  } else if (effectiveSort && effectiveSort !== "Featured") {
    baseBody.sortBy = effectiveSort;
  }

  const gateGapMs = params.retryDelayMs === 0 ? 0 : MIN_ISOLATE_CATALOG_GAP_MS;
  let resp = await invokeCreatorsCatalogEndpoint(env, "searchItems", baseBody, { gateGapMs });
  if (!resp.ok && resp.httpStatus === 429) {
    // Transient 1-TPS throttle (e.g. rapid category switch or overlap with background pre-warmer):
    // back off progressively up to 2 retries before returning a query-scoped busy error.
    const retryDelays =
      params.retryDelayMs !== undefined
        ? [params.retryDelayMs, params.retryDelayMs * 2]
        : [1350, 2600];
    for (const delayMs of retryDelays) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      resp = await invokeCreatorsCatalogEndpoint(env, "searchItems", baseBody, { gateGapMs });
      if (resp.ok || resp.httpStatus !== 429) break;
    }
  } else if (
    !resp.ok &&
    resp.httpStatus !== null &&
    resp.httpStatus >= 500 &&
    resp.httpStatus < 600
  ) {
    // Amazon.ca Creators API occasionally returns HTTP 500 on specific SearchIndex shards
    // (e.g. LuxuryBeauty) especially with sortBy="Featured". Fall back in ONE rate-safe call
    // (>= 1.25s gap) directly to searchIndex="All" + category keywords without sortBy="Featured".
    const delayMs = params.retryDelayMs !== undefined ? params.retryDelayMs : 1250;
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const fallbackBody: Record<string, unknown> = { ...baseBody };
    if (fallbackBody.sortBy === "Featured") {
      delete fallbackBody.sortBy;
    }
    if (effectiveApiSearchIndex !== "All") {
      const categoryKw = CATEGORY_FALLBACK_KEYWORDS[searchIndex] || searchIndex.toLowerCase();
      fallbackBody.searchIndex = "All";
      fallbackBody.keywords = keywords ? `${keywords} ${categoryKw}` : categoryKw;
    }
    resp = await invokeCreatorsCatalogEndpoint(env, "searchItems", fallbackBody, { gateGapMs });
    if (!resp.ok && resp.httpStatus === 429) {
      const backoffMs = params.retryDelayMs !== undefined ? params.retryDelayMs : 1500;
      if (backoffMs > 0) await new Promise((resolve) => setTimeout(resolve, backoffMs));
      resp = await invokeCreatorsCatalogEndpoint(env, "searchItems", fallbackBody, { gateGapMs });
    }
  }

  if (!resp.ok) {
    const errMsg = resp.error || `HTTP ${resp.httpStatus ?? "error"}`;
    // HTTP 400 (query validation), HTTP 429 (transient 1-TPS burst), and HTTP 5xx (intermittent
    // Amazon search backend 500) should NOT lock the entire account into a global cooldown.
    const isTransientSearchFailure =
      resp.httpStatus === 400 ||
      resp.httpStatus === 429 ||
      (resp.httpStatus !== null && resp.httpStatus >= 500 && resp.httpStatus < 600);
    if (!isTransientSearchFailure) {
      await recordAmazonCreatorsFailure(db, resp.httpStatus, errMsg, now);
    }
    const nextState = isTransientSearchFailure
      ? state
      : await getAmazonCreatorsRuntimeState(db, env, nowMs);
    return {
      ok: false,
      items: [],
      totalResultCount: null,
      itemPage,
      usedFallbackKeyword,
      degraded: !isTransientSearchFailure,
      fallbackReason: !isTransientSearchFailure
        ? describeCreatorsFallbackReason(nextState) ?? errMsg
        : null,
      creatorsState: nextState,
      error:
        resp.httpStatus === 429
          ? "Amazon API 速率暫時繁忙（每秒上限 1 次），請稍候 2 秒後點擊重試。"
          : isTransientSearchFailure && resp.httpStatus && resp.httpStatus >= 500
            ? `Amazon 搜尋伺服器暫時異常（${errMsg}），請點擊手動更新重試或切換其他分類。`
            : errMsg,
    };
  }

  // Avoid redundant D1 writes + second SELECT on every healthy search:
  // only write to D1 if recovering from a prior error/cooldown or lastSuccessAt is older than 5 min.
  const lastSuccessMs = state.lastSuccessAt ? Date.parse(state.lastSuccessAt) : Number.NaN;
  const shouldPersistSuccess =
    Boolean(state.lastError || state.cooldownUntil || state.cooldownReason) ||
    !Number.isFinite(lastSuccessMs) ||
    nowMs - lastSuccessMs >= SUCCESS_PERSIST_INTERVAL_MS;

  if (shouldPersistSuccess) {
    await recordAmazonCreatorsSuccess(db, now);
  }

  const nextState: AmazonCreatorsRuntimeState = {
    ...state,
    status: "active",
    cooldownUntil: null,
    cooldownReason: null,
    lastError: null,
    lastSuccessAt: shouldPersistSuccess ? now.toISOString() : state.lastSuccessAt,
  };

  const root = asRecord(resp.rawJson);
  const searchResult = asRecord(root?.searchResult);
  const rawItems = Array.isArray(searchResult?.items) ? searchResult.items : [];
  const items = retagCreatorsItems(
    rawItems
      .map((entry) => normalizeCreatorsItemSummary(entry))
      .filter((entry): entry is AmazonCreatorsItemSummary => Boolean(entry)),
    currentPartnerTag
  );
  const totalResultCount = asNumber(searchResult?.totalResultCount);

  const fetchedAtIso = now.toISOString();
  const d1TtlMs = Math.max(SEARCH_L1_CACHE_TTL_MS, params.cacheTtlMs ?? SEARCH_D1_CACHE_TTL_MS);
  const expiresAtIso = new Date(nowMs + d1TtlMs).toISOString();

  // Populate L1 memory cache & L2 cross-node D1 cache
  storeInL1SearchCache(edgeCacheKey, {
    items,
    totalResultCount,
    itemPage,
    usedFallbackKeyword,
    fetchedAtIso,
    expiresAtMs: nowMs + SEARCH_L1_CACHE_TTL_MS,
  });
  await writeAmazonSearchCacheD1(db, {
    cacheKey: edgeCacheKey,
    searchIndex,
    items,
    totalResultCount,
    itemPage,
    usedFallbackKeyword,
    fetchedAtIso,
    expiresAtIso,
  });

  return {
    ok: true,
    items,
    totalResultCount,
    itemPage,
    usedFallbackKeyword,
    cached: false,
    cachedAt: fetchedAtIso,
    degraded: false,
    creatorsState: nextState,
  };
}

/**
 * Background Cron pre-warmer (runs every 30 minutes at 1 TPS pacing) for the 5 favorite categories:
 * Electronics, HomeAndKitchen, HealthPersonalCare, ToolsAndHomeImprovement, Beauty.
 * Warms Page 1 (10 items, Featured sort, user's configured default discount) into D1 `amazon_search_cache`
 * with a 35-minute TTL so every device gets instant <50ms category loads with zero wait.
 */
export async function prewarmAmazonCreatorsFavoriteCategories(
  env: WorkerEnv,
  db: D1Database,
  options?: {
    defaultMinDiscount?: number;
    categories?: readonly AmazonCaSearchIndex[];
    interRequestDelayMs?: number;
    now?: Date;
  }
): Promise<{
  skipped: boolean;
  warmedCount: number;
  failedCount: number;
  prunedCount: number;
  degraded: boolean;
}> {
  const now = options?.now ?? new Date();
  const state = await getAmazonCreatorsRuntimeState(db, env, now.getTime());
  if (state.status !== "active") {
    const prunedCount = await pruneExpiredAmazonSearchCache(db, now);
    return { skipped: true, warmedCount: 0, failedCount: 0, prunedCount, degraded: false };
  }

  const categories = options?.categories ?? AMAZON_PREWARM_CATEGORIES;
  const delayMs = options?.interRequestDelayMs ?? 1200;
  const minSavingPercent =
    typeof options?.defaultMinDiscount === "number" && options.defaultMinDiscount >= 1
      ? Math.min(99, Math.round(options.defaultMinDiscount))
      : undefined;

  let warmedCount = 0;
  let failedCount = 0;
  let degraded = false;

  for (let i = 0; i < categories.length; i++) {
    if (i > 0 && delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    const searchIndex = categories[i];
    const res = await searchAmazonCreatorsItems(env, db, {
      searchIndex,
      minSavingPercent,
      sortBy: "Featured",
      itemCount: 10,
      itemPage: 1,
      forceRefresh: true,
      cacheTtlMs: SEARCH_PREWARM_CACHE_TTL_MS,
      now: options?.now ? new Date(options.now.getTime() + i * Math.max(1000, delayMs)) : new Date(),
    });

    if (res.ok) {
      warmedCount++;
    } else {
      failedCount++;
      if (res.degraded) {
        degraded = true;
        break;
      }
    }
  }

  const prunedCount = await pruneExpiredAmazonSearchCache(db, now);
  return { skipped: false, warmedCount, failedCount, prunedCount, degraded };
}

