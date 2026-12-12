export type FrequencyMinutes = 10 | 60 | 360 | 720 | 1440;

export const ALLOWED_FREQUENCIES: readonly FrequencyMinutes[] = [10, 60, 360, 720, 1440];

export const FREQUENCY_LABELS: Record<FrequencyMinutes, string> = {
  10: "10 分鐘",
  60: "1 小時",
  360: "6 小時",
  720: "12 小時",
  1440: "1 天",
};

export type SourceType = "rss" | "html" | "amazon";

export type FeedItemStatus = "new" | "drafted" | "published" | "archived";

export type PostStatus =
  | "draft"
  | "pending_approval"
  | "approved"
  | "published"
  | "rejected"
  | "failed";

export type EmojiLevel = "none" | "light" | "moderate" | "high";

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
    label: "Gemini 4 Hydrogen（推薦 · 免費額度可用 · 快速高產出）",
    tier: "free",
    defaultThinkingLevel: "low",
    supportedThinkingLevels: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite（免費額度最高 · 超低延遲）",
    tier: "free",
    defaultThinkingLevel: "minimal",
    supportedThinkingLevels: ["minimal", "low", "medium", "high"],
  },
  {
    id: "gemini-4-carbon",
    label: "Gemini 4 Carbon（高階推理 · 需付費 API 方案）",
    tier: "paid",
    defaultThinkingLevel: "medium",
    supportedThinkingLevels: ["low", "medium", "high"],
  },
  {
    id: "gemini-4-neon",
    label: "Gemini 4 Neon（深度推理 · 需付費 API 方案）",
    tier: "paid",
    defaultThinkingLevel: "high",
    supportedThinkingLevels: ["low", "medium", "high", "xhigh"],
  },
];

export const THINKING_LEVEL_LABELS: Record<ThinkingLevel, string> = {
  minimal: "Minimal（極速 / 最省 Token）",
  low: "Low（低思考 · 推薦日常生成）",
  medium: "Medium（中等推理）",
  high: "High（深度思考）",
  xhigh: "XHigh（最高深度推理）",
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
  type: SourceType;
  url: string;
  fallback_url: string | null;
  channel_id: string | null;
  channel_name?: string | null;
  channel_icon?: string | null;
  channel_color?: string | null;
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
  post_count?: number;
  pending_post_id?: string | null;
}

export interface Post {
  id: string;
  feed_item_id: string | null;
  channel_id: string | null;
  channel_name?: string | null;
  channel_icon?: string | null;
  channel_color?: string | null;
  style_id: string | null;
  style_name?: string | null;
  feed_title?: string | null;
  content: string;
  media_type: "TEXT" | "IMAGE";
  image_url: string | null;
  topic_tag: string | null;
  source_url: string | null;
  status: PostStatus;
  approval_note: string | null;
  approved_at: string | null;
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
  geminiModel: string;
  geminiThinkingLevel: ThinkingLevel;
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
  totals: {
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
    engagementRate: number;
    followersCount: number;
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
  recentPublished: Array<{
    id: string;
    content: string;
    published_at: string;
    channel_name: string;
    channel_icon: string;
    views: number;
    likes: number;
    replies: number;
    reposts: number;
    quotes: number;
    threads_permalink: string | null;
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
}
