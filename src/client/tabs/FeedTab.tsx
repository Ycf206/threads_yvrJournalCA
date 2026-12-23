import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Filter,
  History,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  EVENT_SOURCE_IDS,
  type ApprovalAutomationSettings,
  type Channel,
  type DataSource,
  type FeedItem,
  type PostComposeDraft,
} from "../../shared/types";
import { api, ApiError, type FeedResponse } from "../api";
import { ApprovalSettingsModal } from "../components/ApprovalSettingsModal";
import { RestoreArchivedModal } from "../components/RestoreArchivedModal";
import { formatVancouverTime } from "../utils";

const PAGE_SIZE_OPTIONS = [10, 20];

/**
 * Matches a source's category (e.g. 時事 / 餐飲 / 購物 / 活動 / 交通) to the most relevant
 * Threads channel so one-click Gemini generation packs matching past-post style samples immediately.
 */
function inferDefaultChannelIdForSource(
  sourceCategory: string | undefined,
  channels: Channel[]
): string | null {
  if (channels.length === 0) return null;
  const cat = (sourceCategory ?? "").trim();
  if (!cat) return channels[0]?.id ?? null;

  const patternsByCategory: Record<string, RegExp> = {
    時事: /時事|新聞|news/i,
    氣象: /氣象|天氣|weather/i,
    餐飲: /飲食|美食|餐飲|food/i,
    購物: /購物|優惠|deal|shopping/i,
    旅遊: /旅遊|旅行|機票|哩程|travel/i,
    活動: /活動|生活|event|lifestyle/i,
    交通: /交通|transit|生活|lifestyle/i,
    影視: /影視|娛樂|entertainment/i,
    遊戲: /遊戲|gaming/i,
    財經: /財經|經濟|finance/i,
  };

  const direct = channels.find(
    (c) => c.name.includes(cat) || cat.includes(c.name.replace(/台$/, ""))
  );
  if (direct) return direct.id;

  const re = patternsByCategory[cat];
  if (re) {
    const matched = channels.find((c) => re.test(`${c.name} ${c.slug}`));
    if (matched) return matched.id;
  }

  return channels[0]?.id ?? null;
}

interface FeedTabProps {
  isActive: boolean;
  initialFeed?: FeedResponse | null;
  onInitialFeedConsumed?: () => void;
  channels: Channel[];
  sources: DataSource[];
  geminiModel: string;
  initialWritingRules: string[];
  geminiFileSearch: {
    storeName: string | null;
    syncedAt: string | null;
    indexedPostCount: number;
  };
  approvalSettings: ApprovalAutomationSettings;
  todayApprovalGeneratedCount: number;
  refreshSignal: number;
  removedFeedNotice?: { seq: number; ids: string[] };
  onOpenPostComposer: (draft: PostComposeDraft | null) => void;
  onStyleSettingsSaved: (next: { writingRules: string[] }) => void;
  onGeminiFileSearchSynced: (next: {
    storeName: string | null;
    syncedAt: string | null;
    indexedPostCount: number;
  }) => void;
  onApprovalSettingsSaved: (next: ApprovalAutomationSettings) => void;
  onDataMutated: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const FeedTab = memo(function FeedTab({
  isActive,
  initialFeed,
  onInitialFeedConsumed,
  channels,
  sources,
  geminiModel,
  initialWritingRules,
  geminiFileSearch,
  approvalSettings,
  todayApprovalGeneratedCount,
  refreshSignal,
  removedFeedNotice,
  onOpenPostComposer,
  onStyleSettingsSaved,
  onGeminiFileSearchSynced,
  onApprovalSettingsSaved,
  onDataMutated,
  notify,
}: FeedTabProps) {
  const [items, setItems] = useState<FeedItem[]>(() => initialFeed?.items ?? []);
  const [total, setTotal] = useState(() => initialFeed?.total ?? 0);
  const [loading, setLoading] = useState(() => !initialFeed);
  const [syncing, setSyncing] = useState(false);
  const [crawlingAll, setCrawlingAll] = useState(false);

  // Exclude dedicated event calendar sources from the News/Deals feed source filter
  const feedSources = useMemo(
    () =>
      sources.filter((src) => !(EVENT_SOURCE_IDS as readonly string[]).includes(src.id)),
    [sources]
  );

  // Filters & Pagination (fixed today-only)
  const [sourceId, setSourceId] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});

  // Dedicated Feed Style Settings modal & Auto-Approval Automation Settings modal
  const [styleModalOpen, setStyleModalOpen] = useState(false);
  const [approvalSettingsOpen, setApprovalSettingsOpen] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [archivedItems, setArchivedItems] = useState<FeedItem[]>([]);
  const [loadingArchived, setLoadingArchived] = useState(false);
  const [archivedSearch, setArchivedSearch] = useState("");
  const [rulesDraft, setRulesDraft] = useState<string[]>(initialWritingRules);
  const [newRuleText, setNewRuleText] = useState("");
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [editingRuleText, setEditingRuleText] = useState("");
  const [savingStyle, setSavingStyle] = useState(false);
  const [syncingFileSearch, setSyncingFileSearch] = useState(false);
  const rulesListRef = useRef<HTMLDivElement | null>(null);

  const fetchSeqRef = useRef(0);
  // Tracks deleted & published feed_item IDs in this session so in-flight GETs can never resurrect them
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const lastFetchedAtRef = useRef<number>(initialFeed ? Date.now() : 0);
  const skipInitialFetchRef = useRef<boolean>(Boolean(initialFeed));
  const prevRefreshSignalRef = useRef<number>(refreshSignal);
  const prevRemovedSeqRef = useRef<number>(removedFeedNotice?.seq ?? 0);
  const wasActiveRef = useRef<boolean>(isActive);
  const itemsRef = useRef<FeedItem[]>(items);
  const totalRef = useRef<number>(total);
  const pageRef = useRef<number>(page);
  itemsRef.current = items;
  totalRef.current = total;
  pageRef.current = page;

  useEffect(() => {
    if (initialFeed) {
      onInitialFeedConsumed?.();
    }
  }, [initialFeed, onInitialFeedConsumed]);

  useEffect(() => {
    if (!styleModalOpen) {
      setRulesDraft(initialWritingRules);
    }
  }, [initialWritingRules, styleModalOpen]);

  function openStyleModal() {
    setRulesDraft(initialWritingRules);
    setNewRuleText("");
    setEditingRuleIdx(null);
    setEditingRuleText("");
    setStyleModalOpen(true);
  }

  async function handleSyncFileSearchCorpus() {
    setSyncingFileSearch(true);
    try {
      const res = await api.syncGeminiFileSearch();
      if (res.skippedReason === "empty") {
        notify("info", "尚無可索引的已發佈帖文，請先同步 Threads 歷史帖文");
      } else {
        onGeminiFileSearchSynced({
          storeName: res.storeName,
          syncedAt: res.syncedAt,
          indexedPostCount: res.postCount,
        });
        notify(
          "success",
          `已同步 ${res.postCount} 篇過往帖文至 Gemini File Search 語料庫${
            res.indexingPending ? "（背景索引中）" : ""
          }`
        );
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "同步 Gemini File Search 語料庫失敗");
    } finally {
      setSyncingFileSearch(false);
    }
  }

  function handleAddFeedRule(e: React.FormEvent) {
    e.preventDefault();
    const text = newRuleText.trim();
    if (!text) return;
    setRulesDraft((prev) => [...prev, text]);
    setNewRuleText("");
    requestAnimationFrame(() => {
      const el = rulesListRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    });
  }

  function handleSaveEditedFeedRule(index: number) {
    const text = editingRuleText.trim();
    if (!text) {
      setRulesDraft((prev) => prev.filter((_, i) => i !== index));
    } else {
      setRulesDraft((prev) => prev.map((r, i) => (i === index ? text : r)));
    }
    setEditingRuleIdx(null);
  }

  function handleDeleteFeedRule(index: number) {
    setRulesDraft((prev) => prev.filter((_, i) => i !== index));
    if (editingRuleIdx === index) {
      setEditingRuleIdx(null);
    } else if (editingRuleIdx !== null && editingRuleIdx > index) {
      setEditingRuleIdx(editingRuleIdx - 1);
    }
  }

  async function handleSaveStyleSettings() {
    let finalRules = [...rulesDraft];
    if (editingRuleIdx !== null && editingRuleIdx < finalRules.length) {
      const edited = editingRuleText.trim();
      if (edited) {
        finalRules[editingRuleIdx] = edited;
      } else {
        finalRules = finalRules.filter((_, i) => i !== editingRuleIdx);
      }
    }
    const pendingNew = newRuleText.trim();
    if (pendingNew) {
      finalRules.push(pendingNew);
    }
    finalRules = finalRules.map((r) => r.trim()).filter(Boolean).slice(0, 30);

    setSavingStyle(true);
    try {
      await api.updateSettings({
        geminiWritingRules: finalRules,
      });
      setRulesDraft(finalRules);
      setNewRuleText("");
      setEditingRuleIdx(null);
      onStyleSettingsSaved({
        writingRules: finalRules,
      });
      notify("success", "已儲存資訊帖文生成風格設定");
      setStyleModalOpen(false);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "儲存資訊風格設定失敗");
    } finally {
      setSavingStyle(false);
    }
  }

  const loadFeed = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      const seq = ++fetchSeqRef.current;
      if (silent) {
        setSyncing(true);
      } else {
        setLoading(true);
      }
      let clampingPage = false;
      try {
        const res = await api.getFeed({
          sourceId: sourceId || undefined,
          search: search.trim() || undefined,
          retentionDays: 1,
          limit: pageSize,
          offset: (page - 1) * pageSize,
        });
        // Ignore stale in-flight responses if a newer fetch, delete, or publish already happened
        if (seq !== fetchSeqRef.current) return;
        lastFetchedAtRef.current = Date.now();

        const filterHidden = (list: FeedItem[]) =>
          list.filter((it) => !hiddenIdsRef.current.has(it.id));

        const maxValidPage = Math.max(1, Math.ceil(res.total / pageSize));
        if (res.items.length === 0 && res.total > 0 && page > maxValidPage) {
          clampingPage = true;
          setTotal(res.total);
          setPage(maxValidPage);
          return;
        }
        setItems(filterHidden(res.items));
        setTotal(res.total);
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        if (!silent || (err instanceof ApiError && (err.status === 401 || err.status === 403))) {
          notify("error", err instanceof Error ? err.message : "載入資訊失敗");
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          setSyncing(false);
          if (!silent && !clampingPage) {
            setLoading(false);
          }
        }
      }
    },
    [sourceId, search, page, pageSize, notify]
  );

  // Immediately remove published feed items at 0 ms (before the follow-up live GET /api/feed finishes)
  useEffect(() => {
    if (!removedFeedNotice || removedFeedNotice.seq === prevRemovedSeqRef.current) return;
    prevRemovedSeqRef.current = removedFeedNotice.seq;
    if (removedFeedNotice.ids.length === 0) return;

    fetchSeqRef.current++;
    const idSet = new Set(removedFeedNotice.ids);
    for (const id of idSet) {
      hiddenIdsRef.current.add(id);
    }

    const removedMainCount = itemsRef.current.filter((it) => idSet.has(it.id)).length;
    setItems((prev) => prev.filter((it) => !idSet.has(it.id)));

    if (removedMainCount > 0) {
      const nextTotal = Math.max(0, totalRef.current - removedMainCount);
      const nextTotalPages = Math.max(1, Math.ceil(nextTotal / pageSize));
      setTotal(nextTotal);
      if (pageRef.current > nextTotalPages) {
        setPage(nextTotalPages);
      }
    }
  }, [removedFeedNotice, pageSize]);

  useEffect(() => {
    const refreshChanged = refreshSignal !== prevRefreshSignalRef.current;
    prevRefreshSignalRef.current = refreshSignal;

    // Skip redundant initial GET /api/feed when /api/bootstrap already returned live Page 1 data
    if (skipInitialFetchRef.current && !refreshChanged) {
      skipInitialFetchRef.current = false;
      return;
    }

    // Refresh signals (e.g. re-clicking 資訊 tab, crawling in Sources, or publishing) always fetch live D1 data
    if (refreshChanged && lastFetchedAtRef.current > 0) {
      void loadFeed({ silent: true });
      return;
    }

    // Only debounce while typing in search; load immediately on source/page/pageSize change
    const delayMs = search.trim() ? 180 : 0;
    if (delayMs === 0) {
      void loadFeed();
      return;
    }
    const timer = setTimeout(() => {
      void loadFeed();
    }, delayMs);
    return () => clearTimeout(timer);
  }, [loadFeed, refreshSignal, search]);

  // Always fetch live uncached D1 data when switching back to 資訊 from another tab
  useEffect(() => {
    const returnedFromOtherTab = isActive && !wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (returnedFromOtherTab) {
      void loadFeed({ silent: true });
    }
  }, [isActive, loadFeed]);

  // Zero-cache live sync: immediately fetch fresh D1 data on tab wake, window focus, bfcache restore,
  // and every 60s while 資訊 tab is visible (tiny 1.5s burst guard prevents visibilitychange+focus double fire)
  useEffect(() => {
    if (!isActive) return;

    const MIN_BURST_MS = 1_500;
    const POLL_INTERVAL_MS = 60_000;

    const refreshLive = (force = false) => {
      if (document.visibilityState !== "visible") return;
      if (force || Date.now() - lastFetchedAtRef.current >= MIN_BURST_MS) {
        void loadFeed({ silent: true });
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refreshLive(false);
      }
    };

    const handleWindowFocus = () => {
      refreshLive(false);
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      refreshLive(event.persisted);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleWindowFocus);
    window.addEventListener("pageshow", handlePageShow);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadFeed({ silent: true });
      }
    }, POLL_INTERVAL_MS);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("pageshow", handlePageShow);
      window.clearInterval(intervalId);
    };
  }, [isActive, loadFeed]);

  async function handleCrawlNow() {
    setCrawlingAll(true);
    try {
      const res = await api.crawlAllSources();
      notify(
        "success",
        `已抓取 ${res.crawledCount} 個來源，新增 ${res.totalNewItems} 則資訊`
      );
      setPage(1);
      await loadFeed();
      onDataMutated();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "手動更新失敗");
    } finally {
      setCrawlingAll(false);
    }
  }

  async function handleGenerate(item: FeedItem) {
    setGeneratingId(item.id);
    try {
      const src = sources.find((s) => s.id === item.source_id);
      const targetChannelId =
        item.channel_id ||
        src?.channel_id ||
        inferDefaultChannelIdForSource(src?.category, channels);
      const res = await api.generatePostFromFeed(item.id, {
        channelId: targetChannelId,
        includeSourceUrl: Boolean(item.affiliate_url),
      });
      const metaBits: string[] = [];
      if (res.articleEnriched) metaBits.push("已讀取原文");
      if (res.fileSearchUsed) metaBits.push("Gemini 語料庫");
      notify(
        "success",
        metaBits.length > 0
          ? `已由 Gemini 生成帖文（${metaBits.join(" · ")}）`
          : "已由 Gemini 生成帖文"
      );
      onOpenPostComposer(res.draft);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setGeneratingId(null);
    }
  }

  async function handleDeleteItem(item: FeedItem) {
    setDeletingIds((prev) => ({ ...prev, [item.id]: true }));
    // Invalidate any in-flight GET /api/feed so it cannot resurrect this deleted item
    fetchSeqRef.current++;
    hiddenIdsRef.current.add(item.id);
    try {
      const res = await api.deleteFeedItem(item.id);
      const removedIds = new Set<string>([item.id, ...(res.deletedIds ?? [])]);
      for (const id of removedIds) {
        hiddenIdsRef.current.add(id);
      }

      const removedFromMain = itemsRef.current.filter((it) => removedIds.has(it.id)).length;
      const remainingMainCount = itemsRef.current.length - removedFromMain;

      setItems((prev) => prev.filter((it) => !removedIds.has(it.id)));

      if (removedFromMain > 0) {
        const nextTotal = Math.max(0, totalRef.current - removedFromMain);
        const nextTotalPages = Math.max(1, Math.ceil(nextTotal / pageSize));
        setTotal(nextTotal);
        if (pageRef.current > nextTotalPages) {
          setLoading(true);
          setPage(nextTotalPages);
        } else if (remainingMainCount <= 0 && nextTotal > 0) {
          setLoading(true);
          void loadFeed();
        }
      }

      if (item.in_approval_queue === 1) {
        onDataMutated();
      }
    } catch (err) {
      hiddenIdsRef.current.delete(item.id);
      notify("error", err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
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
        const res = await api.getArchivedFeed({
          scope: "feed",
          search: archivedSearch.trim() || undefined,
          limit: 40,
        });
        if (!cancelled) setArchivedItems(res.items);
      } catch (err) {
        if (!cancelled) {
          notify("error", err instanceof Error ? err.message : "載入可還原資訊失敗");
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

  async function handleRestoreFeedItem(id: string, regenerateAfter: boolean) {
    try {
      const res = await api.restoreFeedItem(id);
      for (const rid of res.restoredIds) {
        hiddenIdsRef.current.delete(rid);
      }
      setArchivedItems((prev) => prev.filter((it) => !res.restoredIds.includes(it.id)));
      void loadFeed({ silent: true });
      if (regenerateAfter) {
        setRestoreOpen(false);
        await handleGenerate(res.item);
      } else {
        notify("success", "已還原該資訊至清單");
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "還原資訊失敗");
    }
  }

  function renderFeedItemRow(item: FeedItem) {
    const isGenerating = generatingId === item.id;
    const isDeleting = Boolean(deletingIds[item.id]);
    const displayTime = item.published_at || item.fetched_at;
    const timeTooltip = item.published_at
      ? `發佈時間：${formatVancouverTime(item.published_at)}｜抓取時間：${formatVancouverTime(item.fetched_at)}`
      : `抓取時間：${formatVancouverTime(item.fetched_at)}`;

    return (
      <article
        key={item.id}
        className="flex items-start gap-2.5 px-3 py-2 hover:bg-slate-50/70"
      >
        {item.image_url && (
          <div className="h-14 w-20 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 sm:h-15 sm:w-24">
            <img
              src={item.image_url}
              alt=""
              loading="lazy"
              className="h-full w-full object-cover"
              onError={(e) => {
                (e.currentTarget.parentElement as HTMLElement).style.display = "none";
              }}
            />
          </div>
        )}

        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            <span className="max-w-full truncate rounded bg-slate-100 px-1.5 py-0.5 font-medium leading-none text-slate-700">
              {item.source_name ?? "未知來源"}
            </span>
            {item.in_approval_queue === 1 && (
              <span
                className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 font-medium leading-none text-indigo-700"
                title="此資訊已自動生成草稿並於「審批」分頁等待審閱"
              >
                待審批
              </span>
            )}
            {item.price_text && (
              <span className="max-w-full truncate rounded bg-orange-50 px-1.5 py-0.5 font-medium leading-none text-orange-700">
                {item.price_text}
              </span>
            )}
            <span
              className="ml-auto shrink-0 whitespace-nowrap font-mono text-[10px] text-slate-400"
              title={timeTooltip}
            >
              {formatVancouverTime(displayTime)}
            </span>
          </div>

          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <h3 className="text-[13px] sm:text-sm font-semibold leading-snug text-slate-900">
                <a
                  href={item.affiliate_url || item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-indigo-700 hover:underline break-words [overflow-wrap:anywhere]"
                >
                  {item.title}
                </a>
              </h3>

              {item.summary && (
                <p className="line-clamp-1 text-xs leading-snug text-slate-500">{item.summary}</p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1 pt-0.5">
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => void handleGenerate(item)}
                title="生成帖文"
                aria-label="生成帖文"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50"
              >
                {isGenerating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
              </button>

              <button
                type="button"
                disabled={isDeleting}
                onClick={() => void handleDeleteItem(item)}
                title="刪除"
                aria-label="刪除資訊"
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

  return (
    <div className="space-y-4">
      {/* Mobile-friendly Search & Collapsible Filter Toolbar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2 lg:space-y-0 lg:flex lg:items-center lg:gap-2">
        <div className="flex items-center gap-1.5 sm:gap-2 lg:flex-1">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="搜尋標題、摘要或優惠..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setMobileFiltersOpen((v) => !v)}
            title="篩選來源與進階設定"
            aria-label="篩選來源與進階設定"
            aria-expanded={mobileFiltersOpen}
            className={`relative inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition ${
              mobileFiltersOpen || sourceId
                ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <Filter className="h-4 w-4" />
            {sourceId && (
              <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-indigo-600 ring-2 ring-white" />
            )}
          </button>

          <button
            type="button"
            disabled={crawlingAll}
            onClick={handleCrawlNow}
            title="立即手動抓取"
            aria-label="立即手動抓取"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${crawlingAll || syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => {
              setArchivedSearch("");
              setRestoreOpen(true);
            }}
            title="還原已發佈或已刪除的資訊"
            aria-label="還原已發佈或已刪除的資訊"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50/80 text-amber-700 hover:bg-amber-100"
          >
            <History className="h-4 w-4" />
          </button>
        </div>

        <div
          className={`${
            mobileFiltersOpen ? "flex" : "hidden"
          } lg:flex flex-wrap items-center gap-2 pt-1 lg:pt-0 border-t border-slate-100 lg:border-0`}
        >
          <select
            aria-label="篩選資料來源"
            value={sourceId}
            onChange={(e) => {
              setSourceId(e.target.value);
              setPage(1);
            }}
            className="min-w-0 flex-1 truncate lg:flex-none lg:max-w-[190px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="">全部來源</option>
            {feedSources.map((src) => (
              <option key={src.id} value={src.id}>
                {src.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={crawlingAll}
            onClick={handleCrawlNow}
            title="立即手動抓取"
            aria-label="立即手動抓取"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${crawlingAll || syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => {
              setArchivedSearch("");
              setRestoreOpen(true);
            }}
            title="還原已發佈或已刪除的資訊（重新生成帖文）"
            aria-label="還原已發佈或已刪除的資訊"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50/80 text-amber-700 hover:bg-amber-100"
          >
            <History className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={openStyleModal}
            title="設定資訊帖文生成風格清單"
            aria-label="設定資訊帖文生成風格清單"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => setApprovalSettingsOpen(true)}
            title={
              approvalSettings.enabled
                ? `審批自動生成設定（已啟用 · 白名單 ${approvalSettings.sourceIds.length} 個來源 · 今日 ${todayApprovalGeneratedCount}/${approvalSettings.dailyLimit}）`
                : "審批自動生成設定（未啟用）"
            }
            aria-label="審批自動生成設定"
            className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Bot className="h-4 w-4" />
            {approvalSettings.enabled && (
              <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-white" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onOpenPostComposer(null)}
            title="手動撰寫新帖文"
            aria-label="手動撰寫新帖文"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main Today Feed List */}
      {loading ? (
        <div className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white py-14 text-xs text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-slate-400" />
          載入中...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
          <p className="text-sm font-medium text-slate-700">今日尚未有未發佈的新資訊</p>
          <button
            type="button"
            onClick={handleCrawlNow}
            disabled={crawlingAll}
            title="立即手動抓取"
            aria-label="立即手動抓取"
            className="mt-3 inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${crawlingAll ? "animate-spin" : ""}`} />
          </button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="divide-y divide-slate-100">
            {items.map((item) => renderFeedItemRow(item))}
          </div>

          {/* Pagination & Page Size Footer */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-t border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
            <div className="flex items-center justify-between sm:justify-start gap-2">
              <span>共 {total} 則</span>
              <select
                aria-label="每頁顯示筆數"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:outline-none"
              >
                {PAGE_SIZE_OPTIONS.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz} 則 / 頁
                  </option>
                ))}
              </select>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-center sm:justify-end gap-1 overflow-x-auto">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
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
                      onClick={() => setPage(num)}
                      className={`h-7 min-w-7 rounded-lg px-2 text-xs font-medium transition ${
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
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  title="下一頁"
                  aria-label="下一頁"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Dedicated Feed Style Settings Modal (Rules List Only + Feed Past-Posts Toggle) */}
      {styleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4">
          <div className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 shrink-0 text-indigo-600" />
                <h3 className="truncate text-sm sm:text-base font-bold text-slate-900">
                  資訊帖文風格設定
                </h3>
              </div>
              <button
                type="button"
                disabled={savingStyle}
                onClick={() => setStyleModalOpen(false)}
                title="關閉"
                aria-label="關閉"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-3">
              {/* Always-on Gemini File Search Corpus Status & Manual Sync */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/50 px-3 py-2 text-xs">
                <div className="min-w-0 space-y-0.5">
                  <div className="font-semibold text-slate-800">
                    Gemini File Search 過往帖文語料庫
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {geminiFileSearch.indexedPostCount > 0 ? (
                      <>
                        已索引 <span className="font-semibold text-indigo-700">{geminiFileSearch.indexedPostCount}</span> 篇歷史帖文
                        {geminiFileSearch.syncedAt
                          ? ` · 更新於 ${formatVancouverTime(geminiFileSearch.syncedAt)}`
                          : ""}
                      </>
                    ) : (
                      "尚未同步（首次生成資訊帖文時會自動建立語料庫）"
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={syncingFileSearch}
                  onClick={() => void handleSyncFileSearchCorpus()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingFileSearch ? "animate-spin" : ""}`} />
                  {syncingFileSearch ? "同步中..." : "立即同步"}
                </button>
              </div>

              {/* Dedicated Feed Writing Rules List */}
              <div className="min-w-0 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-800">
                    資訊帖文生成風格清單 ({rulesDraft.length})
                  </label>
                </div>

                <form onSubmit={handleAddFeedRule} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newRuleText}
                    onChange={(e) => setNewRuleText(e.target.value)}
                    placeholder="新增資訊風格規則（例：金額統一標示 CAD、避免誇張標題）..."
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
                      尚未加入資訊專屬風格規則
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
                                    handleSaveEditedFeedRule(idx);
                                  } else if (e.key === "Escape") {
                                    setEditingRuleIdx(null);
                                  }
                                }}
                                className="min-w-0 flex-1 rounded-lg border border-slate-400 px-2 py-1 text-base sm:text-xs focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => handleSaveEditedFeedRule(idx)}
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
                                  onClick={() => handleDeleteFeedRule(idx)}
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

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-5">
              <button
                type="button"
                disabled={savingStyle}
                onClick={() => setStyleModalOpen(false)}
                title="取消"
                aria-label="取消"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={savingStyle}
                onClick={() => void handleSaveStyleSettings()}
                title="儲存資訊風格設定"
                aria-label="儲存資訊風格設定"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingStyle ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <ApprovalSettingsModal
        open={approvalSettingsOpen}
        sources={sources}
        geminiModel={geminiModel}
        settings={approvalSettings}
        todayGeneratedCount={todayApprovalGeneratedCount}
        onClose={() => setApprovalSettingsOpen(false)}
        onSaved={onApprovalSettingsSaved}
        notify={notify}
      />

      <RestoreArchivedModal
        open={restoreOpen}
        title="還原今日資訊（已發佈／已刪除）"
        emptyText="今日沒有已發佈或已刪除的資訊項目"
        loading={loadingArchived}
        search={archivedSearch}
        onSearchChange={setArchivedSearch}
        onClose={() => setRestoreOpen(false)}
        items={archivedItems.map((it) => ({
          id: it.id,
          title: it.title,
          subtitle: it.summary || null,
          sourceLabel: it.source_name ?? null,
          status: it.status === "published" ? "published" : "deleted",
          timestamp: it.deleted_at || it.published_at || it.fetched_at,
          url: it.affiliate_url || it.url,
        }))}
        onRestoreOnly={(id) => handleRestoreFeedItem(id, false)}
        onRestoreAndRegenerate={(id) => handleRestoreFeedItem(id, true)}
      />
    </div>
  );
});

function getVisiblePageNumbers(current: number, total: number): Array<number | "..."> {
  if (total <= 5) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: Array<number | "..."> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("...");
  for (let i = start; i <= end; i++) pages.push(i);
  if (end < total - 1) pages.push("...");
  pages.push(total);
  return pages;
}
