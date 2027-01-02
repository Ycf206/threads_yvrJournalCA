import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  Store,
  Trash2,
  X,
} from "lucide-react";
import type {
  ProductPublishHistoryItem,
  ProductPublishHistorySortBy,
  ProductPublishPlatform,
  ProductPublishSourceType,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime, scrollToListTop } from "../utils";

const PAGE_SIZE = 20;

const PLATFORM_OPTIONS: ReadonlyArray<{
  value: "" | ProductPublishPlatform;
  label: string;
}> = [
  { value: "", label: "全部平台" },
  { value: "amazon", label: "Amazon" },
  { value: "walmart", label: "Walmart" },
];

const SOURCE_META: Record<
  ProductPublishSourceType,
  { label: string; badgeClass: string; platform: ProductPublishPlatform }
> = {
  curated: {
    label: "精選情報",
    badgeClass: "bg-amber-100 text-amber-800 border-amber-200/80",
    platform: "amazon",
  },
  camel: {
    label: "即時降價",
    badgeClass: "bg-rose-100 text-rose-800 border-rose-200/80",
    platform: "amazon",
  },
  search: {
    label: "產品搜尋",
    badgeClass: "bg-indigo-100 text-indigo-800 border-indigo-200/80",
    platform: "amazon",
  },
  manual: {
    label: "手動新增",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200/80",
    platform: "amazon",
  },
  clearance: {
    label: "清倉單品",
    badgeClass: "bg-sky-100 text-sky-800 border-sky-200/80",
    platform: "walmart",
  },
  rollback: {
    label: "Rollback",
    badgeClass: "bg-amber-100 text-amber-800 border-amber-200/80",
    platform: "walmart",
  },
  roundup: {
    label: "特價合輯",
    badgeClass: "bg-violet-100 text-violet-800 border-violet-200/80",
    platform: "walmart",
  },
};

const FALLBACK_SOURCE_META = {
  label: "舊記錄",
  badgeClass: "bg-slate-100 text-slate-600 border-slate-200/80",
};

const ALL_SOURCE_OPTIONS: ReadonlyArray<{
  value: "" | ProductPublishSourceType;
  label: string;
  platform?: ProductPublishPlatform;
}> = [
  { value: "", label: "全部來源" },
  { value: "curated", label: "精選情報", platform: "amazon" },
  { value: "camel", label: "即時降價", platform: "amazon" },
  { value: "search", label: "產品搜尋", platform: "amazon" },
  { value: "manual", label: "手動新增", platform: "amazon" },
  { value: "clearance", label: "清倉單品", platform: "walmart" },
  { value: "rollback", label: "Rollback", platform: "walmart" },
  { value: "roundup", label: "特價合輯", platform: "walmart" },
];

const SORT_OPTIONS: ReadonlyArray<{
  value: ProductPublishHistorySortBy;
  label: string;
}> = [
  { value: "newest", label: "時間：由新至舊" },
  { value: "oldest", label: "時間：由舊至新" },
  { value: "title_asc", label: "名稱：A → Z" },
  { value: "title_desc", label: "名稱：Z → A" },
  { value: "platform", label: "平台分類" },
  { value: "source", label: "來源分類" },
];

interface PublishHistoryTabProps {
  retentionDays: number;
  refreshSignal: number;
  onHistoryChanged?: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const PublishHistoryTab = memo(function PublishHistoryTab({
  retentionDays,
  refreshSignal,
  onHistoryChanged,
  notify,
}: PublishHistoryTabProps) {
  const [items, setItems] = useState<ProductPublishHistoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [platform, setPlatform] = useState<"" | ProductPublishPlatform>("");
  const [sourceType, setSourceType] = useState<"" | ProductPublishSourceType>("");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<ProductPublishHistorySortBy>("newest");
  const [loading, setLoading] = useState(true);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});

  const fetchSeqRef = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollPrevItemsRef = useRef<ProductPublishHistoryItem[] | null>(null);

  const visibleSourceOptions = useMemo(
    () =>
      ALL_SOURCE_OPTIONS.filter(
        (opt) => !opt.platform || !platform || opt.platform === platform
      ),
    [platform]
  );

  // Clear incompatible sourceType when switching platform filter
  useEffect(() => {
    if (!sourceType || !platform) return;
    const meta = SOURCE_META[sourceType];
    if (meta && meta.platform !== platform) {
      setSourceType("");
    }
  }, [platform, sourceType]);

  const loadHistory = useCallback(
    async (options?: { silent?: boolean }) => {
      const seq = ++fetchSeqRef.current;
      if (!options?.silent) {
        setLoading(true);
      }
      try {
        const res = await api.getProductPublishHistory({
          platform,
          sourceType,
          search: search.trim() || undefined,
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
          notify("error", err instanceof Error ? err.message : "載入發佈記錄失敗");
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [platform, sourceType, search, sortBy, page, notify]
  );

  useEffect(() => {
    setPage(1);
  }, [platform, sourceType, search, sortBy]);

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

  async function handleDelete(item: ProductPublishHistoryItem) {
    setDeletingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      await api.deleteProductPublishHistoryItem(item.id);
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
            placeholder="搜尋產品名稱、ASIN、商品編號或連結..."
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
          {/* Platform Pills */}
          <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-0.5">
            {PLATFORM_OPTIONS.map((opt) => {
              const active = platform === opt.value;
              return (
                <button
                  key={opt.value || "all"}
                  type="button"
                  onClick={() => setPlatform(opt.value)}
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

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Source Dropdown */}
            <select
              aria-label="依來源篩選發佈記錄"
              value={sourceType}
              onChange={(e) => setSourceType(e.target.value as "" | ProductPublishSourceType)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
            >
              {visibleSourceOptions.map((opt) => (
                <option key={opt.value || "all"} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            {/* Sort Dropdown */}
            <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5">
              <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <select
                aria-label="發佈記錄排序方式"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as ProductPublishHistorySortBy)}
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

      {/* Unified History List Card */}
      <div
        ref={listRef}
        className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
      >
        {loading && items.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-14 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
            <span>正在載入發佈記錄...</span>
          </div>
        ) : items.length === 0 ? (
          <div className="px-4 py-14 text-center space-y-2">
            <ClipboardList className="mx-auto h-8 w-8 text-slate-300" />
            <p className="text-sm font-medium text-slate-700">
              {search.trim() || platform || sourceType
                ? "找不到符合篩選條件的發佈記錄"
                : "尚無 Amazon 或 Walmart 發佈記錄"}
            </p>
            {(search.trim() || platform || sourceType) && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setPlatform("");
                  setSourceType("");
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                清除篩選條件
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-100">
              {items.map((item) => {
                const isWalmart = item.platform === "walmart";
                const srcMeta = SOURCE_META[item.source_type] ?? FALLBACK_SOURCE_META;
                const isDeleting = Boolean(deletingIds[item.id]);

                return (
                  <article
                    key={item.id}
                    className="flex flex-col gap-2 px-3.5 py-3 transition hover:bg-slate-50/70 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                            isWalmart
                              ? "border-sky-200 bg-sky-50 text-sky-800"
                              : "border-amber-200 bg-amber-50 text-amber-800"
                          }`}
                        >
                          {isWalmart ? (
                            <Store className="h-2.5 w-2.5" />
                          ) : (
                            <ShoppingBag className="h-2.5 w-2.5" />
                          )}
                          <span>{isWalmart ? "Walmart" : "Amazon"}</span>
                        </span>

                        <span
                          className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${srcMeta.badgeClass}`}
                        >
                          {srcMeta.label}
                        </span>

                        {item.product_code && (
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(item.product_code!);
                              notify(
                                "success",
                                isWalmart
                                  ? `已複製商品編號：${item.product_code}`
                                  : `已複製 ASIN：${item.product_code}`
                              );
                            }}
                            title={isWalmart ? "點擊複製商品編號" : "點擊複製 ASIN"}
                            className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                          >
                            {item.product_code}
                          </button>
                        )}

                        <span className="font-mono text-[11px] text-slate-400">
                          {formatVancouverTime(item.published_at)}
                        </span>
                      </div>

                      <h3 className="text-[13px] font-medium leading-snug text-slate-900 break-words">
                        {item.product_url ? (
                          <a
                            href={item.product_url}
                            target="_blank"
                            rel="noreferrer"
                            className="hover:text-indigo-700 hover:underline"
                          >
                            {item.product_title}
                          </a>
                        ) : (
                          item.product_title
                        )}
                      </h3>
                    </div>

                    <div className="flex shrink-0 items-center justify-end gap-1.5">
                      {item.threads_permalink && (
                        <a
                          href={item.threads_permalink}
                          target="_blank"
                          rel="noreferrer"
                          title="開啟已發佈的 Threads 帖文"
                          aria-label="開啟已發佈的 Threads 帖文"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                        >
                          <AtSign className="h-3.5 w-3.5" />
                        </a>
                      )}

                      {item.product_url && (
                        <a
                          href={item.product_url}
                          target="_blank"
                          rel="noreferrer"
                          title={isWalmart ? "開啟 Walmart 商品頁面" : "開啟 Amazon 商品頁面"}
                          aria-label={isWalmart ? "開啟 Walmart 商品頁面" : "開啟 Amazon 商品頁面"}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                        >
                          {isWalmart ? (
                            <Store className="h-3.5 w-3.5" />
                          ) : (
                            <ShoppingBag className="h-3.5 w-3.5" />
                          )}
                        </a>
                      )}

                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => void handleDelete(item)}
                        title="刪除此筆發佈記錄"
                        aria-label="刪除此筆發佈記錄"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                      >
                        {isDeleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Footer Pagination */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
              <span className="font-mono text-[11px] tabular-nums">
                共 {total.toLocaleString()} 件
              </span>

              {totalPages > 1 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={page <= 1 || loading}
                    onClick={() => handlePageChange(Math.max(1, page - 1))}
                    title="上一頁"
                    aria-label="上一頁"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="px-2 font-mono text-[11px] font-medium text-slate-700 tabular-nums">
                    {page} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={page >= totalPages || loading}
                    onClick={() => handlePageChange(Math.min(totalPages, page + 1))}
                    title="下一頁"
                    aria-label="下一頁"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
});
