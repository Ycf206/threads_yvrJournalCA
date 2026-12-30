import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  ClipboardList,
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
  X,
} from "lucide-react";
import {
  formatWalmartFlagZh,
  type PostComposeDraft,
  type WalmartClearanceItem,
} from "../../shared/types";
import { api } from "../api";
import { PaginationBar } from "../components/PaginationBar";
import { WalmartPublishHistoryPanel } from "../components/WalmartPublishHistoryPanel";
import { formatVancouverTime, scrollToListTop } from "../utils";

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
const PAGE_SIZE_OPTIONS = [10, 30, 50] as const;
const DEFAULT_WALMART_URL = "https://www.walmart.ca/en/shop/clearance/6000204800999";

const STORAGE_IN_STOCK = "yvr_walmart_only_in_stock_v1";
const STORAGE_SOLD_BY_WALMART = "yvr_walmart_only_sold_by_walmart_v1";
const STORAGE_HIDE_PUBLISHED = "yvr_walmart_hide_published_v1";
const STORAGE_PAGE_SIZE = "yvr_walmart_page_size_v1";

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

function readPageSizePref(): number {
  try {
    const n = Number(window.localStorage.getItem(STORAGE_PAGE_SIZE));
    if (n === 10 || n === 30 || n === 50) return n;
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

interface WalmartTabProps {
  defaultMinDiscount: number;
  initialHistoryRetentionDays: number;
  refreshSignal: number;
  onOpenWalmartEditor: (item: WalmartClearanceItem) => void;
  onOpenPostComposer: (draft: PostComposeDraft | null) => void;
  onOpenSettings: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const WalmartTab = memo(function WalmartTab({
  defaultMinDiscount,
  initialHistoryRetentionDays,
  refreshSignal,
  onOpenWalmartEditor,
  onOpenPostComposer,
  onOpenSettings,
  notify,
}: WalmartTabProps) {
  const [viewMode, setViewMode] = useState<"clearance" | "history">("clearance");
  const [items, setItems] = useState<WalmartClearanceItem[]>([]);
  const [publishedCounts, setPublishedCounts] = useState<Record<string, number>>({});
  const [lastPublishedAt, setLastPublishedAt] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [sourceUrl, setSourceUrl] = useState(DEFAULT_WALMART_URL);
  const [blockedByVerification, setBlockedByVerification] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState<string | null>(null);
  const [staleCache, setStaleCache] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters & sorting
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
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Pagination
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(readPageSizePref);

  // Roundup selection
  const [selectedRoundupMap, setSelectedRoundupMap] = useState<
    Record<string, WalmartClearanceItem>
  >({});
  const [generatingRoundup, setGeneratingRoundup] = useState(false);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());

  const listRef = useRef<HTMLDivElement | null>(null);
  const prevDefaultDiscountRef = useRef(defaultMinDiscount);

  // Sync minDiscount when user updates the default threshold in Settings → Walmart
  useEffect(() => {
    if (prevDefaultDiscountRef.current !== defaultMinDiscount) {
      prevDefaultDiscountRef.current = defaultMinDiscount;
      setMinDiscount(defaultMinDiscount);
      setPage(1);
    }
  }, [defaultMinDiscount]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadClearance = useCallback(
    async (options?: { force?: boolean; silent?: boolean }) => {
      const force = Boolean(options?.force);
      const silent = Boolean(options?.silent);
      if (force) {
        setRefreshing(true);
      } else if (!silent) {
        setLoading(true);
      }

      try {
        const res = await api.getWalmartClearance({ force });
        setItems(res.items ?? []);
        setPublishedCounts(res.publishedCounts ?? {});
        setLastPublishedAt(res.lastPublishedAt ?? {});
        setFetchedAt(res.fetchedAt ?? null);
        setSourceUrl(res.sourceUrl || DEFAULT_WALMART_URL);
        setBlockedByVerification(Boolean(res.blockedByVerification));
        setCooldownUntil(res.cooldownUntil ?? null);
        setStaleCache(Boolean(res.stale));
        setErrorMsg(res.error ?? null);

        if (force) {
          if (res.blockedByVerification) {
            notify("info", res.error || "Walmart 暫時觸發驗證，已保留上次快取資料");
          } else if (res.cached) {
            notify("info", "資料剛更新過，已直接載入快取清單");
          } else if (res.ok) {
            notify("success", `已更新 Walmart 清倉清單（共 ${res.items.length} 項商品）`);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "載入 Walmart 清倉資料失敗";
        setErrorMsg(msg);
        if (!silent) {
          notify("error", msg);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    void loadClearance();
  }, [loadClearance]);

  const initialRefreshSignalRef = useRef(refreshSignal);
  useEffect(() => {
    if (refreshSignal === initialRefreshSignalRef.current) return;
    initialRefreshSignalRef.current = refreshSignal;
    void loadClearance({ silent: true });
  }, [refreshSignal, loadClearance]);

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

  const filterStats = useMemo(() => {
    let outOfStockCount = 0;
    let thirdPartyCount = 0;
    let publishedMatchCount = 0;
    let belowDiscountCount = 0;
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
        if (disc < minDiscount) {
          belowDiscountCount++;
          continue;
        }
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
          return (a.priceAmount ?? Number.MAX_SAFE_INTEGER) - (b.priceAmount ?? Number.MAX_SAFE_INTEGER);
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
      belowDiscountCount,
    };
  }, [items, publishedCounts, onlyInStock, onlySoldByWalmart, hidePublished, minDiscount, search, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filterStats.matched.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filterStats.matched.slice(start, start + pageSize);
  }, [filterStats.matched, safePage, pageSize]);

  useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  const selectedRoundupItems = useMemo(
    () => Object.values(selectedRoundupMap),
    [selectedRoundupMap]
  );

  function toggleRoundupItem(item: WalmartClearanceItem) {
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
      next[key] = item;
      return next;
    });
  }

  async function handleGenerateRoundup() {
    if (selectedRoundupItems.length < 2 || generatingRoundup) return;
    setGeneratingRoundup(true);
    try {
      const res = await api.generateWalmartRoundup({ items: selectedRoundupItems });
      setSelectedRoundupMap({});
      onOpenPostComposer(res.draft);
      notify(
        "success",
        `已以 ${res.model} 生成 ${selectedRoundupItems.length} 件 Walmart 清倉合輯草稿`
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "生成 Walmart 清倉合輯失敗");
    } finally {
      setGeneratingRoundup(false);
    }
  }

  const activeFilterCount =
    (onlyInStock ? 1 : 0) +
    (onlySoldByWalmart ? 1 : 0) +
    (minDiscount > 0 ? 1 : 0) +
    (hidePublished ? 1 : 0);

  const updatedAgeText = formatUpdatedAge(fetchedAt, nowTick);
  const refreshTooltip = updatedAgeText
    ? `手動更新 Walmart 清倉清單（${updatedAgeText}）`
    : "手動更新 Walmart 清倉清單";

  const inStockTooltip = onlyInStock
    ? `僅顯示有現貨${filterStats.outOfStockCount > 0 ? `（已隱藏 ${filterStats.outOfStockCount} 項缺貨）` : ""}，點擊顯示全部`
    : `僅顯示有現貨${filterStats.outOfStockCount > 0 ? `（含 ${filterStats.outOfStockCount} 項缺貨）` : ""}`;

  const hidePublishedTooltip = hidePublished
    ? `已隱藏已發佈商品${filterStats.publishedMatchCount > 0 ? `（${filterStats.publishedMatchCount} 項）` : ""}，點擊顯示全部`
    : `隱藏已發佈商品${filterStats.publishedMatchCount > 0 ? `（本清單有 ${filterStats.publishedMatchCount} 項已發佈）` : ""}`;

  return (
    <div className="space-y-3.5">
      {/* Top Mode Bar: Clearance List vs Publish History + Settings */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-xs">
          <button
            type="button"
            onClick={() => setViewMode("clearance")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "clearance"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <Store className="h-3.5 w-3.5" />
            <span>清倉清單</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode("history")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "history"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <ClipboardList className="h-3.5 w-3.5" />
            <span>發佈記錄</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenSettings}
            title="Walmart 分頁設定（預設高折扣、保存期限與帖文風格）"
            aria-label="Walmart 分頁設定"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </div>

      {viewMode === "history" ? (
        <WalmartPublishHistoryPanel
          retentionDays={initialHistoryRetentionDays}
          refreshSignal={refreshSignal}
          onHistoryChanged={() => void loadClearance({ silent: true })}
          notify={notify}
        />
      ) : (
        <>
          {/* Toolbar: Search, Filters & Actions */}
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
                      setPage(1);
                    }}
                    placeholder="篩選 Walmart 清倉商品名稱、品牌或編號..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-8 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch("");
                        setPage(1);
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
                  disabled={refreshing || loading}
                  onClick={() => void loadClearance({ force: true })}
                  title={refreshTooltip}
                  aria-label={refreshTooltip}
                  className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                >
                  <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
                </button>
              </div>

              {/* Filter & Sort Controls (Always visible on lg+, collapsible on mobile) */}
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
                    setPage(1);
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
                      setPage(1);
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

                {/* Page Size Dropdown (aligned with Amazon toolbar) */}
                <select
                  aria-label="每頁顯示數量"
                  value={pageSize}
                  onChange={(e) => {
                    const sz = Number(e.target.value);
                    setPageSize(sz);
                    try {
                      window.localStorage.setItem(STORAGE_PAGE_SIZE, String(sz));
                    } catch {
                      // ignore
                    }
                    setPage(1);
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
                    setPage(1);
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
                    setPage(1);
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
                    setPage(1);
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
                  disabled={refreshing || loading}
                  onClick={() => void loadClearance({ force: true })}
                  title={refreshTooltip}
                  aria-label={refreshTooltip}
                  className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
                </button>
              </div>
            </div>
          </div>

          {/* Verification / Stale Cache Notice Banner */}
          {blockedByVerification && (
            <div className="flex flex-wrap items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="font-semibold">
                  {staleCache
                    ? "Walmart 暫時觸發安全驗證，目前顯示上次快取資料"
                    : "Walmart 暫時要求人機驗證（Verify Your Identity）"}
                </p>
                <p className="text-[11px] text-amber-800/90">
                  {cooldownUntil
                    ? `系統已自動進入冷卻保護，預計於 ${formatVancouverTime(cooldownUntil)} 後再嘗試自動更新。`
                    : "請稍後再點擊手動更新，或直接於瀏覽器開啟 Walmart.ca 清倉頁瀏覽。"}
                </p>
              </div>
              <a
                href={sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
              >
                <span>開啟官網</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          )}

          {errorMsg && !blockedByVerification && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
              {errorMsg}
            </div>
          )}

          {/* Multi-select Walmart Roundup Bar */}
          {selectedRoundupItems.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-200 bg-sky-50/80 px-3.5 py-2.5 text-xs shadow-xs">
              <div className="flex flex-wrap items-center gap-2 text-sky-950">
                <span className="inline-flex items-center gap-1 font-semibold">
                  <Layers className="h-3.5 w-3.5 text-sky-600" />
                  已選 {selectedRoundupItems.length} / 5 件商品
                </span>
                {selectedRoundupItems.length < 2 && (
                  <span className="text-[11px] text-sky-700">再選 1 件即可生成清倉合輯</span>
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
                  title={`生成清倉特價合輯（已選 ${selectedRoundupItems.length} 件）`}
                  aria-label={`生成清倉特價合輯（${selectedRoundupItems.length} 件）`}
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

          {/* Product List */}
          <div
            ref={listRef}
            className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
          >
            {loading ? (
              <div className="divide-y divide-slate-100" aria-label="載入 Walmart 清倉清單中">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} className="flex items-start gap-3 px-3.5 py-3 animate-pulse">
                    <div className="h-16 w-16 shrink-0 rounded-xl bg-slate-100" />
                    <div className="min-w-0 flex-1 space-y-2 py-0.5">
                      <div className="flex items-center gap-2">
                        <div className="h-4 w-12 rounded bg-slate-100" />
                        <div className="h-4 w-20 rounded bg-slate-100" />
                        <div className="h-3 w-16 rounded bg-slate-100 ml-auto" />
                      </div>
                      <div className="h-4 w-11/12 rounded bg-slate-100" />
                      <div className="h-3 w-2/3 rounded bg-slate-100" />
                    </div>
                  </div>
                ))}
              </div>
            ) : pagedItems.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-slate-500 space-y-3">
                <p>
                  {items.length === 0
                    ? "暫時未能載入 Walmart 清倉商品，請稍後重試或直接前往官網。"
                    : `共抓到 ${items.length} 項清倉商品，但目前沒有符合篩選條件的項目（可調低折扣門檻或放寬賣家／現貨條件）。`}
                </p>
                <div className="flex items-center justify-center gap-2">
                  {items.length > 0 && (minDiscount > 0 || onlySoldByWalmart || onlyInStock || search) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch("");
                        setMinDiscount(0);
                        setOnlyInStock(false);
                        writeBoolPref(STORAGE_IN_STOCK, false);
                        setOnlySoldByWalmart(false);
                        writeBoolPref(STORAGE_SOLD_BY_WALMART, false);
                        setHidePublished(false);
                        writeBoolPref(STORAGE_HIDE_PUBLISHED, false);
                        setPage(1);
                      }}
                      className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      顯示全部 {items.length} 項商品
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => void loadClearance({ force: true })}
                    title="重新抓取"
                    aria-label="重新抓取"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
                  </button>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {pagedItems.map((item) => {
                  const key = item.usItemId.toUpperCase();
                  const showImg = Boolean(item.imageUrl) && !brokenImages[key];
                  const isSelected = Boolean(selectedRoundupMap[key]);
                  const pubCount = publishedCounts[key] ?? 0;
                  const lastPubIso = lastPublishedAt[key];
                  const flagZh = formatWalmartFlagZh(item.flag);

                  return (
                    <article
                      key={item.usItemId}
                      className={`flex items-start gap-2.5 sm:gap-3 px-3.5 py-3 transition ${
                        isSelected ? "bg-sky-50/45" : "hover:bg-slate-50/70"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleRoundupItem(item)}
                        title="勾選加入清倉特價合輯（2–5 件）"
                        aria-label={`勾選 ${item.title} 加入特價合輯`}
                        className="mt-1 h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 text-sky-600 focus:ring-sky-500"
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
                              setBrokenImages((prev) => ({ ...prev, [key]: true }))
                            }
                            className="h-16 w-16 rounded-xl border border-slate-100 bg-white object-contain p-1"
                          />
                        </a>
                      )}

                      <div className="min-w-0 flex-1 space-y-1.5">
                        {/* Price & Badges Row */}
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          {typeof item.discountPercent === "number" && item.discountPercent >= 1 && (
                            <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                              -{item.discountPercent}%
                            </span>
                          )}
                          {item.soldByWalmart ? (
                            <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-sky-800">
                              Sold by Walmart
                            </span>
                          ) : item.sellerName ? (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium leading-none text-slate-600">
                              {item.sellerName}
                            </span>
                          ) : null}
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
                        </div>

                        {/* Title + Meta + Generate Button */}
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0 flex-1 space-y-1">
                            <h3 className="text-[13px] font-medium leading-snug text-slate-900">
                              <a
                                href={item.productUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="block break-words hover:text-sky-700 hover:underline"
                              >
                                {item.title}
                              </a>
                            </h3>

                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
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
                                <span className="rounded-md border border-amber-200/80 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                                  {flagZh}
                                </span>
                              )}
                              <span
                                title={
                                  pubCount > 0 && lastPubIso
                                    ? `最近一次發佈：${formatVancouverTime(lastPubIso)}`
                                    : "此商品尚未有發佈記錄"
                                }
                                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                                  pubCount > 0
                                    ? "border-emerald-200/80 bg-emerald-50 text-emerald-700"
                                    : "border-slate-200/70 bg-slate-50 text-slate-500"
                                }`}
                              >
                                <Send className="h-2.5 w-2.5 shrink-0" />
                                <span>已發佈 {pubCount} 次</span>
                              </span>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center justify-end gap-1.5 sm:pt-0.5">
                            <button
                              type="button"
                              onClick={() => onOpenWalmartEditor(item)}
                              title="以此 Walmart 商品生成 Threads 帖文"
                              aria-label="以此 Walmart 商品生成 Threads 帖文"
                              className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg bg-gradient-to-r from-sky-600 to-indigo-600 text-white shadow-xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95"
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Pagination Footer */}
            {!loading && items.length > 0 && (
              <PaginationBar
                page={safePage}
                totalPages={totalPages}
                loading={loading}
                summaryText={`符合 ${filterStats.matched.length} / ${items.length} 項`}
                onPageChange={(nextPage) => {
                  setPage(nextPage);
                  scrollToListTop(listRef.current);
                }}
                className="rounded-none rounded-b-2xl border-0 border-t border-slate-200 bg-slate-50 shadow-none"
              />
            )}
          </div>
        </>
      )}
    </div>
  );
});
