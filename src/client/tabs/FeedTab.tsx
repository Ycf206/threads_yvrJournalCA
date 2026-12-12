import { useEffect, useState, useCallback } from "react";
import {
  CheckCircle2,
  ExternalLink,
  FileEdit,
  Loader2,
  RefreshCw,
  Search,
  ShoppingBag,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { Channel, DataSource, FeedItem, Post, PostStyle } from "../../shared/types";
import { api } from "../api";
import { formatRelativeTime, formatVancouverTime } from "../utils";

interface FeedTabProps {
  channels: Channel[];
  styles: PostStyle[];
  sources: DataSource[];
  onOpenPostEditor: (post: Post) => void;
  onDataMutated: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function FeedTab({
  channels,
  styles,
  sources,
  onOpenPostEditor,
  onDataMutated,
  notify,
}: FeedTabProps) {
  const [items, setItems] = useState<FeedItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [crawlingAll, setCrawlingAll] = useState(false);

  // Filters
  const [channelId, setChannelId] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");

  // Quick Gemini generation defaults
  const [selectedStyleId, setSelectedStyleId] = useState<string>(
    styles.find((s) => s.is_default)?.id ?? styles[0]?.id ?? ""
  );
  const [includeImage, setIncludeImage] = useState(true);
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedStyleId && styles.length > 0) {
      setSelectedStyleId(styles.find((s) => s.is_default)?.id ?? styles[0].id);
    }
  }, [styles, selectedStyleId]);

  const loadFeed = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getFeed({
        channelId: channelId || undefined,
        sourceId: sourceId || undefined,
        status: statusFilter || undefined,
        search: search.trim() || undefined,
        limit: 50,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "載入資訊失敗");
    } finally {
      setLoading(false);
    }
  }, [channelId, sourceId, statusFilter, search, notify]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadFeed();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadFeed]);

  async function handleCrawlNow() {
    setCrawlingAll(true);
    try {
      const res = await api.crawlAllSources();
      notify(
        "success",
        `已完成手動抓取 ${res.crawledCount} 個啟用來源，新增 ${res.totalNewItems} 則不重複資訊！`
      );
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
      const targetChannelId = item.channel_id || channelId || null;
      const ch = channels.find((c) => c.id === targetChannelId);
      const effectiveStyleId = selectedStyleId || ch?.default_style_id || styles[0]?.id;

      const res = await api.generatePostFromFeed(item.id, {
        styleId: effectiveStyleId,
        channelId: targetChannelId,
        includeImage,
        initialStatus: "pending_approval",
      });

      notify("success", `已由 Gemini (${res.model}) 生成帖文，請編輯與審批發佈`);
      await loadFeed();
      onDataMutated();
      onOpenPostEditor(res.post);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setGeneratingId(null);
    }
  }

  async function handleOpenExistingDraft(postId: string) {
    try {
      const res = await api.getPosts({});
      const found = res.posts.find((p) => p.id === postId);
      if (found) {
        onOpenPostEditor(found);
      } else {
        notify("info", "找不到對應草稿，請到「帖文管理」檢視");
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "讀取草稿失敗");
    }
  }

  async function handleChangeChannel(item: FeedItem, nextChannelId: string) {
    try {
      await api.updateFeedItem(item.id, { channel_id: nextChannelId || null });
      const ch = channels.find((c) => c.id === nextChannelId);
      setItems((prev) =>
        prev.map((it) =>
          it.id === item.id
            ? {
                ...it,
                channel_id: nextChannelId || null,
                channel_name: ch?.name ?? null,
                channel_icon: ch?.icon ?? null,
                channel_color: ch?.color ?? null,
              }
            : it
        )
      );
      notify("info", `已更新分台為「${ch?.name ?? "未分類"}」`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新分台失敗");
    }
  }

  async function handleDeleteItem(item: FeedItem) {
    setDeletingId(item.id);
    try {
      await api.deleteFeedItem(item.id);
      setItems((prev) => prev.filter((it) => it.id !== item.id));
      setTotal((t) => Math.max(0, t - 1));
      notify("info", "已從清單刪除（系統將保留防重複記錄，不會再次爬取）");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* Top Action & AI Generation Preset Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">即時資訊與優惠清單</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              共 {total} 則不重複資訊 · 選擇風格即可一鍵以 Gemini 生成 Threads 帖文並進入發佈審批
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-1.5">
              <Sparkles className="h-4 w-4 text-indigo-600 shrink-0" />
              <span className="text-xs font-medium text-indigo-900">預設生成風格：</span>
              <select
                value={selectedStyleId}
                onChange={(e) => setSelectedStyleId(e.target.value)}
                className="rounded-lg border border-indigo-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:outline-none"
              >
                {styles.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
              </select>
            </div>

            <label className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeImage}
                onChange={(e) => setIncludeImage(e.target.checked)}
                className="rounded border-slate-300 text-slate-900"
              />
              自動附帶封面圖
            </label>

            <button
              type="button"
              disabled={crawlingAll}
              onClick={handleCrawlNow}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${crawlingAll ? "animate-spin" : ""}`} />
              {crawlingAll ? "抓取中..." : "立即手動抓取"}
            </button>
          </div>
        </div>

        {/* Channel Pills */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => setChannelId("")}
            className={`rounded-full px-3 py-1 text-xs font-medium transition ${
              channelId === ""
                ? "bg-slate-900 text-white"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            全部分台
          </button>
          {channels.map((ch) => (
            <button
              key={ch.id}
              type="button"
              onClick={() => setChannelId(channelId === ch.id ? "" : ch.id)}
              className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition ${
                channelId === ch.id
                  ? "text-white shadow-xs"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
              style={channelId === ch.id ? { backgroundColor: ch.color } : undefined}
            >
              <span>{ch.icon}</span>
              <span>{ch.name}</span>
            </button>
          ))}
        </div>

        {/* Search & Secondary Filters */}
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
          <div className="relative sm:col-span-6">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜尋標題、摘要或優惠關鍵字..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>
          <select
            value={sourceId}
            onChange={(e) => setSourceId(e.target.value)}
            className="sm:col-span-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="">全部資料來源</option>
            {sources.map((src) => (
              <option key={src.id} value={src.id}>
                {src.name}
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="sm:col-span-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="">全部狀態</option>
            <option value="new">🆕 新資訊（未生成）</option>
            <option value="drafted">✏️ 已生成草稿/待審批</option>
            <option value="published">✅ 已發佈至 Threads</option>
          </select>
        </div>
      </div>

      {/* Feed List */}
      {loading ? (
        <div className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white py-16 text-sm text-slate-500">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-slate-400" />
          載入最新爬取資訊中...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center">
          <p className="text-sm font-medium text-slate-700">目前沒有符合條件的資訊項目</p>
          <p className="mt-1 text-xs text-slate-500">
            點擊上方「立即手動抓取」從已啟用的新聞/優惠來源取得最新資訊，或於「資料來源」分頁新增來源。
          </p>
          <button
            type="button"
            onClick={handleCrawlNow}
            disabled={crawlingAll}
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${crawlingAll ? "animate-spin" : ""}`} />
            立即抓取資料來源
          </button>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          {items.map((item) => {
            const isGenerating = generatingId === item.id;
            const isDeleting = deletingId === item.id;

            return (
              <article
                key={item.id}
                className="flex flex-col gap-4 p-4 transition hover:bg-slate-50/70 sm:flex-row sm:items-start"
              >
                {/* Thumbnail if available */}
                {item.image_url && (
                  <div className="h-24 w-full shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100 sm:h-24 sm:w-32">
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

                {/* Content */}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                      {item.source_name ?? "未知來源"}
                    </span>
                    {item.source_type === "amazon" && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">
                        <ShoppingBag className="h-3 w-3" /> Amazon Associate
                      </span>
                    )}
                    {item.status === "published" ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" /> 已發佈
                      </span>
                    ) : item.status === "drafted" ? (
                      <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                        已生成 ({item.post_count ?? 1})
                      </span>
                    ) : (
                      <span className="rounded-md bg-sky-50 px-2 py-0.5 font-medium text-sky-700">
                        新資訊
                      </span>
                    )}
                    <span
                      className="ml-auto text-slate-400"
                      title={formatVancouverTime(item.published_at || item.fetched_at)}
                    >
                      {formatRelativeTime(item.published_at || item.fetched_at)}
                    </span>
                  </div>

                  <h3 className="text-sm font-semibold leading-snug text-slate-900">
                    <a
                      href={item.affiliate_url || item.url}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:text-indigo-700 hover:underline inline-flex items-start gap-1"
                    >
                      <span>{item.title}</span>
                      <ExternalLink className="h-3.5 w-3.5 mt-0.5 shrink-0 text-slate-400" />
                    </a>
                  </h3>

                  {item.price_text && (
                    <div className="inline-flex items-center gap-1.5 rounded-lg bg-orange-50 border border-orange-200 px-2.5 py-1 text-xs font-semibold text-orange-800">
                      🏷️ {item.price_text}
                      {item.affiliate_url && (
                        <span className="font-normal text-orange-600">· 已附聯盟付款連結</span>
                      )}
                    </div>
                  )}

                  {item.summary && (
                    <p className="line-clamp-2 text-xs leading-relaxed text-slate-600">
                      {item.summary}
                    </p>
                  )}

                  {/* Controls row */}
                  <div className="flex flex-wrap items-center gap-2 pt-1.5">
                    {/* Quick channel switcher */}
                    <select
                      aria-label="選擇分台"
                      value={item.channel_id ?? ""}
                      onChange={(e) => handleChangeChannel(item, e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 hover:border-slate-300 focus:outline-none"
                    >
                      <option value="">未指定分台</option>
                      {channels.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          {ch.icon} {ch.name}
                        </option>
                      ))}
                    </select>

                    {/* One-click Gemini generate */}
                    <button
                      type="button"
                      disabled={isGenerating}
                      onClick={() => handleGenerate(item)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50"
                    >
                      {isGenerating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {isGenerating ? "Gemini 生成中..." : "一鍵 Gemini 生成帖文"}
                    </button>

                    {/* Jump to pending/draft editor if exists */}
                    {item.pending_post_id && (
                      <button
                        type="button"
                        onClick={() => handleOpenExistingDraft(item.pending_post_id!)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100"
                      >
                        <FileEdit className="h-3.5 w-3.5" />
                        編輯 / 審批草稿
                      </button>
                    )}

                    {/* Delete button */}
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => handleDeleteItem(item)}
                      title="從清單刪除（保留防重複指紋）"
                      className="ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                    >
                      {isDeleting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      刪除
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
