import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  FileDown,
  Heart,
  Info,
  Loader2,
  MessageCircle,
  Pencil,
  Plus,
  RefreshCw,
  Repeat2,
  RotateCcw,
  Save,
  Search,
  X,
} from "lucide-react";
import {
  THREADS_SYNC_LIMIT_OPTIONS,
  type Channel,
  type Post,
} from "../../shared/types";
import { api } from "../api";
import { PostsPdfExportModal } from "../components/PostsPdfExportModal";
import { formatVancouverTime, scrollToListTop } from "../utils";

const PAGE_SIZE_OPTIONS = [10, 20, 30, 50];

type PostSortKey = "newest" | "oldest" | "views" | "likes" | "engagement";

interface PostsTabProps {
  channels: Channel[];
  defaultSyncLimit: number;
  refreshSignal: number;
  onOpenComposer: () => void;
  onPostUpdated?: () => void;
  onRestoreSourceForPost?: (post: Post) => Promise<void>;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

function detectChannelIdFromContent(content: string, channels: Channel[]): string | null {
  const match = content.trimStart().match(/^【([^】]{1,20})】/);
  if (!match?.[1]) return null;
  const label = match[1].trim();
  const exact = channels.find((c) => c.name === label);
  if (exact) return exact.id;
  const partial = channels.find((c) => label.includes(c.name) || c.name.includes(label));
  return partial?.id ?? null;
}

function normalizeSyncLimit(val: number | undefined): number {
  if (val && THREADS_SYNC_LIMIT_OPTIONS.includes(val)) return val;
  return 50;
}

export function PostsTab({
  channels,
  defaultSyncLimit,
  refreshSignal,
  onOpenComposer,
  onPostUpdated,
  onRestoreSourceForPost,
  notify,
}: PostsTabProps) {
  const [posts, setPosts] = useState<Post[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  // Filters, sorting & pagination
  const [search, setSearch] = useState("");
  const [channelId, setChannelId] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [sortBy, setSortBy] = useState<PostSortKey>("newest");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [syncLimit, setSyncLimit] = useState<number>(() => normalizeSyncLimit(defaultSyncLimit));
  const [editingPost, setEditingPost] = useState<Post | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editChannelId, setEditChannelId] = useState<string>("");
  const [editTopicTag, setEditTopicTag] = useState("");
  const [showEditInfo, setShowEditInfo] = useState(false);
  const [copiedEditContent, setCopiedEditContent] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [restoringPostId, setRestoringPostId] = useState<string | null>(null);
  const [exportPdfOpen, setExportPdfOpen] = useState(false);
  const fetchSeqRef = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollPrevPostsRef = useRef<Post[] | null>(null);

  useEffect(() => {
    if (
      !loading &&
      pendingScrollPrevPostsRef.current !== null &&
      posts !== pendingScrollPrevPostsRef.current
    ) {
      pendingScrollPrevPostsRef.current = null;
      scrollToListTop(listRef.current);
    }
  }, [posts, loading]);

  function handlePageChange(nextPage: number) {
    pendingScrollPrevPostsRef.current = posts;
    scrollToListTop(listRef.current);
    setPage(nextPage);
  }

  const exportInitialFilter = useMemo(
    () => ({ channelId, search, fromDate, toDate, sortBy }),
    [channelId, search, fromDate, toDate, sortBy]
  );

  useEffect(() => {
    if (defaultSyncLimit) setSyncLimit(normalizeSyncLimit(defaultSyncLimit));
  }, [defaultSyncLimit]);

  const loadPosts = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    let clampingPage = false;
    try {
      const res = await api.getPosts({
        channelId: channelId || undefined,
        search: search.trim() || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        sort: sortBy,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      if (seq !== fetchSeqRef.current) return;
      const maxValidPage = Math.max(1, Math.ceil(res.total / pageSize));
      if (res.posts.length === 0 && res.total > 0 && page > maxValidPage) {
        clampingPage = true;
        setTotal(res.total);
        setPage(maxValidPage);
        return;
      }
      setPosts(res.posts);
      setTotal(res.total);
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      notify("error", err instanceof Error ? err.message : "載入帳號帖文失敗");
    } finally {
      if (!clampingPage && seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [channelId, search, fromDate, toDate, sortBy, page, pageSize, notify]);

  useEffect(() => {
    if (!search.trim()) {
      void loadPosts();
      return;
    }
    const timer = setTimeout(() => {
      void loadPosts();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadPosts, refreshSignal, search]);

  async function handleSync(overrideLimit?: number) {
    const targetLimit = normalizeSyncLimit(overrideLimit ?? syncLimit);
    setSyncing(true);
    try {
      const res = await api.syncAnalytics({ limit: targetLimit });
      if (res.cooldown) {
        notify(
          "info",
          `剛剛已同步，請於 ${res.cooldownRemainingSeconds ?? 10} 秒後再試`
        );
        return;
      }

      let totalSyncedMetrics = res.syncedPosts;
      const allErrors = [...res.errors];
      let nextOffset = res.nextMetricsOffset ?? res.syncedPosts;
      let hasMore = Boolean(res.hasMoreMetrics);

      // For 50 / 100 post syncs, automatically chain lightweight per-post metrics batches
      // so ALL newest targetLimit posts get fresh likes/views/replies without hitting Worker subrequest limits
      let batchCount = 0;
      while (hasMore && nextOffset < targetLimit && batchCount < 6) {
        batchCount++;
        const remaining = targetLimit - nextOffset;
        const batch = await api.syncPostMetrics({
          offset: nextOffset,
          limit: Math.min(25, remaining),
        });
        totalSyncedMetrics += batch.syncedPosts;
        if (batch.errors.length > 0) {
          allErrors.push(...batch.errors);
        }
        if (batch.processedPosts === 0) break;
        nextOffset = batch.nextOffset;
        hasMore = batch.hasMore;
      }

      const deletedNote =
        typeof res.deletedPosts === "number" && res.deletedPosts > 0
          ? `、移除 ${res.deletedPosts} 篇已刪除帖文`
          : "";
      if (allErrors.length > 0) {
        notify(
          "info",
          `同步完成（更新 ${res.importedPosts} 篇${deletedNote}、同步 ${totalSyncedMetrics} 篇數據），有 ${allErrors.length} 項提醒`
        );
      } else {
        notify(
          "success",
          `已同步 Threads（最新 ${targetLimit} 篇）：更新 ${res.importedPosts} 篇${deletedNote}、同步 ${totalSyncedMetrics} 篇數據`
        );
      }
      setPage(1);
      await loadPosts();
      onPostUpdated?.();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "同步 Threads 帖文失敗");
    } finally {
      setSyncing(false);
    }
  }

  function openEditModal(post: Post) {
    const detected = detectChannelIdFromContent(post.content, channels);
    setEditingPost(post);
    setEditContent(post.content);
    setEditChannelId(detected ?? post.channel_id ?? "");
    setEditTopicTag(post.topic_tag ?? "");
    setShowEditInfo(false);
  }

  function closeEditModal() {
    setEditingPost(null);
    setShowEditInfo(false);
  }

  function handleEditChannelChange(nextChannelId: string) {
    setEditChannelId(nextChannelId);
    const chosen = channels.find((c) => c.id === nextChannelId);
    if (!chosen) return;
    setEditContent((prev) => {
      const trimmed = prev.trimStart();
      if (/^【[^】]{1,20}】/.test(trimmed)) {
        return trimmed.replace(/^【[^】]{1,20}】\s*/, `【${chosen.name}】`);
      }
      return `【${chosen.name}】${trimmed}`;
    });
  }

  function handleEditContentChange(nextContent: string) {
    setEditContent(nextContent);
    const detected = detectChannelIdFromContent(nextContent, channels);
    if (detected) {
      setEditChannelId(detected);
    }
  }

  async function handleSavePostEdit() {
    if (!editingPost) return;
    const trimmed = editContent.trim();
    if (!trimmed) {
      notify("error", "帖文內容不能為空");
      return;
    }
    setSavingEdit(true);
    try {
      const res = await api.updatePost(editingPost.id, {
        content: trimmed,
        channel_id: editChannelId || null,
        topic_tag: editTopicTag.trim() || null,
      });
      setPosts((prev) => prev.map((p) => (p.id === res.post.id ? res.post : p)));
      notify("success", "已更新帖文內容與分台記錄");
      closeEditModal();
      onPostUpdated?.();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "儲存帖文記錄失敗");
    } finally {
      setSavingEdit(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageNumbers = getVisiblePageNumbers(page, totalPages);

  const editWindowInfo = (() => {
    if (!editingPost) return { canEditOnThreads: false, minutesRemaining: 0 };
    const ts = Date.parse(editingPost.published_at || editingPost.created_at);
    if (!Number.isFinite(ts)) return { canEditOnThreads: false, minutesRemaining: 0 };
    const elapsedMin = (Date.now() - ts) / 60_000;
    const remaining = Math.ceil(15 - elapsedMin);
    return {
      canEditOnThreads: elapsedMin >= 0 && elapsedMin <= 15,
      minutesRemaining: Math.max(1, remaining),
    };
  })();

  return (
    <div className="space-y-4">
      {/* Search, Filter, Sort & Sync Toolbar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2 lg:space-y-0 lg:flex lg:items-center lg:gap-2">
        <div className="flex items-center gap-2 lg:flex-1">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="搜尋過往帖文內容或主題標籤..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setExportPdfOpen(true)}
            title="匯出帖文為單一 PDF（全部／篩選／排序）"
            aria-label="匯出帖文為單一 PDF"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
          >
            <FileDown className="h-4 w-4" />
          </button>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync()}
            title="同步 Threads 過往帖文與最新數據"
            aria-label="同步過往帖文"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={onOpenComposer}
            title="手動撰寫新帖文"
            aria-label="手動撰寫新帖文"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap sm:items-center sm:gap-2">
          {/* Channel Filter */}
          <select
            aria-label="篩選分台"
            value={channelId}
            onChange={(e) => {
              setChannelId(e.target.value);
              setPage(1);
            }}
            className="w-full min-w-0 sm:w-auto rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="">全部分台</option>
            {channels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name}
              </option>
            ))}
            <option value="__none__">未分類</option>
          </select>

          {/* Sort */}
          <div className="flex w-full min-w-0 sm:w-auto sm:inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5">
            <ArrowUpDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <select
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as PostSortKey);
                setPage(1);
              }}
              className="min-w-0 flex-1 sm:flex-none bg-transparent text-xs text-slate-700 focus:outline-none"
            >
              <option value="newest">最新發佈</option>
              <option value="oldest">最舊發佈</option>
              <option value="views">瀏覽量高至低</option>
              <option value="likes">讚好高至低</option>
              <option value="engagement">互動最高</option>
            </select>
          </div>

          {/* Date Range Filter */}
          <div className="col-span-2 grid grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)_auto] sm:inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs">
            <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <input
              type="date"
              aria-label="起始日期"
              title="起始日期"
              value={fromDate}
              max={toDate || undefined}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
              className="w-full min-w-0 bg-transparent text-[11px] text-slate-700 focus:outline-none"
            />
            <span className="text-center text-slate-400">–</span>
            <input
              type="date"
              aria-label="結束日期"
              title="結束日期"
              value={toDate}
              min={fromDate || undefined}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
              className="w-full min-w-0 bg-transparent text-[11px] text-slate-700 focus:outline-none"
            />
            {fromDate || toDate ? (
              <button
                type="button"
                onClick={() => {
                  setFromDate("");
                  setToDate("");
                  setPage(1);
                }}
                title="清除日期篩選"
                aria-label="清除日期篩選"
                className="inline-flex h-4 w-4 items-center justify-center rounded text-slate-400 hover:bg-slate-200 hover:text-slate-700"
              >
                <X className="h-3 w-3" />
              </button>
            ) : (
              <span className="w-0 sm:hidden" />
            )}
          </div>

          {/* Sync Count Selector */}
          <div
            className="col-span-2 sm:col-span-1 flex sm:inline-flex items-center justify-between sm:justify-start gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 sm:px-2 py-1.5 text-xs"
            title="每次同步從 Threads 取得的過往帖文篇數"
          >
            <span className="text-[11px] text-slate-500">同步篇數</span>
            <select
              aria-label="同步篇數"
              disabled={syncing}
              value={syncLimit}
              onChange={(e) => {
                const next = Number(e.target.value);
                setSyncLimit(next);
                void handleSync(next);
              }}
              className="bg-transparent font-medium text-slate-800 focus:outline-none"
            >
              {THREADS_SYNC_LIMIT_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n} 篇
                </option>
              ))}
            </select>
          </div>

          {/* Desktop Action Icon Buttons */}
          <button
            type="button"
            onClick={() => setExportPdfOpen(true)}
            title="匯出帖文為單一 PDF（全部／篩選／排序）"
            aria-label="匯出帖文為單一 PDF"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
          >
            <FileDown className="h-4 w-4" />
          </button>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync()}
            title="同步 Threads 過往帖文與最新數據"
            aria-label="同步過往帖文"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={onOpenComposer}
            title="手動撰寫新帖文"
            aria-label="手動撰寫新帖文"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Posts List */}
      {loading ? (
        <div className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white py-14 text-xs text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-slate-400" />
          載入帖文中...
        </div>
      ) : posts.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center space-y-3">
          <p className="text-sm font-medium text-slate-700">
            {search || channelId || fromDate || toDate
              ? "找不到符合篩選條件的帖文"
              : "尚未載入帳號過往帖文，請點擊同步匯入"}
          </p>
          {!search && !channelId && !fromDate && !toDate && (
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSync()}
              title="立即同步 Threads 帖文"
              aria-label="立即同步 Threads 帖文"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
            </button>
          )}
        </div>
      ) : (
        <div
          ref={listRef}
          className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
        >
          <div className="divide-y divide-slate-100">
            {posts.map((post) => (
              <article
                key={post.id}
                className="p-3.5 transition hover:bg-slate-50/60 space-y-2"
              >
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {post.channel_name && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[11px] font-medium text-white"
                      style={{ backgroundColor: post.channel_color || "#6366f1" }}
                    >
                      {post.channel_name}
                    </span>
                  )}
                  {post.topic_tag && (
                    <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] text-indigo-700">
                      {post.topic_tag}
                    </span>
                  )}
                  <span className="ml-auto font-mono text-[11px] text-slate-400">
                    {formatVancouverTime(post.published_at || post.created_at)}
                  </span>
                </div>

                <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                  <p className="flex-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">
                    {post.content}
                  </p>
                  {post.image_url && (
                    <img
                      src={post.image_url}
                      alt=""
                      loading="lazy"
                      className="h-36 w-full sm:h-20 sm:w-20 shrink-0 rounded-lg border border-slate-200 object-cover"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = "none";
                      }}
                    />
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                  <div
                    className="flex flex-wrap items-center gap-3 text-xs text-slate-600 font-mono"
                    title={
                      post.metrics_synced_at
                        ? `數據更新於 ${formatVancouverTime(post.metrics_synced_at)}`
                        : "尚未同步單篇數據"
                    }
                  >
                    <span className="inline-flex items-center gap-1" title="瀏覽量">
                      <Eye className="h-3.5 w-3.5 text-slate-400" /> {post.views.toLocaleString()}
                    </span>
                    <span className="inline-flex items-center gap-1" title="讚好">
                      <Heart className="h-3.5 w-3.5 text-rose-400" /> {post.likes.toLocaleString()}
                    </span>
                    <span className="inline-flex items-center gap-1" title="回覆">
                      <MessageCircle className="h-3.5 w-3.5 text-sky-500" />{" "}
                      {post.replies.toLocaleString()}
                    </span>
                    <span className="inline-flex items-center gap-1" title="轉發與引用">
                      <Repeat2 className="h-3.5 w-3.5 text-violet-500" />{" "}
                      {(post.reposts + post.quotes).toLocaleString()}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {onRestoreSourceForPost && (post.feed_item_id || post.source_url) && (
                      <button
                        type="button"
                        disabled={restoringPostId === post.id}
                        onClick={async () => {
                          setRestoringPostId(post.id);
                          try {
                            await onRestoreSourceForPost(post);
                          } finally {
                            setRestoringPostId(null);
                          }
                        }}
                        title="還原原始來源並重新生成帖文"
                        aria-label="還原原始來源並重新生成帖文"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 text-[11px] font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                      >
                        {restoringPostId === post.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3 w-3" />
                        )}
                        <span className="hidden sm:inline">還原重寫</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditModal(post)}
                      title="編輯帖文與分台記錄"
                      aria-label="編輯帖文與分台記錄"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    {post.threads_permalink && (
                      <a
                        href={post.threads_permalink}
                        target="_blank"
                        rel="noreferrer"
                        title="開啟 Threads 原帖"
                        aria-label="開啟 Threads 原帖"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-indigo-600 hover:bg-indigo-50"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>

          {/* Pagination & Page Size Footer */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-t border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
            <div className="flex items-center justify-between sm:justify-start gap-2">
              <span>共 {total} 篇</span>
              <select
                aria-label="每頁顯示篇數"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:outline-none"
              >
                {PAGE_SIZE_OPTIONS.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz} 篇 / 頁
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
                      onClick={() => handlePageChange(num)}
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
                  onClick={() => handlePageChange(Math.min(totalPages, page + 1))}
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

      {/* Edit Local Post Record Modal */}
      {editingPost && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4">
          <div className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
              <div className="flex items-center gap-2">
                <Pencil className="h-4 w-4 text-slate-700" />
                <h3 className="text-sm sm:text-base font-bold text-slate-900">編輯帖文記錄</h3>
                <button
                  type="button"
                  onClick={() => setShowEditInfo((v) => !v)}
                  title={showEditInfo ? "隱藏編輯說明" : "查看編輯說明"}
                  aria-label={showEditInfo ? "隱藏編輯說明" : "查看編輯說明"}
                  aria-expanded={showEditInfo}
                  className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition ${
                    showEditInfo
                      ? editWindowInfo.canEditOnThreads
                        ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                        : "border-indigo-300 bg-indigo-50 text-indigo-700"
                      : editWindowInfo.canEditOnThreads
                        ? "border-emerald-200 bg-emerald-50/70 text-emerald-700 hover:bg-emerald-100"
                        : "border-slate-200 bg-white text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                  }`}
                >
                  <Info className="h-3.5 w-3.5" />
                </button>
              </div>
              <button
                type="button"
                disabled={savingEdit}
                onClick={closeEditModal}
                title="關閉"
                aria-label="關閉"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-3.5">
              {showEditInfo &&
                (editWindowInfo.canEditOnThreads ? (
                  <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 p-3 text-xs text-emerald-900">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    <p className="leading-relaxed">
                      此帖文尚在 Threads <strong>15 分鐘原帖編輯時限內</strong>（約剩{" "}
                      {editWindowInfo.minutesRemaining} 分鐘）。因 Meta Threads API
                      不支援直接修改已發佈帖文，請於 Threads 修改原文以保留互動數據，並於此同步儲存系統記錄與「數據分析」分台統計（分台會自動跟隨帖文開頭的{" "}
                      <span className="font-mono font-medium text-emerald-950">【XX台】</span>）。
                    </p>
                  </div>
                ) : (
                  <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                    <p className="leading-relaxed">
                      Meta Threads API 不提供編輯已發佈帖文介面（Threads 原生僅限發佈後 15
                      分鐘內編輯）。於此處修改會同步更新系統記錄與「數據分析」分台統計，且分台會自動跟隨帖文開頭的{" "}
                      <span className="font-mono font-medium text-slate-800">【XX台】</span>。
                    </p>
                  </div>
                ))}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">分台</label>
                  <select
                    value={editChannelId}
                    onChange={(e) => handleEditChannelChange(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">未分類</option>
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">主題標籤</label>
                  <input
                    type="text"
                    value={editTopicTag}
                    onChange={(e) => setEditTopicTag(e.target.value)}
                    placeholder="例如：加拿大加拿大加拿大"
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-700">帖文內容</label>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`font-mono text-xs ${
                        editContent.trim().length > 500 ? "font-semibold text-amber-600" : "text-slate-400"
                      }`}
                    >
                      {editContent.trim().length} / 500
                    </span>
                    <button
                      type="button"
                      disabled={!editContent.trim()}
                      onClick={async () => {
                        const clean = editContent.trim();
                        if (!clean) return;
                        try {
                          await navigator.clipboard.writeText(clean);
                          setCopiedEditContent(true);
                          window.setTimeout(() => setCopiedEditContent(false), 1500);
                          notify("success", "已複製帖文內容");
                        } catch {
                          notify("error", "複製失敗");
                        }
                      }}
                      title={copiedEditContent ? "已複製帖文內容" : "複製帖文內容"}
                      aria-label="複製帖文內容"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 hover:bg-slate-100 hover:text-indigo-600 disabled:opacity-35"
                    >
                      {copiedEditContent ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
                <textarea
                  rows={7}
                  value={editContent}
                  onChange={(e) => handleEditContentChange(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base sm:text-sm leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-5">
              <button
                type="button"
                disabled={savingEdit}
                onClick={closeEditModal}
                title="取消"
                aria-label="取消"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={savingEdit || !editContent.trim()}
                onClick={() => void handleSavePostEdit()}
                title="儲存變更"
                aria-label="儲存變更"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingEdit ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <PostsPdfExportModal
        open={exportPdfOpen}
        channels={channels}
        initialFilter={exportInitialFilter}
        onClose={() => setExportPdfOpen(false)}
        onHistorySynced={() => {
          void loadPosts();
          onPostUpdated?.();
        }}
        notify={notify}
      />
    </div>
  );
}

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
