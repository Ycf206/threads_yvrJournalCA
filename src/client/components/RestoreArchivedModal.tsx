import { useEffect, useState } from "react";
import { ExternalLink, History, Loader2, RotateCcw, Search, Sparkles, X } from "lucide-react";
import { formatVancouverTime } from "../utils";

export interface ArchivedRestoreEntry {
  id: string;
  title: string;
  subtitle?: string | null;
  sourceLabel?: string | null;
  status: "published" | "deleted";
  timestamp?: string | null;
  url?: string | null;
}

interface RestoreArchivedModalProps {
  open: boolean;
  title: string;
  emptyText: string;
  loading: boolean;
  items: ArchivedRestoreEntry[];
  search: string;
  onSearchChange: (next: string) => void;
  onClose: () => void;
  onRestoreOnly: (id: string) => Promise<void>;
  onRestoreAndRegenerate: (id: string) => Promise<void>;
}

export function RestoreArchivedModal({
  open,
  title,
  emptyText,
  loading,
  items,
  search,
  onSearchChange,
  onClose,
  onRestoreOnly,
  onRestoreAndRegenerate,
}: RestoreArchivedModalProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyMode, setBusyMode] = useState<"restore" | "regenerate" | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyId) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busyId, onClose]);

  if (!open) return null;

  async function runAction(id: string, mode: "restore" | "regenerate") {
    setBusyId(id);
    setBusyMode(mode);
    try {
      if (mode === "restore") {
        await onRestoreOnly(id);
      } else {
        await onRestoreAndRegenerate(id);
      }
    } finally {
      setBusyId(null);
      setBusyMode(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4"
      onClick={() => {
        if (!busyId) onClose();
      }}
    >
      <div
        className="flex max-h-[88dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
              <History className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm sm:text-base font-bold text-slate-900">{title}</h2>
              <p className="text-[11px] text-slate-500">
                還原已發佈或已刪除的項目回到清單，或直接重新生成帖文
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={Boolean(busyId)}
            onClick={onClose}
            aria-label="關閉"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Search */}
        <div className="border-b border-slate-100 bg-slate-50/70 px-4 py-2.5 sm:px-5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜尋已發佈或已刪除的項目標題、來源..."
              className="w-full rounded-xl border border-slate-200 bg-white pl-8 pr-8 py-1.5 sm:py-2 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label="清除搜尋"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto overscroll-contain divide-y divide-slate-100">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-slate-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-slate-400" />
              載入可還原項目中...
            </div>
          ) : items.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-slate-400">{emptyText}</div>
          ) : (
            items.map((item) => {
              const isBusy = busyId === item.id;
              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5 hover:bg-slate-50/70"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className={`rounded px-1.5 py-0.5 font-semibold leading-none ${
                          item.status === "published"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {item.status === "published" ? "已發佈" : "已刪除"}
                      </span>
                      {item.sourceLabel && (
                        <span className="truncate rounded bg-slate-100 px-1.5 py-0.5 text-slate-700">
                          {item.sourceLabel}
                        </span>
                      )}
                      {item.timestamp && (
                        <span className="font-mono text-[10px] text-slate-400">
                          {formatVancouverTime(item.timestamp)}
                        </span>
                      )}
                    </div>
                    <div className="flex items-start gap-1.5">
                      <p className="min-w-0 flex-1 text-xs sm:text-[13px] font-medium leading-snug text-slate-900 break-words [overflow-wrap:anywhere]">
                        {item.title}
                      </p>
                      {item.url && /^https?:\/\//i.test(item.url) && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          title="開啟原網頁"
                          aria-label="開啟原網頁"
                          className="shrink-0 p-0.5 text-slate-400 hover:text-indigo-600"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                    {item.subtitle && (
                      <p className="truncate text-[11px] text-slate-500">{item.subtitle}</p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center justify-end gap-1.5 pt-0.5 sm:pt-0">
                    <button
                      type="button"
                      disabled={Boolean(busyId)}
                      onClick={() => void runAction(item.id, "restore")}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                    >
                      {isBusy && busyMode === "restore" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" />
                      )}
                      還原
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyId)}
                      onClick={() => void runAction(item.id, "regenerate")}
                      className="inline-flex items-center gap-1 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50"
                    >
                      {isBusy && busyMode === "regenerate" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      還原並重寫
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
