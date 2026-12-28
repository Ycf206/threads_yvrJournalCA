import type { Channel } from "../../shared/types";
import { writeLog } from "../lib/logger";
import {
  getAllSettings,
  getEffectiveThreadsToken,
  saveRefreshedThreadsToken,
  upsertSetting,
} from "../lib/settings";
import type { WorkerEnv } from "../types";
import { getVancouverDateString, getVancouverDayStartUtcIso } from "./crawler";

const THREADS_API_ROOT = "https://graph.threads.net";
const THREADS_API_BASE = `${THREADS_API_ROOT}/v1.0`;
const THREADS_INSIGHTS_MIN_SINCE = 1712991600; // Meta minimum allowed timestamp (2024-04-13)
const THREADS_INSIGHTS_CACHE_KEY = "threads_insights_cache_json";
const THREADS_CACHED_USER_ID_KEY = "threads_user_id";

const FOLLOWERS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 min short-term cache for followers_count
const RANGE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 min short-term cache per (fromDate, toDate) range
const MANUAL_SYNC_COOLDOWN_MS = 10 * 1000; // 10s anti-double-click guard only
const TRANSIENT_BACKOFF_MS = 30 * 1000; // 30s brief outage shield (bypassed on manual sync)
const FIRST_PASS_POST_METRICS_LIMIT = 20; // Safe under 50-subrequest cap even with retries alongside account sync
const BATCH_POST_METRICS_LIMIT = 25; // Dedicated per-post metrics batch cap (< 50 subrequests even on retries)
const MAX_CACHED_RANGES = 8;
const MAX_INSIGHTS_RANGE_DAYS = 90;
const MAX_TOTAL_INSIGHTS_DAYS = 366;
const THREADS_INSIGHTS_MIN_DATE = "2024-04-13";

export interface CachedRangeInsights {
  fromDate: string;
  toDate: string;
  views: number;
  likes: number;
  replies: number;
  reposts: number;
  quotes: number;
  dailyViews: Record<string, number>;
  fetchedAt: string;
}

export interface ThreadsInsightsCache {
  followers?: { count: number; fetchedAt: string };
  ranges: Record<string, CachedRangeInsights>;
  backoffUntil?: string | null;
  lastSyncAt?: string | null;
  lastPostsImportAt?: string | null;
}

export function isTransientThreadsError(status: number, bodyText: string): boolean {
  if (status === 429 || status >= 500) return true;
  if (/"is_transient"\s*:\s*true/i.test(bodyText)) return true;
  if (/"code"\s*:\s*(?:2|4|17|32|613)\b/.test(bodyText)) return true;
  return false;
}

export function pruneInsightsCache(
  ranges: Record<string, CachedRangeInsights>,
  maxEntries = MAX_CACHED_RANGES
): Record<string, CachedRangeInsights> {
  const entries = Object.entries(ranges).sort((a, b) =>
    (b[1].fetchedAt || "").localeCompare(a[1].fetchedAt || "")
  );
  return Object.fromEntries(entries.slice(0, Math.max(1, maxEntries)));
}

export function buildSafeInsightsDateBounds(
  fromDate: string,
  toDate: string,
  nowMs: number = Date.now()
): { safeFrom: string; safeTo: string; sinceSec: number; untilSec: number } {
  const safeTo = toDate >= fromDate ? toDate : fromDate;
  const [ty, tm, td] = safeTo.split("-").map(Number);
  const earliestAllowed = new Date(Date.UTC(ty, tm - 1, td - (MAX_INSIGHTS_RANGE_DAYS - 1), 12, 0, 0))
    .toISOString()
    .slice(0, 10);
  const rawFrom = fromDate <= toDate ? fromDate : toDate;
  const safeFrom = rawFrom < earliestAllowed ? earliestAllowed : rawFrom;

  const nowSec = Math.floor(nowMs / 1000);
  const fromUtcMs = Date.parse(getVancouverDayStartUtcIso(safeFrom));
  const nextDayStr = new Date(Date.UTC(ty, tm - 1, td + 1, 12, 0, 0)).toISOString().slice(0, 10);
  const toUtcEndMs = Date.parse(getVancouverDayStartUtcIso(nextDayStr));

  const sinceSec = Math.max(THREADS_INSIGHTS_MIN_SINCE, Math.floor(fromUtcMs / 1000));
  const untilSec = Math.min(nowSec, Math.max(sinceSec + 3600, Math.floor(toUtcEndMs / 1000)));
  return { safeFrom, safeTo, sinceSec, untilSec };
}

/**
 * Splits a multi-month / 1-year date range into sequential non-overlapping <=90-day chunks
 * so Meta Threads Insights API (which caps single calls at 90 days) can accurately return up to 1 year.
 */
export function splitInsightsDateChunks(
  fromDate: string,
  toDate: string,
  maxTotalDays = MAX_TOTAL_INSIGHTS_DAYS,
  maxChunkDays = MAX_INSIGHTS_RANGE_DAYS
): Array<{ from: string; to: string }> {
  const safeTo = toDate >= fromDate ? toDate : fromDate;
  const rawFrom = fromDate <= toDate ? fromDate : toDate;

  const [ty, tm, td] = safeTo.split("-").map(Number);
  const earliestBySpan = new Date(Date.UTC(ty, tm - 1, td - (maxTotalDays - 1), 12, 0, 0))
    .toISOString()
    .slice(0, 10);

  let cursor = rawFrom < earliestBySpan ? earliestBySpan : rawFrom;
  if (cursor < THREADS_INSIGHTS_MIN_DATE) {
    cursor = THREADS_INSIGHTS_MIN_DATE;
  }
  if (cursor > safeTo) {
    return [{ from: safeTo, to: safeTo }];
  }

  const chunks: Array<{ from: string; to: string }> = [];
  while (cursor <= safeTo) {
    const [cy, cm, cd] = cursor.split("-").map(Number);
    const chunkEnd = new Date(Date.UTC(cy, cm - 1, cd + (maxChunkDays - 1), 12, 0, 0))
      .toISOString()
      .slice(0, 10);
    const to = chunkEnd < safeTo ? chunkEnd : safeTo;
    chunks.push({ from: cursor, to });
    if (to >= safeTo) break;
    const [ey, em, ed] = to.split("-").map(Number);
    cursor = new Date(Date.UTC(ey, em - 1, ed + 1, 12, 0, 0)).toISOString().slice(0, 10);
  }
  return chunks;
}

async function fetchThreadsApiWithRetry(
  url: string,
  timeoutMs = 10_000
): Promise<{
  ok: boolean;
  status: number;
  bodyText: string;
  json: unknown;
  isTransient: boolean;
}> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      const bodyText = await resp.text();
      if (resp.ok) {
        let json: unknown = null;
        try {
          json = JSON.parse(bodyText);
        } catch {
          json = null;
        }
        return { ok: true, status: resp.status, bodyText, json, isTransient: false };
      }

      const transient = isTransientThreadsError(resp.status, bodyText);
      if (transient && attempt === 0) {
        const retryAfterSec = Number(resp.headers.get("retry-after"));
        const delayMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(4_000, Math.max(1_200, retryAfterSec * 1000))
            : 1_500;
        await sleep(delayMs);
        continue;
      }

      return { ok: false, status: resp.status, bodyText, json: null, isTransient: transient };
    } catch (err) {
      if (attempt === 0) {
        await sleep(1_200);
        continue;
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, status: 0, bodyText: msg, json: null, isTransient: true };
    }
  }

  return { ok: false, status: 500, bodyText: "Unknown retry error", json: null, isTransient: true };
}

async function loadInsightsCache(db: D1Database): Promise<ThreadsInsightsCache> {
  const row = await db
    .prepare(`SELECT value FROM system_settings WHERE key = ?`)
    .bind(THREADS_INSIGHTS_CACHE_KEY)
    .first<{ value: string }>();

  if (!row?.value) {
    return { ranges: {} };
  }
  try {
    const parsed = JSON.parse(row.value) as Partial<ThreadsInsightsCache>;
    return {
      followers: parsed.followers,
      ranges: parsed.ranges && typeof parsed.ranges === "object" ? parsed.ranges : {},
      backoffUntil: parsed.backoffUntil ?? null,
      lastSyncAt: parsed.lastSyncAt ?? null,
      lastPostsImportAt: parsed.lastPostsImportAt ?? null,
    };
  } catch {
    return { ranges: {} };
  }
}

async function saveInsightsCache(db: D1Database, cache: ThreadsInsightsCache): Promise<void> {
  const trimmed: ThreadsInsightsCache = {
    ...cache,
    ranges: pruneInsightsCache(cache.ranges),
  };
  await upsertSetting(db, THREADS_INSIGHTS_CACHE_KEY, JSON.stringify(trimmed));
}

async function resolveThreadsUserId(
  db: D1Database,
  env: WorkerEnv,
  accessToken: string
): Promise<string> {
  const envUserId = env.THREADS_USER_ID?.trim();
  if (envUserId) return envUserId;

  const cachedRow = await db
    .prepare(`SELECT value FROM system_settings WHERE key = ?`)
    .bind(THREADS_CACHED_USER_ID_KEY)
    .first<{ value: string }>();
  if (cachedRow?.value?.trim()) {
    return cachedRow.value.trim();
  }

  const profile = await getThreadsProfile(accessToken);
  await upsertSetting(db, THREADS_CACHED_USER_ID_KEY, profile.id);
  if (profile.username) {
    await upsertSetting(db, "threads_username", profile.username);
  }
  return profile.id;
}

export interface ThreadsProfile {
  id: string;
  username: string;
  name?: string;
  threads_profile_picture_url?: string;
}

export interface RemoteThreadsPost {
  id: string;
  text?: string;
  media_type?: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp?: string;
  topic_tag?: string;
  is_quote_post?: boolean;
  username?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function getThreadsProfile(accessToken: string): Promise<ThreadsProfile> {
  const url = `${THREADS_API_BASE}/me?fields=id,username,name,threads_profile_picture_url&access_token=${encodeURIComponent(accessToken)}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!resp.ok) {
    const err = (await resp.text()).slice(0, 300);
    throw new Error(`Threads /me 查詢失敗 (HTTP ${resp.status}): ${err}`);
  }
  return (await resp.json()) as ThreadsProfile;
}

export async function fetchUserThreadsPostsWithPaging(
  accessToken: string,
  userId: string,
  limit = 50
): Promise<{
  posts: RemoteThreadsPost[];
  reachedEnd: boolean;
  nextCursor: string | null;
}> {
  const capped = Math.max(1, Math.min(100, Math.floor(limit)));
  const fields =
    "id,media_product_type,media_type,media_url,permalink,username,text,timestamp,thumbnail_url,topic_tag,is_quote_post";
  let nextUrl: string | null =
    `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads?fields=${encodeURIComponent(fields)}&limit=${capped}&access_token=${encodeURIComponent(accessToken)}`;

  const collected: RemoteThreadsPost[] = [];
  const seenIds = new Set<string>();
  let nextCursor: string | null = null;
  let reachedEnd = false;

  for (let page = 0; page < 3 && nextUrl && collected.length < capped; page++) {
    const resp = await fetch(nextUrl, { signal: AbortSignal.timeout(14_000) });
    if (!resp.ok) {
      if (collected.length > 0) {
        reachedEnd = false;
        break;
      }
      const err = (await resp.text()).slice(0, 300);
      throw new Error(`讀取 Threads 過往帖文失敗 (HTTP ${resp.status}): ${err}`);
    }
    const data = (await resp.json()) as {
      data?: RemoteThreadsPost[];
      paging?: { next?: string; cursors?: { after?: string } };
    };
    const items = Array.isArray(data.data) ? data.data : [];
    for (const item of items) {
      if (!item?.id || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      collected.push(item);
      if (collected.length >= capped) break;
    }
    nextUrl = data.paging?.next ?? null;
    nextCursor = data.paging?.cursors?.after?.trim() || null;
    if (!nextUrl || items.length === 0) {
      reachedEnd = true;
      nextCursor = null;
      break;
    }
  }

  return { posts: collected, reachedEnd, nextCursor };
}

export async function fetchUserThreadsPosts(
  accessToken: string,
  userId: string,
  limit = 50
): Promise<RemoteThreadsPost[]> {
  const res = await fetchUserThreadsPostsWithPaging(accessToken, userId, limit);
  return res.posts;
}

/**
 * Fetches remaining live post IDs (lightweight `fields=id&limit=100` pages) so sync can
 * accurately detect and remove locally cached posts that were deleted directly on Threads.
 */
async function fetchRemainingThreadsPostIds(
  accessToken: string,
  userId: string,
  initialAfterCursor: string,
  maxPages = 6
): Promise<{ ids: string[]; oldestTimestamp: string | null; reachedEnd: boolean }> {
  const ids: string[] = [];
  let cursor: string | null = initialAfterCursor;
  let oldestTimestamp: string | null = null;
  let reachedEnd = false;

  for (let page = 0; page < maxPages && cursor; page++) {
    const url = `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads?fields=id,timestamp&limit=100&after=${encodeURIComponent(cursor)}&access_token=${encodeURIComponent(accessToken)}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!resp.ok) {
      return { ids, oldestTimestamp, reachedEnd: false };
    }
    const data = (await resp.json()) as {
      data?: Array<{ id?: string; timestamp?: string }>;
      paging?: { next?: string; cursors?: { after?: string } };
    };
    const items = Array.isArray(data.data) ? data.data : [];
    for (const item of items) {
      if (item?.id) ids.push(item.id);
      if (item?.timestamp) {
        const tsIso = new Date(item.timestamp).toISOString();
        if (!oldestTimestamp || tsIso < oldestTimestamp) {
          oldestTimestamp = tsIso;
        }
      }
    }
    const nextAfter = data.paging?.cursors?.after?.trim() || null;
    if (!data.paging?.next || !nextAfter || items.length === 0) {
      reachedEnd = true;
      break;
    }
    cursor = nextAfter;
  }

  return { ids, oldestTimestamp, reachedEnd };
}

/**
 * Pure helper selecting local published post row IDs that were deleted on Threads:
 * - When `reachedEnd` is true (all live Threads posts fetched), removes EVERY local published post
 *   whose `threads_post_id` is absent from `liveIds`.
 * - When `reachedEnd` is false (account exceeds scan cap), removes only missing posts whose
 *   timestamp falls within the covered `[oldestSyncedTimestampIso, now]` window so older history
 *   beyond the scanned window is preserved safely.
 */
export function selectDeletedLocalPostIds(params: {
  localPosts: Array<{
    id: string;
    threads_post_id: string | null;
    published_at: string | null;
    created_at: string;
  }>;
  liveIds: Set<string>;
  reachedEnd: boolean;
  oldestSyncedTimestampIso: string | null;
}): string[] {
  const { localPosts, liveIds, reachedEnd, oldestSyncedTimestampIso } = params;
  const toDelete: string[] = [];

  for (const row of localPosts) {
    const remoteId = row.threads_post_id?.trim() || "";
    if (remoteId && liveIds.has(remoteId)) {
      continue;
    }
    if (reachedEnd) {
      toDelete.push(row.id);
      continue;
    }
    const postTs = row.published_at || row.created_at;
    if (oldestSyncedTimestampIso && postTs && postTs >= oldestSyncedTimestampIso) {
      toDelete.push(row.id);
    }
  }

  return toDelete;
}

/**
 * Matches a leading 【XX台】 prefix in Threads post text to a configured channel.
 */
export function detectChannelIdFromText(text: string, channels: Channel[]): string | null {
  const match = text.trimStart().match(/^【([^】]{1,20})】/);
  if (!match?.[1]) return null;
  const label = match[1].trim();
  const exact = channels.find((c) => c.name === label);
  if (exact) return exact.id;
  const partial = channels.find((c) => label.includes(c.name) || c.name.includes(label));
  return partial?.id ?? null;
}

export async function exchangeShortLivedThreadsToken(
  db: D1Database,
  env: WorkerEnv,
  shortLivedToken: string
): Promise<{
  accessToken: string;
  expiresInSeconds: number;
  expiresAt: string;
  username: string | null;
  userId: string | null;
  mode: "exchanged" | "direct_long_lived";
}> {
  const cleanToken = shortLivedToken.trim();
  if (!cleanToken) {
    throw new Error("請提供有效的 Threads 用戶憑證或短期 Token。");
  }

  const appSecret = env.THREADS_APP_SECRET?.trim();
  let finalToken: string | null = null;
  let expiresInSeconds = 5_184_000; // Default 60 days
  let mode: "exchanged" | "direct_long_lived" = "exchanged";
  let exchangeError: string | null = null;

  // Step 1: Try exchanging as a 1-hour short-lived token if app secret is configured
  if (appSecret) {
    const exchangeUrl = `${THREADS_API_ROOT}/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(appSecret)}&access_token=${encodeURIComponent(cleanToken)}`;
    try {
      const resp = await fetch(exchangeUrl, { signal: AbortSignal.timeout(15_000) });
      if (resp.ok) {
        const data = (await resp.json()) as {
          access_token?: string;
          token_type?: string;
          expires_in?: number;
        };
        if (data.access_token) {
          finalToken = data.access_token;
          expiresInSeconds = Number(data.expires_in ?? 5_184_000);
          mode = "exchanged";
        } else {
          exchangeError = "Threads API 回應缺少 access_token";
        }
      } else {
        const errText = (await resp.text()).slice(0, 350);
        exchangeError = `HTTP ${resp.status}: ${errText}`;
      }
    } catch (err) {
      exchangeError = err instanceof Error ? err.message : String(err);
    }
  }

  let username: string | null = null;
  let userId: string | null = env.THREADS_USER_ID?.trim() ?? null;

  // Step 2: If exchange failed (e.g., token is already a 60-day User Token from Meta User Token Generator)
  // or THREADS_APP_SECRET is not set, verify the pasted token directly via GET /v1.0/me
  if (!finalToken) {
    try {
      const profile = await getThreadsProfile(cleanToken);
      finalToken = cleanToken;
      mode = "direct_long_lived";
      expiresInSeconds = 5_184_000; // Meta User Token Generator issues 60-day long-lived user tokens
      username = profile.username ?? null;
      userId = profile.id ?? userId;
    } catch (verifyErr) {
      const verifyMsg = verifyErr instanceof Error ? verifyErr.message : String(verifyErr);
      const detail = exchangeError ? `${verifyMsg}（短期交換亦失敗：${exchangeError}）` : verifyMsg;
      await writeLog(db, "error", "threads", `Threads 憑證驗證與套用失敗`, {
        verifyError: verifyMsg,
        exchangeError,
      });
      throw new Error(`Threads 憑證無效或已過期：${detail}`);
    }
  } else {
    try {
      const profile = await getThreadsProfile(finalToken);
      username = profile.username ?? null;
      userId = profile.id ?? userId;
    } catch {
      // Non-fatal after successful token exchange
    }
  }

  const saved = await saveRefreshedThreadsToken(
    db,
    env,
    finalToken,
    expiresInSeconds,
    username
  );
  if (userId) {
    await upsertSetting(db, THREADS_CACHED_USER_ID_KEY, userId);
  }
  await upsertSetting(db, "auto_refresh_threads_token", "true");

  await writeLog(
    db,
    "success",
    "threads",
    mode === "direct_long_lived"
      ? `已驗證並直接套用 Meta 60 天用戶憑證並啟用自動續期${username ? ` (@${username})` : ""}`
      : `已將短期 Token 成功轉換為 60 天長效憑證並啟用自動續期${username ? ` (@${username})` : ""}`,
    {
      mode,
      username,
      userId,
      expiresAt: saved.expiresAt,
      expiresInDays: Math.round(expiresInSeconds / 86400),
    }
  );

  return {
    accessToken: finalToken,
    expiresInSeconds,
    expiresAt: saved.expiresAt,
    username,
    userId,
    mode,
  };
}

export async function refreshThreadsAccessToken(
  db: D1Database,
  env: WorkerEnv,
  force = false
): Promise<{
  refreshed: boolean;
  reason: string;
  expiresAt: string | null;
}> {
  const tokenInfo = await getEffectiveThreadsToken(db, env);
  if (!tokenInfo.token) {
    return { refreshed: false, reason: "未設定 THREADS_ACCESS_TOKEN", expiresAt: null };
  }

  const now = Date.now();
  if (!force && tokenInfo.refreshedAt && tokenInfo.expiresAt) {
    const lastRefreshedMs = Date.parse(tokenInfo.refreshedAt);
    const expiresMs = Date.parse(tokenInfo.expiresAt);
    const hoursSinceRefresh = (now - lastRefreshedMs) / (1000 * 60 * 60);
    const daysRemaining = (expiresMs - now) / (1000 * 60 * 60 * 24);

    if (hoursSinceRefresh < 25) {
      return {
        refreshed: false,
        reason: `Token 於 ${hoursSinceRefresh.toFixed(1)} 小時前剛刷新，無需重複更新`,
        expiresAt: tokenInfo.expiresAt,
      };
    }
    if (daysRemaining > 15) {
      return {
        refreshed: false,
        reason: `Token 尚餘約 ${Math.floor(daysRemaining)} 天有效，系統將於到期前自動續期 60 天`,
        expiresAt: tokenInfo.expiresAt,
      };
    }
  }

  const refreshUrl = `${THREADS_API_ROOT}/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(tokenInfo.token)}`;
  const resp = await fetch(refreshUrl, { signal: AbortSignal.timeout(12_000) });

  if (!resp.ok) {
    const errText = (await resp.text()).slice(0, 300);
    await writeLog(db, "error", "threads", `Threads Token 自動更新失敗 (HTTP ${resp.status})`, {
      error: errText,
    });
    throw new Error(`Threads Token 刷新失敗 (HTTP ${resp.status}): ${errText}`);
  }

  const data = (await resp.json()) as {
    access_token?: string;
    token_type?: string;
    expires_in?: number;
  };

  if (!data.access_token) {
    throw new Error("Threads Token 刷新回應缺少 access_token");
  }

  const expiresIn = Number(data.expires_in ?? 5_184_000);
  let username = tokenInfo.username;
  try {
    const profile = await getThreadsProfile(data.access_token);
    username = profile.username;
  } catch {
    // Keep existing cached username
  }

  const saved = await saveRefreshedThreadsToken(db, env, data.access_token, expiresIn, username);

  await writeLog(
    db,
    "success",
    "threads",
    "已自動延長 Threads Long-Lived Access Token 有效期（60 天）",
    {
      username,
      expiresAt: saved.expiresAt,
    }
  );

  return {
    refreshed: true,
    reason: "已成功延長 60 天有效期並加密儲存於 D1",
    expiresAt: saved.expiresAt,
  };
}

/**
 * Checks a newly created Threads container's status until FINISHED (or ERROR/EXPIRED).
 * Prevents Meta's race condition (error_subcode 4279009: Media not found).
 */
async function waitForContainerReady(
  accessToken: string,
  containerId: string,
  isImage: boolean
): Promise<"FINISHED" | "PUBLISHED"> {
  const maxAttempts = isImage ? 6 : 3;
  // Brief initial delay so Meta edge nodes index the freshly created container ID
  await sleep(isImage ? 2000 : 1200);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const statusUrl = `${THREADS_API_BASE}/${encodeURIComponent(containerId)}?fields=id,status,error_message&access_token=${encodeURIComponent(accessToken)}`;
      const resp = await fetch(statusUrl, { signal: AbortSignal.timeout(10_000) });
      if (resp.ok) {
        const json = (await resp.json()) as {
          status?: string;
          error_message?: string;
        };
        const st = (json.status ?? "").toUpperCase();
        if (st === "PUBLISHED") return "PUBLISHED";
        if (st === "FINISHED") {
          // Small extra replication grace period before threads_publish
          await sleep(1200);
          return "FINISHED";
        }
        if (st === "ERROR" || st === "EXPIRED") {
          throw new Error(
            `Threads 媒體處理失敗 (${st})：${json.error_message || "圖片網址可能無法被 Meta 伺服器存取或格式不支援，請嘗試改為純文字或更換圖片網址。"}`
          );
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Threads 媒體處理失敗")) {
        throw err;
      }
    }
    if (attempt < maxAttempts) {
      await sleep(1800);
    }
  }
  return "FINISHED";
}

export function buildFirstReplyLinkText(
  sourceUrl: string,
  sourceUrlPrefix?: string | null
): string {
  const cleanUrl = sourceUrl.trim();
  if (!cleanUrl) return "";
  const prefix = sourceUrlPrefix?.trim();
  const raw = prefix ? `${prefix} ${cleanUrl}` : `🔗 ${cleanUrl}`;
  return raw.slice(0, 500);
}

export interface ThreadReplyPayload {
  text: string;
  linkAttachment: string | null;
  isLinkReply: boolean;
}

/**
 * Normalizes custom thread replies (max 5) and optional first-reply source link into an ordered
 * chain of reply payloads ready for sequential Threads publishing via `reply_to_id`.
 */
export function buildThreadReplyPayloads(params: {
  threadReplies?: string[] | null;
  linkInFirstReply?: boolean;
  sourceUrl?: string | null;
  sourceUrlPrefix?: string | null;
}): ThreadReplyPayload[] {
  const payloads: ThreadReplyPayload[] = [];
  const rawReplies = Array.isArray(params.threadReplies) ? params.threadReplies : [];
  for (const raw of rawReplies) {
    if (payloads.length >= 5) break;
    const text = String(raw ?? "").trim();
    if (!text) continue;
    const urlMatch = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]\u3000-\u9fff\uff00-\uffef]+/i);
    payloads.push({
      text,
      linkAttachment: urlMatch?.[0] ?? null,
      isLinkReply: false,
    });
  }

  const cleanSourceUrl = params.sourceUrl?.trim() || "";
  if (params.linkInFirstReply && cleanSourceUrl) {
    const linkText = buildFirstReplyLinkText(cleanSourceUrl, params.sourceUrlPrefix);
    if (linkText) {
      payloads.push({
        text: linkText,
        linkAttachment: /^https?:\/\//i.test(cleanSourceUrl) ? cleanSourceUrl : null,
        isLinkReply: true,
      });
    }
  }

  return payloads;
}

export async function publishPostToThreads(
  db: D1Database,
  env: WorkerEnv,
  params: {
    text: string;
    mediaType: "TEXT" | "IMAGE";
    imageUrl?: string | null;
    imageUrls?: string[] | null;
    linkAttachment?: string | null;
    topicTag?: string | null;
    replyToId?: string | null;
  }
): Promise<{
  containerId: string;
  threadsPostId: string;
  permalink: string | null;
  mediaUrl: string | null;
  imageCount: number;
}> {
  const tokenInfo = await getEffectiveThreadsToken(db, env);
  if (!tokenInfo.token) {
    throw new Error("尚未設定 THREADS_ACCESS_TOKEN，無法發佈至 Threads。");
  }

  const userId = await resolveThreadsUserId(db, env, tokenInfo.token);

  const safeText = params.text.trim().slice(0, 500);
  if (!safeText) {
    throw new Error("帖文內容不能為空。");
  }

  const rawList =
    Array.isArray(params.imageUrls) && params.imageUrls.length > 0
      ? params.imageUrls
      : params.imageUrl?.trim()
        ? [params.imageUrl.trim()]
        : [];
  const cleanImageUrls =
    params.mediaType === "IMAGE"
      ? [...new Set(rawList.map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u)))].slice(
          0,
          20
        )
      : [];

  const useImage = cleanImageUrls.length > 0;
  const useCarousel = cleanImageUrls.length >= 2;
  const cleanReplyToId = params.replyToId?.trim() || "";
  // Threads API only allows topic_tag on top-level root posts (never on replies)
  const cleanTag =
    !cleanReplyToId && params.topicTag?.trim()
      ? params.topicTag.replace(/[#&.,!?;:()[\]{}"'`]/g, "").trim().slice(0, 50)
      : "";

  let containerId = "";

  if (useCarousel) {
    // Step 1A: Create individual carousel item containers (2-20 images) in gentle batches of 5
    const childIds: string[] = [];
    const batchSize = 5;
    for (let i = 0; i < cleanImageUrls.length; i += batchSize) {
      const slice = cleanImageUrls.slice(i, i + batchSize);
      const batchCreated = await Promise.all(
        slice.map(async (imgUrl, offsetIdx) => {
          const itemForm = new URLSearchParams({
            media_type: "IMAGE",
            image_url: imgUrl,
            is_carousel_item: "true",
            access_token: tokenInfo.token!,
          });
          const resp = await fetch(`${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: itemForm.toString(),
            signal: AbortSignal.timeout(15_000),
          });
          if (!resp.ok) {
            const errText = (await resp.text()).slice(0, 300);
            throw new Error(
              `Threads 建立第 ${i + offsetIdx + 1} 張輪播圖片容器失敗 (HTTP ${resp.status}): ${errText}`
            );
          }
          const data = (await resp.json()) as { id?: string };
          if (!data.id) {
            throw new Error(`Threads 建立第 ${i + offsetIdx + 1} 張輪播圖片容器未回傳 id`);
          }
          return data.id;
        })
      );
      childIds.push(...batchCreated);
    }

    // Step 1B: Wait for all child image containers to finish processing in parallel
    await Promise.all(
      childIds.map((childId) => waitForContainerReady(tokenInfo.token!, childId, true))
    );

    // Step 1C: Create parent CAROUSEL container
    const parentForm = new URLSearchParams({
      media_type: "CAROUSEL",
      children: childIds.join(","),
      text: safeText,
      access_token: tokenInfo.token,
    });
    if (cleanTag) {
      parentForm.set("topic_tag", cleanTag);
    }
    if (cleanReplyToId) {
      parentForm.set("reply_to_id", cleanReplyToId);
    }

    const parentResp = await fetch(`${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: parentForm.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!parentResp.ok) {
      const errText = (await parentResp.text()).slice(0, 400);
      throw new Error(`Threads 建立多圖輪播容器失敗 (HTTP ${parentResp.status}): ${errText}`);
    }
    const parentData = (await parentResp.json()) as { id?: string };
    if (!parentData.id) {
      throw new Error("Threads 建立多圖輪播容器成功但未回傳 creation_id");
    }
    containerId = parentData.id;
  } else {
    // Single IMAGE or TEXT container
    const containerForm = new URLSearchParams({
      media_type: useImage ? "IMAGE" : "TEXT",
      text: safeText,
      access_token: tokenInfo.token,
    });

    if (useImage) {
      containerForm.set("image_url", cleanImageUrls[0]);
    } else if (params.linkAttachment?.trim()) {
      const cleanLink = params.linkAttachment.trim();
      if (/^https?:\/\//i.test(cleanLink)) {
        containerForm.set("link_attachment", cleanLink);
      }
    }

    if (cleanTag) {
      containerForm.set("topic_tag", cleanTag);
    }
    if (cleanReplyToId) {
      containerForm.set("reply_to_id", cleanReplyToId);
    }

    const createResp = await fetch(`${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: containerForm.toString(),
      signal: AbortSignal.timeout(15_000),
    });

    if (!createResp.ok) {
      const errText = (await createResp.text()).slice(0, 400);
      throw new Error(`Threads 建立媒體容器失敗 (HTTP ${createResp.status}): ${errText}`);
    }

    const createData = (await createResp.json()) as { id?: string };
    if (!createData.id) {
      throw new Error("Threads 建立容器成功但未回傳 creation_id");
    }
    containerId = createData.id;
  }

  // Step 2: Poll container readiness so Meta finishes indexing/downloading media before publish
  const readyState = await waitForContainerReady(tokenInfo.token, containerId, useImage);

  // Step 3: Publish container with exponential backoff retry for Meta 4279009 propagation race
  let publishedPostId: string | null = readyState === "PUBLISHED" ? containerId : null;
  let lastPublishError = "";

  if (!publishedPostId) {
    const publishForm = new URLSearchParams({
      creation_id: containerId,
      access_token: tokenInfo.token,
    });
    const retryDelays = [2000, 3000, 4000];

    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      const publishResp = await fetch(
        `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads_publish`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: publishForm.toString(),
          signal: AbortSignal.timeout(15_000),
        }
      );

      if (publishResp.ok) {
        const publishData = (await publishResp.json()) as { id?: string };
        if (publishData.id) {
          publishedPostId = publishData.id;
          break;
        }
      }

      const errText = (await publishResp.text()).slice(0, 400);
      lastPublishError = `Threads 發佈容器失敗 (HTTP ${publishResp.status}): ${errText}`;

      const isRetryable =
        errText.includes("4279009") ||
        errText.includes("Media not found") ||
        errText.includes('"is_transient":true') ||
        publishResp.status >= 500;

      if (!isRetryable || attempt === retryDelays.length) {
        break;
      }

      await sleep(retryDelays[attempt]);
    }
  }

  // Fallback check: verify if container actually transitioned to PUBLISHED despite edge error
  if (!publishedPostId) {
    try {
      const checkResp = await fetch(
        `${THREADS_API_BASE}/${encodeURIComponent(containerId)}?fields=id,status&access_token=${encodeURIComponent(tokenInfo.token)}`,
        { signal: AbortSignal.timeout(8_000) }
      );
      if (checkResp.ok) {
        const checkData = (await checkResp.json()) as { status?: string };
        if ((checkData.status ?? "").toUpperCase() === "PUBLISHED") {
          publishedPostId = containerId;
        }
      }
    } catch {
      // Ignore fallback error
    }
  }

  if (!publishedPostId) {
    throw new Error(
      lastPublishError.includes("4279009") && useImage
        ? `${lastPublishError}（提示：Meta 伺服器可能無法下載圖片網址，請嘗試切換為「純文字」或更換公開圖片網址後再發佈）`
        : lastPublishError || "Threads 發佈失敗（未回傳 post id）"
    );
  }

  // Step 4: Fetch live permalink & Meta-hosted media_url (non-fatal)
  let permalink: string | null = null;
  let mediaUrl: string | null = null;
  try {
    const metaResp = await fetch(
      `${THREADS_API_BASE}/${encodeURIComponent(publishedPostId)}?fields=id,permalink,media_url&access_token=${encodeURIComponent(tokenInfo.token)}`,
      { signal: AbortSignal.timeout(8_000) }
    );
    if (metaResp.ok) {
      const meta = (await metaResp.json()) as { permalink?: string; media_url?: string };
      permalink = meta.permalink ?? null;
      mediaUrl = meta.media_url ?? null;
    }
  } catch {
    // Non-fatal
  }

  return {
    containerId,
    threadsPostId: publishedPostId,
    permalink,
    mediaUrl,
    imageCount: cleanImageUrls.length,
  };
}

/**
 * Publishes a root Threads post followed sequentially by any chained replies (續篇串文)
 * and/or an automated first-reply link comment using Threads Graph API `reply_to_id`.
 * If a reply fails partway through, the already-published root post is still returned cleanly.
 */
export async function publishThreadChainToThreads(
  db: D1Database,
  env: WorkerEnv,
  params: {
    text: string;
    mediaType: "TEXT" | "IMAGE";
    imageUrl?: string | null;
    imageUrls?: string[] | null;
    linkAttachment?: string | null;
    topicTag?: string | null;
    replies?: ThreadReplyPayload[];
  }
): Promise<{
  root: Awaited<ReturnType<typeof publishPostToThreads>>;
  replyIds: string[];
  linkReplyPublished: boolean;
  replyErrors: string[];
}> {
  const root = await publishPostToThreads(db, env, {
    text: params.text,
    mediaType: params.mediaType,
    imageUrl: params.imageUrl,
    imageUrls: params.imageUrls,
    linkAttachment: params.linkAttachment,
    topicTag: params.topicTag,
  });

  const replies = params.replies ?? [];
  const replyIds: string[] = [];
  const replyErrors: string[] = [];
  let linkReplyPublished = false;

  if (replies.length > 0) {
    // Brief propagation buffer before chaining the first reply onto the newly published root post
    await sleep(1_500);
    let parentId = root.threadsPostId;

    for (let i = 0; i < replies.length; i++) {
      const item = replies[i];
      if (i > 0) {
        await sleep(1_200);
      }
      try {
        const res = await publishPostToThreads(db, env, {
          text: item.text,
          mediaType: "TEXT",
          linkAttachment: item.linkAttachment,
          replyToId: parentId,
        });
        replyIds.push(res.threadsPostId);
        parentId = res.threadsPostId;
        if (item.isLinkReply) {
          linkReplyPublished = true;
        }
      } catch (err) {
        const label = item.isLinkReply ? "首則連結留言" : `第 ${i + 1} 則續篇`;
        const msg = err instanceof Error ? err.message : String(err);
        replyErrors.push(`${label}發佈失敗：${msg}`);
        break;
      }
    }
  }

  return { root, replyIds, linkReplyPublished, replyErrors };
}

interface InsightMetric {
  name: string;
  period?: string;
  values?: Array<{ value: number | string; end_time?: string }>;
  total_value?: { value: number | string };
}

function extractMetricNumber(found: InsightMetric | undefined): number | null {
  if (!found) return null;
  if (found.total_value?.value !== undefined && found.total_value?.value !== null) {
    const num = Number(found.total_value.value);
    if (Number.isFinite(num)) return num;
  }
  if (Array.isArray(found.values) && found.values.length > 0) {
    let sum = 0;
    let hasValid = false;
    for (const pt of found.values) {
      if (pt?.value !== undefined && pt?.value !== null) {
        const num = Number(pt.value);
        if (Number.isFinite(num)) {
          sum += num;
          hasValid = true;
        }
      }
    }
    if (hasValid) return sum;
  }
  return null;
}

function extractMetricValue(metrics: InsightMetric[], name: string): number {
  return extractMetricNumber(metrics.find((m) => m.name === name)) ?? 0;
}

/**
 * Parses per-post Threads insights payload safely without zeroing out omitted metrics
 * or empty responses (such as REPOST_FACADE items).
 */
export function parsePostInsightsMetrics(metrics: InsightMetric[]): {
  views: number | null;
  likes: number | null;
  replies: number | null;
  reposts: number | null;
  quotes: number | null;
  hasAny: boolean;
} {
  const views = extractMetricNumber(metrics.find((m) => m.name === "views"));
  const likes = extractMetricNumber(metrics.find((m) => m.name === "likes"));
  const replies = extractMetricNumber(metrics.find((m) => m.name === "replies"));
  const reposts = extractMetricNumber(metrics.find((m) => m.name === "reposts"));
  const quotes = extractMetricNumber(metrics.find((m) => m.name === "quotes"));
  const hasAny =
    views !== null ||
    likes !== null ||
    replies !== null ||
    reposts !== null ||
    quotes !== null;
  return { views, likes, replies, reposts, quotes, hasAny };
}

/**
 * Extracts per-day breakdown from a Threads time-series metric (`views.values[]`).
 */
function extractDailySeries(metrics: InsightMetric[], name: string): Record<string, number> {
  const out: Record<string, number> = {};
  const found = metrics.find((m) => m.name === name);
  if (!found || !Array.isArray(found.values)) return out;
  for (const pt of found.values) {
    if (!pt.end_time) continue;
    const date = new Date(pt.end_time);
    if (Number.isNaN(date.getTime())) continue;
    // Meta's end_time marks the end of the day bucket; subtract 12h so date bucket lands on the right calendar day
    const bucketDate = getVancouverDateString(new Date(date.getTime() - 12 * 60 * 60 * 1000));
    out[bucketDate] = Number(pt.value) || 0;
  }
  return out;
}

async function persistDailySnapshotsFromInsights(
  db: D1Database,
  followersCount: number,
  dailyViews: Record<string, number>,
  nowIso: string
): Promise<void> {
  const todayDate = getVancouverDateString(new Date(nowIso));
  const stmts: D1PreparedStatement[] = [];

  const upsertDayViewsStmt = db.prepare(
    `INSERT INTO account_insights_snapshots
      (id, snapshot_date, followers_count, views, likes, replies, reposts, quotes, synced_at)
     VALUES (?, ?, 0, ?, 0, 0, 0, 0, ?)
     ON CONFLICT(snapshot_date) DO UPDATE SET
       views = excluded.views,
       synced_at = excluded.synced_at`
  );

  for (const [dateStr, dayViews] of Object.entries(dailyViews)) {
    if (dateStr === todayDate) continue;
    stmts.push(upsertDayViewsStmt.bind(`snap_${dateStr}`, dateStr, dayViews, nowIso));
  }

  const todayViews = dailyViews[todayDate] ?? 0;
  stmts.push(
    db
      .prepare(
        `INSERT INTO account_insights_snapshots
          (id, snapshot_date, followers_count, views, likes, replies, reposts, quotes, synced_at)
         VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?)
         ON CONFLICT(snapshot_date) DO UPDATE SET
           followers_count = CASE WHEN excluded.followers_count > 0 THEN excluded.followers_count ELSE account_insights_snapshots.followers_count END,
           views = CASE WHEN excluded.views > 0 THEN excluded.views ELSE account_insights_snapshots.views END,
           synced_at = excluded.synced_at`
      )
      .bind(`snap_${todayDate}`, todayDate, followersCount, todayViews, nowIso)
  );

  for (let i = 0; i < stmts.length; i += 80) {
    await db.batch(stmts.slice(i, i + 80));
  }
}

const BACKOFF_CLOCK_FMT = new Intl.DateTimeFormat("zh-Hant-CA", {
  timeZone: "America/Vancouver",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatBackoffClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return BACKOFF_CLOCK_FMT.format(d);
}

/**
 * Fetches account-level Threads insights for [fromDate, toDate] with D1 caching (30 min per range,
 * 60 min for followers_count), sequential spacing, single retry on HTTP 500/429, and a 5-min
 * circuit breaker to avoid triggering Meta Threads API rate limits or transient 500 bursts.
 */
export async function fetchThreadsAccountInsightsRange(
  db: D1Database,
  env: WorkerEnv,
  fromDate: string,
  toDate: string,
  options?: { force?: boolean }
): Promise<{
  ok: boolean;
  fromCache: boolean;
  fetchedAt: string | null;
  backoffUntil: string | null;
  followersCount: number;
  views: number;
  likes: number;
  replies: number;
  reposts: number;
  quotes: number;
  dailyViews: Map<string, number>;
  errors: string[];
}> {
  const tokenInfo = await getEffectiveThreadsToken(db, env);
  if (!tokenInfo.token) {
    return {
      ok: false,
      fromCache: false,
      fetchedAt: null,
      backoffUntil: null,
      followersCount: 0,
      views: 0,
      likes: 0,
      replies: 0,
      reposts: 0,
      quotes: 0,
      dailyViews: new Map(),
      errors: ["未設定 THREADS_ACCESS_TOKEN"],
    };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const force = Boolean(options?.force);
  const chunks = splitInsightsDateChunks(fromDate, toDate);
  const safeFrom = chunks[0].from;
  const safeTo = chunks[chunks.length - 1].to;
  const rangeKey = `${safeFrom}:${safeTo}`;

  const cache = await loadInsightsCache(db);
  const cachedRange = cache.ranges[rangeKey];
  const cachedFollowers = cache.followers;

  const isRangeFresh =
    Boolean(cachedRange?.fetchedAt) &&
    nowMs - Date.parse(cachedRange!.fetchedAt) < RANGE_CACHE_TTL_MS;
  const isFollowersFresh =
    Boolean(cachedFollowers?.fetchedAt) &&
    nowMs - Date.parse(cachedFollowers!.fetchedAt) < FOLLOWERS_CACHE_TTL_MS;

  // 1. Fresh D1 cache hit -> 0 Threads API calls!
  if (!force && isRangeFresh && cachedRange) {
    return {
      ok: true,
      fromCache: true,
      fetchedAt: cachedRange.fetchedAt,
      backoffUntil: cache.backoffUntil ?? null,
      followersCount: cachedFollowers?.count ?? 0,
      views: cachedRange.views,
      likes: cachedRange.likes,
      replies: cachedRange.replies,
      reposts: cachedRange.reposts,
      quotes: cachedRange.quotes,
      dailyViews: new Map(Object.entries(cachedRange.dailyViews)),
      errors: [],
    };
  }

  // 2. Active circuit-breaker backoff -> 0 Threads API calls, serve stale cache if available!
  if (!force && cache.backoffUntil && Date.parse(cache.backoffUntil) > nowMs) {
    const untilClock = formatBackoffClock(cache.backoffUntil);
    const notice = `Meta Threads API 暫時忙碌，系統保護暫停請求至 ${untilClock || "稍後"}（目前顯示快取數據）`;
    if (cachedRange) {
      return {
        ok: true,
        fromCache: true,
        fetchedAt: cachedRange.fetchedAt,
        backoffUntil: cache.backoffUntil,
        followersCount: cachedFollowers?.count ?? 0,
        views: cachedRange.views,
        likes: cachedRange.likes,
        replies: cachedRange.replies,
        reposts: cachedRange.reposts,
        quotes: cachedRange.quotes,
        dailyViews: new Map(Object.entries(cachedRange.dailyViews)),
        errors: [notice],
      };
    }
    return {
      ok: false,
      fromCache: true,
      fetchedAt: null,
      backoffUntil: cache.backoffUntil,
      followersCount: cachedFollowers?.count ?? 0,
      views: 0,
      likes: 0,
      replies: 0,
      reposts: 0,
      quotes: 0,
      dailyViews: new Map(),
      errors: [notice],
    };
  }

  const userId = await resolveThreadsUserId(db, env, tokenInfo.token);
  const errors: string[] = [];
  let followersCount = cachedFollowers?.count ?? 0;
  let followersUpdated = false;
  let transientHit = false;

  // 3. Followers count: reuse 60-min cache unless expired or forced (saves 1 call on date switching!)
  if (force || !isFollowersFresh) {
    const fRes = await fetchThreadsApiWithRetry(
      `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads_insights?metric=followers_count&access_token=${encodeURIComponent(tokenInfo.token)}`
    );
    if (fRes.ok && fRes.json && typeof fRes.json === "object") {
      const fMetrics = ((fRes.json as { data?: InsightMetric[] }).data ?? []);
      followersCount = extractMetricValue(fMetrics, "followers_count");
      cache.followers = { count: followersCount, fetchedAt: nowIso };
      followersUpdated = true;
    } else if (fRes.isTransient) {
      transientHit = true;
      errors.push(`Meta Threads 伺服器暫時忙碌（追蹤人數 HTTP ${fRes.status || "timeout"}），已先使用快取數據`);
    } else {
      errors.push(`追蹤人數查詢失敗 (HTTP ${fRes.status}): ${fRes.bodyText.slice(0, 140)}`);
    }

    // Gentle spacing between Meta API calls to avoid burst throttling
    await sleep(350);
  }

  // 4. Engagement metrics for [safeFrom, safeTo] (1 call for <=90d; <=5 sequential 90d chunks for up to 1 year)
  let totalViews = 0;
  let totalLikes = 0;
  let totalReplies = 0;
  let totalReposts = 0;
  let totalQuotes = 0;
  const mergedDailyViews: Record<string, number> = {};
  let succeededChunks = 0;
  let lastChunkErr: { status: number; bodyText: string; isTransient: boolean } | null = null;

  for (let idx = 0; idx < chunks.length; idx++) {
    if (idx > 0) {
      await sleep(250);
    }
    const chunk = chunks[idx];
    const bounds = buildSafeInsightsDateBounds(chunk.from, chunk.to, nowMs);
    let engRes = await fetchThreadsApiWithRetry(
      `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads_insights?metric=views,likes,replies,reposts,quotes&since=${bounds.sinceSec}&until=${bounds.untilSec}&access_token=${encodeURIComponent(tokenInfo.token)}`
    );

    // Only retry without date params for single-window queries if Meta rejected date params with HTTP 400
    if (chunks.length === 1 && !engRes.ok && engRes.status === 400 && !engRes.isTransient) {
      await sleep(300);
      engRes = await fetchThreadsApiWithRetry(
        `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads_insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(tokenInfo.token)}`
      );
    }

    if (engRes.ok && engRes.json && typeof engRes.json === "object") {
      succeededChunks++;
      const metrics = ((engRes.json as { data?: InsightMetric[] }).data ?? []);
      totalViews += extractMetricValue(metrics, "views");
      totalLikes += extractMetricValue(metrics, "likes");
      totalReplies += extractMetricValue(metrics, "replies");
      totalReposts += extractMetricValue(metrics, "reposts");
      totalQuotes += extractMetricValue(metrics, "quotes");
      const chunkDaily = extractDailySeries(metrics, "views");
      for (const [d, v] of Object.entries(chunkDaily)) {
        if (d >= chunk.from && d <= chunk.to) {
          mergedDailyViews[d] = v;
        }
      }
    } else {
      lastChunkErr = {
        status: engRes.status,
        bodyText: engRes.bodyText,
        isTransient: engRes.isTransient,
      };
      if (engRes.isTransient) {
        transientHit = true;
        break;
      }
    }
  }

  if (succeededChunks > 0) {
    cache.ranges[rangeKey] = {
      fromDate: safeFrom,
      toDate: safeTo,
      views: totalViews,
      likes: totalLikes,
      replies: totalReplies,
      reposts: totalReposts,
      quotes: totalQuotes,
      dailyViews: mergedDailyViews,
      fetchedAt: nowIso,
    };
    if (!transientHit) {
      cache.backoffUntil = null;
    }

    await Promise.all([
      saveInsightsCache(db, cache),
      persistDailySnapshotsFromInsights(db, followersCount, mergedDailyViews, nowIso),
    ]);

    return {
      ok: true,
      fromCache: false,
      fetchedAt: nowIso,
      backoffUntil: cache.backoffUntil ?? null,
      followersCount,
      views: totalViews,
      likes: totalLikes,
      replies: totalReplies,
      reposts: totalReposts,
      quotes: totalQuotes,
      dailyViews: new Map(Object.entries(mergedDailyViews)),
      errors,
    };
  }

  if (lastChunkErr?.isTransient) {
    transientHit = true;
    errors.push(
      `Meta Threads 系統暫時異常（區間數據 HTTP ${lastChunkErr.status || "timeout"}），已先顯示快取數據，請稍後點擊同步重試`
    );
  } else if (lastChunkErr) {
    errors.push(
      `區間數據查詢失敗 (HTTP ${lastChunkErr.status}): ${lastChunkErr.bodyText.slice(0, 140)}`
    );
  }

  if (transientHit) {
    cache.backoffUntil = new Date(nowMs + TRANSIENT_BACKOFF_MS).toISOString();
    await saveInsightsCache(db, cache);
  } else if (followersUpdated) {
    await saveInsightsCache(db, cache);
  }

  // Graceful fallback to stale cached range if we have one
  if (cachedRange) {
    return {
      ok: true,
      fromCache: true,
      fetchedAt: cachedRange.fetchedAt,
      backoffUntil: cache.backoffUntil ?? null,
      followersCount,
      views: cachedRange.views,
      likes: cachedRange.likes,
      replies: cachedRange.replies,
      reposts: cachedRange.reposts,
      quotes: cachedRange.quotes,
      dailyViews: new Map(Object.entries(cachedRange.dailyViews)),
      errors,
    };
  }

  return {
    ok: followersUpdated,
    fromCache: false,
    fetchedAt: followersUpdated ? nowIso : null,
    backoffUntil: cache.backoffUntil ?? null,
    followersCount,
    views: 0,
    likes: 0,
    replies: 0,
    reposts: 0,
    quotes: 0,
    dailyViews: new Map(),
    errors,
  };
}

/**
 * Refreshes per-post Threads insights (`views,likes,replies,reposts,quotes`) strictly in
 * newest-first (`published_at DESC`) order so Page 1 posts are ALWAYS updated first,
 * and safely skips empty payloads (e.g. REPOST_FACADE) without overwriting existing counts to 0.
 */
export async function syncThreadsPostMetricsBatch(
  db: D1Database,
  env: WorkerEnv,
  options?: {
    offset?: number;
    limit?: number;
    accessToken?: string;
  }
): Promise<{
  processedPosts: number;
  syncedPosts: number;
  skippedEmpty: number;
  transientErrors: number;
  nextOffset: number;
  hasMore: boolean;
  errors: string[];
}> {
  const accessToken = options?.accessToken ?? (await getEffectiveThreadsToken(db, env)).token;
  if (!accessToken) {
    throw new Error("尚未設定 THREADS_ACCESS_TOKEN，無法同步帖文數據。");
  }

  const safeOffset = Math.max(0, Math.floor(options?.offset ?? 0));
  const safeLimit = Math.max(1, Math.min(BATCH_POST_METRICS_LIMIT, Math.floor(options?.limit ?? 30)));
  const nowIso = new Date().toISOString();

  // Fetch limit + 1 rows to accurately detect whether more posts remain after this slice
  const { results: rows } = await db
    .prepare(
      `SELECT id, threads_post_id FROM posts
       WHERE status = 'published' AND threads_post_id IS NOT NULL
       ORDER BY published_at DESC, created_at DESC
       LIMIT ? OFFSET ?`
    )
    .bind(safeLimit + 1, safeOffset)
    .all<{ id: string; threads_post_id: string }>();

  const hasMore = rows.length > safeLimit;
  const targetPosts = rows.slice(0, safeLimit);

  const updates: D1PreparedStatement[] = [];
  const updateStmt = db.prepare(
    `UPDATE posts
     SET views = COALESCE(?, views),
         likes = COALESCE(?, likes),
         replies = COALESCE(?, replies),
         reposts = COALESCE(?, reposts),
         quotes = COALESCE(?, quotes),
         metrics_synced_at = ?
     WHERE id = ?`
  );

  const batchSize = 5;
  const errors: string[] = [];
  let skippedEmpty = 0;
  let transientErrors = 0;

  for (let i = 0; i < targetPosts.length; i += batchSize) {
    const slice = targetPosts.slice(i, i + batchSize);
    const results = await Promise.all(
      slice.map(async (post) => {
        const metricsUrl = `${THREADS_API_BASE}/${encodeURIComponent(post.threads_post_id)}/insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(accessToken)}`;
        const res = await fetchThreadsApiWithRetry(metricsUrl, 8_000);
        return { post, res };
      })
    );

    for (const { post, res } of results) {
      if (res.ok && res.json && typeof res.json === "object") {
        const metrics = (res.json as { data?: InsightMetric[] }).data ?? [];
        const parsed = parsePostInsightsMetrics(metrics);
        if (!parsed.hasAny) {
          skippedEmpty++;
          continue;
        }
        updates.push(
          updateStmt.bind(
            parsed.views,
            parsed.likes,
            parsed.replies,
            parsed.reposts,
            parsed.quotes,
            nowIso,
            post.id
          )
        );
      } else if (res.isTransient) {
        transientErrors++;
      } else {
        errors.push(`帖文 ${post.threads_post_id}: HTTP ${res.status} ${res.bodyText.slice(0, 100)}`);
      }
    }

    if (i + batchSize < targetPosts.length) {
      await sleep(150);
    }
  }

  if (transientErrors > 0) {
    errors.push(`有 ${transientErrors} 篇帖文因 Meta 暫時異常未能更新，將於下次同步自動補齊`);
  }

  if (updates.length > 0) {
    await db.batch(updates);
  }

  return {
    processedPosts: targetPosts.length,
    syncedPosts: updates.length,
    skippedEmpty,
    transientErrors,
    nextOffset: safeOffset + targetPosts.length,
    hasMore,
    errors,
  };
}

/**
 * Balanced Threads account & posts sync:
 * - Short 10s anti-double-click guard on manual clicks (bypassed by daily Cron).
 * - Always refreshes account insights for [fromDate, toDate] (2 calls) and persists D1 cache + snapshots.
 * - Always imports up to `syncLimit` (20 / 50 / 100) published posts from Threads (paginated if needed).
 * - Refreshes per-post insights (`views,likes,replies,reposts,quotes`) strictly newest-first for the
 *   first batch (up to 30 posts in this Worker invocation, staying safely under the 50-subrequest limit);
 *   callers syncing 50 or 100 posts can follow up via POST /api/posts/sync-metrics using `nextMetricsOffset`.
 */
export async function syncThreadsAnalytics(
  db: D1Database,
  env: WorkerEnv,
  options?: {
    limit?: number;
    fromDate?: string;
    toDate?: string;
    skipCooldown?: boolean;
  }
): Promise<{
  importedPosts: number;
  deletedPosts: number;
  syncedPosts: number;
  accountSynced: boolean;
  nextMetricsOffset: number;
  hasMoreMetrics: boolean;
  nextPostsCursor: string | null;
  hasMorePosts: boolean;
  cooldown?: boolean;
  cooldownRemainingSeconds?: number;
  errors: string[];
}> {
  const tokenInfo = await getEffectiveThreadsToken(db, env);
  if (!tokenInfo.token) {
    throw new Error("尚未設定 THREADS_ACCESS_TOKEN，無法同步 Threads 帳號與帖文數據。");
  }

  const nowMs = Date.now();
  const now = new Date(nowMs);
  const nowIso = now.toISOString();
  const todayDate = getVancouverDateString(now);
  const [y, m, d] = todayDate.split("-").map(Number);
  const defaultFrom = new Date(Date.UTC(y, m - 1, d - 29, 12, 0, 0)).toISOString().slice(0, 10);

  const fromDate = options?.fromDate || defaultFrom;
  const toDate = options?.toDate || todayDate;
  const cache = await loadInsightsCache(db);

  // Brief 10s anti-double-click guard on manual triggers
  if (!options?.skipCooldown && cache.lastSyncAt) {
    const elapsedMs = nowMs - Date.parse(cache.lastSyncAt);
    if (Number.isFinite(elapsedMs) && elapsedMs < MANUAL_SYNC_COOLDOWN_MS) {
      const remaining = Math.max(1, Math.ceil((MANUAL_SYNC_COOLDOWN_MS - elapsedMs) / 1000));
      return {
        importedPosts: 0,
        deletedPosts: 0,
        syncedPosts: 0,
        accountSynced: false,
        nextMetricsOffset: 0,
        hasMoreMetrics: false,
        nextPostsCursor: null,
        hasMorePosts: false,
        cooldown: true,
        cooldownRemainingSeconds: remaining,
        errors: [],
      };
    }
  }

  const settings = await getAllSettings(db, env);
  const requestedLimit = options?.limit ?? settings.threads_sync_limit ?? 100;
  const isSyncAll = requestedLimit === 0;
  const syncLimit = 100;
  const errors: string[] = [];
  let importedPosts = 0;
  let deletedPosts = 0;
  let nextPostsCursor: string | null = null;
  let hasMorePosts = false;

  const userId = await resolveThreadsUserId(db, env, tokenInfo.token);

  // 1. Sync account insights for [fromDate, toDate] (2 calls; forces fresh data & updates D1 cache + snapshots)
  const rangeRes = await fetchThreadsAccountInsightsRange(db, env, fromDate, toDate, {
    force: true,
  });
  const accountSynced = rangeRes.ok && !rangeRes.fromCache;
  if (rangeRes.errors.length > 0) {
    errors.push(...rangeRes.errors);
  }

  // 2. Import/overwrite published posts from the user's live Threads account & prune deleted posts
  try {
    await sleep(200);
    const [remoteRes, channelsRes, localPostsRes] = await Promise.all([
      fetchUserThreadsPostsWithPaging(tokenInfo.token, userId, syncLimit),
      db.prepare(`SELECT * FROM channels ORDER BY sort_order ASC`).all<Channel>(),
      db
        .prepare(
          `SELECT id, threads_post_id, published_at, created_at
           FROM posts
           WHERE status = 'published'`
        )
        .all<{
          id: string;
          threads_post_id: string | null;
          published_at: string | null;
          created_at: string;
        }>(),
    ]);
    const remotePosts = remoteRes.posts;
    const channels = channelsRes.results;
    const localPosts = localPostsRes.results ?? [];
    nextPostsCursor = remoteRes.nextCursor;
    hasMorePosts = !remoteRes.reachedEnd && Boolean(remoteRes.nextCursor);

    const upsertPostStmt = db.prepare(
      `INSERT INTO posts (
        id, feed_item_id, channel_id, style_id, content, media_type, image_url,
        topic_tag, source_url, status, threads_post_id, threads_permalink,
        published_at, created_at, updated_at
      ) VALUES (?, NULL, ?, NULL, ?, ?, ?, ?, NULL, 'published', ?, ?, ?, ?, ?)
      ON CONFLICT(threads_post_id) WHERE threads_post_id IS NOT NULL DO UPDATE SET
        content = CASE WHEN excluded.content != '' THEN excluded.content ELSE posts.content END,
        media_type = excluded.media_type,
        image_url = excluded.image_url,
        topic_tag = excluded.topic_tag,
        threads_permalink = COALESCE(excluded.threads_permalink, posts.threads_permalink),
        published_at = COALESCE(excluded.published_at, posts.published_at),
        channel_id = COALESCE(excluded.channel_id, posts.channel_id),
        status = 'published',
        updated_at = excluded.updated_at`
    );

    const postStatements: D1PreparedStatement[] = [];
    const liveIds = new Set<string>();
    let oldestSyncedTimestampIso: string | null = null;

    for (const rp of remotePosts) {
      if (!rp.id) continue;
      liveIds.add(rp.id);
      const text = (rp.text ?? "").trim();
      const mediaUrl = rp.media_url || rp.thumbnail_url || null;
      const normalizedMediaType: "TEXT" | "IMAGE" = mediaUrl ? "IMAGE" : "TEXT";
      const detectedChannelId = text ? detectChannelIdFromText(text, channels) : null;
      const publishedAt = rp.timestamp ? new Date(rp.timestamp).toISOString() : nowIso;
      if (!oldestSyncedTimestampIso || publishedAt < oldestSyncedTimestampIso) {
        oldestSyncedTimestampIso = publishedAt;
      }

      postStatements.push(
        upsertPostStmt.bind(
          `th_${rp.id}`,
          detectedChannelId,
          text || "(媒體帖文)",
          normalizedMediaType,
          mediaUrl,
          rp.topic_tag?.trim() || null,
          rp.id,
          rp.permalink || null,
          publishedAt,
          publishedAt,
          nowIso
        )
      );
    }

    for (let i = 0; i < postStatements.length; i += 50) {
      await db.batch(postStatements.slice(i, i + 50));
    }
    importedPosts = postStatements.length;

    // Fetch remaining live IDs (lightweight id-only pages) so posts deleted on Threads are pruned cleanly
    let finalReachedEnd = remoteRes.reachedEnd;
    if (!finalReachedEnd && remoteRes.nextCursor && localPosts.length > remotePosts.length) {
      const extra = await fetchRemainingThreadsPostIds(
        tokenInfo.token,
        userId,
        remoteRes.nextCursor,
        6
      );
      for (const id of extra.ids) liveIds.add(id);
      if (extra.oldestTimestamp && (!oldestSyncedTimestampIso || extra.oldestTimestamp < oldestSyncedTimestampIso)) {
        oldestSyncedTimestampIso = extra.oldestTimestamp;
      }
      finalReachedEnd = extra.reachedEnd;
    }

    const deletedLocalIds = selectDeletedLocalPostIds({
      localPosts,
      liveIds,
      reachedEnd: finalReachedEnd,
      oldestSyncedTimestampIso,
    });

    if (deletedLocalIds.length > 0) {
      for (let i = 0; i < deletedLocalIds.length; i += 40) {
        const chunk = deletedLocalIds.slice(i, i + 40);
        const placeholders = chunk.map(() => "?").join(",");
        await db
          .prepare(`DELETE FROM posts WHERE id IN (${placeholders})`)
          .bind(...chunk)
          .run();
      }
      deletedPosts = deletedLocalIds.length;
    }

    // Reconcile any remaining stored posts whose channel_id disagrees with the leading 【XX台】 prefix in content
    await db
      .prepare(
        `UPDATE posts
         SET channel_id = (
           SELECT c.id FROM channels c
           WHERE trim(posts.content) LIKE ('【' || c.name || '】%')
           LIMIT 1
         ),
         updated_at = ?
         WHERE EXISTS (
           SELECT 1 FROM channels c
           WHERE trim(posts.content) LIKE ('【' || c.name || '】%')
             AND COALESCE(posts.channel_id, '') != c.id
         )`
      )
      .bind(nowIso)
      .run();
  } catch (err) {
    errors.push(`讀取帳號過往帖文失敗：${err instanceof Error ? err.message : String(err)}`);
  }

  // 3. Refresh per-post insights newest-first (Page 1 posts always updated immediately!)
  const firstBatchLimit = Math.min(syncLimit, FIRST_PASS_POST_METRICS_LIMIT);
  const metricsBatch = await syncThreadsPostMetricsBatch(db, env, {
    offset: 0,
    limit: firstBatchLimit,
    accessToken: tokenInfo.token,
  });
  if (metricsBatch.errors.length > 0) {
    errors.push(...metricsBatch.errors);
  }

  const freshCache = await loadInsightsCache(db);
  freshCache.lastPostsImportAt = nowIso;
  freshCache.lastSyncAt = nowIso;
  await saveInsightsCache(db, freshCache);

  const deletedNote = deletedPosts > 0 ? `、移除 ${deletedPosts} 篇已刪除帖文` : "";
  await writeLog(
    db,
    errors.length > 0 ? "warn" : "success",
    "threads",
    `已同步 Threads（${isSyncAll ? "全部同步" : `上限 ${syncLimit} 篇`}）：更新 ${importedPosts} 篇帖文${deletedNote}、同步 ${metricsBatch.syncedPosts} 篇最新數據${accountSynced ? "及帳號分析" : ""}`,
    {
      syncLimit: isSyncAll ? 0 : syncLimit,
      isSyncAll,
      fromDate,
      toDate,
      importedPosts,
      deletedPosts,
      syncedPosts: metricsBatch.syncedPosts,
      skippedEmpty: metricsBatch.skippedEmpty,
      accountSynced,
      errorsCount: errors.length,
      errors: errors.slice(0, 3),
      username: settings.threads_username,
    }
  );

  return {
    importedPosts,
    deletedPosts,
    syncedPosts: metricsBatch.syncedPosts,
    accountSynced,
    nextMetricsOffset: metricsBatch.nextOffset,
    hasMoreMetrics: isSyncAll
      ? metricsBatch.hasMore
      : metricsBatch.hasMore && metricsBatch.nextOffset < syncLimit,
    nextPostsCursor,
    hasMorePosts,
    errors,
  };
}

/**
 * Fetches a single cursor-paginated page (up to 100 posts) from the user's Threads account
 * and upserts them into D1 so the client can safely backfill the entire posting history
 * without exceeding Cloudflare Workers Free Tier subrequest/CPU caps.
 */
export async function syncThreadsHistoryPage(
  db: D1Database,
  env: WorkerEnv,
  options?: { after?: string | null; limit?: number }
): Promise<{
  fetchedCount: number;
  importedPosts: number;
  nextCursor: string | null;
  hasMore: boolean;
  totalStoredPosts: number;
}> {
  const tokenInfo = await getEffectiveThreadsToken(db, env);
  if (!tokenInfo.token) {
    throw new Error("尚未設定 Threads Access Token，無法同步歷史帖文");
  }
  const accessToken = tokenInfo.token;

  const capped = Math.max(10, Math.min(100, Math.floor(options?.limit ?? 100)));
  const userId = await resolveThreadsUserId(db, env, accessToken);
  const fields =
    "id,media_product_type,media_type,media_url,permalink,username,text,timestamp,thumbnail_url,topic_tag,is_quote_post";
  const afterParam = options?.after?.trim()
    ? `&after=${encodeURIComponent(options.after.trim())}`
    : "";
  const url = `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads?fields=${encodeURIComponent(fields)}&limit=${capped}${afterParam}&access_token=${encodeURIComponent(accessToken)}`;

  const [resp, channelsRes] = await Promise.all([
    fetch(url, { signal: AbortSignal.timeout(15_000) }),
    db.prepare(`SELECT * FROM channels ORDER BY sort_order ASC`).all<Channel>(),
  ]);

  if (!resp.ok) {
    const err = (await resp.text()).slice(0, 300);
    throw new Error(`讀取 Threads 歷史帖文失敗 (HTTP ${resp.status}): ${err}`);
  }

  const data = (await resp.json()) as {
    data?: RemoteThreadsPost[];
    paging?: { next?: string; cursors?: { after?: string } };
  };
  const items = Array.isArray(data.data) ? data.data : [];
  const channels = channelsRes.results ?? [];
  const nowIso = new Date().toISOString();

  const upsertPostStmt = db.prepare(
    `INSERT INTO posts (
      id, feed_item_id, channel_id, style_id, content, media_type, image_url,
      topic_tag, source_url, status, threads_post_id, threads_permalink,
      published_at, created_at, updated_at
    ) VALUES (?, NULL, ?, NULL, ?, ?, ?, ?, NULL, 'published', ?, ?, ?, ?, ?)
    ON CONFLICT(threads_post_id) WHERE threads_post_id IS NOT NULL DO UPDATE SET
      content = CASE WHEN excluded.content != '' THEN excluded.content ELSE posts.content END,
      media_type = excluded.media_type,
      image_url = COALESCE(excluded.image_url, posts.image_url),
      topic_tag = COALESCE(excluded.topic_tag, posts.topic_tag),
      threads_permalink = COALESCE(excluded.threads_permalink, posts.threads_permalink),
      published_at = COALESCE(excluded.published_at, posts.published_at),
      channel_id = COALESCE(excluded.channel_id, posts.channel_id),
      status = 'published',
      updated_at = excluded.updated_at`
  );

  const postStatements: D1PreparedStatement[] = [];
  const seenIds = new Set<string>();
  for (const rp of items) {
    if (!rp?.id || seenIds.has(rp.id)) continue;
    seenIds.add(rp.id);
    const text = (rp.text ?? "").trim();
    const mediaUrl = rp.media_url || rp.thumbnail_url || null;
    const normalizedMediaType: "TEXT" | "IMAGE" = mediaUrl ? "IMAGE" : "TEXT";
    const detectedChannelId = text ? detectChannelIdFromText(text, channels) : null;
    const publishedAt = rp.timestamp ? new Date(rp.timestamp).toISOString() : nowIso;

    postStatements.push(
      upsertPostStmt.bind(
        `th_${rp.id}`,
        detectedChannelId,
        text || "(媒體帖文)",
        normalizedMediaType,
        mediaUrl,
        rp.topic_tag?.trim() || null,
        rp.id,
        rp.permalink || null,
        publishedAt,
        publishedAt,
        nowIso
      )
    );
  }

  for (let i = 0; i < postStatements.length; i += 50) {
    await db.batch(postStatements.slice(i, i + 50));
  }

  const countRow = await db
    .prepare(`SELECT COUNT(*) AS total FROM posts WHERE status = 'published'`)
    .first<{ total?: number }>();

  const nextCursor = data.paging?.cursors?.after?.trim() || null;
  const hasMore = Boolean(data.paging?.next && nextCursor && items.length > 0);

  return {
    fetchedCount: items.length,
    importedPosts: postStatements.length,
    nextCursor,
    hasMore,
    totalStoredPosts: Number(countRow?.total ?? 0),
  };
}

export interface DeleteThreadsPostResult {
  deleted: boolean;
  alreadyGone: boolean;
  deletedId: string | null;
}

/**
 * Deletes a Threads post via Meta Threads Delete Posts API:
 * DELETE https://graph.threads.net/v1.0/{threads-media-id}?access_token=...
 * Requires `threads_basic` + `threads_delete` permissions (100 deletions / 24h limit).
 */
export async function deleteThreadsPost(
  db: D1Database,
  env: WorkerEnv,
  threadsPostId: string
): Promise<DeleteThreadsPostResult> {
  const cleanId = threadsPostId.trim();
  if (!cleanId) {
    throw new Error("缺少 Threads 帖文 ID，無法呼叫 Threads Delete API");
  }

  const tokenInfo = await getEffectiveThreadsToken(db, env);
  if (!tokenInfo.token) {
    throw new Error("尚未設定 Threads Access Token");
  }

  const url = `${THREADS_API_BASE}/${encodeURIComponent(cleanId)}?access_token=${encodeURIComponent(
    tokenInfo.token
  )}`;

  const res = await fetch(url, {
    method: "DELETE",
    headers: { Accept: "application/json" },
  });

  const rawText = await res.text();
  let parsed: {
    success?: boolean;
    deleted_id?: string;
    error?: {
      message?: string;
      type?: string;
      code?: number;
      error_subcode?: number;
      error_user_msg?: string;
    };
  } | null = null;

  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = null;
  }

  if (res.ok && (parsed?.success !== false)) {
    return {
      deleted: true,
      alreadyGone: false,
      deletedId: parsed?.deleted_id ?? cleanId,
    };
  }

  const errObj = parsed?.error;
  const errCode = errObj?.code;
  const errMsg = errObj?.error_user_msg || errObj?.message || rawText.slice(0, 240) || `HTTP ${res.status}`;

  // If the post was already deleted directly in the Threads app, treat as already gone so local DB can clean up
  const isAlreadyGone =
    res.status === 404 ||
    (errCode === 100 &&
      /does not exist|cannot be loaded|unsupported delete request|missing permissions/i.test(
        errMsg
      ) &&
      !/threads_delete|permission for this action/i.test(errMsg));

  if (isAlreadyGone) {
    return {
      deleted: true,
      alreadyGone: true,
      deletedId: cleanId,
    };
  }

  // Permission missing (`threads_delete` not granted on current token)
  if (
    res.status === 403 ||
    errCode === 10 ||
    errCode === 200 ||
    /threads_delete|does not have permission|permission/i.test(errMsg)
  ) {
    throw new Error(
      `Threads Token 缺少 threads_delete 權限（HTTP ${res.status}${
        errCode ? ` / code ${errCode}` : ""
      }）。請於 Meta 開發者後台啟用 threads_delete 並重新授權產生 Token，再到「設定 → 系統 → Threads API」換取新 60 天憑證。`
    );
  }

  // Deletion rate limit (100 deletes per rolling 24 hours)
  if (res.status === 429 || errCode === 613 || errCode === 4 || errCode === 32) {
    throw new Error("已達 Threads API 刪除上限（每 24 小時最多 100 篇），請稍後再試。");
  }

  throw new Error(`Threads Delete API 失敗（HTTP ${res.status}）：${errMsg}`);
}


