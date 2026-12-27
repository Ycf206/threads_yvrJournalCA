import type { LogCategory, LogLevel } from "../shared/types";

const VANCOUVER_TIME_FMT = new Intl.DateTimeFormat("zh-Hant-CA", {
  timeZone: "America/Vancouver",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const VANCOUVER_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Vancouver",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function formatVancouverTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return VANCOUVER_TIME_FMT.format(date);
}

export function formatVancouverDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return VANCOUVER_DATE_FMT.format(date);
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
  sourceUrlPrefix?: string | null;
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
    const urlLine = params.sourceUrlPrefix ? `${params.sourceUrlPrefix}${url}` : url;
    result = result ? `${result}\n\n${urlLine}` : urlLine;
  }
  return result;
}

const HTTP_URL_MATCH_REGEX =
  /https?:\/\/[^\s<>"{}|\\^`[\]\u3000-\u9fff\uff00-\uffef]+/gi;

function trimTrailingUrlPunctuation(raw: string): string {
  let cleaned = raw.replace(/[.,!?;:'"\]]+$/, "");
  while (cleaned.endsWith(")")) {
    const opens = (cleaned.match(/\(/g) ?? []).length;
    const closes = (cleaned.match(/\)/g) ?? []).length;
    if (closes > opens) {
      cleaned = cleaned.slice(0, -1);
    } else {
      break;
    }
  }
  return cleaned;
}

/**
 * Extracts the first valid HTTP(S) URL from text (matching backend linkPreview.ts).
 */
export function extractFirstHttpUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]\u3000-\u9fff\uff00-\uffef]+/i);
  if (!match?.[0]) return null;
  const cleaned = trimTrailingUrlPunctuation(match[0]);
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Splits post text into plain text segments and HTTP(S) URL segments for live preview highlighting.
 */
export function splitTextWithHttpUrls(
  text: string
): Array<{ text: string; isUrl: boolean }> {
  const segments: Array<{ text: string; isUrl: boolean }> = [];
  let lastIndex = 0;
  HTTP_URL_MATCH_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = HTTP_URL_MATCH_REGEX.exec(text)) !== null) {
    const rawMatch = match[0];
    const cleanUrl = trimTrailingUrlPunctuation(rawMatch);
    const trailing = rawMatch.slice(cleanUrl.length);
    const start = match.index;

    if (start > lastIndex) {
      segments.push({ text: text.slice(lastIndex, start), isUrl: false });
    }

    let validUrl = false;
    try {
      const parsed = new URL(cleanUrl);
      validUrl = parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      validUrl = false;
    }

    if (validUrl) {
      segments.push({ text: cleanUrl, isUrl: true });
      if (trailing) {
        segments.push({ text: trailing, isUrl: false });
      }
    } else {
      segments.push({ text: rawMatch, isUrl: false });
    }

    lastIndex = start + rawMatch.length;
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), isUrl: false });
  }

  return segments;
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

/**
 * Reliably scrolls back to the top item of a paginated list on mobile & desktop.
 * Blurs any focused pagination button first (preventing mobile scroll-anchoring / focus
 * snap-back to the footer), resets inner scroll containers if present, and positions the
 * target list top cleanly below the sticky header.
 */
export function scrollToListTop(target?: HTMLElement | null): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const activeEl = document.activeElement;
  if (activeEl instanceof HTMLElement && typeof activeEl.blur === "function") {
    activeEl.blur();
  }

  const doScroll = () => {
    if (target && target.scrollTop > 0) {
      target.scrollTop = 0;
    }

    const headerHeight =
      document.querySelector("header")?.getBoundingClientRect().height ?? 0;
    const targetTop = target
      ? Math.max(
          0,
          Math.round(target.getBoundingClientRect().top + window.scrollY - headerHeight - 10)
        )
      : 0;

    if (window.scrollY > targetTop) {
      window.scrollTo({ top: targetTop, left: 0, behavior: "auto" });
      if (document.documentElement && document.documentElement.scrollTop > targetTop) {
        document.documentElement.scrollTop = targetTop;
      }
      if (document.body && document.body.scrollTop > targetTop) {
        document.body.scrollTop = targetTop;
      }
    }
  };

  window.requestAnimationFrame(() => {
    doScroll();
  });
}

/**
 * Shared compact page-number sequence generator (e.g. [1, "...", 4, 5, 6, "...", 12])
 * reused across all paginated tabs via PaginationBar.
 */
export function getVisiblePageNumbers(current: number, total: number): Array<number | "..."> {
  if (total <= 5) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: Array<number | "..."> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("...");
  for (let i = start; i <= end; i++) pages.push(i);
  if (end < total - 1) pages.push("...");
  pages.push(total);
  return pages;
}

/**
 * Formats a Date (default: now + offsetMinutes rounded up to the next 10-minute mark)
 * as a local `YYYY-MM-DDTHH:mm` string for `<input type="datetime-local">`.
 */
export function toDateTimeLocalValue(date?: Date, offsetMinutes = 0): string {
  const baseMs = (date ? date.getTime() : Date.now()) + offsetMinutes * 60_000;
  const roundedMs = date ? baseMs : Math.ceil(baseMs / (10 * 60_000)) * (10 * 60_000);
  const d = new Date(roundedMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

