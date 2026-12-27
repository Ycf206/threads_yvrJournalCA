import type {
  AmazonCreatorsLookupResponse,
  AmazonCreatorsOperation,
  AmazonCreatorsRuntimeState,
  AmazonCreatorsSearchResponse,
  AmazonCreatorsSortBy,
  AmazonCreatorsTestResult,
  AmazonDeal,
  AmazonDealOptions,
  AmazonPublishHistoryItem,
  AmazonPublishSourceType,
  AmazonStructuredFields,
  AnalyticsSummary,
  ApprovalItem,
  Channel,
  DataSource,
  FeedItem,
  FlippFlyer,
  FlippFlyerItem,
  LinkPreviewData,
  Post,
  PostComposeDraft,
  QuotaEstimate,
  ScheduledPostItem,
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
  const method = (init?.method ?? "GET").toUpperCase();
  const isGet = method === "GET";
  const finalPath = isGet
    ? `${path}${path.includes("?") ? "&" : "?"}_ts=${Date.now()}`
    : path;

  const res = await fetch(finalPath, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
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

export interface FeedResponse {
  items: FeedItem[];
  total: number;
  limit: number;
  offset: number;
  retentionDays: number;
}

export interface ApprovalsResponse {
  items: ApprovalItem[];
  total: number;
  todayGeneratedCount: number;
  dailyLimit: number;
  autoEnabled: boolean;
  todayDate: string;
}

export interface EventsResponse {
  events: FeedItem[];
  month: string;
  monthStart: string;
  monthEnd: string;
  todayDate: string;
  lastSyncedAt: string | null;
}

export interface AmazonDealsResponse {
  popular: AmazonDeal[];
  recent: AmazonDeal[];
  daily: AmazonDeal[];
  todayDate: string;
  lastSyncedAt: string | null;
  camelEnabled?: boolean;
  creatorsState?: AmazonCreatorsRuntimeState;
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
      referenceImageKeys?: string[];
    }
  ) =>
    request<{
      ok: boolean;
      draft: PostComposeDraft;
      model: string;
      fileSearchUsed: boolean;
      fileSearchChunks?: number;
      fileSearchSnippets?: string[];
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
    referenceImageKeys?: string[];
  }) =>
    request<{
      ok: boolean;
      content: string;
      model: string;
      fileSearchUsed: boolean;
      fileSearchChunks?: number;
      fileSearchSnippets?: string[];
      cleanedReferenceImages?: number;
    }>("/api/posts/generate-manual", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  checkGeminiFileSearchStatus: () =>
    request<{ ok: boolean } & import("../shared/types").GeminiFileSearchLiveCheck>(
      "/api/gemini/file-search/status"
    ),
  syncGeminiFileSearch: () =>
    request<{
      ok: boolean;
      synced: boolean;
      skippedReason?: "empty" | "unchanged";
      storeName: string | null;
      documentName: string | null;
      postCount: number;
      byteSize: number;
      syncedAt: string | null;
      indexingPending?: boolean;
    }>("/api/gemini/file-search/sync", { method: "POST" }),

  // Approval Queue (Tab 1.2)
  getApprovals: (params?: { sourceId?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.sourceId) qs.set("sourceId", params.sourceId);
    if (params?.search) qs.set("search", params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<ApprovalsResponse>(`/api/approvals${suffix}`);
  },
  generateApprovalsNow: () =>
    request<{
      ok: boolean;
      todayDate: string;
      generatedCount: number;
      todayGeneratedCount: number;
      dailyLimit: number;
      remainingDaily: number;
      skippedReason?: string;
      errors: string[];
      items: ApprovalItem[];
    }>("/api/approvals/generate-now", { method: "POST" }),
  updateApproval: (
    id: string,
    payload: Partial<{
      channel_id: string | null;
      content: string;
      topic_tag: string | null;
      source_url: string | null;
      include_source_url: boolean;
      link_in_first_reply: boolean;
      media_type: "TEXT" | "IMAGE";
      image_url: string | null;
    }>
  ) =>
    request<{ ok: boolean; item: ApprovalItem }>(`/api/approvals/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  regenerateApproval: (
    id: string,
    payload?: Partial<{
      channel_id: string | null;
      include_source_url: boolean;
      link_in_first_reply: boolean;
      custom_instruction: string;
    }>
  ) =>
    request<{
      ok: boolean;
      item: ApprovalItem;
      model: string;
      articleEnriched: boolean;
      fileSearchUsed: boolean;
      fileSearchChunks: number;
    }>(`/api/approvals/${encodeURIComponent(id)}/regenerate`, {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    }),
  rejectApproval: (id: string) =>
    request<{
      ok: boolean;
      rejectedId: string;
      pendingCount?: number;
      todayGeneratedCount?: number;
    }>(
      `/api/approvals/${encodeURIComponent(id)}/reject`,
      { method: "POST" }
    ),
  rejectAllApprovals: () =>
    request<{
      ok: boolean;
      rejectedCount: number;
      pendingCount?: number;
      todayGeneratedCount?: number;
    }>("/api/approvals/reject-all", {
      method: "POST",
    }),
  rejectApprovalBatch: (ids: string[]) =>
    request<{
      ok: boolean;
      rejectedCount: number;
      pendingCount?: number;
      todayGeneratedCount?: number;
    }>("/api/approvals/reject-batch", {
      method: "POST",
      body: JSON.stringify({ ids }),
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
  publishDirectPost: (payload: {
    content: string;
    channel_id: string | null;
    approval_id?: string | null;
    feed_item_id: string | null;
    flipp_flyer_id?: string | null;
    amazon_deal_id?: string | null;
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
  }) =>
    request<{
      ok: boolean;
      post: Post;
      publishedFeedItemIds?: string[];
      publishedFlyerIds?: string[];
      publishedAmazonDealIds?: string[];
      publishedApprovalIds?: string[];
      publishedRepliesCount?: number;
      replyIds?: string[];
      replyErrors?: string[];
      linkReplyPublished?: boolean;
    }>("/api/posts/publish", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Scheduled Publishing Queue (/api/scheduled-posts)
  getScheduledPosts: (status?: string) =>
    request<{ items: ScheduledPostItem[]; pendingCount: number }>(
      `/api/scheduled-posts${status ? `?status=${encodeURIComponent(status)}` : ""}`
    ),
  createScheduledPost: (payload: {
    scheduled_for: string;
    content: string;
    channel_id?: string | null;
    approval_id?: string | null;
    feed_item_id?: string | null;
    flipp_flyer_id?: string | null;
    amazon_deal_id?: string | null;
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
    media_type: "TEXT" | "IMAGE";
    image_url?: string | null;
    image_urls?: string[] | null;
    link_attachment?: string | null;
    topic_tag?: string | null;
    source_url?: string | null;
    include_source_url?: boolean;
    link_in_first_reply?: boolean;
    source_url_prefix?: string | null;
    thread_replies?: string[];
  }) =>
    request<{ ok: boolean; item: ScheduledPostItem | null }>("/api/scheduled-posts", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  batchScheduleApprovals: (payload: {
    approvalIds: string[];
    startAt: string;
    intervalMinutes: number;
  }) =>
    request<{
      ok: boolean;
      scheduledCount: number;
      scheduledIds: string[];
      pendingApprovalsCount: number;
      todayApprovalGeneratedCount: number;
    }>("/api/scheduled-posts/batch-from-approvals", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateScheduledPost: (
    id: string,
    payload: { scheduled_for?: string; content?: string }
  ) =>
    request<{ ok: boolean; item: ScheduledPostItem | null }>(
      `/api/scheduled-posts/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      }
    ),
  publishScheduledPostNow: (id: string) =>
    request<{ ok: boolean; post: Post | null; threadsPostId?: string; permalink?: string | null }>(
      `/api/scheduled-posts/${encodeURIComponent(id)}/publish-now`,
      { method: "POST" }
    ),
  deleteScheduledPost: (id: string) =>
    request<{ ok: boolean; deletedId: string; restoredApprovalId?: string | null }>(
      `/api/scheduled-posts/${encodeURIComponent(id)}`,
      { method: "DELETE" }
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
  // Amazon Deals RSS & Generator
  getAmazonDeals: (params?: { search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set("search", params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<AmazonDealsResponse>(`/api/amazon/deals${suffix}`);
  },
  syncAmazonDeals: () =>
    request<{
      ok: boolean;
      todayDate: string;
      syncedAt: string;
      prunedExpired: number;
      enrichedCount?: number;
      creatorsFallback?: boolean;
      creatorsState?: AmazonCreatorsRuntimeState;
      feeds: Record<
        "popular" | "recent" | "daily",
        { ok: boolean; fetched: number; inserted: number; error?: string }
      >;
    }>("/api/amazon/deals/sync", { method: "POST" }),
  lookupAmazonCreators: (payload: {
    query: string;
    dealId?: string;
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
  resetAmazonCreatorsCooldown: () =>
    request<{ ok: boolean; creatorsState: AmazonCreatorsRuntimeState }>(
      "/api/amazon/creators/reset-cooldown",
      { method: "POST" }
    ),
  deleteAmazonDeal: (id: string) =>
    request<{ ok: boolean; deletedIds?: string[] }>(`/api/amazon/deals/${encodeURIComponent(id)}`, {
      method: "DELETE",
      keepalive: true,
    }),
  getArchivedAmazonDeals: (params?: { search?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set("search", params.search);
    if (params?.limit) qs.set("limit", String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ deals: AmazonDeal[]; total: number; todayDate: string }>(
      `/api/amazon/deals/archived${suffix}`
    );
  },
  restoreAmazonDeal: (id: string) =>
    request<{ ok: boolean; deal: AmazonDeal; restoredIds: string[] }>(
      `/api/amazon/deals/${encodeURIComponent(id)}/restore`,
      { method: "POST" }
    ),
  getAmazonPublishHistory: (params?: {
    search?: string;
    sourceType?: "" | AmazonPublishSourceType;
    sortBy?: import("../shared/types").AmazonPublishHistorySortBy;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set("search", params.search);
    if (params?.sourceType) qs.set("sourceType", params.sourceType);
    if (params?.sortBy) qs.set("sortBy", params.sortBy);
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{
      items: AmazonPublishHistoryItem[];
      total: number;
      limit: number;
      offset: number;
      retentionDays: number;
    }>(`/api/amazon/history${suffix}`);
  },
  getAmazonPublishCounts: () =>
    request<{
      counts: Record<string, number>;
      lastPublishedAt: Record<string, string>;
    }>("/api/amazon/history/counts"),
  deleteAmazonPublishHistoryItem: (id: string) =>
    request<{ ok: boolean; id: string }>(`/api/amazon/history/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  generateAmazonPost: (payload: {
    styleReference: string;
    productTitle?: string;
    productInfo: string;
    paidLink: string;
    channelId?: string | null;
    customInstruction?: string;
    dealOptions?: AmazonDealOptions;
    structuredFields?: AmazonStructuredFields;
  }) =>
    request<{ ok: boolean; content: string; model: string }>("/api/amazon/generate", {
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
  getLinkPreview: (url: string) =>
    request<{ ok: boolean; preview: LinkPreviewData }>(
      `/api/link-preview?url=${encodeURIComponent(url)}`
    ),
  uploadImage: async (file: Blob, filename = "upload.jpg") => {
    const form = new FormData();
    form.append("file", file, filename);
    const res = await fetch("/api/media/upload", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      body: form,
    });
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
