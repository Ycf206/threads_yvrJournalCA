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
  TrendingDown,
  X,
} from "lucide-react";
import type {
  AmazonCamelDealItem,
  AmazonCuratedDealItem,
  AmazonDeal,
  AmazonPublishSourceType,
  PostComposeDraft,
} from "../../shared/types";
import { reconcileCuratedPromoOptions } from "../../shared/amazonPromo";
import { api } from "../api";
import { formatVancouverTime, getVisiblePageNumbers, scrollToListTop } from "../utils";

interface AmazonDealsOverviewPanelProps {
  historyRefreshKey?: number;
  onSelectItemForEditor: (syntheticDeal: AmazonDeal) => void;
  onOpenRoundupComposer?: (draft: PostComposeDraft) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

type UnifiedSortKey =
  | "newest"
  | "discount_desc"
  | "savings_desc"
  | "price_asc"
  | "price_desc"
  | "name_asc";

const SORT_OPTIONS: ReadonlyArray<{ value: UnifiedSortKey; label: string }> = [
  { value: "newest", label: "最新時間" },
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
type UnifiedPageSize = (typeof PAGE_SIZE_OPTIONS)[number];

const HIDE_UNAVAILABLE_STORAGE_KEY = "yvr_amazon_deals_hide_unavailable_v1";
const HIDE_PUBLISHED_STORAGE_KEY = "yvr_amazon_deals_hide_published_v1";
const PAGE_SIZE_STORAGE_KEY = "yvr_amazon_deals_page_size_v1";
const MIN_DISCOUNT_STORAGE_KEY = "yvr_amazon_deals_min_discount_v1";

const VANCOUVER_CLOCK_FMT = new Intl.DateTimeFormat("zh-Hant-CA", {
  timeZone: "America/Vancouver",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

interface RoundupSelectionEntry {
  asin: string;
  source: "camel" | "curated";
  title: string;
  priceDisplay: string | null;
  savingBasisDisplay: string | null;
  savingsPercentage: number | null;
  detailPageUrl: string;
  imageUrl: string | null;
}

function readBoolPref(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function readPageSizePref(): UnifiedPageSize {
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

function toSyntheticCamelDeal(item: AmazonCamelDealItem): AmazonDeal {
  const creators = item.creatorsItem ?? null;
  const effectiveCurrent = creators?.priceDisplay || item.currentPriceDisplay || null;
  const effectiveOriginal = creators?.savingBasisDisplay || item.originalPriceDisplay || null;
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
    publish_source_type: "curated",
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

function PaginationBar({
  totalCount,
  safePage,
  totalPages,
  onPageChange,
}: {
  totalCount: number;
  safePage: number;
  totalPages: number;
  onPageChange: (next: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
      <span className="font-mono text-[11px] tabular-nums">
        共 {totalCount.toLocaleString()} 件
      </span>

      {totalPages > 1 && (
        <div className="flex max-w-full items-center gap-1 overflow-x-auto">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onPageChange(1)}
            title="回首頁"
            aria-label="回首頁"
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

export function AmazonDealsOverviewPanel({
  historyRefreshKey = 0,
  onSelectItemForEditor,
  onOpenRoundupComposer,
  notify,
}: AmazonDealsOverviewPanelProps) {
  // Left column state: CamelCamelCamel Real-Time Drops (today-only)
  const [camelItems, setCamelItems] = useState<AmazonCamelDealItem[]>([]);
  const [camelTodayDate, setCamelTodayDate] = useState<string>("");
  const [camelFetchedAt, setCamelFetchedAt] = useState<string | null>(null);
  const [camelFromCache, setCamelFromCache] = useState(false);
  const [camelLoading, setCamelLoading] = useState(true);
  const [camelRefreshing, setCamelRefreshing] = useState(false);
  const [camelError, setCamelError] = useState<string | null>(null);
  const [camelPage, setCamelPage] = useState(1);

  // Right column state: Curated Deals (SoFarSoCheap)
  const [curatedItems, setCuratedItems] = useState<AmazonCuratedDealItem[]>([]);
  const [curatedFetchedAt, setCuratedFetchedAt] = useState<string | null>(null);
  const [curatedFromCache, setCuratedFromCache] = useState(false);
  const [curatedRetentionDays, setCuratedRetentionDays] = useState<number>(7);
  const [curatedLoading, setCuratedLoading] = useState(true);
  const [curatedRefreshing, setCuratedRefreshing] = useState(false);
  const [curatedError, setCuratedError] = useState<string | null>(null);
  const [curatedPage, setCuratedPage] = useState(1);
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [onlyWithPromo, setOnlyWithPromo] = useState(false);

  // Shared controls across BOTH columns
  const [searchQuery, setSearchQuery] = useState("");
  const [minDiscount, setMinDiscount] = useState<number>(() => readMinDiscountPref());
  const [sortBy, setSortBy] = useState<UnifiedSortKey>("newest");
  const [pageSize, setPageSize] = useState<UnifiedPageSize>(() => readPageSizePref());
  const [hideUnavailable, setHideUnavailable] = useState<boolean>(() =>
    readBoolPref(HIDE_UNAVAILABLE_STORAGE_KEY)
  );
  const [hidePublished, setHidePublished] = useState<boolean>(() =>
    readBoolPref(HIDE_PUBLISHED_STORAGE_KEY)
  );
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Unified publish count lookup across both columns
  const [publishedCountsByAsin, setPublishedCountsByAsin] = useState<Record<string, number>>({});
  const [publishedLastAtByAsin, setPublishedLastAtByAsin] = useState<Record<string, string>>({});

  // Cross-column multi-select roundup selection (2–5 items)
  const [selectedRoundupMap, setSelectedRoundupMap] = useState<
    Record<string, RoundupSelectionEntry>
  >({});
  const [generatingRoundup, setGeneratingRoundup] = useState(false);

  const camelListRef = useRef<HTMLDivElement | null>(null);
  const curatedListRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    try {
      window.localStorage.setItem(MIN_DISCOUNT_STORAGE_KEY, String(minDiscount));
    } catch {
      // ignore
    }
  }, [minDiscount]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const mergePublishCounts = useCallback(
    (rows: Array<{ asin: string; publishCount?: number; lastPublishedAt?: string | null }>) => {
      if (rows.length === 0) return;
      setPublishedCountsByAsin((prev) => {
        const next = { ...prev };
        for (const it of rows) {
          const key = it.asin.toUpperCase();
          if (typeof it.publishCount === "number" && it.publishCount > 0) {
            next[key] = it.publishCount;
          }
        }
        return next;
      });
      setPublishedLastAtByAsin((prev) => {
        const next = { ...prev };
        for (const it of rows) {
          const key = it.asin.toUpperCase();
          if (it.lastPublishedAt) {
            next[key] = it.lastPublishedAt;
          }
        }
        return next;
      });
    },
    []
  );

  const loadCamelDeals = useCallback(
    async (opts?: { force?: boolean; silent?: boolean }) => {
      const isForce = Boolean(opts?.force);
      if (isForce) {
        setCamelRefreshing(true);
      } else if (!opts?.silent) {
        setCamelLoading(true);
      }
      setCamelError(null);
      try {
        const res = await api.getAmazonCamelDeals({ force: isForce });
        setCamelItems(res.items ?? []);
        setCamelTodayDate(res.todayDate || "");
        setCamelFetchedAt(res.fetchedAt ?? null);
        setCamelFromCache(Boolean(res.cached));
        setNowTick(Date.now());
        if (res.error) setCamelError(res.error);
        mergePublishCounts(res.items ?? []);

        if (isForce && !opts?.silent) {
          if (res.ok) {
            notify(
              "success",
              res.cached
                ? `即時降價已是最新（共 ${res.items.length} 件）`
                : `已更新即時降價（共 ${res.items.length} 件）`
            );
          } else {
            notify("error", res.error || "更新即時降價失敗");
          }
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "載入即時降價失敗";
        setCamelError(msg);
        if (isForce && !opts?.silent) notify("error", msg);
        return null;
      } finally {
        setCamelLoading(false);
        setCamelRefreshing(false);
      }
    },
    [mergePublishCounts, notify]
  );

  const loadCuratedDeals = useCallback(
    async (opts?: { force?: boolean; silent?: boolean }) => {
      const isForce = Boolean(opts?.force);
      if (isForce) {
        setCuratedRefreshing(true);
      } else if (!opts?.silent) {
        setCuratedLoading(true);
      }
      setCuratedError(null);
      try {
        const res = await api.getAmazonCuratedDeals({ force: isForce });
        setCuratedItems(res.items ?? []);
        setCuratedFetchedAt(res.fetchedAt ?? null);
        setCuratedFromCache(Boolean(res.cached));
        if (typeof res.retentionDays === "number") {
          setCuratedRetentionDays(res.retentionDays);
        }
        setCuratedError(
          res.ok ? (res.stale && res.error ? res.error : null) : res.error || "無法載入精選情報"
        );
        setNowTick(Date.now());
        mergePublishCounts(res.items ?? []);

        if (isForce && !opts?.silent) {
          if (res.ok && !res.stale) {
            notify(
              "success",
              res.cached
                ? `精選情報已是最新（共 ${res.items.length} 件）`
                : `已更新精選情報（共 ${res.items.length} 件）`
            );
          } else if (res.error) {
            notify("info", `精選情報暫時無法更新：${res.error}`);
          }
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "載入精選情報失敗";
        setCuratedError(msg);
        if (isForce && !opts?.silent) notify("error", msg);
        return null;
      } finally {
        setCuratedLoading(false);
        setCuratedRefreshing(false);
      }
    },
    [mergePublishCounts, notify]
  );

  const handleRefreshAll = useCallback(async () => {
    const [camelRes, curatedRes] = await Promise.all([
      loadCamelDeals({ force: true, silent: true }),
      loadCuratedDeals({ force: true, silent: true }),
    ]);
    if (camelRes?.ok || curatedRes?.ok) {
      notify(
        "success",
        `已更新：即時降價 ${camelRes?.items.length ?? camelItems.length} 件、精選情報 ${curatedRes?.items.length ?? curatedItems.length} 件`
      );
    } else {
      notify("error", camelRes?.error || curatedRes?.error || "更新失敗");
    }
  }, [loadCamelDeals, loadCuratedDeals, camelItems.length, curatedItems.length, notify]);

  // Initial parallel fetch
  useEffect(() => {
    void Promise.all([loadCamelDeals(), loadCuratedDeals()]);
  }, [loadCamelDeals, loadCuratedDeals]);

  // Sync publish counts after user publishes any Amazon post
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

  const resetBothPages = useCallback(() => {
    setCamelPage(1);
    setCuratedPage(1);
  }, []);

  const selectedRoundupItems = useMemo(
    () => Object.values(selectedRoundupMap),
    [selectedRoundupMap]
  );

  const toggleRoundupEntry = useCallback(
    (entry: RoundupSelectionEntry) => {
      const key = entry.asin.trim().toUpperCase();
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
        return { ...prev, [key]: entry };
      });
    },
    [notify]
  );

  const handleGenerateRoundup = useCallback(async () => {
    if (!onOpenRoundupComposer || selectedRoundupItems.length < 2 || generatingRoundup) return;
    setGeneratingRoundup(true);
    try {
      const res = await api.generateAmazonRoundup({
        items: selectedRoundupItems.map((it) => ({
          asin: it.asin,
          title: it.title,
          priceDisplay: it.priceDisplay,
          savingBasisDisplay: it.savingBasisDisplay,
          savingsPercentage: it.savingsPercentage,
          detailPageUrl: it.detailPageUrl,
          imageUrl: it.imageUrl,
        })),
      });
      const allCamel = selectedRoundupItems.every((it) => it.source === "camel");
      const sourceType: AmazonPublishSourceType = allCamel ? "camel" : "curated";
      const first = selectedRoundupItems[0];
      onOpenRoundupComposer({
        feed_item_id: null,
        feed_title: `Amazon.ca 精選 ${selectedRoundupItems.length} 件特價合輯`,
        feed_url: first?.detailPageUrl ?? null,
        channel_id: null,
        content: res.content,
        media_type: res.imageUrls.length > 0 ? "IMAGE" : "TEXT",
        image_url: res.imageUrls[0] ?? null,
        image_urls: res.imageUrls,
        thread_replies: res.threadReplies,
        amazon_publish: {
          source_type: sourceType,
          asin: first?.asin ?? null,
          product_title: `Amazon.ca 精選 ${selectedRoundupItems.length} 件特價合輯`,
          product_url: first?.detailPageUrl ?? null,
          extra_items: selectedRoundupItems.map((it) => ({
            asin: it.asin,
            product_title: it.title,
            product_url: it.detailPageUrl,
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
  }, [selectedRoundupItems, onOpenRoundupComposer, generatingRoundup, notify]);

  // Curated category options
  const categoryOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of curatedItems) {
      for (const cat of item.categories) {
        counts.set(cat, (counts.get(cat) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }));
  }, [curatedItems]);

  const promoCount = useMemo(
    () => curatedItems.filter((it) => it.hasCoupon || Boolean(it.promoCode)).length,
    [curatedItems]
  );

  // Filter & sort Left column (即時降價)
  const {
    filteredCamel,
    camelOosCount,
    camelPublishedCount,
  } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let oos = 0;
    let pub = 0;

    const list = camelItems.filter((item) => {
      if (q) {
        const hay = `${item.title} ${item.rawTitle} ${item.asin} ${item.brand ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (minDiscount > 0) {
        const pct = item.discountPercent ?? 0;
        if (pct < minDiscount) return false;
      }
      const isPub = (publishedCountsByAsin[item.asin.toUpperCase()] ?? item.publishCount ?? 0) > 0;
      if (isPub) pub++;
      if (item.isOutOfStock) oos++;
      if (hideUnavailable && item.isOutOfStock) return false;
      if (hidePublished && isPub) return false;
      return true;
    });

    list.sort((a, b) => {
      const timeDesc = Date.parse(b.pubDate) - Date.parse(a.pubDate);
      switch (sortBy) {
        case "discount_desc": {
          const d = (b.discountPercent ?? -1) - (a.discountPercent ?? -1);
          return d !== 0 ? d : timeDesc;
        }
        case "savings_desc": {
          const s = (b.savingsAmount ?? -1) - (a.savingsAmount ?? -1);
          return s !== 0 ? s : timeDesc;
        }
        case "price_asc": {
          const p =
            (a.currentPrice ?? Number.POSITIVE_INFINITY) -
            (b.currentPrice ?? Number.POSITIVE_INFINITY);
          return p !== 0 ? p : timeDesc;
        }
        case "price_desc": {
          const p = (b.currentPrice ?? -1) - (a.currentPrice ?? -1);
          return p !== 0 ? p : timeDesc;
        }
        case "name_asc":
          return a.title.localeCompare(b.title, "en", { numeric: true, sensitivity: "base" });
        case "newest":
        default:
          return timeDesc;
      }
    });

    return {
      filteredCamel: list,
      camelOosCount: oos,
      camelPublishedCount: pub,
    };
  }, [
    camelItems,
    searchQuery,
    minDiscount,
    sortBy,
    hideUnavailable,
    hidePublished,
    publishedCountsByAsin,
  ]);

  // Filter & sort Right column (精選情報)
  const {
    filteredCurated,
    curatedUnavailableCount,
    curatedPublishedCount,
  } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let unavail = 0;
    let pub = 0;

    const list = curatedItems.filter((item) => {
      const isPub = (publishedCountsByAsin[item.asin.toUpperCase()] ?? item.publishCount ?? 0) > 0;
      if (isPub) pub++;
      const lcStatus = item.liveCheck?.status;
      const isUnavailable = lcStatus === "out_of_stock" || lcStatus === "expired";
      if (isUnavailable) unavail++;

      if (hideUnavailable && isUnavailable) return false;
      if (hidePublished && isPub) return false;
      if (selectedCategory !== "ALL" && !item.categories.includes(selectedCategory)) return false;
      if (onlyWithPromo && !item.hasCoupon && !item.promoCode) return false;
      if (minDiscount > 0) {
        const pct = item.discountPercent ?? item.liveCheck?.liveSavingsPercent ?? 0;
        if (pct < minDiscount) return false;
      }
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
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      const timeDesc = Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
      switch (sortBy) {
        case "discount_desc": {
          const da = a.discountPercent ?? a.liveCheck?.liveSavingsPercent ?? -1;
          const db = b.discountPercent ?? b.liveCheck?.liveSavingsPercent ?? -1;
          if (db !== da) return db - da;
          return (b.savingsAmount ?? -1) - (a.savingsAmount ?? -1);
        }
        case "savings_desc": {
          const s = (b.savingsAmount ?? -1) - (a.savingsAmount ?? -1);
          return s !== 0 ? s : timeDesc;
        }
        case "price_asc": {
          const pa = a.dealPrice ?? a.liveCheck?.livePrice ?? Number.POSITIVE_INFINITY;
          const pb = b.dealPrice ?? b.liveCheck?.livePrice ?? Number.POSITIVE_INFINITY;
          return pa !== pb ? pa - pb : timeDesc;
        }
        case "price_desc": {
          const pa = a.dealPrice ?? a.liveCheck?.livePrice ?? -1;
          const pb = b.dealPrice ?? b.liveCheck?.livePrice ?? -1;
          return pb !== pa ? pb - pa : timeDesc;
        }
        case "name_asc":
          return a.title.localeCompare(b.title, "en", { numeric: true, sensitivity: "base" });
        case "newest":
        default:
          return timeDesc;
      }
    });

    return {
      filteredCurated: list,
      curatedUnavailableCount: unavail,
      curatedPublishedCount: pub,
    };
  }, [
    curatedItems,
    searchQuery,
    minDiscount,
    sortBy,
    hideUnavailable,
    hidePublished,
    selectedCategory,
    onlyWithPromo,
    publishedCountsByAsin,
  ]);

  // Pagination: Left column
  const camelTotalPages = Math.max(1, Math.ceil(filteredCamel.length / pageSize));
  const safeCamelPage = Math.min(camelPage, camelTotalPages);
  const camelPageItems = useMemo(() => {
    const start = (safeCamelPage - 1) * pageSize;
    return filteredCamel.slice(start, start + pageSize);
  }, [filteredCamel, safeCamelPage, pageSize]);

  useEffect(() => {
    if (camelPage > camelTotalPages) setCamelPage(camelTotalPages);
  }, [camelPage, camelTotalPages]);

  // Pagination: Right column
  const curatedTotalPages = Math.max(1, Math.ceil(filteredCurated.length / pageSize));
  const safeCuratedPage = Math.min(curatedPage, curatedTotalPages);
  const curatedPageItems = useMemo(() => {
    const start = (safeCuratedPage - 1) * pageSize;
    return filteredCurated.slice(start, start + pageSize);
  }, [filteredCurated, safeCuratedPage, pageSize]);

  useEffect(() => {
    if (curatedPage > curatedTotalPages) setCuratedPage(curatedTotalPages);
  }, [curatedPage, curatedTotalPages]);

  const totalUnavailableCount = camelOosCount + curatedUnavailableCount;
  const totalPublishedMatchCount = camelPublishedCount + curatedPublishedCount;
  const isAnyRefreshing = camelRefreshing || curatedRefreshing;
  const isAnyLoading = camelLoading || curatedLoading;
  const hasActiveSharedFilters =
    minDiscount > 0 || sortBy !== "newest" || hideUnavailable || hidePublished;

  const camelAgeLabel = formatCacheAge(camelFetchedAt, nowTick);
  const camelRefreshTooltip = camelAgeLabel
    ? `手動更新即時降價（${camelAgeLabel}${camelFromCache ? " · 快取" : ""}）`
    : "手動更新即時降價";

  const curatedAgeLabel = formatCacheAge(curatedFetchedAt, nowTick);
  const curatedRefreshTooltip = curatedAgeLabel
    ? `手動更新精選情報（${curatedAgeLabel}${curatedFromCache ? " · 快取" : ""}）`
    : "手動更新精選情報";

  return (
    <div className="space-y-3">
      {/* Shared Top Control Bar (applies to BOTH Left 即時降價 & Right 精選情報) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  resetBothPages();
                }}
                placeholder="搜尋即時降價／精選商品、品牌、ASIN 或優惠碼..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-8 py-1.5 sm:py-2 text-base sm:text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    resetBothPages();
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
                mobileFiltersOpen || hasActiveSharedFilters
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <Filter className="h-4 w-4" />
              {hasActiveSharedFilters && (
                <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-indigo-600 ring-2 ring-white" />
              )}
            </button>

            {/* Mobile refresh all */}
            <button
              type="button"
              disabled={isAnyRefreshing || isAnyLoading}
              onClick={() => void handleRefreshAll()}
              title="同步更新即時降價與精選情報"
              aria-label="同步更新即時降價與精選情報"
              className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${isAnyRefreshing ? "animate-spin" : ""}`} />
            </button>
          </div>

          {/* Shared Filter, Sort, Page Size & Icon Toggles */}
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
                resetBothPages();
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
                setSortBy(e.target.value as UnifiedSortKey);
                resetBothPages();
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
                setPageSize(Number(e.target.value) as UnifiedPageSize);
                resetBothPages();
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
                resetBothPages();
              }}
              aria-pressed={hideUnavailable}
              title={
                hideUnavailable
                  ? `僅顯示有效且有現貨${totalUnavailableCount > 0 ? `（已隱藏 ${totalUnavailableCount} 項缺貨／已完結）` : ""}，點擊顯示全部`
                  : `隱藏缺貨／已完結商品${totalUnavailableCount > 0 ? `（含 ${totalUnavailableCount} 項）` : ""}`
              }
              aria-label="隱藏缺貨或已完結商品"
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
                setHidePublished((prev) => !prev);
                resetBothPages();
              }}
              aria-pressed={hidePublished}
              title={
                hidePublished
                  ? `已隱藏已發佈商品${totalPublishedMatchCount > 0 ? `（${totalPublishedMatchCount} 項）` : ""}，點擊顯示全部`
                  : `隱藏已發佈商品${totalPublishedMatchCount > 0 ? `（共 ${totalPublishedMatchCount} 項已發佈）` : ""}`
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
              disabled={isAnyRefreshing || isAnyLoading}
              onClick={() => void handleRefreshAll()}
              title="同步更新即時降價與精選情報"
              aria-label="同步更新即時降價與精選情報"
              className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isAnyRefreshing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Cross-Column Multi-Select Amazon Roundup Bar */}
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

      {/* Side-by-Side 2-Column Layout: Left = 即時降價, Right = 精選情報 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 items-start">
        {/* ======================== LEFT COLUMN: 即時降價 (CamelCamelCamel) ======================== */}
        <section
          ref={camelListRef}
          className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-rose-50/50 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <div className="rounded-lg bg-rose-100 p-1.5 text-rose-600 shrink-0">
                <TrendingDown className="h-3.5 w-3.5" />
              </div>
              <h2 className="truncate text-sm font-semibold text-slate-900">即時降價</h2>
              <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-700 border border-rose-200/80 tabular-nums">
                {filteredCamel.length}
              </span>
            </div>

            <button
              type="button"
              disabled={camelRefreshing || camelLoading}
              onClick={() => void loadCamelDeals({ force: true })}
              title={camelRefreshTooltip}
              aria-label={camelRefreshTooltip}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${camelRefreshing ? "animate-spin" : ""}`} />
            </button>
          </div>

          {camelError && (
            <div className="border-b border-rose-100 bg-rose-50/70 px-3.5 py-2 text-xs text-rose-700">
              {camelError}
            </div>
          )}

          {camelLoading && camelItems.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-rose-600" />
              <span>正在載入今日即時降價...</span>
            </div>
          ) : camelPageItems.length === 0 ? (
            <div className="px-4 py-12 text-center space-y-2">
              <TrendingDown className="mx-auto h-7 w-7 text-slate-300" />
              <p className="text-xs font-medium text-slate-600">
                {camelItems.length === 0
                  ? `今日${camelTodayDate ? `（${camelTodayDate}）` : ""}暫無即時降價商品`
                  : "找不到符合篩選條件的即時降價商品"}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {camelPageItems.map((item) => {
                const creators = item.creatorsItem ?? null;
                const asinKey = item.asin.toUpperCase();
                const pubCount = publishedCountsByAsin[asinKey] ?? item.publishCount ?? 0;
                const lastPubAt = publishedLastAtByAsin[asinKey] ?? item.lastPublishedAt ?? null;
                const displayImage = creators?.imageUrl ?? item.imageUrl;
                const showImg = Boolean(displayImage && !brokenImages[`c_${item.asin}`]);
                const isSelectedForRoundup = Boolean(selectedRoundupMap[asinKey]);

                const hasSalesRank =
                  typeof creators?.salesRank === "number" && creators.salesRank > 0;
                const hasRating =
                  typeof creators?.starRating === "number" && creators.starRating > 0;
                const clockLabel = formatClock(item.pubDate);

                return (
                  <article
                    key={item.id}
                    className={`flex items-start gap-2.5 px-3.5 py-3 transition ${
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
                        onChange={() =>
                          toggleRoundupEntry({
                            asin: item.asin,
                            source: "camel",
                            title: creators?.title || item.title,
                            priceDisplay: creators?.priceDisplay || item.currentPriceDisplay,
                            savingBasisDisplay:
                              creators?.savingBasisDisplay || item.originalPriceDisplay,
                            savingsPercentage: item.discountPercent,
                            detailPageUrl: creators?.detailPageUrl || item.amazonUrl,
                            imageUrl: displayImage,
                          })
                        }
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
                            setBrokenImages((prev) => ({ ...prev, [`c_${item.asin}`]: true }))
                          }
                          className="h-14 w-14 rounded-xl border border-slate-100 bg-white object-contain p-1"
                        />
                      </a>
                    )}

                    <div className="min-w-0 flex-1 space-y-1">
                      {/* Layer 1: Price, Discount & Savings */}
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

                      {/* Layer 2: Product Title */}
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
                              className="inline-flex items-center gap-0.5 rounded border border-emerald-200/80 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-emerald-700"
                            >
                              <Send className="h-2.5 w-2.5" />
                              <span>已發 {pubCount} 次</span>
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
                            title="以此商品生成 Amazon 帖文"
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

          {!camelLoading && filteredCamel.length > 0 && (
            <PaginationBar
              totalCount={filteredCamel.length}
              safePage={safeCamelPage}
              totalPages={camelTotalPages}
              onPageChange={(next) => {
                setCamelPage(next);
                scrollToListTop(camelListRef.current);
              }}
            />
          )}
        </section>

        {/* ======================== RIGHT COLUMN: 精選情報 (SoFarSoCheap) ======================== */}
        <section
          ref={curatedListRef}
          className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
        >
          <div className="border-b border-slate-200 bg-amber-50/50 px-3.5 py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <div className="rounded-lg bg-amber-100 p-1.5 text-amber-600 shrink-0">
                  <Flame className="h-3.5 w-3.5" />
                </div>
                <h2 className="truncate text-sm font-semibold text-slate-900">精選情報</h2>
                <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-800 border border-amber-200/80 tabular-nums">
                  {filteredCurated.length}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setOnlyWithPromo((prev) => !prev);
                    setCuratedPage(1);
                  }}
                  aria-pressed={onlyWithPromo}
                  title={
                    onlyWithPromo
                      ? `僅顯示含頁面優惠券／優惠碼（${promoCount} 項），點擊顯示全部`
                      : `僅顯示含頁面優惠券／優惠碼（目前 ${promoCount} 項）`
                  }
                  aria-label="僅顯示含優惠券或優惠碼"
                  className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition active:scale-95 ${
                    onlyWithPromo
                      ? "border-amber-300 bg-amber-100 text-amber-800 hover:bg-amber-200/70"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  <Ticket className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  disabled={curatedRefreshing || curatedLoading}
                  onClick={() => void loadCuratedDeals({ force: true })}
                  title={curatedRefreshTooltip}
                  aria-label={curatedRefreshTooltip}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${curatedRefreshing ? "animate-spin" : ""}`} />
                </button>
              </div>
            </div>

            {categoryOptions.length > 0 && (
              <div
                role="tablist"
                aria-label="精選情報分類"
                className="flex min-w-0 items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedCategory === "ALL"}
                  title={`全部分類（${curatedItems.length} 項）`}
                  aria-label="全部分類"
                  onClick={() => {
                    setSelectedCategory("ALL");
                    setCuratedPage(1);
                  }}
                  className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-medium transition ${
                    selectedCategory === "ALL"
                      ? "bg-slate-900 text-white shadow-xs"
                      : "bg-white/90 text-slate-600 border border-slate-200/80 hover:bg-slate-100"
                  }`}
                >
                  <LayoutGrid className="h-3 w-3" />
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
                        setCuratedPage(1);
                      }}
                      className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                        active
                          ? "bg-slate-900 text-white shadow-xs"
                          : "bg-white/90 text-slate-600 border border-slate-200/80 hover:bg-slate-100"
                      }`}
                    >
                      {cat.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {curatedError && (
            <div className="border-b border-amber-200 bg-amber-50/80 px-3.5 py-2 text-xs text-amber-800">
              {curatedError}
            </div>
          )}

          {curatedLoading && curatedItems.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
              <span>正在載入精選情報...</span>
            </div>
          ) : curatedPageItems.length === 0 ? (
            <div className="px-4 py-12 text-center space-y-2">
              <Flame className="mx-auto h-7 w-7 text-slate-300" />
              <p className="text-xs font-medium text-slate-600">
                {curatedItems.length === 0 && curatedRetentionDays > 0
                  ? `近 ${curatedRetentionDays} 天內暫無精選情報`
                  : "找不到符合篩選條件的精選情報"}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {curatedPageItems.map((item) => {
                const lc = item.liveCheck ?? null;
                const creators = lc?.creatorsItem ?? null;
                const asinKey = item.asin.toUpperCase();
                const displayImage = creators?.imageUrl || item.imageUrl;
                const showImg = Boolean(displayImage && !brokenImages[`u_${item.asin}`]);
                const priceDisplay = formatCompactPriceDisplay(
                  item.dealPrice,
                  item.dealPriceDisplay ?? lc?.livePriceDisplay
                );
                const origDisplay = formatCompactPriceDisplay(
                  item.originalPrice,
                  item.originalPriceDisplay ?? lc?.liveOriginalPriceDisplay
                );
                const savingsDisplay = formatSavingsDisplay(item.savingsAmount);
                const publishCount = publishedCountsByAsin[asinKey] ?? item.publishCount ?? 0;
                const lastPubAt = publishedLastAtByAsin[asinKey] ?? item.lastPublishedAt ?? null;
                const publishTooltip =
                  publishCount > 0
                    ? `已發佈 ${publishCount} 次${
                        lastPubAt ? `（最近：${formatVancouverTime(lastPubAt)}）` : ""
                      }`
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
                    className={`flex items-start gap-2.5 px-3.5 py-3 transition ${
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
                        onChange={() =>
                          toggleRoundupEntry({
                            asin: item.asin,
                            source: "curated",
                            title: creators?.title || item.title,
                            priceDisplay: item.dealPriceDisplay ?? lc?.livePriceDisplay ?? null,
                            savingBasisDisplay:
                              item.originalPriceDisplay ?? lc?.liveOriginalPriceDisplay ?? null,
                            savingsPercentage:
                              item.discountPercent ?? lc?.liveSavingsPercent ?? null,
                            detailPageUrl: creators?.detailPageUrl || item.amazonUrl,
                            imageUrl: displayImage,
                          })
                        }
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
                            setBrokenImages((prev) => ({ ...prev, [`u_${item.asin}`]: true }))
                          }
                          className="h-14 w-14 rounded-xl border border-slate-100 bg-white object-contain p-1"
                        />
                      </a>
                    )}

                    <div className="min-w-0 flex-1 space-y-1">
                      {/* Layer 1: Price, Discount & Live Check Status */}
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

                      {/* Layer 2: Product Title */}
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

                      {/* Layer 3: Signals + Generate Button */}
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

          {!curatedLoading && filteredCurated.length > 0 && (
            <PaginationBar
              totalCount={filteredCurated.length}
              safePage={safeCuratedPage}
              totalPages={curatedTotalPages}
              onPageChange={(next) => {
                setCuratedPage(next);
                scrollToListTop(curatedListRef.current);
              }}
            />
          )}
        </section>
      </div>
    </div>
  );
}
