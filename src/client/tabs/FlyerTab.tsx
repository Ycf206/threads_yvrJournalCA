import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
} from "lucide-react";
import {
  POST_TONE_OPTIONS,
  type Channel,
  type FlippFlyer,
  type PostComposeDraft,
  type PostTone,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";

const PAGE_SIZE_OPTIONS = [10, 20];

const CATEGORY_LABELS: Record<string, string> = {
  Groceries: "超市雜貨",
  Pharmacy: "藥妝保健",
  Electronics: "電子數碼",
  "Home & Garden": "居家園藝",
  "General Merchandise": "百貨日用",
  "Sporting Goods": "運動戶外",
  "Holiday Gifting": "節日禮品",
  Restaurants: "餐飲美食",
  Fashion: "服飾鞋包",
  "Baby & Kids": "母嬰兒童",
  Pets: "寵物用品",
  Automotive: "汽車用品",
  Office: "辦公文具",
  Specialty: "特色商店",
};

function formatCategoryLabel(raw: string): string {
  const zh = CATEGORY_LABELS[raw];
  return zh ? `${zh} (${raw})` : raw;
}

function findShoppingChannelId(channels: Channel[]): string | null {
  const shopping = channels.find(
    (c) =>
      c.slug.toLowerCase() === "shopping" ||
      c.slug.toLowerCase().includes("deal") ||
      c.name.includes("購物") ||
      c.name.includes("優惠")
  );
  return shopping?.id ?? channels[0]?.id ?? null;
}

function formatShortPeriod(validFrom: string, validTo: string): string {
  const fmt = (d: string) => {
    const parts = d.split("-");
    return parts.length === 3 ? `${parts[1]}/${parts[2]}` : d;
  };
  if (validTo && validTo !== validFrom) {
    return `${fmt(validFrom)} – ${fmt(validTo)}`;
  }
  return fmt(validFrom);
}

function getVisiblePageNumbers(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: Array<number | "ellipsis"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("ellipsis");
  for (let p = start; p <= end; p++) pages.push(p);
  if (end < total - 1) pages.push("ellipsis");
  pages.push(total);
  return pages;
}

interface FlyerTabProps {
  channels: Channel[];
  defaultTone: PostTone;
  refreshSignal: number;
  removedFlyerNotice?: { seq: number; ids: string[] };
  onOpenPostComposer: (draft: PostComposeDraft | null) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function FlyerTab({
  channels,
  defaultTone,
  refreshSignal,
  removedFlyerNotice,
  onOpenPostComposer,
  notify,
}: FlyerTabProps) {
  const [flyers, setFlyers] = useState<FlippFlyer[]>([]);
  const [total, setTotal] = useState(0);
  const [todayCount, setTodayCount] = useState(0);
  const [categories, setCategories] = useState<string[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [todayDate, setTodayDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  // Filters & Pagination
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [todayOnly, setTodayOnly] = useState(false);
  const [selectedTone, setSelectedTone] = useState<PostTone>(
    defaultTone === "serious" ? "serious" : "casual"
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const fetchSeqRef = useRef(0);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const prevRemovedSeqRef = useRef<number>(removedFlyerNotice?.seq ?? 0);
  const flyersRef = useRef<FlippFlyer[]>(flyers);
  const totalRef = useRef<number>(total);
  const pageRef = useRef<number>(page);
  flyersRef.current = flyers;
  totalRef.current = total;
  pageRef.current = page;

  useEffect(() => {
    setSelectedTone(defaultTone === "serious" ? "serious" : "casual");
  }, [defaultTone]);

  const loadFlyers = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      const seq = ++fetchSeqRef.current;
      if (!silent) {
        setLoading(true);
      }
      let clampingPage = false;
      try {
        const res = await api.getFlyers({
          search: search.trim() || undefined,
          category: category || undefined,
          todayOnly,
          limit: pageSize,
          offset: (page - 1) * pageSize,
        });
        if (seq !== fetchSeqRef.current) return;

        const maxValidPage = Math.max(1, Math.ceil(res.total / pageSize));
        if (res.flyers.length === 0 && res.total > 0 && page > maxValidPage) {
          clampingPage = true;
          setTotal(res.total);
          setTodayCount(res.todayCount);
          setCategories(res.categories);
          setLastSyncedAt(res.lastSyncedAt);
          setTodayDate(res.todayDate);
          setPage(maxValidPage);
          return;
        }

        setFlyers(res.flyers.filter((f) => !hiddenIdsRef.current.has(f.id)));
        setTotal(res.total);
        setTodayCount(res.todayCount);
        setCategories(res.categories);
        setLastSyncedAt(res.lastSyncedAt);
        setTodayDate(res.todayDate);
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        if (!silent) {
          notify("error", err instanceof Error ? err.message : "載入 Flipp 傳單失敗");
        }
      } finally {
        if (!silent && !clampingPage && seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [search, category, todayOnly, page, pageSize, notify]
  );

  // Immediately remove published flyer at 0 ms
  useEffect(() => {
    if (!removedFlyerNotice || removedFlyerNotice.seq === prevRemovedSeqRef.current) return;
    prevRemovedSeqRef.current = removedFlyerNotice.seq;
    if (removedFlyerNotice.ids.length === 0) return;

    fetchSeqRef.current++;
    const idSet = new Set(removedFlyerNotice.ids);
    for (const id of idSet) {
      hiddenIdsRef.current.add(id);
    }

    const removedCount = flyersRef.current.filter((f) => idSet.has(f.id)).length;
    setFlyers((prev) => prev.filter((f) => !idSet.has(f.id)));
    if (removedCount > 0) {
      const nextTotal = Math.max(0, totalRef.current - removedCount);
      const nextTotalPages = Math.max(1, Math.ceil(nextTotal / pageSize));
      setTotal(nextTotal);
      if (pageRef.current > nextTotalPages) {
        setPage(nextTotalPages);
      }
    }
  }, [removedFlyerNotice, pageSize]);

  useEffect(() => {
    const delayMs = search.trim() ? 180 : 0;
    if (delayMs === 0) {
      void loadFlyers();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadFlyers();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [loadFlyers, refreshSignal, search]);

  async function handleSyncNow() {
    setSyncing(true);
    try {
      const res = await api.syncFlyers();
      notify(
        "success",
        res.insertedCount > 0
          ? `已同步今日（${res.todayDate}）更新傳單：新增 ${res.insertedCount} 家（略過持續優惠 ${res.skippedOngoing} 家）`
          : `今日（${res.todayDate}）無新增傳單（當日更新 ${res.matchedToday} 家皆已同步，略過持續優惠 ${res.skippedOngoing} 家）`
      );
      setPage(1);
      await loadFlyers();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "同步 Flipp 傳單失敗");
    } finally {
      setSyncing(false);
    }
  }

  async function handleGenerate(flyer: FlippFlyer) {
    setGeneratingId(flyer.id);
    try {
      const targetChannelId = findShoppingChannelId(channels);
      const res = await api.generatePostFromFlyer(flyer.id, {
        channelId: targetChannelId,
        tone: selectedTone,
        includeSourceUrl: true,
      });
      const metaBits: string[] = [];
      if (res.itemsExtracted) metaBits.push("已讀取傳單特價商品");
      if (res.pastPostsUsed > 0) metaBits.push(`參考 ${res.pastPostsUsed} 篇過往帖文`);
      notify(
        "success",
        metaBits.length > 0
          ? `已由 Gemini 生成傳單帖文（${metaBits.join(" · ")}）`
          : "已由 Gemini 生成傳單帖文"
      );
      onOpenPostComposer(res.draft);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setGeneratingId(null);
    }
  }

  async function handleDelete(flyer: FlippFlyer) {
    setDeletingIds((prev) => ({ ...prev, [flyer.id]: true }));
    fetchSeqRef.current++;
    hiddenIdsRef.current.add(flyer.id);
    try {
      await api.deleteFlyer(flyer.id);
      const wasInList = flyersRef.current.some((f) => f.id === flyer.id);
      const remainingCount = flyersRef.current.length - (wasInList ? 1 : 0);
      setFlyers((prev) => prev.filter((f) => f.id !== flyer.id));
      if (flyer.valid_from === todayDate) {
        setTodayCount((c) => Math.max(0, c - 1));
      }
      if (wasInList) {
        const nextTotal = Math.max(0, totalRef.current - 1);
        const nextTotalPages = Math.max(1, Math.ceil(nextTotal / pageSize));
        setTotal(nextTotal);
        if (pageRef.current > nextTotalPages) {
          setLoading(true);
          setPage(nextTotalPages);
        } else if (remainingCount <= 0 && nextTotal > 0) {
          setLoading(true);
          void loadFlyers();
        }
      }
    } catch (err) {
      hiddenIdsRef.current.delete(flyer.id);
      notify("error", err instanceof Error ? err.message : "刪除傳單失敗");
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[flyer.id];
        return next;
      });
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageNumbers = getVisiblePageNumbers(page, totalPages);

  return (
    <div className="space-y-4">
      {/* Filter & Sync Toolbar */}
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
              placeholder="搜尋商店或傳單名稱（例如 T&T、Walmart、Best Buy）..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-2 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
            title="檢查今日更新傳單（僅新增今日更新商店，持續優惠跳過）"
            aria-label="同步今日更新傳單"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="篩選商店分類"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
            className="min-w-0 flex-1 lg:flex-none lg:max-w-[180px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="">全部分類</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {formatCategoryLabel(cat)}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              setTodayOnly((prev) => !prev);
              setPage(1);
            }}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
              todayOnly
                ? "border-emerald-500 bg-emerald-50 text-emerald-800"
                : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
            }`}
          >
            <span>僅今日更新</span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                todayOnly
                  ? "bg-emerald-200/80 text-emerald-900"
                  : "bg-slate-200/80 text-slate-700"
              }`}
            >
              {todayCount}
            </span>
          </button>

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
            disabled={syncing}
            onClick={() => void handleSyncNow()}
            title="檢查今日更新傳單（僅新增今日更新商店，持續優惠跳過）"
            aria-label="同步今日更新傳單"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Sync Meta Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-slate-500">
        <span className="inline-flex items-center gap-1.5">
          <Tag className="h-3.5 w-3.5 text-amber-600" />
          Flipp 溫哥華傳單 · 每日自動更新 1 次（僅同步當日更新商店）
        </span>
        {lastSyncedAt && (
          <span className="font-mono text-[10px] text-slate-400">
            上次同步：{formatVancouverTime(lastSyncedAt)}
          </span>
        )}
      </div>

      {/* Flyer List */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-xs text-slate-500">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 載入溫哥華傳單中...
          </div>
        ) : flyers.length === 0 ? (
          <div className="py-16 px-4 text-center space-y-2">
            <p className="text-sm font-medium text-slate-600">
              {todayOnly ? "今日尚未有新上架的商店傳單" : "目前沒有可顯示的傳單"}
            </p>
            <p className="text-xs text-slate-400">
              系統每日僅同步當日有更新傳單的商店，優惠持續未更新的商店會自動跳過。
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {flyers.map((flyer) => {
              const isGenerating = generatingId === flyer.id;
              const isDeleting = Boolean(deletingIds[flyer.id]);
              const isTodayUpdated = Boolean(todayDate && flyer.valid_from === todayDate);

              return (
                <article
                  key={flyer.id}
                  className="flex items-start gap-3 px-3 py-2.5 transition hover:bg-slate-50/70"
                >
                  {flyer.thumbnail_url && (
                    <a
                      href={flyer.flyer_url}
                      target="_blank"
                      rel="noreferrer"
                      className="h-16 w-14 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 sm:h-18 sm:w-16"
                    >
                      <img
                        src={flyer.thumbnail_url}
                        alt={flyer.merchant}
                        loading="lazy"
                        className="h-full w-full object-cover"
                        onError={(e) => {
                          (e.currentTarget.parentElement as HTMLElement).style.display = "none";
                        }}
                      />
                    </a>
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {flyer.merchant_logo && (
                        <img
                          src={flyer.merchant_logo}
                          alt=""
                          loading="lazy"
                          className="h-4 w-4 shrink-0 rounded-xs object-contain"
                          onError={(e) => {
                            e.currentTarget.style.display = "none";
                          }}
                        />
                      )}
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold leading-none text-slate-800">
                        {flyer.merchant}
                      </span>
                      {isTodayUpdated && (
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium leading-none text-emerald-700">
                          今日更新
                        </span>
                      )}
                      <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium leading-none text-amber-800">
                        優惠期 {formatShortPeriod(flyer.valid_from, flyer.valid_to)}
                      </span>
                      {flyer.categories.slice(0, 2).map((cat) => (
                        <span
                          key={cat}
                          className="hidden sm:inline-block rounded bg-slate-50 border border-slate-200/70 px-1.5 py-0.5 text-[10px] leading-none text-slate-500"
                        >
                          {CATEGORY_LABELS[cat] ?? cat}
                        </span>
                      ))}
                    </div>

                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <h3 className="text-[13px] sm:text-sm font-semibold leading-snug text-slate-900">
                          <a
                            href={flyer.flyer_url}
                            target="_blank"
                            rel="noreferrer"
                            className="hover:text-indigo-700 hover:underline break-words"
                          >
                            {flyer.merchant} — {flyer.name}
                          </a>
                        </h3>
                        <p className="text-[11px] text-slate-500 font-mono">
                          {flyer.valid_from} 至 {flyer.valid_to}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1 pt-0.5">
                        <button
                          type="button"
                          disabled={isGenerating}
                          onClick={() => void handleGenerate(flyer)}
                          title="讀取傳單商品並由 Gemini 生成帖文"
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
                          onClick={() => void handleDelete(flyer)}
                          title="刪除"
                          aria-label="刪除傳單"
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
            })}
          </div>
        )}
      </div>

      {/* Pagination Bar */}
      {!loading && total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-600 shadow-xs">
          <div className="flex items-center gap-2">
            <span>共 {total} 份傳單</span>
            <select
              aria-label="每頁顯示數量"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs focus:border-slate-900 focus:outline-none"
            >
              {PAGE_SIZE_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  每頁 {n} 則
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
                aria-label="上一頁"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              {pageNumbers.map((p, idx) =>
                p === "ellipsis" ? (
                  <span key={`e-${idx}`} className="px-1 text-slate-400">
                    …
                  </span>
                ) : (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPage(p)}
                    className={`inline-flex h-7 min-w-7 items-center justify-center rounded-lg px-2 text-xs font-medium transition ${
                      p === page
                        ? "bg-slate-900 text-white"
                        : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {p}
                  </button>
                )
              )}
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label="下一頁"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
