export type FrequencyMinutes = 10 | 60 | 360 | 720 | 1440;

export const ALLOWED_FREQUENCIES: readonly FrequencyMinutes[] = [10, 60, 360, 720, 1440];

export const FREQUENCY_LABELS: Record<FrequencyMinutes, string> = {
  10: "10 分鐘",
  60: "1 小時",
  360: "6 小時",
  720: "12 小時",
  1440: "1 天",
};

export const DEFAULT_TOPIC_TAG = "加拿大加拿大加拿大";

export const PRESET_TOPIC_TAGS: readonly string[] = [
  "加拿大加拿大加拿大",
  "溫哥華溫哥華溫哥華",
];

export const PRESET_SOURCE_CATEGORIES: readonly string[] = [
  "時事",
  "氣象",
  "活動",
  "交通",
  "購物",
  "餐飲",
  "旅遊",
  "影視",
  "遊戲",
];

export const FEED_RETENTION_OPTIONS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 1, label: "僅當日" },
  { days: 3, label: "最近 3 天" },
];

export const THREADS_SYNC_LIMIT_OPTIONS: readonly number[] = [20, 50, 100];

export const DEFAULT_WRITING_RULES: readonly string[] = [
  "必須使用流暢自然的繁體中文書面語撰寫，切勿使用廣東話口語字詞（如：係、嘅、唔、咁、啲、喺、咗、咩）",
];

export const DEFAULT_AMAZON_WRITING_RULES: readonly string[] = [
  "帖文【購物台】右方的標題除了品牌名稱保留英文，標題的產品要翻譯成中文",
  "如果價格小數點前多於4位數，不需要每3個數位加上\",\"",
  "標題不用加上折後的價格",
];

export const DEFAULT_EVENT_WRITING_RULES: readonly string[] = [
  "必須使用流暢自然的繁體中文書面語撰寫，切勿使用廣東話口語字詞",
  "帖文必須清楚包含活動的日期、時間及地點（原文未註明具體時間者切勿捏造）",
];

export const DEFAULT_FLYER_WRITING_RULES: readonly string[] = [
  "必須使用流暢自然的繁體中文書面語撰寫，切勿使用廣東話口語字詞",
];

export type SourceType = "rss" | "html";

export type CustomParserType =
  | "translink_alerts"
  | "translink_banner"
  | "drivebc_events"
  | "eccc_weather_alerts"
  | "destination_vancouver"
  | "six04now_events"
  | "vancity_events"
  | "active_vancouver_events"
  | "whats_on_netflix"
  | "epic_free_games"
  | "bcferries_notices";

export const EVENT_SOURCE_IDS = [
  "src_destination_vancouver",
  "src_604now_events",
  "src_vancity_events",
  "src_active_vancouver_events",
] as const;

export type AmazonDealFeedKey = "popular" | "recent" | "daily";

export interface AmazonDeal {
  id: string;
  feed_key: AmazonDealFeedKey;
  guid: string;
  asin: string | null;
  title: string;
  price_summary: string;
  discount_pct: number | null;
  current_price: string | null;
  original_price: string | null;
  deal_badge: string | null;
  camel_url: string;
  amazon_url: string | null;
  pub_date: string;
  pub_date_vancouver: string;
  fetched_date: string;
  fetched_at: string;
  status: "new" | "published";
  is_deleted: number;
  deleted_at?: string | null;
  // Optional Amazon Creators API enrichment fields (gracefully null when API unavailable)
  image_url?: string | null;
  brand?: string | null;
  availability?: string | null;
  is_out_of_stock?: number;
  merchant_name?: string | null;
  features_json?: string | null;
  affiliate_url?: string | null;
  api_enriched_at?: string | null;
  // Client-only transient Creators API payload when launched directly from Official Search
  creators_item?: AmazonCreatorsItemSummary | null;
}

export type FeedItemStatus = "new" | "drafted" | "published" | "archived";

export type PostStatus = "draft" | "published" | "failed";

export type ThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh";

export interface GeminiModelOption {
  id: string;
  label: string;
  tier: "free" | "paid";
  defaultThinkingLevel: ThinkingLevel;
  supportedThinkingLevels: readonly ThinkingLevel[];
}

export const GEMINI_MODELS: readonly GeminiModelOption[] = [
  {
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    tier: "free",
    defaultThinkingLevel: "low",
    supportedThinkingLevels: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash Lite",
    tier: "free",
    defaultThinkingLevel: "minimal",
    supportedThinkingLevels: ["minimal", "low", "medium", "high"],
  },
  {
    id: "gemini-3.1-flash-lite",
    label: "Gemini 3.1 Flash Lite",
    tier: "free",
    defaultThinkingLevel: "minimal",
    supportedThinkingLevels: ["minimal", "low", "medium", "high"],
  },
];

export const THINKING_LEVEL_LABELS: Record<ThinkingLevel, string> = {
  minimal: "極速",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "極高",
};

export type LogLevel = "info" | "success" | "warn" | "error";

export type LogCategory =
  | "crawler"
  | "gemini"
  | "threads"
  | "amazon"
  | "auth"
  | "quota"
  | "system";

export interface PostStyle {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  tone: string;
  max_length: number;
  include_link: number;
  include_hashtags: number;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export interface Channel {
  id: string;
  name: string;
  slug: string;
  icon: string;
  color: string;
  description: string;
  default_topic_tag: string;
  default_style_id: string | null;
  prompt_hint: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface SourceConfig {
  maxItems?: number;
  parser?: CustomParserType;
  // HTML scraper options
  itemSelector?: string;
  linkPattern?: string;
  excludePattern?: string;
}

export interface DataSource {
  id: string;
  name: string;
  category?: string;
  type: SourceType;
  url: string;
  fallback_url: string | null;
  channel_id: string | null;
  frequency_minutes: FrequencyMinutes;
  enabled: number;
  config_json: string;
  config?: SourceConfig;
  last_fetched_at: string | null;
  next_fetch_at: string | null;
  last_status: "idle" | "ok" | "error";
  last_error: string | null;
  consecutive_failures?: number;
  last_new_count: number;
  total_fetched_count: number;
  created_at: string;
  updated_at: string;
}

export interface FeedItem {
  id: string;
  source_id: string;
  source_name?: string;
  source_type?: SourceType;
  channel_id: string | null;
  channel_name?: string | null;
  channel_icon?: string | null;
  channel_color?: string | null;
  external_id: string | null;
  dedupe_hash: string;
  title_fingerprint: string;
  title: string;
  summary: string;
  url: string;
  affiliate_url: string | null;
  image_url: string | null;
  author: string | null;
  price_text: string | null;
  metadata_json: string;
  published_at: string | null;
  fetched_at: string;
  status: FeedItemStatus;
  is_deleted: number;
  deleted_at?: string | null;
  is_event?: number;
  event_start_date?: string | null;
  event_end_date?: string | null;
  in_approval_queue?: number;
  merged_ids?: string[];
  merged_sources?: string[];
}

export interface Post {
  id: string;
  feed_item_id: string | null;
  channel_id: string | null;
  channel_name?: string | null;
  channel_icon?: string | null;
  channel_color?: string | null;
  style_id: string | null;
  feed_title?: string | null;
  content: string;
  media_type: "TEXT" | "IMAGE";
  image_url: string | null;
  topic_tag: string | null;
  source_url: string | null;
  status: PostStatus;
  threads_container_id: string | null;
  threads_post_id: string | null;
  threads_permalink: string | null;
  published_at: string | null;
  error_message: string | null;
  views: number;
  likes: number;
  replies: number;
  reposts: number;
  quotes: number;
  shares: number;
  metrics_synced_at: string | null;
  created_at: string;
  updated_at: string;
}

export const MAX_THREAD_CHAIN_REPLIES = 5;

/** Transient draft object passed to PostEditorModal before publishing directly to Threads */
export interface PostComposeDraft {
  approval_id?: string | null;
  feed_item_id: string | null;
  feed_title: string | null;
  feed_url?: string | null;
  is_event?: boolean;
  channel_id: string | null;
  content: string;
  media_type: "TEXT" | "IMAGE";
  image_url: string | null;
  image_urls?: string[] | null;
  thread_replies?: string[] | null;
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
  topic_tag: string;
  source_url: string | null;
  include_source_url: boolean;
  link_in_first_reply?: boolean;
  fileSearchUsed?: boolean;
  fileSearchChunks?: number;
  fileSearchSnippets?: string[];
  articleEnriched?: boolean;
}

export interface ApprovalAutomationSettings {
  enabled: boolean;
  sourceIds: string[];
  dailyLimit: number;
  includeSourceUrl: boolean;
  linkInFirstReply: boolean;
  topicTag: string;
  customInstruction: string;
}

export interface ApprovalItem {
  id: string;
  feed_item_id: string;
  source_id: string;
  source_name: string;
  feed_title: string;
  feed_url: string;
  channel_id: string | null;
  channel_name?: string | null;
  content: string;
  media_type: "TEXT" | "IMAGE";
  image_url: string | null;
  topic_tag: string;
  source_url: string | null;
  include_source_url: number;
  link_in_first_reply?: number;
  status: "pending" | "published" | "rejected";
  generated_date: string;
  model: string | null;
  past_posts_used: number;
  article_enriched: number;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface FlippFlyerItem {
  id: string;
  name: string;
  priceDisplay: string;
  priceNum?: number | null;
  discountPct?: number | null;
  pageLeft?: number | null;
  area?: number | null;
  brand?: string | null;
  saleStory?: string | null;
  imageUrl?: string | null;
}

export interface FlippFlyer {
  id: string;
  flipp_id: string;
  merchant: string;
  merchant_logo: string | null;
  name: string;
  valid_from: string;
  valid_to: string;
  thumbnail_url: string | null;
  flyer_url: string;
  items_summary?: string | null;
  status: "new" | "published";
  is_deleted: number;
  deleted_at?: string | null;
  fetched_at: string;
  updated_at: string;
}

/** Optional extra discount options for Amazon deal post generation */
export interface AmazonDealOptions {
  useCoupon?: boolean;
  couponSavings?: string;
  usePromoCode?: boolean;
  promoCode?: string;
  promoDiscount?: string;
  useOtherPromo?: boolean;
  otherPromoText?: string;
}

/** Structured product pricing & promotion fields extracted from Amazon Creators API / RSS */
export interface AmazonStructuredFields {
  brand?: string;
  currentPrice?: string;
  originalPrice?: string;
  savingsAmount?: string;
  discountPercent?: string;
  lowestPriceDays?: string;
  dealBadge?: string;
  dealPercentClaimed?: string;
  dealStartTime?: string;
  dealEndTime?: string;
  extraPromo?: string;
}

export interface LinkPreviewData {
  url: string;
  domain: string;
  title: string;
  description: string | null;
  imageUrl: string | null;
  siteName: string;
  faviconUrl: string | null;
}

export interface SystemLog {
  id: string;
  level: LogLevel;
  category: LogCategory;
  message: string;
  metadata_json: string;
  created_at: string;
}

export interface QuotaEstimate {
  status: "safe" | "warning" | "exceeded";
  dailyCronInvocations: number;
  dailyWorkerRequestsEst: number;
  workerRequestLimit: number;
  workerRequestPct: number;
  peakSubrequestsPerCron: number;
  subrequestLimitPerInvocation: number;
  subrequestPct: number;
  dailyD1WritesEst: number;
  d1WritesLimit: number;
  d1WritesPct: number;
  dailyD1ReadsEst: number;
  d1ReadsLimit: number;
  d1ReadsPct: number;
  enabledSourcesCount: number;
  tenMinSourcesCount: number;
  cronTriggerCount: number;
  cronTriggerLimit: number;
  warnings: string[];
  recommendations: string[];
}

export interface GeminiFileSearchStatus {
  storeName: string | null;
  syncedAt: string | null;
  indexedPostCount: number;
  lastUsedAt: string | null;
  lastChunks: number;
  lastError: string | null;
}

export interface GeminiFileSearchLiveCheck extends GeminiFileSearchStatus {
  connected: boolean;
  state: "connected" | "indexing" | "not_initialized" | "missing_remote" | "error";
  activeDocumentsCount: number;
  pendingDocumentsCount: number;
  failedDocumentsCount: number;
  sizeBytes: number;
  message: string;
}

export type AmazonCreatorsAuthVersion = "3.1" | "2.1";
export type AmazonCreatorsOperation = "getItems" | "searchItems";

export interface AmazonCreatorsItemSummary {
  asin: string;
  parentAsin: string | null;
  title: string;
  brand: string | null;
  detailPageUrl: string | null;
  imageUrl: string | null;
  priceDisplay: string | null;
  priceAmount: number | null;
  currency: string | null;
  savingBasisDisplay: string | null;
  savingsAmountDisplay: string | null;
  savingsPercent: number | null;
  availability: string | null;
  dealBadge: string | null;
  dealStartTime?: string | null;
  dealEndTime?: string | null;
  dealPercentClaimed?: number | null;
  merchantName: string | null;
  isBuyBoxWinner: boolean | null;
  features: string[];
  salesRank?: number | null;
  salesRankCategory?: string | null;
  starRating?: number | null;
  reviewCount?: number | null;
}

export interface AmazonCreatorsTestResult {
  ok: boolean;
  marketplace: string;
  partnerTag: string | null;
  authVersion: AmazonCreatorsAuthVersion | null;
  operation: AmazonCreatorsOperation;
  query: string;
  latencyMs: number;
  tokenExpiresIn: number | null;
  httpStatus: number | null;
  itemCount: number;
  totalResultCount?: number | null;
  items: AmazonCreatorsItemSummary[];
  errors?: unknown[];
  rawResponse: unknown;
  error?: string;
}

export type AmazonCreatorsCooldownReason = "ineligible" | "rate_limit" | "error";

export interface AmazonCreatorsRuntimeState {
  status: "active" | "cooldown" | "disabled" | "unconfigured";
  enabled: boolean;
  configured: boolean;
  cooldownUntil: string | null;
  cooldownReason: AmazonCreatorsCooldownReason | null;
  lastError: string | null;
  lastSuccessAt: string | null;
}

/**
 * Official SearchIndex allowlist for Amazon Canada (www.amazon.ca) Creators API.
 * Source: https://affiliate-program.amazon.com/creatorsapi/docs/en-us/locale-reference/canada
 */
export const AMAZON_CA_VALID_SEARCH_INDICES = [
  "All",
  "Apparel",
  "Automotive",
  "Baby",
  "Beauty",
  "Books",
  "Classical",
  "Electronics",
  "EverythingElse",
  "ForeignBooks",
  "GardenAndOutdoor",
  "GiftCards",
  "GroceryAndGourmetFood",
  "Handmade",
  "HealthPersonalCare",
  "HomeAndKitchen",
  "Industrial",
  "Jewelry",
  "KindleStore",
  "Luggage",
  "LuxuryBeauty",
  "MobileApps",
  "MoviesAndTV",
  "Music",
  "MusicalInstruments",
  "OfficeProducts",
  "PetSupplies",
  "Shoes",
  "Software",
  "SportsAndOutdoors",
  "ToolsAndHomeImprovement",
  "ToysAndGames",
  "VHS",
  "VideoGames",
  "Watches",
] as const;

export type AmazonCaSearchIndex = (typeof AMAZON_CA_VALID_SEARCH_INDICES)[number];

export const AMAZON_CREATORS_SEARCH_CATEGORIES: ReadonlyArray<{
  value: AmazonCaSearchIndex;
  label: string;
}> = [
  { value: "All", label: "全部分類" },
  { value: "Electronics", label: "電子與電腦" },
  { value: "HomeAndKitchen", label: "居家廚房" },
  { value: "HealthPersonalCare", label: "健康個護" },
  { value: "Beauty", label: "美妝保養" },
  { value: "ToolsAndHomeImprovement", label: "工具家裝" },
  { value: "GroceryAndGourmetFood", label: "食品雜貨" },
  { value: "Apparel", label: "服飾配件" },
  { value: "Shoes", label: "鞋履手袋" },
  { value: "Luggage", label: "箱包旅遊" },
  { value: "SportsAndOutdoors", label: "運動戶外" },
  { value: "GardenAndOutdoor", label: "園藝庭院" },
  { value: "Automotive", label: "汽車用品" },
  { value: "ToysAndGames", label: "玩具遊戲" },
  { value: "Baby", label: "嬰幼兒" },
  { value: "PetSupplies", label: "寵物用品" },
  { value: "OfficeProducts", label: "辦公文具" },
  { value: "VideoGames", label: "電玩遊戲" },
  { value: "Books", label: "圖書" },
];

export const AMAZON_SEARCH_MIN_DISCOUNT_MAX = 99;

export const AMAZON_HISTORY_RETENTION_MAX_DAYS = 3650;

export type AmazonPublishSourceType = "camel" | "search" | "manual";

export interface AmazonPublishHistoryItem {
  id: string;
  source_type: AmazonPublishSourceType;
  asin: string | null;
  product_title: string;
  product_url: string | null;
  threads_post_id: string | null;
  threads_permalink: string | null;
  post_id: string | null;
  published_at: string;
  created_at: string;
}

export type AmazonPublishHistorySortBy =
  | "newest"
  | "oldest"
  | "title_asc"
  | "title_desc"
  | "source";

export type AmazonCreatorsSortBy =
  | ""
  | "Relevance"
  | "Price:LowToHigh"
  | "Price:HighToLow"
  | "Featured"
  | "AvgCustomerReviews"
  | "NewestArrivals";

export interface AmazonCreatorsLookupResponse {
  ok: boolean;
  item: AmazonCreatorsItemSummary | null;
  priceSummary: string | null;
  productInfoText: string | null;
  featuresText?: string | null;
  isOutOfStock: boolean;
  degraded: boolean;
  fallbackReason?: string | null;
  creatorsState: AmazonCreatorsRuntimeState;
  error?: string;
}

export const AMAZON_PREWARM_CATEGORIES: readonly AmazonCaSearchIndex[] = [
  "Electronics",
  "HomeAndKitchen",
  "HealthPersonalCare",
  "ToolsAndHomeImprovement",
  "Beauty",
] as const;

export interface AmazonCreatorsSearchResponse {
  ok: boolean;
  items: AmazonCreatorsItemSummary[];
  totalResultCount: number | null;
  itemPage: number;
  usedFallbackKeyword?: string | null;
  cached?: boolean;
  cachedAt?: string | null;
  degraded: boolean;
  fallbackReason?: string | null;
  creatorsState: AmazonCreatorsRuntimeState;
  error?: string;
}

export interface SystemStatus {
  crawlerEnabled: boolean;
  logRetentionDays: number;
  feedRetentionDays: number;
  threadsSyncLimit: number;
  geminiModel: string;
  geminiThinkingLevel: ThinkingLevel;
  geminiDefaultMaxLength: number;
  geminiWritingRules: string[];
  geminiFileSearch: GeminiFileSearchStatus;
  publishedPostsCount: number;
  amazonStyleReference: string;
  amazonWritingRules: string[];
  amazonCamelEnabled: boolean;
  amazonSearchDefaultCategory: AmazonCaSearchIndex;
  amazonSearchDefaultMinDiscount: number;
  amazonHistoryRetentionDays: number;
  amazonCreators: AmazonCreatorsRuntimeState;
  eventStyleReference: string;
  eventWritingRules: string[];
  flyerStyleReference: string;
  flyerWritingRules: string[];
  approvalSettings: ApprovalAutomationSettings;
  pendingApprovalsCount: number;
  todayApprovalGeneratedCount: number;
  pendingScheduledPostsCount?: number;
  autoRefreshThreadsToken: boolean;
  maxSourcesPerCron: number;
  authProtected: boolean;
  secrets: {
    geminiConfigured: boolean;
    threadsTokenConfigured: boolean;
    threadsAppSecretConfigured: boolean;
    threadsUserIdConfigured: boolean;
    adminPasswordConfigured: boolean;
    r2UploadsConfigured: boolean;
    amazonCreatorsConfigured: boolean;
    amazonCredentialIdConfigured: boolean;
    amazonCredentialSecretConfigured: boolean;
    amazonPartnerTagConfigured: boolean;
    amazonPartnerTag: string | null;
  };
  threadsToken: {
    source: "d1_refreshed" | "env_seed" | "missing";
    username: string | null;
    refreshedAt: string | null;
    expiresAt: string | null;
    daysRemaining: number | null;
  };
  quota: QuotaEstimate;
}

export type ScheduledPostStatus = "pending" | "publishing" | "published" | "failed" | "cancelled";

export interface ScheduledPostItem {
  id: string;
  status: ScheduledPostStatus;
  scheduled_for: string;
  content: string;
  channel_id: string | null;
  channel_name?: string | null;
  media_type: "TEXT" | "IMAGE";
  image_urls: string[];
  link_attachment: string | null;
  topic_tag: string | null;
  source_url: string | null;
  include_source_url: number;
  link_in_first_reply: number;
  source_url_prefix: string | null;
  thread_replies: string[];
  feed_item_id: string | null;
  approval_id: string | null;
  flipp_flyer_id: string | null;
  amazon_deal_id: string | null;
  published_post_id: string | null;
  threads_permalink: string | null;
  error_message: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}

export interface AnalyticsHourStat {
  hour: number;
  post_count: number;
  avg_views: number;
  total_views: number;
  avg_engagements: number;
  engagement_rate: number;
}

export interface AnalyticsSummary {
  range: {
    from: string;
    to: string;
    days: number;
    liveFetched: boolean;
    fromCache: boolean;
    backoffUntil?: string | null;
  };
  account: {
    followersCount: number;
    views: number;
    likes: number;
    replies: number;
    reposts: number;
    quotes: number;
    engagementRate: number;
    syncedAt: string | null;
  };
  byChannel: Array<{
    channel_id: string | null;
    channel_name: string;
    channel_icon: string;
    channel_color: string;
    post_count: number;
    views: number;
    likes: number;
    replies: number;
    reposts: number;
    quotes: number;
  }>;
  byHour?: AnalyticsHourStat[];
  snapshots: Array<{
    snapshot_date: string;
    followers_count: number;
    views: number;
    likes: number;
    replies: number;
    reposts: number;
    quotes: number;
  }>;
  errors?: string[];
}
