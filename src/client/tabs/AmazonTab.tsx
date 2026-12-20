import { useCallback, useEffect, useRef, useState } from "react";
import {
  CalendarClock,
  Flame,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  TrendingDown,
  Zap,
} from "lucide-react";
import type { AmazonDeal, AmazonDealFeedKey } from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";

type FeedFilterKey = "all" | AmazonDealFeedKey;

const FEED_COLUMNS: ReadonlyArray<{
  key: AmazonDealFeedKey;
  label: string;
  shortLabel: string;
  cadenceHint: string;
  badgeClass: string;
  headerBg: string;
}> = [
  {
    key: "popular",
    label: "熱門商品",
    shortLabel: "熱門",
    cadenceHint: "每 1 小時自動更新",
    badgeClass: "bg-amber-100 text-amber-800",
    headerBg: "bg-amber-50/70 border-amber-200/80 text-amber-950",
  },
  {
    key: "recent",
    label: "即時降價",
    shortLabel: "即時降價",
    cadenceHint: "每 10 分鐘自動更新",
    badgeClass: "bg-rose-100 text-rose-800",
    headerBg: "bg-rose-50/70 border-rose-200/80 text-rose-950",
  },
  {
    key: "daily",
    label: "每日降價",
    shortLabel: "每日降價",
    cadenceHint: "每 6 小時自動更新",
    badgeClass: "bg-indigo-100 text-indigo-800",
    headerBg: "bg-indigo-50/70 border-indigo-200/80 text-indigo-950",
  },
];

const VANCOUVER_CLOCK_FMT = new Intl.DateTimeFormat("zh-Hant-CA", {
  timeZone: "America/Vancouver",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatDealTime(iso: string, todayDate: string, pubDateVancouver: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (pubDateVancouver === todayDate) {
    return VANCOUVER_CLOCK_FMT.format(d);
  }
  return formatVancouverTime(iso);
}

interface AmazonTabProps {
  refreshSignal: number;
  removedDealNotice?: { seq: number; ids: string[] };
  onOpenAmazonEditor: (deal: AmazonDeal | null) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function AmazonTab({
  refreshSignal,
  removedDealNotice,
  onOpenAmazonEditor,
  notify,
}: AmazonTabProps) {
  const [dealsByFeed, setDealsByFeed] = useState<Record<AmazonDealFeedKey, AmazonDeal[]>>({
    popular: [],
    recent: [],
    daily: [],
  });
  const [todayDate, setTodayDate] = useState("");
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const [search, setSearch] = useState("");
  const [feedFilter, setFeedFilter] = useState<FeedFilterKey>("all");
  const [mobileFeedTab, setMobileFeedTab] = useState<AmazonDealFeedKey>("popular");
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});

  const fetchSeqRef = useRef(0);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const prevRemovedSeqRef = useRef<number>(removedDealNotice?.seq ?? 0);

  const loadDeals = useCallback(
    async (options?: { silent?: boolean }) => {
      const seq = ++fetchSeqRef.current;
      if (!options?.silent) {
        setLoading(true);
      }
      try {
        const res = await api.getAmazonDeals({
          search: search.trim() || undefined,
        });
        if (seq !== fetchSeqRef.current) return;
        const filterVisible = (list: AmazonDeal[]) =>
          list.filter((d) => !hiddenIdsRef.current.has(d.id));
        setDealsByFeed({
          popular: filterVisible(res.popular),
          recent: filterVisible(res.recent),
          daily: filterVisible(res.daily),
        });
        setTodayDate(res.todayDate);
        setLastSyncedAt(res.lastSyncedAt);
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        if (!options?.silent) {
          notify("error", err instanceof Error ? err.message : "載入 Amazon 優惠清單失敗");
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [search, notify]
  );

  useEffect(() => {
    const delayMs = search.trim() ? 180 : 0;
    if (delayMs === 0) {
      void loadDeals();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadDeals();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [loadDeals, refreshSignal, search]);

  // Auto-refresh every 10 minutes while visible
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadDeals({ silent: true });
      }
    }, 10 * 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [loadDeals]);

  // Immediately hide published deals at 0 ms
  useEffect(() => {
    if (!removedDealNotice || removedDealNotice.seq === prevRemovedSeqRef.current) return;
    prevRemovedSeqRef.current = removedDealNotice.seq;
    if (removedDealNotice.ids.length === 0) return;

    const idSet = new Set(removedDealNotice.ids);
    for (const id of idSet) {
      hiddenIdsRef.current.add(id);
    }
    setDealsByFeed((prev) => ({
      popular: prev.popular.filter((d) => !idSet.has(d.id)),
      recent: prev.recent.filter((d) => !idSet.has(d.id)),
      daily: prev.daily.filter((d) => !idSet.has(d.id)),
    }));
  }, [removedDealNotice]);

  async function handleManualSync() {
    setSyncing(true);
    try {
      const res = await api.syncAmazonDeals();
      const totalInserted =
        res.feeds.popular.inserted + res.feeds.recent.inserted + res.feeds.daily.inserted;
      notify(
        "success",
        `已同步 Amazon Deals（新增 ${totalInserted} 項 · 熱門 ${res.feeds.popular.fetched}、即時 ${res.feeds.recent.fetched}、每日 ${res.feeds.daily.fetched}）`
      );
      await loadDeals();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "手動同步 Amazon Deals 失敗");
    } finally {
      setSyncing(false);
    }
  }

  async function handleDeleteDeal(deal: AmazonDeal) {
    setDeletingIds((prev) => ({ ...prev, [deal.id]: true }));
    fetchSeqRef.current++;
    hiddenIdsRef.current.add(deal.id);
    try {
      const res = await api.deleteAmazonDeal(deal.id);
      const removedIds = new Set<string>([deal.id, ...(res.deletedIds ?? [])]);
      for (const id of removedIds) {
        hiddenIdsRef.current.add(id);
      }
      setDealsByFeed((prev) => ({
        popular: prev.popular.filter((d) => !removedIds.has(d.id)),
        recent: prev.recent.filter((d) => !removedIds.has(d.id)),
        daily: prev.daily.filter((d) => !removedIds.has(d.id)),
      }));
    } catch (err) {
      hiddenIdsRef.current.delete(deal.id);
      notify("error", err instanceof Error ? err.message : "刪除優惠項目失敗");
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[deal.id];
        return next;
      });
    }
  }

  function renderColumnIcon(key: AmazonDealFeedKey) {
    if (key === "popular") return <Flame className="h-4 w-4 text-amber-600 shrink-0" />;
    if (key === "recent") return <Zap className="h-4 w-4 text-rose-600 shrink-0" />;
    return <CalendarClock className="h-4 w-4 text-indigo-600 shrink-0" />;
  }

  function renderFeedColumn(col: (typeof FEED_COLUMNS)[number], visibleClassName = "") {
    const items = dealsByFeed[col.key];
    return (
      <section
        key={col.key}
        className={`flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs ${visibleClassName}`}
      >
        <div
          className={`flex items-center justify-between gap-2 border-b px-3.5 py-2.5 ${col.headerBg}`}
          title={col.cadenceHint}
        >
          <div className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold">
            {renderColumnIcon(col.key)}
            <span>{col.label}</span>
          </div>
          <span className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${col.badgeClass}`}>
            {items.length}
          </span>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-12 text-xs text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            載入中...
          </div>
        ) : items.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-400">
            {search.trim() ? "找不到符合搜尋條件的商品" : "今日暫無符合條件的優惠商品"}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {items.map((deal) => {
              const isDeleting = Boolean(deletingIds[deal.id]);
              const targetLink = deal.amazon_url || deal.camel_url;
              const timeText = formatDealTime(deal.pub_date, todayDate, deal.pub_date_vancouver);

              return (
                <article
                  key={deal.id}
                  className="px-3 py-2.5 transition hover:bg-slate-50/70 space-y-1.5"
                >
                  {/* Price, Discount & Time Row */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {deal.discount_pct !== null && deal.discount_pct >= 1 && (
                      <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                        -{Math.round(deal.discount_pct)}%
                      </span>
                    )}
                    {deal.deal_badge && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-800">
                        {deal.deal_badge}
                      </span>
                    )}
                    {deal.current_price && (
                      <span className="font-mono text-xs font-bold text-emerald-700">
                        {deal.current_price}
                      </span>
                    )}
                    {deal.original_price && (
                      <span className="font-mono text-[11px] text-slate-400 line-through">
                        {deal.original_price}
                      </span>
                    )}
                    <span
                      className="ml-auto shrink-0 whitespace-nowrap font-mono text-[10px] text-slate-400"
                      title={`發佈時間：${formatVancouverTime(deal.pub_date)}`}
                    >
                      {timeText}
                    </span>
                  </div>

                  {/* Title & Action Buttons */}
                  <div className="flex items-start justify-between gap-2">
                    <a
                      href={targetLink}
                      target="_blank"
                      rel="noreferrer"
                      className="min-w-0 flex-1 text-[13px] font-medium leading-snug text-slate-900 hover:text-indigo-700 hover:underline line-clamp-2 break-words"
                    >
                      {deal.title}
                    </a>

                    <div className="flex shrink-0 items-center gap-1 pt-0.5">
                      <a
                        href={deal.camel_url}
                        target="_blank"
                        rel="noreferrer"
                        title="查看 CamelCamelCamel 歷史價格走勢"
                        aria-label="查看 CamelCamelCamel 價格走勢"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-700"
                      >
                        <TrendingDown className="h-3.5 w-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() => onOpenAmazonEditor(deal)}
                        title="以此商品生成 Amazon 帖文"
                        aria-label="以此商品生成 Amazon 帖文"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => void handleDeleteDeal(deal)}
                        title="刪除此優惠"
                        aria-label="刪除此優惠"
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
                </article>
              );
            })}
          </div>
        )}
      </section>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toolbar: Search, RSS Filter, Sync & Manual Add (+) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2 lg:space-y-0 lg:flex lg:items-center lg:gap-2">
        <div className="flex items-center gap-2 lg:flex-1">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜尋 Amazon 商品名稱、價格或 ASIN..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-2 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleManualSync()}
            title={
              lastSyncedAt
                ? `立即同步 CamelCamelCamel RSS（上次更新：${formatVancouverTime(lastSyncedAt)}）`
                : "立即同步 CamelCamelCamel RSS"
            }
            aria-label="立即同步 Amazon Deals"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => onOpenAmazonEditor(null)}
            title="新增 Amazon 帖文"
            aria-label="新增 Amazon 帖文"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="篩選 Amazon RSS 來源"
            value={feedFilter}
            onChange={(e) => {
              const next = e.target.value as FeedFilterKey;
              setFeedFilter(next);
              if (next !== "all") {
                setMobileFeedTab(next);
              }
            }}
            className="min-w-0 flex-1 lg:flex-none rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="all">全部清單（左中右三欄）</option>
            <option value="popular">熱門商品 ({dealsByFeed.popular.length})</option>
            <option value="recent">即時降價 ({dealsByFeed.recent.length})</option>
            <option value="daily">每日降價 ({dealsByFeed.daily.length})</option>
          </select>

          {lastSyncedAt && (
            <span className="hidden xl:inline shrink-0 font-mono text-[11px] text-slate-400">
              {formatVancouverTime(lastSyncedAt)}
            </span>
          )}

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleManualSync()}
            title={
              lastSyncedAt
                ? `立即同步全部 3 個 RSS（即時 10 分鐘／熱門 1 小時／每日 6 小時 · 上次：${formatVancouverTime(lastSyncedAt)}）`
                : "立即同步全部 3 個 CamelCamelCamel RSS"
            }
            aria-label="立即同步 Amazon Deals"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => onOpenAmazonEditor(null)}
            title="新增 Amazon 帖文"
            aria-label="新增 Amazon 帖文"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Mobile Segmented Switcher when viewing All feeds */}
      {feedFilter === "all" && (
        <div className="grid grid-cols-3 gap-1 rounded-2xl border border-slate-200 bg-white p-1 shadow-xs lg:hidden">
          {FEED_COLUMNS.map((col) => {
            const active = mobileFeedTab === col.key;
            return (
              <button
                key={col.key}
                type="button"
                onClick={() => setMobileFeedTab(col.key)}
                className={`flex items-center justify-center gap-1 rounded-xl px-2 py-2 text-xs font-semibold transition ${
                  active
                    ? "bg-slate-900 text-white shadow-2xs"
                    : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                <span className="truncate">{col.shortLabel}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                    active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {dealsByFeed[col.key].length}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 3-Column (Left: Popular, Middle: Recent Drops, Right: Daily Drops) or Single Filtered Column */}
      {feedFilter === "all" ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 lg:items-start">
          {FEED_COLUMNS.map((col) =>
            renderFeedColumn(col, mobileFeedTab === col.key ? "flex" : "hidden lg:flex")
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1">
          {FEED_COLUMNS.filter((c) => c.key === feedFilter).map((col) => renderFeedColumn(col))}
        </div>
      )}
    </div>
  );
}
