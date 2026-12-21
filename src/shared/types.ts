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
  "活動",
  "交通",
  "購物",
  "餐飲",
];

export const FEED_RETENTION_OPTIONS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 1, label: "僅當日" },
  { days: 3, label: "最近 3 天" },
];

export const PAST_POSTS_LIMIT_OPTIONS: readonly number[] = [10, 20, 30, 50, 100];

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

export type SourceType = "rss" | "html";

export type CustomParserType =
  | "translink_alerts"
  | "translink_banner"
  | "destination_vancouver"
  | "six04now_events"
  | "vancity_events"
  | "active_vancouver_events";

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
}

export type FeedItemStatus = "new" | "drafted" | "published" | "archived";

export type PostStatus = "draft" | "published" | "failed";

export type EmojiLevel = "none" | "light" | "moderate" | "high";

export type PostTone = "casual" | "serious";

export interface PostToneOption {
  id: PostTone;
  label: string;
  description: string;
  promptRule: string;
}

export const POST_TONE_OPTIONS: readonly PostToneOption[] = [
  {
    id: "casual",
    label: "日常隨和",
    description: "親切自然、輕鬆好讀的書面語，適合生活、美食、活動與優惠分享",
    promptRule:
      "語氣日常隨和、親切自然，像熟悉溫哥華生活的朋友在分享資訊，行文流暢有溫度。",
  },
  {
    id: "serious",
    label: "嚴肅專業",
    description: "客觀克制、準確持平的新聞口吻，適合時事、政策、召回與突發事件",
    promptRule:
      "語氣嚴肅專業、客觀克制且準確，不誇張、不嬉笑，以清晰的事實脈絡呈現，展現公信力。",
  },
];

export type PostDetailLevel = "concise" | "standard" | "detailed";

export interface PostDetailOption {
  id: PostDetailLevel;
  label: string;
  description: string;
  promptRule: string;
}

export const POST_DETAIL_OPTIONS: readonly PostDetailOption[] = [
  {
    id: "concise",
    label: "精簡快報",
    description: "2–3 行直擊核心重點與最關鍵數字，少鋪陳",
    promptRule:
      "篇幅精簡俐落（約 2–3 行、80–180 字內），開門見山直擊核心結論與最關鍵的價格／時間／地點，刪除鋪陳與多餘形容詞。",
  },
  {
    id: "standard",
    label: "標準",
    description: "平衡重點摘要與關鍵數據，適合大多數資訊帖文",
    promptRule:
      "篇幅適中，清楚交代重點並保留原文核心數據（價格、日期、地點、品牌／單位），結構清晰易讀。",
  },
  {
    id: "detailed",
    label: "詳盡數據",
    description: "完整提取原文價格對比、日期時段、地點與方式等具體細節",
    promptRule:
      "請充分善用字數上限，盡可能完整保留並條理呈現原文中的所有關鍵數據與實用細節——包括具體金額、原價／平時價格對比、折扣幅度、適用日期與時段、城市／地點、航空公司／品牌名稱、訂購或參加方式與注意事項，切勿用籠統說法略過具體數字。",
  },
];

export const GEMINI_QUICK_REFINE_CHIPS: ReadonlyArray<{ label: string; instruction: string }> = [
  {
    label: "補原文數據",
    instruction:
      "請從原文補充更多具體數據與細節（例如確切價格、原價對比、適用日期、地點、航空／品牌或訂購方式），不要只寫籠統摘要。",
  },
  {
    label: "改列點",
    instruction: "請改用清晰的重點條列格式整理內容，讓讀者一眼看懂重點與數據。",
  },
  {
    label: "更精簡",
    instruction: "請精簡壓縮至 2–3 行重點快報，只保留最核心事實與關鍵數字。",
  },
  {
    label: "吸睛開頭",
    instruction: "請重寫第一句開頭，讓開場更有吸引力與資訊亮點，同時保留核心事實與數據。",
  },
];

export const EMOJI_LEVEL_LABELS: Record<EmojiLevel, string> = {
  none: "不使用",
  light: "少量",
  moderate: "少量",
  high: "少量",
};

export const EMOJI_LEVEL_OPTIONS: ReadonlyArray<{ id: EmojiLevel; label: string }> = [
  { id: "none", label: "不使用" },
  { id: "light", label: "少量" },
];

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
  emoji_level: EmojiLevel;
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
  is_event?: number;
  event_start_date?: string | null;
  event_end_date?: string | null;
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

/** Transient draft object passed to PostEditorModal before publishing directly to Threads */
export interface PostComposeDraft {
  feed_item_id: string | null;
  feed_title: string | null;
  feed_url?: string | null;
  channel_id: string | null;
  tone: PostTone;
  detail_level?: PostDetailLevel;
  emoji_level?: EmojiLevel;
  content: string;
  media_type: "TEXT" | "IMAGE";
  image_url: string | null;
  topic_tag: string;
  source_url: string | null;
  include_source_url: boolean;
  pastPostsUsed?: number;
  articleEnriched?: boolean;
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
  fetched_at: string;
  updated_at: string;
}

/** Optional extra discount options for Amazon deal post generation */
export interface AmazonDealOptions {
  usePromoCode?: boolean;
  promoCode?: string;
  promoDiscount?: string;
  useCoupon?: boolean;
  couponSavings?: string;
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

export interface SystemStatus {
  crawlerEnabled: boolean;
  logRetentionDays: number;
  feedRetentionDays: number;
  threadsSyncLimit: number;
  geminiModel: string;
  geminiThinkingLevel: ThinkingLevel;
  geminiUsePastPosts: boolean;
  geminiPastPostsLimit: number;
  geminiDefaultTone: PostTone;
  geminiDefaultEmoji: EmojiLevel;
  geminiDefaultMaxLength: number;
  geminiWritingRules: string[];
  publishedPostsCount: number;
  amazonStyleReference: string;
  amazonWritingRules: string[];
  eventStyleReference: string;
  eventWritingRules: string[];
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
