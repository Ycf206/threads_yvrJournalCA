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

export const THREADS_SYNC_LIMIT_OPTIONS: readonly number[] = [20, 30, 50, 100];

export const DEFAULT_WRITING_RULES: readonly string[] = [
  "必須使用流暢自然的繁體中文書面語撰寫，切勿使用廣東話口語字詞（如：係、嘅、唔、咁、啲、喺、咗、咩）",
];

export type SourceType = "rss" | "html" | "amazon";

export type CustomParserType =
  | "translink_alerts"
  | "translink_banner"
  | "eventbrite_jsonld"
  | "destination_vancouver"
  | "six04now_events"
  | "flipp_flyers"
  | "tnt_eflyer";

export type FeedItemStatus = "new" | "drafted" | "published" | "archived";

export type PostStatus = "draft" | "published" | "failed";

export type EmojiLevel = "none" | "light" | "moderate" | "high";

export type PostTone = "casual" | "serious" | "concise" | "energetic";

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
    description: "親切自然、輕鬆好讀的書面語，適合生活、美食與活動分享",
    promptRule:
      "語氣日常隨和、親切自然，像熟悉溫哥華生活的朋友在分享資訊，行文流暢有溫度，結尾可自然帶出輕鬆的互動提問。",
  },
  {
    id: "serious",
    label: "嚴肅專業",
    description: "客觀克制、準確持平的新聞口吻，適合時事、政策與突發事件",
    promptRule:
      "語氣嚴肅專業、客觀克制且準確，不誇張、不嬉笑，以清晰的事實脈絡與重點整理呈現，展現公信力。",
  },
  {
    id: "concise",
    label: "快訊精簡",
    description: "開門見山、條列時間地點影響，適合交通警報與即時公告",
    promptRule:
      "語氣簡潔俐落、開門見山，優先列出時間、地點、影響範圍與應對建議，減少鋪陳與贅字。",
  },
  {
    id: "energetic",
    label: "優惠活潑",
    description: "節奏明快、突出價格折扣與期限，適合超市傳單與購物優惠",
    promptRule:
      "語氣明快有吸引力、真誠不浮誇，開頭突出商店名稱、核心折扣與優惠期限，方便讀者一眼掌握重點。",
  },
];

export const EMOJI_LEVEL_LABELS: Record<EmojiLevel, string> = {
  none: "不使用",
  light: "少量點綴",
  moderate: "適度使用",
  high: "豐富活潑",
};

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
  fridayOnly?: boolean;
  // HTML scraper options
  itemSelector?: string;
  linkPattern?: string;
  excludePattern?: string;
  // Amazon Creators API options
  keywords?: string;
  searchIndex?: string;
  minSavingPercent?: number;
  marketplace?: string;
  partnerTag?: string;
  sortBy?: string;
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
  channel_id: string | null;
  tone: PostTone;
  content: string;
  media_type: "TEXT" | "IMAGE";
  image_url: string | null;
  topic_tag: string;
  source_url: string | null;
  include_source_url: boolean;
  pastPostsUsed?: number;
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
  amazonMarketplace: string;
  amazonCredentialVersion: string;
  amazonPartnerTag: string;
  autoRefreshThreadsToken: boolean;
  maxSourcesPerCron: number;
  authProtected: boolean;
  secrets: {
    geminiConfigured: boolean;
    amazonConfigured: boolean;
    amazonPartnerTagConfigured: boolean;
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
  totals: {
    publishedPosts: number;
    views: number;
    likes: number;
    replies: number;
    reposts: number;
    quotes: number;
    shares: number;
    engagementRate: number;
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
