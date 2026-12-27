import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Eraser,
  Pause,
  Play,
  RefreshCw,
  Search,
  Tag,
} from "lucide-react";
import {
  ALLOWED_FREQUENCIES,
  FREQUENCY_LABELS,
  PRESET_SOURCE_CATEGORIES,
  type DataSource,
  type FrequencyMinutes,
} from "../../shared/types";
import { api } from "../api";
import { formatRelativeTime, formatVancouverTime } from "../utils";

type SortKey = "category" | "name" | "frequency" | "last_fetched" | "status";

const SOURCES_SORT_STORAGE_KEY = "yvr_sources_sort_by";
const VALID_SORT_KEYS: readonly SortKey[] = [
  "category",
  "name",
  "frequency",
  "last_fetched",
  "status",
];

function readStoredSortBy(): SortKey {
  try {
    const raw = window.localStorage.getItem(SOURCES_SORT_STORAGE_KEY);
    if (raw && VALID_SORT_KEYS.includes(raw as SortKey)) {
      return raw as SortKey;
    }
  } catch {
    // Ignore storage access errors
  }
  return "category";
}

function getCategoryBadgeStyle(category: string): string {
  switch (category) {
    case "時事":
      return "border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100";
    case "氣象":
      return "border-cyan-200 bg-cyan-50 text-cyan-800 hover:bg-cyan-100";
    case "活動":
      return "border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-100";
    case "交通":
      return "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100";
    case "購物":
      return "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100";
    case "餐飲":
      return "border-orange-200 bg-orange-50 text-orange-800 hover:bg-orange-100";
    case "旅遊":
      return "border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100";
    case "影視":
      return "border-pink-200 bg-pink-50 text-pink-800 hover:bg-pink-100";
    default:
      return category
        ? "border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200/80"
        : "border-dashed border-slate-300 bg-white text-slate-400 hover:border-slate-400 hover:text-slate-600";
  }
}

interface SourcesTabProps {
  sources: DataSource[];
  crawlerEnabled: boolean;
  onRefresh: () => Promise<void>;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function SourcesTab({
  sources,
  crawlerEnabled,
  onRefresh,
  notify,
}: SourcesTabProps) {
  const [togglingMaster, setTogglingMaster] = useState(false);
  const [crawlingAll, setCrawlingAll] = useState(false);
  const [crawlingId, setCrawlingId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>(() => readStoredSortBy());
  const [showPaused, setShowPaused] = useState(false);

  // Collect preset categories + any custom categories already used across sources
  const allCategorySuggestions = useMemo(() => {
    const set = new Set<string>(PRESET_SOURCE_CATEGORIES);
    for (const s of sources) {
      const cat = (s.category ?? "").trim();
      if (cat) set.add(cat);
    }
    return [...set];
  }, [sources]);

  function handleSortChange(next: SortKey) {
    setSortBy(next);
    try {
      window.localStorage.setItem(SOURCES_SORT_STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors
    }
  }

  const { activeSources, pausedSources } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? sources.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.url.toLowerCase().includes(q) ||
            (s.category ?? "").toLowerCase().includes(q)
        )
      : [...sources];

    list.sort((a, b) => {
      if (sortBy === "category") {
        const catA = (a.category ?? "").trim();
        const catB = (b.category ?? "").trim();
        if (!catA && catB) return 1;
        if (catA && !catB) return -1;
        if (catA !== catB) {
          const idxA = PRESET_SOURCE_CATEGORIES.indexOf(catA);
          const idxB = PRESET_SOURCE_CATEGORIES.indexOf(catB);
          if (idxA !== -1 && idxB !== -1) return idxA - idxB;
          if (idxA !== -1) return -1;
          if (idxB !== -1) return 1;
          return catA.localeCompare(catB, "zh-Hant");
        }
        return a.name.localeCompare(b.name);
      }
      if (sortBy === "frequency") {
        return a.frequency_minutes - b.frequency_minutes || a.name.localeCompare(b.name);
      }
      if (sortBy === "last_fetched") {
        const tA = a.last_fetched_at ? Date.parse(a.last_fetched_at) : 0;
        const tB = b.last_fetched_at ? Date.parse(b.last_fetched_at) : 0;
        return tB - tA || a.name.localeCompare(b.name);
      }
      if (sortBy === "status") {
        const rank = (s: DataSource) =>
          s.last_status === "error" ? 0 : s.last_status === "ok" ? 1 : 2;
        return rank(a) - rank(b) || a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });

    return {
      activeSources: list.filter((s) => Boolean(s.enabled)),
      pausedSources: list.filter((s) => !s.enabled),
    };
  }, [sources, search, sortBy]);

  async function handleToggleMaster() {
    setTogglingMaster(true);
    try {
      const res = await api.toggleCrawler(!crawlerEnabled);
      notify("info", res.crawlerEnabled ? "已啟動自動更新排程" : "已暫停自動更新排程");
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "切換狀態失敗");
    } finally {
      setTogglingMaster(false);
    }
  }

  async function handleCrawlAll() {
    setCrawlingAll(true);
    try {
      const res = await api.crawlAllSources();
      notify(
        "success",
        `已抓取 ${res.crawledCount} 個啟用來源，新增 ${res.totalNewItems} 則資訊`
      );
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "手動抓取失敗");
    } finally {
      setCrawlingAll(false);
    }
  }

  async function handleCrawlOne(src: DataSource) {
    setCrawlingId(src.id);
    try {
      const res = await api.crawlSource(src.id);
      if (res.ok) {
        notify(
          "success",
          `「${src.name}」完成：新增 ${res.result.insertedCount} 則（重複 ${res.result.skippedDuplicates}）`
        );
      } else {
        notify("error", `「${src.name}」失敗：${res.result.error}`);
      }
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "抓取失敗");
    } finally {
      setCrawlingId(null);
    }
  }

  async function handleQuickFreqChange(src: DataSource, freq: FrequencyMinutes) {
    setUpdatingId(src.id);
    try {
      await api.updateSource(src.id, { frequency_minutes: freq });
      notify("success", `「${src.name}」頻率已改為每 ${FREQUENCY_LABELS[freq]}`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新頻率失敗");
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleQuickCategoryChange(src: DataSource, nextCategory: string) {
    const cleaned = nextCategory.trim().slice(0, 24);
    if (cleaned === (src.category ?? "").trim()) return;
    setUpdatingId(src.id);
    try {
      await api.updateSource(src.id, { category: cleaned });
      notify(
        "success",
        cleaned ? `「${src.name}」類別已設為「${cleaned}」` : `已清除「${src.name}」類別`
      );
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新類別失敗");
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleQuickToggleSource(src: DataSource) {
    setUpdatingId(src.id);
    try {
      await api.updateSource(src.id, { enabled: !src.enabled });
      notify("info", `已${src.enabled ? "暫停" : "啟用"}「${src.name}」`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新狀態失敗");
    } finally {
      setUpdatingId(null);
    }
  }

  function renderSourceList(list: DataSource[], emptyText: string, showMobileTitle = false) {
    return (
      <>
        {/* Mobile Cards (< md) */}
        <div className="space-y-2.5 md:hidden">
          {showMobileTitle && (
            <div className="px-1 text-xs font-semibold text-slate-600">
              資料來源 ({list.length})
            </div>
          )}
          {list.map((src) => {
            const isBusy = updatingId === src.id || crawlingId === src.id;
            return (
              <div
                key={src.id}
                className={`rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-2.5 ${
                  !src.enabled ? "opacity-75" : ""
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          src.last_status === "ok"
                            ? "bg-emerald-500"
                            : src.last_status === "error"
                              ? "bg-rose-500"
                              : "bg-slate-300"
                        }`}
                      />
                      <span className="truncate text-xs font-semibold text-slate-900">
                        {src.name}
                      </span>
                    </div>
                    <CategoryTagEditor
                      value={src.category ?? ""}
                      suggestions={allCategorySuggestions}
                      disabled={isBusy}
                      align="right"
                      onSave={(cat) => void handleQuickCategoryChange(src, cat)}
                    />
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-slate-400">{src.url}</p>
                  {(src.consecutive_failures ?? 0) >= 5 && (
                    <span className="mt-1 inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                      連續失敗 {src.consecutive_failures} 次 · 已自動降頻 6 小時
                    </span>
                  )}
                  {src.last_error && (
                    <p className="mt-1 text-[11px] text-rose-600 break-words">{src.last_error}</p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <select
                      aria-label={`${src.name} 更新頻率`}
                      disabled={isBusy}
                      value={src.frequency_minutes}
                      onChange={(e) =>
                        void handleQuickFreqChange(src, Number(e.target.value) as FrequencyMinutes)
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800"
                    >
                      {ALLOWED_FREQUENCIES.map((freq) => (
                        <option key={freq} value={freq}>
                          每 {FREQUENCY_LABELS[freq]}
                        </option>
                      ))}
                    </select>
                    <span className="truncate text-[11px] text-slate-500">
                      {formatRelativeTime(src.last_fetched_at)} (+{src.last_new_count})
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleQuickToggleSource(src)}
                      title={src.enabled ? "暫停來源" : "啟用來源"}
                      aria-label={src.enabled ? "暫停來源" : "啟用來源"}
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border ${
                        src.enabled
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-slate-200 bg-slate-100 text-slate-500"
                      }`}
                    >
                      {src.enabled ? (
                        <Pause className="h-3.5 w-3.5" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleCrawlOne(src)}
                      title="立即抓取"
                      aria-label="立即抓取"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${crawlingId === src.id ? "animate-spin" : ""}`}
                      />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          {list.length === 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white py-8 text-center text-xs text-slate-400">
              {emptyText}
            </div>
          )}
        </div>

        {/* Desktop Table (>= md) */}
        <div className="hidden md:block rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="overflow-visible">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 rounded-tl-2xl">資料來源 ({list.length})</th>
                  <th className="px-4 py-2.5">類別</th>
                  <th className="px-4 py-2.5">更新頻率</th>
                  <th className="px-4 py-2.5">狀態</th>
                  <th className="px-4 py-2.5 text-right rounded-tr-2xl">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.map((src) => {
                  const isBusy = updatingId === src.id || crawlingId === src.id;
                  return (
                    <tr
                      key={src.id}
                      className={`transition hover:bg-slate-50/70 ${!src.enabled ? "opacity-75" : ""}`}
                    >
                      <td className="px-4 py-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900">{src.name}</span>
                            {(src.consecutive_failures ?? 0) >= 5 && (
                              <span
                                title="連續抓取失敗達 5 次以上，排程已自動降頻至至少每 6 小時重試，重新啟用或抓取成功後恢復正常"
                                className="inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
                              >
                                連敗 {src.consecutive_failures} 次 · 已降頻 6h
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 max-w-md truncate text-[11px] text-slate-400">
                            {src.url}
                          </p>
                          {src.last_error && (
                            <p
                              className="mt-1 max-w-lg truncate text-[11px] text-rose-600"
                              title={src.last_error}
                            >
                              {src.last_error}
                            </p>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <CategoryTagEditor
                          value={src.category ?? ""}
                          suggestions={allCategorySuggestions}
                          disabled={isBusy}
                          onSave={(cat) => void handleQuickCategoryChange(src, cat)}
                        />
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <select
                          aria-label={`${src.name} 更新頻率`}
                          disabled={isBusy}
                          value={src.frequency_minutes}
                          onChange={(e) =>
                            void handleQuickFreqChange(src, Number(e.target.value) as FrequencyMinutes)
                          }
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none"
                        >
                          {ALLOWED_FREQUENCIES.map((freq) => (
                            <option key={freq} value={freq}>
                              每 {FREQUENCY_LABELS[freq]}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              src.last_status === "ok"
                                ? "bg-emerald-500"
                                : src.last_status === "error"
                                  ? "bg-rose-500"
                                  : "bg-slate-300"
                            }`}
                          />
                          <span className="text-slate-700">
                            {formatRelativeTime(src.last_fetched_at)}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          新增 {src.last_new_count}
                          {src.next_fetch_at && src.enabled
                            ? ` · 下次 ${formatVancouverTime(src.next_fetch_at)}`
                            : ""}
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleQuickToggleSource(src)}
                            title={src.enabled ? "暫停來源" : "啟用來源"}
                            aria-label={src.enabled ? "暫停來源" : "啟用來源"}
                            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                              src.enabled
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                                : "border-slate-200 bg-slate-100 text-slate-500 hover:bg-slate-200"
                            }`}
                          >
                            {src.enabled ? (
                              <Pause className="h-3.5 w-3.5" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleCrawlOne(src)}
                            title="立即抓取"
                            aria-label="立即抓取"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${crawlingId === src.id ? "animate-spin" : ""}`}
                            />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {list.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-400">
                      {emptyText}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </>
    );
  }

  return (
    <div className="space-y-4">
      {/* Compact Responsive Toolbar: Search + Sort + Master Pause/Play & Crawl All Buttons */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜尋來源名稱、類別或網址..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex min-w-0 flex-1 sm:flex-none sm:inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              <select
                aria-label="排序方式"
                value={sortBy}
                onChange={(e) => handleSortChange(e.target.value as SortKey)}
                className="min-w-0 flex-1 sm:flex-none bg-transparent text-xs font-medium text-slate-700 focus:outline-none"
              >
                <option value="category">類別排序</option>
                <option value="name">名稱 A–Z</option>
                <option value="frequency">更新頻率</option>
                <option value="last_fetched">上次抓取</option>
                <option value="status">異常優先</option>
              </select>
            </div>

            <button
              type="button"
              disabled={togglingMaster}
              onClick={() => void handleToggleMaster()}
              title={crawlerEnabled ? "暫停自動更新排程" : "啟動自動更新排程"}
              aria-label={crawlerEnabled ? "暫停自動更新排程" : "啟動自動更新排程"}
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition ${
                crawlerEnabled
                  ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                  : "border-emerald-300 bg-emerald-600 text-white hover:bg-emerald-700"
              }`}
            >
              {crawlerEnabled ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>

            <button
              type="button"
              disabled={crawlingAll}
              onClick={() => void handleCrawlAll()}
              title="手動更新全部啟用來源"
              aria-label="手動更新全部啟用來源"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${crawlingAll ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Active Sources */}
      {renderSourceList(activeSources, "找不到符合條件的啟用資料來源", true)}

      {/* Bottom Collapsible Paused Sources Section (hidden by default) */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <button
          type="button"
          onClick={() => setShowPaused((prev) => !prev)}
          className={`flex w-full items-center justify-between gap-2 bg-slate-50 px-4 py-2.5 text-left transition hover:bg-slate-100/80 ${
            showPaused ? "rounded-t-2xl" : "rounded-2xl"
          }`}
        >
          <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
            <Pause className="h-3.5 w-3.5 text-slate-500" />
            已暫停更新的資料來源
            <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
              {pausedSources.length}
            </span>
          </span>
          {showPaused ? (
            <ChevronDown className="h-4 w-4 text-slate-500" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-500" />
          )}
        </button>

        {showPaused && (
          <div className="border-t border-slate-200 p-3">
            {renderSourceList(pausedSources, "目前沒有暫停更新的資料來源")}
          </div>
        )}
      </div>
    </div>
  );
}

function CategoryTagEditor({
  value,
  suggestions,
  disabled,
  align = "left",
  onSave,
}: {
  value: string;
  suggestions: string[];
  disabled: boolean;
  align?: "left" | "right";
  onSave: (nextCategory: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [open]);

  function commit(nextVal: string) {
    setOpen(false);
    onSave(nextVal.trim());
  }

  return (
    <div ref={rootRef} className="relative inline-block shrink-0">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setDraft(value);
          setOpen((v) => !v);
        }}
        title="設定類別標籤"
        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-50 ${getCategoryBadgeStyle(
          value
        )}`}
      >
        <Tag className="h-2.5 w-2.5 shrink-0" />
        <span>{value || "類別"}</span>
      </button>

      {open && (
        <div
          className={`absolute ${
            align === "right" ? "right-0" : "left-0"
          } z-30 mt-1.5 w-52 rounded-xl border border-slate-200 bg-white p-2.5 shadow-xl space-y-2`}
        >
          <div className="flex flex-wrap gap-1">
            {suggestions.map((cat) => {
              const active = value === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => commit(cat)}
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
                    active
                      ? "border-slate-900 bg-slate-900 text-white"
                      : getCategoryBadgeStyle(cat)
                  }`}
                >
                  {cat}
                </button>
              );
            })}
            {value && (
              <button
                type="button"
                onClick={() => commit("")}
                title="清除類別"
                aria-label="清除類別"
                className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
              >
                <Eraser className="h-3 w-3" />
              </button>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              commit(draft);
            }}
            className="flex items-center gap-1"
          >
            <input
              type="text"
              autoFocus
              maxLength={24}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setOpen(false);
              }}
              placeholder="輸入自定類別..."
              className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2 py-1 text-xs focus:border-slate-900 focus:outline-none"
            />
            <button
              type="submit"
              title="套用類別"
              aria-label="套用類別"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800"
            >
              <Check className="h-3 w-3" />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
