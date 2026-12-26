import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpDown,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  History,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { FlippFlyer } from "../../shared/types";
import { api } from "../api";
import { RestoreArchivedModal } from "../components/RestoreArchivedModal";
import { formatVancouverTime, scrollToListTop } from "../utils";

const PAGE_SIZE_OPTIONS = [10, 20];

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
  initialStyleReference: string;
  initialWritingRules: string[];
  refreshSignal: number;
  removedFlyerNotice?: { seq: number; ids: string[] };
  onOpenFlyerEditor: (flyer: FlippFlyer) => void;
  onStyleSettingsSaved: (nextStyle: string, nextRules: string[]) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const FlyerTab = memo(function FlyerTab({
  initialStyleReference,
  initialWritingRules,
  refreshSignal,
  removedFlyerNotice,
  onOpenFlyerEditor,
  onStyleSettingsSaved,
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
  const [pageSize, setPageSize] = useState(20);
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

  // Dedicated Flyer Style Reference & Writing Rules Settings Modal
  const [styleModalOpen, setStyleModalOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [archivedFlyers, setArchivedFlyers] = useState<FlippFlyer[]>([]);
  const [loadingArchived, setLoadingArchived] = useState(false);
  const [archivedSearch, setArchivedSearch] = useState("");
  const [styleDraft, setStyleDraft] = useState(initialStyleReference);
  const [rulesDraft, setRulesDraft] = useState<string[]>(initialWritingRules);
  const [newRuleText, setNewRuleText] = useState("");
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [editingRuleText, setEditingRuleText] = useState("");
  const [savingStyle, setSavingStyle] = useState(false);

  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const fetchSeqRef = useRef(0);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const prevRemovedSeqRef = useRef<number>(removedFlyerNotice?.seq ?? 0);
  const flyersRef = useRef<FlippFlyer[]>(flyers);
  const totalRef = useRef<number>(total);
  const pageRef = useRef<number>(page);
  const rulesListRef = useRef<HTMLDivElement | null>(null);
  flyersRef.current = flyers;
  totalRef.current = total;
  pageRef.current = page;

  useEffect(() => {
    setStyleDraft(initialStyleReference);
  }, [initialStyleReference]);

  useEffect(() => {
    setRulesDraft(initialWritingRules);
  }, [initialWritingRules]);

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

  const styleDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (styleDebounceRef.current) window.clearTimeout(styleDebounceRef.current);
    };
  }, []);

  async function persistFlyerStyleSettings(nextStyle: string, nextRules: string[]) {
    const cleaned = nextRules.map((r) => r.trim()).filter(Boolean).slice(0, 30);
    setSavingStyle(true);
    try {
      await api.updateSettings({
        flyerStyleReference: nextStyle,
        flyerWritingRules: cleaned,
      });
      onStyleSettingsSaved(nextStyle, cleaned);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "自動儲存 Flyer 風格設定失敗");
    } finally {
      setSavingStyle(false);
    }
  }

  function scheduleFlyerStyleSave(nextStyle: string, nextRules: string[], immediate = false) {
    if (styleDebounceRef.current) {
      window.clearTimeout(styleDebounceRef.current);
      styleDebounceRef.current = null;
    }
    if (immediate) {
      void persistFlyerStyleSettings(nextStyle, nextRules);
      return;
    }
    styleDebounceRef.current = window.setTimeout(() => {
      styleDebounceRef.current = null;
      void persistFlyerStyleSettings(nextStyle, nextRules);
    }, 550);
  }

  function openStyleModal() {
    setStyleDraft(initialStyleReference);
    setRulesDraft(initialWritingRules);
    setNewRuleText("");
    setEditingRuleIdx(null);
    setEditingRuleText("");
    setStyleModalOpen(true);
  }

  function closeStyleModal() {
    if (styleDebounceRef.current) {
      window.clearTimeout(styleDebounceRef.current);
      styleDebounceRef.current = null;
      void persistFlyerStyleSettings(styleDraft, rulesDraft);
    }
    setStyleModalOpen(false);
  }

  function handleAddFlyerRule(e: React.FormEvent) {
    e.preventDefault();
    const text = newRuleText.trim();
    if (!text) return;
    const nextRules = [...rulesDraft, text].slice(0, 30);
    setRulesDraft(nextRules);
    setNewRuleText("");
    scheduleFlyerStyleSave(styleDraft, nextRules, true);
    requestAnimationFrame(() => {
      const el = rulesListRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    });
  }

  function handleSaveEditedFlyerRule(index: number) {
    const text = editingRuleText.trim();
    const nextRules = !text
      ? rulesDraft.filter((_, i) => i !== index)
      : rulesDraft.map((r, i) => (i === index ? text : r));
    setRulesDraft(nextRules);
    setEditingRuleIdx(null);
    scheduleFlyerStyleSave(styleDraft, nextRules, true);
  }

  function handleDeleteFlyerRule(index: number) {
    const nextRules = rulesDraft.filter((_, i) => i !== index);
    setRulesDraft(nextRules);
    if (editingRuleIdx === index) {
      setEditingRuleIdx(null);
    } else if (editingRuleIdx !== null && editingRuleIdx > index) {
      setEditingRuleIdx(editingRuleIdx - 1);
    }
    scheduleFlyerStyleSave(styleDraft, nextRules, true);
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
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700"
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
            onClick={openStyleModal}
            title="設定 Flyer 帖文風格與生成風格清單"
            aria-label="設定 Flyer 帖文風格與生成風格清單"
            className="inline-flex sm:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-2">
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
            onClick={openStyleModal}
            title="設定 Flyer 帖文風格與生成風格清單"
            aria-label="設定 Flyer 帖文風格與生成風格清單"
            className="hidden sm:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <SlidersHorizontal className="h-4 w-4" />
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
      {!loading && total > 0 && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-600 shadow-xs">
          <div className="flex items-center justify-between sm:justify-start gap-2">
            <span>共 {total} 份今日更新傳單</span>
            <select
              aria-label="每頁顯示數量"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs focus:border-slate-900 focus:outline-none"
            >
              {PAGE_SIZE_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  每頁 {n} 則
                </option>
              ))}
            </select>
          </div>

          {totalPages > 1 && (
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
          )}
        </div>
      )}
      {/* Dedicated Flyer Style Reference & Writing Rules Settings Modal */}
      {styleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4">
          <div className="flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 shrink-0 text-indigo-600" />
                <h3 className="truncate text-sm sm:text-base font-bold text-slate-900">
                  Flyer 帖文風格設定
                </h3>
                {savingStyle && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                    <Loader2 className="h-3 w-3 animate-spin" /> 儲存中
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={closeStyleModal}
                title="關閉"
                aria-label="關閉"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-3">
              <p className="rounded-xl border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
                優惠期日期格式已固定為 <span className="font-mono font-semibold">yyyy-MM-dd 至 yyyy-MM-dd</span>（例：2026-12-18 至 2026-12-24）。
              </p>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Left: Flyer Style Reference Textarea */}
                <div className="min-w-0 space-y-2 lg:col-span-6">
                  <label className="block text-xs font-semibold text-slate-800">
                    帖文風格參考
                  </label>
                  <textarea
                    rows={10}
                    value={styleDraft}
                    onChange={(e) => {
                      const next = e.target.value;
                      setStyleDraft(next);
                      scheduleFlyerStyleSave(next, rulesDraft, false);
                    }}
                    onBlur={() => scheduleFlyerStyleSave(styleDraft, rulesDraft, true)}
                    placeholder="貼上希望 Gemini 統一模仿的 Flyer 傳單商品條列範例、排版格式或語氣要求..."
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base sm:text-sm leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                {/* Right: Dedicated Flyer Writing Rules List */}
                <div className="min-w-0 space-y-2 lg:col-span-6">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-slate-800">
                      Flyer 帖文生成風格清單 ({rulesDraft.length})
                    </label>
                  </div>

                  <form onSubmit={handleAddFlyerRule} className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newRuleText}
                      onChange={(e) => setNewRuleText(e.target.value)}
                      placeholder="新增 Flyer 風格規則（例：商品品牌保留英文、價格保留小數點）..."
                      className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!newRuleText.trim()}
                      title="新增規則"
                      aria-label="新增規則"
                      className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </form>

                  <div
                    ref={rulesListRef}
                    className="max-h-64 divide-y divide-slate-100 overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-slate-200 bg-white"
                  >
                    {rulesDraft.length === 0 ? (
                      <div className="py-6 text-center text-[11px] text-slate-400">
                        尚未加入 Flyer 專屬風格規則
                      </div>
                    ) : (
                      rulesDraft.map((rule, idx) => {
                        const isEditing = editingRuleIdx === idx;
                        return (
                          <div
                            key={idx}
                            className="flex items-start justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50/70"
                          >
                            {isEditing ? (
                              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                <input
                                  type="text"
                                  autoFocus
                                  value={editingRuleText}
                                  onChange={(e) => setEditingRuleText(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      handleSaveEditedFlyerRule(idx);
                                    } else if (e.key === "Escape") {
                                      setEditingRuleIdx(null);
                                    }
                                  }}
                                  className="min-w-0 flex-1 rounded-lg border border-slate-400 px-2 py-1 text-base sm:text-xs focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleSaveEditedFlyerRule(idx)}
                                  title="確定"
                                  aria-label="確定"
                                  className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingRuleIdx(null)}
                                  title="取消"
                                  aria-label="取消"
                                  className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-md border border-slate-300 text-slate-600"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : (
                              <>
                                <span className="min-w-0 flex-1 leading-relaxed text-slate-800 break-words [overflow-wrap:anywhere]">
                                  {rule}
                                </span>
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingRuleIdx(idx);
                                      setEditingRuleText(rule);
                                    }}
                                    title="編輯規則"
                                    aria-label="編輯規則"
                                    className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                                  >
                                    <Edit3 className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteFlyerRule(idx)}
                                    title="刪除規則"
                                    aria-label="刪除規則"
                                    className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </div>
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
