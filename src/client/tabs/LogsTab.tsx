import { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Eraser,
  Loader2,
  RefreshCw,
  ScrollText,
  Search,
  Trash2,
} from "lucide-react";
import type { LogCategory, LogLevel, SystemLog } from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime, LOG_CATEGORY_LABELS, LOG_LEVEL_META } from "../utils";

const RETENTION_OPTIONS = [3, 7, 14, 30, 90];

const LEVEL_FILTER_PILLS: Array<{
  value: "" | LogLevel;
  label: string;
  activeClass: string;
}> = [
  { value: "", label: "ALL（全部）", activeClass: "bg-slate-900 text-white border-slate-900" },
  { value: "info", label: "INFO", activeClass: "bg-sky-600 text-white border-sky-600" },
  { value: "success", label: "SUCCESS", activeClass: "bg-emerald-600 text-white border-emerald-600" },
  { value: "warn", label: "WARNING", activeClass: "bg-amber-500 text-white border-amber-500" },
  { value: "error", label: "ERROR", activeClass: "bg-rose-600 text-white border-rose-600" },
];

interface LogsTabProps {
  retentionDays: number;
  onRetentionUpdated: () => Promise<void>;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function LogsTab({ retentionDays, onRetentionUpdated, notify }: LogsTabProps) {
  const [logs, setLogs] = useState<SystemLog[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Filters
  const [level, setLevel] = useState<"" | LogLevel>("");
  const [category, setCategory] = useState<string>("");
  const [search, setSearch] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [offset, setOffset] = useState(0);
  const limit = 50;

  // Retention controls
  const [selectedRetention, setSelectedRetention] = useState(retentionDays);
  const [savingRetention, setSavingRetention] = useState(false);
  const [pruning, setPruning] = useState(false);

  useEffect(() => {
    setSelectedRetention(retentionDays);
  }, [retentionDays]);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getLogs({
        level: level || undefined,
        category: category || undefined,
        search: search.trim() || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        limit,
        offset,
      });
      setLogs(res.logs);
      setTotal(res.total);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "載入系統日誌失敗");
    } finally {
      setLoading(false);
    }
  }, [level, category, search, fromDate, toDate, offset, notify]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLogs();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadLogs]);

  async function handleSaveRetention(nextDays: number) {
    setSelectedRetention(nextDays);
    setSavingRetention(true);
    try {
      await api.updateSettings({ logRetentionDays: nextDays });
      notify("success", `已將系統日誌保存時限設定為 ${nextDays} 天（每日 Cron 自動清理）`);
      await onRetentionUpdated();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新保存時限失敗");
    } finally {
      setSavingRetention(false);
    }
  }

  async function handlePruneNow() {
    setPruning(true);
    try {
      const res = await api.pruneLogs();
      notify("info", `已清理 ${res.deleted} 筆超過 ${res.retentionDays} 天的過期日誌`);
      setOffset(0);
      await loadLogs();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "清理失敗");
    } finally {
      setPruning(false);
    }
  }

  async function handleClearAll() {
    if (!confirm("確定要清空所有系統日誌嗎？此操作無法復原。")) return;
    setPruning(true);
    try {
      const res = await api.clearLogs();
      notify("info", `已清空 ${res.deleted} 筆系統日誌`);
      setOffset(0);
      await loadLogs();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "清空日誌失敗");
    } finally {
      setPruning(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Header & Retention Settings */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-slate-100 p-2 text-slate-700">
              <ScrollText className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">系統日誌與執行記錄</h2>
              <p className="text-xs text-slate-500">
                共 {total} 筆記錄 · 依日誌 Level（INFO / SUCCESS / WARNING / ERROR）快速篩選與搜尋
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs">
              <Clock className="h-3.5 w-3.5 text-slate-500" />
              <span className="text-slate-600 font-medium">保存時限：</span>
              <select
                disabled={savingRetention}
                value={selectedRetention}
                onChange={(e) => handleSaveRetention(Number(e.target.value))}
                className="rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-xs font-semibold text-slate-800 focus:outline-none"
              >
                {RETENTION_OPTIONS.map((days) => (
                  <option key={days} value={days}>
                    {days} 天
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              disabled={pruning}
              onClick={handlePruneNow}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Eraser className="h-3.5 w-3.5" />
              清理過期日誌
            </button>

            <button
              type="button"
              disabled={pruning}
              onClick={handleClearAll}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100"
            >
              <Trash2 className="h-3.5 w-3.5" />
              清空全部
            </button>

            <button
              type="button"
              onClick={() => void loadLogs()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              重新整理
            </button>
          </div>
        </div>

        {/* Primary Log Level Pills (INFO, SUCCESS, WARNING, ERROR) */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <span className="text-xs font-medium text-slate-500 mr-1">日誌等級 (Level)：</span>
          {LEVEL_FILTER_PILLS.map((pill) => {
            const active = level === pill.value;
            return (
              <button
                key={pill.value || "all"}
                type="button"
                onClick={() => {
                  setLevel(active && pill.value !== "" ? "" : pill.value);
                  setOffset(0);
                }}
                className={`rounded-full border px-3.5 py-1 text-xs font-mono font-semibold transition ${
                  active
                    ? pill.activeClass
                    : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        {/* Search, Category & Date Range */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
          <div className="relative sm:col-span-5">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
              placeholder="搜尋日誌訊息或詳細 JSON 內容..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>
          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setOffset(0);
            }}
            className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
          >
            <option value="">全部分類</option>
            {(Object.keys(LOG_CATEGORY_LABELS) as LogCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {LOG_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setOffset(0);
            }}
            className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
            title="起始日期"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => {
              setToDate(e.target.value);
              setOffset(0);
            }}
            className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
            title="結束日期"
          />
          <button
            type="button"
            onClick={() => {
              setCategory("");
              setLevel("");
              setSearch("");
              setFromDate("");
              setToDate("");
              setOffset(0);
            }}
            className="sm:col-span-1 rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs text-slate-500 hover:bg-slate-100"
          >
            重設
          </button>
        </div>
      </div>

      {/* Logs Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-sm text-slate-400">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" /> 載入系統日誌中...
          </div>
        ) : logs.length === 0 ? (
          <div className="py-14 text-center text-xs text-slate-500">
            沒有符合篩選條件的系統日誌記錄。
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {logs.map((log) => {
              const levelMeta = LOG_LEVEL_META[log.level as LogLevel] ?? LOG_LEVEL_META.info;
              const catLabel = LOG_CATEGORY_LABELS[log.category as LogCategory] ?? log.category;
              const isExpanded = expandedId === log.id;
              const hasMetadata = log.metadata_json && log.metadata_json !== "{}";

              let prettyMeta = log.metadata_json;
              if (isExpanded && hasMetadata) {
                try {
                  prettyMeta = JSON.stringify(JSON.parse(log.metadata_json), null, 2);
                } catch {
                  prettyMeta = log.metadata_json;
                }
              }

              return (
                <div key={log.id} className="px-4 py-3 text-xs hover:bg-slate-50/70 transition">
                  <div
                    className={`flex flex-wrap items-center gap-2 ${hasMetadata ? "cursor-pointer" : ""}`}
                    onClick={() => hasMetadata && setExpandedId(isExpanded ? null : log.id)}
                  >
                    <span className="text-slate-400 w-4 shrink-0">
                      {hasMetadata ? (
                        isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )
                      ) : null}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 whitespace-nowrap">
                      {formatVancouverTime(log.created_at)}
                    </span>
                    <span
                      className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold ${levelMeta.className}`}
                    >
                      {levelMeta.badge}
                    </span>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                      {catLabel}
                    </span>
                    <span className="flex-1 text-slate-800 leading-relaxed break-words">
                      {log.message}
                    </span>
                  </div>

                  {isExpanded && hasMetadata && (
                    <pre className="mt-2 ml-6 overflow-x-auto rounded-xl bg-slate-900 p-3 text-[11px] text-slate-100 font-mono">
                      {prettyMeta}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination */}
        {total > limit && (
          <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
            <span>
              顯示第 {offset + 1} – {Math.min(offset + limit, total)} 筆，共 {total} 筆
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - limit))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1 font-medium disabled:opacity-40"
              >
                上一頁
              </button>
              <button
                type="button"
                disabled={offset + limit >= total}
                onClick={() => setOffset(offset + limit)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1 font-medium disabled:opacity-40"
              >
                下一頁
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
