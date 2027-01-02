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

export const FEED_RETENTION_PAST_DAYS_MAX = 30;

export const FEED_RETENTION_OPTIONS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 1, label: "僅當日" },
  { days: 3, label: "最近 3 天" },
];

export const THREADS_SYNC_ALL = 0;
export const THREADS_SYNC_LIMIT_OPTIONS: readonly number[] = [100, THREADS_SYNC_ALL];

export {
  DEFAULT_GLOBAL_POST_STYLE,
  DEFAULT_POST_STYLE_PROFILES,
  MAX_POST_STYLE_PROFILES,
  MAX_STYLE_RULES_PER_SECTION,
  POST_STYLE_TARGET_OPTIONS,
  VALID_POST_STYLE_TARGETS,
  cloneDefaultGlobalPostStyle,
  cloneDefaultPostStyleProfiles,
  getPostStyleTargetLabel,
  inferFeedStyleTargetType,
  resolvePostStyleProfile,
  sanitizeGlobalPostStyle,
  sanitizePostStyleProfiles,
  type GlobalPostStyleConfig,
  type PostStyleProfile,
  type PostStyleTargetType,
} from "./postStyles";

export const WALMART_MIN_DISCOUNT_MAX = 99;
export const DEFAULT_WALMART_MIN_DISCOUNT = 30;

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
  | "do604_events"
  | "whats_on_netflix"
  | "gamerpower_pc_free_games";

export const EVENT_SOURCE_IDS = [
  "src_destination_vancouver",
  "src_604now_events",
  "src_vancity_events",
  "src_active_vancouver_events",
  "src_do604_events",
] as const;

export interface AmazonDeal {
  id: string;
  asin: string | null;
  title: string;
  price_summary: string;
  discount_pct: number | null;
  current_price: string | null;
  original_price: string | null;
  deal_badge: string | null;
  amazon_url: string | null;
  pub_date: string;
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
  // Client-only transient Creators API payload when launched directly from Product Search
  creators_item?: AmazonCreatorsItemSummary | null;
  // Client-only transient pre-filled extra promo options when launched from Curated Deals
  initial_deal_options?: AmazonDealOptions | null;
  curated_source_url?: string | null;
  camel_url?: string | null;
  publish_source_type?: AmazonPublishSourceType;
  curated_meta?: {
    hasCoupon?: boolean;
    couponAmount?: number | null;
    couponPercentOff?: number | null;
    hasPromoCode?: boolean;
    promoCode?: string | null;
    targetFinalPrice?: number | null;
  } | null;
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
  | "walmart"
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
  merged_ids?: string[];
  merged_sources?: string[];
  merged_items?: FeedItem[];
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
  topic_tag: string;
  source_url: string | null;
  include_source_url: boolean;
  link_in_first_reply?: boolean;
  articleEnriched?: boolean;
  style_profile_id?: string | null;
  style_profile_name?: string | null;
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
  /** Final price after applying the page coupon (numeric string, e.g. "134.89"); used to compute "$X OFF" */
  couponFinalPrice?: string;
  usePromoCode?: boolean;
  promoCode?: string;
  /** Discount dollar amount from the checkout promo code (numeric string, e.g. "95"); used to compute "X% OFF" */
  promoDiscountAmount?: string;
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

export type AmazonCuratedLiveStatus =
  | "active"
  | "verify_promo"
  | "price_increased"
  | "expired"
  | "out_of_stock"
  | "unchecked";

export interface AmazonCuratedLiveCheck {
  status: AmazonCuratedLiveStatus;
  checkedAt: string;
  livePrice: number | null;
  livePriceDisplay: string | null;
  liveOriginalPrice: number | null;
  liveOriginalPriceDisplay: string | null;
  liveSavingsPercent: number | null;
  isOutOfStock: boolean;
  availability: string | null;
  priceDelta: number | null;
  statusNote: string;
  creatorsItem?: AmazonCreatorsItemSummary | null;
}

export interface AmazonCuratedDealItem {
  id: number;
  asin: string;
  title: string;
  rawTitle: string;
  postUrl: string;
  amazonUrl: string;
  imageUrl: string | null;
  publishedAt: string;
  categories: string[];
  dealPrice: number | null;
  dealPriceDisplay: string | null;
  listingPrice: number | null;
  listingPriceDisplay: string | null;
  originalPrice: number | null;
  originalPriceDisplay: string | null;
  savingsAmount: number | null;
  discountPercent: number | null;
  hasCoupon: boolean;
  couponFinalPrice: string | null;
  couponAmount: number | null;
  couponPercentOff: number | null;
  couponNote: string | null;
  promoCode: string | null;
  otherPromoNote: string | null;
  primeOnly: boolean;
  summaryText: string;
  publishCount?: number;
  lastPublishedAt?: string | null;
  liveCheck?: AmazonCuratedLiveCheck | null;
}

export interface AmazonCuratedDealsResponse {
  ok: boolean;
  sourceName: string;
  sourceUrl: string;
  items: AmazonCuratedDealItem[];
  fetchedAt: string | null;
  expiresAt: string | null;
  cached: boolean;
  stale?: boolean;
  todayDate?: string;
  liveCheckedCount?: number;
  liveCheckNote?: string | null;
  error?: string | null;
}

export interface AmazonCamelDealItem {
  id: string;
  asin: string;
  title: string;
  rawTitle: string;
  priceSummary: string;
  discountPercent: number | null;
  savingsAmount: number | null;
  currentPrice: number | null;
  originalPrice: number | null;
  currentPriceDisplay: string | null;
  originalPriceDisplay: string | null;
  savingsDisplay: string | null;
  camelUrl: string;
  amazonUrl: string;
  imageUrl: string | null;
  brand: string | null;
  dealBadge: string | null;
  features: string[];
  isOutOfStock: boolean;
  pubDate: string;
  fetchedDate: string;
  fetchedAt: string;
  enrichedAt: string | null;
  creatorsItem?: AmazonCreatorsItemSummary | null;
  publishCount?: number;
  lastPublishedAt?: string | null;
}

export interface AmazonCamelDealsResponse {
  ok: boolean;
  sourceName: string;
  sourceUrl: string;
  todayDate: string;
  items: AmazonCamelDealItem[];
  fetchedAt: string | null;
  cached: boolean;
  prunedCount?: number;
  enrichedCount?: number;
  error?: string | null;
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
  { value: "LuxuryBeauty", label: "奢華美妝" },
  { value: "Jewelry", label: "珠寶首飾" },
  { value: "Watches", label: "手錶腕錶" },
  { value: "Industrial", label: "工業科研" },
  { value: "MusicalInstruments", label: "樂器音響" },
  { value: "Software", label: "軟體程式" },
  { value: "MobileApps", label: "應用程式" },
  { value: "KindleStore", label: "Kindle 電子書" },
  { value: "ForeignBooks", label: "英文圖書" },
  { value: "MoviesAndTV", label: "電影與電視" },
  { value: "Music", label: "音樂專輯" },
  { value: "Classical", label: "古典音樂" },
  { value: "VHS", label: "VHS 錄影帶" },
  { value: "Handmade", label: "手作工藝" },
  { value: "GiftCards", label: "禮品卡" },
  { value: "EverythingElse", label: "其他雜項" },
];

export const AMAZON_SEARCH_MIN_DISCOUNT_MAX = 99;

export const PRODUCT_HISTORY_RETENTION_MAX_DAYS = 3650;

export type ProductPublishPlatform = "amazon" | "walmart";

export type AmazonPublishSourceType = "search" | "curated" | "camel" | "manual";
export type WalmartFeedKind = "clearance" | "rollback";
export type WalmartPublishSourceType = "clearance" | "rollback" | "roundup";
export type ProductPublishSourceType = AmazonPublishSourceType | WalmartPublishSourceType;

export interface ProductPublishHistoryItem {
  id: string;
  platform: ProductPublishPlatform;
  source_type: ProductPublishSourceType;
  product_code: string | null;
  product_title: string;
  product_url: string | null;
  threads_post_id: string | null;
  threads_permalink: string | null;
  post_id: string | null;
  published_at: string;
  created_at: string;
}

export type ProductPublishHistorySortBy =
  | "newest"
  | "oldest"
  | "title_asc"
  | "title_desc"
  | "platform"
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

/** Translates English Walmart popularity flags (e.g. "500+ bought in past month") into Traditional Chinese */
export function formatWalmartFlagZh(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const boughtMatch = s.match(/^([0-9.,]+\s*[KkMm]?\+?)\s*bought\s+in\s+(?:the\s+)?past\s+month$/i);
  if (boughtMatch?.[1]) {
    const qty = boughtMatch[1].replace(/\s+/g, "").toUpperCase();
    return `上月 ${qty} 人購買`;
  }
  const boughtSinceMatch = s.match(/^([0-9.,]+\s*[KkMm]?\+?)\s*bought\s+since\s+yesterday$/i);
  if (boughtSinceMatch?.[1]) {
    const qty = boughtSinceMatch[1].replace(/\s+/g, "").toUpperCase();
    return `昨日以來 ${qty} 人購買`;
  }
  return s;
}

export interface WalmartClearanceItem {
  usItemId: string;
  title: string;
  brand: string | null;
  productUrl: string;
  imageUrl: string | null;
  priceAmount: number | null;
  priceDisplay: string | null;
  wasPriceAmount: number | null;
  wasPriceDisplay: string | null;
  savingsAmount: number | null;
  savingsDisplay: string | null;
  discountPercent: number | null;
  sellerName: string | null;
  soldByWalmart: boolean;
  inStock: boolean;
  availabilityDisplay: string | null;
  averageRating: number | null;
  reviewCount: number | null;
  flag: string | null;
  feedKind?: WalmartFeedKind;
}

export interface WalmartClearanceResponse {
  ok: boolean;
  feedKind?: WalmartFeedKind;
  items: WalmartClearanceItem[];
  publishedCounts: Record<string, number>;
  lastPublishedAt?: Record<string, string>;
  cached: boolean;
  stale?: boolean;
  fetchedAt: string | null;
  expiresAt: string | null;
  blockedByVerification?: boolean;
  cooldownUntil?: string | null;
  error?: string | null;
  sourceUrl: string;
}

// ========================
// Real-Time Flights (SerpApi Google Flights + Optional HasData Backup)
// ========================

export type FlightSearchMode = "explore" | "one_way" | "round_trip" | "calendar";
export type FlightTripType = "round_trip" | "one_way";
export type FlightWarmupMode = "off" | "round_trip" | "both";
export type FlightProvider = "serpapi" | "hasdata";
export type FlightOriginAirport = "YVR" | "YXX";
export type FlightTravelClass = 1 | 2 | 3 | 4; // 1 Economy, 2 Premium Economy, 3 Business, 4 First
export type FlightStopsFilter = 0 | 1 | 2 | 3; // 0 Any, 1 Nonstop, 2 <=1 stop, 3 <=2 stops
export type FlightExploreDuration = 1 | 2 | 3; // 1 Weekend, 2 1 week, 3 2 weeks

export const FLIGHT_SERPAPI_FREE_MONTHLY_LIMIT = 250;
export const FLIGHT_HASDATA_FREE_MONTHLY_CREDITS = 1000;
export const FLIGHT_HASDATA_CREDITS_PER_SEARCH = 15;

export const FLIGHT_ORIGIN_PRESETS: ReadonlyArray<{ code: FlightOriginAirport; label: string }> = [
  { code: "YVR", label: "溫哥華 (YVR)" },
  { code: "YXX", label: "亞博斯福 (YXX)" },
];

export const FLIGHT_EXPLORE_REGION_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  kgmid: string | null;
}> = [
  { id: "global", label: "全球", kgmid: null },
  { id: "asia", label: "亞洲", kgmid: "/m/0j0k" },
  { id: "japan", label: "日本", kgmid: "/m/03_3d" },
  { id: "taiwan", label: "台灣", kgmid: "/m/06f32" },
  { id: "europe", label: "歐洲", kgmid: "/m/02j9z" },
  { id: "usa", label: "美國", kgmid: "/m/09c7w0" },
  { id: "canada", label: "加拿大", kgmid: "/m/0d060g" },
  { id: "mexico", label: "墨西哥", kgmid: "/m/0b90_r" },
];

export const FLIGHT_POPULAR_DESTINATIONS: ReadonlyArray<{
  code: string;
  city: string;
  region: string;
}> = [
  { code: "TYO", city: "東京", region: "亞洲" },
  { code: "KIX", city: "大阪", region: "亞洲" },
  { code: "TPE", city: "台北", region: "亞洲" },
  { code: "HKG", city: "香港", region: "亞洲" },
  { code: "ICN", city: "首爾", region: "亞洲" },
  { code: "SIN", city: "新加坡", region: "亞洲" },
  { code: "BKK", city: "曼谷", region: "亞洲" },
  { code: "YYZ", city: "多倫多", region: "美加" },
  { code: "YYC", city: "卡加利", region: "美加" },
  { code: "YUL", city: "蒙特婁", region: "美加" },
  { code: "LAX", city: "洛杉磯", region: "美加" },
  { code: "SFO", city: "舊金山", region: "美加" },
  { code: "LAS", city: "拉斯維加斯", region: "美加" },
  { code: "HNL", city: "檀香山", region: "美加" },
  { code: "CUN", city: "坎昆", region: "拉美" },
  { code: "LHR", city: "倫敦", region: "歐洲" },
  { code: "CDG", city: "巴黎", region: "歐洲" },
];

export interface FlightPriceInsights {
  lowestPrice: number | null;
  priceLevel: "low" | "typical" | "high" | null;
  typicalPriceRange: [number, number] | null;
}

export interface FlightExploreDestination {
  id: string;
  originCode: string;
  destinationCode: string | null;
  destinationId: string | null;
  cityName: string;
  country: string | null;
  thumbnail: string | null;
  tripType: FlightTripType;
  startDate: string | null;
  endDate: string | null;
  price: number;
  currency: string;
  flightDurationMinutes: number | null;
  stops: number | null;
  airline: string | null;
  airlineCode: string | null;
  hotelPrice: number | null;
  googleFlightsUrl: string;
}

export interface FlightOfferLayover {
  id: string;
  name: string;
  duration: number;
  overnight?: boolean;
}

export interface FlightOfferLeg {
  departureAirportCode: string;
  departureAirportName: string;
  departureTime: string;
  arrivalAirportCode: string;
  arrivalAirportName: string;
  arrivalTime: string;
  durationMinutes: number;
  airline: string;
  airlineLogo: string | null;
  flightNumber: string | null;
  travelClass: string | null;
  overnight?: boolean;
}

export interface FlightOffer {
  id: string;
  originCode: string;
  destinationCode: string;
  tripType: FlightTripType;
  outboundDate: string;
  returnDate: string | null;
  price: number;
  currency: string;
  airlines: string[];
  airlineLogo: string | null;
  stops: number;
  totalDurationMinutes: number | null;
  departureTime: string | null;
  arrivalTime: string | null;
  legs: FlightOfferLeg[];
  layovers: FlightOfferLayover[];
  extensions: string[];
  travelClass: string | null;
  isBestFlight: boolean;
  googleFlightsUrl: string;
}

export interface FlightCalendarEntry {
  id: string;
  originCode: string;
  destinationCode: string;
  tripType: FlightTripType;
  outboundDate: string;
  returnDate: string | null;
  price: number;
  currency: string;
  isLowPrice: boolean;
  googleFlightsUrl: string;
}

export interface FlightQuotaStatus {
  serpapi: {
    configured: boolean;
    source: "d1_encrypted" | "env" | "missing";
    planName: string | null;
    accountStatus: string | null;
    monthlyLimit: number;
    usedThisMonth: number;
    remainingThisMonth: number;
    usedToday: number;
    dailyMaxAverage: number;
    dailySafeRemaining: number;
    daysLeftInCycle: number;
    renewalDate: string | null;
    thisHourSearches: number | null;
    hourlyLimit: number | null;
    accountSyncedAt: string | null;
    accountError: string | null;
  };
  hasdata: {
    configured: boolean;
    source: "d1_encrypted" | "env" | "missing";
    monthlyCreditsLimit: number;
    creditsPerSearch: number;
    usedCreditsThisMonth: number;
    remainingCreditsEstimated: number;
    remainingSearchesEstimated: number;
    usedSearchesToday: number;
  };
  combined: {
    totalRemainingSearches: number;
    warmupMode: FlightWarmupMode;
    warmupDailyCost: number;
    manualDailySafeBudget: number;
    cacheTtlMinutes: number;
    activeCacheCount: number;
  };
}

export interface FlightSearchRequest {
  mode: FlightSearchMode;
  origin?: string;
  destination?: string;
  tripType?: FlightTripType;
  outboundDate?: string;
  returnDate?: string;
  dateRangeStart?: string;
  dateRangeEnd?: string;
  roundTripDays?: number;
  month?: number; // 0 = next 6 months, 1..12
  travelDuration?: FlightExploreDuration;
  arrivalAreaId?: string | null;
  stops?: FlightStopsFilter;
  travelClass?: FlightTravelClass;
  maxPrice?: number | null;
  force?: boolean;
}

export interface FlightSearchResponse {
  ok: boolean;
  mode: FlightSearchMode;
  provider: FlightProvider | null;
  cached: boolean;
  stale?: boolean;
  fetchedAt: string | null;
  expiresAt: string | null;
  googleFlightsUrl: string | null;
  exploreItems?: FlightExploreDestination[];
  offers?: FlightOffer[];
  calendarEntries?: FlightCalendarEntry[];
  priceInsights?: FlightPriceInsights | null;
  quota: FlightQuotaStatus;
  warning?: string | null;
  error?: string | null;
}

export interface FlightCachedExploreBundle {
  ok: boolean;
  roundTrip: {
    items: FlightExploreDestination[];
    fetchedAt: string | null;
    expiresAt: string | null;
    stale: boolean;
    googleFlightsUrl: string | null;
  };
  oneWay: {
    items: FlightExploreDestination[];
    fetchedAt: string | null;
    expiresAt: string | null;
    stale: boolean;
    googleFlightsUrl: string | null;
  };
  quota: FlightQuotaStatus;
}

export interface FlightPostDraftItem {
  id: string;
  mode: FlightSearchMode;
  originCode: string;
  destinationCode: string | null;
  destinationLabel: string;
  country: string | null;
  tripType: FlightTripType;
  outboundDate: string | null;
  returnDate: string | null;
  price: number;
  currency: string;
  airline: string | null;
  stops: number | null;
  durationMinutes: number | null;
  travelClass: string | null;
  priceInsights?: FlightPriceInsights | null;
  thumbnail: string | null;
  googleFlightsUrl: string;
  extraDetails?: string | null;
}

export interface SystemStatus {
  crawlerEnabled: boolean;
  eventClusterEnabled: boolean;
  feedFilterKeywords: string[];
  logRetentionDays: number;
  feedRetentionPastDays: number;
  feedRetentionDays: number;
  threadsSyncLimit: number;
  geminiModel: string;
  geminiThinkingLevel: ThinkingLevel;
  geminiDefaultMaxLength: number;
  globalPostStyle: import("./postStyles").GlobalPostStyleConfig;
  postStyleProfiles: import("./postStyles").PostStyleProfile[];
  publishedPostsCount: number;
  amazonSearchDefaultCategory: AmazonCaSearchIndex;
  amazonSearchDefaultMinDiscount: number;
  amazonCreators: AmazonCreatorsRuntimeState;
  walmartDefaultMinDiscount: number;
  flightDefaultOrigin: FlightOriginAirport;
  flightDailyWarmupMode: FlightWarmupMode;
  flightCacheTtlMinutes: number;
  productHistoryRetentionDays: number;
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
    serpapiConfigured: boolean;
    serpapiSource: "d1_encrypted" | "env" | "missing";
    hasdataConfigured: boolean;
    hasdataSource: "d1_encrypted" | "env" | "missing";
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
