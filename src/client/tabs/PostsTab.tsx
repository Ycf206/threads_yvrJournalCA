import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  Heart,
  Loader2,
  MessageCircle,
  Plus,
  RefreshCw,
  Repeat2,
  Search,
  Trash2,
  TrendingUp,
  Users,
} from "lucide-react";
import {
  THREADS_SYNC_LIMIT_OPTIONS,
  type AnalyticsSummary,
  type Channel,
  type Post,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";

const PAGE_SIZE_OPTIONS = [10, 20, 30, 50];

type ChartMetricKey = "views" | "followers_count" | "likes" | "replies" | "reposts_quotes";

const CHART_METRICS: ReadonlyArray<{
  key: ChartMetricKey;
  label: string;
  color: string;
  bgClass: string;
}> = [
  { key: "views", label: "瀏覽量", color: "#4f46e5", bgClass: "bg-indigo-600 text-white border-indigo-600" },
  { key: "followers_count", label: "追蹤人數", color: "#d97706", bgClass: "bg-amber-600 text-white border-amber-600" },
  { key: "likes", label: "讚好", color: "#e11d48", bgClass: "bg-rose-600 text-white border-rose-600" },
  { key: "replies", label: "回覆", color: "#0284c7", bgClass: "bg-sky-600 text-white border-sky-600" },
  { key: "reposts_quotes", label: "轉發與引用", color: "#7c3aed", bgClass: "bg-violet-600 text-white border-violet-600" },
];

function getVancouverDateOffset(daysBack: number): string {
  const todayStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Vancouver",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [y, m, d] = todayStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - daysBack, 12, 0, 0)).toISOString().slice(0, 10);
}

interface PostsTabProps {
  channels: Channel[];
  defaultSyncLimit: number;
  onOpenComposer: () => void;
  refreshSignal: number;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function PostsTab({
  channels,
  defaultSyncLimit,
  onOpenComposer,
  refreshSignal,
  notify,
}: PostsTabProps) {
  const [posts, setPosts] = useState<Post[]>([]);
  const [total, setTotal] = useState(0);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [loadingPosts, setLoadingPosts] = useState(true);
  const [loadingAnalytics, setLoadingAnalytics] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);

  // Custom date range (default: last 30 days)
  const [fromDate, setFromDate] = useState<string>(() => getVancouverDateOffset(29));
  const [toDate, setToDate] = useState<string>(() => getVancouverDateOffset(0));
  const [activePreset, setActivePreset] = useState<number | null>(30);

  // Sync fetch count option
  const [syncLimit, setSyncLimit] = useState<number>(defaultSyncLimit || 50);

  // Multi-line chart active metrics
  const [activeMetrics, setActiveMetrics] = useState<ChartMetricKey[]>([
    "views",
    "likes",
    "replies",
    "reposts_quotes",
  ]);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  // Posts filters & pagination
  const [channelId, setChannelId] = useState<string>("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Delete state
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteDialogPost, setDeleteDialogPost] = useState<Post | null>(null);

  useEffect(() => {
    if (defaultSyncLimit) setSyncLimit(defaultSyncLimit);
  }, [defaultSyncLimit]);

  const loadAnalytics = useCallback(async () => {
    setLoadingAnalytics(true);
    try {
      const res = await api.getAnalytics({ from: fromDate, to: toDate, live: true });
      setAnalytics(res);
      if (res.errors && res.errors.length > 0) {
        setSyncWarnings(res.errors);
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "載入帳號數據失敗");
    } finally {
      setLoadingAnalytics(false);
    }
  }, [fromDate, toDate, notify]);

  const loadPosts = useCallback(async () => {
    setLoadingPosts(true);
    try {
      const postsRes = await api.getPosts({
        channelId: channelId || undefined,
        search: search.trim() || undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      setPosts(postsRes.posts);
      setTotal(postsRes.total);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "載入帖文失敗");
    } finally {
      setLoadingPosts(false);
    }
  }, [channelId, search, page, pageSize, notify]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics, refreshSignal]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadPosts();
    }, 120);
    return () => clearTimeout(timer);
  }, [loadPosts, refreshSignal]);

  function applyPresetDays(days: number) {
    setActivePreset(days);
    setFromDate(getVancouverDateOffset(days - 1));
    setToDate(getVancouverDateOffset(0));
  }

  function toggleChartMetric(key: ChartMetricKey) {
    setActiveMetrics((prev) => {
      if (prev.includes(key)) {
        if (prev.length === 1) return prev; // Keep at least one line visible
        return prev.filter((k) => k !== key);
      }
      return [...prev, key];
    });
  }

  async function handleSyncAnalytics(overrideLimit?: number) {
    const targetLimit = overrideLimit ?? syncLimit;
    setSyncing(true);
    setSyncWarnings([]);
    try {
      const res = await api.syncAnalytics(targetLimit);
      if (res.errors.length > 0) {
        setSyncWarnings(res.errors);
        notify(
          "info",
          `同步完成（匯入 ${res.importedPosts} 篇、更新 ${res.syncedPosts} 篇），但有 ${res.errors.length} 項提醒`
        );
      } else {
        notify(
          "success",
          `已同步 Threads（上限 ${targetLimit} 篇）：匯入 ${res.importedPosts} 篇、更新 ${res.syncedPosts} 篇數據`
        );
      }
      setPage(1);
      await Promise.all([loadAnalytics(), loadPosts()]);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "同步 Threads 數據失敗");
    } finally {
      setSyncing(false);
    }
  }

  async function confirmDelete(deleteFromThreads: boolean) {
    if (!deleteDialogPost) return;
    const target = deleteDialogPost;
    setBusyId(target.id);
    setDeleteDialogPost(null);
    try {
      const res = await api.deletePost(target.id, deleteFromThreads);
      notify(
        "info",
        res.deletedRemote ? "已從本系統與 Threads 帳號同步刪除" : "已從系統移除記錄"
      );
      await Promise.all([loadAnalytics(), loadPosts()]);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除帖文失敗");
    } finally {
      setBusyId(null);
    }
  }

  const acct = analytics?.account;
  const totals = analytics?.totals;
  const snapshots = analytics?.snapshots ?? [];
  const maxChannelViews = Math.max(
    1,
    ...(analytics?.byChannel.map((c) => c.views || c.post_count) ?? [1])
  );
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Account & Post Analytics Overview */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 shadow-xs space-y-4">
        {/* Top Row: Title + Date Range Controls + Sync & Compose Icon Buttons */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2">
            <div className="rounded-xl bg-indigo-50 p-2 text-indigo-600 shrink-0">
              <BarChart3 className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-slate-900">
                Threads 帳號與帖文數據分析
              </h2>
              {acct?.syncedAt && (
                <span className="text-[11px] text-slate-400">
                  更新於 {formatVancouverTime(acct.syncedAt)}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {/* Quick Range Presets */}
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              {[7, 14, 30].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => applyPresetDays(d)}
                  className={`rounded-lg px-2 py-1 font-medium transition ${
                    activePreset === d
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {d} 天
                </button>
              ))}
            </div>

            {/* Custom Date Range Inputs */}
            <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1 text-xs">
              <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <input
                type="date"
                aria-label="起始日期"
                value={fromDate}
                max={toDate}
                onChange={(e) => {
                  if (e.target.value) {
                    setActivePreset(null);
                    setFromDate(e.target.value);
                  }
                }}
                className="bg-transparent text-[11px] text-slate-700 focus:outline-none"
              />
              <span className="text-slate-400">–</span>
              <input
                type="date"
                aria-label="結束日期"
                value={toDate}
                min={fromDate}
                max={getVancouverDateOffset(0)}
                onChange={(e) => {
                  if (e.target.value) {
                    setActivePreset(null);
                    setToDate(e.target.value);
                  }
                }}
                className="bg-transparent text-[11px] text-slate-700 focus:outline-none"
              />
            </div>

            {/* Action Icon Buttons */}
            <div className="flex items-center gap-1.5 ml-auto sm:ml-0">
              <button
                type="button"
                disabled={syncing}
                onClick={() => void handleSyncAnalytics()}
                title="同步 Threads 帳號過往帖文與數據"
                aria-label="同步 Threads 數據"
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
              </button>
              <button
                type="button"
                onClick={onOpenComposer}
                title="手動撰寫新帖文"
                aria-label="手動撰寫新帖文"
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Sync warnings */}
        {syncWarnings.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
            <p className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              Threads Insights API 提醒：
            </p>
            {syncWarnings.slice(0, 3).map((w, i) => (
              <p key={i} className="font-mono text-[11px] text-amber-800 break-all">
                • {w}
              </p>
            ))}
          </div>
        )}

        {/* Account-Level Insights KPIs for Selected Date Range */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
            <span className="font-semibold text-slate-700">
              帳號數據（{fromDate} 至 {toDate} · {analytics?.range.days ?? 30} 天）
              {loadingAnalytics && (
                <Loader2 className="ml-1.5 inline h-3 w-3 animate-spin text-slate-400" />
              )}
            </span>
            <span className="text-[11px] text-slate-400">
              已同步帖文 {totals?.publishedPosts ?? 0} 篇 · 累計帖文瀏覽{" "}
              {(totals?.views ?? 0).toLocaleString()}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            <KpiCard
              icon={<Users className="h-4 w-4 text-amber-600" />}
              label="追蹤人數"
              value={(acct?.followersCount ?? 0).toLocaleString()}
            />
            <KpiCard
              icon={<Eye className="h-4 w-4 text-indigo-600" />}
              label="區間瀏覽量"
              value={(acct?.views ?? 0).toLocaleString()}
            />
            <KpiCard
              icon={<Heart className="h-4 w-4 text-rose-500" />}
              label="區間讚好"
              value={(acct?.likes ?? 0).toLocaleString()}
            />
            <KpiCard
              icon={<MessageCircle className="h-4 w-4 text-sky-600" />}
              label="區間回覆"
              value={(acct?.replies ?? 0).toLocaleString()}
            />
            <KpiCard
              icon={<Repeat2 className="h-4 w-4 text-violet-600" />}
              label="轉發與引用"
              value={((acct?.reposts ?? 0) + (acct?.quotes ?? 0)).toLocaleString()}
            />
            <KpiCard
              icon={<TrendingUp className="h-4 w-4 text-emerald-600" />}
              label="互動率"
              value={`${acct?.engagementRate ?? 0}%`}
            />
          </div>
        </div>

        {/* Interactive Multi-Metric Line Chart (折線圖) + Channel Breakdown */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* Multi-Line Trend Chart (8 cols) */}
          <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 lg:col-span-8 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-700">每日數據趨勢（折線圖）</h3>
              <div className="flex flex-wrap items-center gap-1">
                {CHART_METRICS.map((m) => {
                  const active = activeMetrics.includes(m.key);
                  return (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => toggleChartMetric(m.key)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
                        active
                          ? m.bgClass
                          : "border-slate-200 bg-white text-slate-500 hover:bg-slate-100"
                      }`}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: active ? "#ffffff" : m.color }}
                      />
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {snapshots.length === 0 ? (
              <div className="flex h-44 items-center justify-center text-xs text-slate-400">
                點擊右上角同步按鈕以載入每日趨勢數據
              </div>
            ) : (
              <MultiMetricLineChart
                snapshots={snapshots}
                activeMetrics={activeMetrics}
                hoveredIdx={hoveredIdx}
                onHoverIdx={setHoveredIdx}
              />
            )}
          </div>

          {/* Channel Breakdown (4 cols) */}
          <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 lg:col-span-4">
            <h3 className="text-xs font-semibold text-slate-700">各分台表現</h3>
            {!analytics || analytics.byChannel.length === 0 ? (
              <p className="mt-3 text-xs text-slate-400">尚未有已分類帖文數據</p>
            ) : (
              <div className="mt-2.5 space-y-2.5">
                {analytics.byChannel.map((row) => {
                  const metric = row.views > 0 ? row.views : row.post_count;
                  const widthPct = Math.max(6, Math.round((metric / maxChannelViews) * 100));
                  return (
                    <div key={row.channel_id ?? "none"} className="space-y-1">
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className="truncate font-medium text-slate-800">
                          {row.channel_name}
                          <span className="ml-1 text-[11px] text-slate-400">
                            ({row.post_count})
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-slate-600">
                          👁 {row.views.toLocaleString()} · ❤️ {row.likes}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${widthPct}%`, backgroundColor: row.channel_color }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Account Published Posts History with Fetch Count Option */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 shadow-xs space-y-3.5">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              帳號過往帖文 ({total})
            </h3>
            <div
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1 text-[11px]"
              title="每次同步從 Threads 取得的過往帖文數量"
            >
              <span className="text-slate-500">同步取得</span>
              <select
                aria-label="取得帖文數量"
                disabled={syncing}
                value={syncLimit}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setSyncLimit(next);
                  void handleSyncAnalytics(next);
                }}
                className="bg-transparent font-semibold text-slate-800 focus:outline-none"
              >
                {THREADS_SYNC_LIMIT_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n} 篇
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <select
              aria-label="篩選分台"
              value={channelId}
              onChange={(e) => {
                setChannelId(e.target.value);
                setPage(1);
              }}
              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:outline-none"
            >
              <option value="">全部分台</option>
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.name}
                </option>
              ))}
            </select>
            <div className="relative min-w-0 flex-1 sm:w-52">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="搜尋帖文內容..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
              />
            </div>
          </div>
        </div>

        {loadingPosts ? (
          <div className="flex items-center justify-center py-12 text-xs text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 載入帖文中...
          </div>
        ) : posts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-12 text-center space-y-3">
            <p className="text-xs text-slate-500">尚未載入帳號帖文，請點擊同步以匯入 Threads 過往帖文</p>
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncAnalytics()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
              立即同步 Threads 帳號
            </button>
          </div>
        ) : (
          <>
            <div className="space-y-2.5">
              {posts.map((post) => {
                const isBusy = busyId === post.id;
                return (
                  <div
                    key={post.id}
                    className="rounded-xl border border-slate-200 bg-white p-3.5 transition hover:border-slate-300"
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

                    <div className="mt-2 flex flex-col gap-3 sm:flex-row">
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

                    <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 font-mono">
                        <span className="inline-flex items-center gap-1" title="瀏覽量">
                          <Eye className="h-3.5 w-3.5 text-slate-400" /> {post.views.toLocaleString()}
                        </span>
                        <span className="inline-flex items-center gap-1" title="讚好">
                          <Heart className="h-3.5 w-3.5 text-rose-400" /> {post.likes}
                        </span>
                        <span className="inline-flex items-center gap-1" title="回覆">
                          <MessageCircle className="h-3.5 w-3.5 text-sky-500" /> {post.replies}
                        </span>
                        <span className="inline-flex items-center gap-1" title="轉發與引用">
                          <Repeat2 className="h-3.5 w-3.5 text-violet-500" />{" "}
                          {post.reposts + post.quotes}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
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
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setDeleteDialogPost(post)}
                          title="刪除帖文"
                          aria-label="刪除帖文"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500">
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
                    {sz} 篇 / 頁
                  </option>
                ))}
              </select>

              {totalPages > 1 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    title="上一頁"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="font-mono text-xs">
                    {page} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    title="下一頁"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Delete confirmation modal */}
      {deleteDialogPost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <h3 className="text-base font-semibold text-slate-900">刪除帖文</h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              可選擇僅移除本系統記錄，或同時呼叫 Threads API 刪除線上原帖（每日上限 100 次）。
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteDialogPost(null)}
                className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void confirmDelete(false)}
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
              >
                僅移本機記錄
              </button>
              {deleteDialogPost.threads_post_id && (
                <button
                  type="button"
                  onClick={() => void confirmDelete(true)}
                  className="rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-700"
                >
                  同時從 Threads 刪除
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function getMetricValue(
  snap: AnalyticsSummary["snapshots"][number],
  key: ChartMetricKey
): number {
  if (key === "reposts_quotes") return snap.reposts + snap.quotes;
  return snap[key];
}

function MultiMetricLineChart({
  snapshots,
  activeMetrics,
  hoveredIdx,
  onHoverIdx,
}: {
  snapshots: AnalyticsSummary["snapshots"];
  activeMetrics: ChartMetricKey[];
  hoveredIdx: number | null;
  onHoverIdx: (idx: number | null) => void;
}) {
  const width = 640;
  const height = 190;
  const padL = 42;
  const padR = 16;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const singleMetric = activeMetrics.length === 1;
  const activeDefs = CHART_METRICS.filter((m) => activeMetrics.includes(m.key));

  // Per-series max (so different scales like views vs likes are each clearly visible on multi-line mode)
  const seriesMax = new Map<ChartMetricKey, number>();
  for (const m of activeDefs) {
    const maxVal = Math.max(1, ...snapshots.map((s) => getMetricValue(s, m.key)));
    seriesMax.set(m.key, maxVal);
  }

  const xAt = (idx: number) =>
    snapshots.length <= 1
      ? padL + plotW / 2
      : padL + (idx / (snapshots.length - 1)) * plotW;

  const yAt = (val: number, maxVal: number) =>
    padT + plotH - (Math.min(val, maxVal) / maxVal) * plotH;

  const singleMax = singleMetric ? seriesMax.get(activeDefs[0].key) ?? 1 : 100;
  const focusIdx = hoveredIdx !== null && snapshots[hoveredIdx] ? hoveredIdx : snapshots.length - 1;
  const focusSnap = snapshots[focusIdx];

  // Pick up to 6 readable X-axis labels
  const labelStep = Math.max(1, Math.ceil(snapshots.length / 6));

  return (
    <div className="space-y-2">
      {/* Exact numeric readout bar for hovered / latest day */}
      {focusSnap && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-white px-2.5 py-1.5 text-[11px] border border-slate-200/80">
          <span className="font-mono font-semibold text-slate-700">{focusSnap.snapshot_date}</span>
          {activeDefs.map((m) => (
            <span key={m.key} className="inline-flex items-center gap-1 font-mono text-slate-700">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: m.color }} />
              <span className="text-slate-500">{m.label}</span>
              <strong>{getMetricValue(focusSnap, m.key).toLocaleString()}</strong>
            </span>
          ))}
          {!singleMetric && (
            <span className="ml-auto text-[10px] text-slate-400">各指標獨立比例</span>
          )}
        </div>
      )}

      <div className="relative w-full">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-44 sm:h-48 w-full overflow-visible select-none"
          onMouseLeave={() => onHoverIdx(null)}
        >
          {/* Horizontal gridlines */}
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
            const y = padT + plotH * (1 - ratio);
            const labelText = singleMetric
              ? Math.round(singleMax * ratio).toLocaleString()
              : `${Math.round(ratio * 100)}%`;
            return (
              <g key={ratio}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke="#e2e8f0"
                  strokeDasharray="3 3"
                  strokeWidth="1"
                />
                <text
                  x={padL - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="9"
                  fill="#94a3b8"
                  fontFamily="ui-monospace, monospace"
                >
                  {labelText}
                </text>
              </g>
            );
          })}

          {/* Vertical hover guide */}
          {focusSnap && (
            <line
              x1={xAt(focusIdx)}
              y1={padT}
              x2={xAt(focusIdx)}
              y2={padT + plotH}
              stroke="#cbd5e1"
              strokeWidth="1"
            />
          )}

          {/* Metric Polylines & Points */}
          {activeDefs.map((m) => {
            const maxVal = seriesMax.get(m.key) ?? 1;
            const points = snapshots
              .map((s, idx) => `${xAt(idx).toFixed(1)},${yAt(getMetricValue(s, m.key), maxVal).toFixed(1)}`)
              .join(" ");
            return (
              <g key={m.key}>
                {snapshots.length > 1 && (
                  <polyline
                    fill="none"
                    stroke={m.color}
                    strokeWidth="2"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={points}
                  />
                )}
                {snapshots.map((s, idx) => {
                  const cx = xAt(idx);
                  const cy = yAt(getMetricValue(s, m.key), maxVal);
                  const isFocus = idx === focusIdx;
                  return (
                    <circle
                      key={s.snapshot_date}
                      cx={cx}
                      cy={cy}
                      r={isFocus ? 4 : snapshots.length <= 14 ? 2.5 : 1.5}
                      fill={isFocus ? m.color : "#ffffff"}
                      stroke={m.color}
                      strokeWidth="2"
                    />
                  );
                })}
              </g>
            );
          })}

          {/* X-axis date labels */}
          {snapshots.map((s, idx) => {
            if (idx % labelStep !== 0 && idx !== snapshots.length - 1) return null;
            return (
              <text
                key={s.snapshot_date}
                x={xAt(idx)}
                y={height - 6}
                textAnchor="middle"
                fontSize="9"
                fill="#94a3b8"
                fontFamily="ui-monospace, monospace"
              >
                {s.snapshot_date.slice(5)}
              </text>
            );
          })}

          {/* Interactive hit zones for hover & mobile tap */}
          {snapshots.map((s, idx) => {
            const bandW = snapshots.length <= 1 ? plotW : plotW / snapshots.length;
            const xStart = Math.max(padL, xAt(idx) - bandW / 2);
            return (
              <rect
                key={`hit-${s.snapshot_date}`}
                x={xStart}
                y={padT}
                width={bandW}
                height={plotH}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => onHoverIdx(idx)}
                onClick={() => onHoverIdx(idx)}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function KpiCard({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-slate-500">{label}</span>
        {icon}
      </div>
      <p className="mt-1.5 text-lg font-bold tracking-tight text-slate-900">{value}</p>
    </div>
  );
}
