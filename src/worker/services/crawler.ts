import type { DataSource, SourceConfig } from "../../shared/types";
import { writeLog } from "../lib/logger";
import { getAllSettings } from "../lib/settings";
import type { WorkerEnv } from "../types";
import { type CrawledItemCandidate, fetchAmazonDeals } from "./amazon";
import { computeDedupeKeys } from "./dedupe";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MAX_RESPONSE_BYTES = 512 * 1024; // 512 KB cap protects Workers 128MB RAM & 10ms CPU

/**
 * Streams a fetch Response up to `maxBytes` so large pages never exhaust Worker memory.
 */
async function readBoundedText(response: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<string> {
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

function extractFirstImageUrl(block: string): string | null {
  const mediaMatch =
    block.match(/<media:(?:content|thumbnail)[^>]+url=["']([^"']+)["']/i) ??
    block.match(/<enclosure[^>]+type=["']image\/[^"']+["'][^>]+url=["']([^"']+)["']/i) ??
    block.match(/<enclosure[^>]+url=["']([^"']+\.(?:jpg|jpeg|png|webp)[^"']*)["']/i) ??
    block.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
  return mediaMatch?.[1] ? decodeHtmlEntities(mediaMatch[1]) : null;
}

function parseDateSafe(raw: string): string | null {
  if (!raw) return null;
  const cleaned = stripHtmlTags(raw);
  const ts = Date.parse(cleaned);
  return Number.isFinite(ts) ? new Date(ts).toISOString() : null;
}

function resolveUrl(href: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(decodeHtmlEntities(href.trim()), baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

export function parseRssOrAtomXml(
  xml: string,
  baseUrl: string,
  maxItems = 20
): CrawledItemCandidate[] {
  const candidates: CrawledItemCandidate[] = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi);
  const entryMatches = !itemMatches ? xml.match(/<entry\b[\s\S]*?<\/entry>/gi) : null;
  const blocks = itemMatches ?? entryMatches ?? [];

  for (const block of blocks) {
    if (candidates.length >= maxItems) break;

    const rawTitle = extractTagContent(block, ["title"]);
    const title = stripHtmlTags(rawTitle);
    if (!title) continue;

    // RSS <link>text</link> or Atom <link href="..." />
    let rawLink = extractTagContent(block, ["link"]);
    if (!rawLink) {
      const atomLink =
        block.match(/<link[^>]+rel=["']alternate["'][^>]+href=["']([^"']+)["']/i) ??
        block.match(/<link[^>]+href=["']([^"']+)["']/i);
      rawLink = atomLink?.[1] ?? "";
    }
    const url = resolveUrl(stripHtmlTags(rawLink), baseUrl);
    if (!url) continue;

    const rawSummary =
      extractTagContent(block, ["description", "summary", "content:encoded", "content"]) || "";
    const summary = stripHtmlTags(rawSummary).slice(0, 600);
    const guid = stripHtmlTags(extractTagContent(block, ["guid", "id"])) || null;
    const author =
      stripHtmlTags(extractTagContent(block, ["dc:creator", "author", "creator"])) || null;
    const publishedAt = parseDateSafe(
      extractTagContent(block, ["pubDate", "published", "updated", "dc:date"])
    );
    const imageUrl = extractFirstImageUrl(block) ?? extractFirstImageUrl(rawSummary);

    candidates.push({
      externalId: guid,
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

  // Site-specific smart heuristics + generic anchor extractor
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
      // RedFlagDeals hot deals thread links
      matched =
        /topictitle|topic_title|thread_title/i.test(attrs) ||
        /forums\.redflagdeals\.com\/[a-z0-9-]+-\d{6,}\/?$/i.test(url);
    } else if (lowerUrl.includes("vancouver.ca")) {
      // City of Vancouver news releases
      matched =
        /vancouver\.ca\/news-calendar\/(?!news\.aspx|default\.aspx)[a-z0-9-]+\.aspx/i.test(url) ||
        /vancouver\.ca\/news-calendar\/\d{4}\//i.test(url);
    } else if (lowerUrl.includes("translink.ca")) {
      matched = /translink\.ca\/news\/20\d\d\//i.test(url) || /buzzer\.translink\.ca\/20\d\d\//i.test(url);
    } else {
      // Generic article link heuristic: meaningful path depth + title length
      try {
        const parsed = new URL(url);
        const baseHost = new URL(baseUrl).hostname;
        const isSameDomain = parsed.hostname === baseHost || parsed.hostname.endsWith(`.${baseHost}`);
        const segments = parsed.pathname.split("/").filter(Boolean);
        const isBoilerplate = /^(login|signup|register|privacy|terms|contact|about|tag|category|author|page)$/i.test(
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
      externalId: null,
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
  config: SourceConfig
): Promise<CrawledItemCandidate[]> {
  const response = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept:
        type === "rss"
          ? "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8"
          : "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-CA,en;q=0.9,zh-TW;q=0.8",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(12_000),
  });

  if (!response.ok) {
    if (response.status === 403) {
      throw new Error(
        `HTTP 403 Forbidden（目標網站啟用防爬蟲防火牆 WAF 阻擋自動化抓取，建議改用其他開放 RSS 來源）`
      );
    }
    throw new Error(`HTTP ${response.status} ${response.statusText || ""}`.trim());
  }

  const bodyText = await readBoundedText(response);
  const maxItems = Math.max(1, Math.min(30, Number(config.maxItems ?? 15)));

  // Auto-detect XML feed even if user marked it html, or parse HTML
  const looksLikeFeed =
    type === "rss" || /<(?:rss|feed|rdf:RDF)\b/i.test(bodyText.slice(0, 1000));

  if (looksLikeFeed) {
    const rssItems = parseRssOrAtomXml(bodyText, url, maxItems);
    if (rssItems.length > 0) return rssItems;
  }

  return parseHtmlListings(bodyText, url, config);
}

export async function testSourceFetch(
  db: D1Database,
  env: WorkerEnv,
  params: {
    type: "rss" | "html" | "amazon";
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
    if (params.type === "amazon") {
      const items = await fetchAmazonDeals(db, env, config);
      return { ok: true, usedUrl: "https://creatorsapi.amazon/catalog/v1/searchItems", count: items.length, sample: items.slice(0, 5) };
    }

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

    // Try fallback URL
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
  error?: string;
}

export async function crawlSingleSource(
  db: D1Database,
  env: WorkerEnv,
  source: DataSource
): Promise<CrawlSourceResult> {
  let config: SourceConfig = {};
  try {
    config = JSON.parse(source.config_json || "{}") as SourceConfig;
  } catch {
    config = {};
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const nextFetchIso = new Date(
    now.getTime() + source.frequency_minutes * 60 * 1000
  ).toISOString();

  try {
    let candidates: CrawledItemCandidate[] = [];

    if (source.type === "amazon") {
      candidates = await fetchAmazonDeals(db, env, config);
    } else {
      try {
        candidates = await fetchUrlCandidates(source.url, source.type, config);
      } catch (primaryErr) {
        if (source.fallback_url) {
          candidates = await fetchUrlCandidates(source.fallback_url, "html", config);
        } else {
          throw primaryErr;
        }
      }
      if (candidates.length === 0 && source.fallback_url) {
        candidates = await fetchUrlCandidates(source.fallback_url, "html", config);
      }
    }

    // Deduplicate within batch and compute SHA-256 keys
    const prepared: Array<{
      candidate: CrawledItemCandidate;
      canonicalUrl: string;
      dedupeHash: string;
      titleFingerprint: string;
    }> = [];
    const batchHashes = new Set<string>();
    const batchTitles = new Set<string>();

    for (const candidate of candidates) {
      const keys = await computeDedupeKeys(
        candidate.url,
        candidate.title,
        candidate.externalId
      );
      if (batchHashes.has(keys.dedupeHash) || batchTitles.has(keys.titleFingerprint)) {
        continue;
      }
      batchHashes.add(keys.dedupeHash);
      batchTitles.add(keys.titleFingerprint);
      prepared.push({ candidate, ...keys });
    }

    // Check existing hashes + title fingerprints in D1 (including soft-deleted tombstones!)
    const existingHashes = new Set<string>();
    const existingTitleFps = new Set<string>();

    if (prepared.length > 0) {
      const hashPlaceholders = prepared.map(() => "?").join(",");
      const titlePlaceholders = prepared.map(() => "?").join(",");
      const { results: existingRows } = await db
        .prepare(
          `SELECT dedupe_hash, title_fingerprint FROM feed_items
           WHERE dedupe_hash IN (${hashPlaceholders})
              OR title_fingerprint IN (${titlePlaceholders})`
        )
        .bind(
          ...prepared.map((p) => p.dedupeHash),
          ...prepared.map((p) => p.titleFingerprint)
        )
        .all<{ dedupe_hash: string; title_fingerprint: string }>();

      for (const row of existingRows) {
        existingHashes.add(row.dedupe_hash);
        existingTitleFps.add(row.title_fingerprint);
      }
    }

    const toInsert = prepared.filter(
      (p) => !existingHashes.has(p.dedupeHash) && !existingTitleFps.has(p.titleFingerprint)
    );

    if (toInsert.length > 0) {
      const insertStmt = db.prepare(
        `INSERT OR IGNORE INTO feed_items (
          id, source_id, channel_id, external_id, dedupe_hash, title_fingerprint,
          title, summary, url, affiliate_url, image_url, author, price_text,
          metadata_json, published_at, fetched_at, status, is_deleted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', 0)`
      );

      await db.batch(
        toInsert.map((entry) =>
          insertStmt.bind(
            `item_${crypto.randomUUID()}`,
            source.id,
            source.channel_id,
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
            nowIso
          )
        )
      );
    }

    await db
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
      .bind(nowIso, nextFetchIso, toInsert.length, toInsert.length, nowIso, source.id)
      .run();

    const skippedDuplicates = candidates.length - toInsert.length;

    await writeLog(
      db,
      "success",
      "crawler",
      `抓取「${source.name}」完成：新增 ${toInsert.length} 則（過濾重複 ${skippedDuplicates} 則）`,
      {
        sourceId: source.id,
        type: source.type,
        fetchedCount: candidates.length,
        insertedCount: toInsert.length,
        skippedDuplicates,
      }
    );

    return {
      sourceId: source.id,
      sourceName: source.name,
      ok: true,
      fetchedCount: candidates.length,
      insertedCount: toInsert.length,
      skippedDuplicates,
    };
  } catch (err) {
    const errMessage = err instanceof Error ? err.message : String(err);
    await db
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
      .bind(nowIso, nextFetchIso, errMessage.slice(0, 500), nowIso, source.id)
      .run();

    await writeLog(db, "error", "crawler", `抓取「${source.name}」失敗：${errMessage}`, {
      sourceId: source.id,
      url: source.url,
      type: source.type,
    });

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
 * Runs scheduled crawl for due sources only, strictly capped by `max_sources_per_cron`
 * to stay comfortably inside Cloudflare Workers Free Tier limits (50 subrequests & 10ms CPU).
 */
export async function runScheduledCrawl(
  db: D1Database,
  env: WorkerEnv,
  options?: { ignoreSchedule?: boolean; maxBatch?: number }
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
    10,
    Math.max(1, options?.maxBatch ?? settings.max_sources_per_cron ?? 6)
  );
  const nowIso = new Date().toISOString();

  const query = options?.ignoreSchedule
    ? `SELECT * FROM data_sources WHERE enabled = 1 ORDER BY COALESCE(last_fetched_at, '') ASC LIMIT ?`
    : `SELECT * FROM data_sources
       WHERE enabled = 1 AND (next_fetch_at IS NULL OR next_fetch_at <= ?)
       ORDER BY COALESCE(next_fetch_at, '') ASC
       LIMIT ?`;

  const stmt = options?.ignoreSchedule
    ? db.prepare(query).bind(maxBatch)
    : db.prepare(query).bind(nowIso, maxBatch);

  const { results: dueSources } = await stmt.all<DataSource>();

  if (dueSources.length === 0) {
    return { skipped: false, results: [] };
  }

  const results: CrawlSourceResult[] = [];
  for (const source of dueSources) {
    const res = await crawlSingleSource(db, env, source);
    results.push(res);
  }

  return { skipped: false, results };
}
