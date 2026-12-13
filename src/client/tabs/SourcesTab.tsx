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
      {/* Header Toolbar: Status + Search + Sort + Icon Buttons */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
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

          <div className="flex items-center gap-1.5">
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

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜尋來源名稱或網址..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5">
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
        </div>
      </div>

      {/* Restored Visual 4-Bar Cloudflare Workers + D1 Free-Tier Quota Guard Card */}
      <div className={`rounded-2xl border p-4 ${quotaColor}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {quota.status === "safe" ? (
              <ShieldCheck className="h-5 w-5 text-emerald-700 shrink-0" />
            ) : (
              <AlertTriangle
                className={`h-5 w-5 shrink-0 ${
                  quota.status === "warning" ? "text-amber-700" : "text-rose-700"
                }`}
              />
            )}
            <h3 className="text-sm font-semibold text-slate-900">
              Cloudflare Workers + D1 免費額度安全檢查
            </h3>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                quota.status === "safe"
                  ? "bg-emerald-200/80 text-emerald-900"
                  : quota.status === "warning"
                    ? "bg-amber-200/80 text-amber-900"
                    : "bg-rose-200/80 text-rose-900"
              }`}
            >
              {quota.status === "safe"
                ? "安全維持免費額度"
                : quota.status === "warning"
                  ? "接近建議警戒值"
                  : "超出免費額度風險"}
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-xs text-slate-600">
            <Gauge className="h-3.5 w-3.5" />
            Cron 觸發器：{quota.cronTriggerCount} / {quota.cronTriggerLimit}
          </span>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <QuotaBar
            label="每日 Worker 請求"
            value={`${quota.dailyWorkerRequestsEst.toLocaleString()} / 100,000`}
            pct={quota.workerRequestPct}
          />
          <QuotaBar
            label="單次 Cron 峰值子請求"
            value={`${quota.peakSubrequestsPerCron} / ${quota.subrequestLimitPerInvocation}`}
            pct={quota.subrequestPct}
          />
          <QuotaBar
            label="預估每日 D1 寫入列數"
            value={`${quota.dailyD1WritesEst.toLocaleString()} / 100,000`}
            pct={quota.d1WritesPct}
          />
          <QuotaBar
            label="預估每日 D1 讀取列數"
            value={`${quota.dailyD1ReadsEst.toLocaleString()} / 5,000,000`}
            pct={quota.d1ReadsPct}
          />
        </div>

        {(quota.warnings.length > 0 || quota.recommendations.length > 0) && (
          <div className="mt-3 space-y-1 text-xs">
            {quota.warnings.map((w, idx) => (
              <p key={idx} className="font-medium text-rose-800">
                ⚠️ {w}
              </p>
            ))}
            {quota.recommendations.map((r, idx) => (
              <p key={idx} className="text-slate-700">
                💡 {r}
              </p>
            ))}
          </div>
        )}
      </div>

      {/* Mobile Cards (< md) — Zero Horizontal Scroll */}
      <div className="space-y-2.5 md:hidden">
        {filteredSources.map((src) => {
          const isBusy = updatingId === src.id || crawlingId === src.id;
          return (
            <div
              key={src.id}
              className={`rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-2.5 ${
                !src.enabled ? "opacity-60" : ""
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      src.last_status === "ok"
                        ? "bg-emerald-500"
                        : src.last_status === "error"
                          ? "bg-rose-500"
                          : "bg-slate-300"
                    }`}
                  />
                  <span className="truncate text-xs font-semibold text-slate-900">{src.name}</span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-slate-400">{src.url}</p>
                {src.last_error && (
                  <p className="mt-1 text-[11px] text-rose-600 break-words">{src.last_error}</p>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                <div className="flex items-center gap-2">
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
                  <span className="text-[11px] text-slate-500">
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
                    {src.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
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
        {filteredSources.length === 0 && (
          <div className="rounded-2xl border border-slate-200 bg-white py-10 text-center text-xs text-slate-400">
            找不到符合條件的資料來源
          </div>
        )}
      </div>

      {/* Desktop Table (>= md) */}
      <div className="hidden md:block overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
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

function QuotaBar({ label, value, pct }: { label: string; value: string; pct: number }) {
  const clamped = Math.min(100, Math.max(0, pct));
  const barColor =
    clamped > 75 ? "bg-rose-500" : clamped > 45 ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div className="rounded-xl bg-white/85 p-2.5 border border-black/5">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-slate-600">{label}</span>
        <span className="font-mono font-semibold text-slate-800">{pct}%</span>
      </div>
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
        <div
          className={`h-full rounded-full ${barColor}`}
          style={{ width: `${Math.max(2, clamped)}%` }}
        />
      </div>
      <p className="mt-1 text-[10px] font-mono text-slate-500">{value}</p>
    </div>
  );
}
