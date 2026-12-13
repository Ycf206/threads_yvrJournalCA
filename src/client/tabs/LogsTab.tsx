import { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eraser,
  Loader2,
  RefreshCw,
  RotateCcw,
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
  { value: "", label: "ALL", activeClass: "bg-slate-900 text-white border-slate-900" },
  { value: "info", label: "INFO", activeClass: "bg-sky-600 text-white border-sky-600" },
  { value: "success", label: "SUCCESS", activeClass: "bg-emerald-600 text-white border-emerald-600" },
  { value: "warn", label: "WARN", activeClass: "bg-amber-500 text-white border-amber-500" },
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

  const [level, setLevel] = useState<"" | LogLevel>("");
  const [category, setCategory] = useState<string>("");
  const [search, setSearch] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [offset, setOffset] = useState(0);
  const limit = 50;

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
      notify("success", `日誌保存時限已設為 ${nextDays} 天`);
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
      notify("info", `已清理 ${res.deleted} 筆過期日誌`);
      setOffset(0);
      await loadLogs();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "清理失敗");
    } finally {
      setPruning(false);
    }
  }

  async function handleClearAll() {
    if (!confirm("確定要清空所有系統日誌？")) return;
    setPruning(true);
    try {
      const res = await api.clearLogs();
      notify("info", `已清空 ${res.deleted} 筆日誌`);
      setOffset(0);
      await loadLogs();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "清空日誌失敗");
    } finally {
      setPruning(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <div className="rounded-lg bg-slate-100 p-1.5 text-slate-700">
              <ScrollText className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-semibold text-slate-900">系統日誌 ({total})</h2>
            <div className="ml-2 flex flex-wrap items-center gap-1">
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
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-mono font-semibold transition ${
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
          </div>

          <div className="flex items-center gap-1.5">
            <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs">
              <Clock className="h-3.5 w-3.5 text-slate-500" />
              <select
                aria-label="日誌保存天數"
                disabled={savingRetention}
                value={selectedRetention}
                onChange={(e) => void handleSaveRetention(Number(e.target.value))}
                className="bg-transparent text-xs font-medium text-slate-800 focus:outline-none"
              >
                {RETENTION_OPTIONS.map((days) => (
                  <option key={days} value={days}>
                    保留 {days} 天
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              disabled={pruning}
              onClick={() => void handlePruneNow()}
              title="清理過期日誌"
              aria-label="清理過期日誌"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            >
              <Eraser className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              disabled={pruning}
              onClick={() => void handleClearAll()}
              title="清空全部日誌"
              aria-label="清空全部日誌"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => void loadLogs()}
              title="重新整理"
              aria-label="重新整理"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Compact Mobile-Friendly Filter Row */}
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <div className="relative col-span-2 sm:min-w-[180px] sm:flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
              placeholder="搜尋日誌訊息..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>
          <select
            aria-label="篩選分類"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setOffset(0);
            }}
            className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700"
          >
            <option value="">全部分類</option>
            {(Object.keys(LOG_CATEGORY_LABELS) as LogCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {LOG_CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>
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
            title="重設篩選"
            aria-label="重設篩選"
            className="inline-flex h-8 w-8 justify-self-end sm:order-last items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:bg-slate-100"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setOffset(0);
            }}
            className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700"
            title="起始日期"
          />
          <input
            type="date"
            value={toDate}
            onChange={(e) => {
              setToDate(e.target.value);
              setOffset(0);
            }}
            className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700"
            title="結束日期"
          />
        </div>
      </div>

      {/* Logs List */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-xs text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 載入中...
          </div>
        ) : logs.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">沒有符合條件的日誌</div>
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
                <div key={log.id} className="px-4 py-2.5 text-xs hover:bg-slate-50/70 transition">
                  <div
                    className={`flex items-start sm:items-center gap-2 ${hasMetadata ? "cursor-pointer" : ""}`}
                    onClick={() => hasMetadata && setExpandedId(isExpanded ? null : log.id)}
                  >
                    <span className="mt-0.5 sm:mt-0 w-4 shrink-0 text-slate-400">
                      {hasMetadata ? (
                        isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )
                      ) : null}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 whitespace-nowrap shrink-0">
                      {formatVancouverTime(log.created_at)}
                    </span>
                    <span
                      className={`shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold ${levelMeta.className}`}
                    >
                      {levelMeta.badge}
                    </span>
                    <span className="min-w-0 flex-1 text-slate-800 leading-relaxed break-words">
                      {log.message}
                    </span>
                    <span className="ml-auto shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                      {catLabel}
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

        {total > limit && (
          <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
            <span>
              {offset + 1} – {Math.min(offset + limit, total)} / {total}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - limit))}
                title="上一頁"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={offset + limit >= total}
                onClick={() => setOffset(offset + limit)}
                title="下一頁"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
