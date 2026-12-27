import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Pencil,
  RefreshCw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import type { ScheduledPostItem } from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime, toDateTimeLocalValue } from "../utils";

interface ScheduledPostsPanelProps {
  refreshSignal: number;
  onPostPublished?: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function ScheduledPostsPanel({
  refreshSignal,
  onPostPublished,
  notify,
}: ScheduledPostsPanelProps) {
  const [items, setItems] = useState<ScheduledPostItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTimeValue, setEditTimeValue] = useState("");

  const loadScheduled = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getScheduledPosts();
      setItems(res.items);
    } catch {
      // Non-fatal if migration hasn't run yet
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadScheduled();
  }, [loadScheduled, refreshSignal]);

  const activeItems = items.filter(
    (it) => it.status === "pending" || it.status === "publishing" || it.status === "failed"
  );
  const recentPublished = items.filter((it) => it.status === "published").slice(0, 5);

  if (!loading && activeItems.length === 0 && recentPublished.length === 0) {
    return null;
  }

  async function handlePublishNow(item: ScheduledPostItem) {
    setBusyId(item.id);
    try {
      await api.publishScheduledPostNow(item.id);
      notify("success", "排程帖文已立即發佈至 Threads！");
      await loadScheduled();
      onPostPublished?.();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "立即發佈失敗");
      await loadScheduled();
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveReschedule(item: ScheduledPostItem) {
    const parsedMs = Date.parse(editTimeValue);
    if (!Number.isFinite(parsedMs)) {
      notify("error", "請選擇有效的排程時間");
      return;
    }
    setBusyId(item.id);
    try {
      await api.updateScheduledPost(item.id, {
        scheduled_for: new Date(parsedMs).toISOString(),
      });
      notify("success", `已更新排程時間至 ${formatVancouverTime(new Date(parsedMs).toISOString())}`);
      setEditingId(null);
      await loadScheduled();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新排程時間失敗");
    } finally {
      setBusyId(null);
    }
  }

  async function handleCancel(item: ScheduledPostItem) {
    setBusyId(item.id);
    try {
      const res = await api.deleteScheduledPost(item.id);
      notify(
        "info",
        res.restoredApprovalId
          ? "已取消排程（已還原回待審批清單）"
          : "已取消該筆排程帖文"
      );
      await loadScheduled();
      onPostPublished?.();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "取消排程失敗");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="rounded-2xl border border-indigo-200 bg-indigo-50/40 shadow-xs overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 items-center gap-2 text-left"
        >
          <CalendarClock className="h-4 w-4 shrink-0 text-indigo-600" />
          <span className="text-xs font-bold text-slate-900">排程發佈佇列</span>
          <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-semibold text-white">
            待發 {activeItems.length}
          </span>
          {recentPublished.length > 0 && (
            <span className="hidden sm:inline text-[11px] text-slate-500">
              近期已自動發佈 {recentPublished.length} 則
            </span>
          )}
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadScheduled()}
            title="重新整理排程佇列"
            aria-label="重新整理排程佇列"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? "摺疊排程佇列" : "展開排程佇列"}
            aria-label={expanded ? "摺疊排程佇列" : "展開排程佇列"}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-200 bg-white text-slate-600 hover:bg-slate-50"
          >
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-indigo-100 bg-white divide-y divide-slate-100">
          {activeItems.map((item) => {
            const isBusy = busyId === item.id;
            const isEditing = editingId === item.id;
            return (
              <div key={item.id} className="p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${
                        item.status === "failed"
                          ? "bg-rose-100 text-rose-700"
                          : item.status === "publishing"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-indigo-100 text-indigo-800"
                      }`}
                    >
                      {item.status === "failed"
                        ? "發佈失敗"
                        : item.status === "publishing"
                          ? "發佈中"
                          : "待發佈"}
                    </span>
                    <span className="font-mono font-semibold text-slate-800">
                      {formatVancouverTime(item.scheduled_for)}（溫哥華）
                    </span>
                    {item.channel_name && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                        {item.channel_name}
                      </span>
                    )}
                    {item.image_urls.length > 0 && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-sky-50 px-1.5 py-0.5 text-sky-700">
                        <ImageIcon className="h-3 w-3" />
                        {item.image_urls.length}
                      </span>
                    )}
                    {item.thread_replies.length > 0 && (
                      <span className="rounded bg-violet-50 px-1.5 py-0.5 text-violet-700">
                        +{item.thread_replies.length} 串文
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1">
                    {!isEditing && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingId(item.id);
                          setEditTimeValue(toDateTimeLocalValue(new Date(item.scheduled_for)));
                        }}
                        title="修改排程時間"
                        aria-label="修改排程時間"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-50 active:scale-95 disabled:opacity-50"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy || item.status === "publishing"}
                      onClick={() => void handlePublishNow(item)}
                      title="立即發佈至 Threads"
                      aria-label="立即發佈至 Threads"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white transition hover:bg-slate-800 active:scale-95 disabled:opacity-50"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleCancel(item)}
                      title="取消排程"
                      aria-label="取消排程"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-rose-200 bg-rose-50 text-rose-600 transition hover:bg-rose-100 active:scale-95 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {isEditing && (
                  <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/50 p-2 text-xs">
                    <input
                      type="datetime-local"
                      value={editTimeValue}
                      onChange={(e) => setEditTimeValue(e.target.value)}
                      className="min-w-0 flex-1 sm:flex-none rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSaveReschedule(item)}
                      title="儲存排程時間"
                      aria-label="儲存排程時間"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600 text-white transition hover:bg-indigo-700 active:scale-95 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      title="取消"
                      aria-label="取消"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 active:scale-95"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <p className="line-clamp-2 whitespace-pre-wrap text-xs text-slate-700">
                  {item.content}
                </p>

                {item.error_message && (
                  <p className="flex items-start gap-1 text-[11px] text-rose-600">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>{item.error_message}</span>
                  </p>
                )}
              </div>
            );
          })}

          {activeItems.length === 0 && recentPublished.length > 0 && (
            <div className="px-3.5 py-2.5 text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
              <span>目前沒有待發佈的排程帖文。最近自動發佈：</span>
              <div className="flex flex-wrap items-center gap-2">
                {recentPublished.slice(0, 3).map((it) => (
                  <span key={it.id} className="inline-flex items-center gap-1 text-emerald-700">
                    <span>✓ {formatVancouverTime(it.published_at || it.scheduled_for)}</span>
                    {it.threads_permalink && (
                      <a
                        href={it.threads_permalink}
                        target="_blank"
                        rel="noreferrer"
                        className="text-indigo-600 hover:underline"
                      >
                        <ExternalLink className="h-3 w-3 inline" />
                      </a>
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
