import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
  ALLOWED_FREQUENCIES,
  AMAZON_CREATORS_SEARCH_CATEGORIES,
  DEFAULT_TOPIC_TAG,
  EVENT_SOURCE_IDS,
  GEMINI_MODELS,
  type AmazonCreatorsSortBy,
  type AmazonDeal,
  type AmazonDealOptions,
  type AmazonPublishSourceType,
  type AmazonStructuredFields,
  type AnalyticsSummary,
  type ApprovalItem,
  type Channel,
  type DataSource,
  type FeedItem,
  type FlippFlyerItem,
  type FrequencyMinutes,
  type Post,
  type PostComposeDraft,
  type SourceConfig,
  type SystemLog,
  type SystemStatus,
} from "../shared/types";
import { estimateFreeTierQuota } from "../shared/quota";
import {
  signSessionToken,
  timingSafeEqualString,
  verifySessionToken,
} from "./lib/crypto";
import { verifyCloudflareAccessRequest } from "./lib/access";
import { getLogRetentionCutoffIso, pruneExpiredLogs, writeLog } from "./lib/logger";
import {
  getAllSettings,
  getEffectiveThreadsToken,
  parseSettingsRows,
  upsertSetting,
  upsertSettingsBatch,
  type SettingsMap,
} from "./lib/settings";
import {
  computeAlignedNextFetchIso,
  crawlSingleSource,
  fetchDestinationVancouverOfficialWebsite,
  fetchVancityEventByUrl,
  getVancouverDateString,
  getVancouverDayStartUtcIso,
  getVancouverRetentionCutoffIso,
  getVancouverTomorrowStartUtcIso,
  pruneExpiredFeedItems,
  resolveUrl,
  runScheduledCrawl,
} from "./services/crawler";
import {
  AMAZON_DEAL_FEEDS,
  getAmazonPublishCountsByAsin,
  getAmazonTombstoneCutoffDate,
  isAmazonFeedDue,
  listAmazonPublishHistory,
  listTodayAmazonDeals,
  pruneExpiredAmazonPublishHistory,
  syncAmazonDeals,
} from "./services/amazonDeals";
import {
  buildCreatorsPriceSummary,
  computeAmazonCreatorsRuntimeState,
  getAmazonCreatorsRuntimeState,
  isCreatorsItemOutOfStock,
  lookupAmazonCreatorsItem,
  prewarmAmazonCreatorsFavoriteCategories,
  pruneExpiredAmazonSearchCache,
  recordAmazonCreatorsSuccess,
  resetAmazonCreatorsCooldown,
  searchAmazonCreatorsItems,
  testAmazonCreatorsConnection,
} from "./services/amazonCreators";
import {
  pruneExpiredApprovals,
  regenerateApprovalItem,
  runAutoApprovalGeneration,
} from "./services/approval";
import { computeDedupeKeys } from "./services/dedupe";
import {
  checkGeminiFileSearchStatus,
  syncPastPostsToGeminiFileSearch,
} from "./services/geminiFileSearch";
import {
  dedupeAndMergeEvents,
  findCrossSourceDuplicateEvents,
  type EventDedupeLike,
} from "./services/eventDedupe";
import {
  fetchFlippFlyerItems,
  FLIPP_ONGOING_SEEDED_KEY,
  FLIPP_UPCOMING_SEEDED_KEY,
  mapFlippFlyerRow,
  syncFlippFlyers,
  type FlippFlyerRow,
} from "./services/flipp";
import {
  buildFinalThreadsContent,
  generateAmazonPostWithGemini,
  generateFlyerPostWithGemini,
  generateThreadsPostWithGemini,
  testGeminiConnection,
  type GeminiReferenceImage,
} from "./services/gemini";
import {
  deleteManagedR2Image,
  extractManagedR2KeyFromUrl,
  isSafeManagedUploadKey,
  normalizeR2PublicBaseUrl,
  pruneOrphanedR2Uploads,
  readManagedR2ImageAsBase64,
  uploadTempThreadsImage,
} from "./services/media";
import {
  fetchLinkPreview,
  fetchPageContentForGemini,
  isSafePublicPreviewUrl,
} from "./services/linkPreview";
import {
  buildThreadReplyPayloads,
  detectChannelIdFromText,
  exchangeShortLivedThreadsToken,
  fetchThreadsAccountInsightsRange,
  getThreadsProfile,
  publishThreadChainToThreads,
  refreshThreadsAccessToken,
  syncThreadsAnalytics,
  syncThreadsHistoryPage,
  syncThreadsPostMetricsBatch,
} from "./services/threads";
import type { WorkerEnv } from "./types";

const SESSION_COOKIE = "yvr_threads_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const app = new Hono<{ Bindings: WorkerEnv }>();

function applyNoStoreHeaders(c: { header: (name: string, value: string) => void }) {
  c.header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  c.header("CDN-Cache-Control", "no-store");
  c.header("Cloudflare-CDN-Cache-Control", "no-store");
  c.header("Pragma", "no-cache");
  c.header("Expires", "0");
  c.header("Vary", "Cookie");
}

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
  applyNoStoreHeaders(c);
  return c.json({ error: message }, 500);
});

// Ensure API responses are NEVER cached by browsers, Cloudflare CDN, or proxies
// (prevents stale feed listings or deleted/published items reappearing on reload)
app.use("/api/*", async (c, next) => {
  applyNoStoreHeaders(c);
  await next();
  applyNoStoreHeaders(c);
});

// 1. Optional Cloudflare Access JWT verification (defense-in-depth for /api/*)
// Active whenever both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD Secrets are configured;
// cleanly bypassed when unset for backwards compatibility & local development.
app.use("/api/*", async (c, next) => {
  const teamDomain = c.env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const audience = c.env.CF_ACCESS_AUD?.trim();

  if (!teamDomain || !audience) {
    return next();
  }

  const cookieJwt = getCookie(c, "CF_Authorization");
  const result = await verifyCloudflareAccessRequest(
    c.req.raw,
    {
      teamDomain,
      audience,
      allowedEmails: c.env.CF_ACCESS_ALLOWED_EMAIL,
    },
    cookieJwt
  );

  if (!result.ok) {
    console.warn(
      JSON.stringify({
        message: "cloudflare access jwt rejected",
        path: c.req.path,
        error: result.error,
      })
    );
    return c.json(
      {
        error: result.error || "Cloudflare Access 身分驗證失敗",
        code: "ACCESS_DENIED",
      },
      403
    );
  }

  return next();
});

// 2. Optional Admin Password Auth Middleware for /api/* (except /api/auth/* & /api/health)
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
// System Status, Bootstrap, Settings & Quota
// ========================

type QuotaSourceRow = Pick<
  DataSource,
  "id" | "name" | "type" | "frequency_minutes" | "enabled" | "config_json"
>;

function computeQuotaFromData(settings: SettingsMap, sources: QuotaSourceRow[]) {
  const inputs = sources.map((s) => {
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

async function computeCurrentQuota(
  db: D1Database,
  env: WorkerEnv,
  preloaded?: { settings?: SettingsMap; sources?: QuotaSourceRow[] }
) {
  if (preloaded?.settings && preloaded?.sources) {
    return computeQuotaFromData(preloaded.settings, preloaded.sources);
  }
  const [settingsBatch, sourcesBatch] = await db.batch([
    db.prepare(`SELECT key, value FROM system_settings`),
    db.prepare(
      `SELECT id, name, type, frequency_minutes, enabled, config_json FROM data_sources`
    ),
  ]);
  const settings =
    preloaded?.settings ??
    parseSettingsRows(
      (settingsBatch.results as unknown as Array<{ key: string; value: string }>) ?? [],
      env
    );
  const sources =
    preloaded?.sources ?? ((sourcesBatch.results as unknown as QuotaSourceRow[]) ?? []);
  return computeQuotaFromData(settings, sources);
}

function attachParsedSourceConfigs(rows: DataSource[]): DataSource[] {
  return rows.map((s) => {
    let config: SourceConfig = {};
    try {
      config = JSON.parse(s.config_json || "{}") as SourceConfig;
    } catch {
      config = {};
    }
    return { ...s, config };
  });
}

async function buildSystemStatusFromData(
  db: D1Database,
  env: WorkerEnv,
  settings: SettingsMap,
  sources: QuotaSourceRow[],
  publishedPostsCount: number,
  pendingApprovalsCount = 0,
  todayApprovalGeneratedCount = 0
): Promise<SystemStatus> {
  const tokenInfo = await getEffectiveThreadsToken(db, env, settings);
  const quota = computeQuotaFromData(settings, sources);

  let daysRemaining: number | null = null;
  if (tokenInfo.expiresAt) {
    const diff = Date.parse(tokenInfo.expiresAt) - Date.now();
    daysRemaining = Math.max(0, Math.round(diff / (1000 * 60 * 60 * 24)));
  }

  return {
    crawlerEnabled: settings.crawler_enabled,
    logRetentionDays: settings.log_retention_days,
    feedRetentionDays: settings.feed_retention_days,
    threadsSyncLimit: settings.threads_sync_limit,
    geminiModel: settings.gemini_model,
    geminiThinkingLevel: settings.gemini_thinking_level,
    geminiDefaultMaxLength: settings.gemini_default_max_length,
    geminiWritingRules: settings.gemini_writing_rules,
    geminiFileSearch: {
      storeName: settings.gemini_file_search_store_name,
      syncedAt: settings.gemini_file_search_synced_at,
      indexedPostCount: settings.gemini_file_search_post_count,
      lastUsedAt: settings.gemini_file_search_last_used_at,
      lastChunks: settings.gemini_file_search_last_chunks,
      lastError: settings.gemini_file_search_last_error,
    },
    publishedPostsCount,
    amazonStyleReference: settings.amazon_style_reference,
    amazonWritingRules: settings.amazon_writing_rules,
    amazonCamelEnabled: settings.amazon_camel_enabled,
    amazonSearchDefaultCategory: settings.amazon_search_default_category,
    amazonSearchDefaultMinDiscount: settings.amazon_search_default_min_discount,
    amazonHistoryRetentionDays: settings.amazon_history_retention_days,
    amazonCreators: computeAmazonCreatorsRuntimeState(env, {
      enabled: settings.amazon_creators_enabled,
      cooldownUntil: settings.amazon_creators_cooldown_until,
      cooldownReason: settings.amazon_creators_cooldown_reason,
      lastError: settings.amazon_creators_last_error,
      lastSuccessAt: settings.amazon_creators_last_success_at,
    }),
    eventStyleReference: settings.event_style_reference,
    eventWritingRules: settings.event_writing_rules,
    flyerStyleReference: settings.flyer_style_reference,
    flyerWritingRules: settings.flyer_writing_rules,
    approvalSettings: {
      enabled: settings.approval_auto_enabled,
      sourceIds: settings.approval_source_ids,
      dailyLimit: settings.approval_daily_limit,
      includeSourceUrl: settings.approval_include_source_url,
      linkInFirstReply: settings.approval_link_in_first_reply,
      topicTag: settings.approval_topic_tag,
      customInstruction: settings.approval_custom_instruction,
    },
    pendingApprovalsCount,
    todayApprovalGeneratedCount,
    autoRefreshThreadsToken: settings.auto_refresh_threads_token,
    maxSourcesPerCron: settings.max_sources_per_cron,
    authProtected: Boolean(env.ADMIN_PASSWORD?.trim()),
    secrets: {
      geminiConfigured: Boolean(env.GEMINI_API_KEY?.trim()),
      threadsTokenConfigured: Boolean(tokenInfo.token),
      threadsAppSecretConfigured: Boolean(env.THREADS_APP_SECRET?.trim()),
      threadsUserIdConfigured: Boolean(env.THREADS_USER_ID?.trim()),
      adminPasswordConfigured: Boolean(env.ADMIN_PASSWORD?.trim()),
      r2UploadsConfigured: Boolean(
        env.UPLOADS_BUCKET && normalizeR2PublicBaseUrl(env.R2_PUBLIC_BASE_URL)
      ),
      amazonCredentialIdConfigured: Boolean(env.AMAZON_CREDENTIAL_ID?.trim()),
      amazonCredentialSecretConfigured: Boolean(env.AMAZON_CREDENTIAL_SECRET?.trim()),
      amazonPartnerTagConfigured: Boolean(env.AMAZON_PARTNER_TAG?.trim()),
      amazonCreatorsConfigured: Boolean(
        env.AMAZON_CREDENTIAL_ID?.trim() &&
          env.AMAZON_CREDENTIAL_SECRET?.trim() &&
          env.AMAZON_PARTNER_TAG?.trim()
      ),
      amazonPartnerTag: env.AMAZON_PARTNER_TAG?.trim() || null,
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
}

interface FeedQueryPlan {
  purgeStmts: D1PreparedStatement[];
  selectStmts: D1PreparedStatement[];
  limit: number;
  offset: number;
  retentionDays: number;
}

function buildFeedQueryPlan(
  db: D1Database,
  options?: { sourceId?: string; search?: string; limit?: number; offset?: number }
): FeedQueryPlan {
  const sourceId = options?.sourceId?.trim() || "";
  const search = options?.search?.trim() || "";
  const retentionDays = 1; // Fixed today-only for regular items
  const limit = Math.min(100, Math.max(5, Number(options?.limit ?? 20) || 20));
  const offset = Math.max(0, Number(options?.offset ?? 0) || 0);

  const now = new Date();
  const todayStr = getVancouverDateString(now);
  const cutoffIso = getVancouverRetentionCutoffIso(1, now);
  const tomorrowStartIso = getVancouverTomorrowStartUtcIso(now);

  const purgeStmts = [
    db
      .prepare(
        `DELETE FROM feed_items
         WHERE is_deleted = 0
           AND status != 'published'
           AND is_event = 0
           AND NOT EXISTS (
             SELECT 1 FROM approval_queue aq
             WHERE aq.feed_item_id = feed_items.id
               AND aq.status = 'pending'
               AND aq.generated_date >= ?
           )
           AND (
             (fetched_at < ? AND (published_at IS NULL OR published_at < ?))
             OR (published_at IS NOT NULL AND published_at < ?)
           )`
      )
      .bind(todayStr, cutoffIso, cutoffIso, cutoffIso),
    db
      .prepare(
        `DELETE FROM feed_items
         WHERE is_deleted = 0
           AND status != 'published'
           AND is_event = 1
           AND COALESCE(NULLIF(event_end_date, ''), event_start_date) IS NOT NULL
           AND COALESCE(NULLIF(event_end_date, ''), event_start_date) < ?`
      )
      .bind(todayStr),
    db
      .prepare(
        `DELETE FROM feed_items
         WHERE (is_deleted = 1 OR status = 'published')
           AND (
             (is_event = 0 AND COALESCE(deleted_at, fetched_at) < ?)
             OR (
               is_event = 1
               AND (
                 (COALESCE(NULLIF(event_end_date, ''), event_start_date) IS NOT NULL
                  AND COALESCE(NULLIF(event_end_date, ''), event_start_date) < ?)
                 OR (COALESCE(NULLIF(event_end_date, ''), event_start_date) IS NULL
                  AND COALESCE(deleted_at, fetched_at) < ?)
               )
             )
           )`
      )
      .bind(cutoffIso, todayStr, cutoffIso),
  ];

  const eventSourcePlaceholders = EVENT_SOURCE_IDS.map(() => "?").join(",");
  const commonWhere: string[] = [
    "f.is_deleted = 0",
    "f.status != 'published'",
    "f.is_event = 0",
    `f.source_id NOT IN (${eventSourcePlaceholders})`,
  ];
  const commonParams: unknown[] = [...EVENT_SOURCE_IDS];

  if (sourceId) {
    commonWhere.push("f.source_id = ?");
    commonParams.push(sourceId);
  }
  if (search) {
    commonWhere.push("(f.title LIKE ? OR f.summary LIKE ? OR COALESCE(f.price_text, '') LIKE ?)");
    const pattern = `%${search}%`;
    commonParams.push(pattern, pattern, pattern);
  }

  const commonSql = commonWhere.join(" AND ");
  const selectJoin = `SELECT f.*,
              ds.name AS source_name,
              ds.type AS source_type,
              ch.name AS channel_name,
              ch.icon AS channel_icon,
              ch.color AS channel_color,
              EXISTS(
                SELECT 1 FROM approval_queue aq
                WHERE aq.feed_item_id = f.id
                  AND aq.status = 'pending'
                  AND aq.generated_date = ?
              ) AS in_approval_queue
       FROM feed_items f
       LEFT JOIN data_sources ds ON ds.id = f.source_id
       LEFT JOIN channels ch ON ch.id = f.channel_id`;

  const mainWhereSql = `${commonSql}
    AND (
      (
        COALESCE(f.published_at, f.fetched_at) >= ?
        AND COALESCE(f.published_at, f.fetched_at) < ?
      )
      OR EXISTS (
        SELECT 1 FROM approval_queue aq
        WHERE aq.feed_item_id = f.id
          AND aq.status = 'pending'
          AND aq.generated_date = ?
      )
    )`;
  const mainParams = [...commonParams, cutoffIso, tomorrowStartIso, todayStr];

  const selectStmts = [
    db.prepare(`SELECT COUNT(*) AS total FROM feed_items f WHERE ${mainWhereSql}`).bind(...mainParams),
    db
      .prepare(
        `${selectJoin}
         WHERE ${mainWhereSql}
         ORDER BY COALESCE(f.published_at, f.fetched_at) DESC, f.fetched_at DESC
         LIMIT ? OFFSET ?`
      )
      .bind(todayStr, ...mainParams, limit, offset),
  ];

  return { purgeStmts, selectStmts, limit, offset, retentionDays };
}

function formatFeedBatchPayload(
  results: Array<{ results?: unknown[] }>,
  plan: Pick<FeedQueryPlan, "limit" | "offset" | "retentionDays">
) {
  const [countBatch, mainBatch] = results;
  const totalCount = Number(
    (countBatch?.results?.[0] as { total?: number } | undefined)?.total ?? 0
  );
  return {
    items: ((mainBatch?.results as unknown as FeedItem[]) ?? []),
    total: totalCount,
    limit: plan.limit,
    offset: plan.offset,
    retentionDays: plan.retentionDays,
  };
}

function scheduleBackgroundPurge(
  c: { env: WorkerEnv; executionCtx: { waitUntil(promise: Promise<unknown>): void } },
  purgeStmts: D1PreparedStatement[],
  label = "feed"
) {
  try {
    c.executionCtx.waitUntil(
      c.env.DB.batch(purgeStmts).catch((err) => {
        console.error(
          JSON.stringify({
            message: `background ${label} purge failed`,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      })
    );
  } catch {
    // Non-Worker test context without ExecutionContext; SELECT filters already exclude expired rows
  }
}

// Single-request dashboard bootstrap: collapses auth check + status + channels + sources
// (plus optional Page 1 initialFeed on initial open) into 1 HTTP request and 1 read-only D1 batch.
app.get("/api/bootstrap", async (c) => {
  const includeFeed = c.req.query("includeFeed") === "1";
  const feedPlan = includeFeed ? buildFeedQueryPlan(c.env.DB, { limit: 20, offset: 0 }) : null;
  const todayDate = getVancouverDateString();

  const baseStmts: D1PreparedStatement[] = [
    c.env.DB.prepare(`SELECT key, value FROM system_settings`),
    c.env.DB.prepare(`SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC`),
    c.env.DB.prepare(`SELECT ds.* FROM data_sources ds ORDER BY ds.enabled DESC, ds.name ASC`),
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM posts WHERE status = 'published'`),
    c.env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_cnt,
         COALESCE(SUM(CASE WHEN status IN ('pending', 'published') THEN 1 ELSE 0 END), 0) AS today_cnt
       FROM approval_queue
       WHERE generated_date = ?`
    ).bind(todayDate),
  ];

  const batchResults = await c.env.DB.batch(
    feedPlan ? [...baseStmts, ...feedPlan.selectStmts] : baseStmts
  );
  const [settingsBatch, channelsBatch, sourcesBatch, publishedBatch, approvalCountsBatch] =
    batchResults;

  const settings = parseSettingsRows(
    (settingsBatch.results as unknown as Array<{ key: string; value: string }>) ?? [],
    c.env
  );
  const channels = (channelsBatch.results as unknown as Channel[]) ?? [];
  const rawSources = (sourcesBatch.results as unknown as DataSource[]) ?? [];
  const publishedCount = Number(
    (publishedBatch.results[0] as { cnt?: number } | undefined)?.cnt ?? 0
  );
  const approvalCounts = approvalCountsBatch.results[0] as
    | { pending_cnt?: number; today_cnt?: number }
    | undefined;
  const pendingApprovalsCount = Number(approvalCounts?.pending_cnt ?? 0);
  const todayApprovalGeneratedCount = Number(approvalCounts?.today_cnt ?? 0);

  const status = await buildSystemStatusFromData(
    c.env.DB,
    c.env,
    settings,
    rawSources,
    publishedCount,
    pendingApprovalsCount,
    todayApprovalGeneratedCount
  );

  let initialFeed: ReturnType<typeof formatFeedBatchPayload> | undefined;
  if (feedPlan) {
    scheduleBackgroundPurge(c, feedPlan.purgeStmts, "feed");
    initialFeed = formatFeedBatchPayload(batchResults.slice(5), feedPlan);
  }

  return c.json({
    protected: Boolean(c.env.ADMIN_PASSWORD?.trim()),
    authenticated: true,
    status,
    channels,
    sources: attachParsedSourceConfigs(rawSources),
    ...(initialFeed ? { initialFeed } : {}),
  });
});

app.get("/api/status", async (c) => {
  const todayDate = getVancouverDateString();
  const [settingsBatch, sourcesBatch, publishedBatch, approvalCountsBatch] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT key, value FROM system_settings`),
    c.env.DB.prepare(
      `SELECT id, name, type, frequency_minutes, enabled, config_json FROM data_sources`
    ),
    c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM posts WHERE status = 'published'`),
    c.env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_cnt,
         COALESCE(SUM(CASE WHEN status IN ('pending', 'published') THEN 1 ELSE 0 END), 0) AS today_cnt
       FROM approval_queue
       WHERE generated_date = ?`
    ).bind(todayDate),
  ]);

  const settings = parseSettingsRows(
    (settingsBatch.results as unknown as Array<{ key: string; value: string }>) ?? [],
    c.env
  );
  const sources = (sourcesBatch.results as unknown as QuotaSourceRow[]) ?? [];
  const publishedCount = Number(
    (publishedBatch.results[0] as { cnt?: number } | undefined)?.cnt ?? 0
  );
  const approvalCounts = approvalCountsBatch.results[0] as
    | { pending_cnt?: number; today_cnt?: number }
    | undefined;

  const status = await buildSystemStatusFromData(
    c.env.DB,
    c.env,
    settings,
    sources,
    publishedCount,
    Number(approvalCounts?.pending_cnt ?? 0),
    Number(approvalCounts?.today_cnt ?? 0)
  );
  return c.json(status);
});

app.put("/api/settings", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Partial<{
    crawlerEnabled: boolean;
    logRetentionDays: number;
    feedRetentionDays: number;
    threadsSyncLimit: number;
    geminiModel: string;
    geminiThinkingLevel: string;
    geminiDefaultMaxLength: number;
    geminiWritingRules: string[];
    amazonStyleReference: string;
    amazonWritingRules: string[];
    amazonCamelEnabled: boolean;
    amazonSearchDefaultCategory: string;
    amazonSearchDefaultMinDiscount: number;
    amazonHistoryRetentionDays: number;
    amazonCreatorsEnabled: boolean;
    eventStyleReference: string;
    eventWritingRules: string[];
    flyerStyleReference: string;
    flyerWritingRules: string[];
    approvalAutoEnabled: boolean;
    approvalSourceIds: string[];
    approvalDailyLimit: number;
    approvalIncludeSourceUrl: boolean;
    approvalLinkInFirstReply: boolean;
    approvalTopicTag: string;
    approvalCustomInstruction: string;
    autoRefreshThreadsToken: boolean;
    maxSourcesPerCron: number;
  }> | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }

  const updates: Array<[string, string]> = [];
  let updatedLogRetentionDays: number | null = null;
  let updatedAmazonHistoryRetentionDays: number | null = null;
  if (typeof body.crawlerEnabled === "boolean") {
    updates.push(["crawler_enabled", String(body.crawlerEnabled)]);
  }
  if (typeof body.logRetentionDays === "number") {
    const raw = Math.floor(body.logRetentionDays);
    const days = raw <= 1 ? 1 : 3;
    updatedLogRetentionDays = days;
    updates.push(["log_retention_days", String(days)]);
  }
  if (typeof body.feedRetentionDays === "number") {
    updates.push(["feed_retention_days", "1"]);
  }
  if (typeof body.threadsSyncLimit === "number") {
    const capped = Math.max(10, Math.min(100, Math.floor(body.threadsSyncLimit)));
    updates.push(["threads_sync_limit", String(capped)]);
  }
  if (typeof body.geminiModel === "string" && body.geminiModel.trim()) {
    const requestedModel = body.geminiModel.trim();
    if (GEMINI_MODELS.some((m) => m.id === requestedModel)) {
      updates.push(["gemini_model", requestedModel]);
    }
  }
  if (
    typeof body.geminiThinkingLevel === "string" &&
    ["minimal", "low", "medium", "high", "xhigh"].includes(body.geminiThinkingLevel.toLowerCase())
  ) {
    updates.push(["gemini_thinking_level", body.geminiThinkingLevel.toLowerCase()]);
  }
  if (typeof body.geminiDefaultMaxLength === "number") {
    const capped = Math.max(120, Math.min(490, Math.floor(body.geminiDefaultMaxLength)));
    updates.push(["gemini_default_max_length", String(capped)]);
  }
  if (Array.isArray(body.geminiWritingRules)) {
    const cleaned = body.geminiWritingRules
      .map((r) => String(r).trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 30);
    updates.push(["gemini_writing_rules", JSON.stringify(cleaned)]);
  }
  if (typeof body.amazonStyleReference === "string") {
    updates.push(["amazon_style_reference", body.amazonStyleReference.slice(0, 4000)]);
  }
  if (Array.isArray(body.amazonWritingRules)) {
    const cleaned = body.amazonWritingRules
      .map((r) => String(r).trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 30);
    updates.push(["amazon_writing_rules", JSON.stringify(cleaned)]);
  }
  if (typeof body.amazonCamelEnabled === "boolean") {
    updates.push(["amazon_camel_enabled", String(body.amazonCamelEnabled)]);
  }
  if (typeof body.amazonSearchDefaultCategory === "string") {
    const cat = body.amazonSearchDefaultCategory.trim();
    const match = AMAZON_CREATORS_SEARCH_CATEGORIES.find((item) => item.value === cat);
    updates.push(["amazon_search_default_category", match ? match.value : "All"]);
  }
  if (
    typeof body.amazonSearchDefaultMinDiscount === "number" &&
    Number.isFinite(body.amazonSearchDefaultMinDiscount)
  ) {
    const normalized = Math.max(0, Math.min(99, Math.round(body.amazonSearchDefaultMinDiscount)));
    updates.push(["amazon_search_default_min_discount", String(normalized)]);
  }
  if (
    typeof body.amazonHistoryRetentionDays === "number" &&
    Number.isFinite(body.amazonHistoryRetentionDays)
  ) {
    const normalized = Math.max(0, Math.min(3650, Math.round(body.amazonHistoryRetentionDays)));
    updatedAmazonHistoryRetentionDays = normalized;
    updates.push(["amazon_history_retention_days", String(normalized)]);
  }
  if (typeof body.amazonCreatorsEnabled === "boolean") {
    updates.push(["amazon_creators_enabled", String(body.amazonCreatorsEnabled)]);
    if (body.amazonCreatorsEnabled) {
      updates.push(["amazon_creators_cooldown_until", ""]);
      updates.push(["amazon_creators_cooldown_reason", ""]);
      updates.push(["amazon_creators_last_error", ""]);
    }
  }
  if (typeof body.eventStyleReference === "string") {
    updates.push(["event_style_reference", body.eventStyleReference.slice(0, 4000)]);
  }
  if (Array.isArray(body.eventWritingRules)) {
    const cleaned = body.eventWritingRules
      .map((r) => String(r).trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 30);
    updates.push(["event_writing_rules", JSON.stringify(cleaned)]);
  }
  if (typeof body.flyerStyleReference === "string") {
    updates.push(["flyer_style_reference", body.flyerStyleReference.slice(0, 4000)]);
  }
  if (Array.isArray(body.flyerWritingRules)) {
    const cleaned = body.flyerWritingRules
      .map((r) => String(r).trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 30);
    updates.push(["flyer_writing_rules", JSON.stringify(cleaned)]);
  }
  if (typeof body.approvalAutoEnabled === "boolean") {
    updates.push(["approval_auto_enabled", String(body.approvalAutoEnabled)]);
  }
  if (Array.isArray(body.approvalSourceIds)) {
    const eventSet = new Set<string>(EVENT_SOURCE_IDS);
    const cleaned = [
      ...new Set(
        body.approvalSourceIds
          .map((id) => String(id).trim())
          .filter((id) => Boolean(id) && !eventSet.has(id))
      ),
    ].slice(0, 50);
    updates.push(["approval_source_ids", JSON.stringify(cleaned)]);
  }
  if (typeof body.approvalDailyLimit === "number") {
    const capped = Math.max(1, Math.min(50, Math.floor(body.approvalDailyLimit)));
    updates.push(["approval_daily_limit", String(capped)]);
  }
  if (typeof body.approvalIncludeSourceUrl === "boolean") {
    updates.push(["approval_include_source_url", String(body.approvalIncludeSourceUrl)]);
  }
  if (typeof body.approvalLinkInFirstReply === "boolean") {
    updates.push(["approval_link_in_first_reply", String(body.approvalLinkInFirstReply)]);
  }
  if (typeof body.approvalTopicTag === "string") {
    const cleanedTag = body.approvalTopicTag.trim().slice(0, 80) || DEFAULT_TOPIC_TAG;
    updates.push(["approval_topic_tag", cleanedTag]);
  }
  if (typeof body.approvalCustomInstruction === "string") {
    updates.push(["approval_custom_instruction", body.approvalCustomInstruction.trim().slice(0, 1000)]);
  }
  if (typeof body.autoRefreshThreadsToken === "boolean") {
    updates.push(["auto_refresh_threads_token", String(body.autoRefreshThreadsToken)]);
  }
  if (typeof body.maxSourcesPerCron === "number") {
    const capped = Math.max(1, Math.min(10, Math.floor(body.maxSourcesPerCron)));
    updates.push(["max_sources_per_cron", String(capped)]);
  }

  await upsertSettingsBatch(c.env.DB, updates);

  let prunedLogsCount: number | undefined;
  if (updatedLogRetentionDays !== null) {
    prunedLogsCount = await pruneExpiredLogs(c.env.DB, updatedLogRetentionDays);
  }
  if (updatedAmazonHistoryRetentionDays !== null && updatedAmazonHistoryRetentionDays > 0) {
    try {
      await pruneExpiredAmazonPublishHistory(c.env.DB, updatedAmazonHistoryRetentionDays);
    } catch {
      // Ignore if table migration is not yet applied
    }
  }

  await writeLog(c.env.DB, "info", "system", "已更新系統設定", {
    updatedKeys: updates.map(([k]) => k),
    ...(prunedLogsCount !== undefined ? { prunedExpiredLogs: prunedLogsCount } : {}),
  });

  return c.json({ ok: true, ...(prunedLogsCount !== undefined ? { prunedLogsCount } : {}) });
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
        ? `Gemini API (${result.model} · ${result.thinkingLevel}) 連線測試成功`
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

  if (service === "amazon-creators") {
    const body = (await c.req.json().catch(() => ({}))) as {
      query?: string;
      operation?: "auto" | "getItems" | "searchItems";
      itemCount?: number;
    };
    const result = await testAmazonCreatorsConnection(c.env, {
      query: typeof body.query === "string" ? body.query : undefined,
      operation:
        body.operation === "getItems" ||
        body.operation === "searchItems" ||
        body.operation === "auto"
          ? body.operation
          : "auto",
      itemCount: typeof body.itemCount === "number" ? body.itemCount : 3,
    });

    if (result.ok) {
      await recordAmazonCreatorsSuccess(c.env.DB);
    }

    await writeLog(
      c.env.DB,
      result.ok ? "success" : "error",
      "amazon",
      result.ok
        ? `Amazon Creators API (${result.operation} · v${result.authVersion ?? "?"}) 測試成功：回傳 ${result.itemCount} 筆商品（${result.latencyMs}ms）`
        : `Amazon Creators API 測試失敗：${result.error ?? "未知錯誤"}`,
      {
        operation: result.operation,
        query: result.query,
        marketplace: result.marketplace,
        authVersion: result.authVersion,
        httpStatus: result.httpStatus,
        itemCount: result.itemCount,
        latencyMs: result.latencyMs,
      }
    );

    return c.json(result, result.ok ? 200 : 400);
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
  const sourceId = c.req.query("sourceId")?.trim();
  const search = c.req.query("search")?.trim();
  const limit = Math.min(100, Math.max(5, Number(c.req.query("limit") ?? 20) || 20));
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);

  const plan = buildFeedQueryPlan(c.env.DB, { sourceId, search, limit, offset });

  // Single read-only D1 batch returns immediately; expired-item DELETE runs off the critical path via waitUntil
  const batchResults = await c.env.DB.batch(plan.selectStmts);

  if (!sourceId && !search && offset === 0) {
    scheduleBackgroundPurge(c, plan.purgeStmts, "feed");
  }

  return c.json(formatFeedBatchPayload(batchResults, plan));
});

app.post("/api/feed/prune", async (c) => {
  const pruned = await pruneExpiredFeedItems(c.env.DB, 1);
  await writeLog(
    c.env.DB,
    "info",
    "crawler",
    `已清理過去資訊 ${pruned.deletedItems} 則與過期去重記錄 ${pruned.deletedTombstones} 筆（僅保留當日）`
  );
  return c.json({ ok: true, ...pruned, retentionDays: 1 });
});

app.patch("/api/feed/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => null)) as Partial<{
    channel_id: string | null;
    status: "new" | "drafted" | "published" | "archived";
  }> | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }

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

async function findCrossSourceEventSiblingsInDb(
  db: D1Database,
  target: EventDedupeLike & { id: string }
): Promise<
  Array<{
    id: string;
    source_id: string;
    title: string;
    summary: string;
    metadata_json: string;
    event_start_date: string | null;
    event_end_date: string | null;
    published_at: string | null;
    fetched_at: string | null;
  }>
> {
  const fallback = (target.published_at || target.fetched_at || "").slice(0, 10);
  const start = (target.event_start_date || fallback || "").slice(0, 10);
  const end = (target.event_end_date || start).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return [];

  const eventSourcePlaceholders = EVENT_SOURCE_IDS.map(() => "?").join(",");
  const effStartExpr = `COALESCE(NULLIF(event_start_date, ''), substr(COALESCE(published_at, fetched_at), 1, 10))`;
  const effEndExpr = `COALESCE(NULLIF(event_end_date, ''), NULLIF(event_start_date, ''), substr(COALESCE(published_at, fetched_at), 1, 10))`;

  const { results } = await db
    .prepare(
      `SELECT id, source_id, title, summary, metadata_json,
              event_start_date, event_end_date, published_at, fetched_at
       FROM feed_items
       WHERE (is_event = 1 OR source_id IN (${eventSourcePlaceholders}))
         AND ${effStartExpr} <= ?
         AND ${effEndExpr} >= ?
       LIMIT 250`
    )
    .bind(...EVENT_SOURCE_IDS, end, start)
    .all<{
      id: string;
      source_id: string;
      title: string;
      summary: string;
      metadata_json: string;
      event_start_date: string | null;
      event_end_date: string | null;
      published_at: string | null;
      fetched_at: string | null;
    }>();

  return findCrossSourceDuplicateEvents(target, results);
}

// Soft-delete feed item AND any sibling duplicates sharing the same dedupe_hash, title_fingerprint,
// (source_id, external_id), or cross-source event match so deleted items never reappear.
app.delete("/api/feed/:id", async (c) => {
  const id = c.req.param("id");
  const now = new Date().toISOString();
  const existing = await c.env.DB.prepare(
    `SELECT id, title, source_id, external_id, dedupe_hash, title_fingerprint,
            is_event, event_start_date, event_end_date, summary, metadata_json,
            published_at, fetched_at
     FROM feed_items
     WHERE id = ?`
  )
    .bind(id)
    .first<{
      id: string;
      title: string;
      source_id: string;
      external_id: string | null;
      dedupe_hash: string;
      title_fingerprint: string;
      is_event: number;
      event_start_date: string | null;
      event_end_date: string | null;
      summary: string;
      metadata_json: string;
      published_at: string | null;
      fetched_at: string | null;
    }>();

  if (!existing) {
    return c.json({ error: "找不到該資訊項目" }, 404);
  }

  const extId = existing.external_id?.trim() || "";
  const matchSql = extId
    ? `id = ? OR dedupe_hash = ? OR title_fingerprint = ? OR (source_id = ? AND external_id = ?)`
    : `id = ? OR dedupe_hash = ? OR title_fingerprint = ?`;
  const matchParams: unknown[] = extId
    ? [existing.id, existing.dedupe_hash, existing.title_fingerprint, existing.source_id, extId]
    : [existing.id, existing.dedupe_hash, existing.title_fingerprint];

  const isEventItem = Boolean(
    existing.is_event === 1 || (EVENT_SOURCE_IDS as readonly string[]).includes(existing.source_id)
  );
  const [matchingBatch, crossSourceSiblings] = await Promise.all([
    c.env.DB.prepare(`SELECT id FROM feed_items WHERE ${matchSql}`).bind(...matchParams).all<{ id: string }>(),
    isEventItem
      ? findCrossSourceEventSiblingsInDb(c.env.DB, existing)
      : Promise.resolve([]),
  ]);

  const deletedIds = [
    ...new Set([
      existing.id,
      ...(matchingBatch.results ?? []).map((r) => r.id).filter(Boolean),
      ...crossSourceSiblings.map((r) => r.id).filter(Boolean),
    ]),
  ];

  const idPlaceholders = deletedIds.map(() => "?").join(",");
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE feed_items
       SET is_deleted = 1, deleted_at = COALESCE(deleted_at, ?)
       WHERE id IN (${idPlaceholders})`
    ).bind(now, ...deletedIds),
    c.env.DB.prepare(
      `UPDATE approval_queue
       SET status = 'rejected', resolved_at = COALESCE(resolved_at, ?), updated_at = ?
       WHERE status = 'pending' AND feed_item_id IN (${idPlaceholders})`
    ).bind(now, now, ...deletedIds),
  ]);

  await writeLog(c.env.DB, "info", "crawler", `已移除資訊並記錄防重複：${existing.title.slice(0, 60)}`, {
    itemId: id,
    deletedCount: deletedIds.length,
  });

  return c.json({ ok: true, deletedIds });
});

async function restoreFeedItemWithSiblings(
  db: D1Database,
  id: string
): Promise<{ item: FeedItem; restoredIds: string[]; isEvent: boolean } | null> {
  const existing = await db
    .prepare(
      `SELECT id, title, source_id, external_id, dedupe_hash, title_fingerprint,
              is_event, event_start_date, event_end_date, summary, metadata_json,
              published_at, fetched_at
       FROM feed_items
       WHERE id = ?`
    )
    .bind(id)
    .first<{
      id: string;
      title: string;
      source_id: string;
      external_id: string | null;
      dedupe_hash: string;
      title_fingerprint: string;
      is_event: number;
      event_start_date: string | null;
      event_end_date: string | null;
      summary: string;
      metadata_json: string;
      published_at: string | null;
      fetched_at: string | null;
    }>();

  if (!existing) return null;

  const extId = existing.external_id?.trim() || "";
  const matchSql = extId
    ? `id = ? OR dedupe_hash = ? OR title_fingerprint = ? OR (source_id = ? AND external_id = ?)`
    : `id = ? OR dedupe_hash = ? OR title_fingerprint = ?`;
  const matchParams: unknown[] = extId
    ? [existing.id, existing.dedupe_hash, existing.title_fingerprint, existing.source_id, extId]
    : [existing.id, existing.dedupe_hash, existing.title_fingerprint];

  const isEventItem = Boolean(
    existing.is_event === 1 || (EVENT_SOURCE_IDS as readonly string[]).includes(existing.source_id)
  );
  const [matchingBatch, crossSourceSiblings] = await Promise.all([
    db.prepare(`SELECT id FROM feed_items WHERE ${matchSql}`).bind(...matchParams).all<{ id: string }>(),
    isEventItem ? findCrossSourceEventSiblingsInDb(db, existing) : Promise.resolve([]),
  ]);

  const restoredIds = [
    ...new Set([
      existing.id,
      ...(matchingBatch.results ?? []).map((r) => r.id).filter(Boolean),
      ...crossSourceSiblings.map((r) => r.id).filter(Boolean),
    ]),
  ];

  const idPlaceholders = restoredIds.map(() => "?").join(",");
  await db
    .prepare(
      `UPDATE feed_items
       SET is_deleted = 0, deleted_at = NULL, status = 'new'
       WHERE id IN (${idPlaceholders})`
    )
    .bind(...restoredIds)
    .run();

  const restored = await db
    .prepare(
      `SELECT f.*,
              ds.name AS source_name,
              ds.type AS source_type,
              ch.name AS channel_name,
              ch.icon AS channel_icon,
              ch.color AS channel_color
       FROM feed_items f
       LEFT JOIN data_sources ds ON ds.id = f.source_id
       LEFT JOIN channels ch ON ch.id = f.channel_id
       WHERE f.id = ?`
    )
    .bind(existing.id)
    .first<FeedItem>();

  if (!restored) return null;
  return { item: restored, restoredIds, isEvent: isEventItem };
}

// List today's published or soft-deleted feed/event items (1-day retention) so the user can restore & regenerate them
app.get("/api/feed/archived", async (c) => {
  const scope = c.req.query("scope")?.trim() === "events" ? "events" : "feed";
  const search = c.req.query("search")?.trim() || "";
  const limit = Math.min(60, Math.max(5, Number(c.req.query("limit") ?? 30) || 30));
  const eventSourcePlaceholders = EVENT_SOURCE_IDS.map(() => "?").join(",");
  const todayDate = getVancouverDateString();
  const cutoffIso = getVancouverRetentionCutoffIso(1);

  const where: string[] = [
    "(f.is_deleted = 1 OR f.status = 'published')",
    "COALESCE(f.deleted_at, f.fetched_at) >= ?",
  ];
  const params: unknown[] = [cutoffIso];

  if (scope === "events") {
    where.push(`(f.is_event = 1 OR f.source_id IN (${eventSourcePlaceholders}))`);
    params.push(...EVENT_SOURCE_IDS);
    const effEndExpr = `COALESCE(NULLIF(f.event_end_date, ''), NULLIF(f.event_start_date, ''), substr(COALESCE(f.published_at, f.fetched_at), 1, 10))`;
    where.push(`${effEndExpr} >= ?`);
    params.push(todayDate);
  } else {
    where.push("f.is_event = 0");
    where.push(`f.source_id NOT IN (${eventSourcePlaceholders})`);
    params.push(...EVENT_SOURCE_IDS);
  }

  if (search) {
    where.push("(f.title LIKE ? OR f.summary LIKE ? OR COALESCE(ds.name, '') LIKE ?)");
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const { results } = await c.env.DB.prepare(
    `SELECT f.*,
            ds.name AS source_name,
            ds.type AS source_type,
            ch.name AS channel_name,
            ch.icon AS channel_icon,
            ch.color AS channel_color
     FROM feed_items f
     LEFT JOIN data_sources ds ON ds.id = f.source_id
     LEFT JOIN channels ch ON ch.id = f.channel_id
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE(f.deleted_at, f.fetched_at) DESC, f.fetched_at DESC
     LIMIT ?`
  )
    .bind(...params, limit * 2)
    .all<FeedItem>();

  // Deduplicate sibling entries sharing title_fingerprint or dedupe_hash
  const seenKeys = new Set<string>();
  const items: FeedItem[] = [];
  for (const row of results ?? []) {
    const key = row.title_fingerprint || row.dedupe_hash || row.id;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    items.push(row);
    if (items.length >= limit) break;
  }

  return c.json({ items, total: items.length, scope });
});

app.post("/api/feed/:id/restore", async (c) => {
  const id = c.req.param("id");
  const result = await restoreFeedItemWithSiblings(c.env.DB, id);
  if (!result) {
    return c.json({ error: "找不到該資訊項目" }, 404);
  }

  await writeLog(
    c.env.DB,
    "info",
    "crawler",
    `已還原${result.isEvent ? "活動" : "資訊"}項目以便重新生成：${result.item.title.slice(0, 60)}`,
    { itemId: id, restoredCount: result.restoredIds.length }
  );

  return c.json({ ok: true, item: result.item, restoredIds: result.restoredIds });
});

async function loadManagedReferenceImages(
  env: WorkerEnv,
  rawKeys?: string[]
): Promise<{ keys: string[]; images: GeminiReferenceImage[] }> {
  if (!Array.isArray(rawKeys) || rawKeys.length === 0) {
    return { keys: [], images: [] };
  }
  const safeKeys = [
    ...new Set(rawKeys.map((k) => String(k ?? "").trim()).filter(isSafeManagedUploadKey)),
  ].slice(0, 4);
  if (safeKeys.length === 0) {
    return { keys: [], images: [] };
  }

  const loaded = await Promise.all(
    safeKeys.map((key) => readManagedR2ImageAsBase64(env, key))
  );
  const images: GeminiReferenceImage[] = [];
  for (const item of loaded) {
    if (item) {
      images.push({ mimeType: item.mimeType, base64Data: item.base64Data });
    }
  }
  return { keys: safeKeys, images };
}

async function cleanupManagedReferenceImages(env: WorkerEnv, keys: string[]): Promise<number> {
  if (keys.length === 0) return 0;
  const results = await Promise.allSettled(keys.map((key) => deleteManagedR2Image(env, key)));
  let deleted = 0;
  for (const r of results) {
    if (r.status === "fulfilled" && r.value) deleted++;
  }
  return deleted;
}

function shouldAutoFetchFullArticle(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || !isSafePublicPreviewUrl(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    // Skip synthetic multi-item fragment URLs (TransLink alerts/banners, ECCC weather alerts, DriveBC) & Flipp flyers
    if (/^#(?:alert|banner|eccc|drivebc)-/i.test(parsed.hash)) return false;
    if (host.includes("flipp.com")) return false;
    if (host.includes("translink.ca") && parsed.pathname === "/alerts") return false;
    if (host === "weather.gc.ca" || host.endsWith(".weather.gc.ca")) return false;
    if (host === "drivebc.ca" || host.endsWith(".drivebc.ca")) return false;
    if (host === "netflix.com" || host.endsWith(".netflix.com")) return false;
    return true;
  } catch {
    return false;
  }
}

// One-click Gemini Post Generation (returns transient compose draft without polluting posts DB)
app.post("/api/feed/:id/generate", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as {
    channelId?: string | null;
    includeSourceUrl?: boolean;
    customInstruction?: string;
    currentContent?: string;
    referenceImageKeys?: string[];
  };

  // Batch item + settings + requested channel lookup in parallel with R2 reference image reads
  const requestedChannelId =
    body.channelId !== undefined && body.channelId ? body.channelId : null;
  const preQueries: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `SELECT f.*, ds.name AS source_name, ds.type AS source_type, ds.url AS source_feed_url,
              ds.channel_id AS source_channel_id
       FROM feed_items f
       LEFT JOIN data_sources ds ON ds.id = f.source_id
       WHERE f.id = ? AND f.is_deleted = 0`
    ).bind(id),
    c.env.DB.prepare(`SELECT key, value FROM system_settings`),
  ];
  if (requestedChannelId) {
    preQueries.push(c.env.DB.prepare(`SELECT * FROM channels WHERE id = ?`).bind(requestedChannelId));
  }

  const [dbBatchRes, refBundle] = await Promise.all([
    c.env.DB.batch(preQueries),
    loadManagedReferenceImages(c.env, body.referenceImageKeys),
  ]);

  const rawItem =
    (dbBatchRes[0].results[0] as unknown as
      | (FeedItem & { source_feed_url?: string | null; source_channel_id?: string | null })
      | undefined) ?? null;
  if (!rawItem) {
    return c.json({ error: "找不到指定的資訊項目" }, 404);
  }
  const normalizedItemUrl =
    rawItem.source_feed_url && rawItem.url
      ? resolveUrl(rawItem.url, rawItem.source_feed_url) ?? rawItem.url
      : rawItem.url;
  const item: FeedItem = {
    ...rawItem,
    url: normalizedItemUrl,
  };

  const preloadedSettings = parseSettingsRows(
    (dbBatchRes[1].results as unknown as Array<{ key: string; value: string }>) ?? [],
    c.env
  );

  let channel: Channel | null = null;
  const fallbackChannelId = item.channel_id || rawItem.source_channel_id || null;
  if (requestedChannelId) {
    channel = (dbBatchRes[2]?.results[0] as unknown as Channel | undefined) ?? null;
  } else if (body.channelId === undefined && fallbackChannelId) {
    channel =
      (await c.env.DB.prepare(`SELECT * FROM channels WHERE id = ?`)
        .bind(fallbackChannelId)
        .first<Channel>()) ?? null;
  }

  try {
    const includeSourceUrl = body.includeSourceUrl ?? Boolean(item.affiliate_url);

    let parsedMeta: Record<string, unknown> = {};
    let officialWebsite: string | null = null;
    let cachedArticleText = "";
    try {
      parsedMeta = JSON.parse(item.metadata_json || "{}") as Record<string, unknown>;
      if (
        typeof parsedMeta.officialWebsite === "string" &&
        /^https?:\/\//i.test(parsedMeta.officialWebsite) &&
        !/^https?:\/\/(?:www\.)?(?:destinationvancouver\.com|604now\.com|activevancouver\.ca|vancity\.me)\/?$/i.test(
          parsedMeta.officialWebsite.trim()
        )
      ) {
        officialWebsite = parsedMeta.officialWebsite.trim();
      }
      if (typeof parsedMeta.articleText === "string" && parsedMeta.articleText.trim().length >= 120) {
        cachedArticleText = parsedMeta.articleText.trim();
      }
    } catch {
      parsedMeta = {};
    }

    const isEventItem = Boolean(
      item.is_event === 1 || (EVENT_SOURCE_IDS as readonly string[]).includes(item.source_id)
    );
    const isVancityEventUrl = /^https?:\/\/(?:www\.)?vancity\.me\/events\//i.test(item.url);

    const needsDvLookup =
      !officialWebsite &&
      /^https?:\/\/(?:www\.)?destinationvancouver\.com\/events\/listings\//i.test(item.url);

    const needsVancityLookup =
      isVancityEventUrl &&
      (!officialWebsite || !cachedArticleText || parsedMeta.vancityApiEnriched !== true);

    // For event items without a known official link yet, also fetch the event page once so we can
    // extract the real official/ticket link (e.g. Active Vancouver's Tickets button) for source_url.
    // Note: Vancity.me is a client-side React SPA, so use Vancity's public events API instead of HTML fetch.
    const needsOfficialUrlFetch =
      isEventItem &&
      !isVancityEventUrl &&
      !officialWebsite &&
      parsedMeta.officialWebsiteChecked !== true &&
      shouldAutoFetchFullArticle(item.url);

    // Auto-fetch full original webpage text once (cached into metadata_json) so Gemini has real
    // prices, dates, airlines, venues, and details instead of a 1-sentence RSS teaser.
    const needsArticleFetch =
      !isVancityEventUrl &&
      ((!cachedArticleText && item.summary.trim().length < 1800) || needsOfficialUrlFetch) &&
      shouldAutoFetchFullArticle(item.url);

    const [fetchedPage, dvLookup, vancityLookup, crossSourceSiblings] = await Promise.all([
      needsArticleFetch
        ? fetchPageContentForGemini(item.url, 6_500).catch(() => null)
        : Promise.resolve(null),
      needsDvLookup
        ? fetchDestinationVancouverOfficialWebsite(item.url)
        : Promise.resolve({ officialWebsite: null, bookingLink: null }),
      needsVancityLookup ? fetchVancityEventByUrl(item.url) : Promise.resolve(null),
      isEventItem
        ? findCrossSourceEventSiblingsInDb(c.env.DB, item).catch(() => [])
        : Promise.resolve([]),
    ]);

    let articleText = cachedArticleText;
    let newlyFetchedArticle = false;
    if (!articleText && vancityLookup?.articleText && vancityLookup.articleText.trim().length >= 80) {
      articleText = vancityLookup.articleText.trim().slice(0, 4500);
      newlyFetchedArticle = true;
    } else if (!articleText && fetchedPage?.bodyText && fetchedPage.bodyText.trim().length >= 100) {
      articleText = fetchedPage.bodyText.trim().slice(0, 4500);
      newlyFetchedArticle = true;
    }

    const articleEnriched = Boolean(articleText);
    const mergedSummary = (() => {
      const baseSummary = item.summary.trim();
      const headerLinesList: string[] = [];
      const structuredHeaderRe =
        /^(?:活動日期|時間|地點|票價|商店名稱|優惠期|影響方向|狀態|警報類型|受影響地區|影響程度|發佈時間|預計結束／有效至)：/m;

      if (baseSummary && structuredHeaderRe.test(baseSummary)) {
        for (const line of baseSummary.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (structuredHeaderRe.test(trimmed)) {
            headerLinesList.push(trimmed);
          }
        }
      }

      if (isEventItem) {
        const joinedHeaders = () => headerLinesList.join("\n");
        if (!/^活動日期：/m.test(joinedHeaders()) && item.event_start_date) {
          const endDate =
            item.event_end_date && item.event_end_date !== item.event_start_date
              ? ` 至 ${item.event_end_date}`
              : "";
          headerLinesList.push(`活動日期：${item.event_start_date}${endDate}`);
        }
        const metaTime = typeof parsedMeta.timeText === "string" ? parsedMeta.timeText.trim() : "";
        if (metaTime && !/^時間：/m.test(joinedHeaders()) && !joinedHeaders().includes(metaTime)) {
          headerLinesList.push(`時間：${metaTime}`);
        }
        if (!/^地點：/m.test(joinedHeaders())) {
          const metaVenue = typeof parsedMeta.venue === "string" ? parsedMeta.venue.trim() : "";
          const metaAddress = typeof parsedMeta.address === "string" ? parsedMeta.address.trim() : "";
          const metaCity = typeof parsedMeta.city === "string" ? parsedMeta.city.trim() : "";
          const loc = [metaVenue, metaAddress || metaCity].filter(Boolean).join(" · ");
          if (loc) headerLinesList.push(`地點：${loc}`);
        }

        // Supplement missing time or location from Vancity.me public API or newly fetched page HTML
        const pageTimeText = vancityLookup?.timeText || fetchedPage?.eventTimeText || null;
        const vancityLocationLine = vancityLookup
          ? vancityLookup.venue
            ? vancityLookup.address &&
              !vancityLookup.venue.toLowerCase().includes(vancityLookup.address.toLowerCase())
              ? `${vancityLookup.venue}（${vancityLookup.address}）`
              : vancityLookup.venue
            : vancityLookup.address || vancityLookup.city || null
          : null;
        const pageLocationText = vancityLocationLine || fetchedPage?.eventLocation || null;
        if (pageTimeText && !/^時間：/m.test(joinedHeaders()) && !joinedHeaders().includes(pageTimeText)) {
          headerLinesList.push(`時間：${pageTimeText}`);
        }
        if (pageLocationText && !/^地點：/m.test(joinedHeaders())) {
          headerLinesList.push(`地點：${pageLocationText}`);
        }

        // Supplement missing time, location, or official website from merged cross-source siblings
        for (const sib of crossSourceSiblings) {
          if (sib.id === item.id) continue;
          let sibMeta: Record<string, unknown> = {};
          try {
            sibMeta = JSON.parse(sib.metadata_json || "{}") as Record<string, unknown>;
          } catch {
            sibMeta = {};
          }
          if (
            !officialWebsite &&
            typeof sibMeta.officialWebsite === "string" &&
            /^https?:\/\//i.test(sibMeta.officialWebsite)
          ) {
            officialWebsite = sibMeta.officialWebsite.trim();
          }
          if (!/^時間：/m.test(joinedHeaders())) {
            const sibTime =
              (typeof sibMeta.timeText === "string" && sibMeta.timeText.trim()) ||
              sib.summary.match(/^時間：(.+)$/m)?.[1]?.trim() ||
              sib.summary.match(/^活動日期：[^\n]*（([^）]*(?:am|pm|\d{1,2}:\d{2})[^）]*)）/im)?.[1]?.trim() ||
              "";
            if (sibTime && !joinedHeaders().includes(sibTime)) {
              headerLinesList.push(`時間：${sibTime}`);
            }
          }
          if (!/^地點：/m.test(joinedHeaders())) {
            const sibLoc =
              sib.summary.match(/^地點：(.+)$/m)?.[1]?.trim() ||
              [
                typeof sibMeta.venue === "string" ? sibMeta.venue.trim() : "",
                typeof sibMeta.address === "string"
                  ? sibMeta.address.trim()
                  : typeof sibMeta.city === "string"
                    ? sibMeta.city.trim()
                    : "",
              ]
                .filter(Boolean)
                .join(" · ");
            if (sibLoc) {
              headerLinesList.push(`地點：${sibLoc}`);
            }
          }
        }
      }

      const headerBlock = headerLinesList.join("\n");
      if (!articleText) {
        if (!headerBlock) return item.summary;
        return baseSummary
          ? `${headerBlock}\n\n${baseSummary
              .split(/\r?\n/)
              .filter((l) => !/^(?:活動日期|時間|地點|票價)：/.test(l.trim()))
              .join("\n")
              .trim()}`.trim()
          : headerBlock;
      }
      if (headerBlock) {
        return `${headerBlock}\n\n${articleText}`.slice(0, 4800);
      }
      return articleText;
    })();

    const discoveredOfficialWebsite =
      dvLookup.officialWebsite ||
      vancityLookup?.officialWebsite ||
      (isEventItem ? fetchedPage?.eventOfficialUrl || null : null);
    if (!officialWebsite && discoveredOfficialWebsite) {
      officialWebsite = discoveredOfficialWebsite;
    }

    const enrichedItem: FeedItem =
      articleEnriched ||
      mergedSummary !== item.summary ||
      (officialWebsite && officialWebsite !== item.url) ||
      Boolean(vancityLookup?.title && vancityLookup.title !== item.title)
        ? {
            ...item,
            title: vancityLookup?.title || item.title,
            summary: mergedSummary,
            ...(officialWebsite ? { url: officialWebsite } : {}),
          }
        : item;

    const generated = await generateThreadsPostWithGemini(c.env.DB, c.env, {
      item: enrichedItem,
      channel,
      includeSourceUrl,
      customInstruction: body.customInstruction,
      currentContent: body.currentContent,
      articleEnriched,
      isEvent: isEventItem,
      referenceImages: refBundle.images,
      preloadedSettings,
    });

    // Run temporary R2 reference cleanup + feed item metadata/channel updates in parallel
    const postUpdateStmts: D1PreparedStatement[] = [];
    const fetchedEventTime = isEventItem
      ? vancityLookup?.timeText || fetchedPage?.eventTimeText || null
      : null;
    const fetchedEventLoc = isEventItem
      ? (vancityLookup?.venue
          ? vancityLookup.address &&
            !vancityLookup.venue.toLowerCase().includes(vancityLookup.address.toLowerCase())
            ? `${vancityLookup.venue}（${vancityLookup.address}）`
            : vancityLookup.venue
          : vancityLookup?.address || vancityLookup?.city) ||
        fetchedPage?.eventLocation ||
        null
      : null;
    const checkedOfficialWebsite = Boolean(
      isEventItem && (fetchedPage || dvLookup.officialWebsite || vancityLookup)
    );
    if (
      discoveredOfficialWebsite ||
      newlyFetchedArticle ||
      fetchedEventTime ||
      fetchedEventLoc ||
      vancityLookup ||
      (checkedOfficialWebsite && parsedMeta.officialWebsiteChecked !== true)
    ) {
      const existingTime = typeof parsedMeta.timeText === "string" ? parsedMeta.timeText.trim() : "";
      const existingVenue = typeof parsedMeta.venue === "string" ? parsedMeta.venue.trim() : "";
      const updatedMeta = {
        ...parsedMeta,
        ...(officialWebsite ? { officialWebsite } : {}),
        ...(dvLookup.bookingLink ? { bookingLink: dvLookup.bookingLink } : {}),
        ...(newlyFetchedArticle ? { articleText } : {}),
        ...(isEventItem && (fetchedPage || vancityLookup) ? { detailsEnriched: true } : {}),
        ...(vancityLookup ? { vancityApiEnriched: true } : {}),
        ...(checkedOfficialWebsite ? { officialWebsiteChecked: true } : {}),
        ...(fetchedEventTime && !existingTime ? { timeText: fetchedEventTime } : {}),
        ...(vancityLookup?.venue
          ? { venue: vancityLookup.venue }
          : fetchedEventLoc && !existingVenue
            ? { venue: fetchedEventLoc }
            : {}),
        ...(vancityLookup?.address ? { address: vancityLookup.address } : {}),
        ...(vancityLookup?.city ? { city: vancityLookup.city } : {}),
      };
      let updatedSummary = vancityLookup?.summary || item.summary;
      if (!vancityLookup?.summary && isEventItem && (fetchedEventTime || fetchedEventLoc)) {
        const extraHeaders: string[] = [];
        if (fetchedEventTime && !/^時間：/m.test(updatedSummary)) {
          extraHeaders.push(`時間：${fetchedEventTime}`);
        }
        if (fetchedEventLoc && !/^地點：/m.test(updatedSummary)) {
          extraHeaders.push(`地點：${fetchedEventLoc}`);
        }
        if (extraHeaders.length > 0) {
          const lines = updatedSummary.trim() ? updatedSummary.trim().split(/\r?\n/) : [];
          const dateIdx = lines.findIndex((l) => l.trim().startsWith("活動日期："));
          lines.splice(dateIdx >= 0 ? dateIdx + 1 : 0, 0, ...extraHeaders);
          updatedSummary = lines.join("\n").slice(0, 600);
        }
      }
      postUpdateStmts.push(
        c.env.DB.prepare(
          `UPDATE feed_items SET title = ?, metadata_json = ?, summary = ? WHERE id = ?`
        ).bind(vancityLookup?.title || item.title, JSON.stringify(updatedMeta), updatedSummary, item.id)
      );
    }
    if (channel?.id && channel.id !== item.channel_id) {
      postUpdateStmts.push(
        c.env.DB.prepare(`UPDATE feed_items SET channel_id = ? WHERE id = ?`).bind(
          channel.id,
          item.id
        )
      );
    }

    const [cleanedReferenceImages] = await Promise.all([
      cleanupManagedReferenceImages(c.env, refBundle.keys),
      postUpdateStmts.length > 0 ? c.env.DB.batch(postUpdateStmts) : Promise.resolve(),
    ]);

    const draft: PostComposeDraft = {
      feed_item_id: item.id,
      feed_title: vancityLookup?.title || item.title,
      feed_url: item.url,
      is_event: isEventItem,
      channel_id: channel?.id ?? null,
      content: generated.content,
      media_type: "TEXT",
      image_url: item.image_url ?? null,
      topic_tag: DEFAULT_TOPIC_TAG,
      source_url: item.affiliate_url || officialWebsite || item.url,
      include_source_url: includeSourceUrl,
      fileSearchUsed: generated.fileSearchUsed,
      fileSearchChunks: generated.fileSearchChunks,
      fileSearchSnippets: generated.fileSearchSnippets,
      articleEnriched,
    };

    return c.json({
      ok: true,
      draft,
      model: generated.model,
      fileSearchUsed: generated.fileSearchUsed,
      fileSearchChunks: generated.fileSearchChunks,
      fileSearchSnippets: generated.fileSearchSnippets,
      articleEnriched,
      cleanedReferenceImages,
    });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

// ========================
// Tab 1.2: Approval Queue (/api/approvals) — Auto-generated Feed drafts awaiting review
// ========================

app.get("/api/approvals", async (c) => {
  const sourceId = c.req.query("sourceId")?.trim() || "";
  const search = c.req.query("search")?.trim() || "";
  const todayDate = getVancouverDateString();

  const where: string[] = ["aq.status = 'pending'", "aq.generated_date = ?"];
  const params: unknown[] = [todayDate];
  if (sourceId) {
    where.push("aq.source_id = ?");
    params.push(sourceId);
  }
  if (search) {
    where.push("(aq.feed_title LIKE ? OR aq.content LIKE ? OR aq.source_name LIKE ?)");
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const [listBatch, countsBatch, settingsBatch] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT aq.*, ch.name AS channel_name
       FROM approval_queue aq
       LEFT JOIN channels ch ON ch.id = aq.channel_id
       WHERE ${where.join(" AND ")}
       ORDER BY aq.created_at DESC
       LIMIT 100`
    ).bind(...params),
    c.env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_cnt,
         COALESCE(SUM(CASE WHEN status IN ('pending', 'published') THEN 1 ELSE 0 END), 0) AS today_cnt
       FROM approval_queue
       WHERE generated_date = ?`
    ).bind(todayDate),
    c.env.DB.prepare(`SELECT key, value FROM system_settings`),
  ]);

  scheduleBackgroundPurge(
    c,
    [c.env.DB.prepare(`DELETE FROM approval_queue WHERE generated_date < ?`).bind(todayDate)],
    "approvals"
  );

  const items = (listBatch.results as unknown as ApprovalItem[]) ?? [];
  const countsRow = countsBatch.results[0] as
    | { pending_cnt?: number; today_cnt?: number }
    | undefined;
  const settings = parseSettingsRows(
    (settingsBatch.results as unknown as Array<{ key: string; value: string }>) ?? [],
    c.env
  );

  return c.json({
    items,
    total: Number(countsRow?.pending_cnt ?? items.length),
    todayGeneratedCount: Number(countsRow?.today_cnt ?? 0),
    dailyLimit: settings.approval_daily_limit,
    autoEnabled: settings.approval_auto_enabled,
    todayDate,
  });
});

app.post("/api/approvals/generate-now", async (c) => {
  try {
    const result = await runAutoApprovalGeneration(c.env.DB, c.env, { manual: true });
    return c.json({ ok: true, ...result });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

app.put("/api/approvals/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => null)) as Partial<{
    channel_id: string | null;
    content: string;
    topic_tag: string | null;
    source_url: string | null;
    include_source_url: boolean;
    link_in_first_reply: boolean;
    media_type: "TEXT" | "IMAGE";
    image_url: string | null;
  }> | null;

  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }

  const existing = await c.env.DB.prepare(
    `SELECT * FROM approval_queue WHERE id = ? AND status = 'pending'`
  )
    .bind(id)
    .first<ApprovalItem>();

  if (!existing) {
    return c.json({ error: "找不到該待審批帖文（可能已發佈或已否決）" }, 404);
  }

  const nextContent = body.content !== undefined ? body.content.trim() : existing.content;
  if (!nextContent) {
    return c.json({ error: "帖文內容不能為空" }, 400);
  }
  const nextChannelId = body.channel_id !== undefined ? body.channel_id || null : existing.channel_id;
  const nextTopicTag =
    body.topic_tag !== undefined
      ? body.topic_tag?.trim().slice(0, 80) || DEFAULT_TOPIC_TAG
      : existing.topic_tag;
  const nextSourceUrl =
    body.source_url !== undefined ? body.source_url?.trim() || null : existing.source_url;
  const nextIncludeUrl =
    body.include_source_url !== undefined
      ? body.include_source_url && Boolean(nextSourceUrl)
        ? 1
        : 0
      : existing.include_source_url;
  const nextLinkInFirstReply =
    nextIncludeUrl === 0
      ? 0
      : body.link_in_first_reply !== undefined
        ? body.link_in_first_reply
          ? 1
          : 0
        : Number(existing.link_in_first_reply ?? 0);
  const nextMediaType: "TEXT" | "IMAGE" =
    body.media_type === "IMAGE" || body.media_type === "TEXT"
      ? body.media_type
      : existing.media_type;
  const nextImageUrl =
    body.image_url !== undefined ? body.image_url?.trim() || null : existing.image_url;
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `UPDATE approval_queue
     SET channel_id = ?, content = ?, topic_tag = ?, source_url = ?, include_source_url = ?,
         link_in_first_reply = ?, media_type = ?, image_url = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      nextChannelId,
      nextContent,
      nextTopicTag,
      nextSourceUrl,
      nextIncludeUrl,
      nextLinkInFirstReply,
      nextMediaType,
      nextImageUrl,
      now,
      id
    )
    .run();

  const updated = await c.env.DB.prepare(
    `SELECT aq.*, ch.name AS channel_name
     FROM approval_queue aq
     LEFT JOIN channels ch ON ch.id = aq.channel_id
     WHERE aq.id = ?`
  )
    .bind(id)
    .first<ApprovalItem>();

  return c.json({ ok: true, item: updated });
});

app.post("/api/approvals/:id/regenerate", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as Partial<{
    channel_id: string | null;
    include_source_url: boolean;
    link_in_first_reply: boolean;
    custom_instruction: string;
  }> | null;

  try {
    const result = await regenerateApprovalItem(c.env.DB, c.env, id, {
      ...(body?.channel_id !== undefined ? { channelId: body.channel_id } : {}),
      ...(body?.include_source_url !== undefined
        ? { includeSourceUrl: Boolean(body.include_source_url) }
        : {}),
      ...(body?.link_in_first_reply !== undefined
        ? { linkInFirstReply: Boolean(body.link_in_first_reply) }
        : {}),
      ...(typeof body?.custom_instruction === "string"
        ? { customInstruction: body.custom_instruction }
        : {}),
    });
    if (!result) {
      return c.json({ error: "找不到該待審批帖文（可能已發佈或已否決）" }, 404);
    }
    return c.json({ ok: true, ...result });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

// Rejecting an approval item ONLY removes it from approval_queue (and prevents auto-regeneration);
// the original feed_item stays untouched in「資訊」分頁, and rejecting frees its daily quota slot.
app.post("/api/approvals/:id/reject", async (c) => {
  const id = c.req.param("id");
  const now = new Date().toISOString();
  const todayDate = getVancouverDateString();
  const existing = await c.env.DB.prepare(
    `SELECT id, feed_title FROM approval_queue WHERE id = ?`
  )
    .bind(id)
    .first<{ id: string; feed_title: string }>();

  if (!existing) {
    return c.json({ error: "找不到該待審批項目" }, 404);
  }

  const [, countsBatch] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE approval_queue
       SET status = 'rejected', resolved_at = COALESCE(resolved_at, ?), updated_at = ?
       WHERE id = ?`
    ).bind(now, now, id),
    c.env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_cnt,
         COALESCE(SUM(CASE WHEN status IN ('pending', 'published') THEN 1 ELSE 0 END), 0) AS today_cnt
       FROM approval_queue
       WHERE generated_date = ?`
    ).bind(todayDate),
  ]);

  const countsRow = countsBatch.results[0] as
    | { pending_cnt?: number; today_cnt?: number }
    | undefined;

  return c.json({
    ok: true,
    rejectedId: id,
    pendingCount: Number(countsRow?.pending_cnt ?? 0),
    todayGeneratedCount: Number(countsRow?.today_cnt ?? 0),
  });
});

app.post("/api/approvals/reject-all", async (c) => {
  const now = new Date().toISOString();
  const todayDate = getVancouverDateString();
  const [updateRes, countsBatch] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE approval_queue
       SET status = 'rejected', resolved_at = COALESCE(resolved_at, ?), updated_at = ?
       WHERE status = 'pending' AND generated_date = ?`
    ).bind(now, now, todayDate),
    c.env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_cnt,
         COALESCE(SUM(CASE WHEN status IN ('pending', 'published') THEN 1 ELSE 0 END), 0) AS today_cnt
       FROM approval_queue
       WHERE generated_date = ?`
    ).bind(todayDate),
  ]);

  const countsRow = countsBatch.results[0] as
    | { pending_cnt?: number; today_cnt?: number }
    | undefined;

  return c.json({
    ok: true,
    rejectedCount: Number(updateRes.meta?.changes ?? 0),
    pendingCount: Number(countsRow?.pending_cnt ?? 0),
    todayGeneratedCount: Number(countsRow?.today_cnt ?? 0),
  });
});

// ========================
// Tab 1.5: Events Calendar (/api/events)
// ========================

app.get("/api/events", async (c) => {
  const todayDate = getVancouverDateString();
  const rawMonth = c.req.query("month")?.trim() || "";
  const month = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : todayDate.slice(0, 7);
  const sourceId = c.req.query("sourceId")?.trim() || "";
  const search = c.req.query("search")?.trim() || "";

  const [yearStr, monthStr] = month.split("-");
  const year = Number(yearStr);
  const monthNum = Number(monthStr);
  const lastDay = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
  const monthStart = `${yearStr}-${monthStr}-01`;
  const monthEnd = `${yearStr}-${monthStr}-${String(lastDay).padStart(2, "0")}`;

  const eventSourcePlaceholders = EVENT_SOURCE_IDS.map(() => "?").join(",");
  const effStartExpr = `COALESCE(NULLIF(f.event_start_date, ''), substr(COALESCE(f.published_at, f.fetched_at), 1, 10))`;
  const effEndExpr = `COALESCE(NULLIF(f.event_end_date, ''), NULLIF(f.event_start_date, ''), substr(COALESCE(f.published_at, f.fetched_at), 1, 10))`;

  const where: string[] = [
    "f.is_deleted = 0",
    "f.status != 'published'",
    `(f.is_event = 1 OR f.source_id IN (${eventSourcePlaceholders}))`,
    `${effStartExpr} <= ?`,
    `${effEndExpr} >= ?`,
    `${effEndExpr} >= ?`,
  ];
  const params: unknown[] = [...EVENT_SOURCE_IDS, monthEnd, monthStart, todayDate];

  if (sourceId) {
    where.push("f.source_id = ?");
    params.push(sourceId);
  }
  if (search) {
    where.push("(f.title LIKE ? OR f.summary LIKE ? OR COALESCE(f.price_text, '') LIKE ?)");
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const [eventsBatch, syncMetaBatch, tombstonesBatch] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT f.*,
              ds.name AS source_name,
              ds.type AS source_type,
              ch.name AS channel_name,
              ch.icon AS channel_icon,
              ch.color AS channel_color
       FROM feed_items f
       LEFT JOIN data_sources ds ON ds.id = f.source_id
       LEFT JOIN channels ch ON ch.id = f.channel_id
       WHERE ${where.join(" AND ")}
       ORDER BY ${effStartExpr} ASC, ${effEndExpr} ASC, f.title ASC
       LIMIT 350`
    ).bind(...params),
    c.env.DB.prepare(
      `SELECT MAX(last_fetched_at) AS last_synced_at
       FROM data_sources
       WHERE id IN (${eventSourcePlaceholders})`
    ).bind(...EVENT_SOURCE_IDS),
    c.env.DB.prepare(
      `SELECT f.id, f.source_id, f.title, f.summary, f.metadata_json,
              f.event_start_date, f.event_end_date, f.published_at, f.fetched_at
       FROM feed_items f
       WHERE (f.is_deleted = 1 OR f.status = 'published')
         AND (f.is_event = 1 OR f.source_id IN (${eventSourcePlaceholders}))
         AND ${effStartExpr} <= ?
         AND ${effEndExpr} >= ?
         AND ${effEndExpr} >= ?
       ORDER BY COALESCE(f.deleted_at, f.fetched_at) DESC
       LIMIT 500`
    ).bind(...EVENT_SOURCE_IDS, monthEnd, monthStart, todayDate),
  ]);

  const rawEvents = ((eventsBatch.results as unknown as FeedItem[]) ?? []).map((ev) => {
    const fallbackDate = (ev.published_at || ev.fetched_at || todayDate).slice(0, 10);
    const startDate = ev.event_start_date?.trim() || fallbackDate;
    const endDate = ev.event_end_date?.trim() || startDate;
    return {
      ...ev,
      is_event: 1,
      event_start_date: startDate,
      event_end_date: endDate,
    };
  });

  const tombstones = (tombstonesBatch.results as unknown as EventDedupeLike[]) ?? [];
  const events = dedupeAndMergeEvents(rawEvents, tombstones).sort((a, b) => {
    const startCmp = (a.event_start_date ?? "").localeCompare(b.event_start_date ?? "");
    if (startCmp !== 0) return startCmp;
    const endCmp = (a.event_end_date ?? "").localeCompare(b.event_end_date ?? "");
    if (endCmp !== 0) return endCmp;
    return a.title.localeCompare(b.title);
  });

  const lastSyncedAt =
    ((syncMetaBatch.results[0] as { last_synced_at?: string | null } | undefined)
      ?.last_synced_at ?? null);

  // Opportunistically clean up ended events (both active and tombstones) once their end date has passed
  scheduleBackgroundPurge(
    c,
    [
      c.env.DB.prepare(
        `DELETE FROM feed_items
         WHERE is_event = 1
           AND COALESCE(NULLIF(event_end_date, ''), event_start_date) IS NOT NULL
           AND COALESCE(NULLIF(event_end_date, ''), event_start_date) < ?`
      ).bind(todayDate),
    ],
    "events"
  );

  return c.json({
    events,
    month,
    monthStart,
    monthEnd,
    todayDate,
    lastSyncedAt,
  });
});

app.post("/api/events/sync", async (c) => {
  const eventSourcePlaceholders = EVENT_SOURCE_IDS.map(() => "?").join(",");
  const { results: eventSources } = await c.env.DB.prepare(
    `SELECT * FROM data_sources
     WHERE id IN (${eventSourcePlaceholders}) AND enabled = 1
     ORDER BY name ASC`
  )
    .bind(...EVENT_SOURCE_IDS)
    .all<DataSource>();

  const results = [];
  for (const source of eventSources) {
    const res = await crawlSingleSource(c.env.DB, c.env, source, { manual: true });
    results.push(res);
  }

  const totalNewItems = results.reduce((sum, r) => sum + r.insertedCount, 0);
  const failedCount = results.filter((r) => !r.ok).length;

  await writeLog(
    c.env.DB,
    failedCount > 0 ? "warn" : "success",
    "crawler",
    `手動同步活動資料來源完成：抓取 ${results.length} 個來源、新增 ${totalNewItems} 則活動${failedCount > 0 ? `（失敗 ${failedCount} 個）` : ""}`,
    { crawledCount: results.length, totalNewItems, failedCount }
  );

  return c.json({
    ok: true,
    crawledCount: results.length,
    totalNewItems,
    results,
  });
});

// On-demand single-event detail enrichment (fetches time, location, description & caches in D1)
app.post("/api/events/:id/enrich", async (c) => {
  const id = c.req.param("id");
  const item = await c.env.DB.prepare(
    `SELECT f.*,
            ds.name AS source_name,
            ds.type AS source_type,
            ch.name AS channel_name,
            ch.icon AS channel_icon,
            ch.color AS channel_color
     FROM feed_items f
     LEFT JOIN data_sources ds ON ds.id = f.source_id
     LEFT JOIN channels ch ON ch.id = f.channel_id
     WHERE f.id = ? AND f.is_deleted = 0`
  )
    .bind(id)
    .first<FeedItem>();

  if (!item) {
    return c.json({ error: "找不到該活動項目" }, 404);
  }

  let parsedMeta: Record<string, unknown> = {};
  try {
    parsedMeta = JSON.parse(item.metadata_json || "{}") as Record<string, unknown>;
  } catch {
    parsedMeta = {};
  }

  const isVancityEventUrl = /^https?:\/\/(?:www\.)?vancity\.me\/events\//i.test(item.url);
  const hasTime =
    (typeof parsedMeta.timeText === "string" && Boolean(parsedMeta.timeText.trim())) ||
    /^時間：/m.test(item.summary) ||
    /^活動日期：[^\n]*（[^）]*(?:am|pm|\d{1,2}:\d{2})[^）]*）/im.test(item.summary);
  const hasLocation =
    /^地點：/m.test(item.summary) ||
    (typeof parsedMeta.venue === "string" && Boolean(parsedMeta.venue.trim())) ||
    (typeof parsedMeta.address === "string" && Boolean(parsedMeta.address.trim()));
  const hasOfficial =
    typeof parsedMeta.officialWebsite === "string" && /^https?:\/\//i.test(parsedMeta.officialWebsite);

  if (isVancityEventUrl) {
    if ((hasTime && hasLocation && hasOfficial) || parsedMeta.vancityApiEnriched === true) {
      return c.json({ ok: true, enriched: false, item });
    }
    const vancityData = await fetchVancityEventByUrl(item.url);
    const nextMeta: Record<string, unknown> = {
      ...parsedMeta,
      detailsEnriched: true,
      vancityApiEnriched: true,
      officialWebsiteChecked: true,
      ...(vancityData?.timeText ? { timeText: vancityData.timeText } : {}),
      ...(vancityData?.venue ? { venue: vancityData.venue } : {}),
      ...(vancityData?.address ? { address: vancityData.address } : {}),
      ...(vancityData?.city ? { city: vancityData.city } : {}),
      ...(vancityData?.officialWebsite ? { officialWebsite: vancityData.officialWebsite } : {}),
      ...(vancityData?.articleText ? { articleText: vancityData.articleText } : {}),
    };
    const nextTitle = vancityData?.title || item.title;
    const nextSummary = vancityData?.summary || item.summary;
    const nextMetaJson = JSON.stringify(nextMeta);

    await c.env.DB.prepare(
      `UPDATE feed_items SET title = ?, summary = ?, metadata_json = ? WHERE id = ?`
    )
      .bind(nextTitle, nextSummary, nextMetaJson, item.id)
      .run();

    return c.json({
      ok: true,
      enriched: Boolean(vancityData),
      item: {
        ...item,
        title: nextTitle,
        summary: nextSummary,
        metadata_json: nextMetaJson,
      },
    });
  }

  if ((hasTime && hasLocation) || parsedMeta.detailsEnriched === true) {
    return c.json({ ok: true, enriched: false, item });
  }

  if (!shouldAutoFetchFullArticle(item.url)) {
    return c.json({ ok: true, enriched: false, item });
  }

  const needsDvLookup =
    !(typeof parsedMeta.officialWebsite === "string" && parsedMeta.officialWebsite.trim()) &&
    /^https?:\/\/(?:www\.)?destinationvancouver\.com\/events\/listings\//i.test(item.url);

  const [fetchedPage, dvLookup] = await Promise.all([
    fetchPageContentForGemini(item.url, 6_000).catch(() => null),
    needsDvLookup
      ? fetchDestinationVancouverOfficialWebsite(item.url)
      : Promise.resolve({ officialWebsite: null, bookingLink: null }),
  ]);

  const discoveredTime = !hasTime ? fetchedPage?.eventTimeText || null : null;
  const discoveredLocation = !hasLocation ? fetchedPage?.eventLocation || null : null;
  const discoveredDesc = fetchedPage?.description?.trim() || null;
  const discoveredImage = !item.image_url && fetchedPage?.imageUrl ? fetchedPage.imageUrl : null;
  const existingOfficial =
    typeof parsedMeta.officialWebsite === "string" ? parsedMeta.officialWebsite.trim() : "";
  const discoveredOfficialUrl =
    !existingOfficial ? dvLookup.officialWebsite || fetchedPage?.eventOfficialUrl || null : null;
  const discoveredArticle =
    !(typeof parsedMeta.articleText === "string" && parsedMeta.articleText.trim().length >= 120) &&
    fetchedPage?.bodyText &&
    fetchedPage.bodyText.trim().length >= 100
      ? fetchedPage.bodyText.trim().slice(0, 4500)
      : null;

  const updatedMeta: Record<string, unknown> = {
    ...parsedMeta,
    detailsEnriched: true,
    officialWebsiteChecked: true,
    ...(discoveredTime ? { timeText: discoveredTime } : {}),
    ...(discoveredLocation ? { venue: discoveredLocation } : {}),
    ...(discoveredArticle ? { articleText: discoveredArticle } : {}),
    ...(discoveredOfficialUrl ? { officialWebsite: discoveredOfficialUrl } : {}),
    ...(dvLookup.bookingLink ? { bookingLink: dvLookup.bookingLink } : {}),
  };

  // Rebuild summary placing 活動日期 / 時間 / 地點 cleanly at the top
  const existingLines = (item.summary ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => Boolean(l) && !/^來源：Vancity\.me/i.test(l));

  const headerLines: string[] = [];
  const bodyLines: string[] = [];
  let hasDateLine = false;
  for (const line of existingLines) {
    if (line.startsWith("活動日期：")) {
      hasDateLine = true;
      headerLines.push(line);
    } else if (line.startsWith("時間：") || line.startsWith("地點：")) {
      headerLines.push(line);
    } else {
      bodyLines.push(line);
    }
  }
  if (!hasDateLine && item.event_start_date) {
    const endPart =
      item.event_end_date && item.event_end_date !== item.event_start_date
        ? ` 至 ${item.event_end_date}`
        : "";
    headerLines.unshift(`活動日期：${item.event_start_date}${endPart}`);
  }
  if (discoveredTime && !headerLines.some((l) => l.startsWith("時間："))) {
    const dateIdx = headerLines.findIndex((l) => l.startsWith("活動日期："));
    headerLines.splice(dateIdx >= 0 ? dateIdx + 1 : 0, 0, `時間：${discoveredTime}`);
  }
  if (discoveredLocation && !headerLines.some((l) => l.startsWith("地點："))) {
    headerLines.push(`地點：${discoveredLocation}`);
  }
  if (discoveredDesc && bodyLines.length === 0) {
    bodyLines.push(discoveredDesc.slice(0, 320));
  }

  const nextSummary = [...headerLines, ...bodyLines].join("\n").slice(0, 600);
  const nextImageUrl = discoveredImage || item.image_url;
  const nextMetaJson = JSON.stringify(updatedMeta);

  await c.env.DB.prepare(
    `UPDATE feed_items SET summary = ?, metadata_json = ?, image_url = ? WHERE id = ?`
  )
    .bind(nextSummary, nextMetaJson, nextImageUrl, item.id)
    .run();

  return c.json({
    ok: true,
    enriched: Boolean(
      discoveredTime || discoveredLocation || discoveredDesc || discoveredImage || discoveredOfficialUrl
    ),
    item: {
      ...item,
      summary: nextSummary,
      metadata_json: nextMetaJson,
      image_url: nextImageUrl,
    },
  });
});

// ========================
// Tab 2: Data Sources (/api/sources) — System-managed list, user edits frequency & enabled only
// ========================

app.get("/api/sources", async (c) => {
  const [sourcesBatch, settingsBatch] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT ds.* FROM data_sources ds ORDER BY ds.enabled DESC, ds.name ASC`),
    c.env.DB.prepare(`SELECT key, value FROM system_settings`),
  ]);

  const rawSources = (sourcesBatch.results as unknown as DataSource[]) ?? [];
  const settings = parseSettingsRows(
    (settingsBatch.results as unknown as Array<{ key: string; value: string }>) ?? [],
    c.env
  );
  const quota = computeQuotaFromData(settings, rawSources);

  return c.json({
    sources: attachParsedSourceConfigs(rawSources),
    crawlerEnabled: settings.crawler_enabled,
    quota,
  });
});

app.post("/api/sources/crawler-toggle", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { enabled?: boolean } | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }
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

app.put("/api/sources/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT * FROM data_sources WHERE id = ?`)
    .bind(id)
    .first<DataSource>();

  if (!existing) {
    return c.json({ error: "找不到該資料來源" }, 404);
  }

  const body = (await c.req.json().catch(() => null)) as Partial<{
    frequency_minutes: FrequencyMinutes;
    enabled: boolean | number;
    category: string;
  }> | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }

  const freq = (body.frequency_minutes ?? existing.frequency_minutes) as FrequencyMinutes;
  const enabled =
    body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled;
  const category =
    body.category !== undefined
      ? String(body.category).trim().slice(0, 24)
      : (existing.category ?? "");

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
    s.id === id ? { type: s.type, frequency_minutes: freq, enabled } : s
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

  const nowDate = new Date();
  const now = nowDate.toISOString();
  const freqChanged = freq !== existing.frequency_minutes;
  const justEnabled = !existing.enabled && enabled === 1;

  // Recalculate next_fetch_at whenever frequency changes or a paused source is re-enabled
  let nextFetchAt = existing.next_fetch_at;
  if (freqChanged || justEnabled) {
    if (existing.last_fetched_at && Number.isFinite(Date.parse(existing.last_fetched_at))) {
      nextFetchAt = computeAlignedNextFetchIso(freq, new Date(existing.last_fetched_at));
    } else {
      nextFetchAt = null;
    }
  }

  await c.env.DB.prepare(
    `UPDATE data_sources
     SET frequency_minutes = ?, enabled = ?, category = ?, next_fetch_at = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(freq, enabled, category, nextFetchAt, now, id)
    .run();

  await writeLog(
    c.env.DB,
    "info",
    "crawler",
    `已更新「${existing.name}」設定（${category ? `類別 ${category}，` : ""}頻率 ${freq} 分鐘，${enabled ? "啟用" : "暫停"}）`,
    { sourceId: id }
  );

  return c.json({ ok: true, quota: projectedQuota });
});

app.post("/api/sources/:id/crawl", async (c) => {
  const id = c.req.param("id");
  const source = await c.env.DB.prepare(`SELECT * FROM data_sources WHERE id = ?`)
    .bind(id)
    .first<DataSource>();

  if (!source) {
    return c.json({ error: "找不到該資料來源" }, 404);
  }

  const result = await crawlSingleSource(c.env.DB, c.env, source, { manual: true });
  return c.json({ ok: result.ok, result });
});

app.post("/api/sources/crawl-all", async (c) => {
  const run = await runScheduledCrawl(c.env.DB, c.env, {
    ignoreSchedule: true,
    maxBatch: 25,
    manual: false,
  });
  const totalNewItems = run.results.reduce((sum, r) => sum + r.insertedCount, 0);
  const failedCount = run.results.filter((r) => !r.ok).length;
  await writeLog(
    c.env.DB,
    failedCount > 0 ? "warn" : "success",
    "crawler",
    `手動同步全部資料來源完成：抓取 ${run.results.length} 個來源、新增 ${totalNewItems} 則${failedCount > 0 ? `（失敗 ${failedCount} 個）` : ""}`,
    {
      crawledCount: run.results.length,
      totalNewItems,
      failedCount,
    }
  );
  return c.json({
    ok: true,
    crawledCount: run.results.length,
    totalNewItems,
    results: run.results,
  });
});

// ========================
// Tab 3: Published Threads Posts (/api/posts — read-only list with filter, search, sort & pagination)
// ========================

function buildPublishedPostsQuery(params: {
  channelId?: string;
  search?: string;
  from?: string;
  to?: string;
  mediaType?: string;
  sort?: string;
}): { whereSql: string; bindParams: unknown[]; orderBySql: string } {
  const where: string[] = ["p.status = 'published'"];
  const bindParams: unknown[] = [];

  if (params.channelId === "__none__") {
    where.push("p.channel_id IS NULL");
  } else if (params.channelId) {
    where.push("p.channel_id = ?");
    bindParams.push(params.channelId);
  }

  const normalizedMedia = (params.mediaType ?? "").trim().toUpperCase();
  if (normalizedMedia === "TEXT" || normalizedMedia === "IMAGE") {
    where.push("p.media_type = ?");
    bindParams.push(normalizedMedia);
  }

  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (params.from && dateRe.test(params.from)) {
    where.push("COALESCE(p.published_at, p.created_at) >= ?");
    bindParams.push(getVancouverDayStartUtcIso(params.from));
  }
  if (params.to && dateRe.test(params.to)) {
    const [y, m, d] = params.to.split("-").map(Number);
    const nextDay = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0)).toISOString().slice(0, 10);
    where.push("COALESCE(p.published_at, p.created_at) < ?");
    bindParams.push(getVancouverDayStartUtcIso(nextDay));
  }
  if (params.search) {
    where.push("(p.content LIKE ? OR COALESCE(p.topic_tag, '') LIKE ?)");
    bindParams.push(`%${params.search}%`, `%${params.search}%`);
  }

  let orderBySql = "COALESCE(p.published_at, p.created_at) DESC";
  switch (params.sort) {
    case "oldest":
      orderBySql = "COALESCE(p.published_at, p.created_at) ASC";
      break;
    case "views":
      orderBySql = "p.views DESC, COALESCE(p.published_at, p.created_at) DESC";
      break;
    case "likes":
      orderBySql = "p.likes DESC, p.views DESC";
      break;
    case "engagement":
      orderBySql = "(p.likes + p.replies + p.reposts + p.quotes) DESC, p.views DESC";
      break;
    default:
      orderBySql = "COALESCE(p.published_at, p.created_at) DESC";
      break;
  }

  return { whereSql: where.join(" AND "), bindParams, orderBySql };
}

app.get("/api/posts", async (c) => {
  const channelId = c.req.query("channelId")?.trim();
  const search = c.req.query("search")?.trim();
  const from = c.req.query("from")?.trim();
  const to = c.req.query("to")?.trim();
  const mediaType = c.req.query("mediaType")?.trim();
  const sort = c.req.query("sort")?.trim() || "newest";
  const limit = Math.min(100, Math.max(5, Number(c.req.query("limit") ?? 20) || 20));
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);

  const { whereSql, bindParams, orderBySql } = buildPublishedPostsQuery({
    channelId,
    search,
    from,
    to,
    mediaType,
    sort,
  });

  const [countBatch, rowsBatch] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT COUNT(*) AS total FROM posts p WHERE ${whereSql}`).bind(
      ...bindParams
    ),
    c.env.DB.prepare(
      `SELECT p.*,
              ch.name AS channel_name, ch.icon AS channel_icon, ch.color AS channel_color,
              f.title AS feed_title
       FROM posts p
       LEFT JOIN channels ch ON ch.id = p.channel_id
       LEFT JOIN feed_items f ON f.id = p.feed_item_id
       WHERE ${whereSql}
       ORDER BY ${orderBySql}
       LIMIT ? OFFSET ?`
    ).bind(...bindParams, limit, offset),
  ]);

  return c.json({
    posts: (rowsBatch.results as unknown as Post[]) ?? [],
    total: Number((countBatch.results[0] as { total?: number } | undefined)?.total ?? 0),
    limit,
    offset,
  });
});

// Export all / filtered / sorted published Threads posts (chunked up to 500 per request) for PDF generation
app.get("/api/posts/export", async (c) => {
  const scope = c.req.query("scope")?.trim() === "filtered" ? "filtered" : "all";
  const sort = c.req.query("sort")?.trim() || "newest";
  const countOnly = c.req.query("countOnly") === "1";
  const limit = Math.min(500, Math.max(50, Number(c.req.query("limit") ?? 500) || 500));
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);

  const { whereSql, bindParams, orderBySql } = buildPublishedPostsQuery({
    channelId: scope === "filtered" ? c.req.query("channelId")?.trim() : undefined,
    search: scope === "filtered" ? c.req.query("search")?.trim() : undefined,
    from: scope === "filtered" ? c.req.query("from")?.trim() : undefined,
    to: scope === "filtered" ? c.req.query("to")?.trim() : undefined,
    mediaType: scope === "filtered" ? c.req.query("mediaType")?.trim() : undefined,
    sort,
  });

  if (countOnly) {
    const row = await c.env.DB.prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(p.views), 0) AS totalViews,
              COALESCE(SUM(p.likes), 0) AS totalLikes,
              COALESCE(SUM(p.likes + p.replies + p.reposts + p.quotes), 0) AS totalEngagement
       FROM posts p
       WHERE ${whereSql}`
    )
      .bind(...bindParams)
      .first<{
        total?: number;
        totalViews?: number;
        totalLikes?: number;
        totalEngagement?: number;
      }>();

    return c.json({
      posts: [],
      total: Number(row?.total ?? 0),
      totalViews: Number(row?.totalViews ?? 0),
      totalLikes: Number(row?.totalLikes ?? 0),
      totalEngagement: Number(row?.totalEngagement ?? 0),
      offset: 0,
      hasMore: false,
    });
  }

  const [summaryBatch, rowsBatch, usernameBatch] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(p.views), 0) AS totalViews,
              COALESCE(SUM(p.likes), 0) AS totalLikes,
              COALESCE(SUM(p.likes + p.replies + p.reposts + p.quotes), 0) AS totalEngagement
       FROM posts p
       WHERE ${whereSql}`
    ).bind(...bindParams),
    c.env.DB.prepare(
      `SELECT p.*,
              ch.name AS channel_name, ch.icon AS channel_icon, ch.color AS channel_color,
              f.title AS feed_title
       FROM posts p
       LEFT JOIN channels ch ON ch.id = p.channel_id
       LEFT JOIN feed_items f ON f.id = p.feed_item_id
       WHERE ${whereSql}
       ORDER BY ${orderBySql}
       LIMIT ? OFFSET ?`
    ).bind(...bindParams, limit, offset),
    c.env.DB.prepare(`SELECT value FROM system_settings WHERE key = 'threads_username'`),
  ]);

  const summary = (summaryBatch.results[0] as
    | {
        total?: number;
        totalViews?: number;
        totalLikes?: number;
        totalEngagement?: number;
      }
    | undefined) ?? {};
  const posts = (rowsBatch.results as unknown as Post[]) ?? [];
  const total = Number(summary.total ?? 0);
  const usernameRow = usernameBatch.results[0] as { value?: string } | undefined;

  return c.json({
    posts,
    total,
    totalViews: Number(summary.totalViews ?? 0),
    totalLikes: Number(summary.totalLikes ?? 0),
    totalEngagement: Number(summary.totalEngagement ?? 0),
    username: usernameRow?.value || "yvr_journal.ca",
    offset,
    hasMore: offset + posts.length < total,
  });
});

// Cursor-paginated backfill of ALL historical posts from the connected Threads account
app.post("/api/posts/sync-history-page", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    after?: string | null;
    limit?: number;
  };
  try {
    const res = await syncThreadsHistoryPage(c.env.DB, c.env, {
      after: typeof body.after === "string" ? body.after : null,
      limit: typeof body.limit === "number" ? body.limit : 100,
    });
    return c.json({ ok: true, ...res });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "同步 Threads 歷史帖文失敗" },
      400
    );
  }
});

// Edit local post record (synchronizes channel_id & leading 【XX台】 prefix for analytics accuracy;
// note: Meta Threads API does not provide a post-editing endpoint)
app.put("/api/posts/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => null)) as {
    content?: string;
    channel_id?: string | null;
    topic_tag?: string | null;
  } | null;

  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }

  const [existingBatch, channelsBatch] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT * FROM posts WHERE id = ?`).bind(id),
    c.env.DB.prepare(`SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC`),
  ]);

  const existing = (existingBatch.results[0] as unknown as Post | undefined) ?? null;
  if (!existing) {
    return c.json({ error: "找不到指定的帖文記錄" }, 404);
  }
  const allChannels = (channelsBatch.results as unknown as Channel[]) ?? [];

  let nextContent = body.content !== undefined ? body.content.trim() : existing.content;
  if (!nextContent) {
    return c.json({ error: "帖文內容不能為空" }, 400);
  }
  if (nextContent.length > 1000) {
    return c.json({ error: "帖文內容過長（上限 1000 字元）" }, 400);
  }

  const detectedFromContent = detectChannelIdFromText(nextContent, allChannels);
  let nextChannelId: string | null = existing.channel_id;

  if (body.content === undefined && body.channel_id !== undefined) {
    // Channel-only edit: also update leading 【XX台】 prefix in content to keep them synchronized
    const chosen = body.channel_id
      ? allChannels.find((ch) => ch.id === body.channel_id) ?? null
      : null;
    nextChannelId = chosen?.id ?? null;
    if (chosen) {
      const stripped = nextContent.replace(/^【[^】]{1,20}】\s*/, "");
      nextContent = `【${chosen.name}】${stripped}`;
    }
  } else if (detectedFromContent) {
    // Always follow the leading 【XX台】 tag inside post content
    nextChannelId = detectedFromContent;
  } else if (body.channel_id !== undefined) {
    const chosen = body.channel_id
      ? allChannels.find((ch) => ch.id === body.channel_id) ?? null
      : null;
    nextChannelId = chosen?.id ?? null;
  }

  const nextTopicTag =
    body.topic_tag !== undefined ? body.topic_tag?.trim().slice(0, 80) || null : existing.topic_tag;
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `UPDATE posts
     SET content = ?, channel_id = ?, topic_tag = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(nextContent, nextChannelId, nextTopicTag, now, id)
    .run();

  const updated = await c.env.DB.prepare(
    `SELECT p.*,
            ch.name AS channel_name, ch.icon AS channel_icon, ch.color AS channel_color,
            f.title AS feed_title
     FROM posts p
     LEFT JOIN channels ch ON ch.id = p.channel_id
     LEFT JOIN feed_items f ON f.id = p.feed_item_id
     WHERE p.id = ?`
  )
    .bind(id)
    .first<Post>();

  await writeLog(c.env.DB, "info", "threads", `已更新本地帖文與分台記錄`, {
    postId: id,
    channelId: nextChannelId,
  });

  return c.json({ ok: true, post: updated });
});

// Restore the original Feed / Event / Amazon / Flyer source item linked to a published post so it can be regenerated
app.post("/api/posts/:id/restore-source", async (c) => {
  const id = c.req.param("id");
  const post = await c.env.DB.prepare(
    `SELECT id, feed_item_id, source_url, content FROM posts WHERE id = ?`
  )
    .bind(id)
    .first<{
      id: string;
      feed_item_id: string | null;
      source_url: string | null;
      content: string;
    }>();

  if (!post) {
    return c.json({ error: "找不到該帖文記錄" }, 404);
  }

  // 1. Direct feed_item_id link (covers both 資訊 and 活動)
  if (post.feed_item_id) {
    const restored = await restoreFeedItemWithSiblings(c.env.DB, post.feed_item_id);
    if (restored) {
      await writeLog(
        c.env.DB,
        "info",
        "crawler",
        `已從已發佈帖文還原${restored.isEvent ? "活動" : "資訊"}來源：${restored.item.title.slice(0, 60)}`,
        { postId: id, itemId: restored.item.id }
      );
      return c.json({
        ok: true,
        kind: restored.isEvent ? ("event" as const) : ("feed" as const),
        item: restored.item,
        restoredIds: restored.restoredIds,
      });
    }
  }

  const trimmedUrl = post.source_url?.trim() || "";

  // 2. Match Flipp flyer by source_url
  if (trimmedUrl && /flipp\.com\/.*\/flyer\//i.test(trimmedUrl)) {
    const flyerRow = await c.env.DB.prepare(
      `SELECT * FROM flipp_flyers WHERE flyer_url = ? LIMIT 1`
    )
      .bind(trimmedUrl)
      .first<Parameters<typeof mapFlippFlyerRow>[0]>();
    if (flyerRow && typeof flyerRow.id === "string") {
      const now = new Date().toISOString();
      await c.env.DB.prepare(
        `UPDATE flipp_flyers SET is_deleted = 0, deleted_at = NULL, status = 'new', updated_at = ? WHERE id = ?`
      )
        .bind(now, flyerRow.id)
        .run();
      const restoredFlyer = await c.env.DB.prepare(`SELECT * FROM flipp_flyers WHERE id = ?`)
        .bind(flyerRow.id)
        .first<Parameters<typeof mapFlippFlyerRow>[0]>();
      return c.json({
        ok: true,
        kind: "flyer" as const,
        flyer: mapFlippFlyerRow(restoredFlyer ?? flyerRow),
      });
    }
  }

  // 3. Match Amazon deal by ASIN in source_url or content
  const asinMatch = (trimmedUrl || post.content).match(/\/(?:dp|gp\/product|product)\/([A-Z0-9]{10})/i);
  if (asinMatch?.[1]) {
    const asin = asinMatch[1].toUpperCase();
    const dealRow = await c.env.DB.prepare(
      `SELECT * FROM amazon_deals WHERE UPPER(asin) = ? ORDER BY fetched_date DESC, fetched_at DESC LIMIT 1`
    )
      .bind(asin)
      .first<AmazonDeal>();
    if (dealRow) {
      const [matchingBatch] = await c.env.DB.batch([
        c.env.DB.prepare(
          `SELECT id FROM amazon_deals WHERE fetched_date = ? AND UPPER(asin) = ?`
        ).bind(dealRow.fetched_date, asin),
        c.env.DB.prepare(
          `UPDATE amazon_deals SET is_deleted = 0, deleted_at = NULL, status = 'new' WHERE fetched_date = ? AND UPPER(asin) = ?`
        ).bind(dealRow.fetched_date, asin),
      ]);
      const restoredIds = [
        ...new Set([
          dealRow.id,
          ...(((matchingBatch?.results as Array<{ id?: string }> | undefined) ?? [])
            .map((r) => r.id)
            .filter((v): v is string => Boolean(v))),
        ]),
      ];
      return c.json({
        ok: true,
        kind: "amazon" as const,
        deal: { ...dealRow, is_deleted: 0, deleted_at: null, status: "new" },
        restoredIds,
      });
    }
  }

  // 4. Fallback match feed_items by source_url / canonical dedupe_hash
  if (trimmedUrl && /^https?:\/\//i.test(trimmedUrl)) {
    const urlKeys = await computeDedupeKeys(trimmedUrl, "");
    const matchFeed = await c.env.DB.prepare(
      `SELECT id FROM feed_items WHERE dedupe_hash = ? OR url = ? OR affiliate_url = ? ORDER BY fetched_at DESC LIMIT 1`
    )
      .bind(urlKeys.dedupeHash, urlKeys.canonicalUrl, trimmedUrl)
      .first<{ id: string }>();
    if (matchFeed?.id) {
      const restored = await restoreFeedItemWithSiblings(c.env.DB, matchFeed.id);
      if (restored) {
        return c.json({
          ok: true,
          kind: restored.isEvent ? ("event" as const) : ("feed" as const),
          item: restored.item,
          restoredIds: restored.restoredIds,
        });
      }
    }
  }

  return c.json(
    {
      error:
        "找不到此帖文對應的原始來源項目（可能為手動撰寫、已過期清除，或使用短網址；可改到各分頁的「還原」清單尋找）",
    },
    404
  );
});

// ========================
// Open Graph Link Preview (/api/link-preview)
// ========================

app.get("/api/link-preview", async (c) => {
  const rawUrl = c.req.query("url")?.trim() ?? "";
  if (!rawUrl || !isSafePublicPreviewUrl(rawUrl)) {
    return c.json({ error: "請提供有效的公開 HTTP(S) 網址" }, 400);
  }

  try {
    const preview = await fetchLinkPreview(rawUrl);
    return c.json({ ok: true, preview });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : "無法載入網址預覽" },
      400
    );
  }
});

// ========================
// Temporary Media Upload to R2 (/api/media/*)
// ========================

app.post("/api/media/upload", async (c) => {
  try {
    const form = await c.req.formData();
    const rawFile = form.get("file");
    if (!rawFile || typeof rawFile === "string") {
      return c.json({ error: "請選擇要上傳的圖片檔案" }, 400);
    }

    const uploaded = await uploadTempThreadsImage(c.env, rawFile);
    await writeLog(
      c.env.DB,
      "info",
      "threads",
      `已上傳暫存圖片至 R2（${Math.round(uploaded.sizeBytes / 1024)} KB）`,
      { key: uploaded.key, contentType: uploaded.contentType, sizeBytes: uploaded.sizeBytes }
    );
    return c.json({ ok: true, ...uploaded }, 201);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ ok: false, error: msg }, 400);
  }
});

app.post("/api/media/delete", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { key?: string; url?: string };
  const key =
    (body.key && isSafeManagedUploadKey(body.key.trim()) ? body.key.trim() : null) ??
    extractManagedR2KeyFromUrl(body.url, c.env.R2_PUBLIC_BASE_URL);

  if (!key) {
    return c.json({ ok: true, deleted: false });
  }

  try {
    const deleted = await deleteManagedR2Image(c.env, key);
    return c.json({ ok: true, deleted });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

// Generate a Threads post in Manual New Post flow directly from user-provided text / instructions / reference images
app.post("/api/posts/generate-manual", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    url?: string;
    sourceText?: string;
    channelId?: string | null;
    includeSourceUrl?: boolean;
    customInstruction?: string;
    currentContent?: string;
    referenceImageKeys?: string[];
  };

  const rawUrl = body.url?.trim() ?? "";
  const rawSourceText = body.sourceText?.trim() ?? "";
  const rawCustomInstruction = body.customInstruction?.trim() ?? "";
  const rawCurrentContent = body.currentContent?.trim() ?? "";
  const hasRefKeys = Array.isArray(body.referenceImageKeys) && body.referenceImageKeys.length > 0;

  if (!rawSourceText && !rawCustomInstruction && !rawCurrentContent && !hasRefKeys) {
    return c.json({ error: "請輸入文字內容、指令或上傳參考圖片再由 Gemini 生成" }, 400);
  }

  try {
    const nowIso = new Date().toISOString();
    const preStmts: D1PreparedStatement[] = [
      c.env.DB.prepare(`SELECT key, value FROM system_settings`),
    ];
    if (body.channelId) {
      preStmts.push(c.env.DB.prepare(`SELECT * FROM channels WHERE id = ?`).bind(body.channelId));
    }

    const [dbPreRes, refBundle] = await Promise.all([
      c.env.DB.batch(preStmts),
      loadManagedReferenceImages(c.env, body.referenceImageKeys),
    ]);
    const preloadedSettings = parseSettingsRows(
      (dbPreRes[0].results as unknown as Array<{ key: string; value: string }>) ?? [],
      c.env
    );
    const channel = body.channelId
      ? ((dbPreRes[1]?.results[0] as unknown as Channel | undefined) ?? null)
      : null;

    if (!rawSourceText && !rawCustomInstruction && !rawCurrentContent && refBundle.images.length === 0) {
      return c.json({ error: "找不到有效的參考圖片，請重新上傳後再試" }, 400);
    }

    const primaryText = rawSourceText || rawCustomInstruction || rawCurrentContent;
    const firstLine =
      primaryText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean)
        ?.slice(0, 160) ?? "圖片參考資訊";
    let domainLabel = "手動輸入資訊";
    if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
      try {
        domainLabel = new URL(rawUrl).hostname.replace(/^www\./i, "");
      } catch {
        domainLabel = "手動輸入資訊";
      }
    }
    const syntheticItem: FeedItem = {
      id: `manual_${crypto.randomUUID()}`,
      source_id: "manual_text",
      source_name: domainLabel,
      channel_id: channel?.id ?? null,
      external_id: null,
      dedupe_hash: "",
      title_fingerprint: "",
      title: firstLine,
      summary: rawSourceText ? rawSourceText.slice(0, 4000) : "",
      url: rawUrl,
      affiliate_url: null,
      image_url: null,
      author: null,
      price_text: null,
      metadata_json: "{}",
      published_at: null,
      fetched_at: nowIso,
      status: "new",
      is_deleted: 0,
    };

    const generated = await generateThreadsPostWithGemini(c.env.DB, c.env, {
      item: syntheticItem,
      channel,
      includeSourceUrl: body.includeSourceUrl ?? Boolean(rawUrl),
      customInstruction: body.customInstruction,
      currentContent: body.currentContent,
      articleEnriched: false,
      referenceImages: refBundle.images,
      preloadedSettings,
    });

    // Immediately remove temporary Gemini reference images from R2 once post generation completes
    const cleanedReferenceImages = await cleanupManagedReferenceImages(c.env, refBundle.keys);

    return c.json({
      ok: true,
      content: generated.content,
      model: generated.model,
      fileSearchUsed: generated.fileSearchUsed,
      fileSearchChunks: generated.fileSearchChunks,
      fileSearchSnippets: generated.fileSearchSnippets,
      cleanedReferenceImages,
    });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

app.get("/api/gemini/file-search/status", async (c) => {
  try {
    const status = await checkGeminiFileSearchStatus(c.env.DB, c.env);
    return c.json({ ok: true, ...status });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

app.post("/api/gemini/file-search/sync", async (c) => {
  try {
    const result = await syncPastPostsToGeminiFileSearch(c.env.DB, c.env, { force: true });
    return c.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await writeLog(c.env.DB, "error", "gemini", `手動同步 Gemini File Search 語料庫失敗：${message}`);
    return c.json({ error: message }, 400);
  }
});

// ========================
// Amazon Deals RSS (/api/amazon/deals) & Post Generator (/api/amazon/generate)
// ========================

app.get("/api/amazon/deals", async (c) => {
  const search = c.req.query("search")?.trim() || "";
  const now = new Date();
  const nowMs = now.getTime();
  const todayDate = getVancouverDateString(now);

  const metaRows = await c.env.DB.prepare(
    `SELECT key, value FROM system_settings
     WHERE key IN (
       'amazon_camel_enabled',
       'amazon_deals_last_synced_at',
       'amazon_deals_last_sync_date',
       'amazon_deals_sync_at_popular',
       'amazon_deals_sync_at_recent',
       'amazon_deals_sync_at_daily'
     )`
  ).all<{ key: string; value: string }>();
  const metaMap = new Map(metaRows.results.map((r) => [r.key, r.value]));
  const camelEnabled = (metaMap.get("amazon_camel_enabled") ?? "false") === "true";
  let lastSyncedAt = metaMap.get("amazon_deals_last_synced_at") ?? null;
  const lastSyncDate = metaMap.get("amazon_deals_last_sync_date") ?? null;

  const anyFeedDue =
    lastSyncDate !== todayDate ||
    AMAZON_DEAL_FEEDS.some((feed) =>
      isAmazonFeedDue(metaMap.get(feed.syncSettingKey), feed.syncIntervalMinutes, nowMs)
    );

  if (camelEnabled && anyFeedDue) {
    try {
      const synced = await syncAmazonDeals(c.env.DB, { env: c.env, now, manual: false });
      lastSyncedAt = synced.syncedAt;
    } catch (err) {
      await writeLog(
        c.env.DB,
        "warn",
        "amazon",
        `自動同步 Amazon Deals RSS 失敗：${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const [listed, creatorsState] = await Promise.all([
    listTodayAmazonDeals(c.env.DB, { now, search }),
    getAmazonCreatorsRuntimeState(c.env.DB, c.env, nowMs),
  ]);
  return c.json({
    ...listed,
    lastSyncedAt,
    camelEnabled,
    creatorsState,
  });
});

app.post("/api/amazon/deals/sync", async (c) => {
  try {
    const result = await syncAmazonDeals(c.env.DB, { env: c.env, manual: true });
    if (result.skippedDisabled) {
      return c.json(
        { ok: false, error: "CamelCamelCamel 同步目前已暫停，請先於右上角 Amazon 設定開啟後再手動同步" },
        400
      );
    }
    const creatorsState = await getAmazonCreatorsRuntimeState(c.env.DB, c.env);
    return c.json({ ok: true, ...result, creatorsState });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await writeLog(c.env.DB, "error", "amazon", `手動同步 Amazon Deals RSS 失敗：${msg}`);
    return c.json({ ok: false, error: msg }, 400);
  }
});

app.post("/api/amazon/creators/lookup", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    query?: string;
    dealId?: string;
    fallbackPriceSummary?: string;
  };
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query) {
    return c.json({ ok: false, error: "請輸入 ASIN 或 Amazon.ca 商品網址" }, 400);
  }

  const result = await lookupAmazonCreatorsItem(c.env, c.env.DB, query, {
    fallbackPriceSummary:
      typeof body.fallbackPriceSummary === "string" ? body.fallbackPriceSummary : undefined,
  });

  // Best-effort persist fresh price/stock/features/affiliate URL back to today's amazon_deals row
  if (result.ok && result.item) {
    try {
      const item = result.item;
      const nowIso = new Date().toISOString();
      const todayDate = getVancouverDateString();
      const liveSummary = buildCreatorsPriceSummary(item);
      const outOfStock = isCreatorsItemOutOfStock(item) ? 1 : 0;
      const featuresJson = item.features.length > 0 ? JSON.stringify(item.features) : null;
      const discountPct =
        typeof item.savingsPercent === "number" && item.savingsPercent > 0
          ? item.savingsPercent
          : null;
      const officialTitle = (item.title ?? "").trim().slice(0, 500);

      await c.env.DB.prepare(
        `UPDATE amazon_deals
         SET title = CASE WHEN ? != '' AND UPPER(?) != UPPER(COALESCE(asin, '')) THEN ? ELSE title END,
             image_url = COALESCE(?, image_url),
             brand = COALESCE(?, brand),
             availability = ?,
             is_out_of_stock = ?,
             merchant_name = COALESCE(?, merchant_name),
             features_json = COALESCE(?, features_json),
             affiliate_url = COALESCE(?, affiliate_url),
             current_price = COALESCE(?, current_price),
             original_price = COALESCE(?, original_price),
             discount_pct = COALESCE(?, discount_pct),
             deal_badge = COALESCE(?, deal_badge),
             price_summary = CASE WHEN ? != '' THEN ? ELSE price_summary END,
             api_enriched_at = ?
         WHERE fetched_date = ? AND (UPPER(asin) = UPPER(?) OR id = ?)`
      )
        .bind(
          officialTitle,
          officialTitle,
          officialTitle,
          item.imageUrl,
          item.brand,
          item.availability,
          outOfStock,
          item.merchantName,
          featuresJson,
          item.detailPageUrl,
          item.priceDisplay,
          item.savingBasisDisplay,
          discountPct,
          item.dealBadge,
          liveSummary,
          liveSummary,
          nowIso,
          todayDate,
          item.asin,
          typeof body.dealId === "string" ? body.dealId : ""
        )
        .run();
    } catch {
      // Non-critical D1 cache update; never fail lookup response
    }
  }

  return c.json(result, 200);
});

app.post("/api/amazon/creators/search", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    keywords?: string;
    brand?: string;
    searchIndex?: string;
    minSavingPercent?: number;
    sortBy?: AmazonCreatorsSortBy;
    itemCount?: number;
    itemPage?: number;
    forceRefresh?: boolean;
  };

  const result = await searchAmazonCreatorsItems(c.env, c.env.DB, {
    keywords: typeof body.keywords === "string" ? body.keywords : "",
    brand: typeof body.brand === "string" ? body.brand : undefined,
    searchIndex: typeof body.searchIndex === "string" ? body.searchIndex : "All",
    minSavingPercent:
      typeof body.minSavingPercent === "number" ? body.minSavingPercent : undefined,
    sortBy: typeof body.sortBy === "string" ? (body.sortBy as AmazonCreatorsSortBy) : "",
    itemCount: typeof body.itemCount === "number" ? body.itemCount : 10,
    itemPage: typeof body.itemPage === "number" ? body.itemPage : 1,
    forceRefresh: Boolean(body.forceRefresh),
  });

  return c.json(result, 200);
});

app.post("/api/amazon/creators/reset-cooldown", async (c) => {
  await resetAmazonCreatorsCooldown(c.env.DB);
  const creatorsState = await getAmazonCreatorsRuntimeState(c.env.DB, c.env);
  await writeLog(c.env.DB, "info", "amazon", "已手動解除 Amazon Creators API 冷卻狀態並恢復嘗試");
  return c.json({ ok: true, creatorsState });
});

app.delete("/api/amazon/deals/:id", async (c) => {
  const id = c.req.param("id");
  const now = new Date().toISOString();
  const existing = await c.env.DB.prepare(
    `SELECT id, asin, title, fetched_date FROM amazon_deals WHERE id = ?`
  )
    .bind(id)
    .first<{ id: string; asin: string | null; title: string; fetched_date: string }>();

  if (!existing) {
    return c.json({ error: "找不到該 Amazon 優惠項目" }, 404);
  }

  const hasAsin = Boolean(existing.asin?.trim());
  const matchSql = hasAsin ? `id = ? OR (fetched_date = ? AND asin = ?)` : `id = ?`;
  const matchParams: unknown[] = hasAsin
    ? [existing.id, existing.fetched_date, existing.asin]
    : [existing.id];

  const [matchingBatch] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT id FROM amazon_deals WHERE ${matchSql}`).bind(...matchParams),
    c.env.DB.prepare(
      `UPDATE amazon_deals
       SET is_deleted = 1, deleted_at = COALESCE(deleted_at, ?)
       WHERE ${matchSql}`
    ).bind(now, ...matchParams),
  ]);

  const deletedIds = [
    ...new Set([
      existing.id,
      ...(((matchingBatch?.results as Array<{ id?: string }> | undefined) ?? [])
        .map((r) => r.id)
        .filter((v): v is string => Boolean(v))),
    ]),
  ];

  return c.json({ ok: true, deletedIds });
});

app.get("/api/amazon/deals/archived", async (c) => {
  const search = c.req.query("search")?.trim() || "";
  const limit = Math.min(60, Math.max(5, Number(c.req.query("limit") ?? 30) || 30));
  const todayDate = getVancouverDateString();

  const where: string[] = [
    "(is_deleted = 1 OR status = 'published')",
    "fetched_date = ?",
  ];
  const params: unknown[] = [todayDate];

  if (search) {
    where.push("(title LIKE ? OR COALESCE(asin, '') LIKE ? OR COALESCE(price_summary, '') LIKE ?)");
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const { results } = await c.env.DB.prepare(
    `SELECT *
     FROM amazon_deals
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE(deleted_at, fetched_at) DESC, pub_date DESC
     LIMIT ?`
  )
    .bind(...params, limit * 2)
    .all<AmazonDeal>();

  const seenKeys = new Set<string>();
  const deals: AmazonDeal[] = [];
  for (const row of results ?? []) {
    const key = row.asin?.trim().toUpperCase() || row.id;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    deals.push(row);
    if (deals.length >= limit) break;
  }

  return c.json({ deals, total: deals.length, todayDate });
});

app.post("/api/amazon/deals/:id/restore", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(
    `SELECT * FROM amazon_deals WHERE id = ?`
  )
    .bind(id)
    .first<AmazonDeal>();

  if (!existing) {
    return c.json({ error: "找不到該 Amazon 優惠項目" }, 404);
  }

  const hasAsin = Boolean(existing.asin?.trim());
  const matchSql = hasAsin ? `id = ? OR (fetched_date = ? AND UPPER(asin) = UPPER(?))` : `id = ?`;
  const matchParams: unknown[] = hasAsin
    ? [existing.id, existing.fetched_date, existing.asin]
    : [existing.id];

  const [matchingBatch] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT id FROM amazon_deals WHERE ${matchSql}`).bind(...matchParams),
    c.env.DB.prepare(
      `UPDATE amazon_deals
       SET is_deleted = 0, deleted_at = NULL, status = 'new'
       WHERE ${matchSql}`
    ).bind(...matchParams),
  ]);

  const restoredIds = [
    ...new Set([
      existing.id,
      ...(((matchingBatch?.results as Array<{ id?: string }> | undefined) ?? [])
        .map((r) => r.id)
        .filter((v): v is string => Boolean(v))),
    ]),
  ];

  const restored = await c.env.DB.prepare(`SELECT * FROM amazon_deals WHERE id = ?`)
    .bind(existing.id)
    .first<AmazonDeal>();

  await writeLog(
    c.env.DB,
    "info",
    "amazon",
    `已還原 Amazon 優惠項目以便重新生成：${existing.title.slice(0, 60)}`,
    { dealId: id, restoredCount: restoredIds.length }
  );

  return c.json({ ok: true, deal: restored ?? existing, restoredIds });
});

app.get("/api/amazon/history", async (c) => {
  const search = c.req.query("search")?.trim() || "";
  const rawSourceType = c.req.query("sourceType")?.trim() || "";
  const sourceType: "" | AmazonPublishSourceType =
    rawSourceType === "camel" || rawSourceType === "search" || rawSourceType === "manual"
      ? rawSourceType
      : "";
  const rawSortBy = c.req.query("sortBy")?.trim() || "";
  const sortBy =
    rawSortBy === "oldest" ||
    rawSortBy === "title_asc" ||
    rawSortBy === "title_desc" ||
    rawSortBy === "source"
      ? rawSortBy
      : "newest";
  const limit = Math.max(1, Math.min(100, Number(c.req.query("limit") ?? "30") || 30));
  const offset = Math.max(0, Number(c.req.query("offset") ?? "0") || 0);

  const settings = await getAllSettings(c.env.DB, c.env);
  const retentionDays = settings.amazon_history_retention_days;
  if (retentionDays > 0) {
    try {
      await pruneExpiredAmazonPublishHistory(c.env.DB, retentionDays);
    } catch {
      // Ignore if table not yet migrated
    }
  }

  const listed = await listAmazonPublishHistory(c.env.DB, {
    search,
    sourceType,
    sortBy,
    limit,
    offset,
  });
  return c.json({
    ...listed,
    limit,
    offset,
    retentionDays,
  });
});

app.get("/api/amazon/history/counts", async (c) => {
  const settings = await getAllSettings(c.env.DB, c.env);
  const retentionDays = settings.amazon_history_retention_days;
  const result = await getAmazonPublishCountsByAsin(c.env.DB, { retentionDays });
  return c.json(result);
});

app.delete("/api/amazon/history/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(
    `SELECT id, product_title FROM amazon_publish_history WHERE id = ?`
  )
    .bind(id)
    .first<{ id: string; product_title: string }>();
  if (!existing) {
    return c.json({ error: "找不到該筆 Amazon 發佈記錄" }, 404);
  }
  await c.env.DB.prepare(`DELETE FROM amazon_publish_history WHERE id = ?`).bind(id).run();
  return c.json({ ok: true, id });
});

app.post("/api/amazon/generate", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    styleReference?: string;
    productTitle?: string;
    productInfo?: string;
    paidLink?: string;
    channelId?: string | null;
    customInstruction?: string;
    dealOptions?: AmazonDealOptions;
    structuredFields?: AmazonStructuredFields;
  };

  const productTitle = body.productTitle?.trim() ?? "";
  const productInfo = body.productInfo?.trim() ?? "";
  const rawSf =
    body.structuredFields && typeof body.structuredFields === "object"
      ? body.structuredFields
      : null;
  const structuredFields: AmazonStructuredFields | undefined = rawSf
    ? {
        brand: String(rawSf.brand ?? "").trim().slice(0, 120),
        currentPrice: String(rawSf.currentPrice ?? "").trim().slice(0, 60),
        originalPrice: String(rawSf.originalPrice ?? "").trim().slice(0, 60),
        savingsAmount: String(rawSf.savingsAmount ?? "").trim().slice(0, 60),
        discountPercent: String(rawSf.discountPercent ?? "").trim().slice(0, 60),
        lowestPriceDays: String(rawSf.lowestPriceDays ?? "").trim().slice(0, 60),
        dealBadge: String(rawSf.dealBadge ?? "").trim().slice(0, 120),
        dealPercentClaimed: String(rawSf.dealPercentClaimed ?? "").trim().slice(0, 40),
        dealStartTime: String(rawSf.dealStartTime ?? "").trim().slice(0, 80),
        dealEndTime: String(rawSf.dealEndTime ?? "").trim().slice(0, 80),
        extraPromo: String(rawSf.extraPromo ?? "").trim().slice(0, 300),
      }
    : undefined;
  const hasStructuredContent = Boolean(
    structuredFields && Object.values(structuredFields).some((v) => Boolean(v))
  );
  if (!productTitle && !productInfo && !hasStructuredContent) {
    return c.json({ error: "請輸入 Amazon 產品標題、價格資訊或商品重點" }, 400);
  }

  const styleReference = (body.styleReference ?? "").slice(0, 4000);
  const paidLink = body.paidLink?.trim() ?? "";
  const dealOptions: AmazonDealOptions | undefined =
    body.dealOptions && typeof body.dealOptions === "object"
      ? {
          useCoupon: Boolean(body.dealOptions.useCoupon),
          couponSavings: String(body.dealOptions.couponSavings ?? "").trim().slice(0, 60),
          usePromoCode: Boolean(body.dealOptions.usePromoCode),
          promoCode: String(body.dealOptions.promoCode ?? "").trim().slice(0, 80),
          promoDiscount: String(body.dealOptions.promoDiscount ?? "").trim().slice(0, 60),
          useOtherPromo: Boolean(body.dealOptions.useOtherPromo),
          otherPromoText: String(body.dealOptions.otherPromoText ?? "").trim().slice(0, 240),
        }
      : undefined;

  // Persist style reference + load settings + optional channel in a single D1 batch round-trip
  const nowIso = new Date().toISOString();
  const batchStmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('amazon_style_reference', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).bind(styleReference, nowIso),
    c.env.DB.prepare(`SELECT key, value FROM system_settings`),
  ];
  if (body.channelId) {
    batchStmts.push(c.env.DB.prepare(`SELECT * FROM channels WHERE id = ?`).bind(body.channelId));
  }
  const dbBatch = await c.env.DB.batch(batchStmts);
  const preloadedSettings = parseSettingsRows(
    (dbBatch[1].results as unknown as Array<{ key: string; value: string }>) ?? [],
    c.env
  );
  const channel = body.channelId
    ? ((dbBatch[2]?.results[0] as unknown as Channel | undefined) ?? null)
    : null;

  try {
    const generated = await generateAmazonPostWithGemini(c.env.DB, c.env, {
      styleReference,
      productTitle,
      productInfo,
      paidLink,
      channel,
      customInstruction: body.customInstruction,
      dealOptions,
      structuredFields,
      preloadedSettings,
    });
    return c.json({
      ok: true,
      content: generated.content,
      model: generated.model,
    });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

// ========================
// Tab 4: Flipp Vancouver Flyers (/api/flyers) — Daily 1x sync for stores updated today
// ========================

app.get("/api/flyers", async (c) => {
  const search = c.req.query("search")?.trim() || "";
  const sort = c.req.query("sort")?.trim() || "merchant_asc";
  const limit = Math.min(100, Math.max(5, Number(c.req.query("limit") ?? 20) || 20));
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);

  const todayDate = getVancouverDateString();

  // Check if today's once-daily sync, ongoing backfill & upcoming backfill have completed
  const syncMetaRows = await c.env.DB.prepare(
    `SELECT key, value FROM system_settings WHERE key IN ('flipp_last_sync_date', 'flipp_last_synced_at', ?, ?)`
  )
    .bind(FLIPP_ONGOING_SEEDED_KEY, FLIPP_UPCOMING_SEEDED_KEY)
    .all<{ key: string; value: string }>();

  const syncMap = new Map(syncMetaRows.results.map((r) => [r.key, r.value]));
  let lastSyncDate = syncMap.get("flipp_last_sync_date") ?? null;
  let lastSyncedAt = syncMap.get("flipp_last_synced_at") ?? null;
  const ongoingSeeded = syncMap.get(FLIPP_ONGOING_SEEDED_KEY) === "1";
  const upcomingSeeded = syncMap.get(FLIPP_UPCOMING_SEEDED_KEY) === "1";

  if (lastSyncDate !== todayDate || !ongoingSeeded || !upcomingSeeded) {
    try {
      const synced = await syncFlippFlyers(c.env.DB, {
        manual: false,
        includeOngoing: !ongoingSeeded,
      });
      lastSyncDate = synced.todayDate;
      lastSyncedAt = synced.syncedAt;
    } catch (err) {
      await writeLog(
        c.env.DB,
        "warn",
        "crawler",
        `自動同步 Flipp 溫哥華傳單失敗：${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  let orderBySql = "merchant ASC, name ASC";
  let ongoingOrderBySql = "valid_from DESC, merchant ASC, name ASC";
  let upcomingOrderBySql = "valid_from ASC, merchant ASC, name ASC";
  switch (sort) {
    case "merchant_desc":
      orderBySql = "merchant DESC, name DESC";
      ongoingOrderBySql = "merchant DESC, name DESC";
      upcomingOrderBySql = "merchant DESC, name DESC";
      break;
    case "end_asc":
      orderBySql = "valid_to ASC, merchant ASC, name ASC";
      ongoingOrderBySql = "valid_to ASC, merchant ASC, name ASC";
      upcomingOrderBySql = "valid_to ASC, merchant ASC, name ASC";
      break;
    case "end_desc":
      orderBySql = "valid_to DESC, merchant ASC, name ASC";
      ongoingOrderBySql = "valid_to DESC, merchant ASC, name ASC";
      upcomingOrderBySql = "valid_to DESC, merchant ASC, name ASC";
      break;
    case "start_desc":
      orderBySql = "valid_from DESC, merchant ASC, name ASC";
      ongoingOrderBySql = "valid_from DESC, merchant ASC, name ASC";
      upcomingOrderBySql = "valid_from DESC, merchant ASC, name ASC";
      break;
    case "start_asc":
      orderBySql = "valid_from ASC, merchant ASC, name ASC";
      ongoingOrderBySql = "valid_from ASC, merchant ASC, name ASC";
      upcomingOrderBySql = "valid_from ASC, merchant ASC, name ASC";
      break;
    case "merchant_asc":
    default:
      orderBySql = "merchant ASC, name ASC";
      ongoingOrderBySql = "merchant ASC, name ASC";
      upcomingOrderBySql = "merchant ASC, name ASC";
      break;
  }

  const commonWhere: string[] = ["is_deleted = 0", "status != 'published'", "valid_to >= ?"];
  const commonParams: unknown[] = [todayDate];

  if (search) {
    commonWhere.push("(merchant LIKE ? OR name LIKE ?)");
    const pattern = `%${search}%`;
    commonParams.push(pattern, pattern);
  }

  const commonSql = commonWhere.join(" AND ");
  const cols = `id, flipp_id, merchant, merchant_logo, name, categories_json,
                valid_from, valid_to, thumbnail_url, flyer_url, items_summary,
                status, is_deleted, fetched_at, updated_at`;

  const [todayCountBatch, todayListBatch, ongoingListBatch, upcomingListBatch] =
    await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT COUNT(*) AS total FROM flipp_flyers WHERE ${commonSql} AND valid_from = ?`
      ).bind(...commonParams, todayDate),
      c.env.DB.prepare(
        `SELECT ${cols}
         FROM flipp_flyers
         WHERE ${commonSql} AND valid_from = ?
         ORDER BY ${orderBySql}
         LIMIT ? OFFSET ?`
      ).bind(...commonParams, todayDate, limit, offset),
      c.env.DB.prepare(
        `SELECT ${cols}
         FROM flipp_flyers
         WHERE ${commonSql} AND valid_from < ?
         ORDER BY ${ongoingOrderBySql}
         LIMIT 200`
      ).bind(...commonParams, todayDate),
      c.env.DB.prepare(
        `SELECT ${cols}
         FROM flipp_flyers
         WHERE ${commonSql} AND valid_from > ?
         ORDER BY ${upcomingOrderBySql}
         LIMIT 200`
      ).bind(...commonParams, todayDate),
    ]);

  const total = Number(
    (todayCountBatch.results[0] as { total?: number } | undefined)?.total ?? 0
  );
  const flyers = ((todayListBatch.results as unknown as FlippFlyerRow[]) ?? []).map(mapFlippFlyerRow);
  const ongoingFlyers = ((ongoingListBatch.results as unknown as FlippFlyerRow[]) ?? []).map(
    mapFlippFlyerRow
  );
  const upcomingFlyers = ((upcomingListBatch.results as unknown as FlippFlyerRow[]) ?? []).map(
    mapFlippFlyerRow
  );

  return c.json({
    flyers,
    ongoingFlyers,
    upcomingFlyers,
    total,
    lastSyncedAt,
    todayDate,
    limit,
    offset,
  });
});

app.post("/api/flyers/sync", async (c) => {
  try {
    const result = await syncFlippFlyers(c.env.DB, { manual: true });
    return c.json({ ok: true, ...result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await writeLog(c.env.DB, "error", "crawler", `手動同步 Flipp 傳單失敗：${msg}`);
    return c.json({ ok: false, error: msg }, 400);
  }
});

app.get("/api/flyers/:id/items", async (c) => {
  const id = c.req.param("id");
  const forceRefresh = c.req.query("refresh") === "1";

  const flyerRow = await c.env.DB.prepare(
    `SELECT * FROM flipp_flyers WHERE id = ? AND is_deleted = 0`
  )
    .bind(id)
    .first<FlippFlyerRow>();

  if (!flyerRow) {
    return c.json({ error: "找不到指定的傳單項目" }, 404);
  }

  if (!forceRefresh && flyerRow.items_json) {
    try {
      const parsed = JSON.parse(flyerRow.items_json);
      if (
        Array.isArray(parsed) &&
        (parsed.length === 0 ||
          parsed.some(
            (i: Record<string, unknown>) =>
              "priceNum" in i || "discountPct" in i || "pageLeft" in i
          ))
      ) {
        return c.json({
          ok: true,
          flyer: mapFlippFlyerRow(flyerRow),
          items: parsed as FlippFlyerItem[],
          cached: true,
        });
      }
    } catch {
      // Fall through to live fetch
    }
  }

  const items = await fetchFlippFlyerItems(flyerRow.flipp_id);
  if (items.length > 0) {
    try {
      await c.env.DB.prepare(
        `UPDATE flipp_flyers SET items_json = ?, updated_at = ? WHERE id = ?`
      )
        .bind(JSON.stringify(items), new Date().toISOString(), flyerRow.id)
        .run();
    } catch {
      // Non-fatal cache write
    }
  }

  return c.json({
    ok: true,
    flyer: mapFlippFlyerRow(flyerRow),
    items,
    cached: false,
  });
});

app.delete("/api/flyers/:id", async (c) => {
  const id = c.req.param("id");
  const now = new Date().toISOString();
  const existing = await c.env.DB.prepare(
    `SELECT id, merchant, name FROM flipp_flyers WHERE id = ?`
  )
    .bind(id)
    .first<{ id: string; merchant: string; name: string }>();

  if (!existing) {
    return c.json({ error: "找不到該傳單項目" }, 404);
  }

  await c.env.DB.prepare(
    `UPDATE flipp_flyers
     SET is_deleted = 1, deleted_at = COALESCE(deleted_at, ?), updated_at = ?
     WHERE id = ?`
  )
    .bind(now, now, id)
    .run();

  await writeLog(
    c.env.DB,
    "info",
    "crawler",
    `已移除 Flipp 傳單並防重複：${existing.merchant} - ${existing.name}`,
    { flyerId: id }
  );

  return c.json({ ok: true, deletedId: id });
});

app.get("/api/flyers/archived", async (c) => {
  const search = c.req.query("search")?.trim() || "";
  const limit = Math.min(60, Math.max(5, Number(c.req.query("limit") ?? 30) || 30));
  const todayDate = getVancouverDateString();
  const cutoffIso = getVancouverRetentionCutoffIso(1);

  const where: string[] = [
    "(is_deleted = 1 OR status = 'published')",
    "valid_to >= ?",
    "COALESCE(deleted_at, updated_at, fetched_at) >= ?",
  ];
  const params: unknown[] = [todayDate, cutoffIso];

  if (search) {
    where.push("(merchant LIKE ? OR name LIKE ?)");
    const pattern = `%${search}%`;
    params.push(pattern, pattern);
  }

  const { results } = await c.env.DB.prepare(
    `SELECT *
     FROM flipp_flyers
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE(deleted_at, updated_at) DESC
     LIMIT ?`
  )
    .bind(...params, limit)
    .all<Parameters<typeof mapFlippFlyerRow>[0]>();

  const flyers = (results ?? []).map((row) => mapFlippFlyerRow(row));
  return c.json({ flyers, total: flyers.length, todayDate });
});

app.post("/api/flyers/:id/restore", async (c) => {
  const id = c.req.param("id");
  const now = new Date().toISOString();
  const existing = await c.env.DB.prepare(`SELECT * FROM flipp_flyers WHERE id = ?`)
    .bind(id)
    .first<Parameters<typeof mapFlippFlyerRow>[0]>();

  if (!existing) {
    return c.json({ error: "找不到該傳單項目" }, 404);
  }

  await c.env.DB.prepare(
    `UPDATE flipp_flyers
     SET is_deleted = 0, deleted_at = NULL, status = 'new', updated_at = ?
     WHERE id = ?`
  )
    .bind(now, id)
    .run();

  const restored = await c.env.DB.prepare(`SELECT * FROM flipp_flyers WHERE id = ?`)
    .bind(id)
    .first<Parameters<typeof mapFlippFlyerRow>[0]>();

  const flyer = mapFlippFlyerRow(restored ?? existing);
  await writeLog(
    c.env.DB,
    "info",
    "crawler",
    `已還原 Flipp 傳單以便重新生成：${flyer.merchant} - ${flyer.name}`,
    { flyerId: id }
  );

  return c.json({ ok: true, flyer });
});

app.post("/api/flyers/:id/generate", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as {
    merchant?: string;
    period?: string;
    includePerPoundNote?: boolean;
    selectedItems?: Array<{
      name?: string;
      priceDisplay?: string;
      saleStory?: string | null;
    }>;
    includeSourceUrl?: boolean;
    sourceUrl?: string;
  };

  const dbBatchRes = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT * FROM flipp_flyers WHERE id = ? AND is_deleted = 0`).bind(id),
    c.env.DB.prepare(`SELECT key, value FROM system_settings`),
    c.env.DB.prepare(`SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC`),
  ]);

  const flyerRow =
    (dbBatchRes[0].results[0] as unknown as FlippFlyerRow | undefined) ?? null;
  if (!flyerRow) {
    return c.json({ error: "找不到指定的傳單項目" }, 404);
  }

  const flyer = mapFlippFlyerRow(flyerRow);
  const preloadedSettings = parseSettingsRows(
    (dbBatchRes[1].results as unknown as Array<{ key: string; value: string }>) ?? [],
    c.env
  );

  const allChannels = (dbBatchRes[2].results as unknown as Channel[]) ?? [];
  const channel =
    allChannels.find(
      (ch) =>
        ch.slug.toLowerCase() === "shopping" ||
        ch.slug.toLowerCase().includes("deal") ||
        ch.name.includes("購物") ||
        ch.name.includes("優惠")
    ) ??
    allChannels[0] ??
    null;

  const merchant = (body.merchant ?? flyer.merchant).trim() || flyer.merchant;
  const defaultPeriod = flyer.valid_from
    ? `${flyer.valid_from} 至 ${flyer.valid_to || flyer.valid_from}`
    : flyer.valid_to
      ? `${flyer.valid_to} 至 ${flyer.valid_to}`
      : "";
  const period = (body.period ?? defaultPeriod).trim() || defaultPeriod;
  const sourceUrl = (body.sourceUrl ?? flyer.flyer_url).trim();
  const includeSourceUrl = Boolean((body.includeSourceUrl ?? true) && sourceUrl);

  const selectedItems = Array.isArray(body.selectedItems)
    ? body.selectedItems
        .map((item) => ({
          name: String(item?.name ?? "").trim(),
          priceDisplay: String(item?.priceDisplay ?? "").trim(),
          saleStory: item?.saleStory ? String(item.saleStory).trim() : null,
        }))
        .filter((item) => item.name.length > 0)
        .slice(0, 30)
    : [];

  try {
    const generated = await generateFlyerPostWithGemini(c.env.DB, c.env, {
      flyerId: flyer.id,
      merchant,
      flyerName: flyer.name,
      period,
      includePerPoundNote: Boolean(body.includePerPoundNote),
      selectedItems,
      channel,
      includeSourceUrl,
      sourceUrl,
      preloadedSettings,
    });

    return c.json({
      ok: true,
      content: generated.content,
      channelId: channel?.id ?? null,
      model: generated.model,
    });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

// Direct publish to Threads (no approval step; supports TEXT, single IMAGE, and 2-20 IMAGE CAROUSEL)
app.post("/api/posts/publish", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    content?: string;
    channel_id?: string | null;
    approval_id?: string | null;
    feed_item_id?: string | null;
    flipp_flyer_id?: string | null;
    amazon_deal_id?: string | null;
    amazon_publish?: {
      source_type?: AmazonPublishSourceType;
      product_title?: string | null;
      product_url?: string | null;
      asin?: string | null;
    } | null;
    media_type?: "TEXT" | "IMAGE";
    image_url?: string | null;
    image_urls?: string[] | null;
    link_attachment?: string | null;
    topic_tag?: string | null;
    source_url?: string | null;
    include_source_url?: boolean;
    link_in_first_reply?: boolean;
    source_url_prefix?: string | null;
    thread_replies?: string[] | null;
  } | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }

  const rawBody = body.content?.trim() ?? "";
  if (!rawBody) {
    return c.json({ error: "帖文內容不能為空" }, 400);
  }

  const rawReplies = Array.isArray(body.thread_replies) ? body.thread_replies : [];
  const trimmedCustomReplies = rawReplies
    .map((r) => String(r ?? "").trim())
    .filter(Boolean)
    .slice(0, 5);
  for (let i = 0; i < trimmedCustomReplies.length; i++) {
    if (trimmedCustomReplies[i].length > 500) {
      return c.json(
        { error: `第 ${i + 2} 則串文長度為 ${trimmedCustomReplies[i].length} 字元，不可超過 500 字元` },
        400
      );
    }
  }

  const { results: allChannels } = await c.env.DB.prepare(
    `SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC`
  ).all<Channel>();
  const channel = body.channel_id
    ? allChannels.find((ch) => ch.id === body.channel_id) ?? null
    : null;

  const trimmedSourceUrl = body.source_url?.trim() || null;
  const useFirstReplyLink = Boolean(body.link_in_first_reply && trimmedSourceUrl);
  const appendLinkToMainBody = Boolean(body.include_source_url && trimmedSourceUrl && !useFirstReplyLink);

  const finalText = buildFinalThreadsContent({
    body: rawBody,
    channelName: channel?.name ?? null,
    includeSourceUrl: appendLinkToMainBody,
    sourceUrl: trimmedSourceUrl,
    sourceUrlPrefix: body.source_url_prefix ?? null,
  });

  // Always align stored channel_id with the actual leading 【XX台】 prefix in finalText
  const effectiveChannelId =
    detectChannelIdFromText(finalText, allChannels) ?? channel?.id ?? null;
  const effectiveChannel =
    (effectiveChannelId ? allChannels.find((ch) => ch.id === effectiveChannelId) : null) ??
    channel;

  if (finalText.length > 500) {
    return c.json({ error: `最終帖文長度為 ${finalText.length} 字元，不可超過 500 字元` }, 400);
  }

  const replyPayloads = buildThreadReplyPayloads({
    threadReplies: trimmedCustomReplies,
    linkInFirstReply: useFirstReplyLink,
    sourceUrl: trimmedSourceUrl,
    sourceUrlPrefix: body.source_url_prefix ?? null,
  });

  const rawImageList =
    Array.isArray(body.image_urls) && body.image_urls.length > 0
      ? body.image_urls
      : body.image_url?.trim()
        ? [body.image_url.trim()]
        : [];
  const cleanImageUrls =
    body.media_type === "IMAGE"
      ? [...new Set(rawImageList.map((u) => String(u ?? "").trim()).filter((u) => /^https?:\/\//i.test(u)))].slice(
          0,
          20
        )
      : [];

  const mediaType: "TEXT" | "IMAGE" = cleanImageUrls.length > 0 ? "IMAGE" : "TEXT";
  const linkAttachment =
    mediaType === "TEXT" && !useFirstReplyLink && body.link_attachment?.trim()
      ? body.link_attachment.trim()
      : null;
  const topicTag = body.topic_tag?.trim() || DEFAULT_TOPIC_TAG;
  const managedR2Keys =
    mediaType === "IMAGE"
      ? cleanImageUrls
          .map((u) => extractManagedR2KeyFromUrl(u, c.env.R2_PUBLIC_BASE_URL))
          .filter((k): k is string => Boolean(k))
      : [];

  try {
    const chainResult = await publishThreadChainToThreads(c.env.DB, c.env, {
      text: finalText,
      mediaType,
      imageUrls: cleanImageUrls,
      linkAttachment,
      topicTag,
      replies: replyPayloads,
    });
    const published = chainResult.root;

    // Clean up ALL temporary R2 uploads immediately after Meta finishes publishing
    let cleanedTempCount = 0;
    if (managedR2Keys.length > 0) {
      const results = await Promise.allSettled(
        managedR2Keys.map((key) => deleteManagedR2Image(c.env, key))
      );
      for (const r of results) {
        if (r.status === "fulfilled" && r.value) cleanedTempCount++;
      }
    }

    const firstExternalImage =
      cleanImageUrls.find((u) => !extractManagedR2KeyFromUrl(u, c.env.R2_PUBLIC_BASE_URL)) ?? null;
    const persistedImageUrl =
      mediaType === "IMAGE" ? published.mediaUrl || firstExternalImage : null;

    const postId = `th_${published.threadsPostId}`;
    const now = new Date().toISOString();
    const requestedApprovalId = body.approval_id?.trim() || null;
    const requestedFeedItemId = body.feed_item_id?.trim() || null;
    const requestedFlyerId = body.flipp_flyer_id?.trim() || null;
    const requestedAmazonDealId = body.amazon_deal_id?.trim() || null;

    // Resolve the exact feed_item (guarding against FK failure if it was pruned while composing)
    // AND match any sibling duplicate feed_items (by dedupe_hash, title_fingerprint, external_id, or source_url)
    // so publishing ALWAYS hides every matching entry in「資訊」and preserves dedupe tombstones.
    let validFeedItemId: string | null = null;
    const matchedFeedIds = new Set<string>();

    if (requestedFeedItemId) {
      const targetItem = await c.env.DB.prepare(
        `SELECT id, source_id, external_id, dedupe_hash, title_fingerprint,
                is_event, title, summary, metadata_json, event_start_date, event_end_date,
                published_at, fetched_at
         FROM feed_items
         WHERE id = ?`
      )
        .bind(requestedFeedItemId)
        .first<{
          id: string;
          source_id: string;
          external_id: string | null;
          dedupe_hash: string;
          title_fingerprint: string;
          is_event: number;
          title: string;
          summary: string;
          metadata_json: string;
          event_start_date: string | null;
          event_end_date: string | null;
          published_at: string | null;
          fetched_at: string | null;
        }>();

      if (targetItem) {
        validFeedItemId = targetItem.id;
        matchedFeedIds.add(targetItem.id);
        const extId = targetItem.external_id?.trim() || "";
        const siblingSql = extId
          ? `SELECT id FROM feed_items
             WHERE id = ? OR dedupe_hash = ? OR title_fingerprint = ? OR (source_id = ? AND external_id = ?)`
          : `SELECT id FROM feed_items
             WHERE id = ? OR dedupe_hash = ? OR title_fingerprint = ?`;
        const siblingParams: unknown[] = extId
          ? [targetItem.id, targetItem.dedupe_hash, targetItem.title_fingerprint, targetItem.source_id, extId]
          : [targetItem.id, targetItem.dedupe_hash, targetItem.title_fingerprint];
        const isTargetEvent = Boolean(
          targetItem.is_event === 1 ||
            (EVENT_SOURCE_IDS as readonly string[]).includes(targetItem.source_id)
        );
        const [{ results: siblings }, crossEventSiblings] = await Promise.all([
          c.env.DB.prepare(siblingSql).bind(...siblingParams).all<{ id: string }>(),
          isTargetEvent
            ? findCrossSourceEventSiblingsInDb(c.env.DB, targetItem)
            : Promise.resolve([]),
        ]);
        for (const row of siblings) {
          if (row.id) matchedFeedIds.add(row.id);
        }
        for (const row of crossEventSiblings) {
          if (row.id) matchedFeedIds.add(row.id);
        }
      }
    }

    if (trimmedSourceUrl && /^https?:\/\//i.test(trimmedSourceUrl)) {
      const urlKeys = await computeDedupeKeys(trimmedSourceUrl, "");
      const { results: urlMatches } = await c.env.DB.prepare(
        `SELECT id FROM feed_items
         WHERE dedupe_hash = ? OR url = ? OR affiliate_url = ?`
      )
        .bind(urlKeys.dedupeHash, urlKeys.canonicalUrl, trimmedSourceUrl)
        .all<{ id: string }>();
      for (const row of urlMatches) {
        if (row.id) matchedFeedIds.add(row.id);
      }
    }

    const publishedFeedItemIds = [...matchedFeedIds];
    const matchedFlyerIds = new Set<string>();
    if (requestedFlyerId) {
      matchedFlyerIds.add(requestedFlyerId);
    }
    if (trimmedSourceUrl && /flipp\.com\/.*\/flyer\//i.test(trimmedSourceUrl)) {
      const { results: flyerMatches } = await c.env.DB.prepare(
        `SELECT id FROM flipp_flyers WHERE flyer_url = ?`
      )
        .bind(trimmedSourceUrl)
        .all<{ id: string }>();
      for (const row of flyerMatches) {
        if (row.id) matchedFlyerIds.add(row.id);
      }
    }
    const publishedFlyerIds = [...matchedFlyerIds];

    const matchedAmazonDealIds = new Set<string>();
    const amazonAsinHints = new Set<string>();
    if (requestedAmazonDealId) {
      const targetDeal = await c.env.DB.prepare(
        `SELECT id, asin, fetched_date FROM amazon_deals WHERE id = ?`
      )
        .bind(requestedAmazonDealId)
        .first<{ id: string; asin: string | null; fetched_date: string }>();
      if (targetDeal) {
        matchedAmazonDealIds.add(targetDeal.id);
        if (targetDeal.asin) amazonAsinHints.add(targetDeal.asin.toUpperCase());
      } else {
        matchedAmazonDealIds.add(requestedAmazonDealId);
      }
    }
    if (trimmedSourceUrl) {
      const asinMatch = trimmedSourceUrl.match(/\/(?:dp|gp\/product|product)\/([A-Z0-9]{10})/i);
      if (asinMatch?.[1]) {
        amazonAsinHints.add(asinMatch[1].toUpperCase());
      }
    }
    if (amazonAsinHints.size > 0) {
      const asinList = [...amazonAsinHints];
      const asinPlaceholders = asinList.map(() => "?").join(",");
      const { results: dealMatches } = await c.env.DB.prepare(
        `SELECT id FROM amazon_deals WHERE fetched_date = ? AND UPPER(asin) IN (${asinPlaceholders})`
      )
        .bind(getVancouverDateString(), ...asinList)
        .all<{ id: string }>();
      for (const row of dealMatches) {
        if (row.id) matchedAmazonDealIds.add(row.id);
      }
    }
    const publishedAmazonDealIds = [...matchedAmazonDealIds];

    // Resolve any pending approval_queue entries linked to this published post
    const matchedApprovalIds = new Set<string>();
    if (requestedApprovalId) {
      matchedApprovalIds.add(requestedApprovalId);
    }
    if (publishedFeedItemIds.length > 0) {
      const aprPlaceholders = publishedFeedItemIds.map(() => "?").join(",");
      const { results: aprRows } = await c.env.DB.prepare(
        `SELECT id FROM approval_queue WHERE status = 'pending' AND feed_item_id IN (${aprPlaceholders})`
      )
        .bind(...publishedFeedItemIds)
        .all<{ id: string }>();
      for (const row of aprRows) {
        if (row.id) matchedApprovalIds.add(row.id);
      }
    }
    const publishedApprovalIds = [...matchedApprovalIds];

    const batch: D1PreparedStatement[] = [
      c.env.DB.prepare(
        `INSERT INTO posts (
          id, feed_item_id, channel_id, style_id, content, media_type, image_url,
          topic_tag, source_url, status, threads_container_id, threads_post_id,
          threads_permalink, published_at, created_at, updated_at
        ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?, ?, ?)
        ON CONFLICT(threads_post_id) WHERE threads_post_id IS NOT NULL DO UPDATE SET
          content = excluded.content,
          channel_id = COALESCE(excluded.channel_id, posts.channel_id),
          media_type = excluded.media_type,
          image_url = excluded.image_url,
          topic_tag = excluded.topic_tag,
          threads_permalink = excluded.threads_permalink,
          updated_at = excluded.updated_at`
      ).bind(
        postId,
        validFeedItemId,
        effectiveChannelId,
        finalText,
        mediaType,
        persistedImageUrl,
        topicTag,
        trimmedSourceUrl,
        published.containerId,
        published.threadsPostId,
        published.permalink,
        now,
        now,
        now
      ),
    ];

    if (publishedFeedItemIds.length > 0) {
      const placeholders = publishedFeedItemIds.map(() => "?").join(",");
      batch.push(
        c.env.DB.prepare(
          `UPDATE feed_items
           SET status = 'published', deleted_at = COALESCE(deleted_at, ?)
           WHERE id IN (${placeholders})`
        ).bind(now, ...publishedFeedItemIds)
      );
    }

    if (publishedFlyerIds.length > 0) {
      const flyerPlaceholders = publishedFlyerIds.map(() => "?").join(",");
      batch.push(
        c.env.DB.prepare(
          `UPDATE flipp_flyers
           SET status = 'published', deleted_at = COALESCE(deleted_at, ?), updated_at = ?
           WHERE id IN (${flyerPlaceholders})`
        ).bind(now, now, ...publishedFlyerIds)
      );
    }

    if (publishedAmazonDealIds.length > 0) {
      const dealPlaceholders = publishedAmazonDealIds.map(() => "?").join(",");
      batch.push(
        c.env.DB.prepare(
          `UPDATE amazon_deals
           SET status = 'published', deleted_at = COALESCE(deleted_at, ?)
           WHERE id IN (${dealPlaceholders})`
        ).bind(now, ...publishedAmazonDealIds)
      );
    }

    if (publishedApprovalIds.length > 0) {
      const aprPlaceholders = publishedApprovalIds.map(() => "?").join(",");
      batch.push(
        c.env.DB.prepare(
          `UPDATE approval_queue
           SET status = 'published', resolved_at = COALESCE(resolved_at, ?), updated_at = ?
           WHERE id IN (${aprPlaceholders})`
        ).bind(now, now, ...publishedApprovalIds)
      );
    }

    await c.env.DB.batch(batch);

    // Record published Amazon item (from Camel, Official Search, or Manual New) into amazon_publish_history
    const amazonPublishMeta =
      body.amazon_publish && typeof body.amazon_publish === "object" ? body.amazon_publish : null;
    if (amazonPublishMeta || requestedAmazonDealId) {
      try {
        const rawSource = amazonPublishMeta?.source_type;
        const sourceType: AmazonPublishSourceType =
          rawSource === "camel" || rawSource === "search" || rawSource === "manual"
            ? rawSource
            : requestedAmazonDealId
              ? "camel"
              : "manual";
        const firstAsin =
          amazonPublishMeta?.asin?.trim()?.toUpperCase() ||
          [...amazonAsinHints][0] ||
          null;
        const productTitle =
          amazonPublishMeta?.product_title?.trim().slice(0, 300) ||
          rawBody
            .split("\n")
            .map((line) => line.trim())
            .find(Boolean)
            ?.slice(0, 200) ||
          "Amazon 商品";
        const productUrl =
          amazonPublishMeta?.product_url?.trim() ||
          trimmedSourceUrl ||
          (firstAsin ? `https://www.amazon.ca/dp/${firstAsin}` : null);
        const historyId = `amzh_${crypto.randomUUID()}`;
        await c.env.DB.prepare(
          `INSERT INTO amazon_publish_history (
            id, source_type, asin, product_title, product_url,
            threads_post_id, threads_permalink, post_id, published_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            historyId,
            sourceType,
            firstAsin,
            productTitle,
            productUrl,
            published.threadsPostId,
            published.permalink,
            postId,
            now,
            now
          )
          .run();
      } catch (histErr) {
        console.error(
          JSON.stringify({
            message: "amazon_publish_history insert failed",
            error: histErr instanceof Error ? histErr.message : String(histErr),
          })
        );
      }
    }

    const publishedRepliesCount = chainResult.replyIds.length;
    const replySummaryNote =
      publishedRepliesCount > 0
        ? chainResult.linkReplyPublished && trimmedCustomReplies.length === 0
          ? "（首則留言已附連結）"
          : `（連發串文 +${publishedRepliesCount} 則${chainResult.linkReplyPublished ? "，含首則連結" : ""}）`
        : "";
    const replyErrNote =
      chainResult.replyErrors.length > 0
        ? `；部分續篇發佈失敗（${chainResult.replyErrors.length} 則）`
        : "";

    await writeLog(
      c.env.DB,
      chainResult.replyErrors.length > 0 ? "warn" : "success",
      "threads",
      `帖文已直接發佈至 Threads (${published.threadsPostId})${
        published.imageCount >= 2 ? `（多圖輪播 ${published.imageCount} 張）` : ""
      }${replySummaryNote}${replyErrNote}${cleanedTempCount > 0 ? `，並已自動清理 ${cleanedTempCount} 張暫存圖` : ""}`,
      {
        postId,
        threadsPostId: published.threadsPostId,
        permalink: published.permalink,
        channel: effectiveChannel?.name ?? null,
        imageCount: published.imageCount,
        publishedRepliesCount,
        replyIds: chainResult.replyIds,
        replyErrors: chainResult.replyErrors,
        linkReplyPublished: chainResult.linkReplyPublished,
        cleanedTempCount,
        publishedFeedItemIds,
        publishedAmazonDealIds,
      }
    );

    const saved = await c.env.DB.prepare(
      `SELECT p.*, ch.name AS channel_name, ch.icon AS channel_icon, ch.color AS channel_color
       FROM posts p
       LEFT JOIN channels ch ON ch.id = p.channel_id
       WHERE p.threads_post_id = ?`
    )
      .bind(published.threadsPostId)
      .first<Post>();

    return c.json(
      {
        ok: true,
        post: saved,
        publishedFeedItemIds,
        publishedFlyerIds,
        publishedAmazonDealIds,
        publishedApprovalIds,
        publishedRepliesCount,
        replyIds: chainResult.replyIds,
        replyErrors: chainResult.replyErrors,
        linkReplyPublished: chainResult.linkReplyPublished,
      },
      201
    );
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await writeLog(c.env.DB, "error", "threads", `發佈帖文至 Threads 失敗：${errMsg}`);
    return c.json({ ok: false, error: errMsg }, 400);
  }
});

// ========================
// Tab 4: Account & Channel Analytics (/api/analytics)
// ========================

app.get("/api/analytics", async (c) => {
  const todayStr = getVancouverDateString();
  const [ty, tm, td] = todayStr.split("-").map(Number);
  const defaultFrom = new Date(Date.UTC(ty, tm - 1, td - 29, 12, 0, 0)).toISOString().slice(0, 10);

  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  const rawFrom = c.req.query("from")?.trim() || defaultFrom;
  const rawTo = c.req.query("to")?.trim() || todayStr;
  const fromDate = dateRe.test(rawFrom) ? rawFrom : defaultFrom;
  const toDate = dateRe.test(rawTo) ? rawTo : todayStr;
  const safeFrom = fromDate <= toDate ? fromDate : toDate;
  const safeTo = toDate >= fromDate ? toDate : fromDate;
  const forceRefresh = c.req.query("force") === "1";

  const [byChannelRes, snapshotsRes, latestFollowersRow, insightsRes] = await Promise.all([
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
      `SELECT snapshot_date, followers_count, views, likes, replies, reposts, quotes, synced_at
       FROM account_insights_snapshots
       WHERE snapshot_date >= ? AND snapshot_date <= ?
       ORDER BY snapshot_date ASC`
    )
      .bind(safeFrom, safeTo)
      .all<AnalyticsSummary["snapshots"][number] & { synced_at: string }>(),
    c.env.DB.prepare(
      `SELECT followers_count FROM account_insights_snapshots
       WHERE followers_count > 0
       ORDER BY snapshot_date DESC
       LIMIT 1`
    ).first<{ followers_count: number }>(),
    fetchThreadsAccountInsightsRange(c.env.DB, c.env, safeFrom, safeTo, {
      force: forceRefresh,
    }).catch(() => null),
  ]);

  // Merge stored daily snapshots with daily views from cache/Meta for [safeFrom, safeTo]
  const snapByDate = new Map<string, AnalyticsSummary["snapshots"][number]>();
  for (const row of snapshotsRes.results) {
    snapByDate.set(row.snapshot_date, {
      snapshot_date: row.snapshot_date,
      followers_count: Number(row.followers_count) || 0,
      views: Number(row.views) || 0,
      likes: Number(row.likes) || 0,
      replies: Number(row.replies) || 0,
      reposts: Number(row.reposts) || 0,
      quotes: Number(row.quotes) || 0,
    });
  }
  if (insightsRes?.ok) {
    for (const [d, v] of insightsRes.dailyViews.entries()) {
      if (d < safeFrom || d > safeTo) continue;
      const existing = snapByDate.get(d);
      if (existing) {
        existing.views = v;
      } else {
        snapByDate.set(d, {
          snapshot_date: d,
          followers_count: d === todayStr ? insightsRes.followersCount : 0,
          views: v,
          likes: 0,
          replies: 0,
          reposts: 0,
          quotes: 0,
        });
      }
    }
  }

  const mergedSnapshots = [...snapByDate.values()].sort((a, b) =>
    a.snapshot_date.localeCompare(b.snapshot_date)
  );
  const latestSnapRow = snapshotsRes.results[snapshotsRes.results.length - 1];

  const acctFollowers = insightsRes?.followersCount
    ? insightsRes.followersCount
    : Number(latestSnapRow?.followers_count || latestFollowersRow?.followers_count || 0);
  const acctViews = insightsRes?.ok
    ? insightsRes.views
    : mergedSnapshots.reduce((s, r) => s + r.views, 0);
  const acctLikes = insightsRes?.ok
    ? insightsRes.likes
    : mergedSnapshots.reduce((s, r) => s + r.likes, 0);
  const acctReplies = insightsRes?.ok
    ? insightsRes.replies
    : mergedSnapshots.reduce((s, r) => s + r.replies, 0);
  const acctReposts = insightsRes?.ok
    ? insightsRes.reposts
    : mergedSnapshots.reduce((s, r) => s + r.reposts, 0);
  const acctQuotes = insightsRes?.ok
    ? insightsRes.quotes
    : mergedSnapshots.reduce((s, r) => s + r.quotes, 0);
  const acctEngagementRate =
    acctViews > 0
      ? Number((((acctLikes + acctReplies + acctReposts + acctQuotes) / acctViews) * 100).toFixed(2))
      : 0;

  const daysCount = Math.max(
    1,
    Math.round((Date.parse(safeTo) - Date.parse(safeFrom)) / 86_400_000) + 1
  );

  const summary: AnalyticsSummary = {
    range: {
      from: safeFrom,
      to: safeTo,
      days: daysCount,
      liveFetched: Boolean(insightsRes?.ok && !insightsRes.fromCache),
      fromCache: Boolean(insightsRes?.fromCache),
      backoffUntil: insightsRes?.backoffUntil ?? null,
    },
    account: {
      followersCount: acctFollowers,
      views: acctViews,
      likes: acctLikes,
      replies: acctReplies,
      reposts: acctReposts,
      quotes: acctQuotes,
      engagementRate: acctEngagementRate,
      syncedAt: insightsRes?.fetchedAt ?? latestSnapRow?.synced_at ?? null,
    },
    byChannel: byChannelRes.results,
    snapshots: mergedSnapshots,
    errors: insightsRes?.errors?.length ? insightsRes.errors : undefined,
  };

  return c.json(summary);
});

app.post("/api/analytics/sync", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    limit?: number;
    from?: string;
    to?: string;
  };
  let syncLimit: number | undefined;
  if (typeof body.limit === "number" && Number.isFinite(body.limit)) {
    syncLimit = Math.max(10, Math.min(100, Math.floor(body.limit)));
    await upsertSetting(c.env.DB, "threads_sync_limit", String(syncLimit));
  }
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  const fromDate = body.from && dateRe.test(body.from.trim()) ? body.from.trim() : undefined;
  const toDate = body.to && dateRe.test(body.to.trim()) ? body.to.trim() : undefined;

  try {
    const res = await syncThreadsAnalytics(c.env.DB, c.env, {
      limit: syncLimit,
      fromDate,
      toDate,
    });
    return c.json({ ok: true, ...res });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

// Follow-up per-post insights batch sync (keeps every Worker request safely under 50 subrequests)
app.post("/api/posts/sync-metrics", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    offset?: number;
    limit?: number;
  };
  try {
    const res = await syncThreadsPostMetricsBatch(c.env.DB, c.env, {
      offset: typeof body.offset === "number" ? body.offset : 0,
      limit: typeof body.limit === "number" ? body.limit : 35,
    });
    return c.json({ ok: true, ...res });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      400
    );
  }
});

// ========================
// Tab 4: Settings — Channels CRUD
// ========================

app.get("/api/channels", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC`
  ).all<Channel>();
  return c.json({ channels: results });
});

app.post("/api/channels", async (c) => {
  const body = (await c.req.json().catch(() => null)) as Partial<Channel> | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }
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
    ) VALUES (?, ?, ?, ?, ?, '', ?, NULL, '', ?, ?, ?)`
  )
    .bind(
      id,
      name,
      slug,
      body.icon?.trim() || "📰",
      body.color?.trim() || "#6366f1",
      DEFAULT_TOPIC_TAG,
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

  const body = (await c.req.json().catch(() => null)) as Partial<Channel> | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }
  const now = new Date().toISOString();

  await c.env.DB.prepare(
    `UPDATE channels
     SET name = ?, sort_order = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(
      body.name?.trim() || existing.name,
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

  const retentionRow = await c.env.DB.prepare(
    `SELECT value FROM system_settings WHERE key = 'log_retention_days'`
  ).first<{ value: string }>();
  const rawRetention = Number(retentionRow?.value ?? "3") || 3;
  const retentionDays = rawRetention <= 1 ? 1 : 3;
  const retentionCutoffIso = getLogRetentionCutoffIso(retentionDays);

  const where: string[] = ["created_at >= ?"];
  const params: unknown[] = [retentionCutoffIso];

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
  const logDateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (from) {
    where.push("created_at >= ?");
    params.push(logDateRe.test(from) ? getVancouverDayStartUtcIso(from) : from);
  }
  if (to) {
    if (logDateRe.test(to)) {
      const [y, m, d] = to.split("-").map(Number);
      const nextDay = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0)).toISOString().slice(0, 10);
      where.push("created_at < ?");
      params.push(getVancouverDayStartUtcIso(nextDay));
    } else {
      where.push("created_at <= ?");
      params.push(to);
    }
  }

  const whereSql = where.join(" AND ");
  const [countBatch, logsBatch] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT COUNT(*) AS total FROM system_logs WHERE ${whereSql}`).bind(...params),
    c.env.DB.prepare(
      `SELECT * FROM system_logs WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`
    ).bind(...params, limit, offset),
  ]);

  scheduleBackgroundPurge(
    c,
    [c.env.DB.prepare(`DELETE FROM system_logs WHERE created_at < ?`).bind(retentionCutoffIso)],
    "logs"
  );

  return c.json({
    logs: (logsBatch.results as unknown as SystemLog[]) ?? [],
    total: Number((countBatch.results[0] as { total?: number } | undefined)?.total ?? 0),
    retentionDays,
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

  // 1. Prune past-day regular items, ended events, and archived restorable items older than 1 day
  try {
    const prunedFeed = await pruneExpiredFeedItems(env.DB, 1);
    if (prunedFeed.deletedItems > 0 || prunedFeed.deletedTombstones > 0) {
      await writeLog(
        env.DB,
        "info",
        "crawler",
        `排程清理過去資訊 ${prunedFeed.deletedItems} 則與過期可還原項目 ${prunedFeed.deletedTombstones} 筆（僅保留當日）`
      );
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "daily feed pruning failed",
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }

  // 1.2 Permanently delete expired Flipp flyer tombstones (after valid_to < todayDate so published/deleted
  // upcoming & ongoing flyers never resurrect on next day's sync) and Amazon deal tombstones older than 7 days
  // (keeping 7-day tombstones ensures multi-day `daily` chart items published/deleted yesterday never reappear)
  try {
    const now = new Date();
    const todayDate = getVancouverDateString(now);
    const amazonTombstoneCutoff = getAmazonTombstoneCutoffDate(now);
    const [flyerArchivedRes, amazonArchivedRes] = await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM flipp_flyers
         WHERE (is_deleted = 1 OR status = 'published')
           AND valid_to < ?`
      ).bind(todayDate),
      env.DB.prepare(
        `DELETE FROM amazon_deals
         WHERE (is_deleted = 1 OR status = 'published')
           AND fetched_date < ?`
      ).bind(amazonTombstoneCutoff),
    ]);
    const purgedFlyers = Number(flyerArchivedRes?.meta?.changes ?? 0);
    const purgedDeals = Number(amazonArchivedRes?.meta?.changes ?? 0);
    if (purgedFlyers > 0 || purgedDeals > 0) {
      await writeLog(
        env.DB,
        "info",
        "system",
        `每日排程永久刪除已過期防重複紀錄：Flipp 過期傳單 ${purgedFlyers} 筆、Amazon 超過 7 天歷史優惠 ${purgedDeals} 筆`
      );
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "daily archived items purge failed",
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }

  // 1.5 Daily 1x Flipp Vancouver flyers sync (only stores updated today; ongoing flyers skipped)
  try {
    await syncFlippFlyers(env.DB, { manual: false });
  } catch (err) {
    await writeLog(
      env.DB,
      "warn",
      "crawler",
      `每日排程同步 Flipp 傳單失敗：${err instanceof Error ? err.message : String(err)}`
    );
  }

  // 1.6 Ensure Amazon Deals RSS daily rollover purge & refresh + prune expired Amazon publish history
  try {
    await syncAmazonDeals(env.DB, { env, manual: false });
  } catch (err) {
    await writeLog(
      env.DB,
      "warn",
      "amazon",
      `每日排程同步 Amazon Deals RSS 失敗：${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (settings.amazon_history_retention_days > 0) {
    try {
      const prunedHistory = await pruneExpiredAmazonPublishHistory(
        env.DB,
        settings.amazon_history_retention_days
      );
      if (prunedHistory > 0) {
        await writeLog(
          env.DB,
          "info",
          "amazon",
          `每日排程自動清理 ${prunedHistory} 筆超過 ${settings.amazon_history_retention_days} 天的 Amazon 發佈記錄`
        );
      }
    } catch (err) {
      await writeLog(
        env.DB,
        "warn",
        "amazon",
        `每日排程清理過期 Amazon 發佈記錄失敗：${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // 1.65 Prune expired Amazon search cache rows
  try {
    await pruneExpiredAmazonSearchCache(env.DB);
  } catch {
    // Non-critical cache cleanup
  }

  // 1.7 Clean up expired approval queue drafts from previous Vancouver calendar days
  try {
    await pruneExpiredApprovals(env.DB);
  } catch (err) {
    await writeLog(
      env.DB,
      "warn",
      "system",
      `每日排程清理過期審批草稿失敗：${err instanceof Error ? err.message : String(err)}`
    );
  }

  // 2. Prune expired system logs & snapshots > 90 days
  const prunedLogs = await pruneExpiredLogs(env.DB, settings.log_retention_days);
  if (prunedLogs > 0) {
    await writeLog(
      env.DB,
      "info",
      "system",
      `排程自動清理 ${prunedLogs} 筆超過 ${settings.log_retention_days} 天的過期系統日誌`
    );
  }

  const snapCutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await env.DB.prepare(`DELETE FROM account_insights_snapshots WHERE snapshot_date < ?`)
    .bind(snapCutoff)
    .run();

  // 2.5 Prune abandoned R2 temporary image uploads older than 24 hours
  try {
    const deletedMedia = await pruneOrphanedR2Uploads(env.UPLOADS_BUCKET, 24);
    if (deletedMedia > 0) {
      await writeLog(
        env.DB,
        "info",
        "system",
        `排程清理超過 24 小時的未發佈暫存圖片 ${deletedMedia} 張`
      );
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "daily r2 temp media pruning failed",
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }

  // 3. Auto-refresh Threads Long-Lived Access Token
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

  // 4. Sync Threads account insights, past posts, and per-post metrics daily
  const tokenInfo = await getEffectiveThreadsToken(env.DB, env, settings);
  if (tokenInfo.token) {
    try {
      await syncThreadsAnalytics(env.DB, env, { skipCooldown: true });
    } catch (err) {
      await writeLog(
        env.DB,
        "warn",
        "threads",
        `每日排程同步數據失敗：${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // 5. Sync all published Threads posts into Gemini File Search corpus (hash-checked; no-op when unchanged)
  if (env.GEMINI_API_KEY?.trim()) {
    try {
      await syncPastPostsToGeminiFileSearch(env.DB, env, { force: false });
    } catch (err) {
      await writeLog(
        env.DB,
        "warn",
        "gemini",
        `每日排程同步 Gemini File Search 語料庫失敗：${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
}

async function handleAmazonSearchPrewarm(env: WorkerEnv): Promise<void> {
  try {
    const settings = await getAllSettings(env.DB, env);
    const res = await prewarmAmazonCreatorsFavoriteCategories(env, env.DB, {
      defaultMinDiscount: settings.amazon_search_default_min_discount,
    });
    console.log(
      JSON.stringify({
        message: "amazon search category prewarm finished",
        ...res,
        defaultMinDiscount: settings.amazon_search_default_min_discount,
      })
    );
    if (!res.skipped && res.failedCount > 0) {
      await writeLog(
        env.DB,
        "warn",
        "amazon",
        `Amazon 常用分類背景預熱部分失敗（成功 ${res.warmedCount}、失敗 ${res.failedCount}）`,
        res
      );
    }
  } catch (err) {
    await writeLog(
      env.DB,
      "warn",
      "amazon",
      `Amazon 常用分類背景預熱例外：${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export { app };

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

    if (cron === "5,35 * * * *") {
      ctx.waitUntil(handleAmazonSearchPrewarm(env));
      return;
    }

    ctx.waitUntil(
      Promise.allSettled([
        runScheduledCrawl(env.DB, env)
          .catch((err) =>
            writeLog(
              env.DB,
              "error",
              "crawler",
              `排程爬蟲執行例外：${err instanceof Error ? err.message : String(err)}`
            )
          )
          .then(() =>
            runAutoApprovalGeneration(env.DB, env, { manual: false }).catch((err) =>
              writeLog(
                env.DB,
                "warn",
                "gemini",
                `排程自動審批生成例外：${err instanceof Error ? err.message : String(err)}`
              )
            )
          ),
        syncAmazonDeals(env.DB, { env, manual: false }).catch((err) =>
          writeLog(
            env.DB,
            "warn",
            "amazon",
            `每 10 分鐘同步 Amazon Deals RSS 失敗：${err instanceof Error ? err.message : String(err)}`
          )
        ),
      ])
    );
  },
} satisfies ExportedHandler<WorkerEnv>;
