import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ExternalLink,
  EyeOff,
  Filter,
  Layers,
  Loader2,
  PackageCheck,
  RefreshCw,
  Search,
  Send,
  Settings,
  Sparkles,
  Star,
  Store,
  Tag,
  TrendingDown,
  X,
} from "lucide-react";
import {
  formatWalmartFlagZh,
  type PostComposeDraft,
  type WalmartClearanceItem,
  type WalmartFeedKind,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime, getVisiblePageNumbers, scrollToListTop } from "../utils";

type WalmartSortKey =
  | "discount_desc"
  | "default"
  | "price_asc"
  | "price_desc"
  | "savings_desc"
  | "rating_desc";

const SORT_OPTIONS: ReadonlyArray<{ value: WalmartSortKey; label: string }> = [
  { value: "discount_desc", label: "折扣：高至低" },
  { value: "savings_desc", label: "省最多優先" },
  { value: "price_asc", label: "價格：低至高" },
  { value: "price_desc", label: "價格：高至低" },
  { value: "rating_desc", label: "評分優先" },
  { value: "default", label: "Walmart 預設排序" },
];

const BASE_DISCOUNT_STEPS = [0, 10, 15, 20, 25, 30, 40, 50, 60, 70];
const PAGE_SIZE_OPTIONS = [5, 10] as const;
type WalmartPageSize = (typeof PAGE_SIZE_OPTIONS)[number];

const DEFAULT_CLEARANCE_URL = "https://www.walmart.ca/en/shop/clearance/6000204800999";
const DEFAULT_ROLLBACK_URL = "https://www.walmart.ca/en/shop/rollback/6000204800995";

const STORAGE_IN_STOCK = "yvr_walmart_only_in_stock_v1";
const STORAGE_SOLD_BY_WALMART = "yvr_walmart_only_sold_by_walmart_v1";
const STORAGE_HIDE_PUBLISHED = "yvr_walmart_hide_published_v1";
const STORAGE_PAGE_SIZE = "yvr_walmart_split_page_size_v1";

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function writeBoolPref(key: string, val: boolean): void {
  try {
    window.localStorage.setItem(key, val ? "1" : "0");
  } catch {
    // ignore
  }
}

function readPageSizePref(): WalmartPageSize {
  try {
    const n = Number(window.localStorage.getItem(STORAGE_PAGE_SIZE));
    if (n === 5 || n === 10) return n;
  } catch {
    // ignore
  }
  return 10;
}

function formatUpdatedAge(iso: string | null, nowMs: number): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return "剛剛更新";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分鐘前更新`;
  const hrs = Math.floor(mins / 60);
  return `${hrs} 小時前更新`;
}

interface ColumnFeedState {
  items: WalmartClearanceItem[];
  loading: boolean;
  refreshing: boolean;
  fetchedAt: string | null;
  sourceUrl: string;
  blockedByVerification: boolean;
  cooldownUntil: string | null;
  staleCache: boolean;
  errorMsg: string | null;
}

function createInitialColumnState(defaultUrl: string): ColumnFeedState {
  return {
    items: [],
    loading: true,
    refreshing: false,
    fetchedAt: null,
    sourceUrl: defaultUrl,
    blockedByVerification: false,
    cooldownUntil: null,
    staleCache: false,
    errorMsg: null,
  };
}

interface FilteredColumnResult {
  matched: WalmartClearanceItem[];
  outOfStockCount: number;
  thirdPartyCount: number;
  publishedMatchCount: number;
}

function filterAndSortWalmartItems(
  items: WalmartClearanceItem[],
  params: {
    publishedCounts: Record<string, number>;
    onlyInStock: boolean;
    onlySoldByWalmart: boolean;
    hidePublished: boolean;
    minDiscount: number;
    search: string;
    sortBy: WalmartSortKey;
  }
): FilteredColumnResult {
  const {
    publishedCounts,
    onlyInStock,
    onlySoldByWalmart,
    hidePublished,
    minDiscount,
    search,
    sortBy,
  } = params;
  let outOfStockCount = 0;
  let thirdPartyCount = 0;
  let publishedMatchCount = 0;
  const q = search.trim().toLowerCase();

  const matched: WalmartClearanceItem[] = [];
  for (const item of items) {
    if (!item.inStock) outOfStockCount++;
    if (!item.soldByWalmart) thirdPartyCount++;
    const pubCount = publishedCounts[item.usItemId.toUpperCase()] ?? 0;
    if (pubCount > 0) publishedMatchCount++;

    if (onlyInStock && !item.inStock) continue;
    if (onlySoldByWalmart && !item.soldByWalmart) continue;
    if (hidePublished && pubCount > 0) continue;

    if (minDiscount > 0) {
      const disc = item.discountPercent ?? 0;
      if (disc < minDiscount) continue;
    }

    if (q) {
      const flagZh = formatWalmartFlagZh(item.flag) ?? "";
      const haystack = [item.title, item.brand ?? "", item.usItemId, item.flag ?? "", flagZh]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) continue;
    }

    matched.push(item);
  }

  if (sortBy !== "default") {
    matched.sort((a, b) => {
      if (sortBy === "discount_desc") {
        const diff = (b.discountPercent ?? -1) - (a.discountPercent ?? -1);
        if (diff !== 0) return diff;
        return (b.savingsAmount ?? -1) - (a.savingsAmount ?? -1);
      }
      if (sortBy === "savings_desc") {
        const diff = (b.savingsAmount ?? -1) - (a.savingsAmount ?? -1);
        if (diff !== 0) return diff;
        return (b.discountPercent ?? -1) - (a.discountPercent ?? -1);
      }
      if (sortBy === "price_asc") {
        return (
          (a.priceAmount ?? Number.MAX_SAFE_INTEGER) -
          (b.priceAmount ?? Number.MAX_SAFE_INTEGER)
        );
      }
      if (sortBy === "price_desc") {
        return (b.priceAmount ?? -1) - (a.priceAmount ?? -1);
      }
      if (sortBy === "rating_desc") {
        const diff = (b.averageRating ?? -1) - (a.averageRating ?? -1);
        if (diff !== 0) return diff;
        return (b.reviewCount ?? -1) - (a.reviewCount ?? -1);
      }
      return 0;
    });
  }

  return {
    matched,
    outOfStockCount,
    thirdPartyCount,
    publishedMatchCount,
  };
}

function CompactColumnPagination({
  page,
  totalPages,
  totalCount,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  totalCount: number;
  onPageChange: (next: number) => void;
}) {
  const safePage = Math.max(1, Math.min(page, Math.max(1, totalPages)));
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
      <span className="font-mono tabular-nums">共 {totalCount} 件</span>
      {totalPages > 1 && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onPageChange(1)}
            title="第一頁"
            aria-label="第一頁"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
          >
            <ChevronsLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onPageChange(Math.max(1, safePage - 1))}
            title="上一頁"
            aria-label="上一頁"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          {getVisiblePageNumbers(safePage, totalPages).map((entry, idx) =>
            entry === "..." ? (
              <span key={`e-${idx}`} className="px-1 text-[11px] text-slate-400">
                …
              </span>
            ) : (
              <button
                key={entry}
                type="button"
                onClick={() => onPageChange(entry)}
                className={`inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-lg px-1.5 font-mono text-[11px] font-semibold transition ${
                  entry === safePage
                    ? "bg-slate-900 text-white"
                    : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {entry}
              </button>
            )
          )}
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
            title="下一頁"
            aria-label="下一頁"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(totalPages)}
            title="最末頁"
            aria-label="最末頁"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
          >
            <ChevronsRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

interface WalmartTabProps {
  isActive?: boolean;
  defaultMinDiscount: number;
  refreshSignal: number;
  onOpenWalmartEditor: (item: WalmartClearanceItem) => void;
  onOpenPostComposer: (draft: PostComposeDraft | null) => void;
  onOpenSettings: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const WalmartTab = memo(function WalmartTab({
  isActive = true,
  defaultMinDiscount,
  refreshSignal,
  onOpenWalmartEditor,
  onOpenPostComposer,
  onOpenSettings,
  notify,
}: WalmartTabProps) {
  // Independent column states: Left = Clearance, Right = Rollback
  const [clearance, setClearance] = useState<ColumnFeedState>(() =>
    createInitialColumnState(DEFAULT_CLEARANCE_URL)
  );
  const [rollback, setRollback] = useState<ColumnFeedState>(() =>
    createInitialColumnState(DEFAULT_ROLLBACK_URL)
  );

  // Unified publish counts across both columns
  const [publishedCounts, setPublishedCounts] = useState<Record<string, number>>({});
  const [lastPublishedAt, setLastPublishedAt] = useState<Record<string, string>>({});

  // Shared filters & sorting across BOTH columns (mirroring Amazon 即時・精選)
  const [search, setSearch] = useState("");
  const [minDiscount, setMinDiscount] = useState<number>(defaultMinDiscount);
  const [onlyInStock, setOnlyInStock] = useState<boolean>(() =>
    readBoolPref(STORAGE_IN_STOCK, true)
  );
  const [onlySoldByWalmart, setOnlySoldByWalmart] = useState<boolean>(() =>
    readBoolPref(STORAGE_SOLD_BY_WALMART, true)
  );
  const [hidePublished, setHidePublished] = useState<boolean>(() =>
    readBoolPref(STORAGE_HIDE_PUBLISHED, false)
  );
  const [sortBy, setSortBy] = useState<WalmartSortKey>("discount_desc");
  const [pageSize, setPageSize] = useState<WalmartPageSize>(readPageSizePref);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Independent pagination per column
  const [clearancePage, setClearancePage] = useState(1);
  const [rollbackPage, setRollbackPage] = useState(1);

  // Cross-column multi-select Roundup (2–5 items)
  const [selectedRoundupMap, setSelectedRoundupMap] = useState<
    Record<string, WalmartClearanceItem>
  >({});
  const [generatingRoundup, setGeneratingRoundup] = useState(false);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());

  const clearanceListRef = useRef<HTMLDivElement | null>(null);
  const rollbackListRef = useRef<HTMLDivElement | null>(null);
  const prevDefaultDiscountRef = useRef(defaultMinDiscount);

  const resetBothPages = useCallback(() => {
    setClearancePage(1);
    setRollbackPage(1);
  }, []);

  // Sync minDiscount when user updates the default threshold in Settings → Walmart
  useEffect(() => {
    if (prevDefaultDiscountRef.current !== defaultMinDiscount) {
      prevDefaultDiscountRef.current = defaultMinDiscount;
      setMinDiscount(defaultMinDiscount);
      resetBothPages();
    }
  }, [defaultMinDiscount, resetBothPages]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadPublishCounts = useCallback(async () => {
    try {
      const res = await api.getWalmartPublishCounts();
      setPublishedCounts(res.counts ?? {});
      setLastPublishedAt(res.lastPublishedAt ?? {});
    } catch {
      // non-fatal
    }
  }, []);

  const loadColumn = useCallback(
    async (feedKind: WalmartFeedKind, options?: { force?: boolean; silent?: boolean }) => {
      const force = Boolean(options?.force);
      const silent = Boolean(options?.silent);
      const setState = feedKind === "clearance" ? setClearance : setRollback;
      const defaultUrl = feedKind === "clearance" ? DEFAULT_CLEARANCE_URL : DEFAULT_ROLLBACK_URL;
      const fetcher =
        feedKind === "clearance" ? api.getWalmartClearance : api.getWalmartRollback;
      const labelZh = feedKind === "clearance" ? "Clearance 清倉" : "Rollback 降價";

      setState((prev) => ({
        ...prev,
        refreshing: force ? true : prev.refreshing,
        loading: !force && !silent ? true : prev.loading,
      }));

      try {
        const res = await fetcher({ force });
        const taggedItems = (res.items ?? []).map((it) => ({
          ...it,
          feedKind: it.feedKind ?? feedKind,
        }));
        setState({
          items: taggedItems,
          loading: false,
          refreshing: false,
          fetchedAt: res.fetchedAt ?? null,
          sourceUrl: res.sourceUrl || defaultUrl,
          blockedByVerification: Boolean(res.blockedByVerification),
          cooldownUntil: res.cooldownUntil ?? null,
          staleCache: Boolean(res.stale),
          errorMsg: res.error ?? null,
        });
        if (res.publishedCounts) {
          setPublishedCounts(res.publishedCounts);
        }
        if (res.lastPublishedAt) {
          setLastPublishedAt(res.lastPublishedAt);
        }
        setNowTick(Date.now());
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : `載入 Walmart ${labelZh}失敗`;
        setState((prev) => ({
          ...prev,
          loading: false,
          refreshing: false,
          errorMsg: msg,
        }));
        if (!silent) {
          notify("error", msg);
        }
        return null;
      }
    },
    [notify]
  );

  // Initial load: fetch Clearance first, then gently stagger Rollback to reduce bursty outbound hits
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await loadColumn("clearance", { silent: true });
      if (cancelled) return;
      await loadColumn("rollback", { silent: true });
    })();
    return () => {
      cancelled = true;
    };
  }, [loadColumn]);

  // Sync authoritative publish counts on tab return and after publish/history changes
  useEffect(() => {
    if (!isActive) return;
    void loadPublishCounts();
  }, [isActive, refreshSignal, loadPublishCounts]);

  const handleRefreshAll = useCallback(async () => {
    const clearanceRes = await loadColumn("clearance", { force: true, silent: true });
    // Gentle 600ms stagger between the two Walmart collection requests to minimize PerimeterX triggers
    await new Promise((resolve) => window.setTimeout(resolve, 600));
    const rollbackRes = await loadColumn("rollback", { force: true, silent: true });
    void loadPublishCounts();

    const anyBlocked = Boolean(
      clearanceRes?.blockedByVerification || rollbackRes?.blockedByVerification
    );
    if (anyBlocked) {
      notify("info", "Walmart 暫時觸發安全驗證，已進入冷卻保護並保留快取資料");
    } else if (clearanceRes?.ok || rollbackRes?.ok) {
      const cCount = clearanceRes?.items.length ?? clearance.items.length;
      const rCount = rollbackRes?.items.length ?? rollback.items.length;
      const bothCached = Boolean(clearanceRes?.cached && rollbackRes?.cached);
      notify(
        bothCached ? "info" : "success",
        bothCached
          ? `資料剛更新過，已載入快取（Clearance ${cCount} 件、Rollback ${rCount} 件）`
          : `已更新 Walmart 清單（Clearance ${cCount} 件、Rollback ${rCount} 件）`
      );
    } else {
      notify(
        "error",
        clearanceRes?.error || rollbackRes?.error || "更新 Walmart 清單失敗"
      );
    }
  }, [loadColumn, loadPublishCounts, clearance.items.length, rollback.items.length, notify]);

  const discountOptions = useMemo(() => {
    const set = new Set<number>(BASE_DISCOUNT_STEPS);
    if (defaultMinDiscount >= 0 && defaultMinDiscount <= 99) set.add(defaultMinDiscount);
    if (minDiscount >= 0 && minDiscount <= 99) set.add(minDiscount);
    return Array.from(set)
      .sort((a, b) => a - b)
      .map((val) => ({
        value: val,
        label: val === 0 ? "折扣：不限" : `折扣 ≥ ${val}%`,
      }));
  }, [defaultMinDiscount, minDiscount]);

  const clearanceStats = useMemo(
    () =>
      filterAndSortWalmartItems(clearance.items, {
        publishedCounts,
        onlyInStock,
        onlySoldByWalmart,
        hidePublished,
        minDiscount,
        search,
        sortBy,
      }),
    [
      clearance.items,
      publishedCounts,
      onlyInStock,
      onlySoldByWalmart,
      hidePublished,
      minDiscount,
      search,
      sortBy,
    ]
  );

  const rollbackStats = useMemo(
    () =>
      filterAndSortWalmartItems(rollback.items, {
        publishedCounts,
        onlyInStock,
        onlySoldByWalmart,
        hidePublished,
        minDiscount,
        search,
        sortBy,
      }),
    [
      rollback.items,
      publishedCounts,
      onlyInStock,
      onlySoldByWalmart,
      hidePublished,
      minDiscount,
      search,
      sortBy,
    ]
  );

  // Pagination: Left column (Clearance)
  const clearanceTotalPages = Math.max(1, Math.ceil(clearanceStats.matched.length / pageSize));
  const safeClearancePage = Math.min(clearancePage, clearanceTotalPages);
  const clearancePagedItems = useMemo(() => {
    const start = (safeClearancePage - 1) * pageSize;
    return clearanceStats.matched.slice(start, start + pageSize);
  }, [clearanceStats.matched, safeClearancePage, pageSize]);

  useEffect(() => {
    if (clearancePage > clearanceTotalPages) setClearancePage(clearanceTotalPages);
  }, [clearancePage, clearanceTotalPages]);

  // Pagination: Right column (Rollback)
  const rollbackTotalPages = Math.max(1, Math.ceil(rollbackStats.matched.length / pageSize));
  const safeRollbackPage = Math.min(rollbackPage, rollbackTotalPages);
  const rollbackPagedItems = useMemo(() => {
    const start = (safeRollbackPage - 1) * pageSize;
    return rollbackStats.matched.slice(start, start + pageSize);
  }, [rollbackStats.matched, safeRollbackPage, pageSize]);

  useEffect(() => {
    if (rollbackPage > rollbackTotalPages) setRollbackPage(rollbackTotalPages);
  }, [rollbackPage, rollbackTotalPages]);

  const selectedRoundupItems = useMemo(
    () => Object.values(selectedRoundupMap),
    [selectedRoundupMap]
  );

  const toggleRoundupItem = useCallback(
    (item: WalmartClearanceItem, feedKind: WalmartFeedKind) => {
      const key = item.usItemId.toUpperCase();
      setSelectedRoundupMap((prev) => {
        const next = { ...prev };
        if (next[key]) {
          delete next[key];
          return next;
        }
        if (Object.keys(next).length >= 5) {
          notify("info", "特價合輯最多選擇 5 件商品");
          return prev;
        }
        next[key] = { ...item, feedKind: item.feedKind ?? feedKind };
        return next;
      });
    },
    [notify]
  );

  async function handleGenerateRoundup() {
    if (selectedRoundupItems.length < 2 || generatingRoundup) return;
    setGeneratingRoundup(true);
    try {
      const res = await api.generateWalmartRoundup({ items: selectedRoundupItems });
      setSelectedRoundupMap({});
      onOpenPostComposer(res.draft);
      notify(
        "success",
        `已以 ${res.model} 生成 ${selectedRoundupItems.length} 件 Walmart 特價合輯草稿`
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "生成 Walmart 特價合輯失敗");
    } finally {
      setGeneratingRoundup(false);
    }
  }

  const resetAllFilters = useCallback(() => {
    setSearch("");
    setMinDiscount(0);
    setOnlyInStock(false);
    writeBoolPref(STORAGE_IN_STOCK, false);
    setOnlySoldByWalmart(false);
    writeBoolPref(STORAGE_SOLD_BY_WALMART, false);
    setHidePublished(false);
    writeBoolPref(STORAGE_HIDE_PUBLISHED, false);
    resetBothPages();
  }, [resetBothPages]);

  const isAnyLoading = clearance.loading || rollback.loading;
  const isAnyRefreshing = clearance.refreshing || rollback.refreshing;

  const totalOutOfStockCount = clearanceStats.outOfStockCount + rollbackStats.outOfStockCount;
  const totalPublishedMatchCount =
    clearanceStats.publishedMatchCount + rollbackStats.publishedMatchCount;

  const activeFilterCount =
    (onlyInStock ? 1 : 0) +
    (onlySoldByWalmart ? 1 : 0) +
    (minDiscount > 0 ? 1 : 0) +
    (hidePublished ? 1 : 0);

  const latestFetchedAt = useMemo(() => {
    const cTs = clearance.fetchedAt ? Date.parse(clearance.fetchedAt) : 0;
    const rTs = rollback.fetchedAt ? Date.parse(rollback.fetchedAt) : 0;
    if (cTs >= rTs && clearance.fetchedAt) return clearance.fetchedAt;
    return rollback.fetchedAt || clearance.fetchedAt;
  }, [clearance.fetchedAt, rollback.fetchedAt]);

  const updatedAgeText = formatUpdatedAge(latestFetchedAt, nowTick);
  const refreshTooltip = updatedAgeText
    ? `手動更新 Clearance 與 Rollback 清單（${updatedAgeText}）`
    : "手動更新 Clearance 與 Rollback 清單";

  const inStockTooltip = onlyInStock
    ? `僅顯示有現貨${totalOutOfStockCount > 0 ? `（已隱藏 ${totalOutOfStockCount} 項缺貨）` : ""}，點擊顯示全部`
    : `僅顯示有現貨${totalOutOfStockCount > 0 ? `（共 ${totalOutOfStockCount} 項缺貨）` : ""}`;

  const hidePublishedTooltip = hidePublished
    ? `已隱藏已發佈商品${totalPublishedMatchCount > 0 ? `（${totalPublishedMatchCount} 項）` : ""}，點擊顯示全部`
    : `隱藏已發佈商品${totalPublishedMatchCount > 0 ? `（共 ${totalPublishedMatchCount} 項已發佈）` : ""}`;

  const renderColumn = (config: {
    feedKind: WalmartFeedKind;
    title: string;
    state: ColumnFeedState;
    stats: FilteredColumnResult;
    pagedItems: WalmartClearanceItem[];
    safePage: number;
    totalPages: number;
    onPageChange: (nextPage: number) => void;
    sectionRef: React.RefObject<HTMLDivElement | null>;
    headerBgClass: string;
    iconBoxClass: string;
    countPillClass: string;
    accentCheckboxClass: string;
    accentHoverTitleClass: string;
    accentIcon: React.ReactNode;
  }) => {
    const {
      feedKind,
      title,
      state,
      stats,
      pagedItems,
      safePage,
      totalPages,
      onPageChange,
      sectionRef,
      headerBgClass,
      iconBoxClass,
      countPillClass,
      accentCheckboxClass,
      accentHoverTitleClass,
      accentIcon,
    } = config;

    return (
      <section
        ref={sectionRef}
        className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
      >
        {/* Column Header */}
        <div
          className={`flex min-h-12 items-center justify-between gap-2 border-b border-slate-200 px-3.5 py-2.5 ${headerBgClass}`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <div className={`rounded-lg p-1.5 shrink-0 ${iconBoxClass}`}>{accentIcon}</div>
            <h2 className="truncate text-sm font-semibold text-slate-900">{title}</h2>
            <span
              className={`rounded-full bg-white px-2 py-0.5 font-mono text-[11px] font-semibold border tabular-nums ${countPillClass}`}
            >
              {stats.matched.length}
            </span>
          </div>
        </div>

        {/* Per-column verification / cooldown banner */}
        {state.blockedByVerification && (
          <div className="flex flex-wrap items-start gap-2 border-b border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-semibold">
                {state.staleCache
                  ? "Walmart 暫時觸發安全驗證，顯示上次快取資料"
                  : "Walmart 暫時要求人機驗證（Verify Your Identity）"}
              </p>
              <p className="text-[11px] text-amber-800/90">
                {state.cooldownUntil
                  ? `已自動冷卻保護，預計 ${formatVancouverTime(state.cooldownUntil)} 後可重新自動更新。`
                  : "請稍後再點擊手動更新，或直接於瀏覽器開啟官網瀏覽。"}
              </p>
            </div>
            <a
              href={state.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
            >
              <span>開啟官網</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        )}

        {state.errorMsg && !state.blockedByVerification && (
          <div className="border-b border-rose-100 bg-rose-50/70 px-3.5 py-2 text-xs text-rose-700">
            {state.errorMsg}
          </div>
        )}

        {/* Loading / Empty / Product List */}
        {state.loading && state.items.length === 0 ? (
          <div className="divide-y divide-slate-100" aria-label={`載入 ${title} 中`}>
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="flex items-start gap-2.5 px-3.5 py-3 animate-pulse">
                <div className="h-14 w-14 shrink-0 rounded-xl bg-slate-100" />
                <div className="min-w-0 flex-1 space-y-2 py-0.5">
                  <div className="flex items-center gap-2">
                    <div className="h-4 w-11 rounded bg-slate-100" />
                    <div className="h-4 w-16 rounded bg-slate-100" />
                  </div>
                  <div className="h-4 w-11/12 rounded bg-slate-100" />
                  <div className="h-3 w-2/3 rounded bg-slate-100" />
                </div>
              </div>
            ))}
          </div>
        ) : pagedItems.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-500 space-y-2.5">
            <p>
              {state.items.length === 0
                ? `暫時未能載入 ${title} 商品，請稍後重試或直接前往官網。`
                : `共抓到 ${state.items.length} 項商品，但目前沒有符合篩選條件的項目。`}
            </p>
            <div className="flex items-center justify-center gap-2">
              {state.items.length > 0 &&
                (minDiscount > 0 ||
                  onlySoldByWalmart ||
                  onlyInStock ||
                  hidePublished ||
                  search) && (
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    顯示全部商品
                  </button>
                )}
              <button
                type="button"
                disabled={state.refreshing}
                onClick={() => void loadColumn(feedKind, { force: true })}
                title={`重新抓取 ${title}`}
                aria-label={`重新抓取 ${title}`}
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${state.refreshing ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {pagedItems.map((item) => {
              const key = item.usItemId.toUpperCase();
              const imgKey = `${feedKind}_${key}`;
              const showImg = Boolean(item.imageUrl) && !brokenImages[imgKey];
              const isSelected = Boolean(selectedRoundupMap[key]);
              const pubCount = publishedCounts[key] ?? 0;
              const lastPubIso = lastPublishedAt[key];
              const flagZh = formatWalmartFlagZh(item.flag);
              const taggedItem: WalmartClearanceItem = {
                ...item,
                feedKind: item.feedKind ?? feedKind,
              };

              return (
                <article
                  key={`${feedKind}-${item.usItemId}`}
                  className={`flex items-start gap-2.5 px-3.5 py-3 transition ${
                    isSelected
                      ? "bg-sky-50/45"
                      : !item.inStock
                        ? "bg-slate-50/50 opacity-75 hover:opacity-100"
                        : "hover:bg-slate-50/70"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleRoundupItem(taggedItem, feedKind)}
                    title="勾選加入特價合輯（可跨欄複選 2–5 件）"
                    aria-label={`勾選 ${item.title} 加入特價合輯`}
                    className={`mt-1 h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 ${accentCheckboxClass}`}
                  />

                  {showImg && (
                    <a
                      href={item.productUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0"
                    >
                      <img
                        src={item.imageUrl!}
                        alt={item.title}
                        loading="lazy"
                        onError={() =>
                          setBrokenImages((prev) => ({ ...prev, [imgKey]: true }))
                        }
                        className="h-14 w-14 rounded-xl border border-slate-100 bg-white object-contain p-1"
                      />
                    </a>
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    {/* Layer 1: Price & Discount Focus Row */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {typeof item.discountPercent === "number" && item.discountPercent >= 1 && (
                        <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                          -{item.discountPercent}%
                        </span>
                      )}
                      {item.priceDisplay && (
                        <span className="font-mono text-xs font-bold text-emerald-700">
                          {item.priceDisplay}
                        </span>
                      )}
                      {item.wasPriceDisplay && (
                        <span className="font-mono text-[11px] text-slate-400 line-through">
                          {item.wasPriceDisplay}
                        </span>
                      )}
                      {item.savingsDisplay && (
                        <span className="font-mono text-[10px] font-medium text-rose-600">
                          省 {item.savingsDisplay}
                        </span>
                      )}
                      {!item.inStock && (
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                            item.availabilityDisplay === "僅限門市查詢"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-rose-100 text-rose-700"
                          }`}
                        >
                          {item.availabilityDisplay === "僅限門市查詢" ? "僅限門市" : "缺貨"}
                        </span>
                      )}
                    </div>

                    {/* Layer 2: Compact 2-Line Clamped Title */}
                    <h3 className="text-[13px] font-medium leading-snug text-slate-900">
                      <a
                        href={item.productUrl}
                        target="_blank"
                        rel="noreferrer"
                        title={item.title}
                        className={`line-clamp-2 break-words hover:underline ${accentHoverTitleClass}`}
                      >
                        {item.title}
                      </a>
                    </h3>

                    {/* Layer 3: Signals (with prominent 已發 X 次 badge at front) + Generate Button */}
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        {pubCount > 0 && (
                          <span
                            title={
                              lastPubIso
                                ? `已發佈 ${pubCount} 次（上次：${formatVancouverTime(lastPubIso)}）`
                                : `已發佈 ${pubCount} 次`
                            }
                            className="inline-flex items-center gap-0.5 rounded border border-emerald-200/80 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-emerald-700"
                          >
                            <Send className="h-2.5 w-2.5 shrink-0" />
                            <span>已發 {pubCount} 次</span>
                          </span>
                        )}
                        {typeof item.averageRating === "number" && item.averageRating > 0 && (
                          <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
                            <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                            <span>{item.averageRating.toFixed(1)}</span>
                            {typeof item.reviewCount === "number" && item.reviewCount > 0 && (
                              <span className="font-normal text-slate-400">
                                ({item.reviewCount.toLocaleString()})
                              </span>
                            )}
                          </span>
                        )}
                        {flagZh && (
                          <span
                            title={flagZh}
                            className="rounded border border-amber-200/80 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-800"
                          >
                            {flagZh.replace(/\s*人購買$/, "")}
                          </span>
                        )}
                        {!item.soldByWalmart && item.sellerName && (
                          <span
                            title={`賣家：${item.sellerName}`}
                            className="max-w-[120px] truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium leading-none text-slate-600"
                          >
                            {item.sellerName}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => onOpenWalmartEditor(taggedItem)}
                        title={`以此 Walmart ${feedKind === "rollback" ? "Rollback" : "清倉"}商品生成 Threads 帖文`}
                        aria-label="以此 Walmart 商品生成 Threads 帖文"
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

        {/* Compact Pagination Footer (aligned with Amazon 即時・精選) */}
        {!state.loading && stats.matched.length > 0 && (
          <CompactColumnPagination
            page={safePage}
            totalPages={totalPages}
            totalCount={stats.matched.length}
            onPageChange={(nextPage) => {
              onPageChange(nextPage);
              scrollToListTop(sectionRef.current);
            }}
          />
        )}
      </section>
    );
  };

  return (
    <div className="space-y-3.5">
      {/* Shared Unified Toolbar across Clearance & Rollback */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2.5">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          {/* Search + Mobile Action Row */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  resetBothPages();
                }}
                placeholder="篩選 Walmart Clearance / Rollback 商品名稱、品牌或編號..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-8 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    resetBothPages();
                  }}
                  title="清除搜尋"
                  aria-label="清除搜尋"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Mobile Filter Drawer Toggle */}
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((prev) => !prev)}
              aria-expanded={mobileFiltersOpen}
              title="篩選與排序條件"
              aria-label="篩選與排序條件"
              className={`relative inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition active:scale-95 ${
                mobileFiltersOpen || activeFilterCount > 0
                  ? "border-sky-300 bg-sky-50 text-sky-700"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Filter className="h-4 w-4" />
              {activeFilterCount > 0 && (
                <span className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-sky-600 px-1 font-mono text-[9px] font-bold text-white">
                  {activeFilterCount}
                </span>
              )}
            </button>

            {/* Mobile Refresh Button */}
            <button
              type="button"
              disabled={isAnyRefreshing || isAnyLoading}
              onClick={() => void handleRefreshAll()}
              title={refreshTooltip}
              aria-label={refreshTooltip}
              className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${isAnyRefreshing ? "animate-spin" : ""}`} />
            </button>

            {/* Mobile Settings Button */}
            <button
              type="button"
              onClick={onOpenSettings}
              title="Walmart 分頁設定（預設高折扣）"
              aria-label="Walmart 分頁設定"
              className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>

          {/* Shared Filter & Sort Controls (Always visible on lg+, collapsible on mobile) */}
          <div
            className={`${
              mobileFiltersOpen ? "flex" : "hidden lg:flex"
            } flex-wrap items-center gap-1.5`}
          >
            {/* Discount Dropdown */}
            <select
              aria-label="最低折扣篩選"
              value={minDiscount}
              onChange={(e) => {
                setMinDiscount(Number(e.target.value));
                resetBothPages();
              }}
              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
            >
              {discountOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            {/* Sort Dropdown */}
            <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5">
              <ArrowUpDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <select
                aria-label="排序方式"
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as WalmartSortKey);
                  resetBothPages();
                }}
                className="bg-transparent text-xs font-medium text-slate-700 focus:outline-none"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Page Size Dropdown (5 / 10 per column, matching Amazon 即時・精選) */}
            <select
              aria-label="每欄每頁顯示數量"
              value={pageSize}
              onChange={(e) => {
                const sz = Number(e.target.value) === 5 ? 5 : 10;
                setPageSize(sz);
                try {
                  window.localStorage.setItem(STORAGE_PAGE_SIZE, String(sz));
                } catch {
                  // ignore
                }
                resetBothPages();
              }}
              className="shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
            >
              {PAGE_SIZE_OPTIONS.map((sz) => (
                <option key={sz} value={sz}>
                  {sz} 項 / 頁
                </option>
              ))}
            </select>

            {/* Unified Icon-Only In-Stock Toggle */}
            <button
              type="button"
              onClick={() => {
                setOnlyInStock((prev) => {
                  const next = !prev;
                  writeBoolPref(STORAGE_IN_STOCK, next);
                  return next;
                });
                resetBothPages();
              }}
              aria-pressed={onlyInStock}
              title={inStockTooltip}
              aria-label={inStockTooltip}
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition active:scale-95 ${
                onlyInStock
                  ? "border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              <PackageCheck className="h-4 w-4" />
            </button>

            {/* Only Sold by Walmart Toggle */}
            <button
              type="button"
              onClick={() => {
                setOnlySoldByWalmart((prev) => {
                  const next = !prev;
                  writeBoolPref(STORAGE_SOLD_BY_WALMART, next);
                  return next;
                });
                resetBothPages();
              }}
              aria-pressed={onlySoldByWalmart}
              title="只顯示 Walmart Canada 自營商品（排除第三方賣家）"
              className={`inline-flex shrink-0 items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                onlySoldByWalmart
                  ? "border-sky-300 bg-sky-50 text-sky-700"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Store className="h-3.5 w-3.5" />
              <span>Sold by Walmart</span>
            </button>

            {/* Unified Icon-Only Hide Published Toggle */}
            <button
              type="button"
              onClick={() => {
                setHidePublished((prev) => {
                  const next = !prev;
                  writeBoolPref(STORAGE_HIDE_PUBLISHED, next);
                  return next;
                });
                resetBothPages();
              }}
              aria-pressed={hidePublished}
              title={hidePublishedTooltip}
              aria-label={hidePublishedTooltip}
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition active:scale-95 ${
                hidePublished
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              <EyeOff className="h-4 w-4" />
            </button>

            {/* Desktop Refresh Icon Button */}
            <button
              type="button"
              disabled={isAnyRefreshing || isAnyLoading}
              onClick={() => void handleRefreshAll()}
              title={refreshTooltip}
              aria-label={refreshTooltip}
              className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isAnyRefreshing ? "animate-spin" : ""}`} />
            </button>

            {/* Desktop Settings Icon Button */}
            <button
              type="button"
              onClick={onOpenSettings}
              title="Walmart 分頁設定（預設高折扣）"
              aria-label="Walmart 分頁設定"
              className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Cross-Column Multi-Select Walmart Roundup Bar */}
      {selectedRoundupItems.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-200 bg-sky-50/80 px-3.5 py-2.5 text-xs shadow-xs">
          <div className="flex flex-wrap items-center gap-2 text-sky-950">
            <span className="inline-flex items-center gap-1 font-semibold">
              <Layers className="h-3.5 w-3.5 text-sky-600" />
              已選 {selectedRoundupItems.length} / 5 件商品
            </span>
            {selectedRoundupItems.length < 2 && (
              <span className="text-[11px] text-sky-700">再選 1 件即可生成特價合輯（可跨欄複選）</span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={generatingRoundup}
              onClick={() => setSelectedRoundupMap({})}
              title="清除已選商品"
              aria-label="清除已選商品"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-sky-200 bg-white text-slate-600 transition hover:bg-slate-50 active:scale-95 disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={generatingRoundup || selectedRoundupItems.length < 2}
              onClick={() => void handleGenerateRoundup()}
              title={`生成 Walmart 特價合輯（已選 ${selectedRoundupItems.length} 件）`}
              aria-label={`生成 Walmart 特價合輯（${selectedRoundupItems.length} 件）`}
              className="relative inline-flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 text-white shadow-xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95 disabled:opacity-50"
            >
              {generatingRoundup ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {!generatingRoundup && (
                <span className="absolute -right-1.5 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-slate-900 px-1 font-mono text-[9px] font-bold leading-none text-white ring-2 ring-sky-50 tabular-nums">
                  {selectedRoundupItems.length}
                </span>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Side-by-Side 2-Column Layout: Left = Clearance 清倉, Right = Rollback 降價 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 items-start">
        {renderColumn({
          feedKind: "clearance",
          title: "Clearance 清倉",
          state: clearance,
          stats: clearanceStats,
          pagedItems: clearancePagedItems,
          safePage: safeClearancePage,
          totalPages: clearanceTotalPages,
          onPageChange: setClearancePage,
          sectionRef: clearanceListRef,
          headerBgClass: "bg-sky-50/60",
          iconBoxClass: "bg-sky-100 text-sky-600",
          countPillClass: "text-sky-700 border-sky-200/80",
          accentCheckboxClass: "text-sky-600 focus:ring-sky-500",
          accentHoverTitleClass: "hover:text-sky-700",
          accentIcon: <Tag className="h-3.5 w-3.5" />,
        })}

        {renderColumn({
          feedKind: "rollback",
          title: "Rollback 降價",
          state: rollback,
          stats: rollbackStats,
          pagedItems: rollbackPagedItems,
          safePage: safeRollbackPage,
          totalPages: rollbackTotalPages,
          onPageChange: setRollbackPage,
          sectionRef: rollbackListRef,
          headerBgClass: "bg-amber-50/60",
          iconBoxClass: "bg-amber-100 text-amber-600",
          countPillClass: "text-amber-700 border-amber-200/80",
          accentCheckboxClass: "text-amber-600 focus:ring-amber-500",
          accentHoverTitleClass: "hover:text-amber-700",
          accentIcon: <TrendingDown className="h-3.5 w-3.5" />,
        })}
      </div>
    </div>
  );
});
