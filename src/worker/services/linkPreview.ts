import type { LinkPreviewData } from "../../shared/types";
import { decodeHtmlEntities } from "./crawler";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MAX_PREVIEW_HTML_BYTES = 96 * 1024; // 96 KB is plenty for <head> Open Graph tags
const MAX_ARTICLE_HTML_BYTES = 512 * 1024; // 512 KB catches heavy WordPress/news articles (e.g. 604 Now) cleanly

export interface ExtractedPageContent {
  url: string;
  domain: string;
  siteName: string;
  title: string;
  description: string | null;
  bodyText: string;
  publishedAt: string | null;
  imageUrl: string | null;
  eventStartDate?: string | null;
  eventEndDate?: string | null;
  eventTimeText?: string | null;
  eventLocation?: string | null;
  eventOfficialUrl?: string | null;
}

const VANCOUVER_HM_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Vancouver",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatEventTimestampToHm(raw: string | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || /^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  // Preserve wall-clock HH:mm for Pacific Time offsets (-07:00 / -08:00) so sites on legacy
  // PST (-08:00) vs BC's permanent UTC-7 tzdata never drift by 1 hour
  if (/-0[78]:?00$/.test(trimmed)) {
    const match = trimmed.match(/[T\s](\d{1,2}):(\d{2})/);
    if (!match) return null;
    const hm = `${match[1].padStart(2, "0")}:${match[2]}`;
    return hm === "00:00" || hm === "23:59" ? null : hm;
  }
  // Other timezone-aware ISO timestamps (e.g. Z, -05:00) -> convert to Vancouver local HH:mm
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) return null;
    const hm = VANCOUVER_HM_FMT.format(new Date(ms)).replace(/^24:/, "00:");
    return hm === "00:00" || hm === "23:59" ? null : hm;
  }
  // Naive local datetime like "2026-12-21T19:00:00" or "2026-12-21 19:00"
  const match = trimmed.match(/[T\s](\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hm = `${match[1].padStart(2, "0")}:${match[2]}`;
  return hm === "00:00" || hm === "23:59" ? null : hm;
}

function buildEventTimeTextFromIso(startRaw?: string, endRaw?: string): string | null {
  const startHm = formatEventTimestampToHm(startRaw);
  const endHm = formatEventTimestampToHm(endRaw);
  if (startHm && endHm && endHm !== startHm) return `${startHm} – ${endHm}`;
  return startHm || endHm || null;
}

function extractLabeledField(lines: string[], labelPattern: RegExp): string | null {
  for (const line of lines) {
    const match = line.match(labelPattern);
    const val = match?.[1]?.trim();
    if (val && val.length >= 2 && val.length <= 160) {
      return val;
    }
  }
  return null;
}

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
 * Extracts the first HTTP(S) URL from post text, trimming trailing CJK/Latin punctuation.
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
 * Guards against SSRF by blocking localhost, private IP ranges, and non-HTTP(S) schemes.
 */
export function isSafePublicPreviewUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.includes(":") // Block raw IPv6 literals (loopback/ULA/link-local)
  ) {
    return false;
  }

  // Block raw IPv4 private / loopback / link-local / CGNAT / unspecified ranges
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
      return false;
    }
  }

  return host.includes(".");
}

function resolveMaybeRelative(raw: string | null | undefined, baseUrl: string): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  try {
    const u = new URL(decodeHtmlEntities(trimmed), baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

function getMetaTagContent(html: string, keys: string[]): string | null {
  const normalizedKeys = keys.map((k) => k.toLowerCase());
  const keySet = new Set(normalizedKeys);
  const found = new Map<string, string>();
  const metaRegex = /<meta\b([^>]+)>/gi;
  let match: RegExpExecArray | null;

  while ((match = metaRegex.exec(html)) !== null) {
    const attrs = match[1];
    const nameMatch = attrs.match(/(?:property|name)=(?:"([^"]+)"|'([^']+)')/i);
    const rawKey = (nameMatch?.[1] ?? nameMatch?.[2] ?? "").trim().toLowerCase();
    if (!rawKey || !keySet.has(rawKey) || found.has(rawKey)) continue;

    const contentMatch = attrs.match(/content=(?:"([^"]+)"|'([^']+)')/i);
    const rawVal = (contentMatch?.[1] ?? contentMatch?.[2] ?? "").trim();
    if (rawVal) {
      found.set(rawKey, decodeHtmlEntities(rawVal).replace(/\s+/g, " ").trim());
    }
  }

  for (const key of normalizedKeys) {
    const val = found.get(key);
    if (val) return val;
  }
  return null;
}

function getFaviconUrl(html: string, finalUrl: string): string | null {
  const linkRegex = /<link\b([^>]+)>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(html)) !== null) {
    const attrs = match[1];
    const relMatch = attrs.match(/rel=(?:"([^"]+)"|'([^']+)')/i);
    const relVal = relMatch?.[1] ?? relMatch?.[2] ?? "";
    if (!relVal || !/\b(?:icon|shortcut icon|apple-touch-icon)\b/i.test(relVal)) {
      continue;
    }
    const hrefMatch = attrs.match(/href=(?:"([^"]+)"|'([^']+)')/i);
    const resolved = resolveMaybeRelative(hrefMatch?.[1] ?? hrefMatch?.[2], finalUrl);
    if (resolved) return resolved;
  }

  try {
    return `${new URL(finalUrl).origin}/favicon.ico`;
  } catch {
    return null;
  }
}

export function parseLinkPreviewHtml(html: string, finalUrl: string): LinkPreviewData {
  const parsed = new URL(finalUrl);
  const domain = parsed.hostname.replace(/^www\./i, "");

  const headSlice = html.match(/<head\b[\s\S]*?<\/head>/i)?.[0] ?? html;

  const rawTitle =
    getMetaTagContent(headSlice, ["og:title", "twitter:title"]) ??
    (() => {
      const m = headSlice.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      return m?.[1] ? decodeHtmlEntities(m[1]).replace(/\s+/g, " ").trim() : null;
    })();

  const description = getMetaTagContent(headSlice, [
    "og:description",
    "twitter:description",
    "description",
  ]);

  const rawImage = getMetaTagContent(headSlice, [
    "og:image:secure_url",
    "og:image",
    "og:image:url",
    "twitter:image",
    "twitter:image:src",
  ]);
  const imageUrl = resolveMaybeRelative(rawImage, finalUrl);
  const siteName = getMetaTagContent(headSlice, ["og:site_name"]) || domain;
  const faviconUrl = getFaviconUrl(headSlice, finalUrl);

  return {
    url: finalUrl,
    domain,
    title: (rawTitle || domain).slice(0, 220),
    description: description ? description.slice(0, 300) : null,
    imageUrl,
    siteName: siteName.slice(0, 80),
    faviconUrl,
  };
}

function cleanTextFragment(raw: string): string {
  return decodeHtmlEntities(raw)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractJsonLdSummary(html: string): {
  headline?: string;
  description?: string;
  articleBody?: string;
  datePublished?: string;
  location?: string;
  startDate?: string;
  endDate?: string;
  price?: string;
  eventOfferUrl?: string;
  eventUrl?: string;
  eventSameAs?: string;
} {
  const out: {
    headline?: string;
    description?: string;
    articleBody?: string;
    datePublished?: string;
    location?: string;
    startDate?: string;
    endDate?: string;
    price?: string;
    eventOfferUrl?: string;
    eventUrl?: string;
    eventSameAs?: string;
  } = {};
  const scriptRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;

  const visit = (node: unknown, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 5) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj["@graph"])) {
      visit(obj["@graph"], depth + 1);
    }
    const nodeType = Array.isArray(obj["@type"])
      ? obj["@type"].map(String).join(" ")
      : String(obj["@type"] ?? "");
    const isEventNode = /\bEvent\b|Festival|Exhibition|TheaterEvent|MusicEvent|SportsEvent|SocialEvent|FoodEvent|SaleEvent|ChildrensEvent|ComedyEvent|EducationEvent/i.test(
      nodeType
    );

    if (!out.headline && typeof obj.headline === "string" && obj.headline.trim()) {
      out.headline = cleanTextFragment(obj.headline).slice(0, 240);
    } else if (!out.headline && typeof obj.name === "string" && obj.name.trim()) {
      if (/Article|NewsArticle|BlogPosting|Event|Product|Recipe/i.test(nodeType)) {
        out.headline = cleanTextFragment(obj.name).slice(0, 240);
      }
    }
    if (!out.description && typeof obj.description === "string" && obj.description.trim()) {
      out.description = cleanTextFragment(obj.description).slice(0, 800);
    }
    if (!out.articleBody && typeof obj.articleBody === "string" && obj.articleBody.trim()) {
      out.articleBody = cleanTextFragment(obj.articleBody).slice(0, 3000);
    }
    if (!out.datePublished && typeof obj.datePublished === "string" && obj.datePublished.trim()) {
      out.datePublished = obj.datePublished.trim();
    }
    if (!out.startDate && typeof obj.startDate === "string" && obj.startDate.trim()) {
      out.startDate = obj.startDate.trim();
    }
    if (!out.endDate && typeof obj.endDate === "string" && obj.endDate.trim()) {
      out.endDate = obj.endDate.trim();
    }
    if (isEventNode) {
      if (!out.eventUrl && typeof obj.url === "string" && /^https?:\/\//i.test(obj.url.trim())) {
        out.eventUrl = obj.url.trim();
      }
      if (!out.eventSameAs) {
        const sameAsList = Array.isArray(obj.sameAs) ? obj.sameAs : [obj.sameAs];
        for (const s of sameAsList) {
          if (typeof s === "string" && /^https?:\/\//i.test(s.trim())) {
            out.eventSameAs = s.trim();
            break;
          }
        }
      }
    }
    if (!out.location && obj.location && typeof obj.location === "object") {
      const rawLoc = Array.isArray(obj.location) ? obj.location[0] : obj.location;
      if (rawLoc && typeof rawLoc === "object") {
        const loc = rawLoc as Record<string, unknown>;
        const locName = typeof loc.name === "string" ? cleanTextFragment(loc.name) : "";
        const addr =
          typeof loc.address === "string"
            ? cleanTextFragment(loc.address)
            : loc.address && typeof loc.address === "object"
              ? [
                  (loc.address as Record<string, unknown>).streetAddress,
                  (loc.address as Record<string, unknown>).addressLocality,
                ]
                  .filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
                  .map(cleanTextFragment)
                  .join(", ")
              : "";
        const combinedLoc =
          locName && addr && !addr.toLowerCase().startsWith(locName.toLowerCase())
            ? `${locName}（${addr}）`
            : locName || addr;
        if (combinedLoc) out.location = combinedLoc.slice(0, 180);
      }
    }
    if (obj.offers && typeof obj.offers === "object") {
      const offers = Array.isArray(obj.offers)
        ? (obj.offers[0] as Record<string, unknown> | undefined)
        : (obj.offers as Record<string, unknown>);
      if (offers) {
        if (!out.price && (typeof offers.price === "string" || typeof offers.price === "number")) {
          const curr = typeof offers.priceCurrency === "string" ? offers.priceCurrency : "";
          out.price = `${curr ? `${curr} ` : ""}${offers.price}`.trim();
        }
        if (
          !out.eventOfferUrl &&
          typeof offers.url === "string" &&
          /^https?:\/\//i.test(offers.url.trim())
        ) {
          out.eventOfferUrl = offers.url.trim();
        }
      }
    }
  };

  while ((match = scriptRe.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      visit(parsed);
    } catch {
      // Ignore malformed JSON-LD script blocks
    }
  }
  return out;
}

const NON_OFFICIAL_EVENT_HOSTS = new Set([
  "activevancouver.ca",
  "vancity.me",
  "604now.com",
  "destinationvancouver.com",
  "calendar.google.com",
  "maps.google.com",
  "maps.app.goo.gl",
  "maps.apple.com",
  "waze.com",
  "outlook.live.com",
  "outlook.office.com",
  "calendar.yahoo.com",
  "addtoany.com",
  "sharethis.com",
  "wa.me",
  "api.whatsapp.com",
  "wordpress.org",
  "yoast.com",
  "fontawesome.com",
  "fonts.googleapis.com",
  "gravatar.com",
  "cloudflare.com",
  "w3.org",
  "schema.org",
  "policies.google.com",
  "play.google.com",
  "apps.apple.com",
]);

function normalizeExternalEventOfficialUrl(rawUrl: string | null | undefined, pageUrl: string): string | null {
  const resolved = resolveMaybeRelative(rawUrl, pageUrl);
  if (!resolved || !isSafePublicPreviewUrl(resolved)) return null;
  try {
    const target = new URL(resolved);
    const source = new URL(pageUrl);
    const targetHost = target.hostname.toLowerCase().replace(/^www\./, "");
    const sourceHost = source.hostname.toLowerCase().replace(/^www\./, "");
    if (!targetHost || targetHost === sourceHost || targetHost.endsWith(`.${sourceHost}`)) {
      return null;
    }
    if (NON_OFFICIAL_EVENT_HOSTS.has(targetHost)) return null;
    if (
      (targetHost === "google.com" || targetHost === "google.ca") &&
      /^\/(?:maps|calendar|search)/i.test(target.pathname)
    ) {
      return null;
    }
    if (
      /^(?:facebook\.com|fb\.com|twitter\.com|x\.com|linkedin\.com|pinterest\.com|reddit\.com|t\.me)$/.test(
        targetHost
      ) &&
      /\/(?:sharer|share|intent|dialog|pin|submit)/i.test(target.pathname)
    ) {
      return null;
    }
    if (/\.ics(?:$|\?)/i.test(target.pathname)) return null;
    return target.toString();
  } catch {
    return null;
  }
}

/**
 * Extracts the real official event / ticket URL from an event aggregator HTML page
 * (e.g. Active Vancouver's "Tickets" button, Vancity.me CTA links, 604 Now website links,
 * or JSON-LD Event offers.url / url) while ignoring calendar, Google Maps, and share links.
 */
export function extractEventOfficialUrlFromHtml(
  html: string,
  finalUrl: string,
  jsonLd?: ReturnType<typeof extractJsonLdSummary>
): string | null {
  const candidates: Array<{ url: string; score: number }> = [];
  const addCandidate = (raw: string | null | undefined, score: number) => {
    const clean = normalizeExternalEventOfficialUrl(raw, finalUrl);
    if (!clean) return;
    const existing = candidates.find((c) => c.url === clean);
    if (existing) {
      if (score > existing.score) existing.score = score;
    } else {
      candidates.push({ url: clean, score });
    }
  };

  if (jsonLd) {
    addCandidate(jsonLd.eventOfferUrl, 90);
    addCandidate(jsonLd.eventUrl, 80);
    addCandidate(jsonLd.eventSameAs, 55);
  }

  // Scan the page body excluding site-wide header/footer/nav chrome so sidebar CTA buttons are preserved
  const bodyHtml = html.match(/<body\b[\s\S]*?<\/body>/i)?.[0] ?? html;
  const contentWithoutChrome = bodyHtml
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<header\b[\s\S]*?<\/header>/gi, " ")
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, " ")
    .replace(/<nav\b[\s\S]*?<\/nav>/gi, " ");

  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let aMatch: RegExpExecArray | null;
  while ((aMatch = anchorRe.exec(contentWithoutChrome)) !== null) {
    const attrs = aMatch[1] ?? "";
    const innerHtml = aMatch[2] ?? "";

    const hrefMatch = attrs.match(/\bhref=(?:"([^"]+)"|'([^']+)')/i);
    const dataUrlMatch = attrs.match(/\bdata-button-url=(?:"([^"]+)"|'([^']+)')/i);
    const rawHref = hrefMatch?.[1] ?? hrefMatch?.[2] ?? dataUrlMatch?.[1] ?? dataUrlMatch?.[2] ?? "";
    if (!rawHref || /^(?:mailto:|tel:|javascript:|#)/i.test(rawHref.trim())) continue;

    const cleanUrl = normalizeExternalEventOfficialUrl(rawHref, finalUrl);
    if (!cleanUrl) continue;

    const classAttr = (attrs.match(/\bclass=(?:"([^"]+)"|'([^']+)')/i)?.[1] ??
      attrs.match(/\bclass=(?:"([^"]+)"|'([^']+)')/i)?.[2] ??
      "").toLowerCase();
    const convType = (attrs.match(/\bdata-conversion-type=(?:"([^"]+)"|'([^']+)')/i)?.[1] ??
      attrs.match(/\bdata-conversion-type=(?:"([^"]+)"|'([^']+)')/i)?.[2] ??
      "").toLowerCase();
    const ariaLabel = cleanTextFragment(
      attrs.match(/\baria-label=(?:"([^"]+)"|'([^']+)')/i)?.[1] ??
        attrs.match(/\baria-label=(?:"([^"]+)"|'([^']+)')/i)?.[2] ??
        ""
    );
    const linkText = cleanTextFragment(innerHtml);
    const combinedLabel = `${linkText} ${ariaLabel}`.trim();

    // Skip calendar, map, email-share, and generic site submission links
    if (
      /\b(?:calendar|share|address-link|map|social|newsletter|privacy|cookie)\b/i.test(classAttr) ||
      /\b(?:google calendar|add to calendar|ical|google maps|open in google maps|share via|add your event|submit an event)\b/i.test(
        combinedLabel
      )
    ) {
      continue;
    }

    let score = 0;

    if (/(?:event-tickets|ticket|event-website|official-website|register|booking)/i.test(convType)) {
      score += 120;
    }

    if (
      /\b(?:website-button|ticket-button|tickets-button|event-website|official-website|tribe-events-event-url|register-button|booking-button|buy-tickets|get-tickets|event-link)\b/i.test(
        classAttr
      )
    ) {
      score += 100;
    }

    if (
      /^(?:get\s+)?tickets?$/i.test(linkText) ||
      /^(?:buy\s+tickets?|book\s+(?:now|tickets?)|register(?:\s+now)?|rsvp|official\s+(?:website|site|page|link)|event\s+(?:website|site|page|link)|visit\s+(?:website|official\s+site)|view\s+(?:website|event|tickets?)|website|more\s+info(?:rmation)?|learn\s+more|購票|官方網站|活動官網|立即報名|報名)$/i.test(
        linkText
      )
    ) {
      score += 90;
    } else if (
      combinedLabel.length > 0 &&
      combinedLabel.length <= 45 &&
      /\b(?:tickets?|buy tickets|get tickets|register|rsvp|official website|event website|book now|visit website)\b/i.test(
        combinedLabel
      )
    ) {
      score += 65;
    } else if (/^(?:https?:\/\/|www\.)/i.test(linkText) && linkText.length <= 120) {
      // Explicit URL printed as anchor text (e.g. WordPress Tribe Events website row)
      score += 60;
    }

    if (score >= 55) {
      addCandidate(cleanUrl, score);
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].url;
}

const ANTI_BOT_TITLE_RE =
  /^(?:just a moment|attention required|access denied|robot check|are you a robot|verify you are human|security check|403 forbidden|pardon our interruption)/i;

/**
 * Extracts structured title, metadata, and clean readable article text from public HTML
 * for Gemini post generation. Rejects anti-bot / CAPTCHA pages cleanly.
 */
export function extractPageContentFromHtml(html: string, finalUrl: string): ExtractedPageContent {
  const preview = parseLinkPreviewHtml(html, finalUrl);
  const jsonLd = extractJsonLdSummary(html);

  const rawTitleTag =
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, " ").trim() ?? "";

  // Detect CAPTCHA / WAF / anti-bot interstitial pages without attempting bypass
  if (
    ANTI_BOT_TITLE_RE.test(rawTitleTag) ||
    ANTI_BOT_TITLE_RE.test(preview.title) ||
    /validateCaptcha|cf-challenge-running|challenge-platform|Type the characters you see|Please verify you are a human/i.test(
      html.slice(0, 16_000)
    )
  ) {
    throw new Error("該網站啟用了防爬蟲或人機驗證，無法自動讀取內容，請手動貼上重點文字或改用其他連結。");
  }

  // Prefer <article> or <main> container to avoid noisy navbars/sidebars
  const bodySlice =
    html.match(/<article\b[\s\S]*?<\/article>/i)?.[0] ??
    html.match(/<main\b[\s\S]*?<\/main>/i)?.[0] ??
    html.match(/<body\b[\s\S]*?<\/body>/i)?.[0] ??
    html;

  const strippedHtml = bodySlice
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ")
    .replace(/<nav\b[\s\S]*?<\/nav>/gi, " ")
    .replace(/<header\b[\s\S]*?<\/header>/gi, " ")
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, " ")
    .replace(/<aside\b[\s\S]*?<\/aside>/gi, " ")
    .replace(/<form\b[\s\S]*?<\/form>/gi, " ");

  const paragraphs: string[] = [];
  const seenParagraphs = new Set<string>();
  const noiseLineRe =
    /^(?:related:|you might also like|read more:|photo:|image:|credit:|advertisement|sign up for|subscribe to|follow us on|the post .+ appeared first on )/i;
  const blockRe = /<(?:p|h1|h2|h3|li|tr)\b[^>]*>([\s\S]*?)<\/(?:p|h1|h2|h3|li|tr)>/gi;
  let bMatch: RegExpExecArray | null;
  let totalChars = 0;

  while ((bMatch = blockRe.exec(strippedHtml)) !== null && totalChars < 4200) {
    const cleaned = cleanTextFragment(bMatch[1]);
    if (cleaned.length < 18) continue;
    if (noiseLineRe.test(cleaned)) continue;
    if (seenParagraphs.has(cleaned)) continue;
    seenParagraphs.add(cleaned);
    paragraphs.push(cleaned);
    totalChars += cleaned.length + 1;
  }

  const h1Match = strippedHtml.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const h1Text = h1Match?.[1] ? cleanTextFragment(h1Match[1]).slice(0, 220) : "";

  const title =
    (preview.title && preview.title !== preview.domain ? preview.title : "") ||
    jsonLd.headline ||
    h1Text ||
    preview.domain;

  const description = preview.description || jsonLd.description || null;

  // Derive structured event date/time/location from JSON-LD, <time datetime="...">, or explicit labeled lines
  const eventStartDate = jsonLd.startDate?.slice(0, 10) || null;
  const eventEndDate = jsonLd.endDate?.slice(0, 10) || eventStartDate;
  let eventTimeText = buildEventTimeTextFromIso(jsonLd.startDate, jsonLd.endDate);
  if (!eventTimeText) {
    const timeTagMatch = strippedHtml.match(/<time\b[^>]+datetime=["']([^"']+)["']/i);
    if (timeTagMatch?.[1]) {
      eventTimeText = formatEventTimestampToHm(timeTagMatch[1]);
    }
  }
  if (!eventTimeText) {
    const labeledTime = extractLabeledField(
      paragraphs,
      /^(?:time|hours|when|時間)\s*[:：]\s*(.+)$/i
    );
    if (labeledTime && /(?:\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|\d{1,2}:\d{2}|all\s*day|全天)/i.test(labeledTime)) {
      eventTimeText = labeledTime.slice(0, 80);
    }
  }
  const eventLocation =
    jsonLd.location ||
    extractLabeledField(
      paragraphs,
      /^(?:location|venue|where|address|地點)\s*[:：]\s*(.+)$/i
    ) ||
    null;

  const bodyParts: string[] = [];
  if (jsonLd.startDate) {
    bodyParts.push(
      `活動日期：${jsonLd.startDate}${jsonLd.endDate && jsonLd.endDate !== jsonLd.startDate ? ` 至 ${jsonLd.endDate}` : ""}`
    );
  }
  if (eventTimeText) bodyParts.push(`時間：${eventTimeText}`);
  if (eventLocation) bodyParts.push(`地點：${eventLocation}`);
  if (jsonLd.price) bodyParts.push(`價格：${jsonLd.price}`);
  if (description) bodyParts.push(description);
  if (jsonLd.articleBody && jsonLd.articleBody.length >= 260) {
    bodyParts.push(jsonLd.articleBody);
  } else if (paragraphs.length > 0) {
    bodyParts.push(paragraphs.join("\n"));
  } else if (jsonLd.articleBody) {
    bodyParts.push(jsonLd.articleBody);
  } else {
    const fallbackText = cleanTextFragment(strippedHtml).slice(0, 2600);
    if (fallbackText.length >= 40) {
      bodyParts.push(fallbackText);
    }
  }

  const bodyText = bodyParts.join("\n\n").slice(0, 4500).trim();
  const publishedAt =
    getMetaTagContent(html, [
      "article:published_time",
      "og:published_time",
      "publish-date",
      "pubdate",
      "date",
    ]) ||
    jsonLd.datePublished ||
    null;

  const eventOfficialUrl = extractEventOfficialUrlFromHtml(html, finalUrl, jsonLd);

  return {
    url: finalUrl,
    domain: preview.domain,
    siteName: preview.siteName,
    title,
    description,
    bodyText,
    publishedAt,
    imageUrl: preview.imageUrl,
    eventStartDate,
    eventEndDate,
    eventTimeText,
    eventLocation,
    eventOfficialUrl,
  };
}

const MAX_REDIRECT_HOPS = 4;

/**
 * Fetches a public HTTP(S) URL while manually validating every redirect hop
 * against SSRF rules so redirects can never reach localhost or private networks.
 */
async function fetchSafePublicUrl(
  rawUrl: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = new URL(rawUrl.trim()).toString();
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (!isSafePublicPreviewUrl(currentUrl)) {
      throw new Error("目標網址或轉址位址不在允許的公開網路範圍內");
    }
    const remainingMs = Math.max(1_500, deadline - Date.now());
    const resp = await fetch(currentUrl, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(remainingMs),
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get("location")?.trim();
      await resp.body?.cancel().catch(() => undefined);
      if (!location || hop === MAX_REDIRECT_HOPS) {
        return { response: resp, finalUrl: currentUrl };
      }
      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new Error("目標網址轉址格式無效");
      }
      if (!isSafePublicPreviewUrl(nextUrl)) {
        throw new Error("不支援存取重導向至內部或非公開網段的連結");
      }
      currentUrl = nextUrl;
      continue;
    }

    return { response: resp, finalUrl: currentUrl };
  }

  throw new Error("網頁轉址次數過多，無法讀取內容");
}

export async function fetchPageContentForGemini(
  rawUrl: string,
  timeoutMs = 12_000
): Promise<ExtractedPageContent> {
  if (!isSafePublicPreviewUrl(rawUrl)) {
    throw new Error("請輸入有效的公開網頁連結（https://...）");
  }

  const { response: resp, finalUrl } = await fetchSafePublicUrl(
    rawUrl,
    {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-CA,en;q=0.9,zh-TW;q=0.8",
    },
    timeoutMs
  );

  if (resp.status === 401 || resp.status === 403 || resp.status === 429) {
    throw new Error(
      `網站拒絕自動讀取（HTTP ${resp.status}，可能啟用了防爬蟲或需要登入），請手動輸入內容或改用其他連結。`
    );
  }
  if (!resp.ok) {
    throw new Error(`無法開啟此連結（HTTP ${resp.status}），請確認網址是否正確。`);
  }

  const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();

  if (contentType.includes("text/plain")) {
    const plain = (await readBoundedHtml(resp, 64 * 1024)).trim();
    const parsed = new URL(finalUrl);
    const domain = parsed.hostname.replace(/^www\./i, "");
    if (plain.length < 20) {
      throw new Error("此連結沒有足夠的文字內容可供 Gemini 撰寫。");
    }
    return {
      url: finalUrl,
      domain,
      siteName: domain,
      title: plain.split(/\r?\n/)[0].slice(0, 140) || domain,
      description: null,
      bodyText: plain.slice(0, 3500),
      publishedAt: null,
      imageUrl: null,
    };
  }

  if (!contentType.includes("text/html") && !contentType.includes("xhtml")) {
    throw new Error("此連結不是網頁文章格式（HTML），無法自動讀取內容。");
  }

  const html = await readBoundedHtml(resp, MAX_ARTICLE_HTML_BYTES);
  const extracted = extractPageContentFromHtml(html, finalUrl);

  if (extracted.bodyText.length < 30 && extracted.title === extracted.domain) {
    throw new Error(
      "此網頁需要瀏覽器動態載入或沒有可供擷取的正文內容，請改用手動輸入或貼上其他公開網頁連結。"
    );
  }

  return extracted;
}

async function readBoundedHtml(response: Response, maxBytes: number): Promise<string> {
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

export async function fetchLinkPreview(rawUrl: string): Promise<LinkPreviewData> {
  if (!isSafePublicPreviewUrl(rawUrl)) {
    throw new Error("不支援預覽此網址");
  }

  const fallbackParsed = new URL(rawUrl.trim());
  const fallbackDomain = fallbackParsed.hostname.replace(/^www\./i, "");

  try {
    const { response: resp, finalUrl } = await fetchSafePublicUrl(
      fallbackParsed.toString(),
      {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-CA,en;q=0.9,zh-TW;q=0.8",
      },
      8_000
    );

    const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();

    if (!resp.ok || (!contentType.includes("text/html") && !contentType.includes("xhtml"))) {
      return {
        url: finalUrl,
        domain: new URL(finalUrl).hostname.replace(/^www\./i, ""),
        title: new URL(finalUrl).hostname.replace(/^www\./i, ""),
        description: null,
        imageUrl: null,
        siteName: new URL(finalUrl).hostname.replace(/^www\./i, ""),
        faviconUrl: `${new URL(finalUrl).origin}/favicon.ico`,
      };
    }

    const html = await readBoundedHtml(resp, MAX_PREVIEW_HTML_BYTES);
    return parseLinkPreviewHtml(html, finalUrl);
  } catch {
    return {
      url: fallbackParsed.toString(),
      domain: fallbackDomain,
      title: fallbackDomain,
      description: null,
      imageUrl: null,
      siteName: fallbackDomain,
      faviconUrl: `${fallbackParsed.origin}/favicon.ico`,
    };
  }
}
