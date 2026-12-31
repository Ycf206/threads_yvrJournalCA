import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Award,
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
  Tag,
  Ticket,
  X,
} from "lucide-react";
import type {
  AmazonCuratedDealItem,
  AmazonDeal,
  PostComposeDraft,
} from "../../shared/types";
import { reconcileCuratedPromoOptions } from "../../shared/amazonPromo";
import { api } from "../api";
import { formatVancouverTime, getVisiblePageNumbers, scrollToListTop } from "../utils";

interface AmazonCuratedDealsPanelProps {
  historyRefreshKey?: number;
  onSelectItemForEditor: (syntheticDeal: AmazonDeal) => void;
  onOpenRoundupComposer?: (draft: PostComposeDraft) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

type CuratedSortKey = "newest" | "discount_desc" | "price_asc" | "price_desc";

const SORT_OPTIONS: ReadonlyArray<{ value: CuratedSortKey; label: string }> = [
  { value: "newest", label: "最新情報" },
  { value: "discount_desc", label: "折扣：高至低" },
  { value: "price_asc", label: "價格：低至高" },
  { value: "price_desc", label: "價格：高至低" },
];

const PAGE_SIZE_OPTIONS = [5, 10] as const;
type CuratedPageSize = (typeof PAGE_SIZE_OPTIONS)[number];

const HIDE_UNAVAILABLE_STORAGE_KEY = "yvr_amazon_curated_hide_unavailable_v1";
const HIDE_PUBLISHED_STORAGE_KEY = "yvr_amazon_curated_hide_published_v1";
const PAGE_SIZE_STORAGE_KEY = "yvr_amazon_curated_page_size_v1";

function readBoolPref(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function readPageSizePref(): CuratedPageSize {
  try {
    const val = Number(window.localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    if (val === 5 || val === 10) return val;
  } catch {
    // ignore storage errors
  }
  return 10;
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

function formatSavingsDisplay(val: number | null): string | null {
  if (val === null || !Number.isFinite(val) || val <= 0) return null;
  const r = Math.round(val * 100) / 100;
  return `$${r.toFixed(2)}`;
}

function formatCompactPriceDisplay(val: number | null, fallback?: string | null): string | null {
  if (val !== null && Number.isFinite(val) && val > 0) {
    return `$${val.toFixed(2)}`;
  }
  return fallback ?? null;
}

function toSyntheticCuratedDeal(item: AmazonCuratedDealItem): AmazonDeal {
  const nowIso = new Date().toISOString();
  const todayStr = nowIso.slice(0, 10);
  const liveCreatorsItem = item.liveCheck?.creatorsItem ?? null;
  const livePriceNum = item.liveCheck?.livePrice ?? liveCreatorsItem?.priceAmount ?? null;
  const fallbackBasePrice =
    livePriceNum ??
    (item.hasCoupon && !item.promoCode && item.listingPrice !== null
      ? item.listingPrice
      : !item.promoCode
        ? item.dealPrice
        : null);

  const reconciledOptions = reconcileCuratedPromoOptions({
    livePriceNum: fallbackBasePrice,
    hasCoupon: item.hasCoupon,
    couponAmount: item.couponAmount,
    couponPercentOff: item.couponPercentOff,
    hasPromoCode: Boolean(item.promoCode),
    promoCode: item.promoCode,
    targetFinalPrice: item.dealPrice,
    otherPromoText: item.otherPromoNote,
  });

  const effectiveCurrent =
    item.liveCheck?.livePriceDisplay ??
    (item.hasCoupon && !item.promoCode && item.listingPriceDisplay
      ? item.listingPriceDisplay
      : item.dealPriceDisplay);

  const summaryParts: string[] = [];
  if (item.dealPriceDisplay) summaryParts.push(`特價 ${item.dealPriceDisplay}`);
  if (item.originalPriceDisplay) summaryParts.push(`原價 ${item.originalPriceDisplay}`);
  if (typeof item.discountPercent === "number" && item.discountPercent > 0) {
    const saved = formatSavingsDisplay(item.savingsAmount);
    summaryParts.push(`減 ${item.discountPercent}%${saved ? ` / 省 ${saved}` : ""}`);
  }
  if (item.couponNote) summaryParts.push(item.couponNote);
  if (item.promoCode) summaryParts.push(`優惠碼 ${item.promoCode}`);

  return {
    id: "",
    asin: item.asin,
    title: liveCreatorsItem?.title || item.title,
    price_summary: summaryParts.join("｜"),
    discount_pct: liveCreatorsItem?.savingsPercent ?? item.discountPercent,
    current_price: effectiveCurrent,
    original_price: item.liveCheck?.liveOriginalPriceDisplay ?? item.originalPriceDisplay,
    deal_badge:
      liveCreatorsItem?.dealBadge ??
      (item.hasCoupon ? "頁面優惠券" : item.promoCode ? "優惠碼" : null),
    amazon_url: liveCreatorsItem?.detailPageUrl || item.amazonUrl,
    pub_date: item.publishedAt,
    fetched_date: todayStr,
    fetched_at: nowIso,
    status: "new",
    is_deleted: 0,
    image_url: liveCreatorsItem?.imageUrl || item.imageUrl,
    brand: liveCreatorsItem?.brand ?? null,
    availability: liveCreatorsItem?.availability ?? item.liveCheck?.availability ?? null,
    is_out_of_stock: item.liveCheck?.isOutOfStock ? 1 : 0,
    merchant_name: liveCreatorsItem?.merchantName ?? null,
    features_json:
      liveCreatorsItem?.features && liveCreatorsItem.features.length > 0
        ? JSON.stringify(liveCreatorsItem.features)
        : null,
    affiliate_url: liveCreatorsItem?.detailPageUrl || item.amazonUrl,
    api_enriched_at: liveCreatorsItem ? (item.liveCheck?.checkedAt ?? nowIso) : null,
    creators_item: liveCreatorsItem,
    initial_deal_options: reconciledOptions,
    curated_source_url: item.postUrl,
    curated_meta: {
      hasCoupon: item.hasCoupon,
      couponAmount: item.couponAmount,
      couponPercentOff: item.couponPercentOff,
      hasPromoCode: Boolean(item.promoCode),
      promoCode: item.promoCode,
      targetFinalPrice: item.dealPrice,
    },
  };
}

export function AmazonCuratedDealsPanel({
  historyRefreshKey = 0,
  onSelectItemForEditor,
  onOpenRoundupComposer,
  notify,
}: AmazonCuratedDealsPanelProps) {
  const [items, setItems] = useState<AmazonCuratedDealItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [retentionDays, setRetentionDays] = useState<number>(7);
  const [liveCheckedCount, setLiveCheckedCount] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [onlyWithPromo, setOnlyWithPromo] = useState(false);
  const [sortBy, setSortBy] = useState<CuratedSortKey>("newest");
  const [pageSize, setPageSize] = useState<CuratedPageSize>(() => readPageSizePref());
  const [page, setPage] = useState(1);
  const [hideUnavailable, setHideUnavailable] = useState<boolean>(() =>
    readBoolPref(HIDE_UNAVAILABLE_STORAGE_KEY)
  );
  const [hidePublished, setHidePublished] = useState<boolean>(() =>
    readBoolPref(HIDE_PUBLISHED_STORAGE_KEY)
  );
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [selectedRoundupMap, setSelectedRoundupMap] = useState<
    Record<string, AmazonCuratedDealItem>
  >({});
  const [generatingRoundup, setGeneratingRoundup] = useState(false);

  const listTopRef = useRef<HTMLDivElement | null>(null);
  const loadedOnceRef = useRef(false);

  const selectedRoundupItems = useMemo(
    () => Object.values(selectedRoundupMap),
    [selectedRoundupMap]
  );

  function toggleRoundupItem(item: AmazonCuratedDealItem) {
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
          title: it.liveCheck?.creatorsItem?.title || it.title,
          priceDisplay: it.dealPriceDisplay ?? it.liveCheck?.livePriceDisplay ?? null,
          savingBasisDisplay: it.originalPriceDisplay ?? it.liveCheck?.liveOriginalPriceDisplay ?? null,
          savingsPercentage: it.discountPercent ?? it.liveCheck?.liveSavingsPercent ?? null,
          detailPageUrl: it.liveCheck?.creatorsItem?.detailPageUrl || it.amazonUrl,
          imageUrl: it.liveCheck?.creatorsItem?.imageUrl || it.imageUrl,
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
          source_type: "curated",
          product_title: `Amazon.ca 精選 ${selectedRoundupItems.length} 件特價合輯`,
          extra_items: selectedRoundupItems.map((it) => ({
            asin: it.asin,
            product_title: it.liveCheck?.creatorsItem?.title || it.title,
            product_url: it.liveCheck?.creatorsItem?.detailPageUrl || it.amazonUrl,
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

  const loadCuratedDeals = useCallback(
    async (opts?: { force?: boolean; silent?: boolean }) => {
      const force = Boolean(opts?.force);
      if (force) {
        setRefreshing(true);
      } else if (!opts?.silent && !loadedOnceRef.current) {
        setLoading(true);
      }

      try {
        const res = await api.getAmazonCuratedDeals({ force });
        loadedOnceRef.current = true;
        setItems(res.items ?? []);
        setFetchedAt(res.fetchedAt ?? null);
        setFromCache(Boolean(res.cached));
        if (typeof res.retentionDays === "number") {
          setRetentionDays(res.retentionDays);
        }
        setLiveCheckedCount(res.liveCheckedCount ?? 0);
        setErrorMsg(
          res.ok ? (res.stale && res.error ? res.error : null) : res.error || "無法載入精選情報"
        );
        setNowTick(Date.now());
        if (force) {
          if (res.ok && !res.stale) {
            const checkPart =
              (res.liveCheckedCount ?? 0) > 0
                ? `，已核對 ${res.liveCheckedCount} 項即時價與庫存`
                : "";
            notify(
              "success",
              res.cached
                ? `精選情報剛已更新（共 ${res.items.length} 項${checkPart}）`
                : `已更新精選情報（共 ${res.items.length} 項${checkPart}）`
            );
          } else if (res.error) {
            notify("info", res.error);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "載入精選情報失敗";
        setErrorMsg(msg);
        if (force) {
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
    void loadCuratedDeals({ silent: loadedOnceRef.current });
  }, [loadCuratedDeals, historyRefreshKey]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(HIDE_UNAVAILABLE_STORAGE_KEY, hideUnavailable ? "1" : "0");
    } catch {
      // ignore
    }
  }, [hideUnavailable]);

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

  const categoryOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      for (const cat of item.categories) {
        counts.set(cat, (counts.get(cat) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
  }, [items]);

  const promoCount = useMemo(
    () => items.filter((it) => it.hasCoupon || Boolean(it.promoCode)).length,
    [items]
  );

  const { matched, publishedMatchCount, unavailableCount } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let pubCount = 0;
    let unavailCount = 0;
    const result: AmazonCuratedDealItem[] = [];

    for (const item of items) {
      const isPublished = (item.publishCount ?? 0) > 0;
      if (isPublished) pubCount++;
      const liveStatus = item.liveCheck?.status;
      const isUnavailable = liveStatus === "out_of_stock" || liveStatus === "expired";
      if (isUnavailable) unavailCount++;

      if (hideUnavailable && isUnavailable) continue;
      if (hidePublished && isPublished) continue;
      if (selectedCategory !== "ALL" && !item.categories.includes(selectedCategory)) continue;
      if (onlyWithPromo && !item.hasCoupon && !item.promoCode) continue;
      if (q) {
        const hay = [
          item.title,
          item.rawTitle,
          item.liveCheck?.creatorsItem?.title ?? "",
          item.asin,
          item.promoCode ?? "",
          item.couponNote ?? "",
          item.categories.join(" "),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) continue;
      }
      result.push(item);
    }

    if (sortBy !== "newest") {
      result.sort((a, b) => {
        if (sortBy === "discount_desc") {
          const diff = (b.discountPercent ?? -1) - (a.discountPercent ?? -1);
          if (diff !== 0) return diff;
          return (b.savingsAmount ?? -1) - (a.savingsAmount ?? -1);
        }
        if (sortBy === "price_asc") {
          return (a.dealPrice ?? Number.MAX_SAFE_INTEGER) - (b.dealPrice ?? Number.MAX_SAFE_INTEGER);
        }
        if (sortBy === "price_desc") {
          return (b.dealPrice ?? -1) - (a.dealPrice ?? -1);
        }
        return 0;
      });
    }

    return { matched: result, publishedMatchCount: pubCount, unavailableCount: unavailCount };
  }, [items, searchQuery, selectedCategory, onlyWithPromo, hideUnavailable, hidePublished, sortBy]);

  const totalPages = Math.max(1, Math.ceil(matched.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return matched.slice(start, start + pageSize);
  }, [matched, safePage, pageSize]);

  useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  function handlePageChange(next: number) {
    const clamped = Math.max(1, Math.min(totalPages, next));
    setPage(clamped);
    scrollToListTop(listTopRef.current);
  }

  const cacheAgeLabel = formatCacheAge(fetchedAt, nowTick);
  const hasActiveFilters = sortBy !== "newest" || hideUnavailable || hidePublished || onlyWithPromo;
  const refreshTooltip = refreshing
    ? "更新與核對即時價中..."
    : `手動更新精選情報並核對即時價／庫存${cacheAgeLabel ? `（${cacheAgeLabel}${fromCache ? " · 快取" : ""}）` : ""}`;

  return (
    <section className="space-y-3">
      {/* Unified Search + Inline Desktop / Collapsible Mobile Filters + Category Tabs Card */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2.5">
        <div className="space-y-2 lg:space-y-0 lg:flex lg:items-center lg:gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 lg:min-w-0 lg:flex-1">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                placeholder={
                  selectedCategory === "ALL"
                    ? "搜尋精選商品、ASIN 或優惠碼..."
                    : `在「${selectedCategory}」搜尋關鍵字...`
                }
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

            {/* Mobile-only collapsible filter toggle (matches Product Search) */}
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              title="篩選排序、每頁數量、優惠券與存貨設定"
              aria-label="篩選排序、每頁數量、優惠券與存貨設定"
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

            {/* Mobile-only manual refresh button */}
            <button
              type="button"
              disabled={refreshing || loading}
              onClick={() => void loadCuratedDeals({ force: true })}
              title={refreshTooltip}
              aria-label={refreshTooltip}
              className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>

          {/* Filter controls: collapsible on mobile (< lg), inline on desktop (lg+) */}
          <div
            className={`${
              mobileFiltersOpen ? "flex" : "hidden"
            } lg:flex flex-wrap lg:flex-nowrap items-center gap-1.5 sm:gap-2 pt-2 lg:pt-0 border-t border-slate-100 lg:border-0`}
          >
            <select
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as CuratedSortKey);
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
                setPageSize(Number(e.target.value) as CuratedPageSize);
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
                setHideUnavailable((prev) => !prev);
                setPage(1);
              }}
              aria-pressed={hideUnavailable}
              title={
                hideUnavailable
                  ? `僅顯示有效且有現貨${unavailableCount > 0 ? `（已隱藏 ${unavailableCount} 項缺貨／已完結）` : ""}，點擊顯示全部`
                  : `僅顯示有效且有現貨${unavailableCount > 0 ? `（含 ${unavailableCount} 項缺貨／已完結）` : ""}`
              }
              aria-label="僅顯示有效且有現貨"
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition active:scale-95 ${
                hideUnavailable
                  ? "border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              <PackageCheck className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setOnlyWithPromo((prev) => !prev);
                setPage(1);
              }}
              aria-pressed={onlyWithPromo}
              title={
                onlyWithPromo
                  ? `僅顯示含頁面優惠券／優惠碼（${promoCount} 項），點擊顯示全部`
                  : `僅顯示含頁面優惠券／優惠碼（目前 ${promoCount} 項）`
              }
              aria-label="僅顯示含優惠券或優惠碼"
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition active:scale-95 ${
                onlyWithPromo
                  ? "border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Ticket className="h-4 w-4" />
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
              onClick={() => void loadCuratedDeals({ force: true })}
              title={refreshTooltip}
              aria-label={refreshTooltip}
              className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Category Pill Bar (compact LayoutGrid "全部" icon + clean pills, matching Product Search) */}
        {categoryOptions.length > 0 && (
          <div className="border-t border-slate-100 pt-2">
            <div
              role="tablist"
              aria-label="精選情報分類"
              className="flex min-w-0 items-center gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              <button
                type="button"
                role="tab"
                aria-selected={selectedCategory === "ALL"}
                title={`全部分類（${items.length} 項）`}
                aria-label="全部分類"
                onClick={() => {
                  setSelectedCategory("ALL");
                  setPage(1);
                }}
                className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-medium transition ${
                  selectedCategory === "ALL"
                    ? "bg-slate-900 text-white shadow-xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              {categoryOptions.map((cat) => {
                const active = selectedCategory === cat.name;
                return (
                  <button
                    key={cat.name}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    title={`${cat.name}（${cat.count} 項）`}
                    onClick={() => {
                      setSelectedCategory(cat.name);
                      setPage(1);
                    }}
                    className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? "bg-slate-900 text-white shadow-xs"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                    }`}
                  >
                    {cat.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Multi-select Amazon Roundup Bar (identical to Product Search) */}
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

      {/* Results List + Integrated Pagination Footer (matches Product Search card) */}
      <div
        ref={listTopRef}
        className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
      >
        {loading ? (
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
        ) : pageItems.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-400">
            {errorMsg && items.length === 0 ? (
              <div className="flex flex-col items-center gap-2.5">
                <p className="text-slate-600">{errorMsg}</p>
                <button
                  type="button"
                  onClick={() => void loadCuratedDeals({ force: true })}
                  title="重試載入"
                  aria-label="重試載入"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 active:scale-95 transition"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : items.length > 0 && hideUnavailable ? (
              "符合條件的精選情報均已缺貨或優惠完結，可取消「僅顯示有效且有現貨」檢視全部。"
            ) : items.length > 0 && hidePublished ? (
              "符合條件的精選情報均已發佈並隱藏，可點擊「隱藏已發佈」圖示顯示全部。"
            ) : retentionDays > 0 && items.length === 0 ? (
              `近 ${retentionDays} 天內暫無精選情報，可於 Amazon 設定調整精選情報保存期限。`
            ) : (
              "找不到符合條件的精選情報，建議清除關鍵字或放寬篩選條件。"
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {pageItems.map((item) => {
              const lc = item.liveCheck;
              const creators = lc?.creatorsItem ?? null;
              const displayImage = creators?.imageUrl || item.imageUrl;
              const showImg = Boolean(displayImage) && !brokenImages[item.asin];
              const priceDisplay = formatCompactPriceDisplay(item.dealPrice, item.dealPriceDisplay);
              const origDisplay = formatCompactPriceDisplay(
                item.originalPrice,
                item.originalPriceDisplay
              );
              const savingsDisplay = formatSavingsDisplay(item.savingsAmount);
              const asinKey = item.asin.trim().toUpperCase();
              const publishCount = item.publishCount ?? 0;
              const publishTooltip =
                publishCount > 0 && item.lastPublishedAt
                  ? `發佈記錄共 ${publishCount} 次（最近：${formatVancouverTime(item.lastPublishedAt)}）`
                  : publishCount > 0
                    ? `發佈記錄共 ${publishCount} 次`
                    : "尚未發佈過此商品";
              const isSelectedForRoundup = Boolean(selectedRoundupMap[asinKey]);
              const isUnavailable = lc?.status === "out_of_stock" || lc?.status === "expired";

              const hasSalesRank =
                typeof creators?.salesRank === "number" && creators.salesRank > 0;
              const hasRating =
                typeof creators?.starRating === "number" && creators.starRating > 0;
              const hasClaimed =
                typeof creators?.dealPercentClaimed === "number" &&
                creators.dealPercentClaimed > 0;
              const sellerLabel = creators?.merchantName?.trim() || null;
              const isAmazonSeller = Boolean(sellerLabel && /amazon/i.test(sellerLabel));

              return (
                <article
                  key={`${item.id}-${item.asin}`}
                  className={`flex items-start gap-2.5 sm:gap-3 px-3.5 py-3 transition ${
                    isSelectedForRoundup
                      ? "bg-indigo-50/40"
                      : isUnavailable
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
                    {/* Layer 1: Pure Price & Discount Focus Row (identical to Product Search) */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {typeof item.discountPercent === "number" && item.discountPercent >= 1 && (
                        <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                          -{Math.round(item.discountPercent)}%
                        </span>
                      )}
                      {priceDisplay && (
                        <span className="font-mono text-xs font-bold text-emerald-700">
                          {priceDisplay}
                        </span>
                      )}
                      {origDisplay && (
                        <span className="font-mono text-[11px] text-slate-400 line-through">
                          {origDisplay}
                        </span>
                      )}
                      {savingsDisplay && (
                        <span className="font-mono text-[10px] font-medium text-rose-600">
                          省 {savingsDisplay}
                        </span>
                      )}
                      {lc?.status === "out_of_stock" && (
                        <span
                          title={lc.statusNote}
                          className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-rose-700"
                        >
                          缺貨／無價
                        </span>
                      )}
                      {lc?.status === "expired" && (
                        <span
                          title={lc.statusNote}
                          className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-rose-700"
                        >
                          {lc.livePriceDisplay ? `疑完結 (${lc.livePriceDisplay})` : "疑完結"}
                        </span>
                      )}
                      {lc?.status === "price_increased" && (
                        <span
                          title={lc.statusNote}
                          className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-amber-800"
                        >
                          {lc.livePriceDisplay ? `現價 ${lc.livePriceDisplay}` : "已加價"}
                        </span>
                      )}
                      {lc?.status === "active" &&
                        lc.priceDelta !== null &&
                        lc.priceDelta < -0.05 &&
                        lc.livePriceDisplay && (
                          <span
                            title={lc.statusNote}
                            className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-emerald-800"
                          >
                            更低 {lc.livePriceDisplay}
                          </span>
                        )}
                    </div>

                    {/* Layer 2: Compact 2-Line Clamped Title (identical to Product Search) */}
                    <h3 className="text-[13px] font-medium leading-snug text-slate-900">
                      <a
                        href={item.amazonUrl}
                        target="_blank"
                        rel="noreferrer"
                        title={`${item.rawTitle} · ${formatVancouverTime(item.publishedAt)}`}
                        className="line-clamp-2 break-words hover:text-indigo-700 hover:underline"
                      >
                        {item.title}
                      </a>
                    </h3>

                    {/* Layer 3: Curated Signals + Icon-Only Generate Button (identical to Product Search) */}
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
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
                            title={`暢銷 #${creators!.salesRank!.toLocaleString()}${creators!.salesRankCategory ? ` · ${creators!.salesRankCategory}` : ""}`}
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
                        {hasClaimed && (
                          <span className="rounded border border-rose-200/80 bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-rose-700">
                            已搶 {Math.round(creators!.dealPercentClaimed!)}%
                          </span>
                        )}
                        {item.hasCoupon && (
                          <span
                            title={item.couponNote || "需勾選商品頁面優惠券"}
                            className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-800"
                          >
                            <Ticket className="h-2.5 w-2.5 shrink-0" />
                            <span>
                              {item.couponAmount
                                ? `券 -$${item.couponAmount % 1 === 0 ? item.couponAmount : item.couponAmount.toFixed(2)}`
                                : item.couponPercentOff
                                  ? `券 -${item.couponPercentOff}%`
                                  : "頁面券"}
                            </span>
                          </span>
                        )}
                        {item.promoCode && (
                          <span
                            title={`結帳優惠碼：${item.promoCode}`}
                            className="inline-flex items-center gap-0.5 rounded bg-indigo-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-indigo-800"
                          >
                            <Tag className="h-2.5 w-2.5 shrink-0" />
                            <span>{item.promoCode}</span>
                          </span>
                        )}
                        {lc?.status === "verify_promo" && lc.livePriceDisplay && (
                          <span
                            title={lc.statusNote}
                            className="rounded border border-sky-200/80 bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-sky-700"
                          >
                            現價 {lc.livePriceDisplay}
                          </span>
                        )}
                        {item.primeOnly && (
                          <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-sky-800">
                            Prime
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
                        <span
                          title={`情報發佈：${formatVancouverTime(item.publishedAt)}`}
                          className="font-mono text-[10px] text-slate-400"
                        >
                          {formatVancouverTime(item.publishedAt)}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => onSelectItemForEditor(toSyntheticCuratedDeal(item))}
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

        {/* Integrated Pagination Footer (matches Product Search) */}
        {!loading && matched.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
            <span className="inline-flex flex-wrap items-center gap-1.5">
              第 {safePage}/{totalPages} 頁 · 共 {matched.length.toLocaleString()} 項符合
              {retentionDays > 0 && (
                <span className="text-[11px] text-slate-400">· 近 {retentionDays} 天</span>
              )}
              {liveCheckedCount > 0 && (
                <span className="text-[11px] text-slate-400">· 已核價 {liveCheckedCount} 項</span>
              )}
            </span>

            {totalPages > 1 && (
              <div className="flex max-w-full items-center gap-1 overflow-x-auto">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => handlePageChange(1)}
                  title="回首頁"
                  aria-label="回首頁"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronsLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => handlePageChange(safePage - 1)}
                  title="上一頁"
                  aria-label="上一頁"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                {getVisiblePageNumbers(safePage, totalPages).map((entry, idx) =>
                  entry === "..." ? (
                    <span key={`e-${idx}`} className="px-1 text-slate-400">
                      …
                    </span>
                  ) : (
                    <button
                      key={entry}
                      type="button"
                      onClick={() => handlePageChange(entry)}
                      className={`h-7 min-w-7 shrink-0 rounded-lg px-2 text-xs font-medium ${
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
                  onClick={() => handlePageChange(safePage + 1)}
                  title="下一頁"
                  aria-label="下一頁"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => handlePageChange(totalPages)}
                  title="最末頁"
                  aria-label="最末頁"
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
