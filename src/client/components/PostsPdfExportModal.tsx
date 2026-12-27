import { useEffect, useState } from "react";
import {
  ArrowUpDown,
  Calendar,
  FileDown,
  Filter,
  Layers,
  Loader2,
  Search,
  X,
} from "lucide-react";
import type { Channel, Post } from "../../shared/types";
import { api } from "../api";
import {
  buildPostsPdfDocumentHtml,
  deliverPdfPrintDocument,
  openExportLoadingWindow,
  POST_EXPORT_SORT_LABELS,
  type PostExportScope,
  type PostExportSort,
} from "../pdfExport";

interface PostsPdfExportModalProps {
  open: boolean;
  channels: Channel[];
  initialFilter: {
    channelId: string;
    search: string;
    fromDate: string;
    toDate: string;
    sortBy: PostExportSort;
  };
  onClose: () => void;
  onHistorySynced?: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function PostsPdfExportModal({
  open,
  channels,
  initialFilter,
  onClose,
  onHistorySynced,
  notify,
}: PostsPdfExportModalProps) {
  const hasInitialFilter = Boolean(
    initialFilter.channelId ||
      initialFilter.search.trim() ||
      initialFilter.fromDate ||
      initialFilter.toDate
  );

  const [scope, setScope] = useState<PostExportScope>(() =>
    hasInitialFilter ? "filtered" : "all"
  );
  const [channelId, setChannelId] = useState(initialFilter.channelId);
  const [search, setSearch] = useState(initialFilter.search);
  const [fromDate, setFromDate] = useState(initialFilter.fromDate);
  const [toDate, setToDate] = useState(initialFilter.toDate);
  const [mediaType, setMediaType] = useState<"" | "TEXT" | "IMAGE">("");
  const [sortBy, setSortBy] = useState<PostExportSort>(initialFilter.sortBy);

  const [syncFullHistory, setSyncFullHistory] = useState(true);
  const [includeMetrics, setIncludeMetrics] = useState(true);
  const [includePermalink, setIncludePermalink] = useState(true);
  const [includeImages, setIncludeImages] = useState(false);

  const [previewStats, setPreviewStats] = useState<{
    total: number;
    totalViews: number;
    totalLikes: number;
  } | null>(null);
  const [loadingCount, setLoadingCount] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [progressText, setProgressText] = useState("");

  // Sync defaults whenever modal opens
  useEffect(() => {
    if (!open) return;
    const activeFilter = Boolean(
      initialFilter.channelId ||
        initialFilter.search.trim() ||
        initialFilter.fromDate ||
        initialFilter.toDate
    );
    setScope(activeFilter ? "filtered" : "all");
    setChannelId(initialFilter.channelId);
    setSearch(initialFilter.search);
    setFromDate(initialFilter.fromDate);
    setToDate(initialFilter.toDate);
    setMediaType("");
    setSortBy(initialFilter.sortBy);
    setProgressText("");
  }, [open, initialFilter]);

  // Live debounced matching post count preview
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingCount(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.exportPosts({
          scope,
          channelId: scope === "filtered" ? channelId || undefined : undefined,
          search: scope === "filtered" ? search.trim() || undefined : undefined,
          from: scope === "filtered" ? fromDate || undefined : undefined,
          to: scope === "filtered" ? toDate || undefined : undefined,
          mediaType: scope === "filtered" ? mediaType : "",
          sort: sortBy,
          countOnly: true,
        });
        if (!cancelled) {
          setPreviewStats({
            total: res.total,
            totalViews: res.totalViews,
            totalLikes: res.totalLikes,
          });
        }
      } catch {
        if (!cancelled) setPreviewStats(null);
      } finally {
        if (!cancelled) setLoadingCount(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, scope, channelId, search, fromDate, toDate, mediaType, sortBy]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !exporting) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, exporting, onClose]);

  if (!open) return null;

  function buildFilterSummary(): string[] {
    if (scope !== "filtered") return [];
    const parts: string[] = [];
    if (channelId === "__none__") {
      parts.push("分台：未分類");
    } else if (channelId) {
      const ch = channels.find((c) => c.id === channelId);
      parts.push(`分台：${ch?.name ?? channelId}`);
    }
    if (mediaType === "TEXT") parts.push("類型：純文字");
    if (mediaType === "IMAGE") parts.push("類型：附圖片");
    if (fromDate || toDate) {
      parts.push(`日期：${fromDate || "最早"} 至 ${toDate || "最新"}`);
    }
    if (search.trim()) {
      parts.push(`關鍵字：「${search.trim()}」`);
    }
    return parts;
  }

  async function handleExportPdf() {
    if (exporting) return;
    // Open print window synchronously inside user gesture so iOS/Desktop Safari never blocks it
    const printWin = openExportLoadingWindow();
    setExporting(true);

    try {
      let syncedAny = false;
      if (syncFullHistory) {
        let after: string | null = null;
        let pageNum = 0;
        let importedTotal = 0;
        const MAX_HISTORY_PAGES = 40; // Up to 4,000 historical posts safely paginated
        while (pageNum < MAX_HISTORY_PAGES) {
          pageNum++;
          setProgressText(
            importedTotal > 0
              ? `正在同步 Threads 完整歷史帖文（第 ${pageNum} 頁，已讀取 ${importedTotal} 篇）...`
              : `正在同步 Threads 完整歷史帖文（第 ${pageNum} 頁）...`
          );
          const pageRes = await api.syncPostsHistoryPage({ after, limit: 100 });
          importedTotal += pageRes.importedPosts;
          syncedAny = true;
          if (!pageRes.hasMore || !pageRes.nextCursor || pageRes.fetchedCount === 0) {
            break;
          }
          after = pageRes.nextCursor;
        }
        if (syncedAny) {
          onHistorySynced?.();
        }
      }

      // Fetch ALL matching posts in safe 500-post chunks
      const allPosts: Post[] = [];
      let offset = 0;
      let total = 0;
      let totalViews = 0;
      let totalLikes = 0;
      let totalEngagement = 0;
      let username = "yvr_journal.ca";

      for (let chunk = 0; chunk < 20; chunk++) {
        setProgressText(
          total > 0
            ? `正在彙整帖文資料（${allPosts.length} / ${total} 篇）...`
            : "正在讀取符合條件的帖文..."
        );
        const res = await api.exportPosts({
          scope,
          channelId: scope === "filtered" ? channelId || undefined : undefined,
          search: scope === "filtered" ? search.trim() || undefined : undefined,
          from: scope === "filtered" ? fromDate || undefined : undefined,
          to: scope === "filtered" ? toDate || undefined : undefined,
          mediaType: scope === "filtered" ? mediaType : "",
          sort: sortBy,
          limit: 500,
          offset,
        });
        total = res.total;
        totalViews = res.totalViews;
        totalLikes = res.totalLikes;
        totalEngagement = res.totalEngagement;
        if (res.username) username = res.username;
        allPosts.push(...res.posts);
        if (!res.hasMore || res.posts.length === 0) break;
        offset += res.posts.length;
      }

      if (allPosts.length === 0) {
        if (printWin && !printWin.closed) printWin.close();
        notify("info", "沒有符合條件的已發佈帖文可匯出");
        return;
      }

      setProgressText(`正在排版單一 PDF（共 ${allPosts.length} 篇）...`);
      const html = buildPostsPdfDocumentHtml({
        username,
        posts: allPosts,
        scope,
        sort: sortBy,
        filterSummary: buildFilterSummary(),
        totalViews,
        totalLikes,
        totalEngagement,
        includeMetrics,
        includePermalink,
        includeImages,
      });

      deliverPdfPrintDocument(html, printWin);
      notify(
        "success",
        `已打包 ${allPosts.length} 篇帖文為單一 PDF 文件，請在列印視窗選擇「儲存為 PDF」`
      );
      onClose();
    } catch (err) {
      if (printWin && !printWin.closed) printWin.close();
      notify("error", err instanceof Error ? err.message : "匯出 PDF 失敗");
    } finally {
      setExporting(false);
      setProgressText("");
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !exporting) onClose();
      }}
    >
      <div className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <FileDown className="h-4 w-4" />
            </div>
            <h3 className="truncate text-sm sm:text-base font-bold text-slate-900">
              匯出帖文為單一 PDF
            </h3>
          </div>
          <button
            type="button"
            disabled={exporting}
            onClick={onClose}
            title="關閉"
            aria-label="關閉"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">
          {/* 1. Export Scope */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700">匯出範圍</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={exporting}
                onClick={() => setScope("all")}
                className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                  scope === "all"
                    ? "border-slate-900 bg-slate-900 text-white shadow-2xs"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                全部帖文
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => setScope("filtered")}
                className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                  scope === "filtered"
                    ? "border-indigo-600 bg-indigo-600 text-white shadow-2xs"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <Filter className="h-3.5 w-3.5" />
                自訂篩選
              </button>
            </div>
          </div>

          {/* 2. Filter Controls (when scope === "filtered") */}
          {scope === "filtered" && (
            <div className="space-y-2.5 rounded-xl border border-indigo-100 bg-indigo-50/40 p-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">分台</label>
                  <select
                    value={channelId}
                    disabled={exporting}
                    onChange={(e) => setChannelId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">全部分台</option>
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.name}
                      </option>
                    ))}
                    <option value="__none__">未分類</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">
                    帖文類型
                  </label>
                  <select
                    value={mediaType}
                    disabled={exporting}
                    onChange={(e) => setMediaType(e.target.value as "" | "TEXT" | "IMAGE")}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">全部類型</option>
                    <option value="TEXT">僅純文字</option>
                    <option value="IMAGE">僅附圖片</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 flex items-center gap-1 text-[11px] font-medium text-slate-600">
                  <Calendar className="h-3 w-3" /> 發佈日期範圍
                </label>
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1.5">
                  <input
                    type="date"
                    aria-label="匯出起始日期"
                    disabled={exporting}
                    value={fromDate}
                    max={toDate || undefined}
                    onChange={(e) => setFromDate(e.target.value)}
                    className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                  <span className="text-xs text-slate-400">至</span>
                  <input
                    type="date"
                    aria-label="匯出結束日期"
                    disabled={exporting}
                    value={toDate}
                    min={fromDate || undefined}
                    onChange={(e) => setToDate(e.target.value)}
                    className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  關鍵字（內容／主題標籤）
                </label>
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    disabled={exporting}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="輸入關鍵字篩選..."
                    className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-7 py-1.5 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      aria-label="清除關鍵字"
                      className="absolute right-2 text-slate-400 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 3. Sort Order */}
          <div className="space-y-1.5">
            <label className="flex items-center gap-1 text-xs font-semibold text-slate-700">
              <ArrowUpDown className="h-3.5 w-3.5 text-slate-500" />
              排序方式
            </label>
            <select
              value={sortBy}
              disabled={exporting}
              onChange={(e) => setSortBy(e.target.value as PostExportSort)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none"
            >
              {(Object.entries(POST_EXPORT_SORT_LABELS) as Array<[PostExportSort, string]>).map(
                ([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                )
              )}
            </select>
          </div>

          {/* 4. PDF Content & Sync Options */}
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs text-slate-700">
            <label className="flex items-start gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                disabled={exporting}
                checked={syncFullHistory}
                onChange={(e) => setSyncFullHistory(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 shrink-0"
              />
              <span className="leading-snug">
                <strong className="text-slate-900">匯出前先從 Threads 同步全部歷史帖文</strong>
                <span className="block text-[11px] text-slate-500">
                  自動分頁拉取帳號迄今所有歷史帖文至資料庫，確保一篇不漏
                </span>
              </span>
            </label>

            <div className="grid grid-cols-1 gap-1.5 border-t border-slate-200/80 pt-2 sm:grid-cols-2">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  disabled={exporting}
                  checked={includeMetrics}
                  onChange={(e) => setIncludeMetrics(e.target.checked)}
                  className="rounded border-slate-300 text-slate-900 shrink-0"
                />
                <span>包含互動數據</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  disabled={exporting}
                  checked={includePermalink}
                  onChange={(e) => setIncludePermalink(e.target.checked)}
                  className="rounded border-slate-300 text-slate-900 shrink-0"
                />
                <span>包含 Threads 原帖連結</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer select-none sm:col-span-2">
                <input
                  type="checkbox"
                  disabled={exporting}
                  checked={includeImages}
                  onChange={(e) => setIncludeImages(e.target.checked)}
                  className="rounded border-slate-300 text-slate-900 shrink-0"
                />
                <span>包含帖文縮圖（取消勾選可大幅減小 PDF 檔案體積）</span>
              </label>
            </div>
          </div>

          {/* Live Matching Count Preview */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs">
            <span className="text-slate-500">目前資料庫符合條件</span>
            {loadingCount ? (
              <span className="inline-flex items-center gap-1 text-slate-400">
                <Loader2 className="h-3 w-3 animate-spin" /> 計算中...
              </span>
            ) : previewStats ? (
              <span className="font-mono font-semibold text-slate-900">
                {previewStats.total.toLocaleString()} 篇
                {previewStats.total > 0 && (
                  <span className="ml-2 font-normal text-slate-500">
                    （瀏覽 {previewStats.totalViews.toLocaleString()} · 讚好{" "}
                    {previewStats.totalLikes.toLocaleString()}）
                  </span>
                )}
              </span>
            ) : (
              <span className="text-slate-400">—</span>
            )}
          </div>

          {progressText && (
            <div className="flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-800">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600" />
              <span>{progressText}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5 sm:py-3">
          <button
            type="button"
            disabled={exporting}
            onClick={onClose}
            title="取消"
            aria-label="取消"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 transition hover:bg-slate-100 active:scale-95 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={exporting || (!syncFullHistory && previewStats?.total === 0)}
            onClick={() => void handleExportPdf()}
            title={exporting ? "匯出處理中..." : "匯出單一 PDF"}
            aria-label={exporting ? "匯出處理中..." : "匯出單一 PDF"}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs transition hover:bg-indigo-700 active:scale-95 disabled:opacity-50"
          >
            {exporting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <FileDown className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
