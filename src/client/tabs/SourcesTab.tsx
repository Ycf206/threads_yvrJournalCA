import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  FlaskConical,
  Gauge,
  Globe,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Rss,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import {
  ALLOWED_FREQUENCIES,
  FREQUENCY_LABELS,
  type Channel,
  type DataSource,
  type FrequencyMinutes,
  type QuotaEstimate,
  type SourceConfig,
  type SourceType,
} from "../../shared/types";
import { api } from "../api";
import { formatRelativeTime, formatVancouverTime } from "../utils";

interface SourcesTabProps {
  sources: DataSource[];
  channels: Channel[];
  crawlerEnabled: boolean;
  quota: QuotaEstimate;
  onRefresh: () => Promise<void>;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

const SOURCE_PRESETS: Array<{
  label: string;
  name: string;
  type: SourceType;
  url: string;
  fallback_url?: string;
  frequency_minutes: FrequencyMinutes;
  config: SourceConfig;
}> = [
  {
    label: "604 Now RSS",
    name: "604 Now (溫哥華資訊)",
    type: "rss",
    url: "https://604now.com/feed/",
    frequency_minutes: 60,
    config: { maxItems: 15 },
  },
  {
    label: "TransLink News",
    name: "TransLink The Buzzer",
    type: "rss",
    url: "https://buzzer.translink.ca/feed/",
    fallback_url: "https://www.translink.ca/news",
    frequency_minutes: 60,
    config: { maxItems: 12 },
  },
  {
    label: "RedFlagDeals Hot Deals",
    name: "RedFlagDeals Hot Deals",
    type: "rss",
    url: "https://forums.redflagdeals.com/feed/forum/9",
    fallback_url: "https://forums.redflagdeals.com/hot-deals-f9/",
    frequency_minutes: 60,
    config: { maxItems: 20 },
  },
  {
    label: "Global News BC RSS",
    name: "Global News BC (溫哥華本地新聞)",
    type: "rss",
    url: "https://globalnews.ca/bc/feed/",
    frequency_minutes: 60,
    config: { maxItems: 15 },
  },
  {
    label: "CBC BC RSS",
    name: "CBC British Columbia News",
    type: "rss",
    url: "https://www.cbc.ca/cmlink/rss-canada-britishcolumbia",
    fallback_url: "https://www.cbc.ca/webfeed/rss/rss-canada-britishcolumbia",
    frequency_minutes: 60,
    config: { maxItems: 15 },
  },
  {
    label: "Amazon.ca 優惠 (Creators API)",
    name: "Amazon.ca 精選特價",
    type: "amazon",
    url: "https://www.amazon.ca",
    frequency_minutes: 360,
    config: {
      keywords: "deals",
      searchIndex: "Electronics",
      minSavingPercent: 20,
      maxItems: 10,
      marketplace: "www.amazon.ca",
    },
  },
];

export function SourcesTab({
  sources,
  channels,
  crawlerEnabled,
  quota,
  onRefresh,
  notify,
}: SourcesTabProps) {
  const [togglingMaster, setTogglingMaster] = useState(false);
  const [crawlingAll, setCrawlingAll] = useState(false);
  const [crawlingId, setCrawlingId] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<DataSource | null>(null);
  const [formName, setFormName] = useState("");
  const [formType, setFormType] = useState<SourceType>("rss");
  const [formUrl, setFormUrl] = useState("");
  const [formFallbackUrl, setFormFallbackUrl] = useState("");
  const [formChannelId, setFormChannelId] = useState("");
  const [formFreq, setFormFreq] = useState<FrequencyMinutes>(60);
  const [formEnabled, setFormEnabled] = useState(true);
  const [formMaxItems, setFormMaxItems] = useState(15);
  const [formLinkPattern, setFormLinkPattern] = useState("");
  const [formExcludePattern, setFormExcludePattern] = useState("");
  // Amazon config fields
  const [formKeywords, setFormKeywords] = useState("deals");
  const [formSearchIndex, setFormSearchIndex] = useState("All");
  const [formMinSaving, setFormMinSaving] = useState(20);
  const [formMarketplace, setFormMarketplace] = useState("www.amazon.ca");
  const [formPartnerTag, setFormPartnerTag] = useState("");

  const [savingForm, setSavingForm] = useState(false);
  const [testingForm, setTestingForm] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    count: number;
    usedUrl: string;
    sample: Array<{ title: string; url: string; priceText?: string | null }>;
    error?: string;
  } | null>(null);

  function openNewModal() {
    setEditingSource(null);
    setFormName("");
    setFormType("rss");
    setFormUrl("");
    setFormFallbackUrl("");
    setFormChannelId(channels[0]?.id ?? "");
    setFormFreq(60);
    setFormEnabled(true);
    setFormMaxItems(15);
    setFormLinkPattern("");
    setFormExcludePattern("");
    setFormKeywords("deals");
    setFormSearchIndex("All");
    setFormMinSaving(20);
    setFormMarketplace("www.amazon.ca");
    setFormPartnerTag("");
    setTestResult(null);
    setModalOpen(true);
  }

  function openEditModal(src: DataSource) {
    const cfg = src.config ?? {};
    setEditingSource(src);
    setFormName(src.name);
    setFormType(src.type);
    setFormUrl(src.url);
    setFormFallbackUrl(src.fallback_url ?? "");
    setFormChannelId(src.channel_id ?? "");
    setFormFreq(src.frequency_minutes);
    setFormEnabled(Boolean(src.enabled));
    setFormMaxItems(Number(cfg.maxItems ?? 15));
    setFormLinkPattern(cfg.linkPattern ?? "");
    setFormExcludePattern(cfg.excludePattern ?? "");
    setFormKeywords(cfg.keywords ?? "deals");
    setFormSearchIndex(cfg.searchIndex ?? "All");
    setFormMinSaving(Number(cfg.minSavingPercent ?? 20));
    setFormMarketplace(cfg.marketplace ?? "www.amazon.ca");
    setFormPartnerTag(cfg.partnerTag ?? "");
    setTestResult(null);
    setModalOpen(true);
  }

  function buildConfigPayload(): SourceConfig {
    if (formType === "amazon") {
      return {
        keywords: formKeywords.trim() || "deals",
        searchIndex: formSearchIndex.trim() || "All",
        minSavingPercent: Math.max(0, Math.min(90, Number(formMinSaving) || 0)),
        maxItems: Math.max(1, Math.min(10, Number(formMaxItems) || 10)),
        marketplace: formMarketplace.trim() || "www.amazon.ca",
        partnerTag: formPartnerTag.trim() || undefined,
      };
    }
    return {
      maxItems: Math.max(1, Math.min(30, Number(formMaxItems) || 15)),
      linkPattern: formType === "html" && formLinkPattern.trim() ? formLinkPattern.trim() : undefined,
      excludePattern:
        formType === "html" && formExcludePattern.trim() ? formExcludePattern.trim() : undefined,
    };
  }

  async function handleTestFetch() {
    setTestingForm(true);
    setTestResult(null);
    try {
      const res = await api.testSource({
        type: formType,
        url: formType === "amazon" ? "https://www.amazon.ca" : formUrl.trim(),
        fallback_url: formFallbackUrl.trim() || null,
        config: buildConfigPayload(),
      });
      setTestResult(res);
      notify("success", `測試抓取成功！共解析到 ${res.count} 則資料`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "測試抓取失敗";
      setTestResult({ ok: false, count: 0, usedUrl: formUrl, sample: [], error: msg });
      notify("error", msg);
    } finally {
      setTestingForm(false);
    }
  }

  async function handleSaveSource() {
    setSavingForm(true);
    try {
      const payload = {
        name: formName.trim(),
        type: formType,
        url: formType === "amazon" ? `https://${formMarketplace.trim() || "www.amazon.ca"}` : formUrl.trim(),
        fallback_url: formFallbackUrl.trim() || null,
        channel_id: formChannelId || null,
        frequency_minutes: formFreq,
        enabled: formEnabled,
        config: buildConfigPayload(),
      };

      if (editingSource) {
        await api.updateSource(editingSource.id, payload);
        notify("success", `已更新資料來源「${payload.name}」`);
      } else {
        await api.createSource(payload);
        notify("success", `已新增資料來源「${payload.name}」`);
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "儲存資料來源失敗");
    } finally {
      setSavingForm(false);
    }
  }

  async function handleToggleMaster() {
    setTogglingMaster(true);
    try {
      const res = await api.toggleCrawler(!crawlerEnabled);
      notify("info", res.crawlerEnabled ? "已恢復自動更新排程" : "已暫停全部自動更新排程");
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
        `已手動抓取 ${res.crawledCount} 個啟用來源，共新增 ${res.totalNewItems} 則資訊`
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
          `「${src.name}」抓取完成：新增 ${res.result.insertedCount} 則（跳過重複 ${res.result.skippedDuplicates} 則）`
        );
      } else {
        notify("error", `「${src.name}」抓取失敗：${res.result.error}`);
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
      notify("success", `已將「${src.name}」更新頻率調整為 ${FREQUENCY_LABELS[freq]}`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新頻率失敗（可能超出免費額度上限）");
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

  async function handleDeleteSource(src: DataSource) {
    if (!confirm(`確定要刪除資料來源「${src.name}」嗎？（該來源已抓取的未刪除資訊也會一併清除）`)) {
      return;
    }
    setUpdatingId(src.id);
    try {
      await api.deleteSource(src.id);
      notify("info", `已刪除資料來源「${src.name}」`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除失敗");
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
    <div className="space-y-5">
      {/* Global Control Header */}
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div
            className={`flex h-10 w-10 items-center justify-center rounded-xl ${
              crawlerEnabled ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"
            }`}
          >
            {crawlerEnabled ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">自動爬取排程控制</h2>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  crawlerEnabled
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                {crawlerEnabled ? "自動執行中" : "已暫停"}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              啟用中來源：{quota.enabledSourcesCount} / {sources.length} · Cron 每 10 分鐘檢查到期來源並分批抓取
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={togglingMaster}
            onClick={handleToggleMaster}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
              crawlerEnabled
                ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                : "border-emerald-300 bg-emerald-600 text-white hover:bg-emerald-700"
            }`}
          >
            {crawlerEnabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {crawlerEnabled ? "暫停自動更新" : "啟動自動更新"}
          </button>

          <button
            type="button"
            disabled={crawlingAll}
            onClick={handleCrawlAll}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${crawlingAll ? "animate-spin" : ""}`} />
            {crawlingAll ? "手動更新中..." : "手動更新全部"}
          </button>

          <button
            type="button"
            onClick={openNewModal}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
            新增資料來源
          </button>
        </div>
      </div>

      {/* Cloudflare Workers Free-Tier Quota Guard Card */}
      <div className={`rounded-2xl border p-4 ${quotaColor}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {quota.status === "safe" ? (
              <ShieldCheck className="h-5 w-5 text-emerald-700" />
            ) : (
              <AlertTriangle
                className={`h-5 w-5 ${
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

        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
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

      {/* Sources Table / Cards */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">資料來源</th>
                <th className="px-4 py-3">預設分台</th>
                <th className="px-4 py-3">更新頻率</th>
                <th className="px-4 py-3">上次抓取 / 狀態</th>
                <th className="px-4 py-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sources.map((src) => {
                const isBusy = updatingId === src.id || crawlingId === src.id;
                return (
                  <tr
                    key={src.id}
                    className={`transition hover:bg-slate-50/70 ${!src.enabled ? "opacity-60" : ""}`}
                  >
                    <td className="px-4 py-3.5">
                      <div className="flex items-start gap-2.5">
                        <div className="mt-0.5 rounded-lg bg-slate-100 p-1.5 text-slate-600">
                          {src.type === "rss" && <Rss className="h-4 w-4 text-orange-600" />}
                          {src.type === "html" && <Globe className="h-4 w-4 text-sky-600" />}
                          {src.type === "amazon" && (
                            <ShoppingBag className="h-4 w-4 text-amber-600" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900">{src.name}</span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-mono uppercase text-slate-600">
                              {src.type}
                            </span>
                          </div>
                          <p className="mt-0.5 max-w-md truncate text-[11px] text-slate-500">
                            {src.type === "amazon"
                              ? `關鍵字: "${src.config?.keywords ?? "deals"}" · 分類: ${src.config?.searchIndex ?? "All"} · 最低折扣 ${src.config?.minSavingPercent ?? 0}%`
                              : src.url}
                          </p>
                          {src.last_error && (
                            <p className="mt-1 max-w-md truncate text-[11px] text-rose-600">
                              錯誤：{src.last_error}
                            </p>
                          )}
                        </div>
                      </div>
                    </td>

                    <td className="px-4 py-3.5 whitespace-nowrap">
                      {src.channel_name ? (
                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium text-white"
                          style={{ backgroundColor: src.channel_color || "#6366f1" }}
                        >
                          {src.channel_icon} {src.channel_name}
                        </span>
                      ) : (
                        <span className="text-slate-400">未指定</span>
                      )}
                    </td>

                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <select
                        disabled={isBusy}
                        value={src.frequency_minutes}
                        onChange={(e) =>
                          handleQuickFreqChange(src, Number(e.target.value) as FrequencyMinutes)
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

                    <td className="px-4 py-3.5 whitespace-nowrap">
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
                        上次 +{src.last_new_count} · 累計 {src.total_fetched_count} 則
                      </p>
                    </td>

                    <td className="px-4 py-3.5 whitespace-nowrap text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleQuickToggleSource(src)}
                          title={src.enabled ? "暫停此來源" : "啟用此來源"}
                          className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                            src.enabled
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                              : "border-slate-200 bg-slate-100 text-slate-600 hover:bg-slate-200"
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
                          onClick={() => handleCrawlOne(src)}
                          title="立即手動抓取"
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${crawlingId === src.id ? "animate-spin" : ""}`}
                          />
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openEditModal(src)}
                          title="編輯來源"
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleDeleteSource(src)}
                          title="刪除來源"
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Source Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingSource ? "編輯資料來源" : "新增資料來源"}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto p-5 text-sm">
              {!editingSource && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-500">
                    快速套用溫哥華常用範本：
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {SOURCE_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setFormName(preset.name);
                          setFormType(preset.type);
                          setFormUrl(preset.url);
                          setFormFallbackUrl(preset.fallback_url ?? "");
                          setFormFreq(preset.frequency_minutes);
                          setFormMaxItems(preset.config.maxItems ?? 15);
                          if (preset.type === "amazon") {
                            setFormKeywords(preset.config.keywords ?? "deals");
                            setFormSearchIndex(preset.config.searchIndex ?? "All");
                            setFormMinSaving(preset.config.minSavingPercent ?? 20);
                            setFormMarketplace(preset.config.marketplace ?? "www.amazon.ca");
                          }
                        }}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-100"
                      >
                        + {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">來源名稱 *</label>
                  <input
                    type="text"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="例如：604 Now RSS"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">來源類型 *</label>
                  <select
                    value={formType}
                    onChange={(e) => setFormType(e.target.value as SourceType)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                  >
                    <option value="rss">RSS / Atom Feed（推薦，低 CPU 耗量）</option>
                    <option value="html">HTML 網頁爬取</option>
                    <option value="amazon">Amazon Creators API（自動帶聯盟連結）</option>
                  </select>
                </div>
              </div>

              {formType !== "amazon" ? (
                <>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      主要網址 (URL) *
                    </label>
                    <input
                      type="url"
                      value={formUrl}
                      onChange={(e) => setFormUrl(e.target.value)}
                      placeholder={
                        formType === "rss"
                          ? "https://604now.com/feed/"
                          : "https://vancouver.ca/news-calendar/news.aspx"
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      備援網址（可選：主網址失敗或無資料時自動切換）
                    </label>
                    <input
                      type="url"
                      value={formFallbackUrl}
                      onChange={(e) => setFormFallbackUrl(e.target.value)}
                      placeholder="https://forums.redflagdeals.com/hot-deals-f9/"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  {formType === "html" && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 rounded-xl bg-slate-50 p-3 border border-slate-200">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-600">
                          連結正則匹配 (linkPattern, 可選)
                        </label>
                        <input
                          type="text"
                          value={formLinkPattern}
                          onChange={(e) => setFormLinkPattern(e.target.value)}
                          placeholder="例：/news-calendar/.*\\.aspx$"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-600">
                          排除正則 (excludePattern, 可選)
                        </label>
                        <input
                          type="text"
                          value={formExcludePattern}
                          onChange={(e) => setFormExcludePattern(e.target.value)}
                          placeholder="例：login|register|privacy"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                        />
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 rounded-xl border border-amber-200 bg-amber-50/50 p-3.5">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      搜尋關鍵字 (keywords) *
                    </label>
                    <input
                      type="text"
                      value={formKeywords}
                      onChange={(e) => setFormKeywords(e.target.value)}
                      placeholder="例：deals, headphones, coffee"
                      className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      商品分類 (searchIndex)
                    </label>
                    <select
                      value={formSearchIndex}
                      onChange={(e) => setFormSearchIndex(e.target.value)}
                      className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs"
                    >
                      <option value="All">All (全站)</option>
                      <option value="Electronics">Electronics (電子產品)</option>
                      <option value="HomeAndKitchen">HomeAndKitchen (居家廚具)</option>
                      <option value="VideoGames">VideoGames (電玩遊戲)</option>
                      <option value="Computers">Computers (電腦周邊)</option>
                      <option value="Beauty">Beauty (美妝個護)</option>
                      <option value="GroceryAndGourmetFood">GroceryAndGourmetFood (食品)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      最低折扣百分比 (minSavingPercent)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={formMinSaving}
                      onChange={(e) => setFormMinSaving(Number(e.target.value))}
                      className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Amazon 站點 (marketplace)
                    </label>
                    <input
                      type="text"
                      value={formMarketplace}
                      onChange={(e) => setFormMarketplace(e.target.value)}
                      placeholder="www.amazon.ca"
                      className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      專屬 Partner Tag（留空則使用系統設定或 AMAZON_PARTNER_TAG）
                    </label>
                    <input
                      type="text"
                      value={formPartnerTag}
                      onChange={(e) => setFormPartnerTag(e.target.value)}
                      placeholder="例：yvrjournal-20"
                      className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">預設分台</label>
                  <select
                    value={formChannelId}
                    onChange={(e) => setFormChannelId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">不指定</option>
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.icon} {ch.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    自動更新頻率
                  </label>
                  <select
                    value={formFreq}
                    onChange={(e) => setFormFreq(Number(e.target.value) as FrequencyMinutes)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {ALLOWED_FREQUENCIES.map((freq) => (
                      <option key={freq} value={freq}>
                        每 {FREQUENCY_LABELS[freq]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    每次最多抓取筆數
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={formType === "amazon" ? 10 : 30}
                    value={formMaxItems}
                    onChange={(e) => setFormMaxItems(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formEnabled}
                  onChange={(e) => setFormEnabled(e.target.checked)}
                  className="rounded border-slate-300"
                />
                立即啟用自動爬取排程
              </label>

              {/* Test fetch result preview */}
              {testResult && (
                <div
                  className={`rounded-xl border p-3 text-xs ${
                    testResult.ok
                      ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                      : "border-rose-200 bg-rose-50 text-rose-800"
                  }`}
                >
                  {testResult.ok ? (
                    <>
                      <p className="font-semibold flex items-center gap-1">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        成功解析 {testResult.count} 筆資料（預覽前 {testResult.sample.length} 筆）：
                      </p>
                      <ul className="mt-2 space-y-1 list-disc pl-4">
                        {testResult.sample.map((s, idx) => (
                          <li key={idx} className="truncate">
                            {s.title} {s.priceText ? `(${s.priceText})` : ""}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p>抓取測試失敗：{testResult.error}</p>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                disabled={testingForm}
                onClick={handleTestFetch}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
              >
                {testingForm ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FlaskConical className="h-3.5 w-3.5" />
                )}
                測試抓取解析
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingForm || !formName.trim()}
                  onClick={handleSaveSource}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {savingForm && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {editingSource ? "儲存變更" : "新增來源"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function QuotaBar({ label, value, pct }: { label: string; value: string; pct: number }) {
  const clamped = Math.min(100, Math.max(0, pct));
  const barColor =
    clamped > 75 ? "bg-rose-500" : clamped > 45 ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div className="rounded-xl bg-white/80 p-2.5 border border-black/5">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-slate-600">{label}</span>
        <span className="font-mono font-semibold text-slate-800">{pct}%</span>
      </div>
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${Math.max(2, clamped)}%` }} />
      </div>
      <p className="mt-1 text-[10px] font-mono text-slate-500">{value}</p>
    </div>
  );
}
