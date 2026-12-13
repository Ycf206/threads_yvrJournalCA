import type { SourceConfig } from "../../shared/types";
import { decryptSecret, encryptSecret } from "../lib/crypto";
import { writeLog } from "../lib/logger";
import {
  getAllSettings,
  getMasterEncryptionSecret,
  upsertSettingsBatch,
} from "../lib/settings";
import type { WorkerEnv } from "../types";

export interface CrawledItemCandidate {
  externalId: string | null;
  title: string;
  summary: string;
  url: string;
  affiliateUrl: string | null;
  imageUrl: string | null;
  author: string | null;
  priceText: string | null;
  publishedAt: string | null;
  isEvent?: boolean;
  eventStartDate?: string | null;
  eventEndDate?: string | null;
  metadata: Record<string, unknown>;
}

const TOKEN_ENDPOINTS: Record<string, string> = {
  "3.1": "https://api.amazon.com/auth/o2/token", // North America (US, CA, MX, BR)
  "3.2": "https://api.amazon.co.uk/auth/o2/token", // Europe
  "3.3": "https://api.amazon.co.jp/auth/o2/token", // Far East
};

export function buildAmazonAffiliateUrl(
  asin: string,
  marketplace: string,
  partnerTag: string,
  detailPageUrl?: string
): string {
  const host = marketplace.replace(/^https?:\/\//, "").replace(/\/+$/, "") || "www.amazon.ca";
  if (detailPageUrl) {
    try {
      const url = new URL(detailPageUrl);
      if (partnerTag && !url.searchParams.get("tag")) {
        url.searchParams.set("tag", partnerTag);
      }
      return url.toString();
    } catch {
      // fall through to canonical dp link
    }
  }
  const tagParam = partnerTag ? `?tag=${encodeURIComponent(partnerTag)}` : "";
  return `https://${host}/dp/${encodeURIComponent(asin)}${tagParam}`;
}

export async function getAmazonCreatorsAccessToken(
  db: D1Database,
  env: WorkerEnv,
  forceRefresh = false
): Promise<{ accessToken: string; expiresAt: string; cached: boolean }> {
  const clientId = env.AMAZON_CREDENTIAL_ID;
  const clientSecret = env.AMAZON_CREDENTIAL_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error(
      "缺少 AMAZON_CREDENTIAL_ID 或 AMAZON_CREDENTIAL_SECRET，請先於 Cloudflare Secrets / GitHub Secrets 設定。"
    );
  }

  const settings = await getAllSettings(db, env);
  const masterKey = getMasterEncryptionSecret(env);

  if (!forceRefresh && settings.amazon_oauth_token_encrypted && settings.amazon_oauth_expires_at) {
    const expiresMs = Date.parse(settings.amazon_oauth_expires_at);
    if (Number.isFinite(expiresMs) && expiresMs > Date.now() + 120_000) {
      const decrypted = await decryptSecret(settings.amazon_oauth_token_encrypted, masterKey);
      if (decrypted) {
        return {
          accessToken: decrypted,
          expiresAt: settings.amazon_oauth_expires_at,
          cached: true,
        };
      }
    }
  }

  const version = settings.amazon_credential_version || "3.1";
  const tokenEndpoint = TOKEN_ENDPOINTS[version] ?? TOKEN_ENDPOINTS["3.1"];

  // Try standard JSON body with creatorsapi::default first; fallback to form-urlencoded if rejected
  let tokenResp = await fetch(tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      scope: "creatorsapi::default",
    }),
    signal: AbortSignal.timeout(12_000),
  });

  if (!tokenResp.ok && (tokenResp.status === 400 || tokenResp.status === 415)) {
    const form = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      scope: "creatorsapi::default",
    });
    tokenResp = await fetch(tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(12_000),
    });
  }

  if (!tokenResp.ok) {
    const errText = (await tokenResp.text()).slice(0, 300);
    throw new Error(`Amazon Creators OAuth2 取得 Token 失敗 (HTTP ${tokenResp.status}): ${errText}`);
  }

  const data = (await tokenResp.json()) as {
    access_token?: string;
    expires_in?: number;
  };

  if (!data.access_token) {
    throw new Error("Amazon Creators OAuth2 回應缺少 access_token");
  }

  const expiresIn = Math.max(300, Number(data.expires_in ?? 3600));
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  const encrypted = await encryptSecret(data.access_token, masterKey);

  await upsertSettingsBatch(db, [
    ["amazon_oauth_token_encrypted", encrypted],
    ["amazon_oauth_expires_at", expiresAt],
  ]);

  return {
    accessToken: data.access_token,
    expiresAt,
    cached: false,
  };
}

interface AmazonSearchItem {
  asin?: string;
  detailPageURL?: string;
  images?: {
    primary?: {
      large?: { url?: string; URL?: string };
      medium?: { url?: string; URL?: string };
    };
  };
  itemInfo?: {
    title?: { displayValue?: string; DisplayValue?: string };
    byLineInfo?: { brand?: { displayValue?: string; DisplayValue?: string } };
    features?: { displayValues?: string[]; DisplayValues?: string[] };
  };
  offersV2?: {
    listings?: Array<{
      price?: {
        money?: { amount?: number; currency?: string; displayAmount?: string };
        savingBasis?: {
          money?: { amount?: number; currency?: string; displayAmount?: string };
          savingBasisTypeLabel?: string;
        };
        savings?: {
          percentage?: number;
          money?: { displayAmount?: string };
        };
      };
      merchantInfo?: { name?: string };
    }>;
  };
}

export async function fetchAmazonDeals(
  db: D1Database,
  env: WorkerEnv,
  config: SourceConfig
): Promise<CrawledItemCandidate[]> {
  const settings = await getAllSettings(db, env);
  const marketplace = config.marketplace || settings.amazon_marketplace || "www.amazon.ca";
  const partnerTag = config.partnerTag || settings.amazon_partner_tag || env.AMAZON_PARTNER_TAG || "";

  if (!partnerTag) {
    throw new Error(
      "尚未設定 Amazon Associate Partner Tag（例如 yourtag-20），請到「設定」或環境變數 AMAZON_PARTNER_TAG 填寫。"
    );
  }

  const { accessToken } = await getAmazonCreatorsAccessToken(db, env);

  const itemCount = Math.max(1, Math.min(10, Number(config.maxItems ?? 10)));
  const payload: Record<string, unknown> = {
    keywords: config.keywords?.trim() || "deals",
    searchIndex: config.searchIndex?.trim() || "All",
    itemCount,
    marketplace,
    partnerTag,
    partnerType: "Associates",
    resources: [
      "images.primary.large",
      "images.primary.medium",
      "itemInfo.title",
      "itemInfo.byLineInfo",
      "itemInfo.features",
      "offersV2.listings.price",
      "offersV2.listings.merchantInfo",
    ],
  };

  if (config.minSavingPercent && config.minSavingPercent > 0) {
    payload.minSavingPercent = Math.min(90, Math.max(1, Math.floor(config.minSavingPercent)));
  }
  if (config.sortBy) {
    payload.sortBy = config.sortBy;
  }

  const response = await fetch("https://creatorsapi.amazon/catalog/v1/searchItems", {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      Authorization: `Bearer ${accessToken}`,
      "x-marketplace": marketplace,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const errBody = (await response.text()).slice(0, 400);
    await writeLog(db, "error", "amazon", `Amazon Creators API SearchItems 失敗 (${response.status})`, {
      marketplace,
      keywords: payload.keywords,
      error: errBody,
    });
    if (response.status === 403 && errBody.includes("AssociateNotEligible")) {
      throw new Error(
        "Amazon Associates 帳號尚未符合 Creators API 資格：需於過去 30 天內累積至少 10 筆合格出貨訂單（達標後約 48 小時會自動恢復，建議先暫停此來源）。"
      );
    }
    throw new Error(`Amazon Creators API 錯誤 (HTTP ${response.status}): ${errBody}`);
  }

  const json = (await response.json()) as {
    searchResult?: { items?: AmazonSearchItem[] };
    SearchResult?: { Items?: AmazonSearchItem[] };
  };

  const items = json.searchResult?.items ?? json.SearchResult?.Items ?? [];
  const now = new Date().toISOString();
  const results: CrawledItemCandidate[] = [];

  for (const item of items) {
    const asin = item.asin?.trim();
    const title =
      item.itemInfo?.title?.displayValue ?? item.itemInfo?.title?.DisplayValue ?? "";
    if (!asin || !title) continue;

    const listing = item.offersV2?.listings?.[0];
    const currentPrice = listing?.price?.money?.displayAmount ?? "";
    const basisPrice = listing?.price?.savingBasis?.money?.displayAmount ?? "";
    const savingPct = listing?.price?.savings?.percentage;
    const savingAmount = listing?.price?.savings?.money?.displayAmount ?? "";

    const priceParts: string[] = [];
    if (currentPrice) priceParts.push(currentPrice);
    if (basisPrice) priceParts.push(`原價 ${basisPrice}`);
    if (typeof savingPct === "number" && savingPct > 0) {
      priceParts.push(`慳 ${savingPct}%${savingAmount ? ` (${savingAmount})` : ""}`);
    }
    const priceText = priceParts.join(" · ") || null;

    const features =
      item.itemInfo?.features?.displayValues ??
      item.itemInfo?.features?.DisplayValues ??
      [];
    const brand =
      item.itemInfo?.byLineInfo?.brand?.displayValue ??
      item.itemInfo?.byLineInfo?.brand?.DisplayValue ??
      null;

    const affiliateUrl = buildAmazonAffiliateUrl(asin, marketplace, partnerTag, item.detailPageURL);
    const canonicalUrl = `https://${marketplace}/dp/${asin}`;
    const imageUrl =
      item.images?.primary?.large?.url ??
      item.images?.primary?.large?.URL ??
      item.images?.primary?.medium?.url ??
      item.images?.primary?.medium?.URL ??
      null;

    const summaryLines: string[] = [];
    if (priceText) summaryLines.push(`💰 優惠價：${priceText}`);
    if (brand) summaryLines.push(`品牌：${brand}`);
    if (features.length > 0) {
      summaryLines.push(features.slice(0, 2).join(" / "));
    }

    results.push({
      externalId: `amazon:${asin}`,
      title,
      summary: summaryLines.join("\n").slice(0, 600),
      url: canonicalUrl,
      affiliateUrl,
      imageUrl,
      author: listing?.merchantInfo?.name ?? brand ?? "Amazon",
      priceText,
      publishedAt: now,
      metadata: {
        asin,
        marketplace,
        partnerTag,
        currentPrice,
        basisPrice,
        savingPct: savingPct ?? null,
        savingAmount,
        affiliateUrl,
      },
    });
  }

  return results;
}
