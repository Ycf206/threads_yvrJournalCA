import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpDown,
  AtSign,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Loader2,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import {
  type AmazonPublishHistoryItem,
  type AmazonPublishHistorySortBy,
  type AmazonPublishSourceType,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime, scrollToListTop } from "../utils";

const PAGE_SIZE = 20;

const SOURCE_META: Record<
  AmazonPublishSourceType,
  { label: string; badgeClass: string }
> = {
  search: {
    label: "產品搜尋",
    badgeClass: "bg-indigo-100 text-indigo-800 border-indigo-200/80",
  },
  curated: {
    label: "精選情報",
    badgeClass: "bg-amber-100 text-amber-800 border-amber-200/80",
  },
  camel: {
    label: "即時降價",
    badgeClass: "bg-rose-100 text-rose-800 border-rose-200/80",
  },
  manual: {
    label: "手動新增",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200/80",
  },
};

const LEGACY_SOURCE_META = {
  label: "舊記錄",
  badgeClass: "bg-slate-100 text-slate-600 border-slate-200/80",
};

const SOURCE_FILTER_OPTIONS: ReadonlyArray<{
  value: "" | AmazonPublishSourceType;
  label: string;
}> = [
  { value: "", label: "全部來源" },
  { value: "curated", label: "精選情報" },
  { value: "camel", label: "即時降價" },
  { value: "search", label: "產品搜尋" },
  { value: "manual", label: "手動新增" },
];

const SORT_OPTIONS: ReadonlyArray<{
  value: AmazonPublishHistorySortBy;
  label: string;
}> = [
  { value: "newest", label: "時間：由新至舊" },
  { value: "oldest", label: "時間：由舊至新" },
  { value: "title_asc", label: "名稱：A → Z" },
  { value: "title_desc", label: "名稱：Z → A" },
  { value: "source", label: "來源分類" },
];

interface AmazonPublishHistoryPanelProps {
  retentionDays: number;
  refreshSignal: number;
  onHistoryChanged?: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const AmazonPublishHistoryPanel = memo(function AmazonPublishHistoryPanel({
  retentionDays,
  refreshSignal,
  onHistoryChanged,
  notify,
}: AmazonPublishHistoryPanelProps) {
  const [items, setItems] = useState<AmazonPublishHistoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [sourceType, setSourceType] = useState<"" | AmazonPublishSourceType>("");
  const [sortBy, setSortBy] = useState<AmazonPublishHistorySortBy>("newest");
  const [loading, setLoading] = useState(true);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});

  const fetchSeqRef = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollPrevItemsRef = useRef<AmazonPublishHistoryItem[] | null>(null);

  const loadHistory = useCallback(
    async (options?: { silent?: boolean }) => {
      const seq = ++fetchSeqRef.current;
      if (!options?.silent) {
        setLoading(true);
      }
      try {
        const res = await api.getAmazonPublishHistory({
          search: search.trim() || undefined,
          sourceType,
          sortBy,
          limit: PAGE_SIZE,
          offset: (page - 1) * PAGE_SIZE,
        });
        if (seq !== fetchSeqRef.current) return;
        setItems(res.items);
        setTotal(res.total);
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        if (!options?.silent) {
          notify("error", err instanceof Error ? err.message : "載入 Amazon 發佈記錄失敗");
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [search, sourceType, sortBy, page, notify]
  );

  // Reset to page 1 when filters or sort change
  useEffect(() => {
    setPage(1);
  }, [search, sourceType, sortBy]);

  // Reload whenever filters, sort, page, retentionDays, or refreshSignal changes
  useEffect(() => {
    const delayMs = search.trim() ? 200 : 0;
    if (delayMs === 0) {
      void loadHistory();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadHistory();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [loadHistory, retentionDays, refreshSignal, search]);

  useEffect(() => {
    if (
      !loading &&
      pendingScrollPrevItemsRef.current !== null &&
      items !== pendingScrollPrevItemsRef.current
    ) {
      pendingScrollPrevItemsRef.current = null;
      scrollToListTop(listRef.current);
    }
  }, [items, loading]);

  function handlePageChange(nextPage: number) {
    pendingScrollPrevItemsRef.current = items;
    scrollToListTop(listRef.current);
    setPage(nextPage);
  }

  async function handleDelete(item: AmazonPublishHistoryItem) {
    setDeletingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      await api.deleteAmazonPublishHistoryItem(item.id);
      setItems((prev) => prev.filter((row) => row.id !== item.id));
      setTotal((prev) => Math.max(0, prev - 1));
      onHistoryChanged?.();
      notify("info", "已刪除該筆發佈記錄");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除發佈記錄失敗");
    } finally {
      setDeletingIds((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <section className="space-y-3">
      {/* Filter & Sort Toolbar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2 lg:space-y-0 lg:flex lg:items-center lg:gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜尋產品名稱、ASIN 或連結..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-8 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              title="清除搜尋"
              aria-label="清除搜尋"
              className="absolute right-2 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200/80 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 lg:justify-end">
          <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-0.5">
            {SOURCE_FILTER_OPTIONS.map((opt) => {
              const active = sourceType === opt.value;
              return (
                <button
                  key={opt.value || "all"}
                  type="button"
                  onClick={() => setSourceType(opt.value)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? "bg-slate-900 text-white shadow-xs"
                      : "text-slate-600 hover:bg-white hover:text-slate-900"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5">
              <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <select
                aria-label="發佈記錄排序方式"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as AmazonPublishHistorySortBy)}
                className="bg-transparent text-xs text-slate-700 focus:outline-none"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadHistory()}
              title="重新整理發佈記錄"
              aria-label="重新整理發佈記錄"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
      </div>

      {/* History List Card */}
      <div
        ref={listRef}
        className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
      >
        {loading && items.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            載入發佈記錄中...
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-14 text-center">
            <ClipboardList className="h-7 w-7 text-slate-300" />
            <p className="text-xs font-medium text-slate-600">
              {search.trim() || sourceType
                ? "找不到符合條件的 Amazon 發佈記錄"
                : "尚未有 Amazon 發佈記錄"}
            </p>
            <p className="text-[11px] text-slate-400">
              從「產品搜尋」或「手動新增」發佈到 Threads 後，會自動記錄於此清單。
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-500">
                    <th className="w-40 px-4 py-2.5">日期時間</th>
                    <th className="px-4 py-2.5">產品</th>
                    <th className="w-20 px-3 py-2.5 text-center">產品連結</th>
                    <th className="w-24 px-3 py-2.5 text-center">Threads</th>
                    <th className="w-12 px-3 py-2.5 text-right" aria-label="操作" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {items.map((item) => {
                    const sourceMeta = SOURCE_META[item.source_type] ?? LEGACY_SOURCE_META;
                    const isDeleting = Boolean(deletingIds[item.id]);
                    return (
                      <tr key={item.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="whitespace-nowrap px-4 py-3 align-top font-mono text-[11px] text-slate-600">
                          {formatVancouverTime(item.published_at)}
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="space-y-1">
                            <p className="line-clamp-2 font-medium text-slate-900 leading-snug">
                              {item.product_title}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${sourceMeta.badgeClass}`}
                              >
                                {sourceMeta.label}
                              </span>
                              {item.asin && (
                                <span className="font-mono text-[10px] text-slate-400">
                                  ASIN: {item.asin}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 align-top text-center">
                          {item.product_url ? (
                            <a
                              href={item.product_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={`開啟商品：${item.product_url}`}
                              aria-label="開啟 Amazon 商品頁"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-amber-200 bg-amber-50/80 text-amber-800 hover:bg-amber-100"
                            >
                              <ShoppingBag className="h-3.5 w-3.5" />
                            </a>
                          ) : (
                            <span className="text-[11px] text-slate-300">—</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 align-top text-center">
                          {item.threads_permalink ? (
                            <a
                              href={item.threads_permalink}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={`查看 Threads 帖文：${item.threads_permalink}`}
                              aria-label="查看 Threads 帖文"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-200 bg-indigo-50/80 text-indigo-800 hover:bg-indigo-100"
                            >
                              <AtSign className="h-3.5 w-3.5" />
                            </a>
                          ) : (
                            <span className="text-[11px] text-slate-300">—</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 align-top text-right">
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => void handleDelete(item)}
                            title="刪除此筆記錄"
                            aria-label="刪除此筆記錄"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-transparent text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                          >
                            {isDeleting ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked List */}
            <div className="divide-y divide-slate-100 md:hidden">
              {items.map((item) => {
                const sourceMeta = SOURCE_META[item.source_type] ?? LEGACY_SOURCE_META;
                const isDeleting = Boolean(deletingIds[item.id]);
                return (
                  <article key={item.id} className="p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="font-mono text-[11px] text-slate-500">
                          {formatVancouverTime(item.published_at)}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${sourceMeta.badgeClass}`}
                        >
                          {sourceMeta.label}
                        </span>
                        {item.asin && (
                          <span className="font-mono text-[10px] text-slate-400">
                            {item.asin}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {item.product_url && (
                          <a
                            href={item.product_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="開啟 Amazon 商品頁"
                            aria-label="開啟 Amazon 商品頁"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-amber-200 bg-amber-50/80 text-amber-800 hover:bg-amber-100"
                          >
                            <ShoppingBag className="h-3.5 w-3.5" />
                          </a>
                        )}
                        {item.threads_permalink && (
                          <a
                            href={item.threads_permalink}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="查看 Threads 帖文"
                            aria-label="查看 Threads 帖文"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-200 bg-indigo-50/80 text-indigo-800 hover:bg-indigo-100"
                          >
                            <AtSign className="h-3.5 w-3.5" />
                          </a>
                        )}
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => void handleDelete(item)}
                          title="刪除此筆記錄"
                          aria-label="刪除此筆記錄"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                        >
                          {isDeleting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <p className="text-xs font-medium text-slate-900 leading-snug">
                      {item.product_title}
                    </p>
                  </article>
                );
              })}
            </div>
          </>
        )}

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
          <span className="font-mono text-[11px] tabular-nums">
            共 {total.toLocaleString()} 件
          </span>

          {totalPages > 1 && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => handlePageChange(Math.max(1, page - 1))}
                title="上一頁"
                aria-label="上一頁"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                上一頁
              </button>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => handlePageChange(Math.min(totalPages, page + 1))}
                title="下一頁"
                aria-label="下一頁"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                下一頁
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
});
