import type { FeedItem } from "../../shared/types";

export interface EventDedupeLike {
  id?: string;
  source_id?: string | null;
  source_name?: string | null;
  title: string;
  summary?: string | null;
  url?: string | null;
  image_url?: string | null;
  price_text?: string | null;
  metadata_json?: string | null;
  event_start_date?: string | null;
  event_end_date?: string | null;
  published_at?: string | null;
  fetched_at?: string | null;
}

const SOURCE_PRIORITY: Record<string, number> = {
  src_destination_vancouver: 40,
  src_604now_events: 30,
  src_do604_events: 25,
  src_active_vancouver_events: 20,
  src_vancity_events: 10,
};

const GENERIC_AGGREGATOR_HOSTS = new Set([
  "destinationvancouver.com",
  "604now.com",
  "do604.com",
  "vancity.me",
  "activevancouver.ca",
  "facebook.com",
  "fb.com",
  "instagram.com",
  "twitter.com",
  "x.com",
  "youtube.com",
  "youtu.be",
  "tiktok.com",
  "linkedin.com",
]);

const TICKETING_PLATFORM_HOSTS = new Set([
  "eventbrite.ca",
  "eventbrite.com",
  "ticketmaster.ca",
  "ticketmaster.com",
  "showpass.com",
  "universe.com",
  "tixr.com",
  "tickettailor.com",
  "zeffy.com",
  "luma.com",
  "lu.ma",
]);

const TITLE_STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "at",
  "in",
  "on",
  "of",
  "for",
  "and",
  "to",
  "by",
  "with",
  "from",
  "into",
  "presents",
  "presented",
  "present",
  "annual",
  "bc",
  "canada",
  "free",
]);

const CITY_OPTIONAL_WORDS = new Set(["vancouver", "metro", "greater"]);

function parseEventMetadata(rawJson: string | null | undefined): Record<string, unknown> {
  if (!rawJson) return {};
  try {
    const parsed = JSON.parse(rawJson);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function normalizeOfficialWebsiteKey(rawUrl: string | null | undefined): string | null {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (!host || GENERIC_AGGREGATOR_HOSTS.has(host)) return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, "").toLowerCase();
    // Ticketing sites share one domain across thousands of unrelated events, so require a non-root path
    if (TICKETING_PLATFORM_HOSTS.has(host) && (!cleanPath || cleanPath === "/")) {
      return null;
    }
    return cleanPath ? `${host}${cleanPath}` : host;
  } catch {
    return null;
  }
}

function getEffectiveDateRange(ev: EventDedupeLike): { start: string; end: string } | null {
  const fallback = (ev.published_at || ev.fetched_at || "").slice(0, 10);
  const start = (ev.event_start_date || fallback || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  const rawEnd = (ev.event_end_date || start).slice(0, 10);
  const end = /^\d{4}-\d{2}-\d{2}$/.test(rawEnd) && rawEnd >= start ? rawEnd : start;
  return { start, end };
}

export function doEventDatesOverlap(a: EventDedupeLike, b: EventDedupeLike): boolean {
  const rangeA = getEffectiveDateRange(a);
  const rangeB = getEffectiveDateRange(b);
  if (!rangeA || !rangeB) return false;
  return rangeA.start <= rangeB.end && rangeB.start <= rangeA.end;
}

function lightStemToken(token: string): string {
  if (token.length >= 5 && token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us")) {
    return token.slice(0, -1);
  }
  return token;
}

export function normalizeEventCoreTitle(rawTitle: string): string {
  return rawTitle
    .normalize("NFKC")
    .replace(/&amp;/gi, " and ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#8211;|&#8212;|&ndash;|&mdash;/gi, " ")
    .replace(/&#8217;|&#x2019;|&rsquo;/gi, "'")
    .replace(/\([^)]{1,50}\)/g, " ")
    .replace(/\[[^\]]{1,50}\]/g, " ")
    .replace(/\b20[2-3]\d\b/g, " ")
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeEventTitle(coreTitle: string): Set<string> {
  const rawTokens = coreTitle
    .split(" ")
    .map((t) => lightStemToken(t.trim()))
    .filter((t) => t.length >= 2 && !TITLE_STOP_WORDS.has(t));

  const withoutCity = rawTokens.filter((t) => !CITY_OPTIONAL_WORDS.has(t));
  const chosen = withoutCity.length >= 2 ? withoutCity : rawTokens;
  return new Set(chosen);
}

function extractNormalizedVenue(ev: EventDedupeLike, meta: Record<string, unknown>): string | null {
  const metaVenue = typeof meta.venue === "string" ? meta.venue.trim() : "";
  if (metaVenue) {
    const clean = normalizeEventCoreTitle(metaVenue);
    if (clean.length >= 4) return clean;
  }
  const summary = ev.summary ?? "";
  const match = summary.match(/^地點：([^\n（(]{3,80})/m);
  if (match?.[1]) {
    const clean = normalizeEventCoreTitle(match[1].split("·")[0] ?? match[1]);
    if (clean.length >= 4) return clean;
  }
  return null;
}

interface EventSignature {
  dateRange: { start: string; end: string } | null;
  websiteKey: string | null;
  coreTitle: string;
  compactTitle: string;
  tokens: Set<string>;
  venue: string | null;
  meta: Record<string, unknown>;
}

function buildEventSignature(ev: EventDedupeLike): EventSignature {
  const meta = parseEventMetadata(ev.metadata_json);
  const coreTitle = normalizeEventCoreTitle(ev.title || "");
  const compactTitle = coreTitle.replace(/\s+/g, "");
  return {
    dateRange: getEffectiveDateRange(ev),
    websiteKey: normalizeOfficialWebsiteKey(
      typeof meta.officialWebsite === "string" ? meta.officialWebsite : null
    ),
    coreTitle,
    compactTitle,
    tokens: tokenizeEventTitle(coreTitle),
    venue: extractNormalizedVenue(ev, meta),
    meta,
  };
}

function signaturesMatch(a: EventSignature, b: EventSignature): boolean {
  // Date overlap is strictly required so recurring weekly/monthly occurrences never merge
  if (!a.dateRange || !b.dateRange) return false;
  if (!(a.dateRange.start <= b.dateRange.end && b.dateRange.start <= a.dateRange.end)) {
    return false;
  }

  // Layer 1: Same normalized official website URL
  if (a.websiteKey && b.websiteKey && a.websiteKey === b.websiteKey) {
    return true;
  }

  // Layer 2: Exact normalized core title match (ignoring years, parenthetical subtitles, punctuation)
  if (a.compactTitle.length >= 4 && a.compactTitle === b.compactTitle) {
    return true;
  }

  // Layer 3: Token-level similarity & containment
  if (a.tokens.size === 0 || b.tokens.size === 0) return false;

  let intersection = 0;
  for (const tok of a.tokens) {
    if (b.tokens.has(tok)) intersection++;
  }
  if (intersection === 0) return false;

  const minSize = Math.min(a.tokens.size, b.tokens.size);
  const unionSize = a.tokens.size + b.tokens.size - intersection;
  const jaccard = intersection / unionSize;
  const containment = intersection / minSize;

  if (jaccard >= 0.65 && intersection >= 2) {
    return true;
  }

  // Short clean title fully contained inside a longer descriptive variant
  // e.g., "Lights at Lafarge" inside "Lights at Lafarge Holiday Light Festival"
  const shorterCompactLen = Math.min(a.compactTitle.length, b.compactTitle.length);
  if (minSize >= 2 && intersection >= 2 && containment === 1.0 && shorterCompactLen >= 8) {
    return true;
  }

  // Cross-source salient token matching (mirrors Feed cross-source clustering, gated on date overlap)
  if (intersection >= 3 && containment >= 0.5) {
    return true;
  }

  if (intersection >= 2 && jaccard >= 0.48) {
    return true;
  }

  // Same venue + solid title overlap (or distinctive non-venue shared keyword)
  if (
    a.venue &&
    b.venue &&
    (a.venue === b.venue || a.venue.includes(b.venue) || b.venue.includes(a.venue))
  ) {
    if (intersection >= 2 && jaccard >= 0.4) {
      return true;
    }
    const venueTokens = new Set(a.venue.split(" ").concat(b.venue.split(" ")));
    let hasDistinctiveNonVenueShared = false;
    for (const tok of a.tokens) {
      if (tok.length >= 5 && b.tokens.has(tok) && !venueTokens.has(tok)) {
        hasDistinctiveNonVenueShared = true;
        break;
      }
    }
    if (hasDistinctiveNonVenueShared) {
      return true;
    }
  }

  return false;
}

/**
 * Determines whether two event records represent the same real-world event across sources.
 */
export function areEventsDuplicate(a: EventDedupeLike, b: EventDedupeLike): boolean {
  return signaturesMatch(buildEventSignature(a), buildEventSignature(b));
}

function scoreEventQuality(ev: FeedItem, sig: EventSignature): number {
  let score = SOURCE_PRIORITY[ev.source_id] ?? 5;
  if (ev.image_url?.trim()) score += 10;
  if (sig.websiteKey) score += 10;
  const summary = ev.summary ?? "";
  const hasTime =
    (typeof sig.meta.timeText === "string" && Boolean(sig.meta.timeText.trim())) ||
    /^時間：/m.test(summary) ||
    /（[^）]*(?:am|pm|\d{1,2}:\d{2})[^）]*）/i.test(summary);
  if (hasTime) score += 8;
  if (sig.venue || /^地點：/m.test(summary)) score += 8;
  score += Math.min(10, Math.floor(summary.trim().length / 40));
  return score;
}

function extractHeaderValue(summary: string, prefix: string): string | null {
  const re = new RegExp(`^${prefix}：(.+)$`, "m");
  const match = summary.match(re);
  return match?.[1]?.trim() || null;
}

function extractTimeHint(ev: FeedItem, meta: Record<string, unknown>): string | null {
  if (typeof meta.timeText === "string" && meta.timeText.trim()) {
    return meta.timeText.trim();
  }
  const summary = ev.summary ?? "";
  const timeLine = extractHeaderValue(summary, "時間");
  if (timeLine) return timeLine;
  const inlineMatch = summary.match(/^活動日期：[^\n]*（([^）]*(?:am|pm|\d{1,2}:\d{2})[^）]*)）/im);
  if (inlineMatch?.[1]) return inlineMatch[1].trim();
  return null;
}

function extractLocationHint(ev: FeedItem, meta: Record<string, unknown>): string | null {
  const summary = ev.summary ?? "";
  const locLine = extractHeaderValue(summary, "地點");
  if (locLine) return locLine;
  const venue = typeof meta.venue === "string" ? meta.venue.trim() : "";
  const address = typeof meta.address === "string" ? meta.address.trim() : "";
  const city = typeof meta.city === "string" ? meta.city.trim() : "";
  const combined = [venue, address || city].filter(Boolean).join(" · ");
  return combined || null;
}

function insertHeaderLineInOrder(
  summary: string,
  label: "時間" | "地點",
  value: string
): string {
  const newLine = `${label}：${value}`;
  const clean = summary.trim();
  if (!clean) return newLine;

  const lines = clean.split(/\r?\n/);
  let insertIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (label === "時間") {
      if (t.startsWith("活動日期：")) {
        insertIdx = i + 1;
        break;
      }
    } else {
      if (t.startsWith("活動日期：") || t.startsWith("時間：")) {
        insertIdx = i + 1;
      }
    }
  }
  lines.splice(insertIdx, 0, newLine);
  return lines.join("\n");
}

function mergeEventCluster(items: Array<{ item: FeedItem; sig: EventSignature }>): FeedItem {
  if (items.length === 1) {
    return items[0].item;
  }

  const ranked = [...items].sort(
    (a, b) => scoreEventQuality(b.item, b.sig) - scoreEventQuality(a.item, a.sig)
  );
  const primary = ranked[0].item;
  const primaryMeta: Record<string, unknown> = { ...ranked[0].sig.meta };
  let mergedSummary = (primary.summary ?? "").trim();
  let mergedImageUrl = primary.image_url;
  let mergedStart = primary.event_start_date;
  let mergedEnd = primary.event_end_date;
  let mergedPriceText = primary.price_text;

  let primaryHasTime = Boolean(extractTimeHint(primary, primaryMeta));
  let primaryHasLocation = Boolean(extractLocationHint(primary, primaryMeta));
  let primaryHasWebsite = Boolean(
    typeof primaryMeta.officialWebsite === "string" && primaryMeta.officialWebsite.trim()
  );

  const mergedIds: string[] = [primary.id];
  const mergedSources: string[] = [];
  const mergedItems: FeedItem[] = [];
  const seenSources = new Set<string>(primary.source_name ? [primary.source_name] : []);
  const seenSourceIds = new Set<string>([primary.source_id]);

  for (let i = 1; i < ranked.length; i++) {
    const sibling = ranked[i].item;
    const siblingMeta = ranked[i].sig.meta;
    mergedIds.push(sibling.id);
    if (sibling.source_name && !seenSources.has(sibling.source_name)) {
      seenSources.add(sibling.source_name);
      mergedSources.push(sibling.source_name);
    }
    if (!seenSourceIds.has(sibling.source_id)) {
      seenSourceIds.add(sibling.source_id);
      mergedItems.push({
        ...sibling,
        merged_ids: undefined,
        merged_sources: undefined,
        merged_items: undefined,
      });
    }

    if (!mergedImageUrl && sibling.image_url) {
      mergedImageUrl = sibling.image_url;
    }

    if (
      !primaryHasWebsite &&
      typeof siblingMeta.officialWebsite === "string" &&
      siblingMeta.officialWebsite.trim()
    ) {
      primaryMeta.officialWebsite = siblingMeta.officialWebsite.trim();
      primaryHasWebsite = true;
    }

    if (!primaryHasTime) {
      const siblingTime = extractTimeHint(sibling, siblingMeta);
      if (siblingTime) {
        primaryMeta.timeText = siblingTime;
        mergedSummary = insertHeaderLineInOrder(mergedSummary, "時間", siblingTime);
        primaryHasTime = true;
      }
    }

    if (!primaryHasLocation) {
      const siblingLoc = extractLocationHint(sibling, siblingMeta);
      if (siblingLoc) {
        if (typeof siblingMeta.venue === "string" && siblingMeta.venue.trim()) {
          primaryMeta.venue = siblingMeta.venue.trim();
        }
        if (typeof siblingMeta.address === "string" && siblingMeta.address.trim()) {
          primaryMeta.address = siblingMeta.address.trim();
        }
        mergedSummary = insertHeaderLineInOrder(mergedSummary, "地點", siblingLoc);
        primaryHasLocation = true;
      }
    }

    // If primary only had a single-day date while a sibling specifies the full multi-day span covering it
    if (
      mergedStart &&
      (!mergedEnd || mergedEnd === mergedStart) &&
      sibling.event_start_date &&
      sibling.event_end_date &&
      sibling.event_end_date > sibling.event_start_date &&
      sibling.event_start_date <= mergedStart &&
      sibling.event_end_date >= mergedStart
    ) {
      mergedStart = sibling.event_start_date;
      mergedEnd = sibling.event_end_date;
      mergedPriceText = `${mergedStart} 至 ${mergedEnd}`;
    }
  }

  return {
    ...primary,
    image_url: mergedImageUrl,
    summary: mergedSummary,
    event_start_date: mergedStart,
    event_end_date: mergedEnd,
    price_text: mergedPriceText,
    metadata_json: JSON.stringify(primaryMeta),
    merged_ids: mergedIds,
    merged_sources: mergedSources,
    merged_items: mergedItems.length > 0 ? mergedItems : undefined,
  };
}

/**
 * Deduplicates and merges duplicate events across multiple sources while optionally filtering out
 * any event matching an already-deleted or already-published cross-source tombstone.
 */
export function dedupeAndMergeEvents(
  events: FeedItem[],
  tombstones: EventDedupeLike[] = [],
  options?: { clusterEnabled?: boolean }
): FeedItem[] {
  if (events.length === 0) return [];

  const tombstoneSigs = tombstones.map((t) => buildEventSignature(t));
  const surviving: Array<{ item: FeedItem; sig: EventSignature }> = [];

  for (const item of events) {
    const sig = buildEventSignature(item);
    if (tombstoneSigs.some((tSig) => signaturesMatch(sig, tSig))) {
      continue;
    }
    surviving.push({ item, sig });
  }

  if (options?.clusterEnabled === false || surviving.length <= 1) {
    return surviving.map((s) => s.item);
  }

  // Union-Find clustering so transitive matches (A ~ B, B ~ C) merge into one clean entry
  const n = surviving.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (x: number, y: number) => {
    const rx = find(x);
    const ry = find(y);
    if (rx !== ry) parent[ry] = rx;
  };

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (signaturesMatch(surviving[i].sig, surviving[j].sig)) {
        union(i, j);
      }
    }
  }

  const groups = new Map<number, Array<{ item: FeedItem; sig: EventSignature }>>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = groups.get(root);
    if (list) list.push(surviving[i]);
    else groups.set(root, [surviving[i]]);
  }

  const merged: FeedItem[] = [];
  for (const group of groups.values()) {
    merged.push(mergeEventCluster(group));
  }

  return merged;
}

/**
 * Given a target event item and candidate event rows from D1, returns all candidate rows
 * representing the same event across sources (including the target itself if present).
 */
export function findCrossSourceDuplicateEvents<T extends EventDedupeLike>(
  target: EventDedupeLike,
  candidates: T[]
): T[] {
  const targetSig = buildEventSignature(target);
  return candidates.filter((cand) => {
    if (target.id && cand.id && target.id === cand.id) return true;
    return signaturesMatch(targetSig, buildEventSignature(cand));
  });
}
