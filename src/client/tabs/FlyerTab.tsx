import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpDown,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  History,
  Loader2,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { FlippFlyer } from "../../shared/types";
import { api } from "../api";
import { RestoreArchivedModal } from "../components/RestoreArchivedModal";
import { formatVancouverTime, scrollToListTop } from "../utils";

const PAGE_SIZE_OPTIONS = [5, 10] as const;

type FlyerSortKey =
  | "merchant_asc"
  | "merchant_desc"
  | "end_asc"
  | "end_desc"
  | "start_desc"
  | "start_asc";

function formatIsoPeriod(validFrom: string, validTo: string): string {
  const s = (validFrom ?? "").trim().slice(0, 10);
  const e = (validTo ?? "").trim().slice(0, 10);
  if (s && e) return `${s} 至 ${e}`;
  if (s) return `${s} 至 ${s}`;
  if (e) return `${e} 至 ${e}`;
  return "";
}

function getVisiblePageNumbers(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: Array<number | "ellipsis"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("ellipsis");
  for (let p = start; p <= end; p++) pages.push(p);
  if (end < total - 1) pages.push("ellipsis");
  pages.push(total);
  return pages;
}

interface FlyerTabProps {
  refreshSignal: number;
  removedFlyerNotice?: { seq: number; ids: string[] };
  onOpenFlyerEditor: (flyer: FlippFlyer) => void;
  onOpenSettings: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const FlyerTab = memo(function FlyerTab({
  refreshSignal,
  removedFlyerNotice,
  onOpenFlyerEditor,
  onOpenSettings,
  notify,
}: FlyerTabProps) {
  const [flyers, setFlyers] = useState<FlippFlyer[]>([]);
  const [ongoingFlyers, setOngoingFlyers] = useState<FlippFlyer[]>([]);
  const [upcomingFlyers, setUpcomingFlyers] = useState<FlippFlyer[]>([]);
  const [total, setTotal] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [todayDate, setTodayDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  // Collapsible Ongoing (top) & Upcoming (below Ongoing) sections — hidden by default
  const [showOngoing, setShowOngoing] = useState(false);
  const [showUpcoming, setShowUpcoming] = useState(false);

  // Filters, Sort & Pagination
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<FlyerSortKey>("merchant_asc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const listRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollPrevFlyersRef = useRef<FlippFlyer[] | null>(null);

  useEffect(() => {
    if (
      !loading &&
      pendingScrollPrevFlyersRef.current !== null &&
      flyers !== pendingScrollPrevFlyersRef.current
    ) {
      pendingScrollPrevFlyersRef.current = null;
      scrollToListTop(listRef.current);
    }
  }, [flyers, loading]);

  function handlePageChange(nextPage: number) {
    pendingScrollPrevFlyersRef.current = flyers;
    scrollToListTop(listRef.current);
    setPage(nextPage);
  }

  const [restoreOpen, setRestoreOpen] = useState(false);
  const [archivedFlyers, setArchivedFlyers] = useState<FlippFlyer[]>([]);
  const [loadingArchived, setLoadingArchived] = useState(false);
  const [archivedSearch, setArchivedSearch] = useState("");

  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const fetchSeqRef = useRef(0);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const prevRemovedSeqRef = useRef<number>(removedFlyerNotice?.seq ?? 0);
  const flyersRef = useRef<FlippFlyer[]>(flyers);
  const totalRef = useRef<number>(total);
  const pageRef = useRef<number>(page);
  flyersRef.current = flyers;
  totalRef.current = total;
  pageRef.current = page;

  const loadFlyers = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      const seq = ++fetchSeqRef.current;
      if (!silent) {
        setLoading(true);
      }
      let clampingPage = false;
      try {
        const res = await api.getFlyers({
          search: search.trim() || undefined,
          sort: sortBy,
          limit: pageSize,
          offset: (page - 1) * pageSize,
        });
        if (seq !== fetchSeqRef.current) return;

        const filterHidden = (list: FlippFlyer[]) =>
          list.filter((f) => !hiddenIdsRef.current.has(f.id));

        const maxValidPage = Math.max(1, Math.ceil(res.total / pageSize));
        if (res.flyers.length === 0 && res.total > 0 && page > maxValidPage) {
          clampingPage = true;
          setTotal(res.total);
          setOngoingFlyers(filterHidden(res.ongoingFlyers ?? []));
          setUpcomingFlyers(filterHidden(res.upcomingFlyers ?? []));
          setLastSyncedAt(res.lastSyncedAt);
          setTodayDate(res.todayDate);
          setPage(maxValidPage);
          return;
        }

        setFlyers(filterHidden(res.flyers));
        setOngoingFlyers(filterHidden(res.ongoingFlyers ?? []));
        setUpcomingFlyers(filterHidden(res.upcomingFlyers ?? []));
        setTotal(res.total);
        setLastSyncedAt(res.lastSyncedAt);
        setTodayDate(res.todayDate);
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        if (!silent) {
          notify("error", err instanceof Error ? err.message : "載入 Flipp 傳單失敗");
        }
      } finally {
        if (!silent && !clampingPage && seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [search, sortBy, page, pageSize, notify]
  );

  // Immediately remove published flyer at 0 ms from Today, Ongoing & Upcoming lists
  useEffect(() => {
    if (!removedFlyerNotice || removedFlyerNotice.seq === prevRemovedSeqRef.current) return;
    prevRemovedSeqRef.current = removedFlyerNotice.seq;
    if (removedFlyerNotice.ids.length === 0) return;

    fetchSeqRef.current++;
    const idSet = new Set(removedFlyerNotice.ids);
    for (const id of idSet) {
      hiddenIdsRef.current.add(id);
    }

    const removedTodayCount = flyersRef.current.filter((f) => idSet.has(f.id)).length;
    setFlyers((prev) => prev.filter((f) => !idSet.has(f.id)));
    setOngoingFlyers((prev) => prev.filter((f) => !idSet.has(f.id)));
    setUpcomingFlyers((prev) => prev.filter((f) => !idSet.has(f.id)));
    if (removedTodayCount > 0) {
      const nextTotal = Math.max(0, totalRef.current - removedTodayCount);
      const nextTotalPages = Math.max(1, Math.ceil(nextTotal / pageSize));
      setTotal(nextTotal);
      if (pageRef.current > nextTotalPages) {
        setPage(nextTotalPages);
      }
    }
  }, [removedFlyerNotice, pageSize]);

  useEffect(() => {
    const delayMs = search.trim() ? 180 : 0;
    if (delayMs === 0) {
      void loadFlyers();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadFlyers();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [loadFlyers, refreshSignal, search]);

  async function handleSyncNow() {
    setSyncing(true);
    try {
      const res = await api.syncFlyers();
      const upcomingCount = res.matchedUpcoming ?? 0;
      notify(
        "success",
        res.insertedCount > 0
          ? `已同步（${res.todayDate}）：新增 ${res.insertedCount} 家（今日更新 ${res.matchedToday}、即將開始 ${upcomingCount}、略過持續優惠 ${res.skippedOngoing}）`
          : `同步完成（${res.todayDate}）：無新增傳單（今日更新 ${res.matchedToday}、即將開始 ${upcomingCount}、略過持續優惠 ${res.skippedOngoing}）`
      );
      setPage(1);
      await loadFlyers();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "同步 Flipp 傳單失敗");
    } finally {
      setSyncing(false);
    }
  }

  async function handleDelete(flyer: FlippFlyer) {
    setDeletingIds((prev) => ({ ...prev, [flyer.id]: true }));
    fetchSeqRef.current++;
    hiddenIdsRef.current.add(flyer.id);
    try {
      await api.deleteFlyer(flyer.id);
      const wasInTodayList = flyersRef.current.some((f) => f.id === flyer.id);
      const remainingTodayCount = flyersRef.current.length - (wasInTodayList ? 1 : 0);
      setFlyers((prev) => prev.filter((f) => f.id !== flyer.id));
      setOngoingFlyers((prev) => prev.filter((f) => f.id !== flyer.id));
      setUpcomingFlyers((prev) => prev.filter((f) => f.id !== flyer.id));
      if (wasInTodayList) {
        const nextTotal = Math.max(0, totalRef.current - 1);
        const nextTotalPages = Math.max(1, Math.ceil(nextTotal / pageSize));
        setTotal(nextTotal);
        if (pageRef.current > nextTotalPages) {
          setLoading(true);
          setPage(nextTotalPages);
        } else if (remainingTodayCount <= 0 && nextTotal > 0) {
          setLoading(true);
          void loadFlyers();
        }
      }
    } catch (err) {
      hiddenIdsRef.current.delete(flyer.id);
      notify("error", err instanceof Error ? err.message : "刪除傳單失敗");
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[flyer.id];
        return next;
      });
    }
  }

  useEffect(() => {
    if (!restoreOpen) return;
    let cancelled = false;
    setLoadingArchived(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.getArchivedFlyers({
          search: archivedSearch.trim() || undefined,
          limit: 40,
        });
        if (!cancelled) setArchivedFlyers(res.flyers);
      } catch (err) {
        if (!cancelled) {
          notify("error", err instanceof Error ? err.message : "載入可還原傳單失敗");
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

  async function handleRestoreFlyer(id: string, regenerateAfter: boolean) {
    try {
      const res = await api.restoreFlyer(id);
      hiddenIdsRef.current.delete(res.flyer.id);
      setArchivedFlyers((prev) => prev.filter((f) => f.id !== res.flyer.id));
      void loadFlyers({ silent: true });
      if (regenerateAfter) {
        setRestoreOpen(false);
        onOpenFlyerEditor(res.flyer);
      } else {
        notify("success", "已還原該傳單至清單");
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "還原傳單失敗");
    }
  }

  function renderFlyerRow(flyer: FlippFlyer) {
    const isDeleting = Boolean(deletingIds[flyer.id]);
    const isTodayUpdated = Boolean(todayDate && flyer.valid_from === todayDate);
    const isUpcoming = Boolean(todayDate && flyer.valid_from > todayDate);
    const isoPeriod = formatIsoPeriod(flyer.valid_from, flyer.valid_to);

    return (
      <article
        key={flyer.id}
        className="flex items-start gap-3 px-3 py-2.5 hover:bg-slate-50/70"
      >
        {flyer.thumbnail_url && (
          <a
            href={flyer.flyer_url}
            target="_blank"
            rel="noreferrer"
            className="h-16 w-14 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 sm:h-18 sm:w-16"
          >
            <img
              src={flyer.thumbnail_url}
              alt={flyer.merchant}
              loading="lazy"
              className="h-full w-full object-cover"
              onError={(e) => {
                (e.currentTarget.parentElement as HTMLElement).style.display = "none";
              }}
            />
          </a>
        )}

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {flyer.merchant_logo && (
              <img
                src={flyer.merchant_logo}
                alt=""
                loading="lazy"
                className="h-4 w-4 shrink-0 rounded-xs object-contain"
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
            )}
            {isTodayUpdated && (
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium leading-none text-emerald-700">
                今日更新
              </span>
            )}
            {isUpcoming && (
              <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-medium leading-none text-indigo-700">
                即將開始
              </span>
            )}
            {isoPeriod && (
              <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-amber-800">
                優惠期 {isoPeriod}
              </span>
            )}
          </div>

          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <h3 className="text-[13px] sm:text-sm font-semibold leading-snug text-slate-900">
                <a
                  href={flyer.flyer_url}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-indigo-700 hover:underline break-words [overflow-wrap:anywhere]"
                >
                  {flyer.merchant} — {flyer.name}
                </a>
              </h3>
            </div>

            <div className="flex shrink-0 items-center gap-1 pt-0.5">
              <button
                type="button"
                onClick={() => onOpenFlyerEditor(flyer)}
                title="挑選傳單產品並編輯發佈 Threads 帖文"
                aria-label="生成帖文"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-sky-600 to-indigo-600 text-white shadow-xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95"
              >
                <Sparkles className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                disabled={isDeleting}
                onClick={() => void handleDelete(flyer)}
                title="刪除"
                aria-label="刪除傳單"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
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
      </article>
    );
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageNumbers = getVisiblePageNumbers(page, totalPages);
  const syncTooltip = lastSyncedAt
    ? `檢查今日更新傳單（上次同步：${formatVancouverTime(lastSyncedAt)}）`
    : "檢查今日更新傳單";

  return (
    <div className="space-y-4">
      {/* Filter, Sort, Sync & Flyer Style Settings Toolbar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2 sm:space-y-0 sm:flex sm:items-center sm:gap-2">
        <div className="flex items-center gap-2 sm:flex-1">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="搜尋商店或傳單名稱（例如 T&T、Walmart、Best Buy）..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
            title={syncTooltip}
            aria-label="同步今日更新與即將開始傳單"
            className="inline-flex sm:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => {
              setArchivedSearch("");
              setRestoreOpen(true);
            }}
            title="還原已發佈或已刪除的傳單（重新生成帖文）"
            aria-label="還原已發佈或已刪除的傳單"
            className="inline-flex sm:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50/80 text-amber-700 hover:bg-amber-100"
          >
            <History className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            title="設定 Flyer 帖文風格與生成風格清單"
            aria-label="設定 Flyer 帖文風格與生成風格清單"
            className="inline-flex sm:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
          <div className="flex min-w-0 flex-1 sm:flex-none items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5">
            <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <select
              aria-label="傳單排序方式"
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as FlyerSortKey);
                setPage(1);
              }}
              className="min-w-0 flex-1 sm:flex-none bg-transparent text-xs text-slate-700 focus:outline-none"
            >
              <option value="merchant_asc">商店：A → Z</option>
              <option value="merchant_desc">商店：Z → A</option>
              <option value="end_asc">結束日：最快到期</option>
              <option value="end_desc">結束日：最晚到期</option>
              <option value="start_desc">開始日：最新優先</option>
              <option value="start_asc">開始日：最早優先</option>
            </select>
          </div>

          <select
            aria-label="每頁顯示數量"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            {PAGE_SIZE_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n} 項 / 頁
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
            title={syncTooltip}
            aria-label="同步今日更新與即將開始傳單"
            className="hidden sm:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => {
              setArchivedSearch("");
              setRestoreOpen(true);
            }}
            title="還原已發佈或已刪除的傳單（重新生成帖文）"
            aria-label="還原已發佈或已刪除的傳單"
            className="hidden sm:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50/80 text-amber-700 hover:bg-amber-100"
          >
            <History className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            title="設定 Flyer 帖文風格與生成風格清單"
            aria-label="設定 Flyer 帖文風格與生成風格清單"
            className="hidden sm:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 1. Collapsible Section: 進行中 */}
      {!loading && (
        <div className="overflow-hidden rounded-2xl border border-emerald-200/80 bg-white shadow-xs">
          <button
            type="button"
            onClick={() => setShowOngoing((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 bg-emerald-50/60 px-4 py-2.5 text-left hover:bg-emerald-50"
          >
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-950">
              <Clock className="h-4 w-4 text-emerald-600" />
              進行中
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                {ongoingFlyers.length}
              </span>
            </span>
            {showOngoing ? (
              <ChevronDown className="h-4 w-4 text-emerald-600" />
            ) : (
              <ChevronRight className="h-4 w-4 text-emerald-600" />
            )}
          </button>
          {showOngoing && (
            <div className="divide-y divide-slate-100 border-t border-emerald-100">
              {ongoingFlyers.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">
                  目前沒有進行中的未發佈傳單
                </div>
              ) : (
                ongoingFlyers.map((flyer) => renderFlyerRow(flyer))
              )}
            </div>
          )}
        </div>
      )}

      {/* 2. Collapsible Section: 即將開始 (Directly below 進行中; hidden by default) */}
      {!loading && (
        <div className="overflow-hidden rounded-2xl border border-indigo-200/80 bg-white shadow-xs">
          <button
            type="button"
            onClick={() => setShowUpcoming((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 bg-indigo-50/60 px-4 py-2.5 text-left hover:bg-indigo-50"
          >
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-indigo-950">
              <CalendarClock className="h-4 w-4 text-indigo-600" />
              即將開始
              <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                {upcomingFlyers.length}
              </span>
            </span>
            {showUpcoming ? (
              <ChevronDown className="h-4 w-4 text-indigo-500" />
            ) : (
              <ChevronRight className="h-4 w-4 text-indigo-500" />
            )}
          </button>
          {showUpcoming && (
            <div className="divide-y divide-slate-100 border-t border-indigo-100">
              {upcomingFlyers.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">
                  目前沒有即將開始的傳單
                </div>
              ) : (
                upcomingFlyers.map((flyer) => renderFlyerRow(flyer))
              )}
            </div>
          )}
        </div>
      )}

      {/* Main List: Today's Newly Updated Flyers */}
      <div
        ref={listRef}
        className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
      >
        {loading ? (
          <div className="flex items-center justify-center py-16 text-xs text-slate-500">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 載入溫哥華傳單中...
          </div>
        ) : flyers.length === 0 ? (
          <div className="py-16 px-4 text-center space-y-2">
            <p className="text-sm font-medium text-slate-600">今日尚未有新上架的商店傳單</p>
            <p className="text-xs text-slate-400">
              {ongoingFlyers.length > 0
                ? `上方「進行中」尚有 ${ongoingFlyers.length} 份優惠期內的未發佈傳單可展開查看。`
                : "系統每日僅同步當日有更新傳單的商店，優惠持續未更新的商店會自動跳過。"}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {flyers.map((flyer) => renderFlyerRow(flyer))}
          </div>
        )}
      </div>

      {/* Pagination Bar */}
      {!loading && totalPages > 1 && (
        <div className="flex items-center justify-center sm:justify-end rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-600 shadow-xs">
          <div className="flex items-center justify-center sm:justify-end gap-1 overflow-x-auto">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => handlePageChange(Math.max(1, page - 1))}
              aria-label="上一頁"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            {pageNumbers.map((p, idx) =>
              p === "ellipsis" ? (
                <span key={`e-${idx}`} className="px-1 text-slate-400">
                  …
                </span>
              ) : (
                <button
                  key={p}
                  type="button"
                  onClick={() => handlePageChange(p)}
                  className={`inline-flex h-7 min-w-7 items-center justify-center rounded-lg px-2 text-xs font-medium transition ${
                    p === page
                      ? "bg-slate-900 text-white"
                      : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {p}
                </button>
              )
            )}
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => handlePageChange(Math.min(totalPages, page + 1))}
              aria-label="下一頁"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
      <RestoreArchivedModal
        open={restoreOpen}
        title="還原今日 Flipp 傳單（已發佈／已刪除）"
        emptyText="今日沒有可還原的已發佈或已刪除傳單"
        loading={loadingArchived}
        search={archivedSearch}
        onSearchChange={setArchivedSearch}
        onClose={() => setRestoreOpen(false)}
        items={archivedFlyers.map((f) => ({
          id: f.id,
          title: `${f.merchant}${f.name ? ` · ${f.name}` : ""}`,
          subtitle: formatIsoPeriod(f.valid_from, f.valid_to),
          sourceLabel: "Flipp 傳單",
          status: f.status === "published" ? "published" : "deleted",
          timestamp: f.deleted_at || f.updated_at,
          url: f.flyer_url,
        }))}
        onRestoreOnly={(id) => handleRestoreFlyer(id, false)}
        onRestoreAndRegenerate={(id) => handleRestoreFlyer(id, true)}
      />
    </div>
  );
});
