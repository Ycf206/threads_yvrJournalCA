import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Award,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  EyeOff,
  Filter,
  Flame,
  Layers,
  LayoutGrid,
  Loader2,
  PackageCheck,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import {
  AMAZON_CREATORS_SEARCH_CATEGORIES,
  AMAZON_SEARCH_MIN_DISCOUNT_MAX,
  type AmazonCaSearchIndex,
  type AmazonCreatorsItemSummary,
  type AmazonCreatorsRuntimeState,
  type AmazonCreatorsSortBy,
  type AmazonDeal,
  type PostComposeDraft,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime, getVisiblePageNumbers, scrollToListTop } from "../utils";

interface AmazonOfficialSearchPanelProps {
  creatorsState: AmazonCreatorsRuntimeState;
  defaultCategory: AmazonCaSearchIndex;
  defaultMinDiscount: number;
  historyRefreshKey?: number;
  onSelectItemForEditor: (syntheticDeal: AmazonDeal) => void;
  onOpenRoundupComposer?: (draft: PostComposeDraft) => void;
  onStateChange: (nextState: AmazonCreatorsRuntimeState) => void;
  onOpenSettings?: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

type AmazonUiSortBy = AmazonCreatorsSortBy | "Discount:HighToLow";

function resolveApiSortBy(sortBy: AmazonUiSortBy, keywords: string): AmazonCreatorsSortBy {
  if (sortBy === "Discount:HighToLow") {
    return keywords.trim() ? "Relevance" : "Featured";
  }
  return sortBy;
}

const SORT_OPTIONS: ReadonlyArray<{ value: AmazonUiSortBy; label: string }> = [
  { value: "Featured", label: "官方精選" },
  { value: "Discount:HighToLow", label: "折扣：高至低" },
  { value: "Relevance", label: "相關度" },
  { value: "Price:LowToHigh", label: "價格：低至高" },
  { value: "Price:HighToLow", label: "價格：高至低" },
  { value: "AvgCustomerReviews", label: "評分優先" },
  { value: "NewestArrivals", label: "最新上架" },
];

const DISCOUNT_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: "折扣：不限" },
  { value: 10, label: "折扣 ≥ 10%" },
  { value: 15, label: "折扣 ≥ 15%" },
  { value: 20, label: "折扣 ≥ 20%" },
  { value: 25, label: "折扣 ≥ 25%" },
  { value: 30, label: "折扣 ≥ 30%" },
  { value: 40, label: "折扣 ≥ 40%" },
  { value: 50, label: "折扣 ≥ 50%" },
  { value: 60, label: "折扣 ≥ 60%" },
  { value: 70, label: "折扣 ≥ 70%" },
];

const SEARCH_PAGE_SIZE_OPTIONS = [5, 10] as const;
type SearchPageSize = (typeof SEARCH_PAGE_SIZE_OPTIONS)[number];

const HIDE_OOS_SEARCH_STORAGE_KEY = "yvr_amazon_search_hide_out_of_stock_v1";
const HIDE_PUBLISHED_SEARCH_STORAGE_KEY = "yvr_amazon_search_hide_published_v1";
const SEARCH_PAGE_SIZE_STORAGE_KEY = "yvr_amazon_search_page_size_v1";
const SEARCH_MIN_DISCOUNT_STORAGE_KEY = "yvr_amazon_search_min_discount_v1";
const MIN_CREATORS_FOREGROUND_GAP_MS = 1300;
const MIN_CREATORS_PREFETCH_GAP_MS = 1500;
const PREFETCH_START_DELAY_MS = 1800;

// Module-level strict serial queue across foreground & background queries:
// waits for any in-flight HTTP request to finish AND enforces post-completion spacing for uncached
// Amazon calls so rapid category switches never overlap inside Amazon's 1 TPS window.
let creatorsNetworkQueue: Promise<void> = Promise.resolve();
let lastUncachedCreatorsDoneMs = 0;

async function runSerializedCreatorsSearch<T extends { cached?: boolean }>(
  shouldContinue: () => boolean,
  minGapMs: number,
  run: () => Promise<T>
): Promise<T | null> {
  if (!shouldContinue()) return null;

  const prev = creatorsNetworkQueue;
  let release!: () => void;
  creatorsNetworkQueue = new Promise<void>((resolve) => {
    release = resolve;
  });

  try {
    await prev.catch(() => {});
    if (!shouldContinue()) return null;

    if (lastUncachedCreatorsDoneMs > 0) {
      const elapsed = Date.now() - lastUncachedCreatorsDoneMs;
      if (elapsed < minGapMs) {
        await new Promise((resolve) => window.setTimeout(resolve, minGapMs - elapsed));
      }
      if (!shouldContinue()) return null;
    }

    const res = await run();
    if (!res.cached) {
      lastUncachedCreatorsDoneMs = Date.now();
    }
    return res;
  } finally {
    release();
  }
}

function readPersistedSearchHideOutOfStock(): boolean {
  try {
    return window.localStorage.getItem(HIDE_OOS_SEARCH_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function readPersistedSearchHidePublished(): boolean {
  try {
    return window.localStorage.getItem(HIDE_PUBLISHED_SEARCH_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function readPersistedSearchPageSize(): SearchPageSize {
  try {
    const val = Number(window.localStorage.getItem(SEARCH_PAGE_SIZE_STORAGE_KEY));
    if (val === 5 || val === 10) return val;
  } catch {
    // Ignore storage quota / private-mode errors
  }
  return 10;
}

function readPersistedSearchMinDiscount(fallback: number): number {
  try {
    const raw = window.localStorage.getItem(SEARCH_MIN_DISCOUNT_STORAGE_KEY);
    if (raw !== null && raw.trim() !== "") {
      const val = Math.round(Number(raw));
      if (Number.isFinite(val)) {
        return Math.max(0, Math.min(AMAZON_SEARCH_MIN_DISCOUNT_MAX, val));
      }
    }
  } catch {
    // Ignore storage quota / private-mode errors
  }
  return Math.max(0, Math.min(AMAZON_SEARCH_MIN_DISCOUNT_MAX, Math.round(fallback)));
}

function getRequiredApiPages(
  uiPage: number,
  pageSize: SearchPageSize
): { apiPages: number[]; sliceStart: number; sliceCount: number } {
  const startIdx = (uiPage - 1) * pageSize;
  const endIdx = startIdx + pageSize;
  const firstApiPage = Math.max(1, Math.min(10, Math.floor(startIdx / 10) + 1));
  const lastApiPage = Math.max(firstApiPage, Math.min(10, Math.floor((endIdx - 1) / 10) + 1));
  const apiPages: number[] = [];
  for (let p = firstApiPage; p <= lastApiPage; p++) {
    apiPages.push(p);
  }
  return {
    apiPages,
    sliceStart: startIdx - (firstApiPage - 1) * 10,
    sliceCount: pageSize,
  };
}

interface SearchCacheEntry {
  items: AmazonCreatorsItemSummary[];
  totalResultCount: number | null;
  itemPage: number;
  usedFallbackKeyword: string | null;
  fetchedAt: number;
}

// Frontend session cache (20 min TTL, keyed per 10-item Amazon Creators API page)
// so switching categories or changing pageSize (5 / 10 / 20) reuses cached pages
// and avoids tripping Amazon Creators API 1 TPS rate limits.
const SEARCH_CACHE_TTL_MS = 20 * 60 * 1000;
const searchResultCache = new Map<string, SearchCacheEntry>();

function buildCacheKey(params: {
  searchIndex: string;
  keywords: string;
  minDiscount: number;
  sortBy: AmazonCreatorsSortBy;
  apiPage: number;
}): string {
  return [
    params.searchIndex,
    params.keywords.trim().toLowerCase(),
    String(params.minDiscount),
    params.sortBy,
    String(params.apiPage),
  ].join("::");
}

function formatCacheAge(fetchedAt: number | null, nowMs: number): string | null {
  if (!fetchedAt) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - fetchedAt) / 1000));
  if (diffSec < 60) return "剛剛更新";
  const mins = Math.floor(diffSec / 60);
  return `${mins} 分鐘前更新`;
}

function buildPriceSummaryFromSummaryItem(item: AmazonCreatorsItemSummary): string {
  const parts: string[] = [];
  if (item.priceDisplay) parts.push(`現價 ${item.priceDisplay}`);
  if (item.savingBasisDisplay) parts.push(`原價 ${item.savingBasisDisplay}`);
  if (typeof item.savingsPercent === "number" && item.savingsPercent > 0) {
    const saved = item.savingsAmountDisplay ? ` / 省 ${item.savingsAmountDisplay}` : "";
    parts.push(`減 ${Math.round(item.savingsPercent)}%${saved}`);
  }
  if (item.dealBadge) parts.push(item.dealBadge);
  return parts.join("｜");
}

function isOutOfStockSummary(item: AmazonCreatorsItemSummary): boolean {
  const avail = (item.availability ?? "").trim();
  if (/out\s*of\s*stock|unavailable|temporarily\s*out/i.test(avail)) return true;
  if (item.priceAmount === null && !/in\s*stock|usually\s*ships/i.test(avail)) return true;
  return false;
}

function parseDisplayPrice(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function getEffectiveDiscountPercent(item: AmazonCreatorsItemSummary): number {
  if (typeof item.savingsPercent === "number" && Number.isFinite(item.savingsPercent)) {
    return Math.round(item.savingsPercent);
  }
  const current = item.priceAmount ?? parseDisplayPrice(item.priceDisplay);
  const basis = parseDisplayPrice(item.savingBasisDisplay);
  if (current !== null && basis !== null && basis > current) {
    return Math.round(((basis - current) / basis) * 100);
  }
  return 0;
}

function getEffectiveSavingsAmount(item: AmazonCreatorsItemSummary): number {
  const fromDisplay = parseDisplayPrice(item.savingsAmountDisplay);
  if (fromDisplay !== null) return fromDisplay;
  const current = item.priceAmount ?? parseDisplayPrice(item.priceDisplay);
  const basis = parseDisplayPrice(item.savingBasisDisplay);
  if (current !== null && basis !== null && basis > current) {
    return basis - current;
  }
  return 0;
}

function isDirectAsinOrUrlQuery(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^[A-Za-z0-9]{10}$/.test(trimmed) && /\d/.test(trimmed)) return true;
  return /(?:\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/ASIN|product)\/|asin=)[A-Za-z0-9]{10}/i.test(
    trimmed
  );
}

function buildQuerySignature(params: {
  searchIndex: string;
  keywords: string;
  minDiscount: number;
  sortBy: AmazonCreatorsSortBy;
}): string {
  return [
    params.searchIndex,
    params.keywords.trim().toLowerCase(),
    String(params.minDiscount),
    params.sortBy,
  ].join("::");
}

function isApiPageExhausted(entry: SearchCacheEntry): boolean {
  if (entry.itemPage >= 10 || entry.items.length === 0) return true;
  if (
    typeof entry.totalResultCount === "number" &&
    entry.totalResultCount <= entry.itemPage * 10
  ) {
    return true;
  }
  if (typeof entry.totalResultCount !== "number" && entry.items.length < 10) {
    return true;
  }
  return false;
}

function aggregateFilteredEntries(
  entries: SearchCacheEntry[],
  opts: {
    minDiscount: number;
    hideOutOfStock: boolean;
    hidePublished?: boolean;
    publishCounts?: Record<string, number>;
    isDirectAsin: boolean;
    uiSortBy?: AmazonUiSortBy;
  }
) {
  const allRaw: AmazonCreatorsItemSummary[] = [];
  const qualifying: AmazonCreatorsItemSummary[] = [];
  const seenAsins = new Set<string>();
  let latestTotal: number | null = null;
  let oldestFetchedAt = Number.POSITIVE_INFINITY;
  let oosCount = 0;
  let belowCount = 0;
  let publishedCount = 0;

  for (const entry of entries) {
    if (typeof entry.totalResultCount === "number") {
      latestTotal = entry.totalResultCount;
    }
    if (entry.fetchedAt < oldestFetchedAt) {
      oldestFetchedAt = entry.fetchedAt;
    }
    for (const item of entry.items) {
      if (seenAsins.has(item.asin)) continue;
      seenAsins.add(item.asin);
      allRaw.push(item);
      const isOos = isOutOfStockSummary(item);
      if (isOos) oosCount++;
      const isBelow =
        opts.minDiscount > 0 &&
        !opts.isDirectAsin &&
        getEffectiveDiscountPercent(item) < opts.minDiscount;
      if (isBelow) belowCount++;
      const hasBeenPublished =
        (opts.publishCounts?.[item.asin.trim().toUpperCase()] ?? 0) > 0;
      if (hasBeenPublished) publishedCount++;
      const isHiddenPublished =
        Boolean(opts.hidePublished) && !opts.isDirectAsin && hasBeenPublished;
      if (!isBelow && !(opts.hideOutOfStock && isOos) && !isHiddenPublished) {
        qualifying.push(item);
      }
    }
  }

  if (opts.uiSortBy === "Discount:HighToLow" && qualifying.length > 1) {
    qualifying.sort((a, b) => {
      const pctDiff = getEffectiveDiscountPercent(b) - getEffectiveDiscountPercent(a);
      if (pctDiff !== 0) return pctDiff;
      return getEffectiveSavingsAmount(b) - getEffectiveSavingsAmount(a);
    });
  }

  const lastEntry = entries[entries.length - 1];
  const exhausted = Boolean(lastEntry && isApiPageExhausted(lastEntry));
  return {
    allRaw,
    qualifying,
    latestTotal,
    oldestFetchedAt,
    oosCount,
    belowCount,
    publishedCount,
    exhausted,
  };
}

function toSyntheticDeal(item: AmazonCreatorsItemSummary): AmazonDeal {
  const nowIso = new Date().toISOString();
  const todayStr = nowIso.slice(0, 10);
  return {
    id: "",
    asin: item.asin,
    title: item.title,
    price_summary: buildPriceSummaryFromSummaryItem(item),
    discount_pct:
      typeof item.savingsPercent === "number" && item.savingsPercent > 0
        ? item.savingsPercent
        : null,
    current_price: item.priceDisplay,
    original_price: item.savingBasisDisplay,
    deal_badge: item.dealBadge,
    amazon_url: `https://www.amazon.ca/dp/${item.asin}`,
    pub_date: nowIso,
    fetched_date: todayStr,
    fetched_at: nowIso,
    status: "new",
    is_deleted: 0,
    image_url: item.imageUrl,
    brand: item.brand,
    availability: item.availability,
    is_out_of_stock: isOutOfStockSummary(item) ? 1 : 0,
    merchant_name: item.merchantName,
    features_json: item.features.length > 0 ? JSON.stringify(item.features) : null,
    affiliate_url: item.detailPageUrl,
    api_enriched_at: nowIso,
    creators_item: item,
  };
}

export function AmazonOfficialSearchPanel({
  creatorsState,
  defaultCategory,
  defaultMinDiscount,
  historyRefreshKey = 0,
  onSelectItemForEditor,
  onOpenRoundupComposer,
  onStateChange,
  onOpenSettings,
  notify,
}: AmazonOfficialSearchPanelProps) {
  const [searchInput, setSearchInput] = useState("");
  const [appliedKeywords, setAppliedKeywords] = useState("");
  const [searchIndex, setSearchIndex] = useState<string>(defaultCategory);
  const [minDiscount, setMinDiscount] = useState<number>(() =>
    readPersistedSearchMinDiscount(defaultMinDiscount)
  );
  const [sortBy, setSortBy] = useState<AmazonUiSortBy>("Featured");
  const [pageSize, setPageSize] = useState<SearchPageSize>(() => readPersistedSearchPageSize());
  const [page, setPage] = useState(1);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [hideOutOfStock, setHideOutOfStock] = useState<boolean>(() =>
    readPersistedSearchHideOutOfStock()
  );
  const [hidePublished, setHidePublished] = useState<boolean>(() =>
    readPersistedSearchHidePublished()
  );
  const [selectedRoundupMap, setSelectedRoundupMap] = useState<
    Record<string, AmazonCreatorsItemSummary>
  >({});
  const [generatingRoundup, setGeneratingRoundup] = useState(false);

  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [mobileCatDrawerOpen, setMobileCatDrawerOpen] = useState(false);
  const [desktopAllCatsOpen, setDesktopAllCatsOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [scanningTotal, setScanningTotal] = useState(false);
  const [items, setItems] = useState<AmazonCreatorsItemSummary[]>([]);
  const [publishCounts, setPublishCounts] = useState<Record<string, number>>({});
  const [lastPublishedAtByAsin, setLastPublishedAtByAsin] = useState<Record<string, string>>({});
  const [filteredStats, setFilteredStats] = useState<{
    rawCount: number;
    outOfStockCount: number;
    belowDiscountCount: number;
    publishedCount: number;
    discoveredPages: number;
    discoveredCount: number;
    knownMaxPages: number | null;
    knownTotalCount: number | null;
  }>({
    rawCount: 0,
    outOfStockCount: 0,
    belowDiscountCount: 0,
    publishedCount: 0,
    discoveredPages: 1,
    discoveredCount: 0,
    knownMaxPages: null,
    knownTotalCount: null,
  });
  const [totalResultCount, setTotalResultCount] = useState<number | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());

  const fetchSeqRef = useRef(0);
  const prefetchSeqRef = useRef(0);
  const prefetchDelayTimerRef = useRef<number | null>(null);
  const activePrefetchSigRef = useRef<string | null>(null);
  const hasMountedFetchRef = useRef(false);
  const prevDefaultCategoryRef = useRef(defaultCategory);
  const prevDefaultMinDiscountRef = useRef(defaultMinDiscount);
  const browseSortRef = useRef<AmazonUiSortBy>("Featured");
  const mobileTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const resultsListRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollPrevItemsRef = useRef<AmazonCreatorsItemSummary[] | null>(null);
  const latestViewRef = useRef({
    page,
    pageSize,
    hideOutOfStock,
    hidePublished,
    publishCounts,
    sortBy,
  });
  latestViewRef.current = {
    page,
    pageSize,
    hideOutOfStock,
    hidePublished,
    publishCounts,
    sortBy,
  };

  const selectedRoundupItems = useMemo(
    () => Object.values(selectedRoundupMap),
    [selectedRoundupMap]
  );

  function toggleRoundupItem(item: AmazonCreatorsItemSummary) {
    const key = item.asin.trim().toUpperCase();
    setSelectedRoundupMap((prev) => {
      if (prev[key]) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (Object.keys(prev).length >= 5) {
        notify("info", "特價合輯最多可勾選 5 件商品");
        return prev;
      }
      return { ...prev, [key]: item };
    });
  }

  async function handleGenerateRoundup() {
    if (!onOpenRoundupComposer || selectedRoundupItems.length < 2 || generatingRoundup) return;
    setGeneratingRoundup(true);
    try {
      const res = await api.generateAmazonRoundup({
        items: selectedRoundupItems.map((it) => ({
          asin: it.asin,
          title: it.title,
          priceDisplay: it.priceDisplay,
          savingBasisDisplay: it.savingBasisDisplay,
          savingsPercentage: it.savingsPercent,
          detailPageUrl: it.detailPageUrl,
          imageUrl: it.imageUrl,
        })),
      });
      onOpenRoundupComposer({
        feed_item_id: null,
        feed_title: `Amazon.ca 精選 ${selectedRoundupItems.length} 件特價合輯`,
        channel_id: null,
        content: res.content,
        media_type: res.imageUrls.length > 0 ? "IMAGE" : "TEXT",
        image_url: res.imageUrls[0] ?? null,
        image_urls: res.imageUrls,
        thread_replies: res.threadReplies,
        amazon_publish: {
          source_type: "search",
          product_title: `Amazon.ca 精選 ${selectedRoundupItems.length} 件特價合輯`,
          extra_items: selectedRoundupItems.map((it) => ({
            asin: it.asin,
            product_title: it.title,
            product_url: it.detailPageUrl || `https://www.amazon.ca/dp/${it.asin}`,
          })),
        },
        topic_tag: "溫哥華生活",
        source_url: null,
        include_source_url: false,
      });
      setSelectedRoundupMap({});
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "生成特價合輯失敗");
    } finally {
      setGeneratingRoundup(false);
    }
  }

  // Load publish count per ASIN from amazon_publish_history and keep synced on new publishes / deletions
  useEffect(() => {
    let active = true;
    void api
      .getAmazonPublishCounts()
      .then((res) => {
        if (!active) return;
        setPublishCounts(res.counts ?? {});
        setLastPublishedAtByAsin(res.lastPublishedAt ?? {});
      })
      .catch(() => {
        // Non-critical metadata lookup; leave counts empty on transient failure
      });
    return () => {
      active = false;
    };
  }, [historyRefreshKey]);

  // Cancel any in-flight background total scan when unmounting or leaving active Creators mode
  useEffect(() => {
    if (creatorsState.status !== "active") {
      if (prefetchDelayTimerRef.current !== null) {
        window.clearTimeout(prefetchDelayTimerRef.current);
        prefetchDelayTimerRef.current = null;
      }
      prefetchSeqRef.current++;
      activePrefetchSigRef.current = null;
      setScanningTotal(false);
    }
  }, [creatorsState.status]);

  useEffect(() => {
    return () => {
      if (prefetchDelayTimerRef.current !== null) {
        window.clearTimeout(prefetchDelayTimerRef.current);
        prefetchDelayTimerRef.current = null;
      }
      prefetchSeqRef.current++;
      activePrefetchSigRef.current = null;
    };
  }, []);

  // Persist hide-out-of-stock preference across sessions
  useEffect(() => {
    try {
      window.localStorage.setItem(HIDE_OOS_SEARCH_STORAGE_KEY, hideOutOfStock ? "1" : "0");
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [hideOutOfStock]);

  // Persist hide-published preference across sessions
  useEffect(() => {
    try {
      window.localStorage.setItem(HIDE_PUBLISHED_SEARCH_STORAGE_KEY, hidePublished ? "1" : "0");
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [hidePublished]);

  // Persist page size preference across sessions
  useEffect(() => {
    try {
      window.localStorage.setItem(SEARCH_PAGE_SIZE_STORAGE_KEY, String(pageSize));
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [pageSize]);

  // Persist active minimum discount across tab switches and page reloads
  useEffect(() => {
    try {
      window.localStorage.setItem(SEARCH_MIN_DISCOUNT_STORAGE_KEY, String(minDiscount));
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [minDiscount]);

  // Keep relative cache age label fresh every minute
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Sync defaultCategory whenever user updates it inside Amazon Settings
  useEffect(() => {
    if (prevDefaultCategoryRef.current !== defaultCategory) {
      prevDefaultCategoryRef.current = defaultCategory;
      setSearchIndex(defaultCategory);
      setPage(1);
    }
  }, [defaultCategory]);

  // Sync minDiscount whenever user explicitly updates the default discount inside Amazon Settings
  useEffect(() => {
    if (prevDefaultMinDiscountRef.current !== defaultMinDiscount) {
      prevDefaultMinDiscountRef.current = defaultMinDiscount;
      const clamped = Math.max(
        0,
        Math.min(AMAZON_SEARCH_MIN_DISCOUNT_MAX, Math.round(defaultMinDiscount))
      );
      setMinDiscount(clamped);
      setPage(1);
    }
  }, [defaultMinDiscount]);

  const discountSelectOptions = useMemo(() => {
    if (DISCOUNT_OPTIONS.some((opt) => opt.value === minDiscount)) {
      return DISCOUNT_OPTIONS;
    }
    return [
      ...DISCOUNT_OPTIONS,
      { value: minDiscount, label: `折扣 ≥ ${minDiscount}%` },
    ].sort((a, b) => a.value - b.value);
  }, [minDiscount]);

  const activeCategoryLabel = useMemo(
    () =>
      AMAZON_CREATORS_SEARCH_CATEGORIES.find((c) => c.value === searchIndex)?.label ?? "全部分類",
    [searchIndex]
  );

  const outOfStockCount = filteredStats.outOfStockCount;
  const belowDiscountCount = filteredStats.belowDiscountCount;
  const publishedMatchCount = filteredStats.publishedCount;
  const visibleItems = items;

  const cancelBackgroundPrefetch = useCallback(() => {
    if (prefetchDelayTimerRef.current !== null) {
      window.clearTimeout(prefetchDelayTimerRef.current);
      prefetchDelayTimerRef.current = null;
    }
    prefetchSeqRef.current++;
    activePrefetchSigRef.current = null;
    setScanningTotal(false);
  }, []);

  const startBackgroundPrefetch = useCallback(
    async (query: {
      searchIndex: string;
      keywords: string;
      minDiscount: number;
      sortBy: AmazonCreatorsSortBy;
    }) => {
      if (isDirectAsinOrUrlQuery(query.keywords)) return;
      const sig = buildQuerySignature(query);
      if (activePrefetchSigRef.current === sig) return;

      // Check if contiguous fresh cache from API page 1 already reached exhaustion
      const initialNow = Date.now();
      const preCached: SearchCacheEntry[] = [];
      let alreadyExhausted = false;
      for (let p = 1; p <= 10; p++) {
        const entry = searchResultCache.get(buildCacheKey({ ...query, apiPage: p }));
        if (entry && initialNow - entry.fetchedAt < SEARCH_CACHE_TTL_MS) {
          preCached.push(entry);
          if (isApiPageExhausted(entry)) {
            alreadyExhausted = true;
            break;
          }
        } else {
          break;
        }
      }
      if (alreadyExhausted) return;

      if (prefetchDelayTimerRef.current !== null) {
        window.clearTimeout(prefetchDelayTimerRef.current);
        prefetchDelayTimerRef.current = null;
      }

      const pSeq = ++prefetchSeqRef.current;
      activePrefetchSigRef.current = sig;

      // Wait briefly before scanning pages 2..10 so rapidly clicking through categories
      // skips background API calls for intermediate tabs entirely.
      await new Promise<void>((resolve) => {
        prefetchDelayTimerRef.current = window.setTimeout(() => {
          prefetchDelayTimerRef.current = null;
          resolve();
        }, PREFETCH_START_DELAY_MS);
      });
      if (pSeq !== prefetchSeqRef.current) return;

      setScanningTotal(true);

      try {
        const prefixEntries: SearchCacheEntry[] = [];

        for (let apiPage = 1; apiPage <= 10; apiPage++) {
          if (pSeq !== prefetchSeqRef.current) return;

          const cacheKey = buildCacheKey({ ...query, apiPage });
          const cached = searchResultCache.get(cacheKey);
          let entry: SearchCacheEntry | null = null;

          if (cached && Date.now() - cached.fetchedAt < SEARCH_CACHE_TTL_MS) {
            entry = cached;
          } else {
            const res = await runSerializedCreatorsSearch(
              () => pSeq === prefetchSeqRef.current,
              MIN_CREATORS_PREFETCH_GAP_MS,
              () =>
                api.searchAmazonCreators({
                  keywords: query.keywords.trim() || undefined,
                  searchIndex: query.searchIndex,
                  minSavingPercent: query.minDiscount > 0 ? query.minDiscount : undefined,
                  sortBy: query.sortBy,
                  itemCount: 10,
                  itemPage: apiPage,
                  forceRefresh: false,
                })
            );

            if (!res || pSeq !== prefetchSeqRef.current) return;

            if (!res.ok) {
              if (res.creatorsState.cooldownReason === "ineligible") {
                onStateChange(res.creatorsState);
              }
              // Stop silently so already-visible items remain intact
              break;
            }
            onStateChange(res.creatorsState);

            const serverCachedAtMs = res.cachedAt ? Date.parse(res.cachedAt) : Number.NaN;
            entry = {
              items: res.items,
              totalResultCount: res.totalResultCount,
              itemPage: res.itemPage,
              usedFallbackKeyword: res.usedFallbackKeyword ?? null,
              fetchedAt: Number.isFinite(serverCachedAtMs) ? serverCachedAtMs : Date.now(),
            };
            searchResultCache.set(cacheKey, entry);
          }

          prefixEntries.push(entry);

          const {
            page: curPage,
            pageSize: curPageSize,
            hideOutOfStock: curHideOos,
            hidePublished: curHidePub,
            publishCounts: curPublishCounts,
            sortBy: curSortBy,
          } = latestViewRef.current;
          const agg = aggregateFilteredEntries(prefixEntries, {
            minDiscount: query.minDiscount,
            hideOutOfStock: curHideOos,
            hidePublished: curHidePub,
            publishCounts: curPublishCounts,
            isDirectAsin: false,
            uiSortBy: curSortBy,
          });
          const discoveredCount = agg.qualifying.length;
          const discoveredPages = Math.max(1, Math.ceil(discoveredCount / curPageSize));
          const knownTotalCount = agg.exhausted ? discoveredCount : null;
          const knownMaxPages = knownTotalCount !== null ? discoveredPages : null;

          setFilteredStats({
            rawCount: agg.allRaw.length,
            outOfStockCount: agg.oosCount,
            belowDiscountCount: agg.belowCount,
            publishedCount: agg.publishedCount,
            discoveredPages,
            discoveredCount,
            knownMaxPages,
            knownTotalCount,
          });

          const sliceStart = (curPage - 1) * curPageSize;
          const nextSlice = agg.qualifying.slice(sliceStart, sliceStart + curPageSize);
          setItems((prev) => {
            if (curSortBy === "Discount:HighToLow") {
              if (
                prev.length === nextSlice.length &&
                prev.every((it, idx) => it.asin === nextSlice[idx]?.asin)
              ) {
                return prev;
              }
              return nextSlice;
            }
            return prev.length < nextSlice.length ? nextSlice : prev;
          });
          setReachedEnd(agg.exhausted && sliceStart + curPageSize >= agg.qualifying.length);

          if (agg.exhausted) {
            break;
          }
        }
      } catch {
        // Background prefetch errors must never disrupt the visible list
      } finally {
        if (pSeq === prefetchSeqRef.current) {
          activePrefetchSigRef.current = null;
          setScanningTotal(false);
        }
      }
    },
    [onStateChange]
  );

  const executeQuery = useCallback(
    async (
      params: {
        searchIndex: string;
        keywords: string;
        minDiscount: number;
        sortBy: AmazonUiSortBy;
        page: number;
        pageSize: SearchPageSize;
        hideOutOfStock: boolean;
        hidePublished: boolean;
      },
      options?: { forceRefresh?: boolean }
    ) => {
      const MAX_BACKFILL_NETWORK_FETCHES = 4;
      const isDirectAsin = isDirectAsinOrUrlQuery(params.keywords);
      const apiSortBy = resolveApiSortBy(params.sortBy, params.keywords);
      const isClientSort = params.sortBy === "Discount:HighToLow";
      const apiQuery = {
        searchIndex: params.searchIndex,
        keywords: params.keywords,
        minDiscount: params.minDiscount,
        sortBy: apiSortBy,
      };
      const querySig = buildQuerySignature(apiQuery);
      const nowMs = Date.now();

      const buildFilteredAggregate = (entries: SearchCacheEntry[]) =>
        aggregateFilteredEntries(entries, {
          minDiscount: params.minDiscount,
          hideOutOfStock: params.hideOutOfStock,
          hidePublished: params.hidePublished,
          publishCounts: latestViewRef.current.publishCounts,
          isDirectAsin,
          uiSortBy: params.sortBy,
        });

      const applyResult = (
        entries: SearchCacheEntry[],
        sliceStart: number,
        startedFromPageOne: boolean,
        allFromCache: boolean,
        resolvedNowMs: number,
        prefixStats: {
          discoveredCount: number;
          discoveredPages: number;
          knownTotalCount: number | null;
        } | null = null
      ): number | null => {
        const agg = buildFilteredAggregate(entries);
        const sliced = agg.qualifying.slice(sliceStart, sliceStart + params.pageSize);
        const knownTotalCount =
          startedFromPageOne && agg.exhausted
            ? agg.qualifying.length
            : (prefixStats?.knownTotalCount ?? null);
        const discoveredCount =
          knownTotalCount !== null
            ? knownTotalCount
            : Math.max(agg.qualifying.length, prefixStats?.discoveredCount ?? 0);
        const discoveredPages = Math.max(
          1,
          Math.ceil(discoveredCount / params.pageSize),
          prefixStats?.discoveredPages ?? 1
        );
        const knownMaxPages =
          knownTotalCount !== null
            ? Math.max(1, Math.ceil(knownTotalCount / params.pageSize))
            : null;
        const ended =
          (agg.exhausted && sliceStart + params.pageSize >= agg.qualifying.length) ||
          (knownTotalCount !== null && sliceStart + params.pageSize >= knownTotalCount);

        setItems(sliced);
        setFilteredStats({
          rawCount: agg.allRaw.length,
          outOfStockCount: agg.oosCount,
          belowDiscountCount: agg.belowCount,
          publishedCount: agg.publishedCount,
          discoveredPages,
          discoveredCount,
          knownMaxPages,
          knownTotalCount,
        });
        setTotalResultCount(agg.latestTotal);
        setReachedEnd(ended);
        setFetchedAt(Number.isFinite(agg.oldestFetchedAt) ? agg.oldestFetchedAt : resolvedNowMs);
        setFromCache(allFromCache);
        setNowTick(resolvedNowMs);
        return knownTotalCount;
      };

      // Decide starting API page & local slice target:
      // - Scan sequentially from API page 1 reusing cached pages so every UI page (Page 1, 2, 3...)
      //   fills up to the exact requested pageSize (e.g. 10) even when Amazon returns <10 raw items
      //   or client-side filters (live discount >= N%, hideOutOfStock) remove items.
      // - On non-sequential jumps (e.g. Page 1 -> Page 7) where intermediate API pages aren't cached,
      //   jump directly to the target API page and top up from there (disabled for client-side sort).
      const desiredStart = (params.page - 1) * params.pageSize;
      const desiredEnd = desiredStart + params.pageSize;

      let startApiPage = 1;
      let maxApiPage = isDirectAsin ? 1 : 10;
      let localSliceStart = desiredStart;
      let targetQualifyingCount = desiredEnd;
      let startedFromPageOne = true;
      let cachedPrefixStats: {
        discoveredCount: number;
        discoveredPages: number;
        knownTotalCount: number | null;
      } | null = null;

      if (!isDirectAsin) {
        const fullCachedPrefix: SearchCacheEntry[] = [];
        let firstUncachedApiPage = 1;
        if (!options?.forceRefresh) {
          for (let p = 1; p <= 10; p++) {
            const entry = searchResultCache.get(buildCacheKey({ ...apiQuery, apiPage: p }));
            if (entry && nowMs - entry.fetchedAt < SEARCH_CACHE_TTL_MS) {
              fullCachedPrefix.push(entry);
              firstUncachedApiPage = p + 1;
              if (isApiPageExhausted(entry)) {
                firstUncachedApiPage = 11;
                break;
              }
            } else {
              break;
            }
          }
        }

        if (fullCachedPrefix.length > 0) {
          const fullPrefixAgg = buildFilteredAggregate(fullCachedPrefix);
          cachedPrefixStats = {
            discoveredCount: fullPrefixAgg.qualifying.length,
            discoveredPages: Math.max(
              1,
              Math.ceil(fullPrefixAgg.qualifying.length / params.pageSize)
            ),
            knownTotalCount: fullPrefixAgg.exhausted ? fullPrefixAgg.qualifying.length : null,
          };
        }

        const directJumpApiPage = Math.max(1, Math.min(10, Math.floor(desiredStart / 10) + 1));
        if (!isClientSort && params.page > 1 && firstUncachedApiPage < directJumpApiPage) {
          startApiPage = directJumpApiPage;
          localSliceStart = desiredStart % 10;
          targetQualifyingCount = localSliceStart + params.pageSize;
          startedFromPageOne = false;
        }
      }

      // Fast path: if contiguous cached entries starting at startApiPage already satisfy this page,
      // apply immediately (0 ms, no loading skeleton flash).
      // For client-side discount sorting, collect ALL contiguous cached pages first so page 1
      // immediately ranks the highest discounts across every cached page.
      if (!options?.forceRefresh) {
        const cachedWindow: SearchCacheEntry[] = [];
        for (let p = startApiPage; p <= maxApiPage; p++) {
          const entry = searchResultCache.get(buildCacheKey({ ...apiQuery, apiPage: p }));
          if (entry && nowMs - entry.fetchedAt < SEARCH_CACHE_TTL_MS) {
            cachedWindow.push(entry);
            if (!isClientSort) {
              const aggNow = buildFilteredAggregate(cachedWindow);
              if (aggNow.qualifying.length >= targetQualifyingCount || aggNow.exhausted) {
                fetchSeqRef.current++;
                setSearching(false);
                setErrorMsg(null);
                const resolvedKnownTotal = applyResult(
                  cachedWindow,
                  localSliceStart,
                  startedFromPageOne,
                  true,
                  nowMs,
                  cachedPrefixStats
                );
                if (resolvedKnownTotal !== null || isDirectAsin) {
                  if (activePrefetchSigRef.current !== null) {
                    cancelBackgroundPrefetch();
                  }
                } else {
                  // Keep running if already scanning this exact query, otherwise start scanning
                  void startBackgroundPrefetch(apiQuery);
                }
                return;
              }
            } else if (isApiPageExhausted(entry)) {
              break;
            }
          } else {
            break;
          }
        }

        if (isClientSort && cachedWindow.length > 0) {
          const aggNow = buildFilteredAggregate(cachedWindow);
          if (aggNow.qualifying.length >= targetQualifyingCount || aggNow.exhausted) {
            fetchSeqRef.current++;
            setSearching(false);
            setErrorMsg(null);
            const resolvedKnownTotal = applyResult(
              cachedWindow,
              localSliceStart,
              startedFromPageOne,
              true,
              nowMs,
              cachedPrefixStats
            );
            if (resolvedKnownTotal !== null || isDirectAsin) {
              if (activePrefetchSigRef.current !== null) {
                cancelBackgroundPrefetch();
              }
            } else {
              void startBackgroundPrefetch(apiQuery);
            }
            return;
          }
        }
      }

      // Pause/cancel any background prefetch before starting a foreground network fetch
      // so foreground and background never compete for Amazon's 1 TPS cap.
      cancelBackgroundPrefetch();

      const seq = ++fetchSeqRef.current;
      setSearching(true);
      setErrorMsg(null);

      try {
        const resolvedEntries: SearchCacheEntry[] = [];
        let fetchedAnyFromNetwork = false;
        let uncachedNetworkFetches = 0;

        for (let apiPage = startApiPage; apiPage <= maxApiPage; apiPage++) {
          if (seq !== fetchSeqRef.current) return;
          const cacheKey = buildCacheKey({ ...apiQuery, apiPage });
          const cached = !options?.forceRefresh ? searchResultCache.get(cacheKey) : undefined;

          if (cached && Date.now() - cached.fetchedAt < SEARCH_CACHE_TTL_MS) {
            resolvedEntries.push(cached);
            const aggNow = buildFilteredAggregate(resolvedEntries);
            if (aggNow.qualifying.length >= targetQualifyingCount || aggNow.exhausted) {
              break;
            }
            continue;
          }

          // Guard against slow multi-page scans when a very strict filter matches few items
          if (resolvedEntries.length > 0 && uncachedNetworkFetches >= MAX_BACKFILL_NETWORK_FETCHES) {
            break;
          }

          const res = await runSerializedCreatorsSearch(
            () => seq === fetchSeqRef.current,
            MIN_CREATORS_FOREGROUND_GAP_MS,
            () =>
              api.searchAmazonCreators({
                keywords: params.keywords.trim() || undefined,
                searchIndex: params.searchIndex,
                minSavingPercent: params.minDiscount > 0 ? params.minDiscount : undefined,
                sortBy: apiSortBy,
                itemCount: 10,
                itemPage: apiPage,
                forceRefresh: Boolean(options?.forceRefresh),
              })
          );

          if (!res || seq !== fetchSeqRef.current) return;

          if (!res.cached) {
            uncachedNetworkFetches++;
          }

          onStateChange(res.creatorsState);
          if (!res.ok) {
            if (resolvedEntries.length > 0) {
              notify("info", res.fallbackReason || res.error || "部分頁次載入失敗，已顯示已取得商品");
              break;
            }
            setItems([]);
            setFilteredStats({
              rawCount: 0,
              outOfStockCount: 0,
              belowDiscountCount: 0,
              publishedCount: 0,
              discoveredPages: 1,
              discoveredCount: 0,
              knownMaxPages: null,
              knownTotalCount: null,
            });
            setTotalResultCount(null);
            setReachedEnd(true);
            setFetchedAt(null);
            setFromCache(false);
            setErrorMsg(res.fallbackReason || res.error || "搜尋失敗");
            return;
          }

          if (!res.cached) {
            fetchedAnyFromNetwork = true;
          }
          const serverCachedAtMs = res.cachedAt ? Date.parse(res.cachedAt) : Number.NaN;
          const entry: SearchCacheEntry = {
            items: res.items,
            totalResultCount: res.totalResultCount,
            itemPage: res.itemPage,
            usedFallbackKeyword: res.usedFallbackKeyword ?? null,
            fetchedAt: Number.isFinite(serverCachedAtMs) ? serverCachedAtMs : Date.now(),
          };
          searchResultCache.set(cacheKey, entry);
          resolvedEntries.push(entry);

          const aggNow = buildFilteredAggregate(resolvedEntries);
          if (aggNow.qualifying.length >= targetQualifyingCount || aggNow.exhausted) {
            break;
          }
        }

        if (seq !== fetchSeqRef.current) return;
        const resolvedKnownTotal = applyResult(
          resolvedEntries,
          localSliceStart,
          startedFromPageOne,
          !fetchedAnyFromNetwork,
          Date.now(),
          cachedPrefixStats
        );

        // Immediately start gentle background scan for remaining API pages so exact total count
        // & page count lock in cleanly and subsequent page flips open in 0 ms from cache.
        if (resolvedKnownTotal === null && !isDirectAsin && activePrefetchSigRef.current !== querySig) {
          void startBackgroundPrefetch(apiQuery);
        }
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        const msg = err instanceof Error ? err.message : "產品搜尋失敗";
        setErrorMsg(msg);
        notify("error", msg);
      } finally {
        if (seq === fetchSeqRef.current) {
          setSearching(false);
        }
      }
    },
    [cancelBackgroundPrefetch, notify, onStateChange, startBackgroundPrefetch]
  );

  // Auto-load current category tab (and re-query on tab / filter / keyword / page / pageSize / hideOutOfStock change).
  // Cached entries resolve immediately (0 ms); uncached tab switches use a light 220 ms debounce
  // to avoid hammering Amazon's 1 TPS rate limit during rapid clicks.
  useEffect(() => {
    if (creatorsState.status !== "active") return;

    const queryParams = {
      searchIndex,
      keywords: appliedKeywords,
      minDiscount,
      sortBy,
      page,
      pageSize,
      hideOutOfStock,
      hidePublished,
    };
    const apiSortBy = resolveApiSortBy(sortBy, appliedKeywords);
    const { apiPages } = getRequiredApiPages(page, pageSize);
    const nowMs = Date.now();
    const isFreshCache = apiPages.every((apiPage) => {
      const cached = searchResultCache.get(
        buildCacheKey({ ...queryParams, sortBy: apiSortBy, apiPage })
      );
      return Boolean(cached && nowMs - cached.fetchedAt < SEARCH_CACHE_TTL_MS);
    });

    if (!hasMountedFetchRef.current || isFreshCache) {
      hasMountedFetchRef.current = true;
      void executeQuery(queryParams);
      return;
    }

    const timer = window.setTimeout(() => {
      void executeQuery(queryParams);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [
    creatorsState.status,
    searchIndex,
    appliedKeywords,
    minDiscount,
    sortBy,
    page,
    pageSize,
    hideOutOfStock,
    hidePublished,
    publishCounts,
    executeQuery,
  ]);

  // Keep active mobile category pill centered smoothly when changed
  useEffect(() => {
    const btn = mobileTabRefs.current[searchIndex];
    if (btn && typeof btn.scrollIntoView === "function") {
      btn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    }
  }, [searchIndex]);

  // Ensure mobile & desktop viewport lands cleanly on the top result after page navigation
  // (covers both instant L1 cache swaps and async debounce/skeleton -> items transitions)
  useEffect(() => {
    if (
      !searching &&
      pendingScrollPrevItemsRef.current !== null &&
      items !== pendingScrollPrevItemsRef.current
    ) {
      pendingScrollPrevItemsRef.current = null;
      scrollToListTop(resultsListRef.current);
    }
  }, [items, searching]);

  function handlePageChange(nextPage: number) {
    const clamped = Math.max(1, nextPage);
    pendingScrollPrevItemsRef.current = items;
    scrollToListTop(resultsListRef.current);
    setPage(clamped);
  }

  function handleSelectCategory(nextIndex: string) {
    setMobileCatDrawerOpen(false);
    if (nextIndex === searchIndex) return;
    setSearchIndex(nextIndex);
    setPage(1);
  }

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = searchInput.trim();
    if (!trimmed) {
      handleClearKeywords();
      return;
    }
    // Entering keyword search from category browse ("Featured") automatically switches to "Relevance"
    // so Amazon ranks actual matching products instead of unrelated category bestsellers.
    let nextSort = sortBy;
    if (!appliedKeywords && sortBy === "Featured") {
      browseSortRef.current = sortBy;
      nextSort = "Relevance";
      setSortBy("Relevance");
    }
    if (trimmed === appliedKeywords && nextSort === sortBy) {
      void executeQuery(
        {
          searchIndex,
          keywords: trimmed,
          minDiscount,
          sortBy: nextSort,
          page: 1,
          pageSize,
          hideOutOfStock,
          hidePublished,
        },
        { forceRefresh: true }
      );
      setPage(1);
      return;
    }
    setAppliedKeywords(trimmed);
    setPage(1);
  }

  function handleClearKeywords() {
    setSearchInput("");
    setAppliedKeywords("");
    if (sortBy === "Relevance" && browseSortRef.current !== "Relevance") {
      setSortBy(browseSortRef.current);
    }
    setPage(1);
  }

  function handleForceRefresh() {
    cancelBackgroundPrefetch();
    const apiSortBy = resolveApiSortBy(sortBy, appliedKeywords);
    for (let p = 1; p <= 10; p++) {
      searchResultCache.delete(
        buildCacheKey({
          searchIndex,
          keywords: appliedKeywords,
          minDiscount,
          sortBy: apiSortBy,
          apiPage: p,
        })
      );
    }
    void executeQuery(
      {
        searchIndex,
        keywords: appliedKeywords,
        minDiscount,
        sortBy,
        page,
        pageSize,
        hideOutOfStock,
        hidePublished,
      },
      { forceRefresh: true }
    );
  }

  if (creatorsState.status !== "active") {
    return (
      <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 space-y-2.5">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs text-amber-950">
            <p className="font-semibold">
              {creatorsState.status === "unconfigured"
                ? "尚未設定 Amazon Creators API 金鑰"
                : creatorsState.status === "disabled"
                  ? "Amazon Creators API 目前已手動停用"
                  : creatorsState.cooldownReason === "ineligible"
                    ? "Amazon Creators API 目前未符資格或權限驗證失敗（已自動降級）"
                    : "Amazon Creators API 暫時進入冷卻狀態（已自動降級）"}
            </p>
            <p className="text-amber-800/90 leading-relaxed">
              你可以於右上角「Amazon 設定」調整 Amazon Creators API 開關、測試連線或解除冷卻。
              {creatorsState.cooldownUntil && (
                <> 預計於 {formatVancouverTime(creatorsState.cooldownUntil)} 後自動重試。</>
              )}
            </p>
            {creatorsState.lastError && (
              <p className="font-mono text-[11px] text-amber-900/80 break-all">
                最近原因：{creatorsState.lastError}
              </p>
            )}
          </div>
        </div>
        {onOpenSettings && (
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-xl border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
            >
              開啟 Amazon 設定
            </button>
          </div>
        )}
      </section>
    );
  }

  const maxAccessibleItems =
    typeof totalResultCount === "number" ? Math.min(100, Math.max(0, totalResultCount)) : 100;
  const rawMaxPages = Math.max(1, Math.ceil(maxAccessibleItems / pageSize));
  const hasExactTotal = filteredStats.knownMaxPages !== null;
  const maxPages = hasExactTotal
    ? Math.min(rawMaxPages, filteredStats.knownMaxPages!)
    : Math.max(page, Math.min(rawMaxPages, filteredStats.discoveredPages));
  const canGoNextPage =
    !searching &&
    !reachedEnd &&
    (hasExactTotal ? page < maxPages : page < rawMaxPages);
  const pageNumbers = getVisiblePageNumbers(page, maxPages);
  const cacheAgeLabel = formatCacheAge(fetchedAt, nowTick);
  const hasActiveMobileFilters =
    minDiscount > 0 || sortBy !== "Featured" || hideOutOfStock || hidePublished;
  const refreshTooltip = cacheAgeLabel
    ? `手動更新（${cacheAgeLabel}${fromCache ? " · 快取" : ""}）`
    : "手動更新此分類商品";

  return (
    <section className="space-y-3">
      {/* Unified Search + Inline Desktop / Collapsible Mobile Filters + Category Tabs Card */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2.5">
        {/* Row 1: Search Bar + Desktop Inline Filters (right of Search btn) / Mobile Collapsible Filter Toggle */}
        <div className="space-y-2 lg:space-y-0 lg:flex lg:items-center lg:gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 lg:min-w-0 lg:flex-1">
            <form
              onSubmit={handleSearchSubmit}
              className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2"
            >
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={
                    searchIndex === "All"
                      ? "搜尋全部 Amazon.ca 商品關鍵字（留空瀏覽分類）..."
                      : `在「${activeCategoryLabel}」搜尋關鍵字（留空瀏覽分類）...`
                  }
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-8 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
                />
                {(searchInput || appliedKeywords) && (
                  <button
                    type="button"
                    onClick={handleClearKeywords}
                    title="清除關鍵字並返回分類清單"
                    aria-label="清除關鍵字並返回分類清單"
                    className="absolute right-2 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200/80 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <button
                type="submit"
                disabled={searching}
                title="搜尋 Amazon.ca 商品"
                aria-label="搜尋 Amazon.ca 商品"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {searching ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Search className="h-4 w-4" />
                )}
              </button>
            </form>

            {/* Mobile-only collapsible filter toggle (same pattern as FeedTab) */}
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              title="篩選折扣、排序、每頁數量與缺貨設定"
              aria-label="篩選折扣、排序、每頁數量與缺貨設定"
              aria-expanded={mobileFiltersOpen}
              className={`relative inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition ${
                mobileFiltersOpen || hasActiveMobileFilters
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <Filter className="h-4 w-4" />
              {hasActiveMobileFilters && (
                <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-indigo-600 ring-2 ring-white" />
              )}
            </button>

            {/* Mobile-only manual refresh button */}
            <button
              type="button"
              disabled={searching}
              onClick={handleForceRefresh}
              title={refreshTooltip}
              aria-label={refreshTooltip}
              className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${searching ? "animate-spin" : ""}`} />
            </button>
          </div>

          {/* Filter controls: collapsible on mobile (< lg), inline right of Search button on desktop (lg+) */}
          <div
            className={`${
              mobileFiltersOpen ? "flex" : "hidden"
            } lg:flex flex-wrap lg:flex-nowrap items-center gap-1.5 sm:gap-2 pt-2 lg:pt-0 border-t border-slate-100 lg:border-0`}
          >
            <select
              aria-label="最低折扣百分比"
              value={minDiscount}
              onChange={(e) => {
                const next = Number(e.target.value);
                setMinDiscount(Number.isFinite(next) ? next : 0);
                setPage(1);
              }}
              className="flex-1 lg:flex-none rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
            >
              {discountSelectOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as AmazonUiSortBy);
                setPage(1);
              }}
              className="flex-1 lg:flex-none rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              aria-label="每頁顯示數量"
              value={pageSize}
              onChange={(e) => {
                const next = Number(e.target.value) as SearchPageSize;
                setPageSize(next);
                setPage(1);
              }}
              className="shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
            >
              {SEARCH_PAGE_SIZE_OPTIONS.map((sz) => (
                <option key={sz} value={sz}>
                  {sz} 項 / 頁
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => {
                setHideOutOfStock((prev) => !prev);
                setPage(1);
              }}
              aria-pressed={hideOutOfStock}
              title={
                hideOutOfStock
                  ? `僅顯示有現貨${outOfStockCount > 0 ? `（已隱藏 ${outOfStockCount} 項缺貨）` : ""}，點擊顯示全部`
                  : `僅顯示有現貨${outOfStockCount > 0 ? `（含 ${outOfStockCount} 項缺貨）` : ""}`
              }
              aria-label={
                hideOutOfStock
                  ? `僅顯示有現貨${outOfStockCount > 0 ? `（已隱藏 ${outOfStockCount} 項缺貨）` : ""}`
                  : "僅顯示有現貨"
              }
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition active:scale-95 ${
                hideOutOfStock
                  ? "border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              <PackageCheck className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setHidePublished((prev) => !prev);
                setPage(1);
              }}
              aria-pressed={hidePublished}
              title={
                hidePublished
                  ? `已隱藏已發佈商品${publishedMatchCount > 0 ? `（${publishedMatchCount} 項）` : ""}，點擊顯示全部`
                  : `隱藏已發佈商品${publishedMatchCount > 0 ? `（本清單有 ${publishedMatchCount} 項已發佈）` : ""}`
              }
              aria-label={
                hidePublished
                  ? `已隱藏已發佈商品${publishedMatchCount > 0 ? `（${publishedMatchCount} 項）` : ""}`
                  : "隱藏已發佈商品"
              }
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition active:scale-95 ${
                hidePublished
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              <EyeOff className="h-4 w-4" />
            </button>

            {/* Desktop-only manual refresh button */}
            <button
              type="button"
              disabled={searching}
              onClick={handleForceRefresh}
              title={refreshTooltip}
              aria-label={refreshTooltip}
              className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${searching ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Active Keyword Search Context Pill */}
        {appliedKeywords && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3 py-1.5 text-[11px] text-indigo-900">
            <span className="truncate">
              正在「<strong>{activeCategoryLabel}</strong>」搜尋：
              <strong className="ml-1">{appliedKeywords}</strong>
            </span>
            <button
              type="button"
              onClick={handleClearKeywords}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2 py-0.5 text-[11px] font-medium text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
            >
              <X className="h-3 w-3" /> 返回分類清單
            </button>
          </div>
        )}

        {/* Row 2A: Mobile Horizontal Scrollable Category Pill Bar + Quick Picker Toggle */}
        <div className="sm:hidden space-y-2 border-t border-slate-100 pt-2">
          <div className="flex items-center gap-1.5">
            <div
              role="tablist"
              aria-label="Amazon 商品分類分頁"
              className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {AMAZON_CREATORS_SEARCH_CATEGORIES.map((cat) => {
                const active = searchIndex === cat.value;
                const isAll = cat.value === "All";
                return (
                  <button
                    key={cat.value}
                    ref={(el) => {
                      mobileTabRefs.current[cat.value] = el;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    title={isAll ? cat.label : undefined}
                    aria-label={isAll ? cat.label : undefined}
                    onClick={() => handleSelectCategory(cat.value)}
                    className={`shrink-0 whitespace-nowrap rounded-full text-xs font-medium transition ${
                      isAll
                        ? "inline-flex h-7 w-7 items-center justify-center"
                        : "px-3 py-1.5"
                    } ${
                      active
                        ? "bg-slate-900 text-white shadow-xs"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                    }`}
                  >
                    {isAll ? <LayoutGrid className="h-3.5 w-3.5" /> : cat.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setMobileCatDrawerOpen((prev) => !prev)}
              title="展開全部商品分類"
              aria-label="展開全部商品分類"
              aria-expanded={mobileCatDrawerOpen}
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition ${
                mobileCatDrawerOpen
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              <ChevronDown
                className={`h-4 w-4 transition-transform ${mobileCatDrawerOpen ? "rotate-180" : ""}`}
              />
            </button>
          </div>

          {mobileCatDrawerOpen && (
            <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-200 bg-slate-50/90 p-2">
              {AMAZON_CREATORS_SEARCH_CATEGORIES.map((cat) => {
                const active = searchIndex === cat.value;
                const isAll = cat.value === "All";
                return (
                  <button
                    key={cat.value}
                    type="button"
                    onClick={() => handleSelectCategory(cat.value)}
                    className={`truncate rounded-lg px-2 py-1.5 text-center text-[11px] font-medium transition ${
                      isAll ? "inline-flex items-center justify-center gap-1" : ""
                    } ${
                      active
                        ? "bg-slate-900 text-white shadow-xs"
                        : "border border-slate-200/80 bg-white text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {isAll && <LayoutGrid className="h-3 w-3 shrink-0" />}
                    <span className="truncate">{cat.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Row 2B: Desktop Option A — Compact Top Category Pill Tabs */}
        <div
          role="tablist"
          aria-label="Amazon 商品分類分頁"
          className="hidden sm:flex sm:flex-wrap sm:items-center sm:gap-1.5 border-t border-slate-100 pt-2"
        >
          {AMAZON_CREATORS_SEARCH_CATEGORIES.filter(
            (cat, idx) => desktopAllCatsOpen || idx < 19 || cat.value === searchIndex
          ).map((cat) => {
            const active = searchIndex === cat.value;
            const isAll = cat.value === "All";
            return (
              <button
                key={cat.value}
                type="button"
                role="tab"
                aria-selected={active}
                title={isAll ? cat.label : undefined}
                aria-label={isAll ? cat.label : undefined}
                onClick={() => handleSelectCategory(cat.value)}
                className={`rounded-full text-xs font-medium transition ${
                  isAll
                    ? "inline-flex h-6 w-6 items-center justify-center"
                    : "px-3 py-1"
                } ${
                  active
                    ? "bg-slate-900 text-white shadow-xs"
                    : "bg-slate-100/90 text-slate-600 hover:bg-slate-200/80 hover:text-slate-900"
                }`}
              >
                {isAll ? <LayoutGrid className="h-3.5 w-3.5" /> : cat.label}
              </button>
            );
          })}
          {AMAZON_CREATORS_SEARCH_CATEGORIES.length > 19 && (
            <button
              type="button"
              onClick={() => setDesktopAllCatsOpen((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
            >
              <span>
                {desktopAllCatsOpen
                  ? "收起"
                  : `更多 (+${AMAZON_CREATORS_SEARCH_CATEGORIES.length - 19})`}
              </span>
              <ChevronDown
                className={`h-3 w-3 transition-transform ${desktopAllCatsOpen ? "rotate-180" : ""}`}
              />
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
          {errorMsg}
        </div>
      )}

      {/* Multi-select Amazon Roundup Bar */}
      {selectedRoundupItems.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-xs shadow-xs">
          <div className="flex flex-wrap items-center gap-2 text-indigo-950">
            <span className="inline-flex items-center gap-1 font-semibold">
              <Layers className="h-3.5 w-3.5 text-indigo-600" />
              已選 {selectedRoundupItems.length} / 5 件商品
            </span>
            {selectedRoundupItems.length < 2 && (
              <span className="text-[11px] text-indigo-700">再選 1 件即可生成特價合輯</span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={generatingRoundup}
              onClick={() => setSelectedRoundupMap({})}
              title="清除已選商品"
              aria-label="清除已選商品"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-indigo-200 bg-white text-slate-600 transition hover:bg-slate-50 active:scale-95 disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={generatingRoundup || selectedRoundupItems.length < 2 || !onOpenRoundupComposer}
              onClick={() => void handleGenerateRoundup()}
              title={
                generatingRoundup
                  ? "生成特價合輯中..."
                  : `生成特價合輯（已選 ${selectedRoundupItems.length} 件）`
              }
              aria-label={`生成特價合輯（${selectedRoundupItems.length} 件）`}
              className="relative inline-flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 text-white shadow-xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95 disabled:opacity-50"
            >
              {generatingRoundup ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {!generatingRoundup && (
                <span className="absolute -right-1.5 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-slate-900 px-1 font-mono text-[9px] font-bold leading-none text-white ring-2 ring-indigo-50 tabular-nums">
                  {selectedRoundupItems.length}
                </span>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Results List */}
      <div
        ref={resultsListRef}
        className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
      >
        {searching ? (
          <div className="divide-y divide-slate-100" aria-label="載入中">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="flex items-start gap-3 px-3.5 py-3 animate-pulse">
                <div className="h-16 w-16 shrink-0 rounded-xl bg-slate-100" />
                <div className="min-w-0 flex-1 space-y-2 py-0.5">
                  <div className="flex items-center gap-2">
                    <div className="h-4 w-12 rounded bg-slate-100" />
                    <div className="h-4 w-16 rounded bg-slate-100" />
                    <div className="h-3 w-20 rounded bg-slate-100 ml-auto" />
                  </div>
                  <div className="h-4 w-11/12 rounded bg-slate-100" />
                  <div className="h-3 w-2/3 rounded bg-slate-100" />
                </div>
              </div>
            ))}
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-400">
            {errorMsg ? (
              <div className="flex flex-col items-center gap-2.5">
                <p className="text-slate-600">{errorMsg}</p>
                <button
                  type="button"
                  onClick={handleForceRefresh}
                  title="重試載入"
                  aria-label="重試載入"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 active:scale-95 transition"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : filteredStats.rawCount > 0 && hidePublished ? (
              `已掃描 ${filteredStats.rawCount} 項商品，符合條件項目均已發佈或被篩選隱藏。可取消「隱藏已發佈」或更換分類。`
            ) : filteredStats.rawCount > 0 &&
              belowDiscountCount > 0 &&
              !(hideOutOfStock && outOfStockCount === filteredStats.rawCount) ? (
              `已掃描 ${filteredStats.rawCount} 項商品，其中 ${belowDiscountCount} 項實際折扣低於 ${minDiscount}%，已自動過濾。可調低折扣門檻或更換分類。`
            ) : filteredStats.rawCount > 0 && hideOutOfStock ? (
              `已掃描 ${filteredStats.rawCount} 項商品均為缺貨／無價，已依設定隱藏。可取消「隱藏缺貨」或更換分類。`
            ) : (
              "找不到符合條件的商品，建議放寬折扣篩選、切換分類或更換關鍵字。"
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
              {visibleItems.map((item) => {
                const outOfStock = isOutOfStockSummary(item);
                const showImg = Boolean(item.imageUrl) && !brokenImages[item.asin];
                const href = item.detailPageUrl || `https://www.amazon.ca/dp/${item.asin}`;
                const hasRating =
                  typeof item.starRating === "number" && item.starRating > 0;
                const hasSalesRank =
                  typeof item.salesRank === "number" && item.salesRank > 0;
                const hasClaimed =
                  typeof item.dealPercentClaimed === "number" && item.dealPercentClaimed > 0;
                const sellerLabel = item.merchantName?.trim() || null;
                const isAmazonSeller = Boolean(
                  sellerLabel && /amazon/i.test(sellerLabel)
                );
                const computedSavingsDisplay = (() => {
                  if (item.savingsAmountDisplay?.trim()) return item.savingsAmountDisplay.trim();
                  if (typeof item.priceAmount === "number" && item.savingBasisDisplay) {
                    const origNum = Number.parseFloat(
                      item.savingBasisDisplay.replace(/[^0-9.]/g, "")
                    );
                    if (Number.isFinite(origNum) && origNum > item.priceAmount) {
                      return `$${(origNum - item.priceAmount).toFixed(2)}`;
                    }
                  }
                  return null;
                })();
                const asinKey = item.asin.trim().toUpperCase();
                const publishCount = publishCounts[asinKey] ?? 0;
                const lastPublishedAt = lastPublishedAtByAsin[asinKey];
                const publishTooltip =
                  publishCount > 0 && lastPublishedAt
                    ? `發佈記錄共 ${publishCount} 次（最近：${formatVancouverTime(lastPublishedAt)}）`
                    : publishCount > 0
                      ? `發佈記錄共 ${publishCount} 次`
                      : "尚未發佈過此商品";
                const isSelectedForRoundup = Boolean(selectedRoundupMap[asinKey]);

                return (
                  <article
                    key={item.asin}
                    className={`flex items-start gap-2.5 sm:gap-3 px-3.5 py-3 transition ${
                      isSelectedForRoundup ? "bg-indigo-50/40" : "hover:bg-slate-50/70"
                    }`}
                  >
                    {onOpenRoundupComposer && (
                      <input
                        type="checkbox"
                        checked={isSelectedForRoundup}
                        onChange={() => toggleRoundupItem(item)}
                        title="勾選加入特價合輯（2–5 件）"
                        aria-label={`勾選 ${item.title} 加入特價合輯`}
                        className="mt-1 h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                    )}
                    {showImg && (
                      <a
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0"
                      >
                        <img
                          src={item.imageUrl!}
                          alt={item.title}
                          loading="lazy"
                          onError={() =>
                            setBrokenImages((prev) => ({ ...prev, [item.asin]: true }))
                          }
                          className="h-16 w-16 rounded-xl border border-slate-100 bg-white object-contain p-1"
                        />
                      </a>
                    )}

                    <div className="min-w-0 flex-1 space-y-1">
                      {/* Layer 1: Price & Discount Focus Row (always together) */}
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {typeof item.savingsPercent === "number" && item.savingsPercent >= 1 && (
                          <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                            -{Math.round(item.savingsPercent)}%
                          </span>
                        )}
                        {item.priceDisplay && (
                          <span className="font-mono text-xs font-bold text-emerald-700">
                            {item.priceDisplay}
                          </span>
                        )}
                        {item.savingBasisDisplay && (
                          <span className="font-mono text-[11px] text-slate-400 line-through">
                            {item.savingBasisDisplay}
                          </span>
                        )}
                        {computedSavingsDisplay && (
                          <span className="font-mono text-[10px] font-medium text-rose-600">
                            省 {computedSavingsDisplay}
                          </span>
                        )}
                        {outOfStock && (
                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-rose-700">
                            缺貨／無價
                          </span>
                        )}
                      </div>

                      {/* Layer 2: Compact 2-Line Clamped Title */}
                      <h3 className="text-[13px] font-medium leading-snug text-slate-900">
                        <a
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                          title={item.title}
                          className="line-clamp-2 break-words hover:text-indigo-700 hover:underline"
                        >
                          {item.title}
                        </a>
                      </h3>

                      {/* Layer 3: Curated Signals + Generate Button on the Same Row */}
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                          {item.dealBadge && (
                            <span
                              title={item.dealBadge}
                              className="inline-flex items-center gap-0.5 rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-orange-800"
                            >
                              <Flame className="h-2.5 w-2.5 shrink-0" />
                              <span>
                                {/limited[- ]?time/i.test(item.dealBadge)
                                  ? "限時"
                                  : item.dealBadge}
                              </span>
                            </span>
                          )}
                          {hasSalesRank && (
                            <span
                              title={`暢銷 #${item.salesRank!.toLocaleString()}${item.salesRankCategory ? ` · ${item.salesRankCategory}` : ""}`}
                              className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-900 border border-amber-200/70"
                            >
                              <Award className="h-2.5 w-2.5 shrink-0 text-amber-600" />
                              <span>#{item.salesRank!.toLocaleString()}</span>
                            </span>
                          )}
                          {hasRating && (
                            <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
                              <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                              <span>{item.starRating!.toFixed(1)}</span>
                              {typeof item.reviewCount === "number" && item.reviewCount > 0 && (
                                <span className="text-slate-400 font-normal">
                                  ({item.reviewCount.toLocaleString()})
                                </span>
                              )}
                            </span>
                          )}
                          {hasClaimed && (
                            <span className="rounded bg-rose-50 border border-rose-200/80 px-1.5 py-0.5 text-[10px] font-medium leading-none text-rose-700">
                              已搶 {Math.round(item.dealPercentClaimed!)}%
                            </span>
                          )}
                          {sellerLabel && !isAmazonSeller && (
                            <span
                              title={`賣家：${sellerLabel}`}
                              className="max-w-[120px] truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium leading-none text-slate-600"
                            >
                              {sellerLabel}
                            </span>
                          )}
                          {publishCount > 0 && (
                            <span
                              title={publishTooltip}
                              className="inline-flex items-center gap-1 rounded border border-emerald-200/80 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-emerald-700"
                            >
                              <Send className="h-2.5 w-2.5 shrink-0" />
                              <span>已發 {publishCount} 次</span>
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => onSelectItemForEditor(toSyntheticDeal(item))}
                          title="以此商品生成 Amazon 帖文"
                          aria-label="以此商品生成 Amazon 帖文"
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-r from-sky-600 to-indigo-600 text-white shadow-xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
          </div>
        )}

        {/* Pagination footer */}
        {!searching && (items.length > 0 || filteredStats.rawCount > 0 || page > 1) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
            <span className="inline-flex flex-wrap items-center gap-1.5">
              {hasExactTotal ? (
                <>
                  第 {page}/{maxPages} 頁
                  {filteredStats.knownTotalCount !== null
                    ? ` · 共 ${filteredStats.knownTotalCount.toLocaleString()} 項符合`
                    : ""}
                </>
              ) : scanningTotal ? (
                <>
                  <span>第 {page} 頁</span>
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    計算總數中
                    {filteredStats.discoveredCount > 0
                      ? `（已找到 ${filteredStats.discoveredCount} 項）`
                      : "…"}
                  </span>
                </>
              ) : (
                <>第 {page}/{maxPages} 頁</>
              )}
            </span>

            {(maxPages > 1 || canGoNextPage) && (
              <div className="flex max-w-full items-center gap-1 overflow-x-auto">
                <button
                  type="button"
                  disabled={searching || page <= 1}
                  onClick={() => handlePageChange(1)}
                  title="回首頁"
                  aria-label="回首頁"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronsLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={searching || page <= 1}
                  onClick={() => handlePageChange(Math.max(1, page - 1))}
                  title="上一頁"
                  aria-label="上一頁"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                {pageNumbers.map((num, idx) =>
                  num === "..." ? (
                    <span key={`e-${idx}`} className="px-1 text-slate-400">
                      …
                    </span>
                  ) : (
                    <button
                      key={num}
                      type="button"
                      disabled={searching}
                      onClick={() => handlePageChange(num)}
                      className={`h-7 min-w-7 shrink-0 rounded-lg px-2 text-xs font-medium ${
                        num === page
                          ? "bg-slate-900 text-white"
                          : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {num}
                    </button>
                  )
                )}
                <button
                  type="button"
                  disabled={!canGoNextPage}
                  onClick={() => handlePageChange(page + 1)}
                  title="下一頁"
                  aria-label="下一頁"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={searching || !hasExactTotal || page >= maxPages || reachedEnd}
                  onClick={() => handlePageChange(maxPages)}
                  title={hasExactTotal ? "到尾頁" : "總頁數計算完成後可用"}
                  aria-label="到尾頁"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronsRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
