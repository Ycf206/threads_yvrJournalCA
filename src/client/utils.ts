import type { LogCategory, LogLevel, PostStatus } from "../shared/types";

export function formatVancouverTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-Hant-CA", {
    timeZone: "America/Vancouver",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "尚未執行";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return "剛剛";
  if (diffMin < 60) return `${diffMin} 分鐘前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小時前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

export const POST_STATUS_META: Record<
  PostStatus,
  { label: string; className: string }
> = {
  draft: {
    label: "草稿",
    className: "bg-slate-100 text-slate-700 border-slate-200",
  },
  pending_approval: {
    label: "待審批",
    className: "bg-amber-50 text-amber-700 border-amber-200",
  },
  approved: {
    label: "已審批",
    className: "bg-sky-50 text-sky-700 border-sky-200",
  },
  published: {
    label: "已發佈",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  rejected: {
    label: "已退回",
    className: "bg-rose-50 text-rose-700 border-rose-200",
  },
  failed: {
    label: "發佈失敗",
    className: "bg-red-50 text-red-700 border-red-200",
  },
};

export const LOG_CATEGORY_LABELS: Record<LogCategory, string> = {
  crawler: "爬蟲抓取",
  gemini: "Gemini AI",
  threads: "Threads API",
  amazon: "Amazon API",
  auth: "登入認證",
  quota: "免費額度",
  system: "系統設定",
};

export const LOG_LEVEL_META: Record<LogLevel, { label: string; badge: string; className: string }> = {
  info: { label: "INFO", badge: "INFO", className: "bg-sky-50 text-sky-700 border-sky-200" },
  success: {
    label: "SUCCESS",
    badge: "SUCCESS",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  warn: {
    label: "WARNING",
    badge: "WARNING",
    className: "bg-amber-50 text-amber-800 border-amber-200",
  },
  error: { label: "ERROR", badge: "ERROR", className: "bg-rose-50 text-rose-700 border-rose-200" },
};
