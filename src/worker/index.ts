import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
  ALLOWED_FREQUENCIES,
  type AnalyticsSummary,
  type Channel,
  type DataSource,
  type FeedItem,
  type FrequencyMinutes,
  type Post,
  type PostStyle,
  type SourceConfig,
  type SourceType,
  type SystemLog,
  type SystemStatus,
} from "../shared/types";
import { estimateFreeTierQuota } from "../shared/quota";
import {
  signSessionToken,
  timingSafeEqualString,
  verifySessionToken,
} from "./lib/crypto";
import { pruneExpiredLogs, writeLog } from "./lib/logger";
import {
  getAllSettings,
  getEffectiveThreadsToken,
  upsertSetting,
  upsertSettingsBatch,
} from "./lib/settings";
import { getAmazonCreatorsAccessToken } from "./services/amazon";
import {
  crawlSingleSource,
  runScheduledCrawl,
  testSourceFetch,
} from "./services/crawler";
import {
  generateThreadsPostWithGemini,
  testGeminiConnection,
} from "./services/gemini";
import {
  deletePostFromThreads,
  exchangeShortLivedThreadsToken,
  getThreadsProfile,
  publishPostToThreads,
  refreshThreadsAccessToken,
  syncThreadsAnalytics,
} from "./services/threads";
import type { WorkerEnv } from "./types";

const SESSION_COOKIE = "yvr_threads_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const app = new Hono<{ Bindings: WorkerEnv }>();

// Global structured error handler
app.onError((err, c) => {
  const message = err instanceof Error ? err.message : "未知伺服器錯誤";
  console.error(
    JSON.stringify({
      message: "unhandled api error",
      path: c.req.path,
      method: c.req.method,
      error: message,
    })
  );
  return c.json({ error: message }, 500);
});

// Optional Admin Password Auth Middleware for /api/* (except /api/auth/* & /api/health)
app.use("/api/*", async (c, next) => {
  const path = c.req.path;
  if (
    path === "/api/health" ||
    path === "/api/auth/status" ||
    path === "/api/auth/login" ||
    path === "/api/auth/logout"
  ) {
    return next();
  }

  const adminPassword = c.env.ADMIN_PASSWORD?.trim();
  if (!adminPassword) {
    return next();
  }

  const sessionCookie = getCookie(c, SESSION_COOKIE);
  if (!sessionCookie) {
    return c.json({ error: "請先登入系統管理後台", code: "UNAUTHORIZED" }, 401);
  }

  const valid = await verifySessionToken(sessionCookie, adminPassword);
  if (!valid) {
    return c.json({ error: "登入憑證已失效，請重新登入", code: "UNAUTHORIZED" }, 401);
  }

  return next();
});

// ========================
// Health & Auth Routes
// ========================

app.get("/api/health", (c) => {
  return c.json({
    ok: true,
    app: c.env.APP_NAME,
    timezone: c.env.TIMEZONE,
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/auth/status", async (c) => {
  const adminPassword = c.env.ADMIN_PASSWORD?.trim();
  if (!adminPassword) {
    return c.json({ protected: false, authenticated: true });
  }
  const token = getCookie(c, SESSION_COOKIE);
  const authenticated = token ? await verifySessionToken(token, adminPassword) : false;
  return c.json({ protected: true, authenticated });
});

app.post("/api/auth/login", async (c) => {
  const adminPassword = c.env.ADMIN_PASSWORD?.trim();
  if (!adminPassword) {
    return c.json({ ok: true, authenticated: true });
  }
  const body = (await c.req.json().catch(() => ({}))) as { password?: string };
  const provided = String(body.password ?? "");
  const matched = await timingSafeEqualString(provided, adminPassword);

  if (!matched) {
    await writeLog(c.env.DB, "warn", "auth", "後台管理密碼登入失敗");
    return c.json({ error: "管理密碼錯誤" }, 401);
  }

  const expiresAtMs = Date.now() + SESSION_TTL_MS;
  const sessionToken = await signSessionToken(expiresAtMs, adminPassword);
  const isHttps = c.req.url.startsWith("https://");

  setCookie(c, SESSION_COOKIE, sessionToken, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });

  await writeLog(c.env.DB, "info", "auth", "管理員已登入後台");
  return c.json({ ok: true, authenticated: true });
});

app.post("/api/auth/logout", (c) => {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

// ========================
// System Status, Settings & Quota
// ========================

async function computeCurrentQuota(db: D1Database, env: WorkerEnv) {
  const [settings, sourcesRes] = await Promise.all([
    getAllSettings(db, env),
    db
      .prepare(`SELECT id, name, type, frequency_minutes, enabled, config_json FROM data_sources`)
      .all<Pick<DataSource, "id" | "name" | "type" | "frequency_minutes" | "enabled" | "config_json">>(),
  ]);

  const inputs = sourcesRes.results.map((s) => {
    let maxItems = 15;
    try {
      const parsed = JSON.parse(s.config_json || "{}") as SourceConfig;
      if (parsed.maxItems) maxItems = Number(parsed.maxItems);
    } catch {
      maxItems = 15;
    }
    return {
      id: s.id,
      name: s.name,
      type: s.type,
      frequency_minutes: s.frequency_minutes,
      enabled: s.enabled,
      maxItems,
    };
  });

  return estimateFreeTierQuota(inputs, {
    crawlerEnabled: settings.crawler_enabled,
    maxSourcesPerCron: settings.max_sources_per_cron,
  });
}

app.get("/api/status", async (c) => {
  const [settings, tokenInfo, quota] = await Promise.all([
    getAllSettings(c.env.DB, c.env),
    getEffectiveThreadsToken(c.env.DB, c.env),
    computeCurrentQuota(c.env.DB, c.env),
  ]);

  let daysRemaining: number | null = null;
  if (tokenInfo.expiresAt) {
    const diff = Date.parse(tokenInfo.expiresAt) - Date.now();
    daysRemaining = Math.max(0, Math.round(diff / (1000 * 60 * 60 * 24)));
  }

  const status: SystemStatus = {
    crawlerEnabled: settings.crawler_enabled,
    logRetentionDays: settings.log_retention_days,
    geminiModel: settings.gemini_model,
    geminiThinkingLevel: settings.gemini_thinking_level,
    amazonMarketplace: settings.amazon_marketplace,
    amazonCredentialVersion: settings.amazon_credential_version,
    amazonPartnerTag: settings.amazon_partner_tag,
    autoRefreshThreadsToken: settings.auto_refresh_threads_token,
    maxSourcesPerCron: settings.max_sources_per_cron,
    authProtected: Boolean(c.env.ADMIN_PASSWORD?.trim()),
    secrets: {
      geminiConfigured: Boolean(c.env.GEMINI_API_KEY?.trim()),
      amazonConfigured: Boolean(
        c.env.AMAZON_CREDENTIAL_ID?.trim() && c.env.AMAZON_CREDENTIAL_SECRET?.trim()
      ),
      amazonPartnerTagConfigured: Boolean(
        settings.amazon_partner_tag?.trim() || c.env.AMAZON_PARTNER_TAG?.trim()
      ),
      threadsTokenConfigured: Boolean(tokenInfo.token),
      threadsAppSecretConfigured: Boolean(c.env.THREADS_APP_SECRET?.trim()),
      threadsUserIdConfigured: Boolean(c.env.THREADS_USER_ID?.trim()),
      adminPasswordConfigured: Boolean(c.env.ADMIN_PASSWORD?.trim()),
    },
    threadsToken: {
      source: tokenInfo.source,
      username: tokenInfo.username,
      refreshedAt: tokenInfo.refreshedAt,
      expiresAt: tokenInfo.expiresAt,
      daysRemaining,
    },
    quota,
  };

  return c.json(status);
});

app.put("/api/settings", async (c) => {
  const body = (await c.req.json()) as Partial<{
    crawlerEnabled: boolean;
    logRetentionDays: number;
    geminiModel: string;
    geminiThinkingLevel: string;
    amazonMarketplace: string;
    amazonCredentialVersion: string;
    amazonPartnerTag: string;
    autoRefreshThreadsToken: boolean;
    maxSourcesPerCron: number;
  }>;

  const updates: Array<[string, string]> = [];
  if (typeof body.crawlerEnabled === "boolean") {
    updates.push(["crawler_enabled", String(body.crawlerEnabled)]);
  }
  if (typeof body.logRetentionDays === "number") {
    const days = Math.max(1, Math.min(365, Math.floor(body.logRetentionDays)));
    updates.push(["log_retention_days", String(days)]);
  }
  if (typeof body.geminiModel === "string" && body.geminiModel.trim()) {
    updates.push(["gemini_model", body.geminiModel.trim()]);
  }
  if (
    typeof body.geminiThinkingLevel === "string" &&
    ["minimal", "low", "medium", "high", "xhigh"].includes(body.geminiThinkingLevel.toLowerCase())
  ) {
    updates.push(["gemini_thinking_level", body.geminiThinkingLevel.toLowerCase()]);
  }
  if (typeof body.amazonMarketplace === "string" && body.amazonMarketplace.trim()) {
    updates.push(["amazon_marketplace", body.amazonMarketplace.trim()]);
  }
  if (typeof body.amazonCredentialVersion === "string" && ["3.1", "3.2", "3.3"].includes(body.amazonCredentialVersion)) {
    updates.push(["amazon_credential_version", body.amazonCredentialVersion]);
  }
  if (typeof body.amazonPartnerTag === "string") {
    updates.push(["amazon_partner_tag", body.amazonPartnerTag.trim()]);
  }
  if (typeof body.autoRefreshThreadsToken === "boolean") {
    updates.push(["auto_refresh_threads_token", String(body.autoRefreshThreadsToken)]);
  }
  if (typeof body.maxSourcesPerCron === "number") {
    const capped = Math.max(1, Math.min(10, Math.floor(body.maxSourcesPerCron)));
    updates.push(["max_sources_per_cron", String(capped)]);
  }

  await upsertSettingsBatch(c.env.DB, updates);
  await writeLog(c.env.DB, "info", "system", "已更新系統設定", {
    updatedKeys: updates.map(([k]) => k),
  });

  return c.json({ ok: true });
});

app.post("/api/connections/test/:service", async (c) => {
  const service = c.req.param("service");
  const settings = await getAllSettings(c.env.DB, c.env);

  if (service === "gemini") {
    const result = await testGeminiConnection(
      c.env,
      settings.gemini_model,
      settings.gemini_thinking_level
    );
    await writeLog(
      c.env.DB,
      result.ok ? "success" : "error",
      "gemini",
      result.ok
        ? `Gemini API (${result.model} · thinking: ${result.thinkingLevel}) 連線測試成功`
        : `Gemini API 測試失敗：${result.error}`
    );
    return c.json(result, result.ok ? 200 : 400);
  }

  if (service === "threads") {
    const tokenInfo = await getEffectiveThreadsToken(c.env.DB, c.env);
    if (!tokenInfo.token) {
      return c.json({ ok: false, error: "未設定 THREADS_ACCESS_TOKEN" }, 400);
    }
    try {
      const profile = await getThreadsProfile(tokenInfo.token);
      if (profile.username) {
        await upsertSetting(c.env.DB, "threads_username", profile.username);
      }
      await writeLog(
        c.env.DB,
        "success",
        "threads",
        `Threads API 連線成功：@${profile.username} (ID: ${profile.id})`
      );
      return c.json({ ok: true, profile });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await writeLog(c.env.DB, "error", "threads", `Threads API 連線測試失敗：${error}`);
      return c.json({ ok: false, error }, 400);
    }
  }

  if (service === "amazon") {
    try {
      const tokenResult = await getAmazonCreatorsAccessToken(c.env.DB, c.env, true);
      await writeLog(
        c.env.DB,
        "success",
        "amazon",
        `Amazon Creators API OAuth2 認證成功（有效至 ${tokenResult.expiresAt}）`
      );
      return c.json({ ok: true, expiresAt: tokenResult.expiresAt });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await writeLog(c.env.DB, "error", "amazon", `Amazon Creators API 測試失敗：${error}`);
      return c.json({ ok: false, error }, 400);
    }
  }

  return c.json({ error: "未知服務名稱" }, 400);
});

app.post("/api/threads/refresh-token", async (c) => {
  try {
    const res = await refreshThreadsAccessToken(c.env.DB, c.env, true);
    return c.json({ ok: true, ...res });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

app.post("/api/threads/exchange-short-token", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { shortLivedToken?: string };
  if (!body.shortLivedToken?.trim()) {
    return c.json({ ok: false, error: "請輸入短期 Token" }, 400);
  }
  try {
    const res = await exchangeShortLivedThreadsToken(
      c.env.DB,
      c.env,
      body.shortLivedToken.trim()
    );
    return c.json({ ok: true, ...res });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

// ========================
// Tab 1: Feed Items (/api/feed)
// ========================

app.get("/api/feed", async (c) => {
  const channelId = c.req.query("channelId")?.trim();
  const sourceId = c.req.query("sourceId")?.trim();
  const status = c.req.query("status")?.trim();
  const search = c.req.query("search")?.trim();
  const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") ?? 40) || 40));
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);

  const where: string[] = ["f.is_deleted = 0"];
  const params: unknown[] = [];

  if (channelId) {
    where.push("f.channel_id = ?");
    params.push(channelId);
  }
  if (sourceId) {
    where.push("f.source_id = ?");
    params.push(sourceId);
  }
  if (status && ["new", "drafted", "published", "archived"].includes(status)) {
    where.push("f.status = ?");
    params.push(status);
  }
  if (search) {
    where.push("(f.title LIKE ? OR f.summary LIKE ? OR COALESCE(f.price_text, '') LIKE ?)");
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const whereSql = where.join(" AND ");

  const [countRow, rows] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS total FROM feed_items f WHERE ${whereSql}`)
      .bind(...params)
      .first<{ total: number }>(),
    c.env.DB.prepare(
      `SELECT f.*,
              ds.name AS source_name,
              ds.type AS source_type,
              ch.name AS channel_name,
              ch.icon AS channel_icon,
              ch.color AS channel_color,
              (SELECT COUNT(*) FROM posts p WHERE p.feed_item_id = f.id) AS post_count,
              (SELECT p.id FROM posts p WHERE p.feed_item_id = f.id AND p.status IN ('draft', 'pending_approval', 'approved') ORDER BY p.created_at DESC LIMIT 1) AS pending_post_id
       FROM feed_items f
       LEFT JOIN data_sources ds ON ds.id = f.source_id
       LEFT JOIN channels ch ON ch.id = f.channel_id
       WHERE ${whereSql}
       ORDER BY COALESCE(f.published_at, f.fetched_at) DESC, f.fetched_at DESC
       LIMIT ? OFFSET ?`
    )
      .bind(...params, limit, offset)
      .all<FeedItem>(),
  ]);

  return c.json({
    items: rows.results,
    total: countRow?.total ?? 0,
    limit,
    offset,
  });
});

app.patch("/api/feed/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json()) as Partial<{
    channel_id: string | null;
    status: "new" | "drafted" | "published" | "archived";
  }>;

  const sets: string[] = [];
  const params: unknown[] = [];

  if (body.channel_id !== undefined) {
    sets.push("channel_id = ?");
    params.push(body.channel_id || null);
  }
  if (body.status && ["new", "drafted", "published", "archived"].includes(body.status)) {
    sets.push("status = ?");
    params.push(body.status);
  }

  if (sets.length === 0) {
    return c.json({ error: "無可更新欄位" }, 400);
  }

  await c.env.DB.prepare(`UPDATE feed_items SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...params, id)
    .run();

  return c.json({ ok: true });
});

// Soft-delete feed item: hides from list while retaining dedupe_hash tombstone so it's never fetched again!
app.delete("/api/feed/:id", async (c) => {
  const id = c.req.param("id");
  const now = new Date().toISOString();
  const existing = await c.env.DB.prepare(`SELECT title FROM feed_items WHERE id = ?`)
    .bind(id)
    .first<{ title: string }>();

  if (!existing) {
    return c.json({ error: "找不到該資訊項目" }, 404);
  }

  await c.env.DB.prepare(
    `UPDATE feed_items SET is_deleted = 1, deleted_at = ? WHERE id = ?`
  )
    .bind(now, id)
    .run();

  await writeLog(c.env.DB, "info", "crawler", `已從資訊清單移除並加入防重複記錄：${existing.title.slice(0, 60)}`, {
    itemId: id,
  });

  return c.json({ ok: true });
});

// One-click Gemini Post Generation from a Feed Item
app.post("/api/feed/:id/generate", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as {
    styleId?: string;
    channelId?: string | null;
    customInstruction?: string;
    includeImage?: boolean;
    initialStatus?: "draft" | "pending_approval";
  };

  const item = await c.env.DB.prepare(
    `SELECT f.*, ds.name AS source_name, ds.type AS source_type
     FROM feed_items f
     LEFT JOIN data_sources ds ON ds.id = f.source_id
     WHERE f.id = ? AND f.is_deleted = 0`
  )
    .bind(id)
    .first<FeedItem>();

  if (!item) {
    return c.json({ error: "找不到指定的資訊項目" }, 404);
  }

  const targetChannelId = body.channelId !== undefined ? body.channelId : item.channel_id;
  const channel = targetChannelId
    ? await c.env.DB.prepare(`SELECT * FROM channels WHERE id = ?`)
        .bind(targetChannelId)
        .first<Channel>()
    : null;

  const targetStyleId = body.styleId || channel?.default_style_id || null;
  let style = targetStyleId
    ? await c.env.DB.prepare(`SELECT * FROM post_styles WHERE id = ?`)
        .bind(targetStyleId)
        .first<PostStyle>()
    : null;

  if (!style) {
    style = await c.env.DB.prepare(
      `SELECT * FROM post_styles ORDER BY is_default DESC, created_at ASC LIMIT 1`
    ).first<PostStyle>();
  }

  if (!style) {
    return c.json({ error: "系統尚未建立任何帖文風格，請先於「設定」新增。" }, 400);
  }

  try {
    const generated = await generateThreadsPostWithGemini(c.env.DB, c.env, {
      item,
      style,
      channel,
      customInstruction: body.customInstruction,
    });

    const postId = `post_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const useImage = Boolean(body.includeImage && item.image_url);
    const postStatus = body.initialStatus === "draft" ? "draft" : "pending_approval";

    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO posts (
          id, feed_item_id, channel_id, style_id, content, media_type, image_url,
          topic_tag, source_url, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        postId,
        item.id,
        channel?.id ?? null,
        style.id,
        generated.content,
        useImage ? "IMAGE" : "TEXT",
        useImage ? item.image_url : null,
        generated.topicTag || null,
        item.affiliate_url || item.url,
        postStatus,
        now,
        now
      ),
      c.env.DB.prepare(
        `UPDATE feed_items SET status = CASE WHEN status = 'published' THEN 'published' ELSE 'drafted' END,
         channel_id = COALESCE(?, channel_id)
         WHERE id = ?`
      ).bind(channel?.id ?? null, item.id),
    ]);

    const createdPost = await c.env.DB.prepare(
      `SELECT p.*,
              ch.name AS channel_name, ch.icon AS channel_icon, ch.color AS channel_color,
              st.name AS style_name,
              f.title AS feed_title
       FROM posts p
       LEFT JOIN channels ch ON ch.id = p.channel_id
       LEFT JOIN post_styles st ON st.id = p.style_id
       LEFT JOIN feed_items f ON f.id = p.feed_item_id
       WHERE p.id = ?`
    )
      .bind(postId)
      .first<Post>();

    return c.json({ ok: true, post: createdPost, model: generated.model });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

// ========================
// Tab 2: Data Sources (/api/sources)
// ========================

app.get("/api/sources", async (c) => {
  const [rows, quota, settings] = await Promise.all([
    c.env.DB.prepare(
      `SELECT ds.*,
              ch.name AS channel_name,
              ch.icon AS channel_icon,
              ch.color AS channel_color
       FROM data_sources ds
       LEFT JOIN channels ch ON ch.id = ds.channel_id
       ORDER BY ds.enabled DESC, ds.created_at ASC`
    ).all<DataSource>(),
    computeCurrentQuota(c.env.DB, c.env),
    getAllSettings(c.env.DB, c.env),
  ]);

  const sources = rows.results.map((s) => {
    let config: SourceConfig = {};
    try {
      config = JSON.parse(s.config_json || "{}") as SourceConfig;
    } catch {
      config = {};
    }
    return { ...s, config };
  });

  return c.json({
    sources,
    crawlerEnabled: settings.crawler_enabled,
    quota,
  });
});

app.post("/api/sources/crawler-toggle", async (c) => {
  const body = (await c.req.json()) as { enabled?: boolean };
  const enabled = Boolean(body.enabled);
  await upsertSetting(c.env.DB, "crawler_enabled", String(enabled));
  await writeLog(
    c.env.DB,
    "info",
    "crawler",
    enabled ? "已啟動全域自動爬取排程" : "已暫停全域自動爬取排程"
  );
  const quota = await computeCurrentQuota(c.env.DB, c.env);
  return c.json({ ok: true, crawlerEnabled: enabled, quota });
});

app.post("/api/sources/test", async (c) => {
  const body = (await c.req.json()) as {
    type: SourceType;
    url: string;
    fallback_url?: string | null;
    config?: SourceConfig;
  };

  if (!["rss", "html", "amazon"].includes(body.type)) {
    return c.json({ error: "不支援的來源類型" }, 400);
  }

  const res = await testSourceFetch(c.env.DB, c.env, {
    type: body.type,
    url: body.url || "https://www.amazon.ca",
    fallbackUrl: body.fallback_url ?? null,
    config: body.config,
  });

  return c.json(res, res.ok ? 200 : 400);
});

app.post("/api/sources", async (c) => {
  const body = (await c.req.json()) as {
    name?: string;
    type?: SourceType;
    url?: string;
    fallback_url?: string | null;
    channel_id?: string | null;
    frequency_minutes?: FrequencyMinutes;
    enabled?: boolean;
    config?: SourceConfig;
  };

  const name = body.name?.trim();
  const type = body.type;
  const url = (body.url?.trim() || (type === "amazon" ? "https://www.amazon.ca" : ""));
  const freq = Number(body.frequency_minutes ?? 60) as FrequencyMinutes;

  if (!name || !type || !["rss", "html", "amazon"].includes(type)) {
    return c.json({ error: "請填寫有效的資料來源名稱與類型" }, 400);
  }
  if (type !== "amazon" && !/^https?:\/\//i.test(url)) {
    return c.json({ error: "網址必須以 http:// 或 https:// 開頭" }, 400);
  }
  if (!ALLOWED_FREQUENCIES.includes(freq)) {
    return c.json({ error: "更新頻率僅支援 10 分鐘、1 小時、6 小時、12 小時或 1 天" }, 400);
  }

  const enabled = body.enabled !== false ? 1 : 0;
  const config = body.config ?? { maxItems: 15 };

  // Pre-validate free-tier quota before inserting
  const [settings, existingRows] = await Promise.all([
    getAllSettings(c.env.DB, c.env),
    c.env.DB.prepare(`SELECT type, frequency_minutes, enabled, config_json FROM data_sources`).all<
      Pick<DataSource, "type" | "frequency_minutes" | "enabled" | "config_json">
    >(),
  ]);

  const simulated = [
    ...existingRows.results.map((r) => ({
      type: r.type,
      frequency_minutes: r.frequency_minutes,
      enabled: r.enabled,
    })),
    { type, frequency_minutes: freq, enabled, maxItems: config.maxItems },
  ];
  const projectedQuota = estimateFreeTierQuota(simulated, {
    crawlerEnabled: settings.crawler_enabled,
    maxSourcesPerCron: settings.max_sources_per_cron,
  });

  if (projectedQuota.status === "exceeded") {
    await writeLog(c.env.DB, "warn", "quota", `已攔截超出免費額度風險的來源設定：${name}`, {
      warnings: projectedQuota.warnings,
    });
    return c.json(
      {
        error: projectedQuota.warnings[0] ?? "此更新頻率將超出 Cloudflare 免費額度安全上限，請調低頻率。",
        quota: projectedQuota,
      },
      400
    );
  }

  const id = `src_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO data_sources (
      id, name, type, url, fallback_url, channel_id, frequency_minutes, enabled,
      config_json, next_fetch_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      name,
      type,
      url,
      body.fallback_url?.trim() || null,
      body.channel_id || null,
      freq,
      enabled,
      JSON.stringify(config),
      now,
      now,
      now
    )
    .run();

  await writeLog(c.env.DB, "info", "crawler", `已新增資料來源「${name}」(${type}, 每 ${freq} 分鐘)`, {
    sourceId: id,
    url,
  });

  return c.json({ ok: true, id, quota: projectedQuota }, 201);
});

app.put("/api/sources/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT * FROM data_sources WHERE id = ?`)
    .bind(id)
    .first<DataSource>();

  if (!existing) {
    return c.json({ error: "找不到該資料來源" }, 404);
  }

  const body = (await c.req.json()) as Partial<{
    name: string;
    type: SourceType;
    url: string;
    fallback_url: string | null;
    channel_id: string | null;
    frequency_minutes: FrequencyMinutes;
    enabled: boolean | number;
    config: SourceConfig;
  }>;

  const name = body.name?.trim() ?? existing.name;
  const type = body.type ?? existing.type;
  const url = body.url?.trim() ?? existing.url;
  const fallbackUrl =
    body.fallback_url !== undefined ? body.fallback_url?.trim() || null : existing.fallback_url;
  const channelId = body.channel_id !== undefined ? body.channel_id || null : existing.channel_id;
  const freq = (body.frequency_minutes ?? existing.frequency_minutes) as FrequencyMinutes;
  const enabled =
    body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled;
  const configJson = body.config ? JSON.stringify(body.config) : existing.config_json;

  if (!ALLOWED_FREQUENCIES.includes(freq)) {
    return c.json({ error: "更新頻率僅支援 10 分鐘、1 小時、6 小時、12 小時或 1 天" }, 400);
  }

  // Quota safety validation
  const [settings, allSources] = await Promise.all([
    getAllSettings(c.env.DB, c.env),
    c.env.DB.prepare(`SELECT id, type, frequency_minutes, enabled FROM data_sources`).all<
      Pick<DataSource, "id" | "type" | "frequency_minutes" | "enabled">
    >(),
  ]);

  const simulated = allSources.results.map((s) =>
    s.id === id ? { type, frequency_minutes: freq, enabled } : s
  );
  const projectedQuota = estimateFreeTierQuota(simulated, {
    crawlerEnabled: settings.crawler_enabled,
    maxSourcesPerCron: settings.max_sources_per_cron,
  });

  if (projectedQuota.status === "exceeded") {
    return c.json(
      {
        error: projectedQuota.warnings[0] ?? "此更新頻率超出 Cloudflare 免費額度安全上限。",
        quota: projectedQuota,
      },
      400
    );
  }

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE data_sources
     SET name = ?, type = ?, url = ?, fallback_url = ?, channel_id = ?,
         frequency_minutes = ?, enabled = ?, config_json = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(name, type, url, fallbackUrl, channelId, freq, enabled, configJson, now, id)
    .run();

  await writeLog(c.env.DB, "info", "crawler", `已更新資料來源「${name}」(頻率 ${freq} 分鐘, ${enabled ? "啟用" : "暫停"})`, {
    sourceId: id,
  });

  return c.json({ ok: true, quota: projectedQuota });
});

app.delete("/api/sources/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT name FROM data_sources WHERE id = ?`)
    .bind(id)
    .first<{ name: string }>();

  if (!existing) {
    return c.json({ error: "找不到該資料來源" }, 404);
  }

  await c.env.DB.prepare(`DELETE FROM data_sources WHERE id = ?`).bind(id).run();
  await writeLog(c.env.DB, "info", "crawler", `已刪除資料來源「${existing.name}」`, { sourceId: id });
  const quota = await computeCurrentQuota(c.env.DB, c.env);
  return c.json({ ok: true, quota });
});

app.post("/api/sources/:id/crawl", async (c) => {
  const id = c.req.param("id");
  const source = await c.env.DB.prepare(`SELECT * FROM data_sources WHERE id = ?`)
    .bind(id)
    .first<DataSource>();

  if (!source) {
    return c.json({ error: "找不到該資料來源" }, 404);
  }

  const result = await crawlSingleSource(c.env.DB, c.env, source);
  return c.json({ ok: result.ok, result });
});

app.post("/api/sources/crawl-all", async (c) => {
  const run = await runScheduledCrawl(c.env.DB, c.env, {
    ignoreSchedule: true,
    maxBatch: 8,
  });
  return c.json({
    ok: true,
    crawledCount: run.results.length,
    totalNewItems: run.results.reduce((sum, r) => sum + r.insertedCount, 0),
    results: run.results,
  });
});

// ========================
// Tab 3: Posts & Analytics (/api/posts, /api/analytics)
// ========================

app.get("/api/posts", async (c) => {
  const status = c.req.query("status")?.trim();
  const channelId = c.req.query("channelId")?.trim();
  const search = c.req.query("search")?.trim();
  const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") ?? 50) || 50));

  const where: string[] = ["1 = 1"];
  const params: unknown[] = [];

  if (
    status &&
    ["draft", "pending_approval", "approved", "published", "rejected", "failed"].includes(status)
  ) {
    where.push("p.status = ?");
    params.push(status);
  }
  if (channelId) {
    where.push("p.channel_id = ?");
    params.push(channelId);
  }
  if (search) {
    where.push("(p.content LIKE ? OR COALESCE(p.topic_tag, '') LIKE ?)");
    params.push(`%${search}%`, `%${search}%`);
  }

  const { results } = await c.env.DB.prepare(
    `SELECT p.*,
            ch.name AS channel_name, ch.icon AS channel_icon, ch.color AS channel_color,
            st.name AS style_name,
            f.title AS feed_title
     FROM posts p
     LEFT JOIN channels ch ON ch.id = p.channel_id
     LEFT JOIN post_styles st ON st.id = p.style_id
     LEFT JOIN feed_items f ON f.id = p.feed_item_id
     WHERE ${where.join(" AND ")}
     ORDER BY
       CASE p.status WHEN 'pending_approval' THEN 0 WHEN 'approved' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END,
       COALESCE(p.published_at, p.updated_at) DESC
     LIMIT ?`
  )
    .bind(...params, limit)
    .all<Post>();

  return c.json({ posts: results });
});

app.post("/api/posts", async (c) => {
  const body = (await c.req.json()) as {
    content?: string;
    channel_id?: string | null;
    style_id?: string | null;
    feed_item_id?: string | null;
    media_type?: "TEXT" | "IMAGE";
    image_url?: string | null;
    topic_tag?: string | null;
    source_url?: string | null;
    status?: "draft" | "pending_approval";
  };

  const content = body.content?.trim() ?? "";
  if (!content) {
    return c.json({ error: "帖文內容不能為空" }, 400);
  }
  if (content.length > 500) {
    return c.json({ error: "Threads 帖文長度不可超過 500 字元" }, 400);
  }

  const id = `post_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const mediaType = body.media_type === "IMAGE" && body.image_url?.trim() ? "IMAGE" : "TEXT";
  const status = body.status === "pending_approval" ? "pending_approval" : "draft";

  await c.env.DB.prepare(
    `INSERT INTO posts (
      id, feed_item_id, channel_id, style_id, content, media_type, image_url,
      topic_tag, source_url, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      body.feed_item_id ?? null,
      body.channel_id ?? null,
      body.style_id ?? null,
      content,
      mediaType,
      mediaType === "IMAGE" ? body.image_url?.trim() ?? null : null,
      body.topic_tag?.trim() || null,
      body.source_url?.trim() || null,
      status,
      now,
      now
    )
    .run();

  const post = await c.env.DB.prepare(
    `SELECT p.*, ch.name AS channel_name, ch.icon AS channel_icon, ch.color AS channel_color, st.name AS style_name
     FROM posts p
     LEFT JOIN channels ch ON ch.id = p.channel_id
     LEFT JOIN post_styles st ON st.id = p.style_id
     WHERE p.id = ?`
  )
    .bind(id)
    .first<Post>();

  return c.json({ ok: true, post }, 201);
});

app.put("/api/posts/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT * FROM posts WHERE id = ?`)
    .bind(id)
    .first<Post>();

  if (!existing) {
    return c.json({ error: "找不到該帖文" }, 404);
  }
  if (existing.status === "published") {
    return c.json({ error: "已發佈至 Threads 的帖文無法編輯內容" }, 400);
  }

  const body = (await c.req.json()) as Partial<{
    content: string;
    channel_id: string | null;
    style_id: string | null;
    media_type: "TEXT" | "IMAGE";
    image_url: string | null;
    topic_tag: string | null;
    status: "draft" | "pending_approval";
  }>;

  const content = body.content !== undefined ? body.content.trim() : existing.content;
  if (!content) return c.json({ error: "帖文內容不能為空" }, 400);
  if (content.length > 500) return c.json({ error: "Threads 帖文長度不可超過 500 字元" }, 400);

  const imageUrl = body.image_url !== undefined ? body.image_url?.trim() || null : existing.image_url;
  const mediaType =
    (body.media_type ?? existing.media_type) === "IMAGE" && imageUrl ? "IMAGE" : "TEXT";
  const channelId = body.channel_id !== undefined ? body.channel_id || null : existing.channel_id;
  const styleId = body.style_id !== undefined ? body.style_id || null : existing.style_id;
  const topicTag = body.topic_tag !== undefined ? body.topic_tag?.trim() || null : existing.topic_tag;
  const status = body.status ?? existing.status;
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `UPDATE posts
     SET content = ?, channel_id = ?, style_id = ?, media_type = ?, image_url = ?,
         topic_tag = ?, status = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(content, channelId, styleId, mediaType, imageUrl, topicTag, status, now, id)
    .run();

  const updated = await c.env.DB.prepare(
    `SELECT p.*, ch.name AS channel_name, ch.icon AS channel_icon, ch.color AS channel_color, st.name AS style_name
     FROM posts p
     LEFT JOIN channels ch ON ch.id = p.channel_id
     LEFT JOIN post_styles st ON st.id = p.style_id
     WHERE p.id = ?`
  )
    .bind(id)
    .first<Post>();

  return c.json({ ok: true, post: updated });
});

async function executePostPublish(db: D1Database, env: WorkerEnv, post: Post): Promise<Post> {
  const now = new Date().toISOString();
  try {
    const published = await publishPostToThreads(db, env, {
      text: post.content,
      mediaType: post.media_type,
      imageUrl: post.image_url,
      topicTag: post.topic_tag,
    });

    const batch: D1PreparedStatement[] = [
      db
        .prepare(
          `UPDATE posts
           SET status = 'published',
               approved_at = COALESCE(approved_at, ?),
               threads_container_id = ?,
               threads_post_id = ?,
               threads_permalink = ?,
               published_at = ?,
               error_message = NULL,
               updated_at = ?
           WHERE id = ?`
        )
        .bind(
          now,
          published.containerId,
          published.threadsPostId,
          published.permalink,
          now,
          now,
          post.id
        ),
    ];

    if (post.feed_item_id) {
      batch.push(
        db
          .prepare(`UPDATE feed_items SET status = 'published' WHERE id = ?`)
          .bind(post.feed_item_id)
      );
    }

    await db.batch(batch);

    await writeLog(db, "success", "threads", `帖文已審批並發佈至 Threads (${published.threadsPostId})`, {
      postId: post.id,
      threadsPostId: published.threadsPostId,
      permalink: published.permalink,
    });

    const refreshed = await db
      .prepare(
        `SELECT p.*, ch.name AS channel_name, ch.icon AS channel_icon, ch.color AS channel_color, st.name AS style_name
         FROM posts p
         LEFT JOIN channels ch ON ch.id = p.channel_id
         LEFT JOIN post_styles st ON st.id = p.style_id
         WHERE p.id = ?`
      )
      .bind(post.id)
      .first<Post>();

    return refreshed ?? post;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await db
      .prepare(
        `UPDATE posts SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?`
      )
      .bind(errMsg.slice(0, 500), now, post.id)
      .run();

    await writeLog(db, "error", "threads", `發佈帖文至 Threads 失敗：${errMsg}`, {
      postId: post.id,
    });
    throw err;
  }
}

app.post("/api/posts/:id/approve", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as {
    publishNow?: boolean;
    note?: string;
  };

  const post = await c.env.DB.prepare(`SELECT * FROM posts WHERE id = ?`)
    .bind(id)
    .first<Post>();

  if (!post) return c.json({ error: "找不到該帖文" }, 404);
  if (post.status === "published") {
    return c.json({ error: "該帖文已經發佈" }, 400);
  }

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE posts SET status = 'approved', approval_note = ?, approved_at = ?, updated_at = ? WHERE id = ?`
  )
    .bind(body.note?.trim() || null, now, now, id)
    .run();

  if (body.publishNow) {
    try {
      const publishedPost = await executePostPublish(c.env.DB, c.env, {
        ...post,
        status: "approved",
        approved_at: now,
      });
      return c.json({ ok: true, published: true, post: publishedPost });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  await writeLog(c.env.DB, "info", "threads", `帖文已通過審批（待手動發佈）`, { postId: id });
  return c.json({ ok: true, published: false });
});

app.post("/api/posts/:id/reject", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as { note?: string };
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `UPDATE posts SET status = 'rejected', approval_note = ?, updated_at = ? WHERE id = ?`
  )
    .bind(body.note?.trim() || "審批退回", now, id)
    .run();

  await writeLog(c.env.DB, "info", "threads", `帖文已退回審批`, {
    postId: id,
    note: body.note?.trim() || "",
  });
  return c.json({ ok: true });
});

app.post("/api/posts/:id/publish", async (c) => {
  const id = c.req.param("id");
  const post = await c.env.DB.prepare(`SELECT * FROM posts WHERE id = ?`)
    .bind(id)
    .first<Post>();

  if (!post) return c.json({ error: "找不到該帖文" }, 404);
  if (post.status === "published") return c.json({ error: "此帖文已發佈" }, 400);

  try {
    const publishedPost = await executePostPublish(c.env.DB, c.env, post);
    return c.json({ ok: true, post: publishedPost });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

app.delete("/api/posts/:id", async (c) => {
  const id = c.req.param("id");
  const deleteFromThreads = c.req.query("deleteFromThreads") === "true";

  const post = await c.env.DB.prepare(`SELECT * FROM posts WHERE id = ?`)
    .bind(id)
    .first<Post>();

  if (!post) return c.json({ error: "找不到該帖文" }, 404);

  let deletedRemote = false;
  if (deleteFromThreads && post.threads_post_id) {
    try {
      await deletePostFromThreads(c.env.DB, c.env, post.threads_post_id);
      deletedRemote = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await writeLog(c.env.DB, "error", "threads", `從 Threads 遠端刪除帖文失敗：${msg}`, {
        postId: id,
        threadsPostId: post.threads_post_id,
      });
      return c.json({ error: msg }, 400);
    }
  }

  await c.env.DB.prepare(`DELETE FROM posts WHERE id = ?`).bind(id).run();
  await writeLog(
    c.env.DB,
    "info",
    "threads",
    deletedRemote ? `已從系統與 Threads 帳號同步刪除帖文 (${post.threads_post_id})` : `已從系統刪除帖文記錄`,
    { postId: id, deletedRemote }
  );

  return c.json({ ok: true, deletedRemote });
});

app.get("/api/analytics", async (c) => {
  const [totalsRow, byChannelRes, recentRes, snapshotsRes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT
        COUNT(*) AS totalPosts,
        SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS publishedPosts,
        SUM(CASE WHEN status = 'pending_approval' THEN 1 ELSE 0 END) AS pendingApproval,
        SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS drafts,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedPosts,
        COALESCE(SUM(views), 0) AS views,
        COALESCE(SUM(likes), 0) AS likes,
        COALESCE(SUM(replies), 0) AS replies,
        COALESCE(SUM(reposts), 0) AS reposts,
        COALESCE(SUM(quotes), 0) AS quotes,
        COALESCE(SUM(shares), 0) AS shares
       FROM posts`
    ).first<{
      totalPosts: number;
      publishedPosts: number;
      pendingApproval: number;
      drafts: number;
      failedPosts: number;
      views: number;
      likes: number;
      replies: number;
      reposts: number;
      quotes: number;
      shares: number;
    }>(),
    c.env.DB.prepare(
      `SELECT
        p.channel_id,
        COALESCE(ch.name, '未分類') AS channel_name,
        COALESCE(ch.icon, '📌') AS channel_icon,
        COALESCE(ch.color, '#64748b') AS channel_color,
        COUNT(*) AS post_count,
        COALESCE(SUM(p.views), 0) AS views,
        COALESCE(SUM(p.likes), 0) AS likes,
        COALESCE(SUM(p.replies), 0) AS replies,
        COALESCE(SUM(p.reposts), 0) AS reposts,
        COALESCE(SUM(p.quotes), 0) AS quotes
       FROM posts p
       LEFT JOIN channels ch ON ch.id = p.channel_id
       WHERE p.status = 'published'
       GROUP BY p.channel_id
       ORDER BY views DESC, post_count DESC`
    ).all<AnalyticsSummary["byChannel"][number]>(),
    c.env.DB.prepare(
      `SELECT
        p.id, p.content, p.published_at,
        COALESCE(ch.name, '未分類') AS channel_name,
        COALESCE(ch.icon, '📌') AS channel_icon,
        p.views, p.likes, p.replies, p.reposts, p.quotes, p.threads_permalink
       FROM posts p
       LEFT JOIN channels ch ON ch.id = p.channel_id
       WHERE p.status = 'published'
       ORDER BY p.published_at DESC
       LIMIT 10`
    ).all<AnalyticsSummary["recentPublished"][number]>(),
    c.env.DB.prepare(
      `SELECT snapshot_date, followers_count, views, likes, replies, reposts, quotes
       FROM account_insights_snapshots
       ORDER BY snapshot_date DESC
       LIMIT 30`
    ).all<AnalyticsSummary["snapshots"][number]>(),
  ]);

  const views = Number(totalsRow?.views ?? 0);
  const engagements =
    Number(totalsRow?.likes ?? 0) +
    Number(totalsRow?.replies ?? 0) +
    Number(totalsRow?.reposts ?? 0) +
    Number(totalsRow?.quotes ?? 0);
  const engagementRate = views > 0 ? Number(((engagements / views) * 100).toFixed(2)) : 0;
  const latestSnapshot = snapshotsRes.results[0];

  const summary: AnalyticsSummary = {
    totals: {
      totalPosts: Number(totalsRow?.totalPosts ?? 0),
      publishedPosts: Number(totalsRow?.publishedPosts ?? 0),
      pendingApproval: Number(totalsRow?.pendingApproval ?? 0),
      drafts: Number(totalsRow?.drafts ?? 0),
      failedPosts: Number(totalsRow?.failedPosts ?? 0),
      views,
      likes: Number(totalsRow?.likes ?? 0),
      replies: Number(totalsRow?.replies ?? 0),
      reposts: Number(totalsRow?.reposts ?? 0),
      quotes: Number(totalsRow?.quotes ?? 0),
      shares: Number(totalsRow?.shares ?? 0),
      engagementRate,
      followersCount: Number(latestSnapshot?.followers_count ?? 0),
    },
    byChannel: byChannelRes.results,
    recentPublished: recentRes.results,
    snapshots: [...snapshotsRes.results].reverse(),
  };

  return c.json(summary);
});

app.post("/api/analytics/sync", async (c) => {
  try {
    const res = await syncThreadsAnalytics(c.env.DB, c.env);
    return c.json({ ok: true, ...res });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

// ========================
// Tab 4: Settings — Styles & Channels CRUD
// ========================

app.get("/api/styles", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM post_styles ORDER BY is_default DESC, created_at ASC`
  ).all<PostStyle>();
  return c.json({ styles: results });
});

app.post("/api/styles", async (c) => {
  const body = (await c.req.json()) as Partial<PostStyle>;
  const name = body.name?.trim();
  const systemPrompt = body.system_prompt?.trim();
  if (!name || !systemPrompt) {
    return c.json({ error: "請填寫風格名稱與 AI 提示詞 (System Prompt)" }, 400);
  }

  const id = `style_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const isDefault = body.is_default ? 1 : 0;

  const statements: D1PreparedStatement[] = [];
  if (isDefault) {
    statements.push(c.env.DB.prepare(`UPDATE post_styles SET is_default = 0`));
  }
  statements.push(
    c.env.DB.prepare(
      `INSERT INTO post_styles (
        id, name, description, system_prompt, tone, max_length,
        include_link, include_hashtags, emoji_level, is_default, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      name,
      body.description?.trim() ?? "",
      systemPrompt,
      body.tone?.trim() || "friendly",
      Math.max(120, Math.min(490, Number(body.max_length ?? 450) || 450)),
      body.include_link === 0 ? 0 : 1,
      body.include_hashtags === 0 ? 0 : 1,
      ["none", "light", "moderate", "high"].includes(String(body.emoji_level))
        ? body.emoji_level
        : "moderate",
      isDefault,
      now,
      now
    )
  );

  await c.env.DB.batch(statements);
  await writeLog(c.env.DB, "info", "system", `已新增帖文風格「${name}」`, { styleId: id });
  return c.json({ ok: true, id }, 201);
});

app.put("/api/styles/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT * FROM post_styles WHERE id = ?`)
    .bind(id)
    .first<PostStyle>();
  if (!existing) return c.json({ error: "找不到該帖文風格" }, 404);

  const body = (await c.req.json()) as Partial<PostStyle>;
  const now = new Date().toISOString();
  const isDefault = body.is_default !== undefined ? (body.is_default ? 1 : 0) : existing.is_default;

  const statements: D1PreparedStatement[] = [];
  if (isDefault) {
    statements.push(c.env.DB.prepare(`UPDATE post_styles SET is_default = 0 WHERE id != ?`).bind(id));
  }
  statements.push(
    c.env.DB.prepare(
      `UPDATE post_styles
       SET name = ?, description = ?, system_prompt = ?, tone = ?, max_length = ?,
           include_link = ?, include_hashtags = ?, emoji_level = ?, is_default = ?, updated_at = ?
       WHERE id = ?`
    ).bind(
      body.name?.trim() || existing.name,
      body.description !== undefined ? body.description.trim() : existing.description,
      body.system_prompt?.trim() || existing.system_prompt,
      body.tone?.trim() || existing.tone,
      Math.max(120, Math.min(490, Number(body.max_length ?? existing.max_length) || 450)),
      body.include_link !== undefined ? (body.include_link ? 1 : 0) : existing.include_link,
      body.include_hashtags !== undefined ? (body.include_hashtags ? 1 : 0) : existing.include_hashtags,
      body.emoji_level && ["none", "light", "moderate", "high"].includes(body.emoji_level)
        ? body.emoji_level
        : existing.emoji_level,
      isDefault,
      now,
      id
    )
  );

  await c.env.DB.batch(statements);
  await writeLog(c.env.DB, "info", "system", `已更新帖文風格「${body.name?.trim() || existing.name}」`);
  return c.json({ ok: true });
});

app.delete("/api/styles/:id", async (c) => {
  const id = c.req.param("id");
  const count = await c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM post_styles`).first<{
    cnt: number;
  }>();
  if ((count?.cnt ?? 0) <= 1) {
    return c.json({ error: "系統必須至少保留 1 個帖文風格" }, 400);
  }
  await c.env.DB.prepare(`DELETE FROM post_styles WHERE id = ?`).bind(id).run();
  await writeLog(c.env.DB, "info", "system", `已刪除帖文風格`, { styleId: id });
  return c.json({ ok: true });
});

app.get("/api/channels", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC`
  ).all<Channel>();
  return c.json({ channels: results });
});

app.post("/api/channels", async (c) => {
  const body = (await c.req.json()) as Partial<Channel>;
  const name = body.name?.trim();
  if (!name) return c.json({ error: "請輸入分台名稱" }, 400);

  const slug =
    body.slug?.trim().toLowerCase().replace(/[^a-z0-9-_]+/g, "-") ||
    `ch-${crypto.randomUUID().slice(0, 8)}`;
  const id = `ch_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `INSERT INTO channels (
      id, name, slug, icon, color, description, default_topic_tag,
      default_style_id, prompt_hint, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      name,
      slug,
      body.icon?.trim() || "📰",
      body.color?.trim() || "#6366f1",
      body.description?.trim() ?? "",
      body.default_topic_tag?.trim() ?? "",
      body.default_style_id || null,
      body.prompt_hint?.trim() ?? "",
      Number(body.sort_order ?? 99),
      now,
      now
    )
    .run();

  await writeLog(c.env.DB, "info", "system", `已新增分台「${name}」`, { channelId: id });
  return c.json({ ok: true, id }, 201);
});

app.put("/api/channels/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT * FROM channels WHERE id = ?`)
    .bind(id)
    .first<Channel>();
  if (!existing) return c.json({ error: "找不到該分台" }, 404);

  const body = (await c.req.json()) as Partial<Channel>;
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `UPDATE channels
     SET name = ?, slug = ?, icon = ?, color = ?, description = ?,
         default_topic_tag = ?, default_style_id = ?, prompt_hint = ?,
         sort_order = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      body.name?.trim() || existing.name,
      body.slug?.trim() || existing.slug,
      body.icon?.trim() || existing.icon,
      body.color?.trim() || existing.color,
      body.description !== undefined ? body.description.trim() : existing.description,
      body.default_topic_tag !== undefined
        ? body.default_topic_tag.trim()
        : existing.default_topic_tag,
      body.default_style_id !== undefined ? body.default_style_id || null : existing.default_style_id,
      body.prompt_hint !== undefined ? body.prompt_hint.trim() : existing.prompt_hint,
      body.sort_order !== undefined ? Number(body.sort_order) : existing.sort_order,
      now,
      id
    )
    .run();

  await writeLog(c.env.DB, "info", "system", `已更新分台「${body.name?.trim() || existing.name}」`);
  return c.json({ ok: true });
});

app.delete("/api/channels/:id", async (c) => {
  const id = c.req.param("id");
  await c.env.DB.prepare(`DELETE FROM channels WHERE id = ?`).bind(id).run();
  await writeLog(c.env.DB, "info", "system", `已刪除分台`, { channelId: id });
  return c.json({ ok: true });
});

// ========================
// Tab 5: System Logs (/api/logs)
// ========================

app.get("/api/logs", async (c) => {
  const category = c.req.query("category")?.trim();
  const level = c.req.query("level")?.trim();
  const search = c.req.query("search")?.trim();
  const from = c.req.query("from")?.trim();
  const to = c.req.query("to")?.trim();
  const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 60) || 60));
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);

  const where: string[] = ["1 = 1"];
  const params: unknown[] = [];

  if (
    category &&
    ["crawler", "gemini", "threads", "amazon", "auth", "quota", "system"].includes(category)
  ) {
    where.push("category = ?");
    params.push(category);
  }
  if (level && ["info", "success", "warn", "error"].includes(level)) {
    where.push("level = ?");
    params.push(level);
  }
  if (search) {
    where.push("(message LIKE ? OR metadata_json LIKE ?)");
    params.push(`%${search}%`, `%${search}%`);
  }
  if (from) {
    where.push("created_at >= ?");
    params.push(from);
  }
  if (to) {
    where.push("created_at <= ?");
    params.push(to.length === 10 ? `${to}T23:59:59.999Z` : to);
  }

  const whereSql = where.join(" AND ");
  const [countRow, logsRes, settings] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS total FROM system_logs WHERE ${whereSql}`)
      .bind(...params)
      .first<{ total: number }>(),
    c.env.DB.prepare(
      `SELECT * FROM system_logs WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`
    )
      .bind(...params, limit, offset)
      .all<SystemLog>(),
    getAllSettings(c.env.DB, c.env),
  ]);

  return c.json({
    logs: logsRes.results,
    total: countRow?.total ?? 0,
    retentionDays: settings.log_retention_days,
    limit,
    offset,
  });
});

app.post("/api/logs/prune", async (c) => {
  const settings = await getAllSettings(c.env.DB, c.env);
  const deleted = await pruneExpiredLogs(c.env.DB, settings.log_retention_days);
  await writeLog(
    c.env.DB,
    "info",
    "system",
    `手動清理超過 ${settings.log_retention_days} 天的過期日誌，共清除 ${deleted} 筆`
  );
  return c.json({ ok: true, deleted, retentionDays: settings.log_retention_days });
});

app.delete("/api/logs", async (c) => {
  const res = await c.env.DB.prepare(`DELETE FROM system_logs`).run();
  return c.json({ ok: true, deleted: res.meta.changes ?? 0 });
});

// ========================
// Worker Export: fetch + scheduled (Cron Triggers)
// ========================

async function handleDailyMaintenance(env: WorkerEnv): Promise<void> {
  const settings = await getAllSettings(env.DB, env);

  // 1. Prune expired system logs
  const pruned = await pruneExpiredLogs(env.DB, settings.log_retention_days);
  if (pruned > 0) {
    await writeLog(
      env.DB,
      "info",
      "system",
      `排程自動清理 ${pruned} 筆超過 ${settings.log_retention_days} 天的過期系統日誌`
    );
  }

  // 2. Auto-refresh Threads Long-Lived Access Token (keeps 60-day token alive indefinitely)
  if (settings.auto_refresh_threads_token) {
    try {
      const refreshResult = await refreshThreadsAccessToken(env.DB, env, false);
      console.log(
        JSON.stringify({
          message: "daily threads token check",
          refreshed: refreshResult.refreshed,
          reason: refreshResult.reason,
        })
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          message: "daily threads token refresh failed",
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  // 3. Sync Threads insights if token is configured
  const tokenInfo = await getEffectiveThreadsToken(env.DB, env);
  if (tokenInfo.token) {
    try {
      await syncThreadsAnalytics(env.DB, env);
    } catch (err) {
      await writeLog(
        env.DB,
        "warn",
        "threads",
        `每日排程同步數據失敗：${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    return app.fetch(request, env, ctx);
  },

  async scheduled(
    controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext
  ): Promise<void> {
    const cron = controller.cron;
    console.log(
      JSON.stringify({
        message: "cron trigger invoked",
        cron,
        scheduledTime: new Date(controller.scheduledTime).toISOString(),
      })
    );

    if (cron === "0 9 * * *") {
      ctx.waitUntil(handleDailyMaintenance(env));
      return;
    }

    // Default: */10 * * * * due-source crawler
    ctx.waitUntil(
      runScheduledCrawl(env.DB, env).catch((err) =>
        writeLog(
          env.DB,
          "error",
          "crawler",
          `排程爬蟲執行例外：${err instanceof Error ? err.message : String(err)}`
        )
      )
    );
  },
} satisfies ExportedHandler<WorkerEnv>;
