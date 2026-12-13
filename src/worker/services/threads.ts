import type { Channel } from "../../shared/types";
import { writeLog } from "../lib/logger";
import {
  getAllSettings,
  getEffectiveThreadsToken,
  saveRefreshedThreadsToken,
  upsertSetting,
} from "../lib/settings";
import type { WorkerEnv } from "../types";
import { getVancouverDateString } from "./crawler";

const THREADS_API_ROOT = "https://graph.threads.net";
const THREADS_API_BASE = `${THREADS_API_ROOT}/v1.0`;
const THREADS_INSIGHTS_MIN_SINCE = 1712991600; // Meta minimum allowed timestamp (2024-04-13)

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

export async function getThreadsProfile(accessToken: string): Promise<ThreadsProfile> {
  const url = `${THREADS_API_BASE}/me?fields=id,username,name,threads_profile_picture_url&access_token=${encodeURIComponent(accessToken)}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!resp.ok) {
    const err = (await resp.text()).slice(0, 300);
    throw new Error(`Threads /me 查詢失敗 (HTTP ${resp.status}): ${err}`);
  }
  return (await resp.json()) as ThreadsProfile;
}

export async function fetchUserThreadsPosts(
  accessToken: string,
  userId: string,
  limit = 50
): Promise<RemoteThreadsPost[]> {
  const capped = Math.max(1, Math.min(100, Math.floor(limit)));
  const fields =
    "id,media_product_type,media_type,media_url,permalink,username,text,timestamp,thumbnail_url,topic_tag,is_quote_post";
  const url = `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads?fields=${encodeURIComponent(fields)}&limit=${capped}&access_token=${encodeURIComponent(accessToken)}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(14_000) });
  if (!resp.ok) {
    const err = (await resp.text()).slice(0, 300);
    throw new Error(`讀取 Threads 過往帖文失敗 (HTTP ${resp.status}): ${err}`);
  }
  const data = (await resp.json()) as { data?: RemoteThreadsPost[] };
  return Array.isArray(data.data) ? data.data : [];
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

/**
 * Exchanges a 1-hour short-lived Threads User Token for a 60-day long-lived token
 * using `THREADS_APP_SECRET`, saves it encrypted in D1, and enables auto-refresh.
 */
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
}> {
  const appSecret = env.THREADS_APP_SECRET?.trim();
  if (!appSecret) {
    throw new Error("尚未設定 THREADS_APP_SECRET，無法執行短期 Token 換取長效憑證。");
  }
  const cleanToken = shortLivedToken.trim();
  if (!cleanToken) {
    throw new Error("請提供有效的短期 Token。");
  }

  const exchangeUrl = `${THREADS_API_ROOT}/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(appSecret)}&access_token=${encodeURIComponent(cleanToken)}`;
  const resp = await fetch(exchangeUrl, { signal: AbortSignal.timeout(15_000) });

  if (!resp.ok) {
    const errText = (await resp.text()).slice(0, 350);
    await writeLog(db, "error", "threads", `短期 Token 換取 60 天長效憑證失敗 (HTTP ${resp.status})`, {
      error: errText,
    });
    throw new Error(`換取 60 天長效憑證失敗 (HTTP ${resp.status}): ${errText}`);
  }

  const data = (await resp.json()) as {
    access_token?: string;
    token_type?: string;
    expires_in?: number;
  };

  if (!data.access_token) {
    throw new Error("Threads API 回應缺少 access_token");
  }

  const expiresInSeconds = Number(data.expires_in ?? 5_184_000);
  let username: string | null = null;
  let userId: string | null = env.THREADS_USER_ID?.trim() ?? null;

  try {
    const profile = await getThreadsProfile(data.access_token);
    username = profile.username ?? null;
    userId = profile.id ?? userId;
  } catch {
    // Non-fatal
  }

  const saved = await saveRefreshedThreadsToken(
    db,
    env,
    data.access_token,
    expiresInSeconds,
    username
  );
  await upsertSetting(db, "auto_refresh_threads_token", "true");

  await writeLog(
    db,
    "success",
    "threads",
    `已將短期 Token 成功轉換為 60 天長效憑證並啟用自動續期${username ? ` (@${username})` : ""}`,
    {
      username,
      userId,
      expiresAt: saved.expiresAt,
      expiresInDays: Math.round(expiresInSeconds / 86400),
    }
  );

  return {
    accessToken: data.access_token,
    expiresInSeconds,
    expiresAt: saved.expiresAt,
    username,
    userId,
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

export async function publishPostToThreads(
  db: D1Database,
  env: WorkerEnv,
  params: {
    text: string;
    mediaType: "TEXT" | "IMAGE";
    imageUrl?: string | null;
    topicTag?: string | null;
  }
): Promise<{
  containerId: string;
  threadsPostId: string;
  permalink: string | null;
}> {
  const tokenInfo = await getEffectiveThreadsToken(db, env);
  if (!tokenInfo.token) {
    throw new Error("尚未設定 THREADS_ACCESS_TOKEN，無法發佈至 Threads。");
  }

  let userId = env.THREADS_USER_ID?.trim();
  if (!userId) {
    const profile = await getThreadsProfile(tokenInfo.token);
    userId = profile.id;
    if (profile.username) {
      await upsertSetting(db, "threads_username", profile.username);
    }
  }

  const safeText = params.text.trim().slice(0, 500);
  if (!safeText) {
    throw new Error("帖文內容不能為空。");
  }

  const useImage = params.mediaType === "IMAGE" && Boolean(params.imageUrl?.trim());
  const containerForm = new URLSearchParams({
    media_type: useImage ? "IMAGE" : "TEXT",
    text: safeText,
    access_token: tokenInfo.token,
  });

  if (useImage && params.imageUrl) {
    containerForm.set("image_url", params.imageUrl.trim());
  }

  if (params.topicTag?.trim()) {
    const cleanTag = params.topicTag.replace(/[#&.,!?;:()[\]{}"'`]/g, "").trim().slice(0, 50);
    if (cleanTag) {
      containerForm.set("topic_tag", cleanTag);
    }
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
  const containerId = createData.id;

  if (useImage) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  const publishForm = new URLSearchParams({
    creation_id: containerId,
    access_token: tokenInfo.token,
  });
  const publishResp = await fetch(
    `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads_publish`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: publishForm.toString(),
      signal: AbortSignal.timeout(15_000),
    }
  );

  if (!publishResp.ok) {
    const errText = (await publishResp.text()).slice(0, 400);
    throw new Error(`Threads 發佈容器失敗 (HTTP ${publishResp.status}): ${errText}`);
  }

  const publishData = (await publishResp.json()) as { id?: string };
  if (!publishData.id) {
    throw new Error("Threads 發佈回應缺少 post id");
  }

  let permalink: string | null = null;
  try {
    const metaResp = await fetch(
      `${THREADS_API_BASE}/${encodeURIComponent(publishData.id)}?fields=id,permalink&access_token=${encodeURIComponent(tokenInfo.token)}`,
      { signal: AbortSignal.timeout(8_000) }
    );
    if (metaResp.ok) {
      const meta = (await metaResp.json()) as { permalink?: string };
      permalink = meta.permalink ?? null;
    }
  } catch {
    // Non-fatal
  }

  return {
    containerId,
    threadsPostId: publishData.id,
    permalink,
  };
}

export async function deletePostFromThreads(
  db: D1Database,
  env: WorkerEnv,
  threadsPostId: string
): Promise<void> {
  const tokenInfo = await getEffectiveThreadsToken(db, env);
  if (!tokenInfo.token) {
    throw new Error("尚未設定 THREADS_ACCESS_TOKEN，無法從 Threads 刪除帖文。");
  }

  const url = `${THREADS_API_BASE}/${encodeURIComponent(threadsPostId)}?access_token=${encodeURIComponent(tokenInfo.token)}`;
  const resp = await fetch(url, {
    method: "DELETE",
    signal: AbortSignal.timeout(12_000),
  });

  if (!resp.ok) {
    const errText = (await resp.text()).slice(0, 300);
    throw new Error(`Threads 刪除帖文失敗 (HTTP ${resp.status}): ${errText}`);
  }
}

interface InsightMetric {
  name: string;
  values?: Array<{ value: number }>;
  total_value?: { value: number };
}

function extractMetricValue(metrics: InsightMetric[], name: string): number {
  const found = metrics.find((m) => m.name === name);
  if (!found) return 0;
  if (typeof found.total_value?.value === "number") return found.total_value.value;
  if (Array.isArray(found.values) && found.values.length > 0) {
    return found.values.reduce((acc, v) => acc + (Number(v.value) || 0), 0);
  }
  return 0;
}

/**
 * Full Threads account sync:
 * 1. Fetches published posts directly from the Threads account (`/{userId}/threads`) and upserts them into D1
 * 2. Fetches account-level insights (`followers_count` separately from time-series `views,likes,replies,reposts,quotes`)
 * 3. Fetches per-post insights for up to 25 recent posts (with automatic fallback if `shares` is unsupported)
 * Total subrequests <= 30, well inside Cloudflare Workers Free Tier limit of 50.
 */
export async function syncThreadsAnalytics(
  db: D1Database,
  env: WorkerEnv
): Promise<{
  importedPosts: number;
  syncedPosts: number;
  accountSynced: boolean;
  errors: string[];
}> {
  const tokenInfo = await getEffectiveThreadsToken(db, env);
  if (!tokenInfo.token) {
    throw new Error("尚未設定 THREADS_ACCESS_TOKEN，無法同步 Threads 帳號與數據。");
  }

  const errors: string[] = [];
  let accountSynced = false;
  let importedPosts = 0;
  let userId = env.THREADS_USER_ID?.trim();

  if (!userId) {
    const profile = await getThreadsProfile(tokenInfo.token);
    userId = profile.id;
    if (profile.username) {
      await upsertSetting(db, "threads_username", profile.username);
    }
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const todayDate = getVancouverDateString(now);

  // 1. Import/update published posts from the user's Threads account (1 subrequest)
  try {
    const [remotePosts, channelsRes] = await Promise.all([
      fetchUserThreadsPosts(tokenInfo.token, userId, 50),
      db.prepare(`SELECT * FROM channels ORDER BY sort_order ASC`).all<Channel>(),
    ]);
    const channels = channelsRes.results;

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
        channel_id = COALESCE(posts.channel_id, excluded.channel_id),
        status = 'published',
        updated_at = excluded.updated_at`
    );

    const postStatements: D1PreparedStatement[] = [];
    for (const rp of remotePosts) {
      if (!rp.id) continue;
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

    if (postStatements.length > 0) {
      await db.batch(postStatements);
      importedPosts = postStatements.length;
    }
  } catch (err) {
    errors.push(`讀取帳號過往帖文失敗：${err instanceof Error ? err.message : String(err)}`);
  }

  // 2. Account-level insights (2 safe subrequests: followers_count separate from time-series metrics)
  let followersCount = 0;
  let acctViews = 0;
  let acctLikes = 0;
  let acctReplies = 0;
  let acctReposts = 0;
  let acctQuotes = 0;

  try {
    // 2a. followers_count MUST NOT include since/until per Threads Graph API specification
    const followersUrl = `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads_insights?metric=followers_count&access_token=${encodeURIComponent(tokenInfo.token)}`;
    const followersResp = await fetch(followersUrl, { signal: AbortSignal.timeout(10_000) });
    if (followersResp.ok) {
      const fJson = (await followersResp.json()) as { data?: InsightMetric[] };
      followersCount = extractMetricValue(fJson.data ?? [], "followers_count");
      accountSynced = true;
    } else {
      const err = (await followersResp.text()).slice(0, 220);
      errors.push(`帳號追蹤數同步失敗 (HTTP ${followersResp.status}): ${err}`);
    }

    // 2b. Account engagement metrics over rolling 30-day window
    const untilSec = Math.floor(now.getTime() / 1000);
    const sinceSec = Math.max(THREADS_INSIGHTS_MIN_SINCE, untilSec - 30 * 24 * 60 * 60);
    const engagementBase = `${THREADS_API_BASE}/${encodeURIComponent(userId)}/threads_insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(tokenInfo.token)}`;

    let engResp = await fetch(`${engagementBase}&since=${sinceSec}&until=${untilSec}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!engResp.ok && engResp.status === 400) {
      engResp = await fetch(engagementBase, { signal: AbortSignal.timeout(10_000) });
    }

    if (engResp.ok) {
      const engJson = (await engResp.json()) as { data?: InsightMetric[] };
      const metrics = engJson.data ?? [];
      acctViews = extractMetricValue(metrics, "views");
      acctLikes = extractMetricValue(metrics, "likes");
      acctReplies = extractMetricValue(metrics, "replies");
      acctReposts = extractMetricValue(metrics, "reposts");
      acctQuotes = extractMetricValue(metrics, "quotes");
      accountSynced = true;
    } else {
      const err = (await engResp.text()).slice(0, 220);
      errors.push(`帳號互動數據同步失敗 (HTTP ${engResp.status}): ${err}`);
    }

    if (accountSynced) {
      await db
        .prepare(
          `INSERT INTO account_insights_snapshots
            (id, snapshot_date, followers_count, views, likes, replies, reposts, quotes, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(snapshot_date) DO UPDATE SET
             followers_count = excluded.followers_count,
             views = excluded.views,
             likes = excluded.likes,
             replies = excluded.replies,
             reposts = excluded.reposts,
             quotes = excluded.quotes,
             synced_at = excluded.synced_at`
        )
        .bind(
          `snap_${todayDate}`,
          todayDate,
          followersCount,
          acctViews,
          acctLikes,
          acctReplies,
          acctReposts,
          acctQuotes,
          nowIso
        )
        .run();
    }
  } catch (err) {
    errors.push(`帳號數據例外：${err instanceof Error ? err.message : String(err)}`);
  }

  // 3. Media-level insights for up to 25 most recent published posts (<= 25 subrequests)
  const { results: publishedPosts } = await db
    .prepare(
      `SELECT id, threads_post_id FROM posts
       WHERE status = 'published' AND threads_post_id IS NOT NULL
       ORDER BY published_at DESC
       LIMIT 25`
    )
    .all<{ id: string; threads_post_id: string }>();

  const updates: D1PreparedStatement[] = [];
  const updateStmt = db.prepare(
    `UPDATE posts
     SET views = ?, likes = ?, replies = ?, reposts = ?, quotes = ?, shares = ?, metrics_synced_at = ?
     WHERE id = ?`
  );

  for (const post of publishedPosts) {
    try {
      const fullMetricsUrl = `${THREADS_API_BASE}/${encodeURIComponent(post.threads_post_id)}/insights?metric=views,likes,replies,reposts,quotes,shares&access_token=${encodeURIComponent(tokenInfo.token)}`;
      let resp = await fetch(fullMetricsUrl, { signal: AbortSignal.timeout(8_000) });

      // Fallback without `shares` (Meta occasionally rejects `shares` on older or reposted media)
      if (!resp.ok && resp.status === 400) {
        const coreMetricsUrl = `${THREADS_API_BASE}/${encodeURIComponent(post.threads_post_id)}/insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(tokenInfo.token)}`;
        resp = await fetch(coreMetricsUrl, { signal: AbortSignal.timeout(8_000) });
      }

      if (!resp.ok) {
        const err = (await resp.text()).slice(0, 150);
        errors.push(`帖文 ${post.threads_post_id}: HTTP ${resp.status} ${err}`);
        continue;
      }

      const json = (await resp.json()) as { data?: InsightMetric[] };
      const metrics = json.data ?? [];
      updates.push(
        updateStmt.bind(
          extractMetricValue(metrics, "views"),
          extractMetricValue(metrics, "likes"),
          extractMetricValue(metrics, "replies"),
          extractMetricValue(metrics, "reposts"),
          extractMetricValue(metrics, "quotes"),
          extractMetricValue(metrics, "shares"),
          nowIso,
          post.id
        )
      );
    } catch (err) {
      errors.push(
        `帖文 ${post.threads_post_id}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  if (updates.length > 0) {
    await db.batch(updates);
  }

  const settings = await getAllSettings(db, env);
  await writeLog(
    db,
    errors.length > 0 ? "warn" : "success",
    "threads",
    `已同步 Threads 帳號：匯入 ${importedPosts} 篇過往帖文、更新 ${updates.length} 篇數據${accountSynced ? "及帳號分析" : ""}`,
    {
      importedPosts,
      syncedPosts: updates.length,
      accountSynced,
      errorsCount: errors.length,
      errors: errors.slice(0, 5),
      username: settings.threads_username,
    }
  );

  return {
    importedPosts,
    syncedPosts: updates.length,
    accountSynced,
    errors,
  };
}
