import { EVENT_SOURCE_IDS, type DataSource, type SourceConfig } from "../../shared/types";
import { writeLog } from "../lib/logger";
import {
  getAllSettings,
  parseFeedFilterKeywords,
  parseFeedRetentionPastDays,
} from "../lib/settings";
import {
  getVancouverDateString,
  getVancouverDayStartUtcIso,
  getVancouverRetentionCutoffIso,
  getVancouverTomorrowStartUtcIso,
} from "../lib/time";
import type { WorkerEnv } from "../types";
import { computeDedupeKeys, extractStableExternalId } from "./dedupe";
import { areEventsDuplicate, type EventDedupeLike } from "./eventDedupe";

export {
  getVancouverDateString,
  getVancouverDayStartUtcIso,
  getVancouverRetentionCutoffIso,
  getVancouverTomorrowStartUtcIso,
};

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

/**
 * Prioritizes full-resolution <media:content> (picking the widest candidate),
 * <enclosure>, and decoded inline <img> tags over small <media:thumbnail> tags
 * so Threads preview images stay crisp.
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
  if (bestUrl) return bestUrl;

  const enclosureMatch =
    block.match(/<enclosure[^>]+type=["']image\/[^"']+["'][^>]+url=["'](https?:\/\/[^"']+)["']/i) ??
    block.match(/<enclosure[^>]+url=["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/i);
  if (enclosureMatch?.[1]) return decodeHtmlEntities(enclosureMatch[1]);

  const decodedSummary = rawSummary ? decodeHtmlEntities(rawSummary) : "";
  for (const source of [block, decodedSummary]) {
    if (!source) continue;
    const imgMatch = source.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    if (imgMatch?.[1] && !/gravatar|emoji|pixel|1x1/i.test(imgMatch[1])) {
      return decodeHtmlEntities(imgMatch[1]);
    }
  }

  const thumbMatch = block.match(/<media:thumbnail[^>]+url=["'](https?:\/\/[^"']+)["']/i);
  return thumbMatch?.[1] ? decodeHtmlEntities(thumbMatch[1]) : null;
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

const DRIVEBC_EVENT_TYPE_LABELS: Record<string, string> = {
  INCIDENT: "交通事故／突發事件",
  CONSTRUCTION: "道路施工",
  SPECIAL_EVENT: "特別活動封路",
  ROAD_CONDITION: "路況／天氣影響",
  WEATHER_CONDITION: "天氣路況",
};

const DRIVEBC_SEVERITY_LABELS: Record<string, string> = {
  MAJOR: "重大影響",
  MODERATE: "中度影響",
  MINOR: "輕微影響",
};

/**
 * Parses BC DriveBC Open511 JSON events (e.g. Lower Mainland District `area_id=drivebc.ca/1`).
 * Filters to ACTIVE events, respects today's Vancouver retention cutoff on `updated || created`,
 * prioritizes newest/major incidents first, and packs full official description in `metadata.articleText`.
 */
export function parseDriveBcEventsJson(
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
  if (!raw || typeof raw !== "object") return [];
  const events = (raw as { events?: unknown }).events;
  if (!Array.isArray(events) || events.length === 0) return [];

  const cutoffMs = cutoffIso ? Date.parse(cutoffIso) : NaN;
  const severityRank: Record<string, number> = { MAJOR: 3, MODERATE: 2, MINOR: 1 };

  const sorted = [...events].sort((a, b) => {
    const recA = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
    const recB = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
    const tA = Date.parse(String(recA.updated ?? recA.created ?? "")) || 0;
    const tB = Date.parse(String(recB.updated ?? recB.created ?? "")) || 0;
    if (tB !== tA) return tB - tA;
    const sA = severityRank[String(recA.severity ?? "").toUpperCase()] ?? 0;
    const sB = severityRank[String(recB.severity ?? "").toUpperCase()] ?? 0;
    return sB - sA;
  });

  const candidates: CrawledItemCandidate[] = [];
  for (const entry of sorted) {
    if (candidates.length >= maxItems) break;
    if (!entry || typeof entry !== "object") continue;
    const ev = entry as Record<string, unknown>;
    const status = String(ev.status ?? "").trim().toUpperCase();
    if (status && status !== "ACTIVE") continue;

    const updatedIso =
      parseDateSafe(String(ev.updated ?? "")) ?? parseDateSafe(String(ev.created ?? ""));
    if (Number.isFinite(cutoffMs) && updatedIso) {
      if (Date.parse(updatedIso) < cutoffMs) continue;
    }

    const rawId = String(ev.id ?? "").trim();
    const shortId = rawId.replace(/^drivebc\.ca\//i, "").trim();
    const eventType = String(ev.event_type ?? ev.headline ?? "").trim().toUpperCase();
    const severity = String(ev.severity ?? "").trim().toUpperCase();
    const description = stripHtmlTags(String(ev.description ?? ev["+ivr_message"] ?? "")).trim();
    if (!description) continue;

    const roadsRaw = Array.isArray(ev.roads) ? ev.roads : [];
    const roadEntries = roadsRaw
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        name: stripHtmlTags(String(r.name ?? "")).trim(),
        from: stripHtmlTags(String(r.from ?? "")).trim(),
        to: stripHtmlTags(String(r.to ?? "")).trim(),
        direction: stripHtmlTags(String(r.direction ?? "")).trim(),
        state: stripHtmlTags(String(r.state ?? "")).trim(),
      }));
    const primaryRoad = roadEntries[0];
    const roadLabel =
      (primaryRoad?.name && primaryRoad.name !== "Other Roads"
        ? primaryRoad.name
        : primaryRoad?.from || primaryRoad?.name) || "Lower Mainland";

    const areasRaw = Array.isArray(ev.areas) ? ev.areas : [];
    const areaNames = areasRaw
      .map((a) =>
        a && typeof a === "object" ? stripHtmlTags(String((a as Record<string, unknown>).name ?? "")).trim() : ""
      )
      .filter(Boolean);

    const typeLabel = DRIVEBC_EVENT_TYPE_LABELS[eventType] ?? (eventType || "路況更新");
    const severityLabel = DRIVEBC_SEVERITY_LABELS[severity] ?? "";
    const firstSentence =
      description
        .split(/(?:\.\s+|\n)/)
        .map((s) => s.trim())
        .find((s) => s.length >= 12) ?? description.slice(0, 120);

    const title = `[${roadLabel}] ${firstSentence.replace(/\.$/, "")}`.slice(0, 260);

    const summaryParts: string[] = [];
    summaryParts.push(
      `事件類型：${typeLabel}${severityLabel ? `（${severityLabel}）` : ""}`
    );
    if (roadEntries.length > 0) {
      const roadLine = roadEntries
        .map((r) => {
          const seg = [r.name, r.from && r.from !== r.name ? r.from : "", r.to ? `至 ${r.to}` : ""]
            .filter(Boolean)
            .join(" ");
          const dir = r.direction && r.direction !== "NONE" ? `（${r.direction}）` : "";
          return `${seg}${dir}`.trim();
        })
        .filter(Boolean)
        .join("；");
      if (roadLine) summaryParts.push(`影響路段：${roadLine}`);
    }
    if (primaryRoad?.state && primaryRoad.state !== "ALL_LANES_OPEN") {
      summaryParts.push(`車道狀態：${primaryRoad.state}`);
    }
    if (areaNames.length > 0) {
      summaryParts.push(`區域：${areaNames.join("、")}`);
    }
    if (updatedIso) {
      summaryParts.push(`最後更新：${updatedIso}`);
    }
    summaryParts.push(description);
    const fullSummary = summaryParts.join("\n");

    const badge =
      severity === "MAJOR"
        ? "重大路況"
        : eventType === "INCIDENT"
          ? "交通事故"
          : eventType === "ROAD_CONDITION" || eventType === "WEATHER_CONDITION"
            ? "路況提醒"
            : null;

    const stableKey = shortId || `${roadLabel}-${updatedIso ?? candidates.length + 1}`;
    candidates.push({
      externalId: `drivebc:${stableKey}`,
      title,
      summary: fullSummary.slice(0, 1200),
      url: `https://www.drivebc.ca/#drivebc-${encodeURIComponent(stableKey)}`,
      affiliateUrl: null,
      imageUrl: null,
      author: "DriveBC",
      priceText: badge,
      publishedAt: updatedIso ?? new Date().toISOString(),
      metadata: {
        parser: "drivebc_events",
        eventId: rawId || stableKey,
        eventType,
        severity: severity || null,
        road: roadLabel,
        areas: areaNames,
        ...(fullSummary.length >= 80 ? { articleText: fullSummary.slice(0, 4500) } : {}),
      },
    });
  }

  return candidates;
}

const ECCC_PUBLIC_ALERTS_URL = "https://weather.gc.ca/en/location/index.html?coords=49.245,-123.115";

const ECCC_RISK_COLOR_LABELS: Record<string, string> = {
  red: "紅色高危警報",
  orange: "橙色中高度警報",
  yellow: "黃色氣象警報",
};

/**
 * Parses Environment Canada GeoMet OGC API Features GeoJSON for active weather alerts
 * (e.g. Metro Vancouver bbox). Filters out ended/expired alerts, merges identical alerts
 * issued across multiple Metro Vancouver sub-zones into one concise item, and preserves
 * full official alert text in summary + metadata.articleText for Gemini generation.
 */
export function parseEcccWeatherAlertsJson(
  jsonText: string,
  maxItems = 10,
  now: Date = new Date()
): CrawledItemCandidate[] {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!raw || typeof raw !== "object") return [];
  const features = (raw as { features?: unknown }).features;
  if (!Array.isArray(features) || features.length === 0) return [];

  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const todayCutoffMs = Date.parse(getVancouverRetentionCutoffIso(1, now));

  interface GroupedAlert {
    groupKey: string;
    stableId: string;
    alertCode: string;
    alertType: string;
    alertName: string;
    shortName: string;
    riskColour: string;
    impact: string;
    pubIso: string | null;
    expIso: string | null;
    eventEndIso: string | null;
    alertText: string;
    regions: string[];
  }

  const groups = new Map<string, GroupedAlert>();

  for (const rawFeature of features) {
    if (!rawFeature || typeof rawFeature !== "object") continue;
    const feat = rawFeature as { id?: unknown; properties?: Record<string, unknown> };
    const props = feat.properties;
    if (!props || typeof props !== "object") continue;

    const status = String(props.status_en ?? "").trim().toLowerCase();
    if (status === "ended" || status === "cancelled" || status === "expired") continue;

    const expIso = parseDateSafe(String(props.expiration_datetime ?? ""));
    if (expIso && Date.parse(expIso) < nowMs) continue;

    const alertCode = String(props.alert_code ?? "").trim();
    const alertType = String(props.alert_type ?? "").trim().toLowerCase();
    const alertName = stripHtmlTags(String(props.alert_name_en ?? "")).trim();
    const shortName = stripHtmlTags(String(props.alert_short_name_en ?? "")).trim() || alertName;
    if (!shortName) continue;

    const featureName = stripHtmlTags(String(props.feature_name_en ?? "")).trim();
    const riskColour = stripHtmlTags(String(props.risk_colour_en ?? "")).trim();
    const impact = stripHtmlTags(String(props.impact_en ?? "")).trim();
    const alertText = stripHtmlTags(String(props.alert_text_en ?? "")).trim();
    const pubIso =
      parseDateSafe(String(props.publication_datetime ?? "")) ??
      parseDateSafe(String(props.validity_datetime ?? ""));
    const eventEndIso = parseDateSafe(String(props.event_end_datetime ?? ""));
    const rawId = String(feat.id ?? props.feature_id ?? "").trim();

    const groupKey = `${(alertCode || shortName).toLowerCase()}|${pubIso ?? rawId}`;
    const existing = groups.get(groupKey);
    if (existing) {
      if (featureName && !existing.regions.includes(featureName)) {
        existing.regions.push(featureName);
      }
      if (alertText.length > existing.alertText.length) {
        existing.alertText = alertText;
      }
      continue;
    }

    const stableId =
      alertCode && pubIso
        ? `${alertCode.toLowerCase()}-${pubIso.replace(/[^0-9A-Za-z]/g, "")}`
        : rawId || `${shortName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${pubIso ?? nowIso}`;

    groups.set(groupKey, {
      groupKey,
      stableId,
      alertCode,
      alertType,
      alertName: alertName || shortName,
      shortName,
      riskColour,
      impact,
      pubIso,
      expIso,
      eventEndIso,
      alertText,
      regions: featureName ? [featureName] : [],
    });
  }

  const sorted = [...groups.values()].sort((a, b) => {
    const tA = a.pubIso ? Date.parse(a.pubIso) : 0;
    const tB = b.pubIso ? Date.parse(b.pubIso) : 0;
    return tB - tA;
  });

  const candidates: CrawledItemCandidate[] = [];
  for (const entry of sorted) {
    if (candidates.length >= maxItems) break;

    const regionLabel =
      entry.regions.length === 0
        ? "Metro Vancouver"
        : entry.regions.length === 1
          ? entry.regions[0]
          : `Metro Vancouver（${entry.regions.length} 個區域）`;

    const title = `[${entry.shortName}] ${regionLabel}`;

    const riskBadge =
      ECCC_RISK_COLOR_LABELS[entry.riskColour.toLowerCase()] ??
      (entry.alertType === "warning"
        ? "氣象警告"
        : entry.alertType === "watch"
          ? "氣象觀察"
          : entry.alertType === "advisory"
            ? "氣象提醒"
            : "特別天氣聲明");

    const summaryParts: string[] = [];
    summaryParts.push(`警報類型：${entry.alertName}${entry.riskColour && entry.riskColour.toLowerCase() !== "none" ? `（${entry.riskColour}）` : ""}`);
    if (entry.regions.length > 0) {
      summaryParts.push(`受影響地區：${entry.regions.join("；")}`);
    }
    if (entry.impact) summaryParts.push(`影響程度：${entry.impact}`);
    if (entry.pubIso) summaryParts.push(`發佈時間：${entry.pubIso}`);
    if (entry.eventEndIso || entry.expIso) {
      summaryParts.push(`預計結束／有效至：${entry.eventEndIso || entry.expIso}`);
    }
    if (entry.alertText) summaryParts.push(entry.alertText);

    const fullSummary = summaryParts.join("\n");

    // If an active warning was issued before Vancouver midnight and is still active now,
    // clamp publishedAt to nowIso so today-only retention does not drop an ongoing alert.
    const pubMs = entry.pubIso ? Date.parse(entry.pubIso) : NaN;
    const effectivePublishedAt =
      Number.isFinite(pubMs) && Number.isFinite(todayCutoffMs) && pubMs < todayCutoffMs
        ? nowIso
        : entry.pubIso ?? nowIso;

    candidates.push({
      externalId: `eccc:${entry.stableId}`,
      title: title.slice(0, 260),
      summary: fullSummary.slice(0, 1200),
      url: `${ECCC_PUBLIC_ALERTS_URL}#eccc-${encodeURIComponent(entry.stableId)}`,
      affiliateUrl: null,
      imageUrl: null,
      author: "Environment Canada",
      priceText: riskBadge,
      publishedAt: effectivePublishedAt,
      metadata: {
        parser: "eccc_weather_alerts",
        alertCode: entry.alertCode || null,
        alertType: entry.alertType || null,
        riskColour: entry.riskColour || null,
        impact: entry.impact || null,
        regions: entry.regions,
        publicationDatetime: entry.pubIso,
        expirationDatetime: entry.expIso,
        eventEndDatetime: entry.eventEndIso,
        ...(fullSummary.length >= 100 ? { articleText: fullSummary.slice(0, 4500) } : {}),
      },
    });
  }

  return candidates;
}

const VANCITY_SITEMAP_URL = "https://vancity.me/sitemap.xml";
const VANCITY_SUPABASE_REST_URL = "https://ltlorulpsirtwbinkfiw.supabase.co/rest/v1/events";
// Public anon publishable key shipped in vancity.me's client bundle for public read-only events table
const VANCITY_SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx0bG9ydWxwc2lydHdiaW5rZml3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njk3ODY1NzcsImV4cCI6MjA4NTM2MjU3N30.7roDGxWKUueZNsrVyIW-p0p4YujdjG5ln0_Wp7RFmEE";
const VANCITY_SELECT_FIELDS =
  "id,slug,event_name,date,start_time,end_time,type_of_event,venue_name,venue_address,neighborhood_or_city,price_min_cad,price_max_cad,ticket_link,source_link_1,source_link_2,about";

function formatVancityPriceLabel(minRaw: unknown, maxRaw: unknown): string | null {
  const minVal = typeof minRaw === "number" ? minRaw : Number(minRaw);
  const maxVal = typeof maxRaw === "number" ? maxRaw : Number(maxRaw);
  const hasMin = Number.isFinite(minVal) && minRaw !== null && minRaw !== "";
  const hasMax = Number.isFinite(maxVal) && maxRaw !== null && maxRaw !== "";
  if (!hasMin && !hasMax) return null;
  if (hasMin && minVal === 0 && (!hasMax || maxVal === 0)) return "免費";
  if (hasMin && hasMax && maxVal > minVal) {
    return minVal === 0 ? `免費 – $${maxVal}` : `$${minVal} – $${maxVal}`;
  }
  const single = hasMin ? minVal : maxVal;
  return single === 0 ? "免費" : `$${single}`;
}

function normalizeVancityTime(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const match = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?/);
  if (!match) return null;
  const hm = `${match[1].padStart(2, "0")}:${match[2]}`;
  return hm === "00:00" || hm === "23:59" ? null : hm;
}

export function buildVancityEventsApiUrl(maxItems = 40, now: Date = new Date()): string {
  const limit = Math.max(1, Math.min(60, Math.floor(maxItems)));
  const todayStr = getVancouverDateString(now);
  const [ty, tm, td] = todayStr.split("-").map(Number);
  const horizonDateStr = new Date(Date.UTC(ty, tm - 1, td + 90, 12, 0, 0))
    .toISOString()
    .slice(0, 10);
  const qs = new URLSearchParams({
    select: VANCITY_SELECT_FIELDS,
    order: "date.asc,start_time.asc",
    limit: String(limit),
  });
  return `${VANCITY_SUPABASE_REST_URL}?${qs.toString()}&date=gte.${todayStr}&date=lte.${horizonDateStr}`;
}

function mapVancityEventRowToCandidate(
  row: Record<string, unknown>,
  nowIso: string
): CrawledItemCandidate | null {
  const slug = String(row.slug ?? "").trim();
  const dateStr = String(row.date ?? "").trim().slice(0, 10);
  const title = stripHtmlTags(String(row.event_name ?? "")).trim();
  if (!slug || !title || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;

  const url = `https://vancity.me/events/${encodeURIComponent(slug)}`;
  const startHm = normalizeVancityTime(row.start_time);
  const endHm = normalizeVancityTime(row.end_time);
  const timeText = combineTimeRange(startHm, endHm);

  const venue = stripHtmlTags(String(row.venue_name ?? "")).trim();
  const address = stripHtmlTags(String(row.venue_address ?? "")).trim();
  const neighborhood = stripHtmlTags(String(row.neighborhood_or_city ?? "")).trim();
  const locationSub = address || neighborhood;
  const locationLine = venue
    ? locationSub && !venue.toLowerCase().includes(locationSub.toLowerCase())
      ? `${venue}（${locationSub}）`
      : venue
    : locationSub;

  const priceLabel = formatVancityPriceLabel(row.price_min_cad, row.price_max_cad);
  const category = stripHtmlTags(String(row.type_of_event ?? "")).trim();
  const about = stripHtmlTags(String(row.about ?? "")).trim();

  const officialWebsite =
    normalizeExternalWebsiteUrl(String(row.ticket_link ?? "")) ??
    normalizeExternalWebsiteUrl(String(row.source_link_1 ?? "")) ??
    normalizeExternalWebsiteUrl(String(row.source_link_2 ?? "")) ??
    null;

  const summaryParts: string[] = [`活動日期：${dateStr}`];
  if (timeText) summaryParts.push(`時間：${timeText}`);
  if (locationLine) summaryParts.push(`地點：${locationLine}`);
  if (priceLabel) summaryParts.push(`票價：${priceLabel}`);
  if (category) summaryParts.push(`類別：${category}`);
  if (about) summaryParts.push(about);

  const slugWithoutDate = slug.replace(/-\d{4}-\d{2}-\d{2}$/, "");

  return {
    externalId: extractStableExternalId(url, `vancity:${slugWithoutDate}:${dateStr}`),
    title: title.slice(0, 260),
    summary: summaryParts.join("\n").slice(0, 600),
    url,
    affiliateUrl: null,
    imageUrl: null,
    author: "Vancity.me Events",
    priceText: dateStr,
    publishedAt: nowIso,
    isEvent: true,
    eventStartDate: dateStr,
    eventEndDate: dateStr,
    metadata: {
      parser: "vancity_events",
      isUpcomingEvent: true,
      vancityApiEnriched: true,
      detailsEnriched: true,
      officialWebsiteChecked: true,
      startDate: dateStr,
      endDate: dateStr,
      timeText,
      venue: venue || null,
      address: address || null,
      city: neighborhood || null,
      priceLabel,
      categoryTag: category || null,
      officialWebsite,
      ...(about.length >= 100 ? { articleText: about.slice(0, 4500) } : {}),
    },
  };
}

/**
 * Parses public JSON rows returned by Vancity.me's read-only Supabase `events` table,
 * preserving full date, time, venue/address, description, and official/ticket links.
 */
export function parseVancityEventsJson(
  jsonText: string,
  maxItems = 40,
  now: Date = new Date()
): CrawledItemCandidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const todayStr = getVancouverDateString(now);
  const nowIso = now.toISOString();
  const seenSlugs = new Set<string>();
  const candidates: CrawledItemCandidate[] = [];

  for (const entry of parsed) {
    if (candidates.length >= maxItems) break;
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const slug = String(row.slug ?? "").trim();
    if (!slug || seenSlugs.has(slug)) continue;
    const dateStr = String(row.date ?? "").trim().slice(0, 10);
    if (dateStr && dateStr < todayStr) continue;

    const mapped = mapVancityEventRowToCandidate(row, nowIso);
    if (!mapped) continue;
    seenSlugs.add(slug);
    candidates.push(mapped);
  }

  return candidates;
}

/**
 * On-demand single-event lookup from Vancity.me's public events table so already-stored
 * Vancity.me sitemap events immediately resolve their time, venue/address, description,
 * and official ticket/event link when the user opens Details or clicks Generate.
 */
export async function fetchVancityEventByUrl(eventUrl: string): Promise<{
  title: string | null;
  summary: string | null;
  timeText: string | null;
  venue: string | null;
  address: string | null;
  city: string | null;
  officialWebsite: string | null;
  articleText: string | null;
} | null> {
  const match = eventUrl.match(/^https?:\/\/(?:www\.)?vancity\.me\/events\/([^/?#]+)/i);
  if (!match?.[1]) return null;

  let slug = match[1];
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // keep raw slug
  }
  if (!slug) return null;

  const apiUrl = `${VANCITY_SUPABASE_REST_URL}?select=${encodeURIComponent(VANCITY_SELECT_FIELDS)}&slug=eq.${encodeURIComponent(slug)}&limit=1`;
  try {
    const resp = await fetch(apiUrl, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
        apikey: VANCITY_SUPABASE_ANON_KEY,
        Authorization: `Bearer ${VANCITY_SUPABASE_ANON_KEY}`,
      },
      signal: AbortSignal.timeout(5_000),
    });
    if (!resp.ok) return null;
    const rows = (await resp.json()) as unknown;
    if (!Array.isArray(rows) || rows.length === 0 || !rows[0] || typeof rows[0] !== "object") {
      return null;
    }
    const mapped = mapVancityEventRowToCandidate(
      rows[0] as Record<string, unknown>,
      new Date().toISOString()
    );
    if (!mapped) return null;
    return {
      title: mapped.title,
      summary: mapped.summary,
      timeText: typeof mapped.metadata.timeText === "string" ? mapped.metadata.timeText : null,
      venue: typeof mapped.metadata.venue === "string" ? mapped.metadata.venue : null,
      address: typeof mapped.metadata.address === "string" ? mapped.metadata.address : null,
      city: typeof mapped.metadata.city === "string" ? mapped.metadata.city : null,
      officialWebsite:
        typeof mapped.metadata.officialWebsite === "string"
          ? mapped.metadata.officialWebsite
          : null,
      articleText:
        typeof mapped.metadata.articleText === "string" ? mapped.metadata.articleText : null,
    };
  } catch {
    return null;
  }
}

const VANCITY_UPPER_WORDS = new Set([
  "vso",
  "bc",
  "yvr",
  "nhl",
  "mls",
  "cfl",
  "afl",
  "nba",
  "ufc",
  "vam",
  "ubc",
  "sfu",
  "nye",
  "dj",
  "ii",
  "iii",
  "iv",
  "vip",
  "bbq",
  "edm",
  "rnb",
  "2slgbtq",
  "lgbtq",
  "improv",
]);

const VANCITY_MINOR_WORDS = new Set(["a", "an", "and", "at", "by", "for", "in", "of", "on", "or", "the", "to", "vs", "w", "with"]);

function humanizeVancitySlug(slugWithoutDate: string): string {
  const words = slugWithoutDate
    .replace(/-week-of-[a-z]{3}-\d{1,2}(?:-\d{4})?$/i, "")
    .replace(/-monthly-rep-[a-z]+$/i, "")
    .split("-")
    .filter(Boolean);
  return words
    .map((word, idx) => {
      const lower = word.toLowerCase();
      if (VANCITY_UPPER_WORDS.has(lower)) return lower.toUpperCase();
      if (lower === "vs") return "vs.";
      if (idx > 0 && VANCITY_MINOR_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ")
    .trim();
}

/**
 * Parses `https://vancity.me/sitemap.xml` extracting upcoming Vancouver event URLs
 * whose slugs end in `-YYYY-MM-DD`, keeping events within `[today, today + 90 days]`.
 */
export function parseVancityEventsSitemapXml(
  xml: string,
  maxItems = 40,
  now: Date = new Date()
): CrawledItemCandidate[] {
  const todayStr = getVancouverDateString(now);
  const [ty, tm, td] = todayStr.split("-").map(Number);
  const horizonDateStr = new Date(Date.UTC(ty, tm - 1, td + 90, 12, 0, 0))
    .toISOString()
    .slice(0, 10);
  const nowIso = now.toISOString();

  const matches: Array<{ url: string; dateStr: string; slugPart: string }> = [];
  const seenUrls = new Set<string>();
  const locRe = /<loc>\s*(https:\/\/vancity\.me\/events\/([^<\s]+?)-(\d{4}-\d{2}-\d{2}))\s*<\/loc>/gi;
  let m: RegExpExecArray | null;

  while ((m = locRe.exec(xml)) !== null) {
    const url = m[1].trim();
    const slugPart = m[2].trim();
    const dateStr = m[3].trim();
    if (!url || !slugPart || seenUrls.has(url)) continue;
    if (dateStr < todayStr || dateStr > horizonDateStr) continue;
    seenUrls.add(url);
    matches.push({ url, dateStr, slugPart });
  }

  // Soonest upcoming events first
  matches.sort((a, b) => a.dateStr.localeCompare(b.dateStr) || a.slugPart.localeCompare(b.slugPart));

  const candidates: CrawledItemCandidate[] = [];
  for (const entry of matches) {
    if (candidates.length >= maxItems) break;
    const title = humanizeVancitySlug(entry.slugPart);
    if (!title || title.length < 3) continue;

    candidates.push({
      externalId: extractStableExternalId(entry.url, `vancity:${entry.slugPart}:${entry.dateStr}`),
      title: title.slice(0, 260),
      summary: `活動日期：${entry.dateStr}\n來源：Vancity.me Vancouver Events`,
      url: entry.url,
      affiliateUrl: null,
      imageUrl: null,
      author: "Vancity.me Events",
      priceText: entry.dateStr,
      publishedAt: nowIso,
      isEvent: true,
      eventStartDate: entry.dateStr,
      eventEndDate: entry.dateStr,
      metadata: {
        parser: "vancity_events",
        isUpcomingEvent: true,
        startDate: entry.dateStr,
        endDate: entry.dateStr,
      },
    });
  }

  return candidates;
}

const SHORT_MONTH_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

export function parseMonthDayRange(
  rawDateText: string,
  now: Date
): { startDate: string | null; endDate: string | null } {
  const clean = rawDateText.replace(/\s+/g, " ").trim();
  if (!clean) return { startDate: null, endDate: null };

  const todayStr = getVancouverDateString(now);
  const [todayYear, todayMonth] = todayStr.split("-").map(Number);

  const tokenRe = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?/gi;
  const tokens: Array<{ month: number; day: number; year: number | null }> = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(clean)) !== null) {
    const mon = SHORT_MONTH_MAP[m[1].toLowerCase().slice(0, 3)];
    const day = Number(m[2]);
    const year = m[3] ? Number(m[3]) : null;
    if (mon && day >= 1 && day <= 31) {
      tokens.push({ month: mon, day, year });
    }
  }

  if (tokens.length === 0) return { startDate: null, endDate: null };

  const pad2 = (n: number) => String(n).padStart(2, "0");
  const fmt = (y: number, mon: number, day: number) => `${y}-${pad2(mon)}-${pad2(day)}`;

  if (tokens.length === 1) {
    const t = tokens[0];
    let y = t.year ?? todayYear;
    if (!t.year && t.month < todayMonth - 2) {
      y = todayYear + 1;
    }
    const iso = fmt(y, t.month, t.day);
    return { startDate: iso, endDate: iso };
  }

  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  let startYear = first.year ?? todayYear;
  let endYear = last.year ?? startYear;

  if (!first.year && !last.year) {
    // Handle cross-year ranges like "Nov 1 - Mar 31" when today is Dec 2026 -> 2026-11-01 to 2027-03-31
    // or when today is Jan 2027 -> 2026-11-01 to 2027-03-31
    if (last.month < first.month) {
      if (todayMonth <= last.month + 1) {
        startYear = todayYear - 1;
        endYear = todayYear;
      } else {
        startYear = todayYear;
        endYear = todayYear + 1;
      }
    } else if (last.month < todayMonth - 1) {
      startYear = todayYear + 1;
      endYear = todayYear + 1;
    }
  } else if (first.year && !last.year && last.month < first.month) {
    endYear = startYear + 1;
  }

  return {
    startDate: fmt(startYear, first.month, first.day),
    endDate: fmt(endYear, last.month, last.day),
  };
}

/**
 * Parses server-rendered `<article class="provider-card event-card">` cards from `https://activevancouver.ca/events/`.
 */
export function parseActiveVancouverEventsHtml(
  html: string,
  baseUrl = "https://activevancouver.ca/events/",
  maxItems = 35,
  now: Date = new Date()
): CrawledItemCandidate[] {
  const candidates: CrawledItemCandidate[] = [];
  const seenUrls = new Set<string>();
  const nowIso = now.toISOString();

  const articleRe = /<article\b[^>]*class=["'][^"']*event-card[^"']*["'][^>]*>([\s\S]*?)<\/article>/gi;
  let m: RegExpExecArray | null;

  while ((m = articleRe.exec(html)) !== null) {
    if (candidates.length >= maxItems) break;
    const block = m[1];

    const hrefMatch = block.match(/<a\b[^>]+href=["']([^"']+)["']/i);
    const url = hrefMatch?.[1] ? resolveUrl(decodeHtmlEntities(hrefMatch[1]), baseUrl) : null;
    if (!url || seenUrls.has(url)) continue;
    // Skip site's own "Add your event - free" promotional listing
    if (/\/add-your-event/i.test(url)) continue;

    const titleMatch = block.match(/<h3\b[^>]*class=["'][^"']*event-title[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i);
    const title = titleMatch ? stripHtmlTags(titleMatch[1]).trim() : "";
    if (!title || /^add your event/i.test(title)) continue;
    seenUrls.add(url);

    const imgMatch = block.match(/<img\b[^>]+src=["']([^"']+)["']/i);
    const imageUrl = imgMatch?.[1] ? resolveUrl(decodeHtmlEntities(imgMatch[1]), baseUrl) : null;

    const dateTextMatch = block.match(/<div\b[^>]*class=["'][^"']*event-date-text[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const rawDateText = dateTextMatch ? stripHtmlTags(dateTextMatch[1]) : "";
    const timeTextMatch = block.match(/<div\b[^>]*class=["'][^"']*event-time-text[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const rawTimeText = timeTextMatch ? stripHtmlTags(timeTextMatch[1]) : "";

    const venueMatch = block.match(/<div\b[^>]*class=["'][^"']*tag-overlay["'][^>]*>[\s\S]*?<h4[^>]*>([\s\S]*?)<\/h4>/i);
    const venue = venueMatch ? stripHtmlTags(venueMatch[1]) : "";
    const locationMatch = block.match(/<div\b[^>]*class=["'][^"']*location-tag[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const city = locationMatch ? stripHtmlTags(locationMatch[1]) : "";
    const priceMatch = block.match(/<span\b[^>]*class=["'][^"']*event-price[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const priceLabel = priceMatch ? stripHtmlTags(priceMatch[1]) : "";
    const catMatch = block.match(/<span\b[^>]*class=["'][^"']*category-tag[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const categoryTag = catMatch ? stripHtmlTags(catMatch[1]) : "";

    const { startDate, endDate } = parseMonthDayRange(rawDateText, now);
    const dateRange =
      startDate && endDate && endDate !== startDate
        ? `${startDate} 至 ${endDate}`
        : startDate || rawDateText;

    const summaryParts: string[] = [];
    if (dateRange) summaryParts.push(`活動日期：${dateRange}`);
    if (rawTimeText) summaryParts.push(`時間：${rawTimeText}`);
    const locationFull = [venue, city].filter(Boolean).join(" · ");
    if (locationFull) summaryParts.push(`地點：${locationFull}`);
    if (priceLabel) summaryParts.push(`票價：${priceLabel}`);
    if (categoryTag) summaryParts.push(`類別：${categoryTag}`);

    candidates.push({
      externalId: extractStableExternalId(url, null),
      title: title.slice(0, 260),
      summary: summaryParts.join("\n").slice(0, 600),
      url,
      affiliateUrl: null,
      imageUrl,
      author: "Active Vancouver Events",
      priceText: dateRange || null,
      publishedAt: nowIso,
      isEvent: true,
      eventStartDate: startDate,
      eventEndDate: endDate || startDate,
      metadata: {
        parser: "active_vancouver_events",
        isUpcomingEvent: true,
        startDate,
        endDate: endDate || startDate,
        timeText: rawTimeText || null,
        venue: venue || null,
        city: city || null,
        priceLabel: priceLabel || null,
        categoryTag: categoryTag || null,
      },
    });
  }

  return candidates;
}

// ========================
// Do604 Vancouver Events (SvelteKit __data.json structured JSON API)
// ========================

const DO604_BASE_URL = "https://do604.com";
const DO604_FEED_ENDPOINTS = [
  "https://do604.com/events/today/__data.json?page=1",
  "https://do604.com/events/today/__data.json?page=2",
  "https://do604.com/events/weekend/__data.json?page=1",
  "https://do604.com/festivals/__data.json",
] as const;

const DO604_MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function resolveSvelteKitDevalue(data: unknown[], idx: unknown, depth = 0): unknown {
  if (depth > 14 || typeof idx !== "number" || !Number.isInteger(idx) || idx < 0 || idx >= data.length) {
    return idx;
  }
  const val = data[idx];
  if (Array.isArray(val)) {
    return val.map((item) => resolveSvelteKitDevalue(data, item, depth + 1));
  }
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = resolveSvelteKitDevalue(data, v, depth + 1);
    }
    return out;
  }
  return val;
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseDo604DatePart(
  raw: string,
  fallbackYear: number
): { ymd: string; year: number; month: number; day: number; explicitYear: boolean } | null {
  const cleaned = raw
    .trim()
    .replace(/^(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*,?\s+/i, "");
  const m = cleaned.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,\s*(\d{4}))?$/i);
  if (!m) return null;
  const month = DO604_MONTH_MAP[m[1].toLowerCase()];
  const day = Number(m[2]);
  if (!month || !day || day < 1 || day > 31) return null;
  const explicitYear = Boolean(m[3]);
  const year = m[3] ? Number(m[3]) : fallbackYear;
  return { ymd: formatYmd(year, month, day), year, month, day, explicitYear };
}

function parseDo604DateAndTime(
  dateLabel: string | null | undefined,
  tzBegin: string | null | undefined,
  tzEnd: string | null | undefined,
  occurrenceDate: string | null | undefined,
  todayDate: string
): { startDate: string | null; endDate: string | null; timeText: string | null } {
  const label = (dateLabel ?? "").trim();
  const pipeParts = label.split("|").map((p) => p.trim());
  const datePart = pipeParts[0] ?? "";
  const timeText = pipeParts[1] && pipeParts[1].length > 0 ? pipeParts[1] : null;

  const beginIsoDate =
    typeof tzBegin === "string" && /^\d{4}-\d{2}-\d{2}/.test(tzBegin) ? tzBegin.slice(0, 10) : null;
  const endIsoDate =
    typeof tzEnd === "string" && /^\d{4}-\d{2}-\d{2}/.test(tzEnd) ? tzEnd.slice(0, 10) : null;
  const occIsoDate =
    typeof occurrenceDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(occurrenceDate)
      ? occurrenceDate.slice(0, 10)
      : null;

  const baseYear = Number((beginIsoDate || occIsoDate || todayDate).slice(0, 4)) || 2026;

  if (datePart.includes(" - ")) {
    const [rawStart, rawEnd] = datePart.split(" - ").map((s) => s.trim());
    const parsedStart =
      /^today$/i.test(rawStart)
        ? {
            ymd: occIsoDate || todayDate,
            year: Number((occIsoDate || todayDate).slice(0, 4)),
            month: Number((occIsoDate || todayDate).slice(5, 7)),
            day: Number((occIsoDate || todayDate).slice(8, 10)),
            explicitYear: true,
          }
        : parseDo604DatePart(rawStart, baseYear);
    const parsedEnd = parseDo604DatePart(rawEnd, parsedStart?.year ?? baseYear);

    if (parsedStart && parsedEnd) {
      let endYear = parsedEnd.year;
      if (!parsedEnd.explicitYear && parsedEnd.month < parsedStart.month) {
        endYear = parsedStart.year + 1;
      }
      const startYmd = parsedStart.ymd;
      const endYmd = formatYmd(endYear, parsedEnd.month, parsedEnd.day);
      return {
        startDate: startYmd,
        endDate: endYmd >= startYmd ? endYmd : startYmd,
        timeText,
      };
    }
  }

  const singleParsed = parseDo604DatePart(datePart, baseYear);
  if (singleParsed) {
    const startYmd = singleParsed.ymd;
    return {
      startDate: startYmd,
      endDate: endIsoDate && endIsoDate >= startYmd ? endIsoDate : startYmd,
      timeText,
    };
  }

  const fallbackStart = occIsoDate || beginIsoDate || (/^today$/i.test(datePart) ? todayDate : null);
  const fallbackEnd = endIsoDate && fallbackStart && endIsoDate >= fallbackStart ? endIsoDate : fallbackStart;
  return {
    startDate: fallbackStart,
    endDate: fallbackEnd,
    timeText,
  };
}

interface Do604RawEvent {
  id?: number | string;
  title?: string;
  permalink?: string;
  image_url?: string | null;
  date_label?: string | null;
  presented_by?: string | null;
  tz_adjusted_begin_time?: string | null;
  tz_adjusted_end_time?: string | null;
  event_type?: string | null;
  occurrence_date?: string | null;
  category?: string | null;
  venue?: {
    title?: string | null;
    district_name?: string | null;
    area_name?: string | null;
  } | null;
}

function extractDo604EventsFromDataJson(jsonText: string): Do604RawEvent[] {
  let parsed: { nodes?: Array<{ data?: unknown[] } | null> };
  try {
    parsed = JSON.parse(jsonText) as { nodes?: Array<{ data?: unknown[] } | null> };
  } catch {
    return [];
  }
  const node1 = parsed.nodes?.[1];
  if (!node1 || !Array.isArray(node1.data) || node1.data.length === 0) return [];
  const root = resolveSvelteKitDevalue(node1.data, 0) as Record<string, unknown>;
  if (!root || typeof root !== "object") return [];

  const out: Do604RawEvent[] = [];

  // Browse pages (/events/today, /events/weekend)
  const browse = root.browse as { data?: unknown } | undefined;
  if (browse && Array.isArray(browse.data)) {
    for (const entry of browse.data) {
      if (!entry || typeof entry !== "object") continue;
      const groupEvents = (entry as { events?: unknown }).events;
      if (Array.isArray(groupEvents)) {
        for (const ev of groupEvents) {
          if (ev && typeof ev === "object") out.push(ev as Do604RawEvent);
        }
      } else if ("title" in entry && "permalink" in entry) {
        out.push(entry as Do604RawEvent);
      }
    }
  }

  // Vanity/curated pages (/festivals, /free, /toppicks)
  const vanity = root.vanity as { profile?: { events?: unknown } } | undefined;
  if (vanity?.profile && Array.isArray(vanity.profile.events)) {
    for (const ev of vanity.profile.events) {
      if (ev && typeof ev === "object") out.push(ev as Do604RawEvent);
    }
  }

  return out;
}

function parseDo604RawEventsToCandidates(
  rawEvents: Do604RawEvent[],
  maxItems: number
): CrawledItemCandidate[] {
  const todayDate = getVancouverDateString();
  const nowIso = new Date().toISOString();
  const seenIds = new Set<string>();
  const candidates: CrawledItemCandidate[] = [];

  for (const ev of rawEvents) {
    if (candidates.length >= maxItems) break;

    const rawTitle = decodeHtmlEntities(String(ev.title ?? "")).replace(/\s+/g, " ").trim();
    const permalink = String(ev.permalink ?? "").trim();
    if (!rawTitle || !permalink || !permalink.startsWith("/")) continue;

    // Skip weekly repeating bar/club/trivia nights to keep the event calendar high-signal
    const eventType = String(ev.event_type ?? "").toLowerCase();
    const category = String(ev.category ?? "").trim();
    if (eventType === "weekly_repeating" || /^trivia$/i.test(category)) {
      continue;
    }

    const dedupeKey = ev.id ? `do604_${ev.id}` : permalink;
    if (seenIds.has(dedupeKey)) continue;
    seenIds.add(dedupeKey);

    const { startDate, endDate, timeText } = parseDo604DateAndTime(
      ev.date_label,
      ev.tz_adjusted_begin_time,
      ev.tz_adjusted_end_time,
      ev.occurrence_date,
      todayDate
    );
    if (!startDate) continue;
    const effectiveEnd = endDate || startDate;
    if (effectiveEnd < todayDate) continue;

    // Enrich very short titles with presenter when distinct (e.g., "Cirque du Soleil" + "LUZIA" -> "Cirque du Soleil: LUZIA")
    const presentedBy = decodeHtmlEntities(String(ev.presented_by ?? ""))
      .replace(/\s+/g, " ")
      .replace(/\s+(?:presents|announces):?$/i, "")
      .trim();
    const title =
      presentedBy &&
      presentedBy.length <= 36 &&
      rawTitle.length <= 24 &&
      !rawTitle.toLowerCase().includes(presentedBy.toLowerCase()) &&
      !presentedBy.toLowerCase().includes(rawTitle.toLowerCase())
        ? `${presentedBy}: ${rawTitle}`
        : rawTitle;

    const venueTitle = decodeHtmlEntities(String(ev.venue?.title ?? "")).trim();
    const districtName = decodeHtmlEntities(String(ev.venue?.district_name ?? "")).trim();
    const areaName = decodeHtmlEntities(String(ev.venue?.area_name ?? "")).trim();
    const regionLabel = districtName || areaName;
    const locationText =
      venueTitle && regionLabel && !venueTitle.toLowerCase().includes(regionLabel.toLowerCase())
        ? `${venueTitle}（${regionLabel}）`
        : venueTitle || regionLabel || null;

    const dateRange =
      effectiveEnd !== startDate ? `${startDate} 至 ${effectiveEnd}` : startDate;

    const summaryParts: string[] = [];
    summaryParts.push(`活動日期：${dateRange}`);
    if (timeText) summaryParts.push(`時間：${timeText}`);
    if (locationText) summaryParts.push(`地點：${locationText}`);
    if (category) summaryParts.push(`類別：${category}`);

    const rawImage = typeof ev.image_url === "string" ? ev.image_url.trim() : "";
    const imageUrl =
      rawImage && /^https?:\/\//i.test(rawImage) && !/metro-bkg_1-32/i.test(rawImage)
        ? rawImage
        : null;

    const fullUrl = `${DO604_BASE_URL}${permalink}`;

    candidates.push({
      externalId: dedupeKey,
      title: title.slice(0, 260),
      summary: summaryParts.join("\n").slice(0, 600),
      url: fullUrl,
      affiliateUrl: null,
      imageUrl,
      author: "Do604 溫哥華活動",
      priceText: dateRange,
      publishedAt: nowIso,
      isEvent: true,
      eventStartDate: startDate,
      eventEndDate: effectiveEnd,
      metadata: {
        parser: "do604_events",
        isUpcomingEvent: true,
        do604Id: ev.id ?? null,
        startDate,
        endDate: effectiveEnd,
        timeText: timeText || null,
        venue: venueTitle || null,
        city: areaName || districtName || null,
        categoryTag: category || null,
      },
    });
  }

  return candidates;
}

export async function fetchDo604Events(maxItems = 60): Promise<CrawledItemCandidate[]> {
  const settled = await Promise.allSettled(
    DO604_FEED_ENDPOINTS.map(async (endpoint) => {
      const resp = await fetch(endpoint, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/json, text/plain, */*",
          "Accept-Language": "en-CA,en;q=0.9",
        },
        redirect: "follow",
        cf: { cacheTtl: 0, cacheEverything: false },
        signal: AbortSignal.timeout(10_000),
      } as RequestInit);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const text = await readBoundedText(resp, DEFAULT_MAX_RESPONSE_BYTES);
      return extractDo604EventsFromDataJson(text);
    })
  );

  const combined: Do604RawEvent[] = [];
  let succeededCount = 0;
  let lastError: string | null = null;
  for (const res of settled) {
    if (res.status === "fulfilled") {
      succeededCount++;
      combined.push(...res.value);
    } else {
      lastError = res.reason instanceof Error ? res.reason.message : String(res.reason);
    }
  }

  if (succeededCount === 0 && lastError) {
    throw new Error(`Do604 抓取失敗：${lastError}`);
  }

  return parseDo604RawEventsToCandidates(combined, maxItems);
}

export async function fetchDo604EventDetail(eventUrl: string): Promise<{
  description: string | null;
  address: string | null;
  venueName: string | null;
  officialWebsite: string | null;
  timeText: string | null;
  isFree: boolean;
  imageUrl: string | null;
} | null> {
  if (!/^https?:\/\/(?:www\.)?do604\.com\/events\//i.test(eventUrl)) return null;
  const cleanBase = eventUrl.replace(/[?#].*$/, "").replace(/\/+$/, "");
  const dataUrl = `${cleanBase}/__data.json`;
  try {
    const resp = await fetch(dataUrl, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json, text/plain, */*",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(8_000),
    });
    if (!resp.ok) return null;
    const text = await readBoundedText(resp, DEFAULT_MAX_RESPONSE_BYTES);
    const parsed = JSON.parse(text) as { nodes?: Array<{ data?: unknown[] } | null> };
    const node1 = parsed.nodes?.[1];
    if (!node1 || !Array.isArray(node1.data) || node1.data.length === 0) return null;
    const root = resolveSvelteKitDevalue(node1.data, 0) as {
      event?: {
        description?: string | null;
        date_label?: string | null;
        free_event?: boolean;
        buy_tickets?: string | null;
        poster_url?: string | null;
        cover_url?: string | null;
        ticket?: { url?: string | null } | null;
        venue?: {
          title?: string | null;
          address?: string | null;
          website_url?: string | null;
        } | null;
      };
    };
    const ev = root?.event;
    if (!ev) return null;

    const cleanDesc = ev.description
      ? decodeHtmlEntities(stripHtmlTags(ev.description)).replace(/\s+/g, " ").trim()
      : null;
    const dateParts = (ev.date_label ?? "").split("|").map((p) => p.trim());
    const timeText = dateParts[1] || null;
    const rawOfficial =
      (typeof ev.ticket?.url === "string" && /^https?:\/\//i.test(ev.ticket.url)
        ? ev.ticket.url.trim()
        : null) ||
      (typeof ev.buy_tickets === "string" && /^https?:\/\//i.test(ev.buy_tickets)
        ? ev.buy_tickets.trim()
        : null) ||
      (typeof ev.venue?.website_url === "string" && /^https?:\/\//i.test(ev.venue.website_url)
        ? ev.venue.website_url.trim()
        : null);
    const imageUrl =
      (typeof ev.cover_url === "string" && /^https?:\/\//i.test(ev.cover_url) ? ev.cover_url : null) ||
      (typeof ev.poster_url === "string" && /^https?:\/\//i.test(ev.poster_url) ? ev.poster_url : null);

    return {
      description: cleanDesc ? cleanDesc.slice(0, 3500) : null,
      address: typeof ev.venue?.address === "string" ? ev.venue.address.trim() || null : null,
      venueName: typeof ev.venue?.title === "string" ? ev.venue.title.trim() || null : null,
      officialWebsite: rawOfficial,
      timeText,
      isFree: Boolean(ev.free_event),
      imageUrl,
    };
  } catch {
    return null;
  }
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

const VANCOUVER_TIME_HM_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Vancouver",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatIsoTimeInVancouver(rawIso: string): string | null {
  const trimmed = rawIso.trim();
  if (!trimmed || /^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  const hm = VANCOUVER_TIME_HM_FMT.format(new Date(ms)).replace(/^24:/, "00:");
  if (hm === "00:00" || hm === "23:59") return null;
  return hm;
}

function formatLocalHmTime(rawDateTime: string): string | null {
  const match = rawDateTime.trim().match(/\b(\d{2}):(\d{2})(?::\d{2})?\b/);
  if (!match) return null;
  const hm = `${match[1]}:${match[2]}`;
  if (hm === "00:00" || hm === "23:59") return null;
  return hm;
}

function combineTimeRange(startHm: string | null, endHm: string | null): string | null {
  if (startHm && endHm && endHm !== startHm) return `${startHm} – ${endHm}`;
  return startHm || endHm || null;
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
    const timeText = combineTimeRange(
      formatIsoTimeInVancouver(startRaw),
      formatIsoTimeInVancouver(endRaw)
    );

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
    if (timeText) summaryParts.push(`時間：${timeText}`);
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
      priceText: dateRange || null,
      publishedAt: nowIso,
      isEvent: true,
      eventStartDate: startDate || null,
      eventEndDate: endDate || null,
      metadata: {
        parser: "destination_vancouver",
        isUpcomingEvent: true,
        startDate,
        endDate,
        timeText,
        venue,
        address: address || null,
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
    const startRaw = String(ev.start_date ?? "");
    const endRaw = String(ev.end_date ?? "");
    const startDate = formatVancouverEventDate(startRaw.slice(0, 10));
    const endDate = formatVancouverEventDate(endRaw.slice(0, 10)) || startDate;
    const dateRange =
      startDate && endDate && endDate !== startDate
        ? `${startDate} 至 ${endDate}`
        : startDate || endDate;
    const isAllDay = Boolean(ev.all_day);
    const timeText = isAllDay
      ? "全天"
      : combineTimeRange(formatLocalHmTime(startRaw), formatLocalHmTime(endRaw));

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
    if (timeText) summaryParts.push(`時間：${timeText}`);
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
      priceText: dateRange || null,
      publishedAt: nowIso,
      isEvent: true,
      eventStartDate: startDate || null,
      eventEndDate: endDate || null,
      metadata: {
        parser: "six04now_events",
        isUpcomingEvent: true,
        startDate,
        endDate,
        timeText,
        venue: venueName,
        address: addressLine || null,
        officialWebsite,
      },
    });
  }

  return candidates;
}

const ENGLISH_MONTH_INDEX: Record<string, number> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sept: 9,
  sep: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const NETFLIX_TYPE_LABELS: Record<string, string> = {
  movie: "電影",
  "tv series": "影集",
  series: "影集",
  documentary: "紀錄片",
  anime: "動畫",
  "stand-up": "單口喜劇",
  standup: "單口喜劇",
};

function parseWhatsOnNetflixDateHeading(headingText: string): string | null {
  const cleaned = stripHtmlTags(headingText).trim();
  const match = cleaned.match(
    /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/i
  );
  if (!match) return null;
  const month = ENGLISH_MONTH_INDEX[match[1].toLowerCase()];
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (!month || !Number.isFinite(day) || day < 1 || day > 31 || !Number.isFinite(year)) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Parses What's on Netflix `/whats-new/` HTML page (`#wn-results` -> `.wn-day-group` -> `.wn-title-card`),
 * extracting each newly added movie/series with its Netflix link, poster, release date, Original badge,
 * ratings (IMDb / Rotten Tomatoes / Letterboxd), Global Top 10 rank, cast/director metadata, and synopsis.
 */
export function parseWhatsOnNetflixHtml(
  html: string,
  baseUrl: string,
  maxItems = 25,
  now: Date = new Date()
): CrawledItemCandidate[] {
  const limit = Math.max(1, Math.min(50, Math.floor(maxItems)));
  const candidates: CrawledItemCandidate[] = [];
  const seenKeys = new Set<string>();
  const todayVancouver = getVancouverDateString(now);

  const resultsIdx = html.search(/id=["']wn-results["']/i);
  const scopeHtml = resultsIdx >= 0 ? html.slice(resultsIdx) : html;
  const dayGroups = scopeHtml.split(/<div\b[^>]*class=["'][^"']*\bwn-day-group\b[^"']*["'][^>]*>/i);

  for (let gIdx = 1; gIdx < dayGroups.length && candidates.length < limit; gIdx++) {
    const groupHtml = dayGroups[gIdx];
    const headingMatch = groupHtml.match(
      /<h2\b[^>]*class=["'][^"']*\bwn-day-heading\b[^"']*["'][^>]*>([\s\S]*?)<\/h2>/i
    );
    const releaseDate = headingMatch?.[1] ? parseWhatsOnNetflixDateHeading(headingMatch[1]) : null;

    let publishedAt: string | null = null;
    if (releaseDate) {
      if (releaseDate === todayVancouver) {
        publishedAt = now.toISOString();
      } else {
        const dayStartMs = Date.parse(getVancouverDayStartUtcIso(releaseDate));
        if (Number.isFinite(dayStartMs)) {
          publishedAt = new Date(dayStartMs + 12 * 60 * 60 * 1000).toISOString();
        }
      }
    }

    const cards = groupHtml.split(/<li\b[^>]*class=["'][^"']*\bwn-title-card\b[^"']*["'][^>]*>/i);
    for (let cIdx = 1; cIdx < cards.length && candidates.length < limit; cIdx++) {
      const card = cards[cIdx];

      const titleMatch = card.match(
        /<h3\b[^>]*class=["'][^"']*\bwn-title-name\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i
      );
      const title = titleMatch?.[1] ? stripHtmlTags(titleMatch[1]).trim() : "";
      if (!title) continue;

      const netflixLinkMatch =
        card.match(/href=["'](https?:\/\/(?:www\.)?netflix\.com\/title\/(\d+)[^"']*)["']/i) ??
        card.match(
          /<a\b[^>]*class=["'][^"']*\bwn-btn-netflix\b[^"']*["'][^>]*href=["']([^"']+)["']/i
        );
      const rawUrl = netflixLinkMatch?.[1] ?? "";
      const netflixId = netflixLinkMatch?.[2] ?? rawUrl.match(/\/title\/(\d+)/i)?.[1] ?? null;
      const url =
        (rawUrl ? resolveUrl(rawUrl, baseUrl) : null) ??
        `${baseUrl.replace(/#.*$/, "")}#title-${encodeURIComponent(
          netflixId || title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60)
        )}`;

      const dedupeKey = netflixId ? `${netflixId}|${releaseDate ?? ""}` : url;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const isOriginal = /\bwn-original-banner\b/i.test(card);
      const typeMatch = card.match(
        /<div\b[^>]*class=["'][^"']*\bwn-type-banner\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
      );
      const rawType = typeMatch?.[1] ? stripHtmlTags(typeMatch[1]).trim() : "";
      const typeLabel = NETFLIX_TYPE_LABELS[rawType.toLowerCase()] ?? rawType;

      // Poster image (skip inline data: placeholders from lazy-loading plugins)
      let imageUrl: string | null = null;
      const posterTagMatch = card.match(
        /<img\b[^>]*class=["'][^"']*\bwn-title-poster\b[^"']*["'][^>]*>/i
      );
      if (posterTagMatch?.[0]) {
        const tag = posterTagMatch[0];
        const lazySrc = tag.match(/\bdata-lazy-src=["']([^"']+)["']/i)?.[1]?.trim();
        const plainSrc = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1]?.trim();
        const rawPoster =
          lazySrc && !lazySrc.startsWith("data:")
            ? lazySrc
            : plainSrc && !plainSrc.startsWith("data:")
              ? plainSrc
              : null;
        if (rawPoster) {
          imageUrl = resolveUrl(rawPoster, baseUrl);
        }
      }

      // Meta spans (maturity rating, runtime, language)
      const metaMatch = card.match(
        /<div\b[^>]*class=["'][^"']*\bwn-title-meta\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
      );
      const metaParts = metaMatch?.[1]
        ? [...metaMatch[1].matchAll(/<span[^>]*>([\s\S]*?)<\/span>/gi)]
            .map((m) => stripHtmlTags(m[1]).trim())
            .filter(Boolean)
        : [];

      const genreMatch = card.match(
        /<div\b[^>]*class=["'][^"']*\bwn-title-genre\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
      );
      const genre = genreMatch?.[1] ? stripHtmlTags(genreMatch[1]).trim() : "";

      const descMatch = card.match(
        /<div\b[^>]*class=["'][^"']*\bwn-title-desc-short\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
      );
      const description = descMatch?.[1] ? stripHtmlTags(descMatch[1]).trim() : "";

      const extras = [
        ...card.matchAll(
          /<div\b[^>]*class=["'][^"']*\bwn-title-extra\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi
        ),
      ]
        .map((m) => stripHtmlTags(m[1]).trim())
        .filter(Boolean);

      const ratingEntries = [
        ...card.matchAll(
          /<span\b[^>]*class=["'][^"']*\bwn-poster-rating\b[^"']*["'][^>]*title=["']([^"']+)["'][^>]*>[\s\S]*?<span>([^<]+)<\/span>/gi
        ),
      ]
        .map((m) => ({
          source: stripHtmlTags(m[1]).trim(),
          score: stripHtmlTags(m[2]).trim(),
        }))
        .filter((r) => r.source && r.score);

      const top10Match = card.match(
        /<div\b[^>]*class=["'][^"']*\bwn-global-today\b[^"']*["'][^>]*title=["']([^"']+)["']/i
      );
      const globalTop10 = top10Match?.[1] ? stripHtmlTags(top10Match[1]).trim() : "";

      const imdbScore = ratingEntries.find((r) => /^imdb$/i.test(r.source))?.score ?? null;
      const badgeParts = [
        isOriginal ? "Netflix 原創" : "",
        typeLabel,
        imdbScore ? `IMDb ${imdbScore}` : "",
      ].filter(Boolean);
      const priceText = badgeParts.length > 0 ? badgeParts.join(" · ").slice(0, 80) : null;

      const summaryLines: string[] = [];
      if (releaseDate) summaryLines.push(`上架日期：${releaseDate}`);
      if (typeLabel || isOriginal) {
        summaryLines.push(
          `類型：${[isOriginal ? "Netflix 原創" : "", typeLabel || rawType].filter(Boolean).join(" · ")}`
        );
      }
      if (metaParts.length > 0) summaryLines.push(`基本資訊：${metaParts.join(" · ")}`);
      if (genre) summaryLines.push(`題材：${genre}`);
      if (ratingEntries.length > 0) {
        summaryLines.push(
          `評分：${ratingEntries.map((r) => `${r.source} ${r.score}`).join(" / ")}`
        );
      }
      if (globalTop10) summaryLines.push(`全球榜單：${globalTop10}`);
      for (const extra of extras) {
        summaryLines.push(extra);
      }
      if (description) summaryLines.push(`簡介：${description}`);

      const fullSummary = summaryLines.join("\n").trim();

      candidates.push({
        externalId: netflixId
          ? `won-netflix:${netflixId}${releaseDate ? `:${releaseDate}` : ""}`
          : extractStableExternalId(url, null),
        title: title.slice(0, 260),
        summary: fullSummary.slice(0, 1200),
        url,
        affiliateUrl: null,
        imageUrl,
        author: "What's on Netflix",
        priceText,
        publishedAt,
        metadata: {
          parser: "whats_on_netflix",
          ...(netflixId ? { netflixId } : {}),
          ...(releaseDate ? { releaseDate } : {}),
          ...(rawType ? { contentType: rawType } : {}),
          isOriginal,
          ...(genre ? { genre } : {}),
          ...(globalTop10 ? { globalTop10 } : {}),
          ...(fullSummary.length >= 60 ? { articleText: fullSummary.slice(0, 4500) } : {}),
        },
      });
    }
  }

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

const GAME_VANCOUVER_DT_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Vancouver",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const GAMERPOWER_EASTERN_PARTS_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function formatVancouverShortDateTime(iso: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const parts = GAME_VANCOUVER_DT_FMT.formatToParts(new Date(ms));
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  if (!map.month || !map.day || !map.hour || !map.minute) return null;
  return `${map.month}/${map.day} ${map.hour}:${map.minute}`;
}

/**
 * Parses GamerPower's SQL-style timestamps ("YYYY-MM-DD HH:mm:ss", US Eastern Time)
 * or standard ISO strings into a UTC ISO timestamp.
 */
function parseGamerPowerDateToUtcIso(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /^n\/a$/i.test(trimmed)) return null;

  const sqlMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/
  );
  if (!sqlMatch) {
    const fallbackMs = Date.parse(trimmed);
    return Number.isFinite(fallbackMs) ? new Date(fallbackMs).toISOString() : null;
  }

  const year = Number(sqlMatch[1]);
  const month = Number(sqlMatch[2]);
  const day = Number(sqlMatch[3]);
  const hour = Number(sqlMatch[4]);
  const minute = Number(sqlMatch[5]);
  const second = Number(sqlMatch[6] ?? "0");
  const targetLocalUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let guessMs = targetLocalUtcMs + 5 * 60 * 60 * 1000;

  for (let i = 0; i < 2; i++) {
    const parts = GAMERPOWER_EASTERN_PARTS_FMT.formatToParts(new Date(guessMs));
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

  return Number.isFinite(guessMs) ? new Date(guessMs).toISOString() : null;
}

function cleanText(input: string): string {
  return input.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function resolveGamerPowerStoreLabel(platformsRaw: string, rawTitle: string): string {
  const tokens = platformsRaw
    .split(",")
    .map((t) => cleanText(t))
    .filter(Boolean);

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "pc" || lower === "drm-free") continue;
    if (lower.includes("epic")) return "Epic Games";
    if (lower === "steam") return "Steam";
    if (lower === "gog") return "GOG";
    if (lower.includes("itch")) return "Itch.io";
    if (lower.includes("ubisoft")) return "Ubisoft";
    if (lower.includes("battle.net")) return "Battle.net";
    if (lower.includes("prime") || lower.includes("amazon")) return "Prime Gaming";
    if (lower === "ea" || lower === "origin" || lower.includes("ea app")) return "EA";
    return token;
  }

  const parenMatch = rawTitle.match(
    /\(([^()]{2,30})\)\s*(?:giveaway|free|key|promo)?\s*$/i
  );
  if (parenMatch?.[1]) {
    const hint = cleanText(parenMatch[1]);
    const lowerHint = hint.toLowerCase();
    if (lowerHint.includes("epic")) return "Epic Games";
    if (lowerHint.includes("steam")) return "Steam";
    if (lowerHint === "gog") return "GOG";
    if (lowerHint.includes("itch")) return "Itch.io";
    if (lowerHint.includes("indiegala")) return "IndieGala";
    if (lowerHint.includes("stove")) return "STOVE";
    if (lowerHint.includes("ubisoft")) return "Ubisoft";
    if (lowerHint.includes("prime") || lowerHint.includes("amazon")) return "Prime Gaming";
    if (lowerHint !== "pc" && lowerHint !== "drm-free") return hint;
  }

  return tokens.some((t) => t.toLowerCase() === "drm-free") ? "DRM-Free" : "PC";
}

function cleanGamerPowerGameTitle(rawTitle: string): string {
  let title = cleanText(rawTitle);
  title = title.replace(/\s+giveaway\s*$/i, "").trim();
  title = title
    .replace(
      /\s*\((?:epic(?:\s+games(?:\s+store)?)?|steam|gog|itch\.?io|itchio|indiegala|stove|ubisoft(?:\s+connect)?|prime(?:\s+gaming)?|amazon(?:\s+games)?|drm-free|pc|battle\.net|ea|origin)\)\s*$/i,
      ""
    )
    .trim();
  return title || cleanText(rawTitle);
}

export function parseGamerPowerPcFreeGamesJson(
  rawJson: string,
  maxItems = 20,
  now: Date = new Date()
): CrawledItemCandidate[] {
  let payload: unknown;
  try {
    payload = JSON.parse(rawJson);
  } catch {
    return [];
  }

  // GamerPower returns `{ status: 0, status_message: "..." }` when no giveaways are active
  if (!Array.isArray(payload) || payload.length === 0) return [];

  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const candidates: CrawledItemCandidate[] = [];
  const seen = new Set<string>();

  for (const rawItem of payload) {
    if (candidates.length >= maxItems) break;
    if (!rawItem || typeof rawItem !== "object") continue;

    const item = rawItem as Record<string, unknown>;
    const status = cleanText(String(item.status ?? "")).toLowerCase();
    if (status && status !== "active") continue;

    const offerType = cleanText(String(item.type ?? "")).toLowerCase();
    if (offerType && offerType !== "game") continue;

    const rawTitle = cleanText(String(item.title ?? ""));
    if (!rawTitle) continue;

    const endIso = parseGamerPowerDateToUtcIso(item.end_date);
    if (endIso) {
      const endMs = Date.parse(endIso);
      if (Number.isFinite(endMs) && endMs < nowMs) continue;
    }

    const idNum = item.id;
    const id =
      typeof idNum === "number" || typeof idNum === "string"
        ? String(idNum).trim()
        : rawTitle.toLowerCase();
    const externalId = `gamerpower:${id}`;
    if (seen.has(externalId)) continue;
    seen.add(externalId);

    const urlCandidates = [item.open_giveaway_url, item.open_giveaway, item.gamerpower_url];
    const url =
      urlCandidates
        .map((v) => (typeof v === "string" ? v.trim() : ""))
        .find((v) => /^https?:\/\//i.test(v)) ?? null;
    if (!url) continue;

    const gamerpowerUrl =
      typeof item.gamerpower_url === "string" && /^https?:\/\//i.test(item.gamerpower_url.trim())
        ? item.gamerpower_url.trim()
        : null;

    const imageCandidates = [item.image, item.thumbnail];
    const imageUrl =
      imageCandidates
        .map((v) => (typeof v === "string" ? v.trim() : ""))
        .find((v) => /^https?:\/\//i.test(v)) ?? null;

    const platformsRaw = cleanText(String(item.platforms ?? "PC"));
    const storeLabel = resolveGamerPowerStoreLabel(platformsRaw, rawTitle);
    const gameTitle = cleanGamerPowerGameTitle(rawTitle);

    const worthRaw = cleanText(String(item.worth ?? ""));
    const hasNonZeroWorth =
      Boolean(worthRaw) &&
      !/^n\/a$/i.test(worthRaw) &&
      !/^(?:US\$|CA\$|\$)?0(?:\.00)?$/i.test(worthRaw);
    const formattedWorth = hasNonZeroWorth
      ? worthRaw.startsWith("$")
        ? `US${worthRaw}`
        : worthRaw
      : null;
    const priceText = formattedWorth ? `原價 ${formattedWorth} → 限時免費` : "限時免費 ($0)";

    const endLabel = endIso ? formatVancouverShortDateTime(endIso) : null;
    const description = cleanText(String(item.description ?? "")).slice(0, 320);
    const summaryParts = [
      storeLabel !== "PC" ? `${storeLabel} PC 限時免費遊戲` : `PC 限時免費遊戲`,
      priceText,
      endLabel ? `領取截止：${endLabel}（溫哥華時間）` : null,
      description || null,
    ].filter(Boolean);

    const parsedPubIso = parseGamerPowerDateToUtcIso(item.published_date);
    const pubMs = parsedPubIso ? Date.parse(parsedPubIso) : NaN;
    const publishedAt =
      parsedPubIso && Number.isFinite(pubMs) && pubMs <= nowMs + 10 * 60 * 1000
        ? parsedPubIso
        : nowIso;

    const titlePrefix = storeLabel !== "PC" ? `【PC 限免 · ${storeLabel}】` : `【PC 限免】`;
    const author =
      storeLabel === "Epic Games"
        ? "Epic Games Store"
        : storeLabel !== "PC"
          ? storeLabel
          : "GamerPower";

    candidates.push({
      externalId,
      title: `${titlePrefix}${gameTitle}`,
      summary: summaryParts.join(" · "),
      url,
      affiliateUrl: null,
      imageUrl,
      author,
      priceText,
      publishedAt,
      metadata: {
        parser: "gamerpower_pc_free_games",
        gamerpowerId: id,
        gameTitle,
        store: storeLabel,
        platforms: platformsRaw,
        worth: formattedWorth,
        endDate: endIso,
        gamerpowerUrl,
        users: typeof item.users === "number" ? item.users : null,
      },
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
  const maxAllowed =
    parser === "do604_events"
      ? 60
      : parser === "vancity_events" || parser === "active_vancouver_events"
        ? 40
        : 30;
  const maxItems = Math.max(1, Math.min(maxAllowed, Number(config.maxItems ?? 20)));
  if (parser === "do604_events") {
    return fetchDo604Events(maxItems);
  }
  const fetchTargetUrl =
    parser === "destination_vancouver"
      ? buildDestinationVancouverSanityUrl(maxItems)
      : parser === "six04now_events"
        ? build604NowEventsApiUrl(maxItems)
        : parser === "vancity_events"
          ? buildVancityEventsApiUrl(maxItems)
          : url;
  const isJsonParser =
    parser === "translink_alerts" ||
    parser === "translink_banner" ||
    parser === "drivebc_events" ||
    parser === "eccc_weather_alerts" ||
    parser === "destination_vancouver" ||
    parser === "six04now_events" ||
    parser === "vancity_events" ||
    parser === "gamerpower_pc_free_games";
  const isLargeResponseParser =
    parser === "destination_vancouver" ||
    parser === "six04now_events" ||
    parser === "vancity_events" ||
    parser === "active_vancouver_events" ||
    parser === "whats_on_netflix";

  const requestHeaders: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: isJsonParser
      ? "application/json, text/plain, */*"
      : type === "rss"
        ? "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8"
        : "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-CA,en;q=0.9,zh-TW;q=0.8",
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
  };
  if (parser === "vancity_events") {
    requestHeaders.apikey = VANCITY_SUPABASE_ANON_KEY;
    requestHeaders.Authorization = `Bearer ${VANCITY_SUPABASE_ANON_KEY}`;
  }

  const response = await fetch(fetchTargetUrl, {
    headers: requestHeaders,
    redirect: "follow",
    cf: { cacheTtl: 0, cacheEverything: false },
    signal: AbortSignal.timeout(12_000),
  } as RequestInit);

  if (!response.ok) {
    if (parser === "vancity_events") {
      // Graceful fallback to public sitemap.xml if Supabase REST endpoint is temporarily unavailable
      const sitemapResp = await fetch(VANCITY_SITEMAP_URL, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/xml, text/xml;q=0.9, */*;q=0.8",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(12_000),
      });
      if (sitemapResp.ok) {
        const sitemapXml = await readBoundedText(sitemapResp, LARGE_HTML_MAX_RESPONSE_BYTES);
        return parseVancityEventsSitemapXml(sitemapXml, maxItems);
      }
    }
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
  if (parser === "drivebc_events") {
    return parseDriveBcEventsJson(bodyText, maxItems, cutoffIso);
  }
  if (parser === "eccc_weather_alerts") {
    return parseEcccWeatherAlertsJson(bodyText, maxItems);
  }
  if (parser === "destination_vancouver") {
    return parseDestinationVancouverEvents(bodyText, maxItems);
  }
  if (parser === "six04now_events") {
    return parse604NowEventsJson(bodyText, maxItems);
  }
  if (parser === "vancity_events") {
    const apiItems = parseVancityEventsJson(bodyText, maxItems);
    if (apiItems.length > 0) return apiItems;
    return parseVancityEventsSitemapXml(bodyText, maxItems);
  }
  if (parser === "active_vancouver_events") {
    return parseActiveVancouverEventsHtml(bodyText, url, maxItems);
  }
  if (parser === "whats_on_netflix") {
    return parseWhatsOnNetflixHtml(bodyText, url, maxItems);
  }
  if (parser === "gamerpower_pc_free_games") {
    return parseGamerPowerPcFreeGamesJson(bodyText, maxItems);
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
  skippedFiltered?: number;
  error?: string;
}

function matchesFeedFilterKeywords(
  candidate: CrawledItemCandidate,
  lowerKeywords: string[]
): boolean {
  if (lowerKeywords.length === 0) return false;
  const parts: string[] = [candidate.title || "", candidate.summary || ""];
  const meta = candidate.metadata;
  if (meta) {
    if (typeof meta.articleText === "string" && meta.articleText) {
      parts.push(meta.articleText);
    }
    if (typeof meta.description === "string" && meta.description) {
      parts.push(meta.description);
    }
  }
  const haystack = parts.join("\n").toLowerCase();
  if (!haystack) return false;
  return lowerKeywords.some((kw) => haystack.includes(kw));
}

export async function crawlSingleSource(
  db: D1Database,
  env: WorkerEnv,
  source: DataSource,
  options?: {
    manual?: boolean;
    staggerSlots?: number;
    filterKeywords?: string[];
    retentionPastDays?: number;
  }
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

  try {
    const isDedicatedEventSource = (EVENT_SOURCE_IDS as readonly string[]).includes(source.id);

    let resolvedFilterKeywords = options?.filterKeywords;
    let resolvedRetentionPastDays = options?.retentionPastDays;
    if (
      resolvedRetentionPastDays === undefined ||
      (!isDedicatedEventSource && resolvedFilterKeywords === undefined)
    ) {
      const { results: settingRows } = await db
        .prepare(
          `SELECT key, value FROM system_settings WHERE key IN ('feed_filter_keywords', 'feed_retention_past_days')`
        )
        .all<{ key: string; value: string }>();
      const rowMap = new Map((settingRows ?? []).map((r) => [r.key, r.value]));
      if (resolvedRetentionPastDays === undefined) {
        resolvedRetentionPastDays = parseFeedRetentionPastDays(
          rowMap.get("feed_retention_past_days")
        );
      }
      if (!isDedicatedEventSource && resolvedFilterKeywords === undefined) {
        resolvedFilterKeywords = parseFeedFilterKeywords(rowMap.get("feed_filter_keywords"));
      }
    }

    const effectiveRetentionDays = Math.max(
      1,
      Math.min(31, Math.floor((resolvedRetentionPastDays ?? 0) + 1))
    );
    const retentionCutoffIso = getVancouverRetentionCutoffIso(effectiveRetentionDays, now);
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

    // Keep only items within the configured Vancouver date window (default: today only = 0 past days),
    // while allowing today's, ongoing, and upcoming events (excluding events ended before today)
    const todayDateStr = getVancouverDateString(now);

    const lowerFilterKeywords =
      !isDedicatedEventSource && candidates.length > 0 && resolvedFilterKeywords
        ? resolvedFilterKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean)
        : [];

    let skippedOutdated = 0;
    let skippedFiltered = 0;
    const freshCandidates: CrawledItemCandidate[] = [];
    for (const candidate of candidates) {
      if (isDedicatedEventSource && !candidate.isEvent) {
        candidate.isEvent = true;
      }

      const isEvent = Boolean(candidate.isEvent || candidate.metadata?.isUpcomingEvent);
      const isFlyer = Boolean(candidate.metadata?.isFlyer);

      if (isEvent) {
        const effEnd = (candidate.eventEndDate || candidate.eventStartDate || "").slice(0, 10);
        if (effEnd && effEnd < todayDateStr) {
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

      if (
        !isDedicatedEventSource &&
        !isEvent &&
        !isFlyer &&
        lowerFilterKeywords.length > 0 &&
        matchesFeedFilterKeywords(candidate, lowerFilterKeywords)
      ) {
        skippedFiltered++;
        continue;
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

    // For dedicated event sources, also check active cross-source deleted/published event tombstones
    // so an event deleted or published from source A never resurrects via source B on the next crawl
    let eventTombstones: EventDedupeLike[] = [];
    if (isDedicatedEventSource && prepared.length > 0) {
      const { results: tombRows } = await db
        .prepare(
          `SELECT id, source_id, title, summary, metadata_json,
                  event_start_date, event_end_date, published_at, fetched_at
           FROM feed_items
           WHERE (is_deleted = 1 OR status = 'published')
             AND is_event = 1
             AND COALESCE(NULLIF(event_end_date, ''), NULLIF(event_start_date, ''), substr(COALESCE(published_at, fetched_at), 1, 10)) >= ?
           ORDER BY COALESCE(deleted_at, fetched_at) DESC
           LIMIT 500`
        )
        .bind(todayDateStr)
        .all<EventDedupeLike>();
      eventTombstones = tombRows ?? [];
    }

    const toInsert = prepared.filter((p) => {
      const extId = p.candidate.externalId?.trim();
      if (
        existingHashes.has(p.dedupeHash) ||
        existingTitleFps.has(p.titleFingerprint) ||
        (extId && existingExternalIds.has(extId))
      ) {
        return false;
      }
      if (eventTombstones.length > 0) {
        const candAsEvent: EventDedupeLike = {
          source_id: source.id,
          title: p.candidate.title,
          summary: p.candidate.summary,
          metadata_json: JSON.stringify(p.candidate.metadata ?? {}),
          event_start_date: p.candidate.eventStartDate ?? null,
          event_end_date: p.candidate.eventEndDate ?? p.candidate.eventStartDate ?? null,
          published_at: p.candidate.publishedAt,
          fetched_at: nowIso,
        };
        if (eventTombstones.some((tomb) => areEventsDuplicate(candAsEvent, tomb))) {
          return false;
        }
      }
      return true;
    });

    // Backfill newly enriched officialWebsite / timeText / structured summary on already-stored event items
    if (
      config.parser === "destination_vancouver" ||
      config.parser === "six04now_events" ||
      config.parser === "active_vancouver_events" ||
      config.parser === "vancity_events" ||
      config.parser === "do604_events"
    ) {
      const toEnrich = prepared.filter((p) => {
        if (!existingHashes.has(p.dedupeHash) && !existingTitleFps.has(p.titleFingerprint)) {
          return false;
        }
        if (config.parser === "vancity_events" && p.candidate.metadata.vancityApiEnriched === true) {
          return true;
        }
        const hasWebsite =
          typeof p.candidate.metadata.officialWebsite === "string" &&
          p.candidate.metadata.officialWebsite.length > 0;
        const hasTime =
          typeof p.candidate.metadata.timeText === "string" &&
          p.candidate.metadata.timeText.trim().length > 0;
        return hasWebsite || hasTime;
      });
      if (toEnrich.length > 0) {
        if (config.parser === "vancity_events") {
          const vancityBackfillStmt = db.prepare(
            `UPDATE feed_items
             SET title = ?, summary = ?, metadata_json = ?
             WHERE source_id = ?
               AND (dedupe_hash = ? OR title_fingerprint = ?)
               AND COALESCE(json_extract(metadata_json, '$.vancityApiEnriched'), 0) != 1`
          );
          await db.batch(
            toEnrich.map((entry) =>
              vancityBackfillStmt.bind(
                entry.candidate.title,
                entry.candidate.summary,
                JSON.stringify(entry.candidate.metadata),
                source.id,
                entry.dedupeHash,
                entry.titleFingerprint
              )
            )
          );
        } else {
          const enrichStmt = db.prepare(
            `UPDATE feed_items
             SET summary = CASE
                   WHEN ? = 1 AND summary NOT LIKE '%時間：%' THEN ?
                   ELSE summary
                 END,
                 metadata_json = CASE
                   WHEN json_extract(metadata_json, '$.articleText') IS NOT NULL
                   THEN json_set(?, '$.articleText', json_extract(metadata_json, '$.articleText'))
                   ELSE ?
                 END
             WHERE source_id = ?
               AND (dedupe_hash = ? OR title_fingerprint = ?)
               AND (
                 (? = 1 AND COALESCE(json_extract(metadata_json, '$.officialWebsite'), '') IN ('', 'https://www.destinationvancouver.com/', 'https://604now.com/'))
                 OR (? = 1 AND (COALESCE(json_extract(metadata_json, '$.timeText'), '') = '' OR summary NOT LIKE '%時間：%'))
               )`
          );
          await db.batch(
            toEnrich.map((entry) => {
              const hasWebsite =
                typeof entry.candidate.metadata.officialWebsite === "string" &&
                entry.candidate.metadata.officialWebsite.length > 0
                  ? 1
                  : 0;
              const hasTime =
                typeof entry.candidate.metadata.timeText === "string" &&
                entry.candidate.metadata.timeText.trim().length > 0
                  ? 1
                  : 0;
              const metaJson = JSON.stringify(entry.candidate.metadata);
              return enrichStmt.bind(
                hasTime,
                entry.candidate.summary,
                metaJson,
                metaJson,
                source.id,
                entry.dedupeHash,
                entry.titleFingerprint,
                hasWebsite,
                hasTime
              );
            })
          );
        }
      }
    }

    const skippedDuplicates = freshCandidates.length - toInsert.length;
    const filteredNote = skippedFiltered > 0 ? `、關鍵字過濾 ${skippedFiltered}` : "";
    const logMessage = `抓取「${source.name}」完成：新增 ${toInsert.length} 則（重複 ${skippedDuplicates}、過期略過 ${skippedOutdated}${filteredNote}）`;
    const logMeta = {
      sourceId: source.id,
      fetchedCount: candidates.length,
      insertedCount: toInsert.length,
      skippedDuplicates,
      skippedOutdated,
      skippedFiltered,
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
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', 0, ?, ?, ?)`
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
            source.channel_id ?? null,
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
               consecutive_failures = 0,
               updated_at = ?
           WHERE id = ?`
        )
        .bind(nowIso, nextFetchIso, toInsert.length, toInsert.length, nowIso, source.id)
    );

    // Only persist crawl success rows to D1 system_logs when new items were inserted or triggered manually;
    // silent 0-new-item Cron ticks still update data_sources and log to Workers Observability console.
    if (toInsert.length > 0 || options?.manual) {
      writeBatch.push(
        db
          .prepare(
            `INSERT INTO system_logs (id, level, category, message, metadata_json, created_at)
             VALUES (?, 'success', 'crawler', ?, ?, ?)`
          )
          .bind(`log_${crypto.randomUUID()}`, logMessage, JSON.stringify(logMeta), nowIso)
      );
    }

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
      skippedFiltered,
    };
  } catch (err) {
    const errMessage = err instanceof Error ? err.message : String(err);
    const nextFailures = Math.max(0, Number(source.consecutive_failures ?? 0)) + 1;
    const { nextFetchIso: effectiveNextFetchIso, backedOff } = computeFailureBackoffNextFetchIso(
      source.frequency_minutes,
      nextFailures,
      now,
      options?.staggerSlots ?? 0
    );
    const backoffNote = backedOff
      ? `（連續失敗 ${nextFailures} 次，已自動降頻至每 ${Math.round(Math.max(source.frequency_minutes, SOURCE_FAILURE_BACKOFF_MIN_MINUTES) / 60)} 小時重試）`
      : "";
    const errLogMessage = `抓取「${source.name}」失敗：${errMessage}${backoffNote}`;
    const errLogMeta = {
      sourceId: source.id,
      url: source.url,
      consecutiveFailures: nextFailures,
      backedOff,
    };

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
                 consecutive_failures = ?,
                 updated_at = ?
             WHERE id = ?`
          )
          .bind(
            nowIso,
            effectiveNextFetchIso,
            errMessage.slice(0, 500),
            nextFailures,
            nowIso,
            source.id
          ),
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

export const SOURCE_FAILURE_BACKOFF_THRESHOLD = 5;
export const SOURCE_FAILURE_BACKOFF_MIN_MINUTES = 360;

export function computeFailureBackoffNextFetchIso(
  frequencyMinutes: number,
  consecutiveFailures: number,
  now: Date = new Date(),
  staggerSlots = 0
): { nextFetchIso: string; backedOff: boolean } {
  const backedOff =
    consecutiveFailures >= SOURCE_FAILURE_BACKOFF_THRESHOLD &&
    frequencyMinutes < SOURCE_FAILURE_BACKOFF_MIN_MINUTES;
  const effectiveFreq = backedOff
    ? Math.max(frequencyMinutes, SOURCE_FAILURE_BACKOFF_MIN_MINUTES)
    : frequencyMinutes;
  return {
    nextFetchIso: computeAlignedNextFetchIso(effectiveFreq, now, staggerSlots),
    backedOff,
  };
}

/**
 * Prunes expired feed items from D1:
 * - Regular non-event items older than `feed_retention_days` (preserving future-dated items)
 * - Events whose end date has passed before today (翌日自動刪除，當日活動仍顯示於月曆), while retaining
 *   unpublished & undeleted today/ongoing/future events across days
 * - Archived (soft-deleted / published) items older than 1 day (today-only retention)
 */
export async function pruneExpiredFeedItems(
  db: D1Database,
  retentionDays = 1,
  now: Date = new Date()
): Promise<{ deletedItems: number; deletedTombstones: number }> {
  const safeDays = Math.max(1, Math.min(31, Math.floor(retentionDays || 1)));
  const todayStr = getVancouverDateString(now);
  const activeCutoffIso = getVancouverRetentionCutoffIso(safeDays, now);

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
      .bind(activeCutoffIso, activeCutoffIso, activeCutoffIso),
    db
      .prepare(
        `DELETE FROM feed_items
         WHERE is_deleted = 0
           AND status != 'published'
           AND is_event = 1
           AND COALESCE(NULLIF(event_end_date, ''), event_start_date) IS NOT NULL
           AND COALESCE(NULLIF(event_end_date, ''), event_start_date) < ?`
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
    // Permanently delete archived (soft-deleted / published) items:
    // - Regular feed items (is_event = 0): purge after 1 day (keep today only)
    // - Events (is_event = 1): keep tombstone until event end date passes (< todayStr) so scheduled
    //   event crawls never re-insert a previously deleted or published upcoming/multi-day event
    db
      .prepare(
        `DELETE FROM feed_items
         WHERE (is_deleted = 1 OR status = 'published')
           AND (
             (is_event = 0 AND COALESCE(deleted_at, fetched_at) < ?)
             OR (
               is_event = 1
               AND (
                 (COALESCE(NULLIF(event_end_date, ''), event_start_date) IS NOT NULL
                  AND COALESCE(NULLIF(event_end_date, ''), event_start_date) < ?)
                 OR (COALESCE(NULLIF(event_end_date, ''), event_start_date) IS NULL
                  AND COALESCE(deleted_at, fetched_at) < ?)
               )
             )
           )`
      )
      .bind(activeCutoffIso, todayStr, activeCutoffIso),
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
        filterKeywords: settings.feed_filter_keywords,
        retentionPastDays: settings.feed_retention_past_days,
      });
    }
  });

  await Promise.all(workers);

  return { skipped: false, results };
}
