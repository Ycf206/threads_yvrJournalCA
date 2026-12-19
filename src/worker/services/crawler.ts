import type { DataSource, SourceConfig } from "../../shared/types";
import { writeLog } from "../lib/logger";
import { getAllSettings } from "../lib/settings";
import type { WorkerEnv } from "../types";
import { computeDedupeKeys, extractStableExternalId } from "./dedupe";

export interface CrawledItemCandidate {
  externalId: string | null;
  title: string;
  summary: string;
  url: string;
  affiliateUrl: string | null;
  imageUrl: string | null;
  author: string | null;
  priceText: string | null;
  publishedAt: string | null;
  isEvent?: boolean;
  eventStartDate?: string | null;
  eventEndDate?: string | null;
  metadata: Record<string, unknown>;
}

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_MAX_RESPONSE_BYTES = 512 * 1024; // 512 KB cap for RSS/JSON
const LARGE_HTML_MAX_RESPONSE_BYTES = 1800 * 1024; // 1.8 MB cap for JSON-LD / Next.js event pages
const CRON_SLOT_MS = 10 * 60 * 1000; // Cloudflare Cron runs every 10 minutes (:00, :10, :20, :30, :40, :50)
const CRON_DUE_GRACE_MS = 90 * 1000; // 90s tolerance so execution seconds never skip a 10-min tick

// Cache Intl.DateTimeFormat instances at module scope to avoid expensive ICU allocations inside Cron loops
const VANCOUVER_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Vancouver",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const VANCOUVER_WEEKDAY_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Vancouver",
  weekday: "short",
});

const VANCOUVER_PARTS_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Vancouver",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/**
 * Aligns `next_fetch_at` to the 10-minute Cron boundary anchored to the current slot,
 * preventing seconds-level drift (e.g. finishing at :40:12 -> next_fetch_at :50:12 -> skipped at :50:00).
 * Optional `staggerSlots` gently spreads manual crawl-all sources across consecutive 10-minute Cron ticks
 * so hourly/6h/12h/24h sources do not all become due on the exact same minute.
 */
export function computeAlignedNextFetchIso(
  frequencyMinutes: number,
  now: Date = new Date(),
  staggerSlots = 0
): string {
  const safeFreqMin = Math.max(10, Math.floor(frequencyMinutes));
  const safeFreqMs = safeFreqMin * 60 * 1000;
  const currentSlotMs = Math.floor(now.getTime() / CRON_SLOT_MS) * CRON_SLOT_MS;
  const maxStaggerSlots = safeFreqMin >= 60 ? Math.min(5, Math.floor(safeFreqMin / 10) - 1) : 0;
  const effectiveStagger = Math.max(0, Math.min(maxStaggerSlots, Math.floor(staggerSlots)));
  return new Date(currentSlotMs + safeFreqMs + effectiveStagger * CRON_SLOT_MS).toISOString();
}

export function getVancouverDateString(date: Date = new Date()): string {
  return VANCOUVER_DATE_FMT.format(date);
}

export function getVancouverWeekday(date: Date = new Date()): string {
  return VANCOUVER_WEEKDAY_FMT.format(date);
}

export function getVancouverDayStartUtcIso(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const targetLocalUtcMs = Date.UTC(y, m - 1, d, 0, 0, 0);
  let guessMs = Date.UTC(y, m - 1, d, 8, 0, 0);

  for (let i = 0; i < 2; i++) {
    const parts = VANCOUVER_PARTS_FMT.formatToParts(new Date(guessMs));
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const hr = Number(map.hour) === 24 ? 0 : Number(map.hour);
    const actualLocalAsUtcMs = Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      hr,
      Number(map.minute),
      Number(map.second)
    );
    const diffMs = actualLocalAsUtcMs - targetLocalUtcMs;
    if (diffMs === 0) break;
    guessMs -= diffMs;
  }

  return new Date(guessMs).toISOString();
}

/**
 * Returns the UTC ISO start timestamp for the Vancouver retention window.
 * retentionDays = 1 => today 00:00:00 America/Vancouver
 * retentionDays = 3 => 2 days ago 00:00:00 America/Vancouver
 */
export function getVancouverRetentionCutoffIso(
  retentionDays = 1,
  now: Date = new Date()
): string {
  const safeDays = Math.max(1, Math.min(30, Math.floor(retentionDays)));
  const todayStr = getVancouverDateString(now);
  const [y, m, d] = todayStr.split("-").map(Number);
  const targetCalendarDate = new Date(Date.UTC(y, m - 1, d - (safeDays - 1), 12, 0, 0));
  const targetDateStr = targetCalendarDate.toISOString().slice(0, 10);
  return getVancouverDayStartUtcIso(targetDateStr);
}

/**
 * Returns the UTC ISO start timestamp for tomorrow 00:00:00 America/Vancouver.
 */
export function getVancouverTomorrowStartUtcIso(now: Date = new Date()): string {
  const todayStr = getVancouverDateString(now);
  const [y, m, d] = todayStr.split("-").map(Number);
  const tomorrowCalendarDate = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
  return getVancouverDayStartUtcIso(tomorrowCalendarDate.toISOString().slice(0, 10));
}

/**
 * Streams a fetch Response up to `maxBytes` so large pages never exhaust Worker memory.
 */
async function readBoundedText(
  response: Response,
  maxBytes = DEFAULT_MAX_RESPONSE_BYTES
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (value.byteLength <= remaining) {
        chunks.push(value);
        total += value.byteLength;
      } else {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(combined);
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&hellip;/g, "…");
}

function stripHtmlTags(input: string): string {
  return decodeHtmlEntities(input)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTagContent(block: string, tagNames: string[]): string {
  for (const tag of tagNames) {
    const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
    const match = block.match(regex);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return "";
}

function upgradeBloggerImageUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.hostname.endsWith("blogger.googleusercontent.com") ||
      parsed.hostname.endsWith("bp.blogspot.com")
    ) {
      parsed.pathname = parsed.pathname.replace(
        /\/(?:s\d+(?:-w\d+-h\d+)?(?:-c)?|w\d+-h\d+(?:-c)?)\//,
        "/s1200/"
      );
      return parsed.toString();
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

/**
 * Prioritizes full-resolution <media:content> (picking the widest candidate),
 * <enclosure>, and decoded inline <img> tags over small <media:thumbnail> tags
 * so Threads preview images stay crisp (including Blogger/Atom feeds like BrandEating).
 */
function extractFirstImageUrl(block: string, rawSummary = ""): string | null {
  const mediaContents = [...block.matchAll(/<media:content\b([^>]+)>/gi)];
  let bestUrl: string | null = null;
  let bestWidth = -1;

  for (const m of mediaContents) {
    const attrs = m[1];
    const urlMatch = attrs.match(/url=["'](https?:\/\/[^"']+)["']/i);
    if (!urlMatch?.[1]) continue;
    const typeMatch = attrs.match(/type=["']([^"']+)["']/i);
    const mediumMatch = attrs.match(/medium=["']([^"']+)["']/i);
    if (
      (typeMatch && !typeMatch[1].startsWith("image/")) ||
      (mediumMatch && mediumMatch[1].toLowerCase() !== "image")
    ) {
      continue;
    }
    const widthMatch = attrs.match(/width=["'](\d+)["']/i);
    const width = widthMatch ? Number(widthMatch[1]) : 0;
    if (!bestUrl || width > bestWidth) {
      bestUrl = decodeHtmlEntities(urlMatch[1]);
      bestWidth = width;
    }
  }
  if (bestUrl) return upgradeBloggerImageUrl(bestUrl);

  const enclosureMatch =
    block.match(/<enclosure[^>]+type=["']image\/[^"']+["'][^>]+url=["'](https?:\/\/[^"']+)["']/i) ??
    block.match(/<enclosure[^>]+url=["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/i);
  if (enclosureMatch?.[1]) return upgradeBloggerImageUrl(decodeHtmlEntities(enclosureMatch[1]));

  const decodedSummary = rawSummary ? decodeHtmlEntities(rawSummary) : "";
  for (const source of [block, decodedSummary]) {
    if (!source) continue;
    const imgMatch = source.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    if (imgMatch?.[1] && !/gravatar|emoji|pixel|1x1/i.test(imgMatch[1])) {
      return upgradeBloggerImageUrl(decodeHtmlEntities(imgMatch[1]));
    }
  }

  const thumbMatch = block.match(/<media:thumbnail[^>]+url=["'](https?:\/\/[^"']+)["']/i);
  return thumbMatch?.[1] ? upgradeBloggerImageUrl(decodeHtmlEntities(thumbMatch[1])) : null;
}

function parseDateSafe(raw: string): string | null {
  if (!raw) return null;
  const cleaned = stripHtmlTags(raw);
  const ts = Date.parse(cleaned);
  return Number.isFinite(ts) ? new Date(ts).toISOString() : null;
}

/**
 * Detects CTV News Arc XP RSS's known bug where UTC wall-clock timestamps are emitted
 * with a bogus '-0400' suffix (shifting every article +4 hours into the future).
 */
function shouldFixCtvBogusMinus0400(
  baseUrl: string,
  rawDates: string[],
  nowMs: number
): boolean {
  if (!/ctvnews\.ca\/arc\/outboundfeeds\/rss/i.test(baseUrl)) return false;
  const minus0400Dates = rawDates.filter((d) => /\s-0400\s*$/i.test(d));
  if (minus0400Dates.length === 0) return false;
  // Trigger if any item lands in the future (> 5 min ahead) OR if we are in winter standard time (Nov-Feb)
  const hasFutureItem = minus0400Dates.some((d) => {
    const ts = Date.parse(d);
    return Number.isFinite(ts) && ts > nowMs + 5 * 60 * 1000;
  });
  if (hasFutureItem) return true;
  const monthUtc = new Date(nowMs).getUTCMonth() + 1;
  return monthUtc >= 11 || monthUtc <= 2;
}

function isInternalServiceHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().trim();
  if (!host) return true;
  if (
    !host.includes(".") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".svc") ||
    host.endsWith(".cluster.local") ||
    host.includes(":")
  ) {
    return true;
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

export function resolveUrl(href: string, baseUrl: string): string | null {
  const trimmed = decodeHtmlEntities(href.trim());
  if (!trimmed) return null;
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    const base = new URL(baseUrl);
    // Rewrite internal container/reverse-proxy hostnames (e.g. CFIA Drupal's http://rsams-drupal-nginx/en/alert-recall/...)
    // back to the feed's public origin while keeping the full article path, query, and hash intact.
    if (isInternalServiceHostname(resolved.hostname) && !isInternalServiceHostname(base.hostname)) {
      resolved.protocol = base.protocol;
      resolved.hostname = base.hostname;
      resolved.port = base.port;
    } else if (
      resolved.hostname.toLowerCase() === base.hostname.toLowerCase() &&
      resolved.protocol === "http:" &&
      base.protocol === "https:"
    ) {
      resolved.protocol = "https:";
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

/**
 * Normalizes an external official website URL (e.g. "https://merrybright.ca/" or "merrybright.ca")
 * without ever accidentally resolving empty or relative strings onto an aggregator domain.
 */
function normalizeExternalWebsiteUrl(raw: string): string | null {
  let trimmed = decodeHtmlEntities(raw.trim());
  if (!trimmed) return null;
  if (trimmed.startsWith("//")) {
    trimmed = `https:${trimmed}`;
  } else if (!/^https?:\/\//i.test(trimmed)) {
    if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#].*)?$/i.test(trimmed)) {
      trimmed = `https://${trimmed}`;
    } else {
      return null;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname.includes(".")) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function parseRssOrAtomXml(
  xml: string,
  baseUrl: string,
  maxItems = 20,
  nowMs: number = Date.now()
): CrawledItemCandidate[] {
  const candidates: CrawledItemCandidate[] = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi);
  const entryMatches = !itemMatches ? xml.match(/<entry\b[\s\S]*?<\/entry>/gi) : null;
  const blocks = itemMatches ?? entryMatches ?? [];

  const dateTags = [
    "pubDate",
    "published",
    "updated",
    "dc:date",
    "a10:updated",
    "atom:updated",
  ];
  const rawDatesForCheck = blocks
    .slice(0, maxItems)
    .map((b) => stripHtmlTags(extractTagContent(b, dateTags)));
  const fixCtvUtcOffset = shouldFixCtvBogusMinus0400(baseUrl, rawDatesForCheck, nowMs);

  for (const block of blocks) {
    if (candidates.length >= maxItems) break;

    const rawTitle = extractTagContent(block, ["title"]);
    const title = stripHtmlTags(rawTitle);
    if (!title) continue;

    let rawLink = extractTagContent(block, ["link"]);
    if (!rawLink) {
      const atomLink =
        block.match(/<link[^>]+rel=["']alternate["'][^>]+href=["']([^"']+)["']/i) ??
        block.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']alternate["']/i) ??
        block.match(/<link[^>]+href=["']([^"']+)["']/i);
      rawLink = atomLink?.[1] ?? "";
    }
    const url = resolveUrl(stripHtmlTags(rawLink), baseUrl);
    if (!url) continue;

    const rawDesc = extractTagContent(block, ["description", "summary"]) || "";
    const rawEncoded = extractTagContent(block, ["content:encoded", "content"]) || "";
    const cleanRssBody = (raw: string) =>
      stripHtmlTags(raw)
        .replace(/The post .+? appeared first on .+$/i, "")
        .replace(/\s*\[\.\.\.\]\s*$/i, "…")
        .trim();
    const cleanedDesc = cleanRssBody(rawDesc);
    const cleanedEncoded = cleanRssBody(rawEncoded);
    const rawSummary = rawEncoded || rawDesc;
    const summary = (
      cleanedEncoded.length > cleanedDesc.length + 40 ? cleanedEncoded : cleanedDesc || cleanedEncoded
    ).slice(0, 1200);
    const guid = stripHtmlTags(extractTagContent(block, ["guid", "id"])) || null;
    const author =
      stripHtmlTags(extractTagContent(block, ["dc:creator", "author", "creator"])) || null;
    let rawDate = stripHtmlTags(extractTagContent(block, dateTags));
    if (fixCtvUtcOffset && /\s-0400\s*$/i.test(rawDate)) {
      rawDate = rawDate.replace(/\s-0400\s*$/i, " +0000");
    }
    const publishedAt = parseDateSafe(rawDate);
    const imageUrl = extractFirstImageUrl(block, rawSummary);

    candidates.push({
      externalId: extractStableExternalId(url, guid),
      title: title.slice(0, 260),
      summary,
      url,
      affiliateUrl: null,
      imageUrl,
      author: author ? author.slice(0, 100) : null,
      priceText: null,
      publishedAt,
      metadata: { parser: "rss" },
    });
  }

  return candidates;
}

export function parseTranslinkAlertsJson(
  jsonText: string,
  maxItems = 20,
  cutoffIso?: string
): CrawledItemCandidate[] {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];

  const cutoffMs = cutoffIso ? Date.parse(cutoffIso) : NaN;
  const candidates: CrawledItemCandidate[] = [];

  // Sort newest startTime first so today's alerts appear before older long-running advisories
  const sorted = [...raw].sort((a, b) => {
    const tA = Date.parse(String((a as Record<string, unknown>)?.startTime ?? "")) || 0;
    const tB = Date.parse(String((b as Record<string, unknown>)?.startTime ?? "")) || 0;
    return tB - tA;
  });

  for (const entry of sorted) {
    if (candidates.length >= maxItems) break;
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    if (item.closed === true) continue;

    const startIso =
      parseDateSafe(String(item.startTime ?? "")) ??
      (Array.isArray(item.activePeriods) && item.activePeriods[0]
        ? parseDateSafe(String((item.activePeriods[0] as Record<string, unknown>).startTime ?? ""))
        : null);

    if (Number.isFinite(cutoffMs) && startIso) {
      if (Date.parse(startIso) < cutoffMs) continue;
    }

    const alertId = String(item.alertId ?? item.id ?? "").trim();
    const route = String(item.routeLongName ?? item.routeId ?? item.stationName ?? "").trim();
    const alertText = stripHtmlTags(String(item.alertText ?? "")).trim();
    const header = stripHtmlTags(String(item.header ?? "")).trim();
    const description = stripHtmlTags(String(item.description ?? "")).trim();
    const effect = String(item.effect ?? "").trim();
    const directions = Array.isArray(item.directions)
      ? item.directions.map((d) => String(d)).filter(Boolean)
      : [];

    const headline = alertText || header;
    if (!headline) continue;

    const title = route ? `[${route}] ${headline}` : headline;
    const summaryParts: string[] = [];
    if (header && header !== headline) summaryParts.push(header);
    if (description) summaryParts.push(description);
    if (directions.length > 0) summaryParts.push(`影響方向：${directions.join(" / ")}`);
    if (effect) summaryParts.push(`狀態：${effect}`);

    candidates.push({
      externalId: alertId ? `translink-alert:${alertId}` : null,
      title: title.slice(0, 260),
      summary: summaryParts.join("\n").slice(0, 600),
      url: `https://www.translink.ca/alerts#alert-${encodeURIComponent(alertId || String(candidates.length + 1))}`,
      affiliateUrl: null,
      imageUrl: null,
      author: "TransLink",
      priceText: item.critical === true ? "緊急交通警報" : null,
      publishedAt: startIso ?? new Date().toISOString(),
      metadata: {
        parser: "translink_alerts",
        alertId,
        route,
        effect,
        critical: Boolean(item.critical),
      },
    });
  }

  return candidates;
}

export function parseTranslinkBannerJson(
  jsonText: string,
  maxItems = 10
): CrawledItemCandidate[] {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return [];
  }
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).alerts)
      ? ((raw as Record<string, unknown>).alerts as unknown[])
      : [];

  const nowIso = new Date().toISOString();
  const candidates: CrawledItemCandidate[] = [];

  for (const entry of list) {
    if (candidates.length >= maxItems) break;
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    if (item.closed === true) continue;

    const title = stripHtmlTags(
      String(item.title ?? item.header ?? item.alertText ?? item.message ?? item.text ?? "")
    ).trim();
    if (!title) continue;

    const description = stripHtmlTags(
      String(item.description ?? item.body ?? item.details ?? "")
    ).trim();
    const id = String(item.alertId ?? item.id ?? "").trim();
    const link =
      resolveUrl(String(item.url ?? item.link ?? ""), "https://www.translink.ca/alerts") ??
      `https://www.translink.ca/alerts#banner-${encodeURIComponent(id || title.slice(0, 32))}`;
    const publishedAt =
      parseDateSafe(String(item.startTime ?? item.updatedAt ?? item.createdAt ?? "")) ?? nowIso;

    candidates.push({
      externalId: id ? `translink-banner:${id}` : null,
      title: `[TransLink 公告] ${title}`.slice(0, 260),
      summary: description.slice(0, 600),
      url: link,
      affiliateUrl: null,
      imageUrl: null,
      author: "TransLink",
      priceText: "重要公告",
      publishedAt,
      metadata: { parser: "translink_banner", bannerId: id || null },
    });
  }

  return candidates;
}

export function parseEventbriteJsonLd(
  html: string,
  baseUrl: string,
  maxItems = 20
): CrawledItemCandidate[] {
  const candidates: CrawledItemCandidate[] = [];
  const seenUrls = new Set<string>();
  const nowIso = new Date().toISOString();

  const ldMatches = html.matchAll(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  );

  for (const m of ldMatches) {
    if (candidates.length >= maxItems) break;
    let parsed: unknown;
    try {
      parsed = JSON.parse(m[1].trim());
    } catch {
      continue;
    }

    const queue: unknown[] = Array.isArray(parsed) ? [...parsed] : [parsed];
    while (queue.length > 0 && candidates.length < maxItems) {
      const node = queue.shift();
      if (!node || typeof node !== "object") continue;
      const obj = node as Record<string, unknown>;

      if (Array.isArray(obj.itemListElement)) {
        for (const el of obj.itemListElement) {
          if (el && typeof el === "object" && (el as Record<string, unknown>).item) {
            queue.push((el as Record<string, unknown>).item);
          } else {
            queue.push(el);
          }
        }
        continue;
      }

      if (String(obj["@type"] ?? "").toLowerCase().includes("event")) {
        const title = stripHtmlTags(String(obj.name ?? "")).trim();
        const url = resolveUrl(String(obj.url ?? ""), baseUrl);
        if (!title || !url || seenUrls.has(url)) continue;
        seenUrls.add(url);

        const startRaw = String(obj.startDate ?? "").trim();
        const endRaw = String(obj.endDate ?? "").trim();
        const startDate = formatVancouverEventDate(startRaw);
        const endDate = formatVancouverEventDate(endRaw) || startDate;
        const dateRange =
          startDate && endDate && endDate !== startDate
            ? `${startDate} 至 ${endDate}`
            : startDate;
        const desc = stripHtmlTags(String(obj.description ?? "")).trim();
        const loc = obj.location as Record<string, unknown> | undefined;
        const venue = String(loc?.name ?? "").trim();

        let imageUrl: string | null = null;
        if (typeof obj.image === "string") {
          imageUrl = obj.image;
        } else if (Array.isArray(obj.image) && typeof obj.image[0] === "string") {
          imageUrl = obj.image[0];
        } else if (obj.image && typeof obj.image === "object") {
          imageUrl = String((obj.image as Record<string, unknown>).url ?? "") || null;
        }

        const summaryParts: string[] = [];
        if (dateRange) {
          summaryParts.push(`活動日期：${dateRange}`);
        }
        if (venue) summaryParts.push(`地點：${venue}`);
        if (desc) summaryParts.push(desc);

        candidates.push({
          externalId: extractStableExternalId(url, null),
          title: title.slice(0, 260),
          summary: summaryParts.join("\n").slice(0, 600),
          url,
          affiliateUrl: null,
          imageUrl,
          author: "Eventbrite",
          priceText: dateRange ? `📅 ${dateRange}` : null,
          publishedAt: nowIso,
          isEvent: true,
          eventStartDate: startDate || null,
          eventEndDate: endDate || null,
          metadata: {
            parser: "eventbrite_jsonld",
            isUpcomingEvent: true,
            startDate,
            endDate,
            venue,
          },
        });
      }
    }
  }

  return candidates;
}

const DESTINATION_VANCOUVER_SANITY_API =
  "https://flus6j8v.apicdn.sanity.io/v2024-02-13/data/query/production";

export function buildDestinationVancouverSanityUrl(maxItems = 20): string {
  const limit = Math.max(1, Math.min(30, Math.floor(maxItems)));
  const groq = `*[
    _type == "event" &&
    defined(slug.current) &&
    !defined(postOptions[destination == "ai-concierge-database" && (selected == true || selected == "true")][0]) &&
    count(postOptions[destination == "vancouver" && (selected == true || selected == "true")]) > 0 &&
    endDate > now()
  ] | order(coalesce(nextDate, startDate) asc)[0...${limit}]{
    _id,
    title,
    "slug": slug.current,
    startDate,
    endDate,
    nextDate,
    description,
    venue,
    "address": address.formattedAddress,
    website,
    bookingLink,
    isFree,
    categories,
    "imageUrl": media.image.asset->url
  }`
    .replace(/\s+/g, " ")
    .trim();

  return `${DESTINATION_VANCOUVER_SANITY_API}?query=${encodeURIComponent(groq)}`;
}

function formatVancouverEventDate(rawIso: string): string {
  const trimmed = rawIso.trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return trimmed.slice(0, 10);
  return getVancouverDateString(new Date(ms));
}

function normalizeSanityImageUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.hostname === "cdn.sanity.io") {
      // Force crisp JPEG (<= 1600px wide) so Meta Threads API accepts WebP or giant source assets
      parsed.searchParams.set("w", "1600");
      parsed.searchParams.set("fm", "jpg");
      parsed.searchParams.set("q", "85");
      parsed.searchParams.set("fit", "max");
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function parseDestinationVancouverEvents(
  jsonText: string,
  maxItems = 20,
  now: Date = new Date()
): CrawledItemCandidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }

  const rows =
    parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).result)
      ? ((parsed as Record<string, unknown>).result as Array<Record<string, unknown>>)
      : [];

  const nowIso = now.toISOString();
  const seenSlugs = new Set<string>();
  const candidates: CrawledItemCandidate[] = [];

  for (const row of rows) {
    if (candidates.length >= maxItems) break;
    if (!row || typeof row !== "object") continue;

    const slug = String(row.slug ?? "").trim();
    const title = stripHtmlTags(String(row.title ?? "")).trim();
    if (!slug || !title || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);

    const id = String(row._id ?? slug).trim();
    const url = `https://www.destinationvancouver.com/events/listings/${encodeURIComponent(slug)}`;

    const startRaw = String(row.startDate ?? row.nextDate ?? "").trim();
    const endRaw = String(row.endDate ?? "").trim();
    const startDate = formatVancouverEventDate(startRaw);
    const endDate = formatVancouverEventDate(endRaw) || startDate;
    const dateRange =
      startDate && endDate && endDate !== startDate
        ? `${startDate} 至 ${endDate}`
        : startDate || endDate;

    const venue = stripHtmlTags(String(row.venue ?? "")).trim();
    const address = stripHtmlTags(String(row.address ?? "")).trim();
    const desc = stripHtmlTags(String(row.description ?? "")).trim();
    const imageUrl = normalizeSanityImageUrl(String(row.imageUrl ?? ""));
    const rawWebsite = String(row.website ?? "").trim();
    const rawBooking = String(row.bookingLink ?? "").trim();
    const officialWebsite =
      normalizeExternalWebsiteUrl(rawWebsite) ??
      normalizeExternalWebsiteUrl(rawBooking) ??
      null;
    const bookingLink = normalizeExternalWebsiteUrl(rawBooking);

    const summaryParts: string[] = [];
    if (dateRange) summaryParts.push(`活動日期：${dateRange}`);
    if (venue) {
      summaryParts.push(
        address && !address.toLowerCase().startsWith(venue.toLowerCase())
          ? `地點：${venue}（${address}）`
          : `地點：${venue}`
      );
    } else if (address) {
      summaryParts.push(`地點：${address}`);
    }
    if (desc) summaryParts.push(desc);

    candidates.push({
      externalId: `dv-event:${id}`,
      title: title.slice(0, 260),
      summary: summaryParts.join("\n").slice(0, 600),
      url,
      affiliateUrl: null,
      imageUrl,
      author: "Destination Vancouver",
      priceText: dateRange ? `📅 ${dateRange}` : null,
      publishedAt: nowIso,
      isEvent: true,
      eventStartDate: startDate || null,
      eventEndDate: endDate || null,
      metadata: {
        parser: "destination_vancouver",
        isUpcomingEvent: true,
        startDate,
        endDate,
        venue,
        officialWebsite,
        bookingLink,
      },
    });
  }

  return candidates;
}

/**
 * On-demand single-event lookup from Destination Vancouver Sanity API so already-stored
 * events immediately resolve their official website (e.g. https://merrybright.ca/)
 * even before the next scheduled crawl.
 */
export async function fetchDestinationVancouverOfficialWebsite(
  eventUrl: string
): Promise<{ officialWebsite: string | null; bookingLink: string | null }> {
  const match = eventUrl.match(
    /^https?:\/\/(?:www\.)?destinationvancouver\.com\/events\/listings\/([^/?#]+)/i
  );
  if (!match?.[1]) {
    return { officialWebsite: null, bookingLink: null };
  }

  let slug = match[1];
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // Keep raw slug if already unencoded
  }
  const safeSlug = slug.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const groq = `*[_type == "event" && slug.current == "${safeSlug}"][0]{ website, bookingLink }`;
  const apiUrl = `${DESTINATION_VANCOUVER_SANITY_API}?query=${encodeURIComponent(groq)}`;

  try {
    const resp = await fetch(apiUrl, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(4_500),
    });
    if (!resp.ok) return { officialWebsite: null, bookingLink: null };
    const data = (await resp.json()) as {
      result?: { website?: string; bookingLink?: string } | null;
    };
    const rawWebsite = String(data.result?.website ?? "").trim();
    const rawBooking = String(data.result?.bookingLink ?? "").trim();
    const officialWebsite =
      normalizeExternalWebsiteUrl(rawWebsite) ??
      normalizeExternalWebsiteUrl(rawBooking) ??
      null;
    const bookingLink = normalizeExternalWebsiteUrl(rawBooking);
    return { officialWebsite, bookingLink };
  } catch {
    return { officialWebsite: null, bookingLink: null };
  }
}

const SIX04NOW_EVENTS_API = "https://604now.com/wp-json/tribe/events/v1/events";

export function build604NowEventsApiUrl(maxItems = 20, now: Date = new Date()): string {
  const limit = Math.max(1, Math.min(30, Math.floor(maxItems)));
  const todayStr = getVancouverDateString(now);
  return `${SIX04NOW_EVENTS_API}?per_page=${limit}&start_date=${encodeURIComponent(`${todayStr} 00:00:00`)}`;
}

export function parse604NowEventsJson(
  jsonText: string,
  maxItems = 20,
  now: Date = new Date()
): CrawledItemCandidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }

  const events =
    parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).events)
      ? ((parsed as Record<string, unknown>).events as Array<Record<string, unknown>>)
      : [];

  const nowIso = now.toISOString();
  const seenUrls = new Set<string>();
  const candidates: CrawledItemCandidate[] = [];

  for (const ev of events) {
    if (candidates.length >= maxItems) break;
    if (!ev || typeof ev !== "object") continue;

    const title = stripHtmlTags(String(ev.title ?? "")).trim();
    const url = resolveUrl(String(ev.url ?? ""), "https://604now.com/");
    if (!title || !url || seenUrls.has(url)) continue;
    seenUrls.add(url);

    const id = String(ev.id ?? "").trim();
    // Tribe Events API returns start_date / end_date in site-local Vancouver time ("YYYY-MM-DD HH:mm:ss")
    const startDate = formatVancouverEventDate(String(ev.start_date ?? "").slice(0, 10));
    const endDate = formatVancouverEventDate(String(ev.end_date ?? "").slice(0, 10)) || startDate;
    const dateRange =
      startDate && endDate && endDate !== startDate
        ? `${startDate} 至 ${endDate}`
        : startDate || endDate;

    const rawVenue =
      ev.venue && !Array.isArray(ev.venue) && typeof ev.venue === "object"
        ? (ev.venue as Record<string, unknown>)
        : null;
    const venueName = stripHtmlTags(String(rawVenue?.venue ?? "")).trim();
    const venueAddress = stripHtmlTags(String(rawVenue?.address ?? "")).trim();
    const venueCity = stripHtmlTags(String(rawVenue?.city ?? "")).trim();
    const addressLine = [venueAddress, venueCity].filter(Boolean).join(", ");

    const rawImage =
      ev.image && !Array.isArray(ev.image) && typeof ev.image === "object"
        ? (ev.image as Record<string, unknown>)
        : null;
    const imageUrl = resolveUrl(String(rawImage?.url ?? ""), "https://604now.com/");

    const officialWebsite = normalizeExternalWebsiteUrl(String(ev.website ?? ""));
    const desc = stripHtmlTags(String(ev.excerpt || ev.description || "")).trim();

    const summaryParts: string[] = [];
    if (dateRange) summaryParts.push(`活動日期：${dateRange}`);
    if (venueName) {
      summaryParts.push(
        addressLine && !venueName.toLowerCase().includes(addressLine.toLowerCase())
          ? `地點：${venueName}（${addressLine}）`
          : `地點：${venueName}`
      );
    } else if (addressLine) {
      summaryParts.push(`地點：${addressLine}`);
    }
    if (desc) summaryParts.push(desc);

    candidates.push({
      externalId: id ? `604now-event:${id}` : null,
      title: title.slice(0, 260),
      summary: summaryParts.join("\n").slice(0, 600),
      url,
      affiliateUrl: null,
      imageUrl,
      author: "604 Now",
      priceText: dateRange ? `📅 ${dateRange}` : null,
      publishedAt: nowIso,
      isEvent: true,
      eventStartDate: startDate || null,
      eventEndDate: endDate || null,
      metadata: {
        parser: "six04now_events",
        isUpcomingEvent: true,
        startDate,
        endDate,
        venue: venueName,
        officialWebsite,
      },
    });
  }

  return candidates;
}

export function parseFlippFlyersJson(
  jsonText: string,
  maxItems = 20,
  todayVancouverDate?: string
): CrawledItemCandidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }

  const flyers =
    parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).flyers)
      ? ((parsed as Record<string, unknown>).flyers as Array<Record<string, unknown>>)
      : [];

  const targetDate = todayVancouverDate || getVancouverDateString();
  const nowIso = new Date().toISOString();
  const candidates: CrawledItemCandidate[] = [];

  for (const flyer of flyers) {
    if (candidates.length >= maxItems) break;
    const id = flyer.id;
    const validFrom = String(flyer.valid_from ?? "").slice(0, 10);
    const validTo = String(flyer.valid_to ?? "").slice(0, 10);
    if (!id || validFrom !== targetDate) continue;

    const merchant = String(flyer.merchant ?? "商店").trim();
    const flyerName = String(flyer.name ?? "優惠傳單").trim();
    const categories = Array.isArray(flyer.categories)
      ? flyer.categories.map((c) => String(c)).filter((c) => c && c !== "All Flyers")
      : [];
    const period = validTo ? `${validFrom} 至 ${validTo}` : validFrom;

    // Note: Flipp renders full flyers as tiled canvas (up to 22000px wide); only cover thumbnails exist as single JPEGs
    const imageUrl =
      String(flyer.mobile_thumbnail_url ?? flyer.premium_thumbnail_url ?? flyer.thumbnail_url ?? "").trim() ||
      null;

    candidates.push({
      externalId: `flipp-flyer:${id}`,
      title: `${merchant} ${flyerName} (${period})`.slice(0, 260),
      summary: [
        `商店名稱：${merchant}`,
        `優惠期：${period}`,
        categories.length > 0 ? `分類：${categories.join("、")}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      url: `https://flipp.com/en-ca/vancouver-bc/flyer/${encodeURIComponent(String(id))}`,
      affiliateUrl: null,
      imageUrl,
      author: merchant,
      priceText: `優惠期：${period}`,
      publishedAt: nowIso,
      metadata: {
        parser: "flipp_flyers",
        isFlyer: true,
        flyerId: id,
        merchant,
        validFrom,
        validTo,
      },
    });
  }

  return candidates;
}

function defaultTntWeeklyPeriod(now: Date): string {
  const startStr = getVancouverDateString(now);
  const [y, m, d] = startStr.split("-").map(Number);
  const endDate = new Date(Date.UTC(y, m - 1, d + 6, 12, 0, 0));
  return `${startStr} 至 ${endDate.toISOString().slice(0, 10)}`;
}

/**
 * Adaptive parser for T&T Supermarket V3 eFlyer API:
 * https://www.tntsupermarket.com/rest/V3/xmapi/get-store-eflyers?postcode=V6P&default=1
 * Extracts every flyer `image_url` along with store name & validity period.
 */
export function parseTntEflyersJson(
  jsonText: string,
  maxItems = 15,
  now: Date = new Date()
): CrawledItemCandidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }

  const nowIso = now.toISOString();
  const fallbackPeriod = defaultTntWeeklyPeriod(now);
  const seenImages = new Set<string>();
  const candidates: CrawledItemCandidate[] = [];

  interface ContextInfo {
    storeName: string;
    validFrom: string;
    validTo: string;
    flyerTitle: string;
  }

  function extractContext(obj: Record<string, unknown>, parent: ContextInfo): ContextInfo {
    const storeName = String(
      obj.store_name ?? obj.storeName ?? obj.branch_name ?? obj.merchant ?? parent.storeName
    ).trim();
    const validFrom = String(
      obj.valid_from ??
        obj.start_date ??
        obj.start_time ??
        obj.from_date ??
        obj.effective_date ??
        parent.validFrom
    )
      .trim()
      .slice(0, 10);
    const validTo = String(
      obj.valid_to ??
        obj.end_date ??
        obj.end_time ??
        obj.to_date ??
        obj.expiry_date ??
        obj.expire_date ??
        parent.validTo
    )
      .trim()
      .slice(0, 10);
    const flyerTitle = String(obj.title ?? obj.flyer_name ?? obj.name ?? parent.flyerTitle).trim();
    return {
      storeName: storeName || "T&T 大統華超級市場",
      validFrom,
      validTo,
      flyerTitle,
    };
  }

  function walk(node: unknown, ctx: ContextInfo) {
    if (candidates.length >= maxItems || !node) return;
    if (Array.isArray(node)) {
      for (const el of node) {
        if (candidates.length >= maxItems) break;
        walk(el, ctx);
      }
      return;
    }
    if (typeof node !== "object") return;

    const obj = node as Record<string, unknown>;
    const nextCtx = extractContext(obj, ctx);

    const rawImg = String(
      obj.image_url ?? obj.imageUrl ?? obj.flyer_image ?? obj.img_url ?? ""
    ).trim();

    if (rawImg && /\.(?:jpg|jpeg|png|webp)(?:\?|$)/i.test(rawImg)) {
      const resolvedImg = resolveUrl(rawImg, "https://www.tntsupermarket.com/");
      if (resolvedImg && !seenImages.has(resolvedImg)) {
        seenImages.add(resolvedImg);
        const pageNum = candidates.length + 1;
        const period =
          nextCtx.validFrom && nextCtx.validTo
            ? `${nextCtx.validFrom} 至 ${nextCtx.validTo}`
            : nextCtx.validFrom || fallbackPeriod;

        const baseLabel = nextCtx.flyerTitle || `${nextCtx.storeName} 每週特價傳單`;
        const title = `${baseLabel} (第 ${pageNum} 頁 · ${period})`;
        const imgFileKey = resolvedImg.split("/").pop()?.replace(/[^a-zA-Z0-9._-]/g, "") || `p${pageNum}`;

        candidates.push({
          externalId: `tnt-eflyer:${imgFileKey}`,
          title: title.slice(0, 260),
          summary: [
            `商店名稱：${nextCtx.storeName}`,
            `優惠期：${period}`,
            nextCtx.flyerTitle ? `主題：${nextCtx.flyerTitle}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
          url: `https://www.tntsupermarket.com/cht/#eflyer-${encodeURIComponent(imgFileKey)}`,
          affiliateUrl: null,
          imageUrl: resolvedImg,
          author: nextCtx.storeName,
          priceText: `優惠期：${period}`,
          publishedAt: nowIso,
          metadata: {
            parser: "tnt_eflyer",
            isFlyer: true,
            storeName: nextCtx.storeName,
            period,
            page: pageNum,
          },
        });
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === "object") {
        walk(val, nextCtx);
      }
    }
  }

  walk(parsed, {
    storeName: "T&T 大統華超級市場",
    validFrom: "",
    validTo: "",
    flyerTitle: "",
  });

  return candidates;
}

export function parseHtmlListings(
  html: string,
  baseUrl: string,
  config: SourceConfig
): CrawledItemCandidate[] {
  const maxItems = Math.max(1, Math.min(30, Number(config.maxItems ?? 15)));
  const candidates: CrawledItemCandidate[] = [];
  const seenUrls = new Set<string>();
  const lowerUrl = baseUrl.toLowerCase();

  let customLinkRegex: RegExp | null = null;
  if (config.linkPattern?.trim()) {
    try {
      customLinkRegex = new RegExp(config.linkPattern.trim(), "i");
    } catch {
      customLinkRegex = null;
    }
  }

  let excludeRegex: RegExp | null = null;
  if (config.excludePattern?.trim()) {
    try {
      excludeRegex = new RegExp(config.excludePattern.trim(), "i");
    } catch {
      excludeRegex = null;
    }
  }

  const anchorRegex = /<a\b([^>]*?)href=["']([^"'#][^"']*)["']([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = anchorRegex.exec(html)) !== null && candidates.length < maxItems) {
    const attrs = `${match[1]} ${match[3]}`;
    const rawHref = match[2];
    const innerHtml = match[4];
    const text = stripHtmlTags(innerHtml);

    if (text.length < 10 || text.length > 260) continue;

    const url = resolveUrl(rawHref, baseUrl);
    if (!url || seenUrls.has(url)) continue;

    if (excludeRegex && (excludeRegex.test(url) || excludeRegex.test(text))) {
      continue;
    }

    let matched = false;
    if (customLinkRegex) {
      matched = customLinkRegex.test(url);
    } else if (lowerUrl.includes("forums.redflagdeals.com")) {
      matched =
        /topictitle|topic_title|thread_title/i.test(attrs) ||
        /forums\.redflagdeals\.com\/[a-z0-9-]+-\d{6,}\/?$/i.test(url);
    } else if (lowerUrl.includes("vancouver.ca")) {
      matched =
        /vancouver\.ca\/news-calendar\/(?!news\.aspx|default\.aspx)[a-z0-9-]+\.aspx/i.test(url) ||
        /vancouver\.ca\/news-calendar\/\d{4}\//i.test(url);
    } else if (lowerUrl.includes("translink.ca")) {
      matched =
        /translink\.ca\/news\/20\d\d\//i.test(url) ||
        /buzzer\.translink\.ca\/20\d\d\//i.test(url);
    } else {
      try {
        const parsed = new URL(url);
        const baseHost = new URL(baseUrl).hostname;
        const isSameDomain =
          parsed.hostname === baseHost || parsed.hostname.endsWith(`.${baseHost}`);
        const segments = parsed.pathname.split("/").filter(Boolean);
        const isBoilerplate =
          /^(login|signup|register|privacy|terms|contact|about|tag|category|author|page)$/i.test(
            segments[0] ?? ""
          );
        matched = isSameDomain && segments.length >= 2 && !isBoilerplate && text.length >= 16;
      } catch {
        matched = false;
      }
    }

    if (!matched) continue;
    seenUrls.add(url);

    candidates.push({
      externalId: extractStableExternalId(url, null),
      title: text,
      summary: "",
      url,
      affiliateUrl: null,
      imageUrl: null,
      author: null,
      priceText: null,
      publishedAt: new Date().toISOString(),
      metadata: { parser: "html", sourceUrl: baseUrl },
    });
  }

  return candidates;
}

async function fetchUrlCandidates(
  url: string,
  type: "rss" | "html",
  config: SourceConfig,
  cutoffIso?: string
): Promise<CrawledItemCandidate[]> {
  const parser = config.parser;
  const maxItems = Math.max(1, Math.min(30, Number(config.maxItems ?? 20)));
  const fetchTargetUrl =
    parser === "destination_vancouver"
      ? buildDestinationVancouverSanityUrl(maxItems)
      : parser === "six04now_events"
        ? build604NowEventsApiUrl(maxItems)
        : url;
  const isJsonParser =
    parser === "translink_alerts" ||
    parser === "translink_banner" ||
    parser === "destination_vancouver" ||
    parser === "six04now_events" ||
    parser === "flipp_flyers" ||
    parser === "tnt_eflyer";
  const isLargeResponseParser = parser === "eventbrite_jsonld" || parser === "six04now_events";

  const response = await fetch(fetchTargetUrl, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: isJsonParser
        ? "application/json, text/plain, */*"
        : type === "rss"
          ? "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8"
          : "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-CA,en;q=0.9,zh-TW;q=0.8",
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
    },
    redirect: "follow",
    cf: { cacheTtl: 0, cacheEverything: false },
    signal: AbortSignal.timeout(12_000),
  } as RequestInit);

  if (!response.ok) {
    if (response.status === 403) {
      throw new Error(
        `HTTP 403 Forbidden（目標網站啟用防爬蟲防火牆 WAF 阻擋自動化抓取）`
      );
    }
    throw new Error(`HTTP ${response.status} ${response.statusText || ""}`.trim());
  }

  const maxBytes = isLargeResponseParser ? LARGE_HTML_MAX_RESPONSE_BYTES : DEFAULT_MAX_RESPONSE_BYTES;
  const bodyText = await readBoundedText(response, maxBytes);

  if (parser === "translink_alerts") {
    return parseTranslinkAlertsJson(bodyText, maxItems, cutoffIso);
  }
  if (parser === "translink_banner") {
    return parseTranslinkBannerJson(bodyText, maxItems);
  }
  if (parser === "eventbrite_jsonld") {
    return parseEventbriteJsonLd(bodyText, url, maxItems);
  }
  if (parser === "destination_vancouver") {
    return parseDestinationVancouverEvents(bodyText, maxItems);
  }
  if (parser === "six04now_events") {
    return parse604NowEventsJson(bodyText, maxItems);
  }
  if (parser === "flipp_flyers") {
    return parseFlippFlyersJson(bodyText, maxItems);
  }
  if (parser === "tnt_eflyer") {
    return parseTntEflyersJson(bodyText, maxItems);
  }

  const looksLikeFeed =
    type === "rss" || /<(?:rss|feed|rdf:RDF)\b/i.test(bodyText.slice(0, 1000));

  if (looksLikeFeed) {
    const rssItems = parseRssOrAtomXml(bodyText, url, maxItems);
    if (rssItems.length > 0) return rssItems;
  }

  return parseHtmlListings(bodyText, url, config);
}

export async function testSourceFetch(
  _db: D1Database,
  _env: WorkerEnv,
  params: {
    type: "rss" | "html";
    url: string;
    fallbackUrl?: string | null;
    config?: SourceConfig;
  }
): Promise<{
  ok: boolean;
  usedUrl: string;
  count: number;
  sample: CrawledItemCandidate[];
  error?: string;
}> {
  const config = params.config ?? {};
  try {
    try {
      const items = await fetchUrlCandidates(params.url, params.type, config);
      if (items.length > 0 || !params.fallbackUrl) {
        return { ok: true, usedUrl: params.url, count: items.length, sample: items.slice(0, 5) };
      }
    } catch (primaryErr) {
      if (!params.fallbackUrl) {
        throw primaryErr;
      }
    }

    const fallbackItems = await fetchUrlCandidates(params.fallbackUrl, "html", config);
    return {
      ok: true,
      usedUrl: params.fallbackUrl,
      count: fallbackItems.length,
      sample: fallbackItems.slice(0, 5),
    };
  } catch (err) {
    return {
      ok: false,
      usedUrl: params.url,
      count: 0,
      sample: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface CrawlSourceResult {
  sourceId: string;
  sourceName: string;
  ok: boolean;
  fetchedCount: number;
  insertedCount: number;
  skippedDuplicates: number;
  skippedOutdated?: number;
  error?: string;
}

export async function crawlSingleSource(
  db: D1Database,
  env: WorkerEnv,
  source: DataSource,
  options?: { manual?: boolean; staggerSlots?: number }
): Promise<CrawlSourceResult> {
  let config: SourceConfig = {};
  try {
    config = JSON.parse(source.config_json || "{}") as SourceConfig;
  } catch {
    config = {};
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const nextFetchIso = computeAlignedNextFetchIso(
    source.frequency_minutes,
    now,
    options?.staggerSlots ?? 0
  );

  // Friday-only schedule guard (e.g., T&T weekly eFlyers on Vancouver Friday)
  if (config.fridayOnly && !options?.manual && getVancouverWeekday(now) !== "Fri") {
    const checkAgainIso = new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString();
    await db
      .prepare(
        `UPDATE data_sources
         SET next_fetch_at = ?, last_status = 'ok', last_error = NULL, updated_at = ?
         WHERE id = ?`
      )
      .bind(checkAgainIso, nowIso, source.id)
      .run();
    return {
      sourceId: source.id,
      sourceName: source.name,
      ok: true,
      fetchedCount: 0,
      insertedCount: 0,
      skippedDuplicates: 0,
      skippedOutdated: 0,
    };
  }

  try {
    const retentionCutoffIso = getVancouverRetentionCutoffIso(1, now);
    const retentionCutoffMs = Date.parse(retentionCutoffIso);

    let candidates: CrawledItemCandidate[] = [];

    try {
      candidates = await fetchUrlCandidates(
        source.url,
        source.type,
        config,
        retentionCutoffIso
      );
    } catch (primaryErr) {
      if (source.fallback_url) {
        candidates = await fetchUrlCandidates(
          source.fallback_url,
          "html",
          config,
          retentionCutoffIso
        );
      } else {
        throw primaryErr;
      }
    }
    if (candidates.length === 0 && source.fallback_url) {
      candidates = await fetchUrlCandidates(
        source.fallback_url,
        "html",
        config,
        retentionCutoffIso
      );
    }

    // Keep only items within the Vancouver date window (default: today only),
    // while allowing upcoming/ongoing events (excluding events ending today or earlier) & today's flyers
    const todayDateStr = getVancouverDateString(now);
    let skippedOutdated = 0;
    const freshCandidates: CrawledItemCandidate[] = [];
    for (const candidate of candidates) {
      const isEvent = Boolean(candidate.isEvent || candidate.metadata?.isUpcomingEvent);
      const isFlyer = Boolean(candidate.metadata?.isFlyer);

      if (isEvent) {
        const effEnd = (candidate.eventEndDate || candidate.eventStartDate || "").slice(0, 10);
        if (effEnd && effEnd <= todayDateStr) {
          skippedOutdated++;
          continue;
        }
      } else if (!isFlyer && candidate.publishedAt) {
        const pubMs = Date.parse(candidate.publishedAt);
        if (Number.isFinite(pubMs) && pubMs < retentionCutoffMs) {
          skippedOutdated++;
          continue;
        }
        // Prevent misconfigured news RSS timezones from pushing non-event articles into the future
        if (Number.isFinite(pubMs) && pubMs > now.getTime() + 10 * 60 * 1000) {
          candidate.publishedAt = nowIso;
        }
      }
      freshCandidates.push(candidate);
    }

    // Deduplicate within batch and compute SHA-256 keys in parallel via WebCrypto
    const prepared: Array<{
      candidate: CrawledItemCandidate;
      canonicalUrl: string;
      dedupeHash: string;
      titleFingerprint: string;
    }> = [];
    const batchHashes = new Set<string>();
    const batchTitles = new Set<string>();
    const batchExternalIds = new Set<string>();

    const computedKeys = await Promise.all(
      freshCandidates.map((candidate) =>
        computeDedupeKeys(candidate.url, candidate.title, candidate.externalId)
      )
    );

    for (let idx = 0; idx < freshCandidates.length; idx++) {
      const candidate = freshCandidates[idx];
      const keys = computedKeys[idx];
      const extId = candidate.externalId?.trim() || null;
      if (
        batchHashes.has(keys.dedupeHash) ||
        batchTitles.has(keys.titleFingerprint) ||
        (extId && batchExternalIds.has(extId))
      ) {
        continue;
      }
      batchHashes.add(keys.dedupeHash);
      batchTitles.add(keys.titleFingerprint);
      if (extId) batchExternalIds.add(extId);
      prepared.push({ candidate, ...keys });
    }

    // Check existing hashes, title fingerprints, AND source external_ids (<guid>) in D1
    // (including soft-deleted tombstones) in chunks of 25 to stay safely under D1's 100-bind limit
    const existingHashes = new Set<string>();
    const existingTitleFps = new Set<string>();
    const existingExternalIds = new Set<string>();

    for (let i = 0; i < prepared.length; i += 25) {
      const chunk = prepared.slice(i, i + 25);
      const hashPlaceholders = chunk.map(() => "?").join(",");
      const titlePlaceholders = chunk.map(() => "?").join(",");
      const chunkExtIds = chunk
        .map((p) => p.candidate.externalId?.trim())
        .filter((id): id is string => Boolean(id));

      const extSql =
        chunkExtIds.length > 0
          ? ` OR (source_id = ? AND external_id IN (${chunkExtIds.map(() => "?").join(",")}))`
          : "";
      const bindValues: unknown[] = [
        ...chunk.map((p) => p.dedupeHash),
        ...chunk.map((p) => p.titleFingerprint),
        ...(chunkExtIds.length > 0 ? [source.id, ...chunkExtIds] : []),
      ];

      const { results: existingRows } = await db
        .prepare(
          `SELECT dedupe_hash, title_fingerprint, external_id FROM feed_items
           WHERE dedupe_hash IN (${hashPlaceholders})
              OR title_fingerprint IN (${titlePlaceholders})${extSql}`
        )
        .bind(...bindValues)
        .all<{ dedupe_hash: string; title_fingerprint: string; external_id: string | null }>();

      for (const row of existingRows) {
        existingHashes.add(row.dedupe_hash);
        existingTitleFps.add(row.title_fingerprint);
        if (row.external_id) existingExternalIds.add(row.external_id.trim());
      }
    }

    const toInsert = prepared.filter((p) => {
      const extId = p.candidate.externalId?.trim();
      return (
        !existingHashes.has(p.dedupeHash) &&
        !existingTitleFps.has(p.titleFingerprint) &&
        !(extId && existingExternalIds.has(extId))
      );
    });

    // Backfill newly enriched officialWebsite metadata on already-stored event items
    if (config.parser === "destination_vancouver" || config.parser === "six04now_events") {
      const toEnrich = prepared.filter(
        (p) =>
          (existingHashes.has(p.dedupeHash) || existingTitleFps.has(p.titleFingerprint)) &&
          typeof p.candidate.metadata.officialWebsite === "string" &&
          p.candidate.metadata.officialWebsite.length > 0
      );
      if (toEnrich.length > 0) {
        const enrichStmt = db.prepare(
          `UPDATE feed_items
           SET metadata_json = ?
           WHERE source_id = ?
             AND (dedupe_hash = ? OR title_fingerprint = ?)
             AND COALESCE(json_extract(metadata_json, '$.officialWebsite'), '') IN ('', 'https://www.destinationvancouver.com/', 'https://604now.com/')`
        );
        await db.batch(
          toEnrich.map((entry) =>
            enrichStmt.bind(
              JSON.stringify(entry.candidate.metadata),
              source.id,
              entry.dedupeHash,
              entry.titleFingerprint
            )
          )
        );
      }
    }

    // For Friday-only sources (e.g., T&T eFlyer), if Friday morning hasn't posted new flyers yet,
    // check again in 3 hours; once captured, wait 24 hours so it runs once per Friday.
    const effectiveNextFetchIso =
      config.fridayOnly && !options?.manual && toInsert.length === 0
        ? new Date(now.getTime() + 3 * 60 * 60 * 1000).toISOString()
        : nextFetchIso;

    const skippedDuplicates = freshCandidates.length - toInsert.length;
    const logMessage = `抓取「${source.name}」完成：新增 ${toInsert.length} 則（重複 ${skippedDuplicates}、過期略過 ${skippedOutdated}）`;
    const logMeta = {
      sourceId: source.id,
      fetchedCount: candidates.length,
      insertedCount: toInsert.length,
      skippedDuplicates,
      skippedOutdated,
    };

    // Combine inserts, source schedule update, and system log into ONE D1 batch call
    // to stay well under Cloudflare Workers Free Tier's 50 D1 queries/invocation cap.
    const writeBatch: D1PreparedStatement[] = [];

    if (toInsert.length > 0) {
      const insertStmt = db.prepare(
        `INSERT OR IGNORE INTO feed_items (
          id, source_id, channel_id, external_id, dedupe_hash, title_fingerprint,
          title, summary, url, affiliate_url, image_url, author, price_text,
          metadata_json, published_at, fetched_at, status, is_deleted,
          is_event, event_start_date, event_end_date
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', 0, ?, ?, ?)`
      );

      for (const entry of toInsert) {
        const isEvent =
          entry.candidate.isEvent || Boolean(entry.candidate.metadata?.isUpcomingEvent) ? 1 : 0;
        const eventStartDate =
          entry.candidate.eventStartDate ||
          (typeof entry.candidate.metadata?.startDate === "string"
            ? entry.candidate.metadata.startDate.slice(0, 10) || null
            : null);
        const eventEndDate =
          entry.candidate.eventEndDate ||
          (typeof entry.candidate.metadata?.endDate === "string"
            ? entry.candidate.metadata.endDate.slice(0, 10) || null
            : null) ||
          eventStartDate;
        writeBatch.push(
          insertStmt.bind(
            `item_${crypto.randomUUID()}`,
            source.id,
            entry.candidate.externalId,
            entry.dedupeHash,
            entry.titleFingerprint,
            entry.candidate.title,
            entry.candidate.summary,
            entry.canonicalUrl,
            entry.candidate.affiliateUrl,
            entry.candidate.imageUrl,
            entry.candidate.author,
            entry.candidate.priceText,
            JSON.stringify(entry.candidate.metadata),
            entry.candidate.publishedAt ?? nowIso,
            nowIso,
            isEvent,
            eventStartDate,
            eventEndDate
          )
        );
      }
    }

    writeBatch.push(
      db
        .prepare(
          `UPDATE data_sources
           SET last_fetched_at = ?,
               next_fetch_at = ?,
               last_status = 'ok',
               last_error = NULL,
               last_new_count = ?,
               total_fetched_count = total_fetched_count + ?,
               updated_at = ?
           WHERE id = ?`
        )
        .bind(nowIso, effectiveNextFetchIso, toInsert.length, toInsert.length, nowIso, source.id),
      db
        .prepare(
          `INSERT INTO system_logs (id, level, category, message, metadata_json, created_at)
           VALUES (?, 'success', 'crawler', ?, ?, ?)`
        )
        .bind(`log_${crypto.randomUUID()}`, logMessage, JSON.stringify(logMeta), nowIso)
    );

    await db.batch(writeBatch);

    console.log(
      JSON.stringify({
        level: "success",
        category: "crawler",
        message: logMessage,
        ...logMeta,
        timestamp: nowIso,
      })
    );

    return {
      sourceId: source.id,
      sourceName: source.name,
      ok: true,
      fetchedCount: candidates.length,
      insertedCount: toInsert.length,
      skippedDuplicates,
      skippedOutdated,
    };
  } catch (err) {
    const errMessage = err instanceof Error ? err.message : String(err);
    const errLogMessage = `抓取「${source.name}」失敗：${errMessage}`;
    const errLogMeta = { sourceId: source.id, url: source.url };

    console.error(
      JSON.stringify({
        level: "error",
        category: "crawler",
        message: errLogMessage,
        ...errLogMeta,
        timestamp: nowIso,
      })
    );

    try {
      await db.batch([
        db
          .prepare(
            `UPDATE data_sources
             SET last_fetched_at = ?,
                 next_fetch_at = ?,
                 last_status = 'error',
                 last_error = ?,
                 last_new_count = 0,
                 updated_at = ?
             WHERE id = ?`
          )
          .bind(nowIso, nextFetchIso, errMessage.slice(0, 500), nowIso, source.id),
        db
          .prepare(
            `INSERT INTO system_logs (id, level, category, message, metadata_json, created_at)
             VALUES (?, 'error', 'crawler', ?, ?, ?)`
          )
          .bind(`log_${crypto.randomUUID()}`, errLogMessage, JSON.stringify(errLogMeta), nowIso),
      ]);
    } catch {
      // Fallback: log separately if batch fails
      await writeLog(db, "error", "crawler", errLogMessage, errLogMeta);
    }

    return {
      sourceId: source.id,
      sourceName: source.name,
      ok: false,
      fetchedCount: 0,
      insertedCount: 0,
      skippedDuplicates: 0,
      error: errMessage,
    };
  }
}

/**
 * Prunes expired feed items from D1:
 * - Regular non-event items older than `feed_retention_days` (preserving future-dated items)
 * - Events whose end date has reached today or earlier (完結當日自動刪除), while retaining
 *   unpublished & undeleted future/ongoing events across days
 * - Old soft-deleted tombstones after a short dedupe buffer
 */
export async function pruneExpiredFeedItems(
  db: D1Database,
  retentionDays = 1,
  now: Date = new Date()
): Promise<{ deletedItems: number; deletedTombstones: number }> {
  const safeDays = Math.max(1, Math.min(1, Math.floor(retentionDays || 1)));
  const todayStr = getVancouverDateString(now);
  const activeCutoffIso = getVancouverRetentionCutoffIso(safeDays, now);
  const tomorrowStartIso = getVancouverTomorrowStartUtcIso(now);
  const tombstoneBufferDays = 14;
  const tombstoneCutoffIso = getVancouverRetentionCutoffIso(tombstoneBufferDays, now);

  const [regularRes, endedEventsRes, datelessEventsRes, tombRes] = await db.batch([
    db
      .prepare(
        `DELETE FROM feed_items
         WHERE is_deleted = 0
           AND status != 'published'
           AND is_event = 0
           AND (
             (fetched_at < ? AND (published_at IS NULL OR published_at < ?))
             OR (published_at IS NOT NULL AND published_at < ?)
           )`
      )
      .bind(activeCutoffIso, tomorrowStartIso, activeCutoffIso),
    db
      .prepare(
        `DELETE FROM feed_items
         WHERE is_deleted = 0
           AND status != 'published'
           AND is_event = 1
           AND COALESCE(NULLIF(event_end_date, ''), event_start_date) IS NOT NULL
           AND COALESCE(NULLIF(event_end_date, ''), event_start_date) <= ?`
      )
      .bind(todayStr),
    db
      .prepare(
        `DELETE FROM feed_items
         WHERE is_deleted = 0
           AND status != 'published'
           AND is_event = 1
           AND COALESCE(NULLIF(event_end_date, ''), event_start_date) IS NULL
           AND fetched_at < ?`
      )
      .bind(activeCutoffIso),
    // Retain regular deleted/published tombstones for 14 days, and NEVER prune deleted/published event tombstones
    // until AFTER the event's end date has passed (prevents deleted or published items from resurrecting!)
    db
      .prepare(
        `DELETE FROM feed_items
         WHERE (is_deleted = 1 OR status = 'published')
           AND (
             (is_event = 0 AND COALESCE(deleted_at, fetched_at) < ?)
             OR (
               is_event = 1
               AND COALESCE(NULLIF(event_end_date, ''), event_start_date, substr(COALESCE(deleted_at, fetched_at), 1, 10)) <= ?
               AND COALESCE(deleted_at, fetched_at) < ?
             )
           )`
      )
      .bind(tombstoneCutoffIso, todayStr, tombstoneCutoffIso),
  ]);

  return {
    deletedItems:
      (regularRes.meta.changes ?? 0) +
      (endedEventsRes.meta.changes ?? 0) +
      (datelessEventsRes.meta.changes ?? 0),
    deletedTombstones: tombRes.meta.changes ?? 0,
  };
}

/**
 * Runs scheduled crawl for due sources only, strictly capped by `max_sources_per_cron`
 * to stay comfortably inside Cloudflare Workers Free Tier limits (50 subrequests & 10ms CPU).
 */
export async function runScheduledCrawl(
  db: D1Database,
  env: WorkerEnv,
  options?: { ignoreSchedule?: boolean; maxBatch?: number; manual?: boolean }
): Promise<{
  skipped: boolean;
  reason?: string;
  results: CrawlSourceResult[];
}> {
  const settings = await getAllSettings(db, env);
  if (!options?.ignoreSchedule && !settings.crawler_enabled) {
    return { skipped: true, reason: "全域自動更新已暫停", results: [] };
  }

  const maxBatch = Math.min(
    25,
    Math.max(1, options?.maxBatch ?? settings.max_sources_per_cron ?? 6)
  );
  // Add 90s grace window so slight clock jitter or legacy unaligned timestamps never miss a 10-min Cron tick
  const dueThresholdIso = new Date(Date.now() + CRON_DUE_GRACE_MS).toISOString();

  // Scheduled runs prioritize the MOST OVERDUE sources first (NULL or oldest next_fetch_at)
  // so 10-minute sources can never starve 1h / 6h / 12h / 24h sources at top-of-hour peaks.
  const query = options?.ignoreSchedule
    ? `SELECT * FROM data_sources WHERE enabled = 1 ORDER BY frequency_minutes ASC, COALESCE(last_fetched_at, '') ASC LIMIT ?`
    : `SELECT * FROM data_sources
       WHERE enabled = 1 AND (next_fetch_at IS NULL OR next_fetch_at <= ?)
       ORDER BY CASE WHEN next_fetch_at IS NULL THEN 0 ELSE 1 END ASC,
                next_fetch_at ASC,
                frequency_minutes ASC
       LIMIT ?`;

  const stmt = options?.ignoreSchedule
    ? db.prepare(query).bind(maxBatch)
    : db.prepare(query).bind(dueThresholdIso, maxBatch);

  const { results: dueSources } = await stmt.all<DataSource>();

  if (dueSources.length === 0) {
    return { skipped: false, results: [] };
  }

  // Pre-compute gentle slot staggers for non-10m sources during manual crawl-all
  // so they don't all pile onto the exact same top-of-hour Cron tick.
  let nonTenMinCounter = 0;
  const tasks = dueSources.map((source) => ({
    source,
    staggerSlots:
      options?.ignoreSchedule && source.frequency_minutes >= 60
        ? Math.floor(nonTenMinCounter++ / 3) % 6
        : 0,
  }));

  // Scheduled Cron runs sequentially (concurrency = 1) so each source commits to D1 immediately
  // and peak memory / 10ms Free Tier CPU budget stays safe even when parsing large HTML/RSS sources.
  // Manual crawl-all uses bounded 3-way concurrency for fast interactive feedback.
  const results = new Array<CrawlSourceResult>(tasks.length);
  const concurrency = options?.ignoreSchedule ? Math.min(3, tasks.length) : 1;
  let cursor = 0;

  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < tasks.length) {
      const idx = cursor++;
      const task = tasks[idx];
      results[idx] = await crawlSingleSource(db, env, task.source, {
        manual: options?.manual,
        staggerSlots: task.staggerSlots,
      });
    }
  });

  await Promise.all(workers);

  return { skipped: false, results };
}
