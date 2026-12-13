import { useEffect, useState, useCallback } from "react";
import {
  Calendar,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  FEED_RETENTION_OPTIONS,
  POST_TONE_OPTIONS,
  type Channel,
  type DataSource,
  type FeedItem,
  type PostComposeDraft,
  type PostTone,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";

const PAGE_SIZE_OPTIONS = [10, 20, 30, 50];

interface FeedTabProps {
  channels: Channel[];
  sources: DataSource[];
  defaultTone: PostTone;
  retentionDays: number;
  refreshSignal: number;
  onOpenPostComposer: (draft: PostComposeDraft) => void;
  onDataMutated: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function FeedTab({
  channels,
  sources,
  defaultTone,
  retentionDays,
  refreshSignal,
  onOpenPostComposer,
  onDataMutated,
  notify,
}: FeedTabProps) {
  const [items, setItems] = useState<FeedItem[]>([]);
  const [futureItems, setFutureItems] = useState<FeedItem[]>([]);
  const [ongoingEvents, setOngoingEvents] = useState<FeedItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [crawlingAll, setCrawlingAll] = useState(false);

  // Collapsible Future (top) & Ongoing Events (bottom) sections — hidden by default
  const [showFuture, setShowFuture] = useState(false);
  const [showOngoing, setShowOngoing] = useState(false);

  // Filters & Pagination
  const [channelId, setChannelId] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [search, setSearch] = useState("");
  const [selectedTone, setSelectedTone] = useState<PostTone>(defaultTone);
  const [daysFilter, setDaysFilter] = useState<number>(retentionDays >= 3 ? 3 : 1);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedTone(defaultTone);
  }, [defaultTone]);

  useEffect(() => {
    setDaysFilter(retentionDays >= 3 ? 3 : 1);
  }, [retentionDays]);

  const loadFeed = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getFeed({
        channelId: channelId || undefined,
        sourceId: sourceId || undefined,
        search: search.trim() || undefined,
        retentionDays: daysFilter,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      setItems(res.items);
      setFutureItems(res.futureItems ?? []);
      setOngoingEvents(res.ongoingEvents ?? []);
      setTotal(res.total);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "載入資訊失敗");
    } finally {
      setLoading(false);
    }
  }, [channelId, sourceId, search, daysFilter, page, pageSize, notify]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadFeed();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadFeed, refreshSignal]);

  async function handleRetentionChange(nextDays: number) {
    setDaysFilter(nextDays);
    setPage(1);
    try {
      await api.updateSettings({ feedRetentionDays: nextDays });
      onDataMutated();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新保留天數失敗");
    }
  }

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
      const targetChannelId = item.channel_id || channelId || channels[0]?.id || null;
      const res = await api.generatePostFromFeed(item.id, {
        channelId: targetChannelId,
        tone: selectedTone,
        includeSourceUrl: Boolean(item.affiliate_url),
      });
      notify("success", "已由 Gemini 生成帖文");
      onOpenPostComposer(res.draft);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setGeneratingId(null);
    }
  }

  async function handleChangeChannel(item: FeedItem, nextChannelId: string) {
    try {
      await api.updateFeedItem(item.id, { channel_id: nextChannelId || null });
      const ch = channels.find((c) => c.id === nextChannelId);
      const patchList = (list: FeedItem[]) =>
        list.map((it) =>
          it.id === item.id
            ? {
                ...it,
                channel_id: nextChannelId || null,
                channel_name: ch?.name ?? null,
                channel_icon: ch?.icon ?? null,
                channel_color: ch?.color ?? null,
              }
            : it
        );
      setItems(patchList);
      setFutureItems(patchList);
      setOngoingEvents(patchList);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新分台失敗");
    }
  }

  async function handleDeleteItem(item: FeedItem, bucket: "main" | "future" | "ongoing") {
    setDeletingId(item.id);
    try {
      await api.deleteFeedItem(item.id);
      if (bucket === "main") {
        setItems((prev) => prev.filter((it) => it.id !== item.id));
        setTotal((t) => Math.max(0, t - 1));
      } else if (bucket === "future") {
        setFutureItems((prev) => prev.filter((it) => it.id !== item.id));
      } else {
        setOngoingEvents((prev) => prev.filter((it) => it.id !== item.id));
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setDeletingId(null);
    }
  }

  function renderFeedItemRow(item: FeedItem, bucket: "main" | "future" | "ongoing") {
    const isGenerating = generatingId === item.id;
    const isDeleting = deletingId === item.id;
    const displayTime = item.published_at || item.fetched_at;
    const timeTooltip = item.published_at
      ? `發佈時間：${formatVancouverTime(item.published_at)}｜抓取時間：${formatVancouverTime(item.fetched_at)}`
      : `抓取時間：${formatVancouverTime(item.fetched_at)}`;
    const cleanedBadge =
      item.is_event && item.price_text
        ? item.price_text.replace(/^免費(?:\s*·\s*)?/, "").trim() || null
        : item.price_text;

    return (
      <article
        key={item.id}
        className="flex flex-col gap-3 p-3.5 transition hover:bg-slate-50/70 sm:flex-row sm:items-start"
      >
        {item.image_url && (
          <div className="h-36 w-full shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100 sm:h-20 sm:w-28">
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

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
              {item.source_name ?? "未知來源"}
            </span>
            {cleanedBadge && (
              <span className="rounded-md bg-orange-50 px-2 py-0.5 font-medium text-orange-700">
                {cleanedBadge}
              </span>
            )}
            <span
              className="ml-auto font-mono text-[11px] text-slate-400"
              title={timeTooltip}
            >
              {formatVancouverTime(displayTime)}
            </span>
          </div>

          <h3 className="text-sm font-semibold leading-snug text-slate-900">
            <a
              href={item.affiliate_url || item.url}
              target="_blank"
              rel="noreferrer"
              className="hover:text-indigo-700 hover:underline break-words"
            >
              {item.title}
            </a>
          </h3>

          {item.summary && (
            <p className="line-clamp-2 text-xs leading-relaxed text-slate-600">{item.summary}</p>
          )}

          <div className="flex items-center gap-2 pt-1">
            <select
              aria-label="指定分台"
              value={item.channel_id ?? ""}
              onChange={(e) => void handleChangeChannel(item, e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 hover:border-slate-300 focus:outline-none"
            >
              <option value="">分台</option>
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.name}
                </option>
              ))}
            </select>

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
              onClick={() => void handleDeleteItem(item, bucket)}
              title="刪除"
              aria-label="刪除資訊"
              className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
            >
              {isDeleting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      </article>
    );
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageNumbers = getVisiblePageNumbers(page, totalPages);

  return (
    <div className="space-y-4">
      {/* Mobile-friendly Search & Filter Toolbar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2 lg:space-y-0 lg:flex lg:items-center lg:gap-2">
        {/* Row 1 on mobile: Channel dropdown (LEFT of search) + Search + Manual Crawl icon */}
        <div className="flex items-center gap-2 lg:flex-1">
          <select
            aria-label="篩選分台"
            value={channelId}
            onChange={(e) => {
              setChannelId(e.target.value);
              setPage(1);
            }}
            className="w-24 sm:w-28 shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="">全部分台</option>
            {channels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name}
              </option>
            ))}
          </select>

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
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-2 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={crawlingAll}
            onClick={handleCrawlNow}
            title="立即手動抓取"
            aria-label="立即手動抓取"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${crawlingAll ? "animate-spin" : ""}`} />
          </button>
        </div>

        {/* Row 2 on mobile / inline on desktop: Source + Retention (1d / 3d) + Tone + Desktop Crawl Icon */}
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="篩選資料來源"
            value={sourceId}
            onChange={(e) => {
              setSourceId(e.target.value);
              setPage(1);
            }}
            className="min-w-0 flex-1 lg:flex-none lg:max-w-[175px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="">全部來源</option>
            {sources.map((src) => (
              <option key={src.id} value={src.id}>
                {src.name}
              </option>
            ))}
          </select>

          <div
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5 shrink-0"
            title="顯示及保留天數（依溫哥華當日計算）"
          >
            <Calendar className="h-3.5 w-3.5 text-slate-500 shrink-0" />
            <select
              aria-label="保留天數"
              value={daysFilter}
              onChange={(e) => void handleRetentionChange(Number(e.target.value))}
              className="bg-transparent text-xs font-medium text-slate-700 focus:outline-none"
            >
              {FEED_RETENTION_OPTIONS.map((opt) => (
                <option key={opt.days} value={opt.days}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div
            className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50/70 px-2 py-1.5 shrink-0"
            title="Gemini 生成語氣"
          >
            <Sparkles className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
            <select
              aria-label="生成語氣"
              value={selectedTone}
              onChange={(e) => setSelectedTone(e.target.value as PostTone)}
              className="bg-transparent text-xs font-medium text-indigo-900 focus:outline-none"
            >
              {POST_TONE_OPTIONS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            disabled={crawlingAll}
            onClick={handleCrawlNow}
            title="立即手動抓取"
            aria-label="立即手動抓取"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${crawlingAll ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Top Collapsible Section: 未來 (Future events & future-dated items, hidden by default, sorted newest-to-oldest) */}
      {!loading && (
        <div className="overflow-hidden rounded-2xl border border-indigo-200/80 bg-white shadow-xs">
          <button
            type="button"
            onClick={() => setShowFuture((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 bg-indigo-50/60 px-4 py-2.5 text-left transition hover:bg-indigo-50"
          >
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-indigo-950">
              <CalendarClock className="h-4 w-4 text-indigo-600" />
              未來
              <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                {futureItems.length}
              </span>
            </span>
            {showFuture ? (
              <ChevronDown className="h-4 w-4 text-indigo-500" />
            ) : (
              <ChevronRight className="h-4 w-4 text-indigo-500" />
            )}
          </button>
          {showFuture && (
            <div className="divide-y divide-slate-100 border-t border-indigo-100">
              {futureItems.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">目前沒有未來的活動或資訊</div>
              ) : (
                futureItems.map((item) => renderFeedItemRow(item, "future"))
              )}
            </div>
          )}
        </div>
      )}

      {/* Main Feed List */}
      {loading ? (
        <div className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white py-14 text-xs text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-slate-400" />
          載入中...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
          <p className="text-sm font-medium text-slate-700">目前沒有未發佈的新資訊</p>
          <button
            type="button"
            onClick={handleCrawlNow}
            disabled={crawlingAll}
            title="立即手動抓取"
            className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${crawlingAll ? "animate-spin" : ""}`} />
            立即抓取
          </button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="divide-y divide-slate-100">
            {items.map((item) => renderFeedItemRow(item, "main"))}
          </div>

          {/* Pagination & Page Size Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
            <div className="flex items-center gap-2">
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
              <div className="flex items-center gap-1">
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

      {/* Bottom Collapsible Section: 進行中 (Ongoing events ONLY, hidden by default; auto-deleted on end date) */}
      {!loading && (
        <div className="overflow-hidden rounded-2xl border border-emerald-200/80 bg-white shadow-xs">
          <button
            type="button"
            onClick={() => setShowOngoing((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 bg-emerald-50/60 px-4 py-2.5 text-left transition hover:bg-emerald-50"
          >
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-950">
              <Clock className="h-4 w-4 text-emerald-600" />
              進行中
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                {ongoingEvents.length}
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
              {ongoingEvents.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400">目前沒有進行中的活動</div>
              ) : (
                ongoingEvents.map((item) => renderFeedItemRow(item, "ongoing"))
              )}
            </div>
          )}
        </div>
      )}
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
