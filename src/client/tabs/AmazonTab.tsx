import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Flame,
  History,
  Loader2,
  PauseCircle,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Trash2,
  TrendingDown,
  Zap,
} from "lucide-react";
import type {
  AmazonCaSearchIndex,
  AmazonCreatorsRuntimeState,
  AmazonDeal,
  AmazonDealFeedKey,
  PostComposeDraft,
} from "../../shared/types";
import { api } from "../api";
import { AmazonOfficialSearchPanel } from "../components/AmazonOfficialSearchPanel";
import { AmazonPublishHistoryPanel } from "../components/AmazonPublishHistoryPanel";
import { RestoreArchivedModal } from "../components/RestoreArchivedModal";
import { formatVancouverTime, getVisiblePageNumbers, scrollToListTop } from "../utils";

type AmazonSortKey =
  | "newest"
  | "oldest"
  | "discount_desc"
  | "price_asc"
  | "price_desc"
  | "name_asc"
  | "name_desc";

const PAGE_SIZE_OPTIONS = [5, 10] as const;
const HIDE_OOS_STORAGE_KEY = "yvr_amazon_hide_out_of_stock_v1";

function readPersistedHideOutOfStock(): boolean {
  try {
    return window.localStorage.getItem(HIDE_OOS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function parseDealPriceNum(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function sortAmazonDeals(items: AmazonDeal[], sortBy: AmazonSortKey): AmazonDeal[] {
  const copy = [...items];
  copy.sort((a, b) => {
    const timeDesc = Date.parse(b.pub_date) - Date.parse(a.pub_date);
    switch (sortBy) {
      case "oldest":
        return -timeDesc || a.title.localeCompare(b.title);
      case "discount_desc": {
        const da = typeof a.discount_pct === "number" && a.discount_pct > 0 ? a.discount_pct : -1;
        const db = typeof b.discount_pct === "number" && b.discount_pct > 0 ? b.discount_pct : -1;
        if (db !== da) return db - da;
        return timeDesc;
      }
      case "price_asc": {
        const pa = parseDealPriceNum(a.current_price) ?? Number.POSITIVE_INFINITY;
        const pb = parseDealPriceNum(b.current_price) ?? Number.POSITIVE_INFINITY;
        if (pa !== pb) return pa - pb;
        return timeDesc;
      }
      case "price_desc": {
        const pa = parseDealPriceNum(a.current_price) ?? -1;
        const pb = parseDealPriceNum(b.current_price) ?? -1;
        if (pb !== pa) return pb - pa;
        return timeDesc;
      }
      case "name_asc":
        return a.title.localeCompare(b.title, "en", { numeric: true, sensitivity: "base" });
      case "name_desc":
        return b.title.localeCompare(a.title, "en", { numeric: true, sensitivity: "base" });
      case "newest":
      default:
        return timeDesc;
    }
  });
  return copy;
}

const FEED_META: Record<
  AmazonDealFeedKey,
  {
    label: string;
    shortLabel: string;
    cadenceHint: string;
    badgeClass: string;
    headerBg: string;
  }
> = {
  popular: {
    label: "熱門商品",
    shortLabel: "熱門",
    cadenceHint: "每 1 小時自動更新",
    badgeClass: "bg-amber-100 text-amber-800",
    headerBg: "bg-amber-50/70 border-amber-200/80 text-amber-950",
  },
  recent: {
    label: "即時降價",
    shortLabel: "即時降價",
    cadenceHint: "每 10 分鐘自動更新",
    badgeClass: "bg-rose-100 text-rose-800",
    headerBg: "bg-rose-50/70 border-rose-200/80 text-rose-950",
  },
  daily: {
    label: "每日降價",
    shortLabel: "每日降價",
    cadenceHint: "每 6 小時自動更新",
    badgeClass: "bg-indigo-100 text-indigo-800",
    headerBg: "bg-indigo-50/70 border-indigo-200/80 text-indigo-950",
  },
};

const VANCOUVER_CLOCK_FMT = new Intl.DateTimeFormat("zh-Hant-CA", {
  timeZone: "America/Vancouver",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatDealTime(iso: string, todayDate: string, pubDateVancouver: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (pubDateVancouver === todayDate) {
    return VANCOUVER_CLOCK_FMT.format(d);
  }
  return formatVancouverTime(iso);
}

interface AmazonTabProps {
  isActive?: boolean;
  initialCamelEnabled: boolean;
  initialSearchDefaultCategory: AmazonCaSearchIndex;
  initialSearchDefaultMinDiscount: number;
  initialHistoryRetentionDays: number;
  initialCreatorsState: AmazonCreatorsRuntimeState;
  refreshSignal: number;
  removedDealNotice?: { seq: number; ids: string[] };
  onOpenAmazonEditor: (deal: AmazonDeal | null) => void;
  onOpenPostComposer?: (draft: PostComposeDraft | null) => void;
  onOpenSettings: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const AmazonTab = memo(function AmazonTab({
  isActive = true,
  initialCamelEnabled,
  initialSearchDefaultCategory,
  initialSearchDefaultMinDiscount,
  initialHistoryRetentionDays,
  initialCreatorsState,
  refreshSignal,
  removedDealNotice,
  onOpenAmazonEditor,
  onOpenPostComposer,
  onOpenSettings,
  notify,
}: AmazonTabProps) {
  const [dealsByFeed, setDealsByFeed] = useState<Record<AmazonDealFeedKey, AmazonDeal[]>>({
    popular: [],
    recent: [],
    daily: [],
  });
  const [camelEnabled, setCamelEnabled] = useState<boolean>(initialCamelEnabled);
  const [creatorsState, setCreatorsState] =
    useState<AmazonCreatorsRuntimeState>(initialCreatorsState);
  const [viewMode, setViewMode] = useState<"deals" | "search" | "history">(() =>
    !initialCamelEnabled && initialCreatorsState.status === "active" ? "search" : "deals"
  );
  const [hideOutOfStock, setHideOutOfStock] = useState<boolean>(() => readPersistedHideOutOfStock());
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});

  useEffect(() => {
    try {
      window.localStorage.setItem(HIDE_OOS_STORAGE_KEY, hideOutOfStock ? "1" : "0");
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [hideOutOfStock]);
  const [todayDate, setTodayDate] = useState("");
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);

  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<AmazonSortKey>("newest");
  const [mobileDropTab, setMobileDropTab] = useState<"recent" | "daily">("recent");
  const [showPopular, setShowPopular] = useState(false);

  // Unified page size & per-list page state (default 10 items/page for crisp height & fast scroll)
  const [pageSize, setPageSize] = useState<number>(10);
  const [pages, setPages] = useState<Record<AmazonDealFeedKey, number>>({
    popular: 1,
    recent: 1,
    daily: 1,
  });
  const feedColumnRefs = useRef<Partial<Record<AmazonDealFeedKey, HTMLElement | null>>>({});

  function handleFeedPageChange(feedKey: AmazonDealFeedKey, nextPage: number) {
    setPages((p) => ({ ...p, [feedKey]: nextPage }));
    scrollToListTop(feedColumnRefs.current[feedKey]);
  }

  const [restoreOpen, setRestoreOpen] = useState(false);
  const [archivedDeals, setArchivedDeals] = useState<AmazonDeal[]>([]);
  const [loadingArchived, setLoadingArchived] = useState(false);
  const [archivedSearch, setArchivedSearch] = useState("");

  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});

  const fetchSeqRef = useRef(0);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const prevRemovedSeqRef = useRef<number>(removedDealNotice?.seq ?? 0);

  useEffect(() => {
    setCamelEnabled(initialCamelEnabled);
  }, [initialCamelEnabled]);

  useEffect(() => {
    setCreatorsState(initialCreatorsState);
  }, [initialCreatorsState]);

  const loadDeals = useCallback(
    async (options?: { silent?: boolean }) => {
      const seq = ++fetchSeqRef.current;
      if (!options?.silent) {
        setLoading(true);
      }
      try {
        const res = await api.getAmazonDeals({
          search: search.trim() || undefined,
        });
        if (seq !== fetchSeqRef.current) return;
        const filterVisible = (list: AmazonDeal[]) =>
          list.filter((d) => !hiddenIdsRef.current.has(d.id));
        setDealsByFeed({
          popular: filterVisible(res.popular),
          recent: filterVisible(res.recent),
          daily: filterVisible(res.daily),
        });
        setTodayDate(res.todayDate);
        setLastSyncedAt(res.lastSyncedAt);
        if (typeof res.camelEnabled === "boolean") {
          setCamelEnabled(res.camelEnabled);
        }
        if (res.creatorsState) {
          setCreatorsState(res.creatorsState);
        }
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        if (!options?.silent) {
          notify("error", err instanceof Error ? err.message : "載入 Amazon 優惠清單失敗");
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [search, notify]
  );

  useEffect(() => {
    if (viewMode !== "deals") {
      setLoading(false);
      return;
    }
    const delayMs = search.trim() ? 180 : 0;
    if (delayMs === 0) {
      void loadDeals();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadDeals();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [loadDeals, refreshSignal, search, viewMode]);

  // Reset pagination to page 1 when search, sort, stock filter, or pageSize changes
  useEffect(() => {
    setPages({ popular: 1, recent: 1, daily: 1 });
  }, [search, sortBy, pageSize, hideOutOfStock]);

  const outOfStockCount = useMemo(() => {
    const countList = (list: AmazonDeal[]) => list.filter((d) => d.is_out_of_stock === 1).length;
    return (
      countList(dealsByFeed.popular) +
      countList(dealsByFeed.recent) +
      countList(dealsByFeed.daily)
    );
  }, [dealsByFeed]);

  const sortedDealsByFeed = useMemo(() => {
    const applyFilter = (list: AmazonDeal[]) =>
      hideOutOfStock ? list.filter((d) => d.is_out_of_stock !== 1) : list;
    return {
      popular: sortAmazonDeals(applyFilter(dealsByFeed.popular), sortBy),
      recent: sortAmazonDeals(applyFilter(dealsByFeed.recent), sortBy),
      daily: sortAmazonDeals(applyFilter(dealsByFeed.daily), sortBy),
    };
  }, [dealsByFeed, sortBy, hideOutOfStock]);

  // Auto-refresh Camel deals every 10 minutes only while Camel is enabled and deals view is active
  useEffect(() => {
    if (!isActive || viewMode !== "deals" || !camelEnabled) return;
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadDeals({ silent: true });
      }
    }, 10 * 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [isActive, viewMode, camelEnabled, loadDeals]);

  // Immediately hide published deals at 0 ms
  useEffect(() => {
    if (!removedDealNotice || removedDealNotice.seq === prevRemovedSeqRef.current) return;
    prevRemovedSeqRef.current = removedDealNotice.seq;
    if (removedDealNotice.ids.length === 0) return;

    const idSet = new Set(removedDealNotice.ids);
    for (const id of idSet) {
      hiddenIdsRef.current.add(id);
    }
    setDealsByFeed((prev) => ({
      popular: prev.popular.filter((d) => !idSet.has(d.id)),
      recent: prev.recent.filter((d) => !idSet.has(d.id)),
      daily: prev.daily.filter((d) => !idSet.has(d.id)),
    }));
  }, [removedDealNotice]);

  async function handleManualSync() {
    setSyncing(true);
    try {
      const res = await api.syncAmazonDeals();
      if (res.creatorsState) {
        setCreatorsState(res.creatorsState);
      }
      const totalInserted =
        res.feeds.popular.inserted + res.feeds.recent.inserted + res.feeds.daily.inserted;
      const apiNote =
        typeof res.enrichedCount === "number" && res.enrichedCount > 0
          ? ` · API 補齊 ${res.enrichedCount} 筆`
          : "";
      notify(
        "success",
        `已同步 Amazon Deals（新增 ${totalInserted} 項 · 熱門 ${res.feeds.popular.fetched}、即時 ${res.feeds.recent.fetched}、每日 ${res.feeds.daily.fetched}${apiNote}）`
      );
      await loadDeals();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "手動同步 Amazon Deals 失敗");
    } finally {
      setSyncing(false);
    }
  }

  useEffect(() => {
    if (!restoreOpen) return;
    let cancelled = false;
    setLoadingArchived(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.getArchivedAmazonDeals({
          search: archivedSearch.trim() || undefined,
          limit: 40,
        });
        if (!cancelled) setArchivedDeals(res.deals);
      } catch (err) {
        if (!cancelled) {
          notify("error", err instanceof Error ? err.message : "載入可還原 Amazon 優惠失敗");
        }
      } finally {
        if (!cancelled) setLoadingArchived(false);
      }
    }, archivedSearch.trim() ? 180 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [restoreOpen, archivedSearch, notify]);

  async function handleRestoreDeal(id: string, regenerateAfter: boolean) {
    try {
      const res = await api.restoreAmazonDeal(id);
      for (const rid of res.restoredIds) {
        hiddenIdsRef.current.delete(rid);
      }
      setArchivedDeals((prev) => prev.filter((d) => !res.restoredIds.includes(d.id)));
      void loadDeals({ silent: true });
      if (regenerateAfter) {
        setRestoreOpen(false);
        onOpenAmazonEditor(res.deal);
      } else {
        notify("success", "已還原該 Amazon 優惠至清單");
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "還原 Amazon 優惠失敗");
    }
  }

  async function handleDeleteDeal(deal: AmazonDeal) {
    setDeletingIds((prev) => ({ ...prev, [deal.id]: true }));
    fetchSeqRef.current++;
    hiddenIdsRef.current.add(deal.id);
    try {
      const res = await api.deleteAmazonDeal(deal.id);
      const removedIds = new Set<string>([deal.id, ...(res.deletedIds ?? [])]);
      for (const id of removedIds) {
        hiddenIdsRef.current.add(id);
      }
      setDealsByFeed((prev) => ({
        popular: prev.popular.filter((d) => !removedIds.has(d.id)),
        recent: prev.recent.filter((d) => !removedIds.has(d.id)),
        daily: prev.daily.filter((d) => !removedIds.has(d.id)),
      }));
    } catch (err) {
      hiddenIdsRef.current.delete(deal.id);
      notify("error", err instanceof Error ? err.message : "刪除優惠項目失敗");
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[deal.id];
        return next;
      });
    }
  }

  function renderFeedIcon(key: AmazonDealFeedKey) {
    if (key === "popular") return <Flame className="h-4 w-4 text-amber-600 shrink-0" />;
    if (key === "recent") return <Zap className="h-4 w-4 text-rose-600 shrink-0" />;
    return <CalendarClock className="h-4 w-4 text-indigo-600 shrink-0" />;
  }

  function renderDealListBody(feedKey: AmazonDealFeedKey) {
    const allItems = sortedDealsByFeed[feedKey];
    const total = allItems.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const currentPage = Math.min(pages[feedKey], totalPages);
    const startIdx = (currentPage - 1) * pageSize;
    const pageItems = allItems.slice(startIdx, startIdx + pageSize);
    const pageNumbers = getVisiblePageNumbers(currentPage, totalPages);

    if (loading) {
      return (
        <div className="flex items-center justify-center py-10 text-xs text-slate-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入中...
        </div>
      );
    }

    if (total === 0) {
      return (
        <div className="px-4 py-8 text-center text-xs text-slate-400">
          {search.trim() ? "找不到符合搜尋條件的商品" : "今日暫無符合條件的優惠商品"}
        </div>
      );
    }

    return (
      <>
        <div className="min-w-0 divide-y divide-slate-100">
          {pageItems.map((deal) => {
            const isDeleting = Boolean(deletingIds[deal.id]);
            const targetLink = deal.affiliate_url || deal.amazon_url || deal.camel_url;
            const timeText = formatDealTime(deal.pub_date, todayDate, deal.pub_date_vancouver);
            const showThumb = Boolean(deal.image_url) && !brokenThumbs[deal.id];
            const isOutOfStock = deal.is_out_of_stock === 1;

            return (
              <article
                key={deal.id}
                className={`min-w-0 px-3 py-2.5 hover:bg-slate-50/70 ${
                  isOutOfStock ? "opacity-75" : ""
                }`}
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  {showThumb && (
                    <a
                      href={targetLink}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 pt-0.5"
                    >
                      <img
                        src={deal.image_url!}
                        alt={deal.title}
                        loading="lazy"
                        onError={() =>
                          setBrokenThumbs((prev) => ({ ...prev, [deal.id]: true }))
                        }
                        className="h-14 w-14 rounded-xl border border-slate-100 bg-white object-contain p-0.5"
                      />
                    </a>
                  )}

                  <div className="min-w-0 flex-1 space-y-1.5">
                    {/* Price, Discount, Stock & Time Row */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {deal.discount_pct !== null && deal.discount_pct >= 1 && (
                        <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                          -{Math.round(deal.discount_pct)}%
                        </span>
                      )}
                      {deal.deal_badge && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-800">
                          {deal.deal_badge}
                        </span>
                      )}
                      {isOutOfStock && (
                        <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-rose-700">
                          缺貨
                        </span>
                      )}
                      {deal.current_price && (
                        <span className="font-mono text-xs font-bold text-emerald-700">
                          {deal.current_price}
                        </span>
                      )}
                      {deal.original_price && (
                        <span className="font-mono text-[11px] text-slate-400 line-through">
                          {deal.original_price}
                        </span>
                      )}
                      {deal.brand && (
                        <span className="truncate max-w-[110px] text-[10px] text-slate-400">
                          {deal.brand}
                        </span>
                      )}
                      <span
                        className="ml-auto shrink-0 whitespace-nowrap font-mono text-[10px] text-slate-400"
                        title={`發佈時間：${formatVancouverTime(deal.pub_date)}`}
                      >
                        {timeText}
                      </span>
                    </div>

                    {/* Title (Full multi-line wrap) & Action Icon Buttons */}
                    <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <h3 className="min-w-0 w-full sm:flex-1 text-[13px] font-medium leading-snug text-slate-900">
                        <a
                          href={targetLink}
                          target="_blank"
                          rel="noreferrer"
                          className="block w-full whitespace-normal break-words [overflow-wrap:anywhere] hover:text-indigo-700 hover:underline"
                        >
                          {deal.title}
                        </a>
                      </h3>

                      <div className="flex shrink-0 items-center justify-end gap-1.5 sm:gap-1 sm:pt-0.5">
                        <a
                          href={deal.camel_url}
                          target="_blank"
                          rel="noreferrer"
                          title="查看 CamelCamelCamel 歷史價格走勢"
                          aria-label="查看 CamelCamelCamel 價格走勢"
                          className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-700"
                        >
                          <TrendingDown className="h-3.5 w-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={() => onOpenAmazonEditor(deal)}
                          title="以此商品生成 Amazon 帖文"
                          aria-label="以此商品生成 Amazon 帖文"
                          className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => void handleDeleteDeal(deal)}
                          title="刪除此優惠"
                          aria-label="刪除此優惠"
                          className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                        >
                          {isDeleting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        {/* Per-List Pagination Footer (Page size controlled uniformly in top toolbar) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <span>
            共 {total} 項{totalPages > 1 ? ` · 第 ${currentPage}/${totalPages} 頁` : ""}
          </span>

          {totalPages > 1 && (
            <div className="flex max-w-full items-center gap-1 overflow-x-auto">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => handleFeedPageChange(feedKey, Math.max(1, currentPage - 1))}
                title="上一頁"
                aria-label="上一頁"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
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
                    onClick={() => handleFeedPageChange(feedKey, num)}
                    className={`h-7 min-w-7 rounded-lg px-2 text-xs font-medium ${
                      num === currentPage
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
                disabled={currentPage >= totalPages}
                onClick={() => handleFeedPageChange(feedKey, Math.min(totalPages, currentPage + 1))}
                title="下一頁"
                aria-label="下一頁"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </>
    );
  }

  function renderFeedColumn(feedKey: AmazonDealFeedKey, visibleClassName = "flex") {
    const meta = FEED_META[feedKey];
    return (
      <section
        key={feedKey}
        ref={(el) => {
          feedColumnRefs.current[feedKey] = el;
        }}
        className={`min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs ${visibleClassName}`}
      >
        <div
          className={`flex items-center justify-between gap-2 border-b px-3.5 py-2.5 ${meta.headerBg}`}
          title={meta.cadenceHint}
        >
          <div className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold">
            {renderFeedIcon(feedKey)}
            <span>{meta.label}</span>
          </div>
          <span
            className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${meta.badgeClass}`}
          >
            {sortedDealsByFeed[feedKey].length}
          </span>
        </div>

        {renderDealListBody(feedKey)}
      </section>
    );
  }

  return (
    <div className="space-y-3.5">
      {/* Top Mode Bar: Deals List vs Official Amazon.ca Search + Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-xs">
          <button
            type="button"
            onClick={() => setViewMode("deals")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "deals"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <span>優惠清單</span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                camelEnabled ? "bg-emerald-400" : "bg-slate-300"
              }`}
            />
          </button>
          <button
            type="button"
            onClick={() => setViewMode("search")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "search"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            <span>產品搜尋</span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                creatorsState.status === "active"
                  ? "bg-emerald-400"
                  : creatorsState.status === "cooldown"
                    ? "bg-amber-400"
                    : "bg-slate-300"
              }`}
            />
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
          {viewMode === "deals" && (
            <button
              type="button"
              disabled={syncing || !camelEnabled}
              onClick={() => void handleManualSync()}
              title={
                !camelEnabled
                  ? "CamelCamelCamel 同步已暫停，請先於 Amazon 設定開啟"
                  : lastSyncedAt
                    ? `立即同步全部 3 個 RSS（即時 10 分鐘／熱門 1 小時／每日 6 小時 · 上次：${formatVancouverTime(lastSyncedAt)}）`
                    : "立即同步全部 3 個 CamelCamelCamel RSS"
              }
              aria-label="立即同步 Amazon Deals"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setArchivedSearch("");
              setRestoreOpen(true);
            }}
            title="還原已發佈或已刪除的 Amazon 優惠（重新生成帖文）"
            aria-label="還原已發佈或已刪除的 Amazon 優惠"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50/80 text-amber-700 hover:bg-amber-100"
          >
            <History className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            title="Amazon 分頁設定（資料來源開關、Creators API 與帖文風格）"
            aria-label="Amazon 分頁設定"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Settings className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => onOpenAmazonEditor(null)}
            title="新增 Amazon 帖文"
            aria-label="新增 Amazon 帖文"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Non-intrusive notice when CamelCamelCamel schedule is paused */}
      {viewMode === "deals" && !camelEnabled && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-700">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <PauseCircle className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            <p className="leading-relaxed">
              <strong>CamelCamelCamel 排程已暫停</strong>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onOpenSettings}
              title="開啟 Amazon 設定"
              aria-label="開啟 Amazon 設定"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 transition hover:bg-slate-100 active:scale-95"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
            {creatorsState.status === "active" && (
              <button
                type="button"
                onClick={() => setViewMode("search")}
                title="前往產品搜尋"
                aria-label="前往產品搜尋"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white transition hover:bg-slate-800 active:scale-95"
              >
                <Search className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Non-intrusive fallback notice when Creators API auto-degraded into cooldown */}
      {viewMode === "deals" && creatorsState.status === "cooldown" && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-900">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700 mt-0.5" />
          <p className="leading-relaxed">
            Amazon Creators API 目前暫停使用（
            {creatorsState.cooldownReason === "ineligible"
              ? "未符使用資格或權限驗證失敗"
              : creatorsState.cooldownReason === "rate_limit"
                ? "觸發速率上限"
                : "連線暫時異常"}
            ）
            {creatorsState.cooldownUntil
              ? `，將於 ${formatVancouverTime(creatorsState.cooldownUntil)} 後自動重試（可於設定 → Amazon 手動恢復）`
              : ""}
            。
          </p>
        </div>
      )}

      {viewMode === "search" ? (
        <AmazonOfficialSearchPanel
          creatorsState={creatorsState}
          defaultCategory={initialSearchDefaultCategory}
          defaultMinDiscount={initialSearchDefaultMinDiscount}
          historyRefreshKey={refreshSignal + historyVersion}
          onSelectItemForEditor={(syntheticDeal) => onOpenAmazonEditor(syntheticDeal)}
          onOpenRoundupComposer={onOpenPostComposer}
          onStateChange={setCreatorsState}
          onSwitchToDeals={() => setViewMode("deals")}
          onOpenSettings={onOpenSettings}
          notify={notify}
        />
      ) : viewMode === "history" ? (
        <AmazonPublishHistoryPanel
          retentionDays={initialHistoryRetentionDays}
          refreshSignal={refreshSignal}
          onHistoryChanged={() => setHistoryVersion((v) => v + 1)}
          notify={notify}
        />
      ) : (
        <>
          {/* Deals Filter Toolbar */}
          <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2 lg:space-y-0 lg:flex lg:items-center lg:gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="篩選今日清單商品名稱、價格或 ASIN..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(outOfStockCount > 0 || hideOutOfStock) && (
                <button
                  type="button"
                  onClick={() => setHideOutOfStock((prev) => !prev)}
                  className={`shrink-0 rounded-xl border px-2.5 py-2 text-xs font-medium transition ${
                    hideOutOfStock
                      ? "border-rose-300 bg-rose-50 text-rose-700"
                      : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {hideOutOfStock ? `已隱藏缺貨 (${outOfStockCount})` : `隱藏缺貨 (${outOfStockCount})`}
                </button>
              )}

              {/* Unified Page Size Selector */}
              <select
                aria-label="每頁顯示數量"
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
              >
                {PAGE_SIZE_OPTIONS.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz} 項 / 頁
                  </option>
                ))}
              </select>

              {/* Sort Selector */}
              <div className="flex min-w-0 flex-1 lg:flex-none items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5">
                <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <select
                  aria-label="Amazon 優惠排序方式"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as AmazonSortKey)}
                  className="min-w-0 flex-1 lg:flex-none bg-transparent text-xs text-slate-700 focus:outline-none"
                >
                  <option value="newest">時間：由新至舊</option>
                  <option value="oldest">時間：由舊至新</option>
                  <option value="discount_desc">優惠比率：高至低</option>
                  <option value="price_asc">價格：低至高</option>
                  <option value="price_desc">價格：高至低</option>
                  <option value="name_asc">名稱：A → Z</option>
                  <option value="name_desc">名稱：Z → A</option>
                </select>
              </div>
            </div>
          </div>

          {/* Top Collapsible Section: 熱門商品 (collapsed by default) */}
          <section className="min-w-0 overflow-hidden rounded-2xl border border-amber-200/80 bg-white shadow-xs">
            <button
              type="button"
              onClick={() => setShowPopular((prev) => !prev)}
              title={FEED_META.popular.cadenceHint}
              className="flex w-full items-center justify-between gap-2 bg-amber-50/70 px-3.5 py-2.5 text-left hover:bg-amber-50"
            >
              <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-amber-950">
                <Flame className="h-4 w-4 text-amber-600 shrink-0" />
                <span>熱門商品</span>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-800">
                  {sortedDealsByFeed.popular.length}
                </span>
              </span>
              {showPopular ? (
                <ChevronDown className="h-4 w-4 text-amber-600" />
              ) : (
                <ChevronRight className="h-4 w-4 text-amber-600" />
              )}
            </button>

            {showPopular && (
              <div className="border-t border-amber-100">{renderDealListBody("popular")}</div>
            )}
          </section>

          {/* Mobile 2-Tab Switcher for Recent Drops vs Daily Drops */}
          <div className="grid grid-cols-2 gap-1 rounded-2xl border border-slate-200 bg-white p-1 shadow-xs lg:hidden">
            {(["recent", "daily"] as const).map((key) => {
              const active = mobileDropTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMobileDropTab(key)}
                  className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-xs font-semibold ${
                    active ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  <span>{FEED_META[key].label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                      active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {sortedDealsByFeed[key].length}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Bottom 2-Column Split (Left: 即時降價, Right: 每日降價) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
            {renderFeedColumn("recent", mobileDropTab === "recent" ? "flex" : "hidden lg:flex")}
            {renderFeedColumn("daily", mobileDropTab === "daily" ? "flex" : "hidden lg:flex")}
          </div>
        </>
      )}

      <RestoreArchivedModal
        open={restoreOpen}
        title="還原今日 Amazon 優惠（已發佈／已刪除）"
        emptyText="今日沒有已發佈或已刪除的 Amazon 優惠"
        loading={loadingArchived}
        search={archivedSearch}
        onSearchChange={setArchivedSearch}
        onClose={() => setRestoreOpen(false)}
        items={archivedDeals.map((d) => ({
          id: d.id,
          title: d.title,
          subtitle: [d.current_price, d.original_price ? `原價 ${d.original_price}` : null, d.asin]
            .filter(Boolean)
            .join(" · "),
          sourceLabel: FEED_META[d.feed_key]?.label ?? "Amazon",
          status: d.status === "published" ? "published" : "deleted",
          timestamp: d.deleted_at || d.pub_date,
          url: d.amazon_url || d.camel_url,
        }))}
        onRestoreOnly={(id) => handleRestoreDeal(id, false)}
        onRestoreAndRegenerate={(id) => handleRestoreDeal(id, true)}
      />
    </div>
  );
});
