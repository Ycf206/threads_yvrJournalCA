import type {
  AmazonCamelDealsResponse,
  AmazonCreatorsLookupResponse,
  AmazonCreatorsOperation,
  AmazonCreatorsRuntimeState,
  AmazonCreatorsSearchResponse,
  AmazonCreatorsSortBy,
  AmazonCreatorsTestResult,
  AmazonCuratedDealsResponse,
  AmazonDeal,
  AmazonDealOptions,
  AmazonPublishSourceType,
  AmazonStructuredFields,
  AnalyticsSummary,
  Channel,
  DataSource,
  FeedItem,
  FlightCachedExploreBundle,
  FlightPostDraftItem,
  FlightProvider,
  FlightQuotaStatus,
  FlightSearchRequest,
  FlightSearchResponse,
  FlippFlyer,
  FlippFlyerItem,
  LinkPreviewData,
  Post,
  PostComposeDraft,
  ProductPublishHistoryItem,
  ProductPublishHistorySortBy,
  ProductPublishPlatform,
  ProductPublishSourceType,
  QuotaEstimate,
  SystemLog,
  SystemStatus,
  WalmartClearanceItem,
  WalmartClearanceResponse,
  WalmartPublishSourceType,
} from "../shared/types";

export class ApiError extends Error {
  status: number;
  code?: string;
  data?: unknown;

  constructor(message: string, status: number, code?: string, data?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

const DEFAULT_API_TIMEOUT_MS = 25_000;
const LONG_API_TIMEOUT_MS = 95_000;
const LONG_TIMEOUT_PATH_RE =
  /\/(?:generate|crawl|sync|publish|import|test)(?:\/|\?|$)|\/api\/amazon\/(?:curated|camel|creators)\//i;

type RequestOptions = RequestInit & {
  timeoutMs?: number;
};

function resolveRequestTimeoutMs(path: string, explicitMs?: number): number {
  if (typeof explicitMs === "number" && Number.isFinite(explicitMs) && explicitMs > 0) {
    return explicitMs;
  }
  return LONG_TIMEOUT_PATH_RE.test(path) ? LONG_API_TIMEOUT_MS : DEFAULT_API_TIMEOUT_MS;
}

async function request<T>(path: string, init?: RequestOptions): Promise<T> {
  const { timeoutMs, signal: externalSignal, ...fetchInit } = init ?? {};
  const method = (fetchInit.method ?? "GET").toUpperCase();
  const isGet = method === "GET";
  const finalPath = isGet
    ? `${path}${path.includes("?") ? "&" : "?"}_ts=${Date.now()}`
    : path;

  const effectiveTimeoutMs = resolveRequestTimeoutMs(path, timeoutMs);
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timerId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, effectiveTimeoutMs);

  let res: Response;
  try {
    res = await fetch(finalPath, {
      credentials: "same-origin",
      cache: "no-store",
      ...fetchInit,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-cache",
        Pragma: "no-cache",
        ...(fetchInit.headers ?? {}),
      },
    });
  } catch (err) {
    if (timedOut) {
      throw new ApiError(
        `伺服器回應逾時（超過 ${Math.round(effectiveTimeoutMs / 1000)} 秒），請稍後重試`,
        408,
        "REQUEST_TIMEOUT"
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timerId);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
  };

  if (!res.ok) {
    throw new ApiError(data.error || `請求失敗 (HTTP ${res.status})`, res.status, data.code, data);
  }
  return data as T;
}

export interface DirectPublishClientPayload {
  idempotency_key?: string;
  content: string;
  channel_id: string | null;
  feed_item_id: string | null;
  flipp_flyer_id?: string | null;
  amazon_publish?: {
    source_type: AmazonPublishSourceType;
    product_title: string;
    product_url?: string | null;
    asin?: string | null;
    extra_items?: Array<{
      asin?: string | null;
      product_title?: string | null;
      product_url?: string | null;
    }>;
  } | null;
  walmart_publish?: {
    source_type: WalmartPublishSourceType;
    product_title: string;
    product_url?: string | null;
    item_id?: string | null;
    extra_items?: Array<{
      item_id?: string | null;
      product_title?: string | null;
      product_url?: string | null;
    }>;
  } | null;
  media_type: "TEXT" | "IMAGE";
  image_url: string | null;
  image_urls?: string[] | null;
  link_attachment?: string | null;
  topic_tag: string;
  source_url: string | null;
  include_source_url: boolean;
  link_in_first_reply?: boolean;
  source_url_prefix?: string | null;
  thread_replies?: string[];
}

export interface DirectPublishResponse {
  ok: boolean;
  post: Post;
  publishedFeedItemIds?: string[];
  publishedFlyerIds?: string[];
  publishedRepliesCount?: number;
  replyIds?: string[];
  replyErrors?: string[];
  linkReplyPublished?: boolean;
  deduplicated?: boolean;
  idempotencyKey?: string;
}

export interface DirectPublishStatusPayload {
  ok: boolean;
  status: "not_found" | "in_progress" | "published" | "failed";
  idempotencyKey: string;
  result?: DirectPublishResponse;
  error?: string | null;
  updatedAt?: string | null;
}

const PUBLISH_KEY_STORAGE_KEY = "yvr_pending_publish_keys_v1";
const PUBLISH_KEY_TTL_MS = 15 * 60 * 1000;
const inFlightPublishesByKey = new Map<string, Promise<DirectPublishResponse>>();

function fnv1aHashHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function buildPublishPayloadFingerprint(payload: DirectPublishClientPayload): string {
  const canonical = JSON.stringify({
    content: payload.content.trim(),
    channel_id: payload.channel_id ?? null,
    feed_item_id: payload.feed_item_id ?? null,
    flipp_flyer_id: payload.flipp_flyer_id ?? null,
    media_type: payload.media_type,
    image_url: payload.image_url ?? null,
    image_urls: payload.image_urls ?? null,
    link_attachment: payload.link_attachment ?? null,
    topic_tag: payload.topic_tag,
    source_url: payload.source_url ?? null,
    include_source_url: Boolean(payload.include_source_url),
    link_in_first_reply: Boolean(payload.link_in_first_reply),
    source_url_prefix: payload.source_url_prefix ?? null,
    thread_replies: payload.thread_replies ?? null,
  });
  return `${canonical.length}_${fnv1aHashHex(canonical)}`;
}

function readStoredPublishKeys(): Record<string, { key: string; ts: number }> {
  try {
    const raw = window.sessionStorage.getItem(PUBLISH_KEY_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, { key: string; ts: number }>;
    if (!parsed || typeof parsed !== "object") return {};
    const now = Date.now();
    const fresh: Record<string, { key: string; ts: number }> = {};
    for (const [fp, entry] of Object.entries(parsed)) {
      if (entry && typeof entry.key === "string" && typeof entry.ts === "number" && now - entry.ts < PUBLISH_KEY_TTL_MS) {
        fresh[fp] = entry;
      }
    }
    return fresh;
  } catch {
    return {};
  }
}

function writeStoredPublishKeys(map: Record<string, { key: string; ts: number }>): void {
  try {
    window.sessionStorage.setItem(PUBLISH_KEY_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function getOrCreatePublishIdempotencyKey(payload: DirectPublishClientPayload): {
  key: string;
  fingerprint: string;
} {
  const fingerprint = buildPublishPayloadFingerprint(payload);
  if (payload.idempotency_key?.trim()) {
    return { key: payload.idempotency_key.trim(), fingerprint };
  }
  const map = readStoredPublishKeys();
  const existing = map[fingerprint];
  if (existing?.key) {
    return { key: existing.key, fingerprint };
  }
  const randomPart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const key = `pub_${randomPart}`;
  map[fingerprint] = { key, ts: Date.now() };
  writeStoredPublishKeys(map);
  return { key, fingerprint };
}

function clearStoredPublishKey(fingerprint: string): void {
  const map = readStoredPublishKeys();
  if (fingerprint in map) {
    delete map[fingerprint];
    writeStoredPublishKeys(map);
  }
}

function isLikelyNetworkOrSuspendError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.code === "REQUEST_TIMEOUT" || err.status === 408 || err.status >= 502;
  }
  if (err instanceof DOMException && err.name === "AbortError") {
    return true;
  }
  if (err instanceof TypeError) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /load failed|failed to fetch|network|abort|timeout|connection/i.test(msg);
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function pollDirectPublishStatus(
  idempotencyKey: string,
  options?: { maxWaitMs?: number; intervalMs?: number; stopOnNotFoundAfter?: number }
): Promise<DirectPublishStatusPayload | null> {
  const maxWaitMs = options?.maxWaitMs ?? 45_000;
  const intervalMs = options?.intervalMs ?? 1_800;
  const stopOnNotFoundAfter = options?.stopOnNotFoundAfter ?? 2;
  const deadline = Date.now() + maxWaitMs;
  let notFoundChecks = 0;

  while (Date.now() < deadline) {
    try {
      const status = await request<DirectPublishStatusPayload>(
        `/api/posts/publish-status?key=${encodeURIComponent(idempotencyKey)}`,
        { timeoutMs: 10_000 }
      );
      if (status.status === "published" || status.status === "failed") {
        return status;
      }
      if (status.status === "not_found") {
        notFoundChecks++;
        if (notFoundChecks >= stopOnNotFoundAfter) {
          return status;
        }
      } else {
        // in_progress -> reset counter and continue polling
        notFoundChecks = 0;
      }
    } catch {
      // Transient network hiccup while waking up from mobile background -> retry until deadline
    }
    if (Date.now() >= deadline) break;
    await sleepMs(intervalMs);
  }
  return null;
}

/**
 * Mobile-resilient idempotent direct publish:
 * 1. Attaches a stable `idempotency_key` (persisted in sessionStorage for identical payload) and
 *    deduplicates rapid double-taps via an in-flight Promise map.
 * 2. Listens for `visibilitychange` / `pageshow` / `focus` when the user switches away to Threads
 *    and returns to the mobile browser: immediately reconciles server status via `/api/posts/publish-status`,
 *    aborting any hung mobile TCP/QUIC socket and resolving immediately if Threads already published.
 * 3. On HTTP 409 (PUBLISH_IN_PROGRESS) or mobile socket drop (`Load failed` / timeout), polls
 *    server status instead of blindly failing or re-posting, preventing duplicate Threads posts.
 */
function publishDirectPostWithRecovery(
  payload: DirectPublishClientPayload
): Promise<DirectPublishResponse> {
  const { key: idempotencyKey, fingerprint } = getOrCreatePublishIdempotencyKey(payload);
  const existingInFlight = inFlightPublishesByKey.get(idempotencyKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runPromise = new Promise<DirectPublishResponse>((resolve, reject) => {
    const postAbortController = new AbortController();
    let settled = false;
    let wasHidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    let statusProbeRunning = false;

    const cleanup = () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pageshow", onResumeEvent);
        window.removeEventListener("focus", onResumeEvent);
      }
      window.clearTimeout(fallbackProbeTimer);
    };

    const finishSuccess = (result: DirectPublishResponse) => {
      if (settled) return;
      settled = true;
      clearStoredPublishKey(fingerprint);
      cleanup();
      try {
        postAbortController.abort();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const finishError = (err: unknown, shouldClearKey: boolean) => {
      if (settled) return;
      settled = true;
      if (shouldClearKey) {
        clearStoredPublishKey(fingerprint);
      }
      cleanup();
      try {
        postAbortController.abort();
      } catch {
        // ignore
      }
      reject(err);
    };

    const probeOnceAndReconcile = async (waitIfInProgress: boolean) => {
      if (settled || statusProbeRunning) return;
      statusProbeRunning = true;
      try {
        const res = await pollDirectPublishStatus(idempotencyKey, {
          maxWaitMs: waitIfInProgress ? 45_000 : 8_000,
          intervalMs: 1_800,
          stopOnNotFoundAfter: 1,
        });
        if (settled || !res) return;
        if (res.status === "published" && res.result) {
          finishSuccess(res.result);
        } else if (res.status === "failed") {
          finishError(new ApiError(res.error || "發佈至 Threads 失敗", 400), true);
        }
      } finally {
        statusProbeRunning = false;
      }
    };

    const onVisibilityChange = () => {
      if (settled) return;
      if (document.visibilityState === "hidden") {
        wasHidden = true;
        return;
      }
      if (document.visibilityState === "visible" && wasHidden) {
        wasHidden = false;
        void probeOnceAndReconcile(true);
      }
    };

    const onResumeEvent = () => {
      if (settled || !wasHidden) return;
      wasHidden = false;
      void probeOnceAndReconcile(true);
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", onResumeEvent);
      window.addEventListener("focus", onResumeEvent);
    }

    // Safety probe if POST stays pending > 16s (e.g., silent half-open mobile socket without visibility event)
    const fallbackProbeTimer = window.setTimeout(() => {
      if (!settled) {
        void probeOnceAndReconcile(false);
      }
    }, 16_000);

    request<DirectPublishResponse>("/api/posts/publish", {
      method: "POST",
      body: JSON.stringify({ ...payload, idempotency_key: idempotencyKey }),
      signal: postAbortController.signal,
      timeoutMs: LONG_API_TIMEOUT_MS,
    })
      .then((res) => {
        finishSuccess(res);
      })
      .catch(async (err) => {
        if (settled) return;

        // Server says an identical publish is already in flight -> poll until it finishes cleanly
        if (err instanceof ApiError && (err.status === 409 || err.code === "PUBLISH_IN_PROGRESS")) {
          const trackedKey =
            (err.data as { idempotencyKey?: string } | undefined)?.idempotencyKey || idempotencyKey;
          const status = await pollDirectPublishStatus(trackedKey, {
            maxWaitMs: 65_000,
            intervalMs: 1_800,
            stopOnNotFoundAfter: 2,
          });
          if (settled) return;
          if (status?.status === "published" && status.result) {
            finishSuccess(status.result);
            return;
          }
          if (status?.status === "failed") {
            finishError(new ApiError(status.error || "發佈至 Threads 失敗", 400), true);
            return;
          }
          finishError(err, false);
          return;
        }

        // Mobile app-switch socket drop / timeout -> verify with server BEFORE declaring failure!
        if (isLikelyNetworkOrSuspendError(err)) {
          const status = await pollDirectPublishStatus(idempotencyKey, {
            maxWaitMs: 30_000,
            intervalMs: 1_800,
            stopOnNotFoundAfter: 2,
          });
          if (settled) return;
          if (status?.status === "published" && status.result) {
            finishSuccess(status.result);
            return;
          }
          if (status?.status === "failed") {
            finishError(new ApiError(status.error || "發佈至 Threads 失敗", 400), true);
            return;
          }
          // Keep stored key on indeterminate network error so retrying reuses the exact same idempotency_key
          finishError(err, false);
          return;
        }

        // Genuine 400 validation or Threads rejection -> clear key so user can edit & retry cleanly
        finishError(err, true);
      });
  }).finally(() => {
    inFlightPublishesByKey.delete(idempotencyKey);
  });

  inFlightPublishesByKey.set(idempotencyKey, runPromise);
  return runPromise;
}

export interface FeedResponse {
  items: FeedItem[];
  total: number;
  limit: number;
  offset: number;
  retentionDays: number;
}

export interface EventsResponse {
  events: FeedItem[];
  month: string;
  monthStart: string;
  monthEnd: string;
  todayDate: string;
  lastSyncedAt: string | null;
}

export interface FlyersResponse {
  flyers: FlippFlyer[];
  ongoingFlyers: FlippFlyer[];
  upcomingFlyers: FlippFlyer[];
  total: number;
  lastSyncedAt: string | null;
  todayDate: string;
  limit: number;
  offset: number;
}

export const api = {
  // Auth
  getAuthStatus: () => request<{ protected: boolean; authenticated: boolean }>("/api/auth/status"),
  login: (password: string) =>
    request<{ ok: boolean; authenticated: boolean }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  // System Status, Bootstrap & Settings
  getBootstrap: (options?: { includeFeed?: boolean }) =>
    request<{
      protected: boolean;
      authenticated: boolean;
      status: SystemStatus;
      channels: Channel[];
      sources: DataSource[];
      initialFeed?: FeedResponse;
    }>(options?.includeFeed ? "/api/bootstrap?includeFeed=1" : "/api/bootstrap"),
  getStatus: () => request<SystemStatus>("/api/status"),
  updateSettings: (payload: Record<string, unknown>) =>
    request<{ ok: boolean }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  testConnection: (service: "gemini" | "threads") =>
    request<{ ok: boolean; error?: string; [k: string]: unknown }>(
      `/api/connections/test/${service}`,
      { method: "POST" }
    ),
  testAmazonCreators: (payload?: {
    query?: string;
    operation?: "auto" | AmazonCreatorsOperation;
    itemCount?: number;
  }) =>
    request<AmazonCreatorsTestResult>("/api/connections/test/amazon-creators", {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    }),
  refreshThreadsToken: () =>
    request<{ ok: boolean; refreshed: boolean; reason: string; expiresAt: string | null }>(
      "/api/threads/refresh-token",
      { method: "POST" }
    ),
  exchangeShortThreadsToken: (shortLivedToken: string) =>
    request<{
      ok: boolean;
      accessToken: string;
      expiresInSeconds: number;
      expiresAt: string;
      username: string | null;
      userId: string | null;
      mode?: "exchanged" | "direct_long_lived";
    }>("/api/threads/exchange-short-token", {
      method: "POST",
      body: JSON.stringify({ shortLivedToken }),
    }),

  // Feed (Tab 1)
  getFeed: (params: {
    channelId?: string;
    sourceId?: string;
    search?: string;
    retentionDays?: number;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.channelId) qs.set("channelId", params.channelId);
    if (params.sourceId) qs.set("sourceId", params.sourceId);
    if (params.search) qs.set("search", params.search);
    if (params.retentionDays) qs.set("retentionDays", String(params.retentionDays));
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    return request<FeedResponse>(`/api/feed?${qs.toString()}`);
  },
  pruneFeed: () =>
    request<{ ok: boolean; deletedItems: number; deletedTombstones: number; retentionDays: number }>(
      "/api/feed/prune",
      { method: "POST" }
    ),
  updateFeedItem: (id: string, payload: { channel_id?: string | null; status?: string }) =>
    request<{ ok: boolean }>(`/api/feed/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteFeedItem: (id: string) =>
    request<{ ok: boolean; deletedIds?: string[] }>(`/api/feed/${encodeURIComponent(id)}`, {
      method: "DELETE",
      keepalive: true,
    }),
  getArchivedFeed: (params: { scope: "feed" | "events"; search?: string; limit?: number }) => {
    const qs = new URLSearchParams({ scope: params.scope });
    if (params.search) qs.set("search", params.search);
    if (params.limit) qs.set("limit", String(params.limit));
    return request<{ items: FeedItem[]; total: number; scope: "feed" | "events" }>(
      `/api/feed/archived?${qs.toString()}`
    );
  },
  restoreFeedItem: (id: string) =>
    request<{ ok: boolean; item: FeedItem; restoredIds: string[] }>(
      `/api/feed/${encodeURIComponent(id)}/restore`,
      { method: "POST" }
    ),
  generatePostFromFeed: (
    id: string,
    payload: {
      channelId?: string | null;
      includeSourceUrl?: boolean;
      customInstruction?: string;
      currentContent?: string;
      styleProfileId?: string | null;
      referenceImageKeys?: string[];
    }
  ) =>
    request<{
      ok: boolean;
      draft: PostComposeDraft;
      model: string;
      styleProfileId?: string | null;
      styleProfileName?: string | null;
      articleEnriched?: boolean;
      cleanedReferenceImages?: number;
    }>(
      `/api/feed/${encodeURIComponent(id)}/generate`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  generateManualPost: (payload: {
    url?: string;
    sourceText?: string;
    channelId?: string | null;
    includeSourceUrl?: boolean;
    customInstruction?: string;
    currentContent?: string;
    styleProfileId?: string | null;
    referenceImageKeys?: string[];
  }) =>
    request<{
      ok: boolean;
      content: string;
      model: string;
      styleProfileId?: string | null;
      styleProfileName?: string | null;
      cleanedReferenceImages?: number;
    }>("/api/posts/generate-manual", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Events Calendar (Tab 1.5)
  getEvents: (params?: { month?: string; sourceId?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.month) qs.set("month", params.month);
    if (params?.sourceId) qs.set("sourceId", params.sourceId);
    if (params?.search) qs.set("search", params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<EventsResponse>(`/api/events${suffix}`);
  },
  syncEvents: () =>
    request<{
      ok: boolean;
      crawledCount: number;
      totalNewItems: number;
      results: Array<{
        sourceName: string;
        ok: boolean;
        insertedCount: number;
        skippedDuplicates: number;
        error?: string;
      }>;
    }>("/api/events/sync", { method: "POST" }),
  enrichEventDetails: (id: string) =>
    request<{
      ok: boolean;
      enriched: boolean;
      item: FeedItem;
    }>(`/api/events/${encodeURIComponent(id)}/enrich`, { method: "POST" }),

  // Sources (Tab 2 — system-managed)
  getSources: () =>
    request<{ sources: DataSource[]; crawlerEnabled: boolean; quota: QuotaEstimate }>("/api/sources"),
  toggleCrawler: (enabled: boolean) =>
    request<{ ok: boolean; crawlerEnabled: boolean; quota: QuotaEstimate }>(
      "/api/sources/crawler-toggle",
      {
        method: "POST",
        body: JSON.stringify({ enabled }),
      }
    ),
  updateSource: (
    id: string,
    payload: { frequency_minutes?: number; enabled?: boolean; category?: string }
  ) =>
    request<{ ok: boolean; quota: QuotaEstimate }>(`/api/sources/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  crawlSource: (id: string) =>
    request<{
      ok: boolean;
      result: {
        sourceName: string;
        ok: boolean;
        fetchedCount: number;
        insertedCount: number;
        skippedDuplicates: number;
        skippedOutdated?: number;
        error?: string;
      };
    }>(`/api/sources/${encodeURIComponent(id)}/crawl`, { method: "POST" }),
  crawlAllSources: () =>
    request<{
      ok: boolean;
      crawledCount: number;
      totalNewItems: number;
      results: Array<{
        sourceName: string;
        ok: boolean;
        insertedCount: number;
        skippedDuplicates: number;
        error?: string;
      }>;
    }>("/api/sources/crawl-all", { method: "POST" }),

  // Posts History & Account Analytics (Tab 3 & Tab 4)
  getPosts: (params: {
    channelId?: string;
    search?: string;
    from?: string;
    to?: string;
    sort?: "newest" | "oldest" | "views" | "likes" | "engagement";
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.channelId) qs.set("channelId", params.channelId);
    if (params.search) qs.set("search", params.search);
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    if (params.sort) qs.set("sort", params.sort);
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    return request<{ posts: Post[]; total: number; limit: number; offset: number }>(
      `/api/posts?${qs.toString()}`
    );
  },
  exportPosts: (params: {
    scope: "all" | "filtered";
    channelId?: string;
    search?: string;
    from?: string;
    to?: string;
    mediaType?: "" | "TEXT" | "IMAGE";
    sort?: "newest" | "oldest" | "views" | "likes" | "engagement";
    limit?: number;
    offset?: number;
    countOnly?: boolean;
  }) => {
    const qs = new URLSearchParams();
    qs.set("scope", params.scope);
    if (params.channelId) qs.set("channelId", params.channelId);
    if (params.search) qs.set("search", params.search);
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    if (params.mediaType) qs.set("mediaType", params.mediaType);
    if (params.sort) qs.set("sort", params.sort);
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    if (params.countOnly) qs.set("countOnly", "1");
    return request<{
      posts: Post[];
      total: number;
      totalViews: number;
      totalLikes: number;
      totalEngagement: number;
      username?: string;
      offset: number;
      hasMore: boolean;
    }>(`/api/posts/export?${qs.toString()}`);
  },
  syncPostsHistoryPage: (payload: { after?: string | null; limit?: number }) =>
    request<{
      ok: boolean;
      fetchedCount: number;
      importedPosts: number;
      nextCursor: string | null;
      hasMore: boolean;
      totalStoredPosts: number;
    }>("/api/posts/sync-history-page", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  publishDirectPost: (payload: DirectPublishClientPayload) => publishDirectPostWithRecovery(payload),
  getDirectPublishStatus: (key: string) =>
    request<DirectPublishStatusPayload>(
      `/api/posts/publish-status?key=${encodeURIComponent(key)}`,
      { timeoutMs: 12_000 }
    ),

  updatePost: (
    id: string,
    payload: {
      content?: string;
      channel_id?: string | null;
      topic_tag?: string | null;
    }
  ) =>
    request<{ ok: boolean; post: Post }>(`/api/posts/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  restorePostSource: (id: string) =>
    request<{
      ok: boolean;
      kind: "feed" | "event" | "amazon" | "flyer";
      item?: FeedItem;
      deal?: AmazonDeal;
      flyer?: FlippFlyer;
      restoredIds?: string[];
    }>(`/api/posts/${encodeURIComponent(id)}/restore-source`, {
      method: "POST",
    }),

  // Flipp Vancouver Flyers (Flyer Tab)
  getFlyers: (params: {
    search?: string;
    sort?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set("search", params.search);
    if (params.sort) qs.set("sort", params.sort);
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    return request<FlyersResponse>(`/api/flyers?${qs.toString()}`);
  },
  syncFlyers: () =>
    request<{
      ok: boolean;
      todayDate: string;
      totalInFeed: number;
      matchedToday: number;
      matchedUpcoming?: number;
      insertedCount: number;
      skippedExisting: number;
      skippedOngoing: number;
      prunedExpired: number;
      syncedAt: string;
    }>("/api/flyers/sync", { method: "POST" }),
  getFlyerItems: (id: string, options?: { refresh?: boolean }) =>
    request<{
      ok: boolean;
      flyer: FlippFlyer;
      items: FlippFlyerItem[];
      cached: boolean;
    }>(
      `/api/flyers/${encodeURIComponent(id)}/items${options?.refresh ? "?refresh=1" : ""}`
    ),
  deleteFlyer: (id: string) =>
    request<{ ok: boolean; deletedId?: string }>(`/api/flyers/${encodeURIComponent(id)}`, {
      method: "DELETE",
      keepalive: true,
    }),
  getArchivedFlyers: (params?: { search?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set("search", params.search);
    if (params?.limit) qs.set("limit", String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ flyers: FlippFlyer[]; total: number; todayDate: string }>(
      `/api/flyers/archived${suffix}`
    );
  },
  restoreFlyer: (id: string) =>
    request<{ ok: boolean; flyer: FlippFlyer }>(
      `/api/flyers/${encodeURIComponent(id)}/restore`,
      { method: "POST" }
    ),
  generatePostFromFlyer: (
    id: string,
    payload: {
      merchant: string;
      period: string;
      includePerPoundNote?: boolean;
      selectedItems: Array<{
        name: string;
        priceDisplay: string;
        saleStory?: string | null;
      }>;
      includeSourceUrl: boolean;
      sourceUrl: string;
    }
  ) =>
    request<{
      ok: boolean;
      content: string;
      channelId: string | null;
      model: string;
    }>(`/api/flyers/${encodeURIComponent(id)}/generate`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  // Amazon Creators API, Publish History & Generator
  lookupAmazonCreators: (payload: {
    query: string;
    fallbackPriceSummary?: string;
  }) =>
    request<AmazonCreatorsLookupResponse>("/api/amazon/creators/lookup", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  searchAmazonCreators: (payload: {
    keywords?: string;
    brand?: string;
    searchIndex?: string;
    minSavingPercent?: number;
    sortBy?: AmazonCreatorsSortBy;
    itemCount?: number;
    itemPage?: number;
    forceRefresh?: boolean;
  }) =>
    request<AmazonCreatorsSearchResponse>("/api/amazon/creators/search", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getAmazonCuratedDeals: (options?: { force?: boolean }) =>
    request<AmazonCuratedDealsResponse>(
      options?.force ? "/api/amazon/curated?force=1" : "/api/amazon/curated"
    ),
  getAmazonCamelDeals: (options?: { force?: boolean }) =>
    request<AmazonCamelDealsResponse>(
      options?.force ? "/api/amazon/camel?force=1" : "/api/amazon/camel"
    ),
  resetAmazonCreatorsCooldown: () =>
    request<{ ok: boolean; creatorsState: AmazonCreatorsRuntimeState }>(
      "/api/amazon/creators/reset-cooldown",
      { method: "POST" }
    ),
  // Unified Product Publish History (Amazon + Walmart)
  getProductPublishHistory: (params?: {
    platform?: "" | ProductPublishPlatform;
    sourceType?: "" | ProductPublishSourceType;
    search?: string;
    sortBy?: ProductPublishHistorySortBy;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.platform) qs.set("platform", params.platform);
    if (params?.sourceType) qs.set("sourceType", params.sourceType);
    if (params?.search) qs.set("search", params.search);
    if (params?.sortBy) qs.set("sortBy", params.sortBy);
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{
      items: ProductPublishHistoryItem[];
      total: number;
      limit: number;
      offset: number;
      retentionDays: number;
    }>(`/api/publish-history${suffix}`);
  },
  deleteProductPublishHistoryItem: (id: string) =>
    request<{ ok: boolean; id: string }>(`/api/publish-history/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  getAmazonPublishCounts: () =>
    request<{
      counts: Record<string, number>;
      lastPublishedAt: Record<string, string>;
    }>("/api/amazon/history/counts"),
  generateAmazonPost: (payload: {
    productTitle?: string;
    productInfo: string;
    paidLink: string;
    channelId?: string | null;
    customInstruction?: string;
    styleProfileId?: string | null;
    dealOptions?: AmazonDealOptions;
    structuredFields?: AmazonStructuredFields;
  }) =>
    request<{
      ok: boolean;
      content: string;
      model: string;
      styleProfileId?: string | null;
      styleProfileName?: string | null;
    }>("/api/amazon/generate", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  generateAmazonRoundup: (payload: {
    items: Array<{
      asin: string;
      title: string;
      priceDisplay?: string | null;
      savingBasisDisplay?: string | null;
      savingsPercentage?: number | null;
      detailPageUrl?: string | null;
      imageUrl?: string | null;
    }>;
    channelId?: string | null;
    customInstruction?: string;
    styleProfileId?: string | null;
  }) =>
    request<{
      ok: boolean;
      content: string;
      threadReplies: string[];
      imageUrls: string[];
      model: string;
    }>("/api/amazon/generate-roundup", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Walmart.ca Clearance & Rollback
  getWalmartClearance: (options?: { force?: boolean }) =>
    request<WalmartClearanceResponse>(
      options?.force ? "/api/walmart/clearance?force=1" : "/api/walmart/clearance"
    ),
  getWalmartRollback: (options?: { force?: boolean }) =>
    request<WalmartClearanceResponse>(
      options?.force ? "/api/walmart/rollback?force=1" : "/api/walmart/rollback"
    ),
  getWalmartPublishCounts: () =>
    request<{
      counts: Record<string, number>;
      lastPublishedAt: Record<string, string>;
    }>("/api/walmart/history/counts"),
  generateWalmartPost: (payload: {
    item: WalmartClearanceItem;
    channelId?: string | null;
    customInstruction?: string;
    styleProfileId?: string | null;
  }) =>
    request<{
      ok: boolean;
      content: string;
      draft: PostComposeDraft;
      model: string;
      styleProfileId?: string | null;
      styleProfileName?: string | null;
    }>(
      "/api/walmart/generate",
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  generateWalmartRoundup: (payload: {
    items: WalmartClearanceItem[];
    channelId?: string | null;
    customInstruction?: string;
    styleProfileId?: string | null;
  }) =>
    request<{ ok: boolean; draft: PostComposeDraft; model: string }>(
      "/api/walmart/generate-roundup",
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  // Real-Time Flights (SerpApi Google Flights + Optional HasData Backup)
  getFlightQuota: (options?: { force?: boolean }) =>
    request<{ ok: boolean; quota: FlightQuotaStatus }>(
      options?.force ? "/api/flights/quota?force=1" : "/api/flights/quota"
    ),
  getFlightCachedExplore: (origin?: string) =>
    request<FlightCachedExploreBundle>(
      origin ? `/api/flights/cached?origin=${encodeURIComponent(origin)}` : "/api/flights/cached"
    ),
  searchFlights: (payload: FlightSearchRequest) =>
    request<FlightSearchResponse>("/api/flights/search", {
      method: "POST",
      body: JSON.stringify(payload),
      timeoutMs: 40_000,
    }),
  saveFlightCredentials: (payload: { provider: FlightProvider; apiKey: string }) =>
    request<{
      ok: boolean;
      provider: FlightProvider;
      cleared?: boolean;
      quota?: FlightQuotaStatus;
      error?: string;
    }>("/api/flights/credentials", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  generateFlightPost: (payload: {
    item: FlightPostDraftItem;
    channelId?: string | null;
    customInstruction?: string;
    styleProfileId?: string | null;
  }) =>
    request<{
      ok: boolean;
      content: string;
      draft: PostComposeDraft;
      model: string;
      styleProfileName?: string | null;
    }>("/api/flights/generate", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  generateFlightRoundup: (payload: {
    items: FlightPostDraftItem[];
    channelId?: string | null;
    customInstruction?: string;
    styleProfileId?: string | null;
  }) =>
    request<{ ok: boolean; draft: PostComposeDraft; model: string }>(
      "/api/flights/generate-roundup",
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  getLinkPreview: (url: string) =>
    request<{ ok: boolean; preview: LinkPreviewData }>(
      `/api/link-preview?url=${encodeURIComponent(url)}`
    ),
  uploadImage: async (file: Blob, filename = "upload.jpg") => {
    const form = new FormData();
    form.append("file", file, filename);
    const controller = new AbortController();
    let timedOut = false;
    const timerId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 60_000);
    let res: Response;
    try {
      res = await fetch("/api/media/upload", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
        body: form,
      });
    } catch (err) {
      if (timedOut) {
        throw new ApiError("圖片上傳逾時（超過 60 秒），請稍後重試", 408, "REQUEST_TIMEOUT");
      }
      throw err;
    } finally {
      window.clearTimeout(timerId);
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      key?: string;
      url?: string;
      contentType?: string;
      sizeBytes?: number;
      error?: string;
      code?: string;
    };
    if (!res.ok || !data.ok || !data.url || !data.key) {
      throw new ApiError(
        data.error || `圖片上傳失敗 (HTTP ${res.status})`,
        res.status,
        data.code,
        data
      );
    }
    return data as {
      ok: true;
      key: string;
      url: string;
      contentType: string;
      sizeBytes: number;
    };
  },
  deleteUploadedImage: (payload: { key?: string; url?: string }) =>
    request<{ ok: boolean; deleted: boolean }>("/api/media/delete", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getAnalytics: (params?: { from?: string; to?: string; force?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    if (params?.force) qs.set("force", "1");
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<AnalyticsSummary>(`/api/analytics${suffix}`);
  },
  syncAnalytics: (params?: { limit?: number; from?: string; to?: string }) =>
    request<{
      ok: boolean;
      importedPosts: number;
      deletedPosts?: number;
      syncedPosts: number;
      accountSynced: boolean;
      nextMetricsOffset?: number;
      hasMoreMetrics?: boolean;
      nextPostsCursor?: string | null;
      hasMorePosts?: boolean;
      cooldown?: boolean;
      cooldownRemainingSeconds?: number;
      errors: string[];
    }>("/api/analytics/sync", {
      method: "POST",
      body: JSON.stringify(params ?? {}),
    }),
  syncPostMetrics: (params: { offset: number; limit: number }) =>
    request<{
      ok: boolean;
      processedPosts: number;
      syncedPosts: number;
      skippedEmpty: number;
      transientErrors: number;
      nextOffset: number;
      hasMore: boolean;
      errors: string[];
    }>("/api/posts/sync-metrics", {
      method: "POST",
      body: JSON.stringify(params),
    }),

  // Channels (Tab 4)
  getChannels: () => request<{ channels: Channel[] }>("/api/channels"),
  createChannel: (payload: Partial<Channel>) =>
    request<{ ok: boolean; id: string }>("/api/channels", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateChannel: (id: string, payload: Partial<Channel>) =>
    request<{ ok: boolean }>(`/api/channels/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteChannel: (id: string) =>
    request<{ ok: boolean }>(`/api/channels/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Logs (Tab 5)
  getLogs: (params: {
    category?: string;
    level?: string;
    search?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.category) qs.set("category", params.category);
    if (params.level) qs.set("level", params.level);
    if (params.search) qs.set("search", params.search);
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    return request<{
      logs: SystemLog[];
      total: number;
      retentionDays: number;
      limit: number;
      offset: number;
    }>(`/api/logs?${qs.toString()}`);
  },
  pruneLogs: () =>
    request<{ ok: boolean; deleted: number; retentionDays: number }>("/api/logs/prune", {
      method: "POST",
    }),
  clearLogs: () => request<{ ok: boolean; deleted: number }>("/api/logs", { method: "DELETE" }),
};
