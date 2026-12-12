import { useCallback, useEffect, useState } from "react";
import {
  BarChart3,
  CheckCircle2,
  Edit3,
  ExternalLink,
  Eye,
  Heart,
  Loader2,
  MessageCircle,
  Plus,
  RefreshCw,
  Repeat2,
  Search,
  Send,
  Trash2,
  Users,
  XCircle,
} from "lucide-react";
import type { AnalyticsSummary, Channel, Post, PostStatus } from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime, POST_STATUS_META } from "../utils";

interface PostsTabProps {
  channels: Channel[];
  onOpenEditor: (post: Post | null) => void;
  refreshSignal: number;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function PostsTab({
  channels,
  onOpenEditor,
  refreshSignal,
  notify,
}: PostsTabProps) {
  const [posts, setPosts] = useState<Post[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [channelId, setChannelId] = useState<string>("");
  const [search, setSearch] = useState("");

  // Action states
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteDialogPost, setDeleteDialogPost] = useState<Post | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [postsRes, analyticsRes] = await Promise.all([
        api.getPosts({
          status: statusFilter || undefined,
          channelId: channelId || undefined,
          search: search.trim() || undefined,
        }),
        api.getAnalytics(),
      ]);
      setPosts(postsRes.posts);
      setAnalytics(analyticsRes);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "載入帖文與數據失敗");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, channelId, search, notify]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadAll();
    }, 120);
    return () => clearTimeout(timer);
  }, [loadAll, refreshSignal]);

  async function handleSyncAnalytics() {
    setSyncing(true);
    try {
      const res = await api.syncAnalytics();
      notify(
        "success",
        `已同步 Threads 數據分析（更新 ${res.syncedPosts} 篇帖文${res.accountSynced ? "與帳號概覽" : ""}）`
      );
      await loadAll();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "同步 Threads 數據失敗");
    } finally {
      setSyncing(false);
    }
  }

  async function handleQuickPublish(post: Post) {
    setBusyId(post.id);
    try {
      await api.approvePost(post.id, { publishNow: true });
      notify("success", "已審批並發佈至 Threads！");
      await loadAll();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "發佈失敗");
    } finally {
      setBusyId(null);
    }
  }

  async function handleQuickReject(post: Post) {
    setBusyId(post.id);
    try {
      await api.rejectPost(post.id, "從帖文管理頁退回");
      notify("info", "已退回帖文");
      await loadAll();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "操作失敗");
    } finally {
      setBusyId(null);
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
        res.deletedRemote ? "已從本系統與 Threads 帳號同步刪除該帖文" : "已從系統刪除該帖文記錄"
      );
      await loadAll();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除帖文失敗");
    } finally {
      setBusyId(null);
    }
  }

  const totals = analytics?.totals;
  const maxChannelViews = Math.max(
    1,
    ...(analytics?.byChannel.map((c) => c.views || c.post_count) ?? [1])
  );

  return (
    <div className="space-y-6">
      {/* Analytics Overview Section */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-indigo-50 p-2 text-indigo-600">
              <BarChart3 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">Threads 帖文數據分析</h2>
              <p className="text-xs text-slate-500">
                追蹤瀏覽量、讚好、回覆、轉發率及各分台表現（每日 Cron 自動同步，亦可手動即時同步）
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={syncing}
              onClick={handleSyncAnalytics}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "同步 Threads Insights 中..." : "同步 Threads 數據"}
            </button>
            <button
              type="button"
              onClick={() => onOpenEditor(null)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Plus className="h-4 w-4" />
              手動撰寫帖文
            </button>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <KpiCard
            icon={<Send className="h-4 w-4 text-emerald-600" />}
            label="已發佈帖文"
            value={totals?.publishedPosts ?? 0}
            sub={`待審批 ${totals?.pendingApproval ?? 0}`}
          />
          <KpiCard
            icon={<Eye className="h-4 w-4 text-indigo-600" />}
            label="總瀏覽量"
            value={(totals?.views ?? 0).toLocaleString()}
            sub="Views"
          />
          <KpiCard
            icon={<Heart className="h-4 w-4 text-rose-500" />}
            label="總讚好"
            value={(totals?.likes ?? 0).toLocaleString()}
            sub="Likes"
          />
          <KpiCard
            icon={<MessageCircle className="h-4 w-4 text-sky-600" />}
            label="總回覆"
            value={(totals?.replies ?? 0).toLocaleString()}
            sub="Replies"
          />
          <KpiCard
            icon={<Repeat2 className="h-4 w-4 text-violet-600" />}
            label="轉發與引用"
            value={((totals?.reposts ?? 0) + (totals?.quotes ?? 0)).toLocaleString()}
            sub={`互動率 ${totals?.engagementRate ?? 0}%`}
          />
          <KpiCard
            icon={<Users className="h-4 w-4 text-amber-600" />}
            label="帳號追蹤人數"
            value={(totals?.followersCount ?? 0).toLocaleString()}
            sub="Followers"
          />
        </div>

        {/* Channel Breakdown & Trend Chart */}
        {analytics && (analytics.byChannel.length > 0 || analytics.snapshots.length > 0) && (
          <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Channel Performance */}
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-4">
              <h3 className="text-xs font-semibold text-slate-700">各分台表現分析</h3>
              {analytics.byChannel.length === 0 ? (
                <p className="mt-3 text-xs text-slate-400">發佈帖文並同步數據後將顯示各分台表現</p>
              ) : (
                <div className="mt-3 space-y-2.5">
                  {analytics.byChannel.map((row) => {
                    const metric = row.views > 0 ? row.views : row.post_count;
                    const widthPct = Math.max(6, Math.round((metric / maxChannelViews) * 100));
                    return (
                      <div key={row.channel_id ?? "none"} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-800">
                            {row.channel_icon} {row.channel_name}
                            <span className="ml-1.5 text-[11px] text-slate-400">
                              ({row.post_count} 篇)
                            </span>
                          </span>
                          <span className="font-mono text-[11px] text-slate-600">
                            👁 {row.views.toLocaleString()} · ❤️ {row.likes} · 💬 {row.replies}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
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

            {/* Daily Snapshots Mini Bar Chart */}
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-4">
              <h3 className="text-xs font-semibold text-slate-700">近期帳號瀏覽趨勢（每日快照）</h3>
              {analytics.snapshots.length === 0 ? (
                <p className="mt-3 text-xs text-slate-400">
                  點擊「同步 Threads 數據」或待每日排程執行後將累積歷史趨勢圖。
                </p>
              ) : (
                <div className="mt-3 flex h-32 items-end gap-1.5 pt-4">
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
                          className="group relative flex flex-1 flex-col items-center justify-end h-full"
                        >
                          <div
                            className="w-full max-w-7 rounded-t-md bg-indigo-500 transition hover:bg-indigo-600"
                            style={{ height: `${heightPct}%` }}
                            title={`${snap.snapshot_date}: 瀏覽 ${snap.views}, 讚好 ${snap.likes}, 追蹤 ${snap.followers_count}`}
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

      {/* Posts Management Filters & List */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["", "全部帖文"],
                ["pending_approval", `待審批 (${totals?.pendingApproval ?? 0})`],
                ["draft", `草稿 (${totals?.drafts ?? 0})`],
                ["approved", "已審批"],
                ["published", `已發佈 (${totals?.publishedPosts ?? 0})`],
                ["failed", "失敗"],
                ["rejected", "已退回"],
              ] as Array<[string, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  statusFilter === key
                    ? "bg-slate-900 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <select
              value={channelId}
              onChange={(e) => setChannelId(e.target.value)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700"
            >
              <option value="">全部分台</option>
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.icon} {ch.name}
                </option>
              ))}
            </select>
            <div className="relative flex-1 sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜尋帖文內容..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
              />
            </div>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-12 text-sm text-slate-400">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" /> 載入帖文中...
          </div>
        ) : posts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-12 text-center text-xs text-slate-500">
            目前沒有符合條件的帖文。你可以到「資訊」分頁用 Gemini 一鍵生成，或點擊右上角「手動撰寫帖文」。
          </div>
        ) : (
          <div className="space-y-3">
            {posts.map((post) => {
              const statusMeta = POST_STATUS_META[post.status as PostStatus];
              const isBusy = busyId === post.id;

              return (
                <div
                  key={post.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 transition hover:border-slate-300"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusMeta.className}`}
                    >
                      {statusMeta.label}
                    </span>
                    {post.channel_name && (
                      <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-medium text-white"
                        style={{ backgroundColor: post.channel_color || "#6366f1" }}
                      >
                        {post.channel_icon} {post.channel_name}
                      </span>
                    )}
                    {post.style_name && (
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                        風格：{post.style_name}
                      </span>
                    )}
                    {post.topic_tag && (
                      <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] text-indigo-700">
                        #{post.topic_tag}
                      </span>
                    )}
                    <span className="ml-auto text-[11px] text-slate-400">
                      {post.published_at
                        ? `發佈於 ${formatVancouverTime(post.published_at)}`
                        : `更新於 ${formatVancouverTime(post.updated_at)}`}
                    </span>
                  </div>

                  <div className="mt-2.5 flex flex-col gap-3 sm:flex-row">
                    <p className="flex-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">
                      {post.content}
                    </p>
                    {post.image_url && (
                      <img
                        src={post.image_url}
                        alt=""
                        className="h-24 w-24 shrink-0 rounded-lg border border-slate-200 object-cover"
                      />
                    )}
                  </div>

                  {post.error_message && (
                    <p className="mt-2 rounded-lg bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
                      發佈錯誤：{post.error_message}
                    </p>
                  )}

                  {/* Footer bar: Metrics & Actions */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                    {post.status === "published" ? (
                      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 font-mono">
                        <span className="inline-flex items-center gap-1">
                          <Eye className="h-3.5 w-3.5 text-slate-400" /> {post.views.toLocaleString()}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Heart className="h-3.5 w-3.5 text-rose-400" /> {post.likes}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <MessageCircle className="h-3.5 w-3.5 text-sky-500" /> {post.replies}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Repeat2 className="h-3.5 w-3.5 text-violet-500" />{" "}
                          {post.reposts + post.quotes}
                        </span>
                        {post.threads_permalink && (
                          <a
                            href={post.threads_permalink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-sans font-medium text-indigo-600 hover:underline"
                          >
                            查看 Threads <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-400">
                        {post.content.length} / 500 字元
                        {post.approval_note ? ` · 備註：${post.approval_note}` : ""}
                      </span>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5">
                      {post.status !== "published" && (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onOpenEditor(post)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            編輯
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleQuickPublish(post)}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            )}
                            審批並發佈
                          </button>
                          {post.status === "pending_approval" && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleQuickReject(post)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              退回
                            </button>
                          )}
                        </>
                      )}

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setDeleteDialogPost(post)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        刪除
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Delete confirmation modal (supports Threads remote deletion for published posts!) */}
      {deleteDialogPost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <h3 className="text-base font-semibold text-slate-900">確認刪除帖文</h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              {deleteDialogPost.threads_post_id
                ? "此帖文已發佈至 Threads 帳號。你可以選擇僅刪除本系統記錄，或同時呼叫 Threads API 將線上原帖一併刪除（Threads API 每日上限 100 次刪除）。"
                : "確定要永久刪除此帖文草稿嗎？"}
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteDialogPost(null)}
                className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => confirmDelete(false)}
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
              >
                {deleteDialogPost.threads_post_id ? "僅刪系統記錄" : "確定刪除"}
              </button>
              {deleteDialogPost.threads_post_id && (
                <button
                  type="button"
                  onClick={() => confirmDelete(true)}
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
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string | number;
  sub: string;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-slate-500">{label}</span>
        {icon}
      </div>
      <p className="mt-2 text-xl font-bold tracking-tight text-slate-900">{value}</p>
      <p className="mt-0.5 text-[11px] text-slate-400">{sub}</p>
    </div>
  );
}
