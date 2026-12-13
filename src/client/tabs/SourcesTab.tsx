import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  Gauge,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  ALLOWED_FREQUENCIES,
  FREQUENCY_LABELS,
  type DataSource,
  type FrequencyMinutes,
  type QuotaEstimate,
} from "../../shared/types";
import { api } from "../api";
import { formatRelativeTime, formatVancouverTime } from "../utils";

type SortKey = "name" | "frequency" | "last_fetched" | "enabled" | "status";

interface SourcesTabProps {
  sources: DataSource[];
  crawlerEnabled: boolean;
  quota: QuotaEstimate;
  onRefresh: () => Promise<void>;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function SourcesTab({
  sources,
  crawlerEnabled,
  quota,
  onRefresh,
  notify,
}: SourcesTabProps) {
  const [togglingMaster, setTogglingMaster] = useState(false);
  const [crawlingAll, setCrawlingAll] = useState(false);
  const [crawlingId, setCrawlingId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  // Search & Sort
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>("enabled");

  const filteredSources = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? sources.filter(
          (s) => s.name.toLowerCase().includes(q) || s.url.toLowerCase().includes(q)
        )
      : [...sources];

    list.sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "frequency") return a.frequency_minutes - b.frequency_minutes;
      if (sortBy === "last_fetched") {
        const tA = a.last_fetched_at ? Date.parse(a.last_fetched_at) : 0;
        const tB = b.last_fetched_at ? Date.parse(b.last_fetched_at) : 0;
        return tB - tA;
      }
      if (sortBy === "status") {
        const rank = (s: DataSource) =>
          s.last_status === "error" ? 0 : s.last_status === "ok" ? 1 : 2;
        return rank(a) - rank(b) || a.name.localeCompare(b.name);
      }
      // Default: enabled first, then alphabetical
      return Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name);
    });

    return list;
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

  const quotaColor =
    quota.status === "safe"
      ? "border-emerald-200 bg-emerald-50/70"
      : quota.status === "warning"
        ? "border-amber-200 bg-amber-50/70"
        : "border-rose-200 bg-rose-50/70";

  return (
    <div className="space-y-4">
      {/* Compact Header Bar with Search, Sort, and Icon Action Buttons */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                crawlerEnabled ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
              }`}
            />
            <h2 className="text-sm font-semibold text-slate-900">
              資料來源 ({quota.enabledSourcesCount}/{sources.length} 啟用)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Search */}
            <div className="relative w-48 sm:w-60">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜尋來源名稱或網址..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
              />
            </div>

            {/* Sort */}
            <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <ArrowUpDown className="h-3.5 w-3.5 text-slate-500" />
              <select
                aria-label="排序方式"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                className="bg-transparent text-xs font-medium text-slate-700 focus:outline-none"
              >
                <option value="enabled">啟用優先</option>
                <option value="name">名稱 A–Z</option>
                <option value="frequency">更新頻率</option>
                <option value="last_fetched">上次抓取</option>
                <option value="status">異常優先</option>
              </select>
            </div>

            {/* Toggle Global Auto-Crawl Icon Button */}
            <button
              type="button"
              disabled={togglingMaster}
              onClick={() => void handleToggleMaster()}
              title={crawlerEnabled ? "暫停自動更新排程" : "啟動自動更新排程"}
              aria-label={crawlerEnabled ? "暫停自動更新排程" : "啟動自動更新排程"}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-xl border transition ${
                crawlerEnabled
                  ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                  : "border-emerald-300 bg-emerald-600 text-white hover:bg-emerald-700"
              }`}
            >
              {crawlerEnabled ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>

            {/* Manual Crawl All Icon Button */}
            <button
              type="button"
              disabled={crawlingAll}
              onClick={() => void handleCrawlAll()}
              title="手動更新全部啟用來源"
              aria-label="手動更新全部啟用來源"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${crawlingAll ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Compact Free-Tier Quota Guard Strip */}
        <div className={`rounded-xl border px-3 py-2.5 ${quotaColor}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-slate-900">
              {quota.status === "safe" ? (
                <ShieldCheck className="h-4 w-4 text-emerald-700" />
              ) : (
                <AlertTriangle
                  className={`h-4 w-4 ${
                    quota.status === "warning" ? "text-amber-700" : "text-rose-700"
                  }`}
                />
              )}
              <span>Cloudflare 免費額度</span>
              <span className="font-mono text-[11px] font-normal text-slate-600">
                · 請求 {quota.workerRequestPct}% · 子請求 {quota.peakSubrequestsPerCron}/50 · D1 寫入{" "}
                {quota.d1WritesPct}%
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-600">
              <Gauge className="h-3.5 w-3.5" />
              Cron {quota.cronTriggerCount}/{quota.cronTriggerLimit}
            </span>
          </div>
          {quota.warnings.length > 0 && (
            <div className="mt-1.5 space-y-0.5 text-[11px] font-medium text-rose-800">
              {quota.warnings.map((w, idx) => (
                <p key={idx}>⚠️ {w}</p>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Sources Table (No type badges, no default channel column, no edit/delete buttons) */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500">
              <tr>
                <th className="px-4 py-2.5">資料來源</th>
                <th className="px-4 py-2.5">更新頻率</th>
                <th className="px-4 py-2.5">狀態</th>
                <th className="px-4 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredSources.map((src) => {
                const isBusy = updatingId === src.id || crawlingId === src.id;
                return (
                  <tr
                    key={src.id}
                    className={`transition hover:bg-slate-50/70 ${!src.enabled ? "opacity-55" : ""}`}
                  >
                    <td className="px-4 py-3">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900">{src.name}</div>
                        <p className="mt-0.5 max-w-md truncate text-[11px] text-slate-400">
                          {src.url}
                        </p>
                        {src.last_error && (
                          <p className="mt-1 max-w-lg truncate text-[11px] text-rose-600" title={src.last_error}>
                            {src.last_error}
                          </p>
                        )}
                      </div>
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
                        <span
                          className="text-slate-700"
                          title={formatVancouverTime(src.last_fetched_at)}
                        >
                          {formatRelativeTime(src.last_fetched_at)}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        +{src.last_new_count} · 累計 {src.total_fetched_count}
                      </p>
                    </td>

                    <td className="px-4 py-3 whitespace-nowrap text-right">
                      <div className="inline-flex items-center gap-1.5">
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
              {filteredSources.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-xs text-slate-400">
                    找不到符合條件的資料來源
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
