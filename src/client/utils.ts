import type { LogCategory, LogLevel } from "../shared/types";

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

export function formatVancouverDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Vancouver",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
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

/**
 * Mirrors backend buildFinalThreadsContent so Threads Live Preview
 * matches the exact text published to Meta Threads API.
 */
export function buildPreviewContent(params: {
  body: string;
  channelName?: string | null;
  includeSourceUrl?: boolean;
  sourceUrl?: string | null;
}): string {
  let result = params.body.trim();
  const chName = params.channelName?.trim();
  if (chName) {
    const prefix = `【${chName}】`;
    if (!result.startsWith(prefix)) {
      result = result.replace(/^【[^】]{1,16}】\s*/, "");
      result = result ? `${prefix}${result}` : prefix;
    }
  }
  const url = params.sourceUrl?.trim();
  if (params.includeSourceUrl && url && !result.includes(url)) {
    result = result ? `${result}\n\n${url}` : url;
  }
  return result;
}

export const LOG_CATEGORY_LABELS: Record<LogCategory, string> = {
  crawler: "爬蟲",
  gemini: "Gemini",
  threads: "Threads",
  amazon: "Amazon",
  auth: "認證",
  quota: "額度",
  system: "系統",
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
