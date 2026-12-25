import type {
  AmazonCreatorsAuthVersion,
  AmazonCreatorsCooldownReason,
  AmazonCreatorsDetailsResponse,
  AmazonCreatorsItemSummary,
  AmazonCreatorsLookupResponse,
  AmazonCreatorsOperation,
  AmazonCreatorsRuntimeState,
  AmazonCreatorsSearchResponse,
  AmazonCreatorsSortBy,
  AmazonCreatorsTestResult,
  AmazonCreatorsVariationSummary,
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
  "offersV2.listings.condition",
  "offersV2.listings.type",
  "browseNodeInfo.browseNodes",
  "parentASIN",
] as const;

export const CREATORS_VARIATION_RESOURCES = [
  "variationSummary.price.lowestPrice",
  "variationSummary.price.highestPrice",
  "variationSummary.variationDimension",
] as const;

const CATEGORY_FALLBACK_KEYWORDS: Record<string, string> = {
  All: "deal",
  Electronics: "electronics",
  Computers: "computer",
  HomeAndKitchen: "home kitchen",
  Kitchen: "kitchen",
  Beauty: "beauty",
  HealthPersonalCare: "health",
  Fashion: "fashion",
  SportsAndOutdoors: "sports",
  ToysAndGames: "toys",
  Baby: "baby",
  PetSupplies: "pet",
  OfficeProducts: "office",
  ToolsAndHomeImprovement: "tools",
  VideoGames: "video games",
};

export const DEFAULT_CREATORS_TEST_KEYWORDS = "Sony headphones";

interface CachedToken {
  accessToken: string;
  authVersion: AmazonCreatorsAuthVersion;
  tokenEndpoint: string;
  expiresIn: number;
  expiresAtMs: number;
}

const tokenCache = new Map<string, CachedToken>();

export function clearAmazonCreatorsTokenCache(): void {
  tokenCache.clear();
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
 * - Amazon / CamelCamelCamel product URLs containing /dp/ASIN, /gp/product/ASIN, /gp/aw/d/ASIN, /product/ASIN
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
  const conditionObj = asRecord(preferredListing?.condition);
  const browseNodeInfo = asRecord(item.browseNodeInfo);
  const rawBrowseNodes = Array.isArray(browseNodeInfo?.browseNodes)
    ? browseNodeInfo.browseNodes
    : [];
  const browseNodes = Array.from(
    new Set(
      rawBrowseNodes
        .map((bn) => {
          const rec = asRecord(bn);
          return asString(rec?.displayName) ?? asString(rec?.contextFreeName);
        })
        .filter((name): name is string => Boolean(name))
    )
  ).slice(0, 5);

  const conditionVal = asString(conditionObj?.value);
  const subConditionVal = asString(conditionObj?.subCondition);
  const conditionLabel =
    conditionVal && subConditionVal && subConditionVal !== conditionVal
      ? `${conditionVal} (${subConditionVal})`
      : conditionVal;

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
    savingBasisType:
      asString(savingBasis?.savingBasisTypeLabel) ?? asString(savingBasis?.savingBasisType),
    savingsAmountDisplay:
      asString(savingsMoney?.displayAmount) ?? asString(savings?.displayAmount),
    savingsPercent: asNumber(savings?.percentage),
    availability: asString(availability?.message) ?? asString(availability?.type),
    availabilityType: asString(availability?.type),
    minOrderQuantity: asNumber(availability?.minOrderQuantity),
    maxOrderQuantity: asNumber(availability?.maxOrderQuantity),
    dealBadge: asString(dealDetails?.badge),
    dealAccessType: asString(dealDetails?.accessType),
    dealStartTime: asString(dealDetails?.startTime),
    dealEndTime: asString(dealDetails?.endTime),
    dealPercentClaimed: asNumber(dealDetails?.percentClaimed),
    listingType: asString(preferredListing?.type),
    condition: conditionLabel,
    merchantName: asString(merchantInfo?.name),
    isBuyBoxWinner:
      typeof preferredListing?.isBuyBoxWinner === "boolean"
        ? preferredListing.isBuyBoxWinner
        : null,
    browseNodes,
    features,
  };
}

export function normalizeCreatorsVariationSummary(
  rawJson: unknown,
  fallbackParentAsin?: string | null
): AmazonCreatorsVariationSummary | null {
  const root = asRecord(rawJson);
  const variationsResult = asRecord(root?.variationsResult);
  const summary = asRecord(variationsResult?.variationSummary);
  if (!summary) return null;

  const priceObj = asRecord(summary.price);
  const lowest = asRecord(priceObj?.lowestPrice);
  const lowestMoney = asRecord(lowest?.money);
  const highest = asRecord(priceObj?.highestPrice);
  const highestMoney = asRecord(highest?.money);

  const dimsRaw = Array.isArray(summary.variationDimensions)
    ? summary.variationDimensions
    : Array.isArray(summary.variationDimension)
      ? summary.variationDimension
      : [];
  const variationDimensions = dimsRaw
    .map((d) => {
      if (typeof d === "string") return d.trim();
      const rec = asRecord(d);
      return asString(rec?.displayName) ?? asString(rec?.name);
    })
    .filter((d): d is string => Boolean(d));

  const lowestPriceDisplay =
    asString(lowestMoney?.displayAmount) ?? asString(lowest?.displayAmount);
  const lowestPriceAmount = asNumber(lowestMoney?.amount) ?? asNumber(lowest?.amount);
  const highestPriceDisplay =
    asString(highestMoney?.displayAmount) ?? asString(highest?.displayAmount);
  const highestPriceAmount = asNumber(highestMoney?.amount) ?? asNumber(highest?.amount);
  const currency =
    asString(lowestMoney?.currency) ??
    asString(lowest?.currency) ??
    asString(highestMoney?.currency) ??
    asString(highest?.currency);
  const variationCount = asNumber(summary.variationCount);

  if (
    !lowestPriceDisplay &&
    lowestPriceAmount === null &&
    !highestPriceDisplay &&
    highestPriceAmount === null &&
    variationDimensions.length === 0 &&
    variationCount === null
  ) {
    return null;
  }

  return {
    parentAsin: fallbackParentAsin ?? null,
    variationCount,
    lowestPriceDisplay,
    lowestPriceAmount,
    highestPriceDisplay,
    highestPriceAmount,
    currency,
    variationDimensions,
  };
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
  const items = rawItems
    .map((entry) => normalizeCreatorsItemSummary(entry))
    .filter((entry): entry is AmazonCreatorsItemSummary => Boolean(entry));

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
const COOLDOWN_RATE_LIMIT_MS = 15 * 60 * 1000; // 15 minutes on 429 TooManyRequests
const COOLDOWN_TRANSIENT_MS = 5 * 60 * 1000; // 5 minutes on 5xx / network errors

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
      ? `Amazon Creators API 權限／資格異常（${safeMsg}），已自動切換回 CamelCamelCamel 基礎模式 24 小時（可隨時於設定頁重新檢測恢復）`
      : reason === "rate_limit"
        ? `Amazon Creators API 觸發速率上限（${safeMsg}），暫停呼叫 15 分鐘並維持基礎模式運作`
        : `Amazon Creators API 暫時異常（${safeMsg}），暫緩 5 分鐘後自動重試`;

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
    return "尚未設定 Amazon Creators API 金鑰，目前以 CamelCamelCamel 基礎模式運作。";
  }
  if (state.status === "disabled") {
    return "已在設定頁手動停用 Amazon Creators API，目前以 CamelCamelCamel 基礎模式運作。";
  }
  if (state.cooldownReason === "ineligible") {
    return "Amazon Creators API 目前未符使用資格或權限驗證失敗，已自動降級為 CamelCamelCamel 基礎模式（可於設定頁重新檢測恢復）。";
  }
  if (state.cooldownReason === "rate_limit") {
    return "Amazon Creators API 暫時達到速率上限，已自動暫緩 15 分鐘並維持基礎模式運作。";
  }
  return "Amazon Creators API 暫時無法連線，已自動切換為 CamelCamelCamel 基礎模式。";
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
  body: Record<string, unknown>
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

  const doFetch = async (tok: TokenFetchSuccess) =>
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
    });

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
 * Never throws; failures gracefully trigger cooldown so CamelCamelCamel RSS keeps working.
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
        itemsByAsin.set(normalized.asin.toUpperCase(), normalized);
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

  const resp = await invokeCreatorsCatalogEndpoint(env, "getItems", {
    itemIds: [asin],
    itemIdType: "ASIN",
    marketplace: AMAZON_CA_MARKETPLACE,
    partnerTag: env.AMAZON_PARTNER_TAG!.trim(),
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
  const item = rawItems.length > 0 ? normalizeCreatorsItemSummary(rawItems[0]) : null;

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
 * Fetches rich Creators API details for a single ASIN on demand (triggered from the Info popup),
 * including `variationSummary.price.lowestPrice` and `variationSummary.price.highestPrice`
 * via `getVariations`. When `knownItem` is supplied, skips redundant `getItems` lookup.
 */
export async function getAmazonCreatorsItemDetails(
  env: WorkerEnv,
  db: D1Database,
  params: {
    asin: string;
    knownItem?: AmazonCreatorsItemSummary | null;
    now?: Date;
  }
): Promise<AmazonCreatorsDetailsResponse> {
  const now = params.now ?? new Date();
  const state = await getAmazonCreatorsRuntimeState(db, env, now.getTime());

  if (state.status !== "active") {
    return {
      ok: Boolean(params.knownItem),
      item: params.knownItem ?? null,
      variationSummary: null,
      variationError: null,
      degraded: true,
      fallbackReason: describeCreatorsFallbackReason(state),
      creatorsState: state,
    };
  }

  const asin = extractAmazonAsinFromInput(params.asin);
  if (!asin) {
    return {
      ok: false,
      item: null,
      variationSummary: null,
      degraded: false,
      creatorsState: state,
      error: "無法辨識有效的 10 碼 ASIN",
    };
  }

  const partnerTag = env.AMAZON_PARTNER_TAG!.trim();
  let item = params.knownItem ?? null;
  let calledItemsApi = false;

  if (!item) {
    const itemResp = await invokeCreatorsCatalogEndpoint(env, "getItems", {
      itemIds: [asin],
      itemIdType: "ASIN",
      marketplace: AMAZON_CA_MARKETPLACE,
      partnerTag,
      resources: [...CREATORS_DEFAULT_RESOURCES],
    });
    calledItemsApi = true;

    if (!itemResp.ok) {
      const errMsg = itemResp.error || `HTTP ${itemResp.httpStatus ?? "error"}`;
      if (itemResp.httpStatus !== 400) {
        await recordAmazonCreatorsFailure(db, itemResp.httpStatus, errMsg, now);
      }
      const nextState = await getAmazonCreatorsRuntimeState(db, env, now.getTime());
      return {
        ok: false,
        item: null,
        variationSummary: null,
        degraded: itemResp.httpStatus !== 400,
        fallbackReason: describeCreatorsFallbackReason(nextState) ?? errMsg,
        creatorsState: nextState,
        error: errMsg,
      };
    }

    const root = asRecord(itemResp.rawJson);
    const itemsResult = asRecord(root?.itemsResult);
    const rawItems = Array.isArray(itemsResult?.items) ? itemsResult.items : [];
    item = rawItems.length > 0 ? normalizeCreatorsItemSummary(rawItems[0]) : null;
  }

  if (!item) {
    const nextState = await getAmazonCreatorsRuntimeState(db, env, now.getTime());
    return {
      ok: false,
      item: null,
      variationSummary: null,
      degraded: false,
      creatorsState: nextState,
      error: `Amazon.ca 查無此商品 (${asin})`,
    };
  }

  // Respect Amazon Creators API 1 TPS rate limit if we just called getItems in the same request
  if (calledItemsApi) {
    await sleepMs(1050);
  }

  const targetVariationAsin = item.parentAsin || item.asin;
  let variationSummary: AmazonCreatorsVariationSummary | null = null;
  let variationError: string | null = null;

  const varResp = await invokeCreatorsCatalogEndpoint(env, "getVariations", {
    asin: targetVariationAsin,
    marketplace: AMAZON_CA_MARKETPLACE,
    partnerTag,
    variationCount: 1,
    variationPage: 1,
    resources: [...CREATORS_VARIATION_RESOURCES],
  });

  if (varResp.ok) {
    variationSummary = normalizeCreatorsVariationSummary(varResp.rawJson, item.parentAsin);
    await recordAmazonCreatorsSuccess(db, now);
  } else if (varResp.httpStatus === 400 || varResp.httpStatus === 404) {
    // Non-variant standalone items return HTTP 400 InvalidParameterValue on getVariations;
    // do NOT trip circuit breaker — mark cleanly as no variations.
    variationError = null;
    if (calledItemsApi) {
      await recordAmazonCreatorsSuccess(db, now);
    }
  } else {
    variationError = varResp.error || `HTTP ${varResp.httpStatus ?? "error"}`;
    if (varResp.httpStatus === 401 || varResp.httpStatus === 403 || varResp.httpStatus === 429) {
      await recordAmazonCreatorsFailure(db, varResp.httpStatus, variationError, now);
    }
  }

  const nextState = await getAmazonCreatorsRuntimeState(db, env, now.getTime());
  return {
    ok: true,
    item,
    variationSummary,
    variationError,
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
    now?: Date;
  }
): Promise<AmazonCreatorsSearchResponse> {
  const now = params.now ?? new Date();
  const itemPage = Math.max(1, Math.min(10, Math.round(params.itemPage ?? 1)));
  const state = await getAmazonCreatorsRuntimeState(db, env, now.getTime());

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
  const searchIndex = (params.searchIndex ?? "All").trim() || "All";
  const hasMinDiscount =
    typeof params.minSavingPercent === "number" &&
    Number.isFinite(params.minSavingPercent) &&
    params.minSavingPercent >= 1 &&
    params.minSavingPercent <= 99;
  const hasSort = Boolean(params.sortBy && params.sortBy.trim());

  if (!keywords && !brand && searchIndex === "All" && !hasMinDiscount && !hasSort) {
    return {
      ok: false,
      items: [],
      totalResultCount: null,
      itemPage,
      degraded: false,
      creatorsState: state,
      error: "請輸入關鍵字，或選擇商品分類／最低折扣／排序條件進行搜尋",
    };
  }

  const itemCount = Math.max(1, Math.min(10, Math.round(params.itemCount ?? 10)));
  const baseBody: Record<string, unknown> = {
    searchIndex,
    itemCount,
    itemPage,
    marketplace: AMAZON_CA_MARKETPLACE,
    partnerTag: env.AMAZON_PARTNER_TAG!.trim(),
    resources: [...CREATORS_DEFAULT_RESOURCES],
  };

  if (keywords) {
    baseBody.keywords = keywords;
  }
  if (brand) {
    baseBody.brand = brand;
  }
  if (hasMinDiscount) {
    baseBody.minSavingPercent = Math.round(params.minSavingPercent!);
  }
  if (hasSort) {
    baseBody.sortBy = params.sortBy!.trim();
  }

  let usedFallbackKeyword: string | null = null;
  let resp = await invokeCreatorsCatalogEndpoint(env, "searchItems", baseBody);

  // If caller submitted dropdown filters without keywords and Creators API rejects missing primary
  // search parameter with HTTP 400, retry once with a category-matched broad keyword.
  if (
    !resp.ok &&
    resp.httpStatus === 400 &&
    !keywords &&
    !brand &&
    /MissingParameter|InvalidParameter|at least one|keywords|search parameter/i.test(
      resp.error || ""
    )
  ) {
    const fallbackKw = CATEGORY_FALLBACK_KEYWORDS[searchIndex] || "deal";
    usedFallbackKeyword = fallbackKw;
    resp = await invokeCreatorsCatalogEndpoint(env, "searchItems", {
      ...baseBody,
      keywords: fallbackKw,
    });
  }

  if (!resp.ok) {
    const errMsg = resp.error || `HTTP ${resp.httpStatus ?? "error"}`;
    // HTTP 400 validation errors are query-level issues, not account/outage failures
    if (resp.httpStatus !== 400) {
      await recordAmazonCreatorsFailure(db, resp.httpStatus, errMsg, now);
    }
    const nextState = await getAmazonCreatorsRuntimeState(db, env, now.getTime());
    return {
      ok: false,
      items: [],
      totalResultCount: null,
      itemPage,
      usedFallbackKeyword,
      degraded: resp.httpStatus !== 400,
      fallbackReason: resp.httpStatus !== 400 ? describeCreatorsFallbackReason(nextState) ?? errMsg : null,
      creatorsState: nextState,
      error: errMsg,
    };
  }

  await recordAmazonCreatorsSuccess(db, now);
  const nextState = await getAmazonCreatorsRuntimeState(db, env, now.getTime());

  const root = asRecord(resp.rawJson);
  const searchResult = asRecord(root?.searchResult);
  const rawItems = Array.isArray(searchResult?.items) ? searchResult.items : [];
  const items = rawItems
    .map((entry) => normalizeCreatorsItemSummary(entry))
    .filter((entry): entry is AmazonCreatorsItemSummary => Boolean(entry));
  const totalResultCount = asNumber(searchResult?.totalResultCount);

  return {
    ok: true,
    items,
    totalResultCount,
    itemPage,
    usedFallbackKeyword,
    degraded: false,
    creatorsState: nextState,
  };
}

