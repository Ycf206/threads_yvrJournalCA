import {
  FLIGHT_HASDATA_CREDITS_PER_SEARCH,
  FLIGHT_HASDATA_FREE_MONTHLY_CREDITS,
  FLIGHT_POPULAR_DESTINATIONS,
  FLIGHT_SERPAPI_FREE_MONTHLY_LIMIT,
  type FlightCachedExploreBundle,
  type FlightCalendarEntry,
  type FlightExploreDestination,
  type FlightExploreDuration,
  type FlightOffer,
  type FlightOfferLayover,
  type FlightOfferLeg,
  type FlightOriginAirport,
  type FlightPriceInsights,
  type FlightProvider,
  type FlightQuotaStatus,
  type FlightSearchMode,
  type FlightSearchRequest,
  type FlightSearchResponse,
  type FlightStopsFilter,
  type FlightTravelClass,
  type FlightTripType,
  type FlightWarmupMode,
} from "../../shared/types";
import { decryptSecret, encryptSecret } from "../lib/crypto";
import { writeLog } from "../lib/logger";
import {
  getAllSettings,
  getMasterEncryptionSecret,
  getMasterEncryptionSecrets,
  upsertSetting,
  type SettingsMap,
} from "../lib/settings";
import { getVancouverDateString } from "../lib/time";
import type { WorkerEnv } from "../types";

const SERPAPI_BASE_URL = "https://serpapi.com";
const HASDATA_FLIGHTS_URL = "https://api.hasdata.com/scrape/google/flights";
const ACCOUNT_CACHE_KEY = "account:serpapi";
const ACCOUNT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 min cache for free /account endpoint
const STALE_CACHE_RETENTION_DAYS = 3;

interface SerpApiAccountSnapshot {
  planName: string | null;
  accountStatus: string | null;
  monthlyLimit: number;
  usedThisMonth: number;
  remainingThisMonth: number;
  renewalDate: string | null;
  thisHourSearches: number | null;
  hourlyLimit: number | null;
  syncedAt: string;
}

interface FlightCacheRow {
  cache_key: string;
  mode: string;
  provider: string;
  params_json: string;
  payload_json: string;
  result_count: number;
  fetched_at: string;
  expires_at: string;
}

function normalizeAirportCode(raw: string | undefined, fallback = "YVR"): string {
  const cleaned = (raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9/,_-]/g, "");
  if (!cleaned) return fallback;
  // Allow 3-letter IATA codes or Google Knowledge Graph IDs (/m/...)
  if (/^[A-Z]{3}$/.test(cleaned) || /^\/[MG]\/[A-Z0-9_]+$/i.test(cleaned)) {
    return cleaned.startsWith("/") ? cleaned.toLowerCase() : cleaned;
  }
  return cleaned.slice(0, 12) || fallback;
}

function isValidIsoDate(raw: string | undefined): raw is string {
  return Boolean(raw && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()));
}

function safePositiveInt(raw: unknown, fallback: number | null = null): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n);
}

export function buildGoogleFlightsFallbackUrl(params: {
  originCode: string;
  destinationCode?: string | null;
  tripType: FlightTripType;
  outboundDate?: string | null;
  returnDate?: string | null;
}): string {
  const origin = params.originCode.toUpperCase();
  const dest = params.destinationCode?.toUpperCase() || "";
  if (!dest) {
    return `https://www.google.com/travel/explore?hl=en&gl=ca&curr=CAD&q=${encodeURIComponent(
      `Flights from ${origin}`
    )}`;
  }
  const parts: string[] = [`Flights from ${origin} to ${dest}`];
  if (params.outboundDate) {
    parts.push(`on ${params.outboundDate}`);
    if (params.tripType === "round_trip" && params.returnDate) {
      parts.push(`through ${params.returnDate}`);
    }
  }
  if (params.tripType === "one_way") {
    parts.push("one way");
  }
  return `https://www.google.com/travel/flights?hl=en&gl=ca&curr=CAD&q=${encodeURIComponent(
    parts.join(" ")
  )}`;
}

// ========================
// Encrypted API Key Helpers
// ========================

async function decryptStoredFlightKey(
  encrypted: string | null,
  env: WorkerEnv
): Promise<string | null> {
  if (!encrypted) return null;
  const candidateKeys = getMasterEncryptionSecrets(env);
  if (candidateKeys.length > 0) {
    for (const key of candidateKeys) {
      const val = await decryptSecret(encrypted, key);
      if (val && val.trim()) return val.trim();
    }
  } else if (encrypted.startsWith("plain:")) {
    const val = await decryptSecret(encrypted, "");
    if (val && val.trim()) return val.trim();
  }
  return null;
}

export async function getEffectiveFlightApiKey(
  db: D1Database,
  env: WorkerEnv,
  provider: FlightProvider,
  preloadedSettings?: SettingsMap
): Promise<{ key: string | null; source: "d1_encrypted" | "env" | "missing" }> {
  const settings = preloadedSettings ?? (await getAllSettings(db, env));
  const encrypted =
    provider === "serpapi"
      ? settings.flight_serpapi_key_encrypted
      : settings.flight_hasdata_key_encrypted;
  const envVal =
    provider === "serpapi"
      ? env.SERPAPI_API_KEY?.trim() || ""
      : env.HASDATA_API_KEY?.trim() || "";

  const decrypted = await decryptStoredFlightKey(encrypted, env);
  if (decrypted) {
    return { key: decrypted, source: "d1_encrypted" };
  }
  if (envVal) {
    return { key: envVal, source: "env" };
  }
  return { key: null, source: "missing" };
}

export async function saveFlightApiKey(
  db: D1Database,
  env: WorkerEnv,
  provider: FlightProvider,
  rawApiKey: string
): Promise<{
  ok: boolean;
  cleared?: boolean;
  account?: SerpApiAccountSnapshot | null;
  error?: string;
}> {
  const settingKey =
    provider === "serpapi" ? "flight_serpapi_key_encrypted" : "flight_hasdata_key_encrypted";
  const trimmed = rawApiKey.trim();

  if (!trimmed) {
    await upsertSetting(db, settingKey, "");
    if (provider === "serpapi") {
      await db
        .prepare(`DELETE FROM flight_search_cache WHERE cache_key = ?`)
        .bind(ACCOUNT_CACHE_KEY)
        .run()
        .catch(() => undefined);
    }
    return { ok: true, cleared: true, account: null };
  }

  let verifiedAccount: SerpApiAccountSnapshot | null = null;
  if (provider === "serpapi") {
    const verify = await fetchSerpApiAccountLive(trimmed);
    if (!verify.ok || !verify.snapshot) {
      return {
        ok: false,
        error: verify.error || "SerpApi API Key 驗證失敗，請確認金鑰是否正確",
      };
    }
    verifiedAccount = verify.snapshot;
  }

  const masterKey = getMasterEncryptionSecret(env);
  if (!masterKey) {
    return {
      ok: false,
      error:
        "系統尚未設定加密主金鑰（TOKEN_ENCRYPTION_KEY / THREADS_APP_SECRET / ADMIN_PASSWORD），無法安全加密儲存 API Key",
    };
  }

  const encrypted = await encryptSecret(trimmed, masterKey);
  await upsertSetting(db, settingKey, encrypted);

  if (provider === "serpapi" && verifiedAccount) {
    await saveCacheRow(db, {
      cacheKey: ACCOUNT_CACHE_KEY,
      mode: "account",
      provider: "serpapi",
      params: {},
      payload: verifiedAccount,
      resultCount: 1,
      ttlMs: ACCOUNT_CACHE_TTL_MS,
    });
  }

  return { ok: true, account: verifiedAccount };
}

// ========================
// SerpApi Account (FREE - 0 quota cost) & Quota Dashboard
// ========================

async function fetchSerpApiAccountLive(apiKey: string): Promise<{
  ok: boolean;
  snapshot: SerpApiAccountSnapshot | null;
  error?: string;
}> {
  try {
    const url = `${SERPAPI_BASE_URL}/account.json?api_key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { ok: false, snapshot: null, error: `SerpApi 回應格式異常 (HTTP ${res.status})` };
    }
    if (!res.ok || typeof json.error === "string") {
      return {
        ok: false,
        snapshot: null,
        error:
          typeof json.error === "string"
            ? json.error
            : `SerpApi 驗證失敗 (HTTP ${res.status})`,
      };
    }

    const monthlyLimit =
      safePositiveInt(json.searches_per_month, FLIGHT_SERPAPI_FREE_MONTHLY_LIMIT) ??
      FLIGHT_SERPAPI_FREE_MONTHLY_LIMIT;
    const usedThisMonth = safePositiveInt(json.this_month_usage, 0) ?? 0;
    const totalLeftRaw =
      json.total_searches_left !== undefined
        ? safePositiveInt(json.total_searches_left, null)
        : json.plan_searches_left !== undefined
          ? safePositiveInt(json.plan_searches_left, null)
          : null;
    const remainingThisMonth =
      totalLeftRaw !== null ? totalLeftRaw : Math.max(0, monthlyLimit - usedThisMonth);

    return {
      ok: true,
      snapshot: {
        planName: typeof json.plan_name === "string" ? json.plan_name : "Free Plan",
        accountStatus: typeof json.account_status === "string" ? json.account_status : "Active",
        monthlyLimit,
        usedThisMonth,
        remainingThisMonth,
        renewalDate: typeof json.plan_renewal_date === "string" ? json.plan_renewal_date : null,
        thisHourSearches: safePositiveInt(json.this_hour_searches, null),
        hourlyLimit: safePositiveInt(json.account_rate_limit_per_hour, null),
        syncedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    return {
      ok: false,
      snapshot: null,
      error: err instanceof Error ? err.message : "無法連線至 SerpApi Account API",
    };
  }
}

export function computeDaysLeftInBillingCycle(
  renewalDate: string | null,
  now: Date = new Date()
): { daysLeft: number; daysInMonth: number } {
  const todayStr = getVancouverDateString(now);
  const [y, m, d] = todayStr.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const todayUtcMid = Date.UTC(y, m - 1, d);

  if (renewalDate && /^\d{4}-\d{2}-\d{2}/.test(renewalDate)) {
    const [ry, rm, rd] = renewalDate.slice(0, 10).split("-").map(Number);
    const renewUtcMid = Date.UTC(ry, rm - 1, rd);
    const diffDays = Math.ceil((renewUtcMid - todayUtcMid) / (24 * 60 * 60 * 1000));
    if (Number.isFinite(diffDays) && diffDays >= 1 && diffDays <= 35) {
      return { daysLeft: diffDays, daysInMonth };
    }
  }

  return { daysLeft: Math.max(1, daysInMonth - d + 1), daysInMonth };
}

export function computeFlightQuotaMetrics(params: {
  serpapiConfigured: boolean;
  serpapiSource: "d1_encrypted" | "env" | "missing";
  serpapiAccount: SerpApiAccountSnapshot | null;
  serpapiAccountError: string | null;
  localSerpApiMonthUsed: number;
  localSerpApiTodayUsed: number;
  hasdataConfigured: boolean;
  hasdataSource: "d1_encrypted" | "env" | "missing";
  localHasDataMonthCredits: number;
  localHasDataTodaySearches: number;
  warmupMode: FlightWarmupMode;
  cacheTtlMinutes: number;
  activeCacheCount: number;
  now?: Date;
}): FlightQuotaStatus {
  const now = params.now ?? new Date();
  const monthlyLimit =
    params.serpapiAccount?.monthlyLimit ?? FLIGHT_SERPAPI_FREE_MONTHLY_LIMIT;
  const usedThisMonth = params.serpapiAccount
    ? params.serpapiAccount.usedThisMonth
    : params.localSerpApiMonthUsed;
  const remainingThisMonth = params.serpapiAccount
    ? params.serpapiAccount.remainingThisMonth
    : Math.max(0, monthlyLimit - usedThisMonth);

  const { daysLeft, daysInMonth } = computeDaysLeftInBillingCycle(
    params.serpapiAccount?.renewalDate ?? null,
    now
  );
  const dailyMaxAverage = Math.floor(monthlyLimit / daysInMonth);
  const dailySafeRemaining = Math.floor(remainingThisMonth / daysLeft);

  const hasDataRemainingCredits = Math.max(
    0,
    FLIGHT_HASDATA_FREE_MONTHLY_CREDITS - params.localHasDataMonthCredits
  );
  const hasDataRemainingSearches = params.hasdataConfigured
    ? Math.floor(hasDataRemainingCredits / FLIGHT_HASDATA_CREDITS_PER_SEARCH)
    : 0;

  const warmupDailyCost =
    params.warmupMode === "both" ? 2 : params.warmupMode === "round_trip" ? 1 : 0;
  const totalRemainingSearches =
    (params.serpapiConfigured ? remainingThisMonth : 0) + hasDataRemainingSearches;
  const manualDailySafeBudget = Math.max(
    0,
    (params.serpapiConfigured ? dailySafeRemaining : 0) +
      Math.floor(hasDataRemainingSearches / daysLeft) -
      warmupDailyCost
  );

  return {
    serpapi: {
      configured: params.serpapiConfigured,
      source: params.serpapiSource,
      planName: params.serpapiAccount?.planName ?? (params.serpapiConfigured ? "Free Plan" : null),
      accountStatus: params.serpapiAccount?.accountStatus ?? null,
      monthlyLimit,
      usedThisMonth,
      remainingThisMonth: params.serpapiConfigured ? remainingThisMonth : 0,
      usedToday: params.localSerpApiTodayUsed,
      dailyMaxAverage,
      dailySafeRemaining: params.serpapiConfigured ? dailySafeRemaining : 0,
      daysLeftInCycle: daysLeft,
      renewalDate: params.serpapiAccount?.renewalDate ?? null,
      thisHourSearches: params.serpapiAccount?.thisHourSearches ?? null,
      hourlyLimit: params.serpapiAccount?.hourlyLimit ?? null,
      accountSyncedAt: params.serpapiAccount?.syncedAt ?? null,
      accountError: params.serpapiAccountError,
    },
    hasdata: {
      configured: params.hasdataConfigured,
      source: params.hasdataSource,
      monthlyCreditsLimit: FLIGHT_HASDATA_FREE_MONTHLY_CREDITS,
      creditsPerSearch: FLIGHT_HASDATA_CREDITS_PER_SEARCH,
      usedCreditsThisMonth: params.localHasDataMonthCredits,
      remainingCreditsEstimated: params.hasdataConfigured ? hasDataRemainingCredits : 0,
      remainingSearchesEstimated: hasDataRemainingSearches,
      usedSearchesToday: params.localHasDataTodaySearches,
    },
    combined: {
      totalRemainingSearches,
      warmupMode: params.warmupMode,
      warmupDailyCost,
      manualDailySafeBudget,
      cacheTtlMinutes: params.cacheTtlMinutes,
      activeCacheCount: params.activeCacheCount,
    },
  };
}

export async function getFlightQuotaStatus(
  db: D1Database,
  env: WorkerEnv,
  options?: { forceAccountRefresh?: boolean; preloadedSettings?: SettingsMap }
): Promise<FlightQuotaStatus> {
  const settings = options?.preloadedSettings ?? (await getAllSettings(db, env));
  const [serpKeyInfo, hasDataKeyInfo] = await Promise.all([
    getEffectiveFlightApiKey(db, env, "serpapi", settings),
    getEffectiveFlightApiKey(db, env, "hasdata", settings),
  ]);

  const now = new Date();
  const todayStr = getVancouverDateString(now);
  const monthStr = todayStr.slice(0, 7);
  const nowIso = now.toISOString();

  // Query local usage + cache stats in parallel
  const [usageRows, cacheCountRow, cachedAccountRow] = await Promise.all([
    db
      .prepare(
        `SELECT provider,
                SUM(CASE WHEN vancouver_month = ? THEN credits_used ELSE 0 END) AS month_credits,
                SUM(CASE WHEN vancouver_date = ? THEN 1 ELSE 0 END) AS today_calls
         FROM flight_api_usage
         WHERE vancouver_month = ?
         GROUP BY provider`
      )
      .bind(monthStr, todayStr, monthStr)
      .all<{ provider: string; month_credits: number; today_calls: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM flight_search_cache WHERE mode != 'account' AND expires_at > ?`
      )
      .bind(nowIso)
      .first<{ cnt: number }>(),
    db
      .prepare(`SELECT payload_json, expires_at FROM flight_search_cache WHERE cache_key = ?`)
      .bind(ACCOUNT_CACHE_KEY)
      .first<{ payload_json: string; expires_at: string }>(),
  ]);

  let localSerpApiMonthUsed = 0;
  let localSerpApiTodayUsed = 0;
  let localHasDataMonthCredits = 0;
  let localHasDataTodaySearches = 0;
  for (const row of usageRows.results ?? []) {
    if (row.provider === "serpapi") {
      localSerpApiMonthUsed = Number(row.month_credits ?? 0);
      localSerpApiTodayUsed = Number(row.today_calls ?? 0);
    } else if (row.provider === "hasdata") {
      localHasDataMonthCredits = Number(row.month_credits ?? 0);
      localHasDataTodaySearches = Number(row.today_calls ?? 0);
    }
  }

  let serpapiAccount: SerpApiAccountSnapshot | null = null;
  let serpapiAccountError: string | null = null;

  if (cachedAccountRow?.payload_json) {
    try {
      serpapiAccount = JSON.parse(cachedAccountRow.payload_json) as SerpApiAccountSnapshot;
    } catch {
      serpapiAccount = null;
    }
  }

  const accountCacheValid = Boolean(
    serpapiAccount &&
      cachedAccountRow?.expires_at &&
      cachedAccountRow.expires_at > nowIso &&
      !options?.forceAccountRefresh
  );

  if (serpKeyInfo.key && !accountCacheValid) {
    const liveAcc = await fetchSerpApiAccountLive(serpKeyInfo.key);
    if (liveAcc.ok && liveAcc.snapshot) {
      serpapiAccount = liveAcc.snapshot;
      await saveCacheRow(db, {
        cacheKey: ACCOUNT_CACHE_KEY,
        mode: "account",
        provider: "serpapi",
        params: {},
        payload: liveAcc.snapshot,
        resultCount: 1,
        ttlMs: ACCOUNT_CACHE_TTL_MS,
      });
    } else if (liveAcc.error) {
      serpapiAccountError = liveAcc.error;
    }
  }

  return computeFlightQuotaMetrics({
    serpapiConfigured: Boolean(serpKeyInfo.key),
    serpapiSource: serpKeyInfo.source,
    serpapiAccount,
    serpapiAccountError,
    localSerpApiMonthUsed,
    localSerpApiTodayUsed,
    hasdataConfigured: Boolean(hasDataKeyInfo.key),
    hasdataSource: hasDataKeyInfo.source,
    localHasDataMonthCredits,
    localHasDataTodaySearches,
    warmupMode: settings.flight_daily_warmup_mode,
    cacheTtlMinutes: settings.flight_cache_ttl_minutes,
    activeCacheCount: Number(cacheCountRow?.cnt ?? 0),
    now,
  });
}

// ========================
// D1 Cache & Usage Recording
// ========================

async function saveCacheRow(
  db: D1Database,
  params: {
    cacheKey: string;
    mode: FlightSearchMode | "account";
    provider: FlightProvider;
    params: Record<string, unknown>;
    payload: unknown;
    resultCount: number;
    ttlMs: number;
  }
): Promise<{ fetchedAt: string; expiresAt: string }> {
  const nowMs = Date.now();
  const fetchedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + params.ttlMs).toISOString();
  await db
    .prepare(
      `INSERT INTO flight_search_cache
         (cache_key, mode, provider, params_json, payload_json, result_count, fetched_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         mode = excluded.mode,
         provider = excluded.provider,
         params_json = excluded.params_json,
         payload_json = excluded.payload_json,
         result_count = excluded.result_count,
         fetched_at = excluded.fetched_at,
         expires_at = excluded.expires_at`
    )
    .bind(
      params.cacheKey,
      params.mode,
      params.provider,
      JSON.stringify(params.params),
      JSON.stringify(params.payload),
      params.resultCount,
      fetchedAt,
      expiresAt
    )
    .run();
  return { fetchedAt, expiresAt };
}

async function recordFlightApiUsage(
  db: D1Database,
  params: {
    provider: FlightProvider;
    engine: string;
    mode: FlightSearchMode;
    creditsUsed: number;
    querySummary: string;
  }
): Promise<void> {
  const now = new Date();
  const vancouverDate = getVancouverDateString(now);
  const vancouverMonth = vancouverDate.slice(0, 7);
  await db
    .prepare(
      `INSERT INTO flight_api_usage
         (id, provider, engine, mode, credits_used, query_summary, vancouver_date, vancouver_month, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      `fu_${crypto.randomUUID()}`,
      params.provider,
      params.engine,
      params.mode,
      params.creditsUsed,
      params.querySummary.slice(0, 200),
      vancouverDate,
      vancouverMonth,
      now.toISOString()
    )
    .run();
}

// ========================
// Pure JSON Parsers (Exported for Unit Tests)
// ========================

export function parseSerpApiExplorePayload(
  raw: Record<string, unknown>,
  ctx: { originCode: string; tripType: FlightTripType; currency?: string }
): { items: FlightExploreDestination[]; googleFlightsUrl: string | null } {
  const currency = (ctx.currency || "CAD").toUpperCase();
  const meta = (raw.search_metadata ?? {}) as Record<string, unknown>;
  const googleFlightsUrl =
    typeof meta.google_travel_explore_url === "string"
      ? meta.google_travel_explore_url
      : buildGoogleFlightsFallbackUrl({
          originCode: ctx.originCode,
          tripType: ctx.tripType,
        });

  const destinations = Array.isArray(raw.destinations) ? raw.destinations : [];
  const items: FlightExploreDestination[] = [];
  const seen = new Set<string>();

  for (const entry of destinations) {
    if (!entry || typeof entry !== "object") continue;
    const d = entry as Record<string, unknown>;
    const price = safePositiveInt(d.flight_price, null);
    if (price === null || price <= 0) continue;

    const cityName = String(d.name ?? "").trim();
    if (!cityName) continue;

    const destAirport = (d.destination_airport ?? {}) as Record<string, unknown>;
    const airportCode =
      typeof destAirport.code === "string" && destAirport.code.trim()
        ? destAirport.code.trim().toUpperCase()
        : null;
    const destinationId = typeof d.destination_id === "string" ? d.destination_id.trim() : null;
    const startDate = typeof d.start_date === "string" ? d.start_date.trim() : null;
    const endDate =
      ctx.tripType === "round_trip" && typeof d.end_date === "string" ? d.end_date.trim() : null;

    const id = `exp_${ctx.originCode}_${airportCode || destinationId || cityName}_${startDate || "any"}_${ctx.tripType}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const directLink =
      typeof d.link === "string" && /^https?:\/\//i.test(d.link)
        ? d.link
        : buildGoogleFlightsFallbackUrl({
            originCode: ctx.originCode,
            destinationCode: airportCode,
            tripType: ctx.tripType,
            outboundDate: startDate,
            returnDate: endDate,
          });

    items.push({
      id,
      originCode: ctx.originCode,
      destinationCode: airportCode,
      destinationId,
      cityName,
      country: typeof d.country === "string" ? d.country.trim() : null,
      thumbnail:
        typeof d.thumbnail === "string" && /^https?:\/\//i.test(d.thumbnail)
          ? d.thumbnail
          : null,
      tripType: ctx.tripType,
      startDate,
      endDate,
      price,
      currency,
      flightDurationMinutes: safePositiveInt(d.flight_duration, null),
      stops: safePositiveInt(d.number_of_stops, null),
      airline: typeof d.airline === "string" ? d.airline.trim() : null,
      airlineCode: typeof d.airline_code === "string" ? d.airline_code.trim().toUpperCase() : null,
      hotelPrice: safePositiveInt(d.hotel_price, null),
      googleFlightsUrl: directLink,
    });
  }

  items.sort((a, b) => a.price - b.price);
  return { items, googleFlightsUrl };
}

function parsePriceInsightsObj(rawInsights: unknown): FlightPriceInsights | null {
  if (!rawInsights || typeof rawInsights !== "object") return null;
  const obj = rawInsights as Record<string, unknown>;
  const lowestPrice = safePositiveInt(obj.lowest_price ?? obj.lowestPrice, null);
  const rawLevel = String(obj.price_level ?? obj.priceLevel ?? "").toLowerCase();
  const priceLevel: FlightPriceInsights["priceLevel"] =
    rawLevel === "low" || rawLevel === "typical" || rawLevel === "high" ? rawLevel : null;
  const rangeArr = obj.typical_price_range ?? obj.typicalPriceRange;
  let typicalPriceRange: [number, number] | null = null;
  if (Array.isArray(rangeArr) && rangeArr.length >= 2) {
    const low = safePositiveInt(rangeArr[0], null);
    const high = safePositiveInt(rangeArr[1], null);
    if (low !== null && high !== null && high >= low) {
      typicalPriceRange = [low, high];
    }
  }
  if (lowestPrice === null && !priceLevel && !typicalPriceRange) return null;
  return { lowestPrice, priceLevel, typicalPriceRange };
}

export function parseSerpApiFlightsPayload(
  raw: Record<string, unknown>,
  ctx: {
    originCode: string;
    destinationCode: string;
    tripType: FlightTripType;
    outboundDate: string;
    returnDate: string | null;
    currency?: string;
  }
): {
  offers: FlightOffer[];
  priceInsights: FlightPriceInsights | null;
  googleFlightsUrl: string;
} {
  const currency = (ctx.currency || "CAD").toUpperCase();
  const meta = (raw.search_metadata ?? raw.requestMetadata ?? {}) as Record<string, unknown>;
  const fallbackUrl = buildGoogleFlightsFallbackUrl({
    originCode: ctx.originCode,
    destinationCode: ctx.destinationCode,
    tripType: ctx.tripType,
    outboundDate: ctx.outboundDate,
    returnDate: ctx.returnDate,
  });
  const googleFlightsUrl =
    typeof meta.google_flights_url === "string" && /^https?:\/\//i.test(meta.google_flights_url)
      ? meta.google_flights_url
      : typeof meta.url === "string" && /google\.com\/travel\/flights/i.test(meta.url)
        ? meta.url
        : fallbackUrl;

  const bestList = Array.isArray(raw.best_flights)
    ? raw.best_flights
    : Array.isArray(raw.bestFlights)
      ? raw.bestFlights
      : [];
  const otherList = Array.isArray(raw.other_flights)
    ? raw.other_flights
    : Array.isArray(raw.otherFlights)
      ? raw.otherFlights
      : [];

  const offers: FlightOffer[] = [];

  const ingestList = (list: unknown[], isBestFlight: boolean) => {
    for (let idx = 0; idx < list.length; idx++) {
      const entry = list[idx];
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      const price = safePositiveInt(item.price, null);
      if (price === null || price <= 0) continue;

      const rawLegs = Array.isArray(item.flights) ? item.flights : [];
      const legs: FlightOfferLeg[] = [];
      const airlinesSet = new Set<string>();
      let firstLogo: string | null =
        typeof item.airline_logo === "string"
          ? item.airline_logo
          : typeof item.airlineLogo === "string"
            ? item.airlineLogo
            : null;

      for (const legRaw of rawLegs) {
        if (!legRaw || typeof legRaw !== "object") continue;
        const l = legRaw as Record<string, unknown>;
        const dep = (l.departure_airport ?? l.departureAirport ?? {}) as Record<string, unknown>;
        const arr = (l.arrival_airport ?? l.arrivalAirport ?? {}) as Record<string, unknown>;
        const airline = String(l.airline ?? "").trim();
        if (airline) airlinesSet.add(airline);
        const legLogo =
          typeof l.airline_logo === "string"
            ? l.airline_logo
            : typeof l.airlineLogo === "string"
              ? l.airlineLogo
              : null;
        if (!firstLogo && legLogo) firstLogo = legLogo;

        legs.push({
          departureAirportCode: String(dep.id ?? dep.code ?? ctx.originCode).toUpperCase(),
          departureAirportName: String(dep.name ?? ""),
          departureTime: String(dep.time ?? ""),
          arrivalAirportCode: String(arr.id ?? arr.code ?? ctx.destinationCode).toUpperCase(),
          arrivalAirportName: String(arr.name ?? ""),
          arrivalTime: String(arr.time ?? ""),
          durationMinutes: safePositiveInt(l.duration, 0) ?? 0,
          airline: airline || "Airline",
          airlineLogo: legLogo,
          flightNumber:
            typeof l.flight_number === "string"
              ? l.flight_number
              : typeof l.flightNumber === "string"
                ? l.flightNumber
                : null,
          travelClass:
            typeof l.travel_class === "string"
              ? l.travel_class
              : typeof l.travelClass === "string"
                ? l.travelClass
                : null,
          overnight: Boolean(l.overnight),
        });
      }

      const rawLayovers = Array.isArray(item.layovers) ? item.layovers : [];
      const layovers: FlightOfferLayover[] = rawLayovers
        .filter((lv): lv is Record<string, unknown> => Boolean(lv && typeof lv === "object"))
        .map((lv) => ({
          id: String(lv.id ?? lv.code ?? "").toUpperCase(),
          name: String(lv.name ?? ""),
          duration: safePositiveInt(lv.duration, 0) ?? 0,
          overnight: Boolean(lv.overnight),
        }));

      const stops = layovers.length > 0 ? layovers.length : Math.max(0, legs.length - 1);
      const totalDurationMinutes = safePositiveInt(
        item.total_duration ?? item.totalDuration,
        legs.reduce((sum, l) => sum + l.durationMinutes, 0) || null
      );

      const extensions = Array.isArray(item.extensions)
        ? item.extensions
            .filter((e): e is string => typeof e === "string" && e.trim().length > 0)
            .slice(0, 6)
        : [];

      offers.push({
        id: `flt_${ctx.originCode}_${ctx.destinationCode}_${ctx.outboundDate}_${isBestFlight ? "b" : "o"}_${idx}_${price}`,
        originCode: ctx.originCode,
        destinationCode: ctx.destinationCode,
        tripType: ctx.tripType,
        outboundDate: ctx.outboundDate,
        returnDate: ctx.returnDate,
        price,
        currency,
        airlines: Array.from(airlinesSet),
        airlineLogo: firstLogo,
        stops,
        totalDurationMinutes,
        departureTime: legs[0]?.departureTime || null,
        arrivalTime: legs[legs.length - 1]?.arrivalTime || null,
        legs,
        layovers,
        extensions,
        travelClass: legs[0]?.travelClass ?? null,
        isBestFlight,
        googleFlightsUrl,
      });
    }
  };

  ingestList(bestList, true);
  ingestList(otherList, false);
  offers.sort((a, b) => a.price - b.price);

  const priceInsights = parsePriceInsightsObj(raw.price_insights ?? raw.priceInsights);
  return { offers, priceInsights, googleFlightsUrl };
}

export function parseSerpApiCalendarPayload(
  raw: Record<string, unknown>,
  ctx: {
    originCode: string;
    destinationCode: string;
    tripType: FlightTripType;
    currency?: string;
  }
): { entries: FlightCalendarEntry[]; googleFlightsUrl: string } {
  const currency = (ctx.currency || "CAD").toUpperCase();
  const meta = (raw.search_metadata ?? {}) as Record<string, unknown>;
  const googleFlightsUrl =
    typeof meta.google_flights_calendar_url === "string"
      ? meta.google_flights_calendar_url
      : buildGoogleFlightsFallbackUrl({
          originCode: ctx.originCode,
          destinationCode: ctx.destinationCode,
          tripType: ctx.tripType,
        });

  const rawPrices = Array.isArray(raw.prices) ? raw.prices : [];
  const entries: FlightCalendarEntry[] = [];
  let minPrice = Number.MAX_SAFE_INTEGER;

  for (const row of rawPrices) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const outboundDate = typeof r.outbound_date === "string" ? r.outbound_date.trim() : "";
    const price = safePositiveInt(r.price, null);
    if (!outboundDate || price === null || price <= 0) continue;
    const returnDate =
      ctx.tripType === "round_trip" && typeof r.return_date === "string"
        ? r.return_date.trim()
        : null;
    if (price < minPrice) minPrice = price;

    entries.push({
      id: `cal_${ctx.originCode}_${ctx.destinationCode}_${outboundDate}_${returnDate || "ow"}`,
      originCode: ctx.originCode,
      destinationCode: ctx.destinationCode,
      tripType: ctx.tripType,
      outboundDate,
      returnDate,
      price,
      currency,
      isLowPrice: Boolean(r.low_price),
      googleFlightsUrl: buildGoogleFlightsFallbackUrl({
        originCode: ctx.originCode,
        destinationCode: ctx.destinationCode,
        tripType: ctx.tripType,
        outboundDate,
        returnDate,
      }),
    });
  }

  // If API didn't flag any low_price entries, automatically mark prices within 5% of minimum
  if (entries.length > 0 && !entries.some((e) => e.isLowPrice) && minPrice < Number.MAX_SAFE_INTEGER) {
    const threshold = minPrice * 1.05;
    for (const e of entries) {
      if (e.price <= threshold) e.isLowPrice = true;
    }
  }

  return { entries, googleFlightsUrl };
}

// ========================
// Cache Key & Search Execution
// ========================

function buildExploreCacheKey(params: {
  origin: string;
  tripType: FlightTripType;
  month: number;
  travelDuration: FlightExploreDuration;
  arrivalAreaId: string | null;
  stops: FlightStopsFilter;
  travelClass: FlightTravelClass;
  maxPrice: number | null;
}): string {
  return [
    "explore",
    params.origin,
    params.tripType,
    `m${params.month}`,
    params.tripType === "round_trip" ? `d${params.travelDuration}` : "ow",
    params.arrivalAreaId || "global",
    `s${params.stops}`,
    `c${params.travelClass}`,
    params.maxPrice ? `p${params.maxPrice}` : "pany",
  ].join(":");
}

async function fetchSerpApiJson(
  url: string
): Promise<{ ok: boolean; status: number; data: Record<string, unknown>; error?: string; quotaExhausted?: boolean }> {
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(22_000),
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        status: res.status,
        data: {},
        error: `SerpApi 回傳非 JSON 格式 (HTTP ${res.status})`,
      };
    }
    const errMsg = typeof data.error === "string" ? data.error : "";
    const quotaExhausted =
      res.status === 429 ||
      /run out of searches|monthly limit|exceeded your|insufficient/i.test(errMsg);
    if (!res.ok || errMsg) {
      return {
        ok: false,
        status: res.status,
        data,
        quotaExhausted,
        error: errMsg || `SerpApi 請求失敗 (HTTP ${res.status})`,
      };
    }
    return { ok: true, status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: {},
      error: err instanceof Error ? err.message : "連線 SerpApi 逾時或失敗",
    };
  }
}

async function fetchHasDataFlightsJson(
  apiKey: string,
  params: {
    origin: string;
    destination: string;
    tripType: FlightTripType;
    outboundDate: string;
    returnDate?: string | null;
    stops: FlightStopsFilter;
    travelClass: FlightTravelClass;
    maxPrice?: number | null;
  }
): Promise<{ ok: boolean; data: Record<string, unknown>; error?: string }> {
  const qs = new URLSearchParams({
    departureId: params.origin,
    arrivalId: params.destination,
    outboundDate: params.outboundDate,
    type: params.tripType === "one_way" ? "oneWay" : "roundTrip",
    currency: "CAD",
    gl: "ca",
    hl: "en",
  });
  if (params.tripType === "round_trip" && params.returnDate) {
    qs.set("returnDate", params.returnDate);
  }
  if (params.stops > 0) {
    const stopsMap: Record<number, string> = {
      1: "nonstop",
      2: "oneStopOrFewer",
      3: "twoStopsOrFewer",
    };
    if (stopsMap[params.stops]) qs.set("stops", stopsMap[params.stops]);
  }
  if (params.travelClass > 1) {
    const clsMap: Record<number, string> = {
      2: "premiumEconomy",
      3: "business",
      4: "first",
    };
    if (clsMap[params.travelClass]) qs.set("travelClass", clsMap[params.travelClass]);
  }
  if (params.maxPrice && params.maxPrice > 0) {
    qs.set("maxPrice", String(Math.round(params.maxPrice)));
  }

  try {
    const res = await fetch(`${HASDATA_FLIGHTS_URL}?${qs.toString()}`, {
      headers: {
        "x-api-key": apiKey,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(22_000),
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { ok: false, data: {}, error: `HasData 回應異常 (HTTP ${res.status})` };
    }
    if (!res.ok) {
      const msg =
        typeof data.message === "string"
          ? data.message
          : typeof data.error === "string"
            ? data.error
            : `HasData 請求失敗 (HTTP ${res.status})`;
      return { ok: false, data, error: msg };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      data: {},
      error: err instanceof Error ? err.message : "連線 HasData 失敗",
    };
  }
}

export async function searchFlights(
  db: D1Database,
  env: WorkerEnv,
  rawReq: FlightSearchRequest
): Promise<FlightSearchResponse> {
  const settings = await getAllSettings(db, env);
  const mode: FlightSearchMode =
    rawReq.mode === "one_way" ||
    rawReq.mode === "round_trip" ||
    rawReq.mode === "calendar"
      ? rawReq.mode
      : "explore";

  const origin = normalizeAirportCode(rawReq.origin, settings.flight_default_origin);
  const destination = rawReq.destination
    ? normalizeAirportCode(rawReq.destination, "")
    : "";
  const tripType: FlightTripType =
    mode === "one_way"
      ? "one_way"
      : mode === "round_trip"
        ? "round_trip"
        : rawReq.tripType === "one_way"
          ? "one_way"
          : "round_trip";
  const stops: FlightStopsFilter =
    rawReq.stops === 1 || rawReq.stops === 2 || rawReq.stops === 3 ? rawReq.stops : 0;
  const travelClass: FlightTravelClass =
    rawReq.travelClass === 2 || rawReq.travelClass === 3 || rawReq.travelClass === 4
      ? rawReq.travelClass
      : 1;
  const maxPrice =
    typeof rawReq.maxPrice === "number" && Number.isFinite(rawReq.maxPrice) && rawReq.maxPrice > 0
      ? Math.round(rawReq.maxPrice)
      : null;
  const month =
    typeof rawReq.month === "number" && Number.isInteger(rawReq.month) && rawReq.month >= 0 && rawReq.month <= 12
      ? rawReq.month
      : 0;
  const travelDuration: FlightExploreDuration =
    rawReq.travelDuration === 1 || rawReq.travelDuration === 3 ? rawReq.travelDuration : 2;
  const arrivalAreaId = rawReq.arrivalAreaId?.trim() || null;
  const force = Boolean(rawReq.force);
  const ttlMs = settings.flight_cache_ttl_minutes * 60 * 1000;

  // Validate required fields per mode
  const failWithQuota = async (error: string): Promise<FlightSearchResponse> => ({
    ok: false,
    mode,
    provider: null,
    cached: false,
    fetchedAt: null,
    expiresAt: null,
    googleFlightsUrl: null,
    quota: await getFlightQuotaStatus(db, env, { preloadedSettings: settings }),
    error,
  });

  if ((mode === "one_way" || mode === "round_trip" || mode === "calendar") && !destination) {
    return failWithQuota("請輸入或選擇目的地機場代碼（例如 TYO、TPE、HKG）");
  }
  if ((mode === "one_way" || mode === "round_trip") && !isValidIsoDate(rawReq.outboundDate)) {
    return failWithQuota("請選擇有效的出發日期（YYYY-MM-DD）");
  }
  if (mode === "round_trip") {
    if (!isValidIsoDate(rawReq.returnDate)) {
      return failWithQuota("請選擇有效的回程日期（YYYY-MM-DD）");
    }
    if (rawReq.returnDate < rawReq.outboundDate!) {
      return failWithQuota("回程日期不可早於出發日期");
    }
  }

  let dateRangeStart = rawReq.dateRangeStart?.trim() || "";
  let dateRangeEnd = rawReq.dateRangeEnd?.trim() || "";
  const roundTripDays = Math.max(
    1,
    Math.min(30, Math.round(Number(rawReq.roundTripDays ?? 7) || 7))
  );
  if (mode === "calendar") {
    if (!isValidIsoDate(dateRangeStart) || !isValidIsoDate(dateRangeEnd)) {
      return failWithQuota("請選擇有效的查詢日期區間（起迄日 YYYY-MM-DD）");
    }
    if (dateRangeEnd < dateRangeStart) {
      return failWithQuota("結束日期不可早於開始日期");
    }
    const spanDays = Math.round(
      (Date.parse(dateRangeEnd) - Date.parse(dateRangeStart)) / (24 * 60 * 60 * 1000)
    );
    if (spanDays > 195) {
      return failWithQuota("Google Flights 低價月曆單次查詢範圍上限為 195 天，請縮小區間");
    }
  }

  // Deterministic cache key
  const cacheKey =
    mode === "explore"
      ? buildExploreCacheKey({
          origin,
          tripType,
          month,
          travelDuration,
          arrivalAreaId,
          stops,
          travelClass,
          maxPrice,
        })
      : mode === "calendar"
        ? `cal:${origin}:${destination}:${tripType}:${dateRangeStart}:${dateRangeEnd}:d${tripType === "round_trip" ? roundTripDays : 0}:s${stops}:c${travelClass}`
        : `${mode}:${origin}:${destination}:${rawReq.outboundDate}:${mode === "round_trip" ? rawReq.returnDate : "ow"}:s${stops}:c${travelClass}:${maxPrice ? `p${maxPrice}` : "pany"}`;

  // Check D1 cache first (0 API credits consumed!)
  const nowIso = new Date().toISOString();
  const cachedRow = await db
    .prepare(
      `SELECT cache_key, mode, provider, params_json, payload_json, result_count, fetched_at, expires_at
       FROM flight_search_cache WHERE cache_key = ?`
    )
    .bind(cacheKey)
    .first<FlightCacheRow>();

  if (cachedRow && !force && cachedRow.expires_at > nowIso) {
    try {
      const parsed = JSON.parse(cachedRow.payload_json) as {
        googleFlightsUrl?: string | null;
        exploreItems?: FlightExploreDestination[];
        offers?: FlightOffer[];
        calendarEntries?: FlightCalendarEntry[];
        priceInsights?: FlightPriceInsights | null;
      };
      const quota = await getFlightQuotaStatus(db, env, { preloadedSettings: settings });
      return {
        ok: true,
        mode,
        provider: cachedRow.provider as FlightProvider,
        cached: true,
        fetchedAt: cachedRow.fetched_at,
        expiresAt: cachedRow.expires_at,
        googleFlightsUrl: parsed.googleFlightsUrl ?? null,
        exploreItems: parsed.exploreItems,
        offers: parsed.offers,
        calendarEntries: parsed.calendarEntries,
        priceInsights: parsed.priceInsights ?? null,
        quota,
      };
    } catch {
      // Fall through to live fetch if cache JSON is corrupted
    }
  }

  // Resolve API keys
  const [serpKeyInfo, hasDataKeyInfo] = await Promise.all([
    getEffectiveFlightApiKey(db, env, "serpapi", settings),
    getEffectiveFlightApiKey(db, env, "hasdata", settings),
  ]);

  const canUseHasData = Boolean(
    hasDataKeyInfo.key && (mode === "one_way" || mode === "round_trip")
  );

  if (!serpKeyInfo.key && !canUseHasData) {
    return failWithQuota(
      "尚未設定 SerpApi API Key。請前往「設定 → 航班」貼上免費 SerpApi 金鑰（免信用卡、每月 250 次免費查詢）。"
    );
  }

  // Check current quota before live SerpApi call so we can auto-fallback cleanly
  let usedProvider: FlightProvider = "serpapi";
  let warning: string | null = null;
  let resultPayload: {
    googleFlightsUrl: string | null;
    exploreItems?: FlightExploreDestination[];
    offers?: FlightOffer[];
    calendarEntries?: FlightCalendarEntry[];
    priceInsights?: FlightPriceInsights | null;
  } | null = null;
  let resultCount = 0;

  let serpError: string | null = null;
  let shouldFallbackToHasData = !serpKeyInfo.key && canUseHasData;

  if (serpKeyInfo.key) {
    const qs = new URLSearchParams({
      api_key: serpKeyInfo.key,
      currency: "CAD",
      gl: "ca",
      hl: "en",
      departure_id: origin,
    });
    let engine = "google_travel_explore";
    let summary = "";

    if (mode === "explore") {
      engine = "google_travel_explore";
      qs.set("engine", engine);
      qs.set("type", tripType === "one_way" ? "2" : "1");
      qs.set("month", String(month));
      if (tripType === "round_trip") {
        qs.set("travel_duration", String(travelDuration));
      }
      if (arrivalAreaId) qs.set("arrival_area_id", arrivalAreaId);
      if (stops > 0) qs.set("stops", String(stops));
      if (travelClass > 1) qs.set("travel_class", String(travelClass));
      if (maxPrice) qs.set("max_price", String(maxPrice));
      summary = `Explore ${origin} (${tripType === "one_way" ? "單程" : "來回"}${month ? ` ${month}月` : " 6個月"})`;
    } else if (mode === "calendar") {
      engine = "google_flights_calendar";
      qs.set("engine", engine);
      qs.set("arrival_id", destination);
      qs.set("type", tripType === "one_way" ? "2" : "1");
      qs.set("date_range_start", dateRangeStart);
      qs.set("date_range_end", dateRangeEnd);
      if (tripType === "round_trip") {
        qs.set("round_trip_days", String(roundTripDays));
      }
      if (stops > 0) qs.set("stops", String(stops));
      if (travelClass > 1) qs.set("travel_class", String(travelClass));
      summary = `Calendar ${origin}→${destination} ${dateRangeStart}~${dateRangeEnd}`;
    } else {
      engine = "google_flights";
      qs.set("engine", engine);
      qs.set("arrival_id", destination);
      qs.set("type", mode === "one_way" ? "2" : "1");
      qs.set("outbound_date", rawReq.outboundDate!);
      if (mode === "round_trip" && rawReq.returnDate) {
        qs.set("return_date", rawReq.returnDate);
      }
      if (stops > 0) qs.set("stops", String(stops));
      if (travelClass > 1) qs.set("travel_class", String(travelClass));
      if (maxPrice) qs.set("max_price", String(maxPrice));
      summary = `${mode === "one_way" ? "單程" : "來回"} ${origin}→${destination} ${rawReq.outboundDate}${rawReq.returnDate ? `~${rawReq.returnDate}` : ""}`;
    }

    const serpRes = await fetchSerpApiJson(`${SERPAPI_BASE_URL}/search.json?${qs.toString()}`);
    if (serpRes.ok) {
      usedProvider = "serpapi";
      if (mode === "explore") {
        const parsed = parseSerpApiExplorePayload(serpRes.data, {
          originCode: origin,
          tripType,
          currency: "CAD",
        });
        resultPayload = {
          googleFlightsUrl: parsed.googleFlightsUrl,
          exploreItems: parsed.items,
        };
        resultCount = parsed.items.length;
      } else if (mode === "calendar") {
        const parsed = parseSerpApiCalendarPayload(serpRes.data, {
          originCode: origin,
          destinationCode: destination,
          tripType,
          currency: "CAD",
        });
        resultPayload = {
          googleFlightsUrl: parsed.googleFlightsUrl,
          calendarEntries: parsed.entries,
        };
        resultCount = parsed.entries.length;
      } else {
        const parsed = parseSerpApiFlightsPayload(serpRes.data, {
          originCode: origin,
          destinationCode: destination,
          tripType,
          outboundDate: rawReq.outboundDate!,
          returnDate: mode === "round_trip" ? rawReq.returnDate ?? null : null,
          currency: "CAD",
        });
        resultPayload = {
          googleFlightsUrl: parsed.googleFlightsUrl,
          offers: parsed.offers,
          priceInsights: parsed.priceInsights,
        };
        resultCount = parsed.offers.length;
      }

      await recordFlightApiUsage(db, {
        provider: "serpapi",
        engine,
        mode,
        creditsUsed: 1,
        querySummary: summary,
      });
    } else {
      serpError = serpRes.error || "SerpApi 查詢失敗";
      if (serpRes.quotaExhausted && canUseHasData) {
        shouldFallbackToHasData = true;
        warning = "SerpApi 額度已達上限，已自動切換至 HasData 免費備援取得即時票價。";
      }
    }
  }

  // Optional HasData fallback for one_way / round_trip
  if (!resultPayload && shouldFallbackToHasData && hasDataKeyInfo.key) {
    const hdRes = await fetchHasDataFlightsJson(hasDataKeyInfo.key, {
      origin,
      destination,
      tripType,
      outboundDate: rawReq.outboundDate!,
      returnDate: mode === "round_trip" ? rawReq.returnDate ?? null : null,
      stops,
      travelClass,
      maxPrice,
    });
    if (hdRes.ok) {
      usedProvider = "hasdata";
      const parsed = parseSerpApiFlightsPayload(hdRes.data, {
        originCode: origin,
        destinationCode: destination,
        tripType,
        outboundDate: rawReq.outboundDate!,
        returnDate: mode === "round_trip" ? rawReq.returnDate ?? null : null,
        currency: "CAD",
      });
      resultPayload = {
        googleFlightsUrl: parsed.googleFlightsUrl,
        offers: parsed.offers,
        priceInsights: parsed.priceInsights,
      };
      resultCount = parsed.offers.length;
      await recordFlightApiUsage(db, {
        provider: "hasdata",
        engine: "hasdata_flights",
        mode,
        creditsUsed: FLIGHT_HASDATA_CREDITS_PER_SEARCH,
        querySummary: `HasData ${origin}→${destination} ${rawReq.outboundDate}`,
      });
    } else {
      serpError = [serpError, `HasData 備援失敗：${hdRes.error}`].filter(Boolean).join("；");
    }
  }

  if (!resultPayload) {
    // Graceful stale cache fallback if live call failed
    if (cachedRow) {
      try {
        const staleParsed = JSON.parse(cachedRow.payload_json) as {
          googleFlightsUrl?: string | null;
          exploreItems?: FlightExploreDestination[];
          offers?: FlightOffer[];
          calendarEntries?: FlightCalendarEntry[];
          priceInsights?: FlightPriceInsights | null;
        };
        const quota = await getFlightQuotaStatus(db, env, {
          forceAccountRefresh: Boolean(serpKeyInfo.key),
          preloadedSettings: settings,
        });
        return {
          ok: true,
          mode,
          provider: cachedRow.provider as FlightProvider,
          cached: true,
          stale: true,
          fetchedAt: cachedRow.fetched_at,
          expiresAt: cachedRow.expires_at,
          googleFlightsUrl: staleParsed.googleFlightsUrl ?? null,
          exploreItems: staleParsed.exploreItems,
          offers: staleParsed.offers,
          calendarEntries: staleParsed.calendarEntries,
          priceInsights: staleParsed.priceInsights ?? null,
          quota,
          warning: `即時查詢失敗（${serpError || "未知錯誤"}），先顯示上次快取結果。`,
        };
      } catch {
        // ignore stale parse failure
      }
    }
    const quota = await getFlightQuotaStatus(db, env, {
      forceAccountRefresh: Boolean(serpKeyInfo.key),
      preloadedSettings: settings,
    });
    return {
      ok: false,
      mode,
      provider: null,
      cached: false,
      fetchedAt: null,
      expiresAt: null,
      googleFlightsUrl: null,
      quota,
      error: serpError || "無法取得即時航班資料",
    };
  }

  const saved = await saveCacheRow(db, {
    cacheKey,
    mode,
    provider: usedProvider,
    params: {
      origin,
      destination,
      tripType,
      outboundDate: rawReq.outboundDate ?? null,
      returnDate: rawReq.returnDate ?? null,
      dateRangeStart: dateRangeStart || null,
      dateRangeEnd: dateRangeEnd || null,
      roundTripDays: mode === "calendar" ? roundTripDays : null,
      month,
      travelDuration,
      arrivalAreaId,
      stops,
      travelClass,
      maxPrice,
    },
    payload: resultPayload,
    resultCount,
    ttlMs,
  });

  // Refresh free SerpApi /account snapshot immediately after a live SerpApi call so dashboard is 100% accurate
  const quota = await getFlightQuotaStatus(db, env, {
    forceAccountRefresh: usedProvider === "serpapi",
    preloadedSettings: settings,
  });

  return {
    ok: true,
    mode,
    provider: usedProvider,
    cached: false,
    fetchedAt: saved.fetchedAt,
    expiresAt: saved.expiresAt,
    googleFlightsUrl: resultPayload.googleFlightsUrl,
    exploreItems: resultPayload.exploreItems,
    offers: resultPayload.offers,
    calendarEntries: resultPayload.calendarEntries,
    priceInsights: resultPayload.priceInsights ?? null,
    quota,
    warning,
  };
}

/**
 * Loads latest cached Explore deals (round-trip & one-way) for the default origin with ZERO API calls.
 */
export async function getCachedExploreBundle(
  db: D1Database,
  env: WorkerEnv,
  originOverride?: string
): Promise<FlightCachedExploreBundle> {
  const settings = await getAllSettings(db, env);
  const origin: FlightOriginAirport =
    originOverride?.trim().toUpperCase() === "YXX"
      ? "YXX"
      : originOverride?.trim().toUpperCase() === "YVR"
        ? "YVR"
        : settings.flight_default_origin;

  const rtKey = buildExploreCacheKey({
    origin,
    tripType: "round_trip",
    month: 0,
    travelDuration: 2,
    arrivalAreaId: null,
    stops: 0,
    travelClass: 1,
    maxPrice: null,
  });
  const owKey = buildExploreCacheKey({
    origin,
    tripType: "one_way",
    month: 0,
    travelDuration: 2,
    arrivalAreaId: null,
    stops: 0,
    travelClass: 1,
    maxPrice: null,
  });

  const nowIso = new Date().toISOString();
  const [rows, quota] = await Promise.all([
    db
      .prepare(
        `SELECT cache_key, payload_json, fetched_at, expires_at
         FROM flight_search_cache
         WHERE cache_key IN (?, ?)`
      )
      .bind(rtKey, owKey)
      .all<{ cache_key: string; payload_json: string; fetched_at: string; expires_at: string }>(),
    getFlightQuotaStatus(db, env, { preloadedSettings: settings }),
  ]);

  const byKey = new Map((rows.results ?? []).map((r) => [r.cache_key, r]));

  const unpack = (key: string) => {
    const row = byKey.get(key);
    if (!row) {
      return {
        items: [] as FlightExploreDestination[],
        fetchedAt: null,
        expiresAt: null,
        stale: false,
        googleFlightsUrl: null,
      };
    }
    try {
      const parsed = JSON.parse(row.payload_json) as {
        exploreItems?: FlightExploreDestination[];
        googleFlightsUrl?: string | null;
      };
      return {
        items: Array.isArray(parsed.exploreItems) ? parsed.exploreItems : [],
        fetchedAt: row.fetched_at,
        expiresAt: row.expires_at,
        stale: row.expires_at <= nowIso,
        googleFlightsUrl: parsed.googleFlightsUrl ?? null,
      };
    } catch {
      return {
        items: [] as FlightExploreDestination[],
        fetchedAt: null,
        expiresAt: null,
        stale: false,
        googleFlightsUrl: null,
      };
    }
  };

  return {
    ok: true,
    roundTrip: unpack(rtKey),
    oneWay: unpack(owKey),
    quota,
  };
}

/**
 * Daily background warmup (runs inside existing 0 9 * * * maintenance cron, 0 extra Cron slots).
 * Respects `flight_daily_warmup_mode` (off = 0, round_trip = 1/day, both = 2/day) and stops automatically
 * if SerpApi monthly remaining quota drops to <= 20 so manual searches always stay protected.
 */
export async function runDailyFlightExploreWarmup(
  db: D1Database,
  env: WorkerEnv
): Promise<{ skipped: boolean; reason?: string; warmed: string[]; failed: string[] }> {
  const settings = await getAllSettings(db, env);
  const mode = settings.flight_daily_warmup_mode;
  if (mode === "off") {
    return { skipped: true, reason: "warmup_disabled", warmed: [], failed: [] };
  }

  const serpKey = await getEffectiveFlightApiKey(db, env, "serpapi", settings);
  if (!serpKey.key) {
    return { skipped: true, reason: "missing_serpapi_key", warmed: [], failed: [] };
  }

  const quota = await getFlightQuotaStatus(db, env, {
    forceAccountRefresh: true,
    preloadedSettings: settings,
  });
  const requiredReserve = mode === "both" ? 22 : 20;
  if (quota.serpapi.remainingThisMonth <= requiredReserve) {
    return {
      skipped: true,
      reason: `low_quota_reserve (${quota.serpapi.remainingThisMonth} left)`,
      warmed: [],
      failed: [],
    };
  }

  const origin = settings.flight_default_origin;
  const tripTypes: FlightTripType[] =
    mode === "both" ? ["round_trip", "one_way"] : ["round_trip"];
  const warmed: string[] = [];
  const failed: string[] = [];

  for (const tripType of tripTypes) {
    try {
      const res = await searchFlights(db, env, {
        mode: "explore",
        origin,
        tripType,
        month: 0,
        travelDuration: 2,
        stops: 0,
        travelClass: 1,
        force: true,
      });
      if (res.ok && !res.stale) {
        warmed.push(`${origin}:${tripType}(${res.exploreItems?.length ?? 0})`);
      } else {
        failed.push(`${origin}:${tripType}:${res.error || "failed"}`);
      }
    } catch (err) {
      failed.push(
        `${origin}:${tripType}:${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  if (warmed.length > 0 || failed.length > 0) {
    await writeLog(
      db,
      failed.length > 0 && warmed.length === 0 ? "warn" : "info",
      "crawler",
      `每日航班全域預熱完成（成功：${warmed.join(", ") || "無"}${failed.length > 0 ? `；失敗：${failed.join(", ")}` : ""}）`
    );
  }

  return { skipped: false, warmed, failed };
}

export async function pruneExpiredFlightCache(db: D1Database): Promise<{
  deletedCache: number;
  deletedUsage: number;
}> {
  const cacheCutoff = new Date(
    Date.now() - STALE_CACHE_RETENTION_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();
  const usageCutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();

  const [cacheRes, usageRes] = await Promise.all([
    db
      .prepare(`DELETE FROM flight_search_cache WHERE mode != 'account' AND expires_at < ?`)
      .bind(cacheCutoff)
      .run(),
    db
      .prepare(`DELETE FROM flight_api_usage WHERE created_at < ?`)
      .bind(usageCutoff)
      .run(),
  ]);

  return {
    deletedCache: Number(cacheRes.meta.changes ?? 0),
    deletedUsage: Number(usageRes.meta.changes ?? 0),
  };
}

export function resolveDestinationZhLabel(code: string | null | undefined, fallback = ""): string {
  const upper = (code ?? "").trim().toUpperCase();
  const found = FLIGHT_POPULAR_DESTINATIONS.find((d) => d.code === upper);
  if (found) return `${found.city} (${found.code})`;
  if (fallback && upper) return `${fallback} (${upper})`;
  return fallback || upper || "目的地";
}
