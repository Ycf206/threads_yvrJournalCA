import type {
  AmazonCreatorsAuthVersion,
  AmazonCreatorsItemSummary,
  AmazonCreatorsOperation,
  AmazonCreatorsTestResult,
} from "../../shared/types";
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
  "parentASIN",
] as const;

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
    merchantName: asString(merchantInfo?.name),
    isBuyBoxWinner:
      typeof preferredListing?.isBuyBoxWinner === "boolean"
        ? preferredListing.isBuyBoxWinner
        : null,
    features,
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
