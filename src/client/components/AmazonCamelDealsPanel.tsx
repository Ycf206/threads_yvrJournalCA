import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Award,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clock,
  EyeOff,
  Filter,
  Flame,
  Layers,
  Loader2,
  PackageCheck,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Star,
  TrendingDown,
  X,
} from "lucide-react";
import type {
  AmazonCamelDealItem,
  AmazonDeal,
  PostComposeDraft,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime, getVisiblePageNumbers, scrollToListTop } from "../utils";

interface AmazonCamelDealsPanelProps {
  historyRefreshKey?: number;
  onSelectItemForEditor: (syntheticDeal: AmazonDeal) => void;
  onOpenRoundupComposer?: (draft: PostComposeDraft) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

type CamelSortKey =
  | "newest"
  | "discount_desc"
  | "savings_desc"
  | "price_asc"
  | "price_desc"
  | "name_asc";

const SORT_OPTIONS: ReadonlyArray<{ value: CamelSortKey; label: string }> = [
  { value: "newest", label: "最新降價" },
  { value: "discount_desc", label: "折扣：高至低" },
  { value: "savings_desc", label: "省下金額：高至低" },
  { value: "price_asc", label: "價格：低至高" },
  { value: "price_desc", label: "價格：高至低" },
  { value: "name_asc", label: "名稱：A → Z" },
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

const PAGE_SIZE_OPTIONS = [5, 10] as const;
type CamelPageSize = (typeof PAGE_SIZE_OPTIONS)[number];

const HIDE_OOS_STORAGE_KEY = "yvr_amazon_camel_hide_oos_v1";
const HIDE_PUBLISHED_STORAGE_KEY = "yvr_amazon_camel_hide_published_v1";
const PAGE_SIZE_STORAGE_KEY = "yvr_amazon_camel_page_size_v1";
const MIN_DISCOUNT_STORAGE_KEY = "yvr_amazon_camel_min_discount_v1";

const VANCOUVER_CLOCK_FMT = new Intl.DateTimeFormat("zh-Hant-CA", {
  timeZone: "America/Vancouver",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function readBoolPref(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function readPageSizePref(): CamelPageSize {
  try {
    const val = Number(window.localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    if (val === 5 || val === 10) return val;
  } catch {
    // ignore storage errors
  }
  return 10;
}

function readMinDiscountPref(): number {
  try {
    const val = Number(window.localStorage.getItem(MIN_DISCOUNT_STORAGE_KEY));
    if (Number.isFinite(val) && val >= 0 && val <= 99) return Math.round(val);
  } catch {
    // ignore storage errors
  }
  return 0;
}

function formatCacheAge(iso: string | null, nowMs: number): string | null {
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

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return VANCOUVER_CLOCK_FMT.format(d);
}

function toSyntheticCamelDeal(item: AmazonCamelDealItem): AmazonDeal {
  const creators = item.creatorsItem ?? null;
  const effectiveCurrent =
    creators?.priceDisplay || item.currentPriceDisplay || null;
  const effectiveOriginal =
    creators?.savingBasisDisplay || item.originalPriceDisplay || null;
  const effectiveDiscount =
    typeof item.discountPercent === "number" && item.discountPercent > 0
      ? item.discountPercent
      : creators?.savingsPercent ?? null;

  return {
    id: item.id,
    asin: item.asin,
    title: creators?.title || item.title,
    price_summary: item.priceSummary,
    discount_pct: effectiveDiscount,
    current_price: effectiveCurrent,
    original_price: effectiveOriginal,
    deal_badge: creators?.dealBadge ?? item.dealBadge,
    amazon_url: creators?.detailPageUrl || item.amazonUrl,
    pub_date: item.pubDate,
    fetched_date: item.fetchedDate,
    fetched_at: item.fetchedAt,
    status: "new",
    is_deleted: 0,
    image_url: creators?.imageUrl ?? item.imageUrl,
    brand: creators?.brand ?? item.brand,
    availability: creators?.availability ?? null,
    is_out_of_stock: item.isOutOfStock ? 1 : 0,
    merchant_name: creators?.merchantName ?? null,
    features_json: item.features.length > 0 ? JSON.stringify(item.features) : null,
    affiliate_url: creators?.detailPageUrl || item.amazonUrl,
    api_enriched_at: item.enrichedAt,
    creators_item: creators,
    camel_url: item.camelUrl,
    publish_source_type: "camel",
  };
}

export function AmazonCamelDealsPanel({
  historyRefreshKey = 0,
  onSelectItemForEditor,
  onOpenRoundupComposer,
  notify,
}: AmazonCamelDealsPanelProps) {
  const [items, setItems] = useState<AmazonCamelDealItem[]>([]);
  const [todayDate, setTodayDate] = useState<string>("");
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [minDiscount, setMinDiscount] = useState<number>(() => readMinDiscountPref());
  const [sortBy, setSortBy] = useState<CamelSortKey>("newest");
  const [pageSize, setPageSize] = useState<CamelPageSize>(() => readPageSizePref());
  const [page, setPage] = useState(1);
  const [hideOutOfStock, setHideOutOfStock] = useState<boolean>(() =>
    readBoolPref(HIDE_OOS_STORAGE_KEY)
  );
  const [hidePublished, setHidePublished] = useState<boolean>(() =>
    readBoolPref(HIDE_PUBLISHED_STORAGE_KEY)
  );
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());

  const [publishedCountsByAsin, setPublishedCountsByAsin] = useState<Record<string, number>>({});
  const [publishedLastAtByAsin, setPublishedLastAtByAsin] = useState<Record<string, string>>({});

  const [selectedRoundupMap, setSelectedRoundupMap] = useState<
    Record<string, AmazonCamelDealItem>
  >({});
  const [generatingRoundup, setGeneratingRoundup] = useState(false);

  const listTopRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(HIDE_OOS_STORAGE_KEY, hideOutOfStock ? "1" : "0");
    } catch {
      // ignore
    }
  }, [hideOutOfStock]);

  useEffect(() => {
    try {
      window.localStorage.setItem(HIDE_PUBLISHED_STORAGE_KEY, hidePublished ? "1" : "0");
    } catch {
      // ignore
    }
  }, [hidePublished]);

  useEffect(() => {
    try {
      window.localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(pageSize));
    } catch {
      // ignore
    }
  }, [pageSize]);

  useEffect(() => {
    try {
      window.localStorage.setItem(MIN_DISCOUNT_STORAGE_KEY, String(minDiscount));
    } catch {
      // ignore
    }
  }, [minDiscount]);

  useEffect(() => {
    if (!fetchedAt) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [fetchedAt]);

  const loadCamelDeals = useCallback(
    async (opts?: { force?: boolean; silent?: boolean }) => {
      const isForce = Boolean(opts?.force);
      if (isForce) {
        setRefreshing(true);
      } else if (!opts?.silent) {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await api.getAmazonCamelDeals({ force: isForce });
        setItems(res.items ?? []);
        setTodayDate(res.todayDate || "");
        setFetchedAt(res.fetchedAt ?? null);
        setFromCache(Boolean(res.cached));
        setNowTick(Date.now());
        if (res.error) setError(res.error);

        const nextCounts: Record<string, number> = {};
        const nextLastAt: Record<string, string> = {};
        for (const it of res.items ?? []) {
          const key = it.asin.toUpperCase();
          if (typeof it.publishCount === "number" && it.publishCount > 0) {
            nextCounts[key] = it.publishCount;
          }
          if (it.lastPublishedAt) {
            nextLastAt[key] = it.lastPublishedAt;
          }
        }
        setPublishedCountsByAsin(nextCounts);
        setPublishedLastAtByAsin(nextLastAt);

        if (isForce) {
          if (res.ok) {
            notify(
              "success",
              res.cached
                ? `即時降價已是最新（今日 ${res.items.length} 件）`
                : `已更新 CamelCamelCamel 即時降價（今日共 ${res.items.length} 件）`
            );
          } else {
            notify("error", res.error || "更新即時降價失敗");
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "載入即時降價失敗";
        setError(msg);
        if (isForce) notify("error", msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    void loadCamelDeals();
  }, [loadCamelDeals]);

  useEffect(() => {
    if (historyRefreshKey <= 0) return;
    let cancelled = false;
    api
      .getAmazonPublishCounts()
      .then((res) => {
        if (cancelled) return;
        setPublishedCountsByAsin(res.counts ?? {});
        setPublishedLastAtByAsin(res.lastPublishedAt ?? {});
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, [historyRefreshKey]);

  const selectedRoundupItems = useMemo(
    () => Object.values(selectedRoundupMap),
    [selectedRoundupMap]
  );

  const toggleRoundupItem = useCallback(
    (item: AmazonCamelDealItem) => {
      const key = item.asin.toUpperCase();
      setSelectedRoundupMap((prev) => {
        if (prev[key]) {
          const next = { ...prev };
          delete next[key];
          return next;
        }
        if (Object.keys(prev).length >= 5) {
          notify("info", "特價合輯每次最多可選 5 件商品");
          return prev;
        }
        return { ...prev, [key]: item };
      });
    },
    [notify]
  );

  const handleGenerateRoundup = useCallback(async () => {
    if (!onOpenRoundupComposer) return;
    if (selectedRoundupItems.length < 2) {
      notify("info", "請至少勾選 2 件商品來生成特價合輯");
      return;
    }
    setGeneratingRoundup(true);
    try {
      const res = await api.generateAmazonRoundup({
        items: selectedRoundupItems.map((it) => ({
          asin: it.asin,
          title: it.creatorsItem?.title || it.title,
          priceDisplay: it.creatorsItem?.priceDisplay || it.currentPriceDisplay,
          savingBasisDisplay: it.creatorsItem?.savingBasisDisplay || it.originalPriceDisplay,
          savingsPercentage: it.discountPercent,
          detailPageUrl: it.creatorsItem?.detailPageUrl || it.amazonUrl,
          imageUrl: it.creatorsItem?.imageUrl || it.imageUrl,
        })),
      });
      const first = selectedRoundupItems[0];
      onOpenRoundupComposer({
        feed_item_id: null,
        feed_title: `Amazon.ca 即時降價 ${selectedRoundupItems.length} 件合輯`,
        feed_url: first?.amazonUrl ?? null,
        channel_id: null,
        content: res.content,
        media_type: res.imageUrls.length > 0 ? "IMAGE" : "TEXT",
        image_url: res.imageUrls[0] ?? null,
        image_urls: res.imageUrls,
        thread_replies: res.threadReplies,
        amazon_publish: {
          source_type: "camel",
          asin: first?.asin ?? null,
          product_title: `Amazon.ca 即時降價 ${selectedRoundupItems.length} 件合輯`,
          product_url: first?.amazonUrl ?? null,
          extra_items: selectedRoundupItems.map((it) => ({
            asin: it.asin,
            product_title: it.creatorsItem?.title || it.title,
            product_url: it.creatorsItem?.detailPageUrl || it.amazonUrl,
          })),
        },
        topic_tag: "溫哥華生活",
        source_url: null,
        include_source_url: false,
      });
      setSelectedRoundupMap({});
      notify("success", `已生成 ${selectedRoundupItems.length} 件商品特價合輯`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "生成特價合輯失敗");
    } finally {
      setGeneratingRoundup(false);
    }
  }, [selectedRoundupItems, onOpenRoundupComposer, notify]);

  const { filteredItems, oosCount, publishedMatchCount } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let oos = 0;
    let pubMatch = 0;

    const list = items.filter((item) => {
      if (q) {
        const hay = `${item.title} ${item.rawTitle} ${item.asin} ${item.brand ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (minDiscount > 0) {
        const pct = item.discountPercent ?? 0;
        if (pct < minDiscount) return false;
      }
      const isPub = (publishedCountsByAsin[item.asin.toUpperCase()] ?? 0) > 0;
      if (isPub) pubMatch++;
      if (item.isOutOfStock) oos++;
      if (hideOutOfStock && item.isOutOfStock) return false;
      if (hidePublished && isPub) return false;
      return true;
    });

    list.sort((a, b) => {
      const timeDesc = Date.parse(b.pubDate) - Date.parse(a.pubDate);
      switch (sortBy) {
        case "discount_desc": {
          const da = a.discountPercent ?? -1;
          const db = b.discountPercent ?? -1;
          if (db !== da) return db - da;
          return timeDesc;
        }
        case "savings_desc": {
          const sa = a.savingsAmount ?? -1;
          const sb = b.savingsAmount ?? -1;
          if (sb !== sa) return sb - sa;
          return timeDesc;
        }
        case "price_asc": {
          const pa = a.currentPrice ?? Number.POSITIVE_INFINITY;
          const pb = b.currentPrice ?? Number.POSITIVE_INFINITY;
          if (pa !== pb) return pa - pb;
          return timeDesc;
        }
        case "price_desc": {
          const pa = a.currentPrice ?? -1;
          const pb = b.currentPrice ?? -1;
          if (pb !== pa) return pb - pa;
          return timeDesc;
        }
        case "name_asc":
          return a.title.localeCompare(b.title, "en", { numeric: true, sensitivity: "base" });
        case "newest":
        default:
          return timeDesc;
      }
    });

    return {
      filteredItems: list,
      oosCount: oos,
      publishedMatchCount: pubMatch,
    };
  }, [
    items,
    searchQuery,
    minDiscount,
    sortBy,
    hideOutOfStock,
    hidePublished,
    publishedCountsByAsin,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const handleGoPage = useCallback((nextPage: number) => {
    setPage(nextPage);
    scrollToListTop(listTopRef.current);
  }, []);

  const cacheAgeLabel = formatCacheAge(fetchedAt, nowTick);
  const refreshTooltip = cacheAgeLabel
    ? `手動更新今日即時降價（${cacheAgeLabel}${fromCache ? " · 快取" : ""}）`
    : "手動更新今日即時降價";
  const hasActiveFilters =
    minDiscount > 0 || sortBy !== "newest" || hideOutOfStock || hidePublished;

  return (
    <div className="space-y-3">
      {/* Toolbar: Search + Discount Filter + Sort + Page Size + Icon Toggles + Refresh */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2.5">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="搜尋今日即時降價商品名稱、品牌或 ASIN..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-8 py-1.5 sm:py-2 text-base sm:text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setPage(1);
                  }}
                  title="清除搜尋關鍵字"
                  aria-label="清除搜尋關鍵字"
                  className="absolute right-2 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200/80 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Mobile collapsible filter button */}
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              title="篩選折扣、排序、每頁數量與顯示設定"
              aria-label="篩選折扣、排序、每頁數量與顯示設定"
              aria-expanded={mobileFiltersOpen}
              className={`relative inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition ${
                mobileFiltersOpen || hasActiveFilters
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <Filter className="h-4 w-4" />
              {hasActiveFilters && (
                <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-indigo-600 ring-2 ring-white" />
              )}
            </button>

            {/* Mobile manual refresh */}
            <button
              type="button"
              disabled={refreshing || loading}
              onClick={() => void loadCamelDeals({ force: true })}
              title={refreshTooltip}
              aria-label={refreshTooltip}
              className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>

          {/* Filter & Sort Controls */}
          <div
            className={`${
              mobileFiltersOpen ? "flex" : "hidden"
            } lg:flex flex-wrap lg:flex-nowrap items-center gap-1.5 sm:gap-2 pt-2 lg:pt-0 border-t border-slate-100 lg:border-0`}
          >
            <select
              aria-label="最低折扣百分比"
              value={minDiscount}
              onChange={(e) => {
                setMinDiscount(Number(e.target.value));
                setPage(1);
              }}
              className="shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
            >
              {DISCOUNT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as CamelSortKey);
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
                setPageSize(Number(e.target.value) as CamelPageSize);
                setPage(1);
              }}
              className="shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
            >
              {PAGE_SIZE_OPTIONS.map((sz) => (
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
                  ? `僅顯示有現貨${oosCount > 0 ? `（已隱藏 ${oosCount} 項缺貨）` : ""}，點擊顯示全部`
                  : `隱藏缺貨商品${oosCount > 0 ? `（含 ${oosCount} 項缺貨）` : ""}`
              }
              aria-label="隱藏缺貨商品"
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
                  : `隱藏已發佈商品${publishedMatchCount > 0 ? `（今日有 ${publishedMatchCount} 項已發佈）` : ""}`
              }
              aria-label="隱藏已發佈商品"
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition active:scale-95 ${
                hidePublished
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              <EyeOff className="h-4 w-4" />
            </button>

            <button
              type="button"
              disabled={refreshing || loading}
              onClick={() => void loadCamelDeals({ force: true })}
              title={refreshTooltip}
              aria-label={refreshTooltip}
              className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
      </div>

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
              disabled={
                generatingRoundup || selectedRoundupItems.length < 2 || !onOpenRoundupComposer
              }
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

      {/* Results List + Pagination Footer */}
      <div
        ref={listTopRef}
        className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
      >
        {error && (
          <div className="border-b border-rose-100 bg-rose-50/70 px-3.5 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        {loading && items.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
            <span>正在載入今日即時降價商品...</span>
          </div>
        ) : pageItems.length === 0 ? (
          <div className="px-4 py-12 text-center space-y-2">
            <TrendingDown className="mx-auto h-7 w-7 text-slate-300" />
            <p className="text-sm font-medium text-slate-700">
              {items.length === 0
                ? `今日${todayDate ? `（${todayDate}）` : ""}暫無即時降價商品`
                : "找不到符合目前篩選條件的降價商品"}
            </p>
            {items.length > 0 && (hasActiveFilters || searchQuery.trim()) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setMinDiscount(0);
                  setSortBy("newest");
                  setHideOutOfStock(false);
                  setHidePublished(false);
                  setPage(1);
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                重設篩選條件
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {pageItems.map((item) => {
              const creators = item.creatorsItem ?? null;
              const asinKey = item.asin.toUpperCase();
              const pubCount = publishedCountsByAsin[asinKey] ?? 0;
              const lastPubAt = publishedLastAtByAsin[asinKey] ?? null;
              const displayImage = creators?.imageUrl ?? item.imageUrl;
              const showImg = Boolean(displayImage && !brokenImages[item.asin]);
              const isSelectedForRoundup = Boolean(selectedRoundupMap[asinKey]);

              const hasSalesRank =
                typeof creators?.salesRank === "number" && creators.salesRank > 0;
              const hasRating =
                typeof creators?.starRating === "number" && creators.starRating > 0;
              const clockLabel = formatClock(item.pubDate);

              return (
                <article
                  key={item.id}
                  className={`flex items-start gap-2.5 sm:gap-3 px-3.5 py-3 transition ${
                    isSelectedForRoundup
                      ? "bg-indigo-50/40"
                      : item.isOutOfStock
                        ? "bg-slate-50/50 opacity-75 hover:opacity-100"
                        : "hover:bg-slate-50/70"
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
                      href={item.amazonUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0"
                    >
                      <img
                        src={displayImage!}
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
                    {/* Layer 1: Price, Discount & Savings Row */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {typeof item.discountPercent === "number" && item.discountPercent >= 1 && (
                        <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                          -{Math.round(item.discountPercent)}%
                        </span>
                      )}
                      {item.currentPriceDisplay && (
                        <span className="font-mono text-xs font-bold text-emerald-700">
                          {item.currentPriceDisplay}
                        </span>
                      )}
                      {item.originalPriceDisplay && (
                        <span className="font-mono text-[11px] text-slate-400 line-through">
                          {item.originalPriceDisplay}
                        </span>
                      )}
                      {item.savingsDisplay && (
                        <span className="font-mono text-[10px] font-medium text-rose-600">
                          省 {item.savingsDisplay}
                        </span>
                      )}
                      {item.isOutOfStock && (
                        <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-rose-700">
                          缺貨／無價
                        </span>
                      )}
                    </div>

                    {/* Layer 2: 2-Line Clamped Product Title */}
                    <h3 className="text-[13px] font-medium leading-snug text-slate-900">
                      <a
                        href={item.amazonUrl}
                        target="_blank"
                        rel="noreferrer"
                        title={`${item.title} · ${formatVancouverTime(item.pubDate)}`}
                        className="line-clamp-2 break-words hover:text-indigo-700 hover:underline"
                      >
                        {item.title}
                      </a>
                    </h3>

                    {/* Layer 3: Signals + Actions */}
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        {clockLabel && (
                          <span
                            title={`降價偵測時間：${formatVancouverTime(item.pubDate)}`}
                            className="inline-flex items-center gap-0.5 font-mono text-[10px] text-slate-500"
                          >
                            <Clock className="h-2.5 w-2.5 shrink-0 text-slate-400" />
                            <span>{clockLabel}</span>
                          </span>
                        )}
                        {creators?.dealBadge && (
                          <span
                            title={creators.dealBadge}
                            className="inline-flex items-center gap-0.5 rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-orange-800"
                          >
                            <Flame className="h-2.5 w-2.5 shrink-0" />
                            <span>
                              {/limited[- ]?time/i.test(creators.dealBadge)
                                ? "限時"
                                : creators.dealBadge}
                            </span>
                          </span>
                        )}
                        {hasSalesRank && (
                          <span
                            title={`暢銷 #${creators!.salesRank!.toLocaleString()}${
                              creators!.salesRankCategory ? ` · ${creators!.salesRankCategory}` : ""
                            }`}
                            className="inline-flex items-center gap-0.5 rounded border border-amber-200/70 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-900"
                          >
                            <Award className="h-2.5 w-2.5 shrink-0 text-amber-600" />
                            <span>#{creators!.salesRank!.toLocaleString()}</span>
                          </span>
                        )}
                        {hasRating && (
                          <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
                            <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                            <span>{creators!.starRating!.toFixed(1)}</span>
                            {typeof creators!.reviewCount === "number" &&
                              creators!.reviewCount > 0 && (
                                <span className="font-normal text-slate-400">
                                  ({creators!.reviewCount.toLocaleString()})
                                </span>
                              )}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(item.asin);
                            notify("success", `已複製 ASIN：${item.asin}`);
                          }}
                          title="點擊複製 ASIN"
                          className="rounded px-1 py-0.5 font-mono text-[10px] text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        >
                          {item.asin}
                        </button>
                        {pubCount > 0 && (
                          <span
                            title={
                              lastPubAt
                                ? `已發佈 ${pubCount} 次（上次：${formatVancouverTime(lastPubAt)}）`
                                : `已發佈 ${pubCount} 次`
                            }
                            className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-emerald-700"
                          >
                            <Send className="h-2.5 w-2.5" />
                            <span>已發佈{pubCount > 1 ? ` ×${pubCount}` : ""}</span>
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <a
                          href={item.camelUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="查看 CamelCamelCamel 歷史價格走勢"
                          aria-label="查看 CamelCamelCamel 歷史價格走勢"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
                        >
                          <TrendingDown className="h-3.5 w-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={() => onSelectItemForEditor(toSyntheticCamelDeal(item))}
                          title="以此商品生成 Threads 帖文"
                          aria-label={`為 ${item.title} 生成帖文`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-sky-600 to-indigo-600 text-white shadow-xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95"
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
        {filteredItems.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-600">
            <span className="font-mono text-[11px] tabular-nums">
              {todayDate ? `${todayDate} · ` : ""}共 {filteredItems.length} 件（第 {safePage} /{" "}
              {totalPages} 頁）
            </span>

            {totalPages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => handleGoPage(1)}
                  title="第一頁"
                  aria-label="第一頁"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronsLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => handleGoPage(Math.max(1, safePage - 1))}
                  title="上一頁"
                  aria-label="上一頁"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                {getVisiblePageNumbers(safePage, totalPages).map((entry, idx) =>
                  entry === "..." ? (
                    <span key={`dots-${idx}`} className="px-1 text-[11px] text-slate-400">
                      …
                    </span>
                  ) : (
                    <button
                      key={entry}
                      type="button"
                      onClick={() => handleGoPage(entry)}
                      className={`inline-flex h-7 min-w-7 items-center justify-center rounded-lg px-1.5 font-mono text-[11px] font-semibold transition ${
                        entry === safePage
                          ? "bg-slate-900 text-white"
                          : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      {entry}
                    </button>
                  )
                )}
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => handleGoPage(Math.min(totalPages, safePage + 1))}
                  title="下一頁"
                  aria-label="下一頁"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => handleGoPage(totalPages)}
                  title="最末頁"
                  aria-label="最末頁"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronsRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
