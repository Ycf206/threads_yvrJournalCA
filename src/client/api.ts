import type {
  AnalyticsSummary,
  Channel,
  DataSource,
  FeedItem,
  Post,
  PostStyle,
  QuotaEstimate,
  SourceConfig,
  SourceType,
  SystemLog,
  SystemStatus,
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
  };

  if (!res.ok) {
    throw new ApiError(data.error || `請求失敗 (HTTP ${res.status})`, res.status, data.code, data);
  }
  return data as T;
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

  // System Status & Settings
  getStatus: () => request<SystemStatus>("/api/status"),
  updateSettings: (payload: Record<string, unknown>) =>
    request<{ ok: boolean }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  testConnection: (service: "gemini" | "threads" | "amazon") =>
    request<{ ok: boolean; error?: string; [k: string]: unknown }>(
      `/api/connections/test/${service}`,
      { method: "POST" }
    ),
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
    }>("/api/threads/exchange-short-token", {
      method: "POST",
      body: JSON.stringify({ shortLivedToken }),
    }),

  // Feed (Tab 1)
  getFeed: (params: {
    channelId?: string;
    sourceId?: string;
    status?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.channelId) qs.set("channelId", params.channelId);
    if (params.sourceId) qs.set("sourceId", params.sourceId);
    if (params.status) qs.set("status", params.status);
    if (params.search) qs.set("search", params.search);
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.offset) qs.set("offset", String(params.offset));
    return request<{ items: FeedItem[]; total: number; limit: number; offset: number }>(
      `/api/feed?${qs.toString()}`
    );
  },
  updateFeedItem: (id: string, payload: { channel_id?: string | null; status?: string }) =>
    request<{ ok: boolean }>(`/api/feed/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteFeedItem: (id: string) =>
    request<{ ok: boolean }>(`/api/feed/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  generatePostFromFeed: (
    id: string,
    payload: {
      styleId?: string;
      channelId?: string | null;
      customInstruction?: string;
      includeImage?: boolean;
      initialStatus?: "draft" | "pending_approval";
    }
  ) =>
    request<{ ok: boolean; post: Post; model: string }>(
      `/api/feed/${encodeURIComponent(id)}/generate`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),

  // Sources (Tab 2)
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
  testSource: (payload: {
    type: SourceType;
    url: string;
    fallback_url?: string | null;
    config?: SourceConfig;
  }) =>
    request<{
      ok: boolean;
      usedUrl: string;
      count: number;
      sample: Array<{ title: string; url: string; priceText?: string | null }>;
      error?: string;
    }>("/api/sources/test", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  createSource: (payload: Record<string, unknown>) =>
    request<{ ok: boolean; id: string; quota: QuotaEstimate }>("/api/sources", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateSource: (id: string, payload: Record<string, unknown>) =>
    request<{ ok: boolean; quota: QuotaEstimate }>(`/api/sources/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteSource: (id: string) =>
    request<{ ok: boolean; quota: QuotaEstimate }>(`/api/sources/${encodeURIComponent(id)}`, {
      method: "DELETE",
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

  // Posts & Analytics (Tab 3)
  getPosts: (params: { status?: string; channelId?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params.status) qs.set("status", params.status);
    if (params.channelId) qs.set("channelId", params.channelId);
    if (params.search) qs.set("search", params.search);
    return request<{ posts: Post[] }>(`/api/posts?${qs.toString()}`);
  },
  createPost: (payload: Record<string, unknown>) =>
    request<{ ok: boolean; post: Post }>("/api/posts", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updatePost: (id: string, payload: Record<string, unknown>) =>
    request<{ ok: boolean; post: Post }>(`/api/posts/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  approvePost: (id: string, payload: { publishNow?: boolean; note?: string }) =>
    request<{ ok: boolean; published?: boolean; post?: Post }>(
      `/api/posts/${encodeURIComponent(id)}/approve`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  rejectPost: (id: string, note?: string) =>
    request<{ ok: boolean }>(`/api/posts/${encodeURIComponent(id)}/reject`, {
      method: "POST",
      body: JSON.stringify({ note }),
    }),
  publishPost: (id: string) =>
    request<{ ok: boolean; post: Post }>(`/api/posts/${encodeURIComponent(id)}/publish`, {
      method: "POST",
    }),
  deletePost: (id: string, deleteFromThreads = false) =>
    request<{ ok: boolean; deletedRemote: boolean }>(
      `/api/posts/${encodeURIComponent(id)}?deleteFromThreads=${deleteFromThreads}`,
      { method: "DELETE" }
    ),
  getAnalytics: () => request<AnalyticsSummary>("/api/analytics"),
  syncAnalytics: () =>
    request<{ ok: boolean; syncedPosts: number; accountSynced: boolean; errors: string[] }>(
      "/api/analytics/sync",
      { method: "POST" }
    ),

  // Styles & Channels (Tab 4)
  getStyles: () => request<{ styles: PostStyle[] }>("/api/styles"),
  createStyle: (payload: Partial<PostStyle>) =>
    request<{ ok: boolean; id: string }>("/api/styles", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateStyle: (id: string, payload: Partial<PostStyle>) =>
    request<{ ok: boolean }>(`/api/styles/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteStyle: (id: string) =>
    request<{ ok: boolean }>(`/api/styles/${encodeURIComponent(id)}`, { method: "DELETE" }),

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
    if (params.offset) qs.set("offset", String(params.offset));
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
