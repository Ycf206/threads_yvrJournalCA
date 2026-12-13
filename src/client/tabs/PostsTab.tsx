import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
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
import type { AnalyticsSummary, Channel, Post } from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";

const PAGE_SIZE_OPTIONS = [10, 20, 30, 50];

interface PostsTabProps {
  channels: Channel[];
  onOpenComposer: () => void;
  refreshSignal: number;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function PostsTab({
  channels,
  onOpenComposer,
  refreshSignal,
  notify,
}: PostsTabProps) {
  const [posts, setPosts] = useState<Post[]>([]);
  const [total, setTotal] = useState(0);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);

  // Filters & Pagination
  const [channelId, setChannelId] = useState<string>("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Delete state
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteDialogPost, setDeleteDialogPost] = useState<Post | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [postsRes, analyticsRes] = await Promise.all([
        api.getPosts({
          channelId: channelId || undefined,
          search: search.trim() || undefined,
          limit: pageSize,
          offset: (page - 1) * pageSize,
        }),
        api.getAnalytics(),
      ]);
      setPosts(postsRes.posts);
      setTotal(postsRes.total);
      setAnalytics(analyticsRes);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "載入帖文與數據失敗");
    } finally {
      setLoading(false);
    }
  }, [channelId, search, page, pageSize, notify]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadAll();
    }, 120);
    return () => clearTimeout(timer);
  }, [loadAll, refreshSignal]);

  async function handleSyncAnalytics() {
    setSyncing(true);
    setSyncWarnings([]);
    try {
      const res = await api.syncAnalytics();
      if (res.errors.length > 0) {
        setSyncWarnings(res.errors);
        notify(
          "info",
          `同步完成（匯入 ${res.importedPosts} 篇、更新 ${res.syncedPosts} 篇），但有 ${res.errors.length} 項 API 提醒`
        );
      } else {
        notify(
          "success",
          `已同步 Threads 帳號：匯入 ${res.importedPosts} 篇帖文、更新 ${res.syncedPosts} 篇數據`
        );
      }
      setPage(1);
      await loadAll();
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
      await loadAll();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除帖文失敗");
    } finally {
      setBusyId(null);
    }
  }

  const acct = analytics?.account;
  const totals = analytics?.totals;
  const maxChannelViews = Math.max(
    1,
    ...(analytics?.byChannel.map((c) => c.views || c.post_count) ?? [1])
  );
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-5">
      {/* Account & Post Analytics Overview */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-indigo-50 p-2 text-indigo-600">
              <BarChart3 className="h-4 w-4" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">Threads 帳號與帖文數據分析</h2>
              {acct?.syncedAt && (
                <span className="text-[11px] text-slate-400">
                  同步於 {formatVancouverTime(acct.syncedAt)}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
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

        {/* Sync warnings if Threads API reported missing permissions or errors */}
        {syncWarnings.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
            <p className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              Threads Insights 同步提醒（請確認 Token 已授權 threads_basic 與 threads_manage_insights）：
            </p>
            {syncWarnings.slice(0, 3).map((w, i) => (
              <p key={i} className="font-mono text-[11px] text-amber-800 break-all">
                • {w}
              </p>
            ))}
          </div>
        )}

        {/* Account-Level Insights KPIs (30-Day Account Metrics + Followers) */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">帳號數據分析（近 30 天）</span>
            <span className="text-[11px] text-slate-400">
              已同步帖文 {totals?.publishedPosts ?? 0} 篇 · 帖文累計瀏覽{" "}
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
              label="帳號瀏覽量"
              value={(acct?.views || totals?.views || 0).toLocaleString()}
            />
            <KpiCard
              icon={<Heart className="h-4 w-4 text-rose-500" />}
              label="總讚好"
              value={(acct?.likes || totals?.likes || 0).toLocaleString()}
            />
            <KpiCard
              icon={<MessageCircle className="h-4 w-4 text-sky-600" />}
              label="總回覆"
              value={(acct?.replies || totals?.replies || 0).toLocaleString()}
            />
            <KpiCard
              icon={<Repeat2 className="h-4 w-4 text-violet-600" />}
              label="轉發與引用"
              value={(
                (acct?.reposts || 0) + (acct?.quotes || 0) ||
                (totals?.reposts || 0) + (totals?.quotes || 0)
              ).toLocaleString()}
            />
            <KpiCard
              icon={<TrendingUp className="h-4 w-4 text-emerald-600" />}
              label="互動率"
              value={`${acct?.views ? acct.engagementRate : totals?.engagementRate ?? 0}%`}
            />
          </div>
        </div>

        {/* Channel Breakdown & Daily Trend Chart */}
        {analytics && (analytics.byChannel.length > 0 || analytics.snapshots.length > 0) && (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
              <h3 className="text-xs font-semibold text-slate-700">各分台表現</h3>
              {analytics.byChannel.length === 0 ? (
                <p className="mt-2 text-xs text-slate-400">尚未有已分類帖文數據</p>
              ) : (
                <div className="mt-2.5 space-y-2">
                  {analytics.byChannel.map((row) => {
                    const metric = row.views > 0 ? row.views : row.post_count;
                    const widthPct = Math.max(6, Math.round((metric / maxChannelViews) * 100));
                    return (
                      <div key={row.channel_id ?? "none"} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-800">
                            {row.channel_name}
                            <span className="ml-1 text-[11px] text-slate-400">
                              ({row.post_count})
                            </span>
                          </span>
                          <span className="font-mono text-[11px] text-slate-600">
                            👁 {row.views.toLocaleString()} · ❤️ {row.likes} · 💬 {row.replies}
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

            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
              <h3 className="text-xs font-semibold text-slate-700">帳號瀏覽趨勢（每日快照）</h3>
              {analytics.snapshots.length === 0 ? (
                <p className="mt-2 text-xs text-slate-400">點擊右上角同步按鈕即可載入帳號數據</p>
              ) : (
                <div className="mt-2 flex h-28 items-end gap-1.5 pt-3">
                  {(() => {
                    const maxSnapViews = Math.max(
                      1,
                      ...analytics.snapshots.map((s) => s.views)
                    );
                    return analytics.snapshots.slice(-14).map((snap) => {
                      const heightPct = Math.max(8, Math.round((snap.views / maxSnapViews) * 100));
                      return (
                        <div
                          key={snap.snapshot_date}
                          className="flex h-full flex-1 flex-col items-center justify-end"
                        >
                          <div
                            className="w-full max-w-6 rounded-t bg-indigo-500 transition hover:bg-indigo-600"
                            style={{ height: `${heightPct}%` }}
                            title={`${snap.snapshot_date}: 瀏覽 ${snap.views} / 讚好 ${snap.likes} / 追蹤 ${snap.followers_count}`}
                          />
                          <span className="mt-1 text-[9px] text-slate-400">
                            {snap.snapshot_date.slice(5)}
                          </span>
                        </div>
                      );
                    });
                  })()}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Account Published Posts History */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">
            帳號過往帖文 ({total})
          </h3>

          <div className="flex flex-wrap items-center gap-2">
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
            <div className="relative w-48 sm:w-56">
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

        {loading ? (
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
                          className="h-20 w-20 shrink-0 rounded-lg border border-slate-200 object-cover"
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

            {/* Pagination */}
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
