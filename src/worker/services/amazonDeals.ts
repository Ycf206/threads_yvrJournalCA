import type {
  AmazonDeal,
  AmazonDealFeedKey,
  AmazonPublishHistoryItem,
  AmazonPublishSourceType,
} from "../../shared/types";
import { writeLog } from "../lib/logger";
import { upsertSettingsBatch } from "../lib/settings";
import { getVancouverDateString } from "../lib/time";
import type { WorkerEnv } from "../types";
import {
  buildCreatorsPriceSummary,
  extractAmazonAsinFromInput,
  getAmazonCreatorsItemsBatch,
  isCreatorsItemOutOfStock,
} from "./amazonCreators";
import { decodeHtmlEntities } from "./crawler";

export interface AmazonDealFeedConfig {
  key: AmazonDealFeedKey;
  label: string;
  url: string;
  /** Per-feed automatic refresh interval in minutes (manual sync refreshes all 3 feeds). */
  syncIntervalMinutes: number;
  /** system_settings key tracking this feed's last successful sync timestamp. */
  syncSettingKey: string;
  /**
   * When true, strictly keeps only items whose <pubDate> falls on today's Vancouver date.
   * When false (used for CamelCamelCamel's `t=daily` chart whose pubDate reflects when the drop began),
   * keeps all items currently listed on today's daily chart and clears yesterday's rows on date rollover.
   */
  strictTodayPubDate: boolean;
}

export const AMAZON_DEAL_FEEDS: readonly AmazonDealFeedConfig[] = [
  {
    key: "popular",
    label: "熱門商品",
    url: "https://ca.camelcamelcamel.com/popular.xml?deal=0",
    syncIntervalMinutes: 60,
    syncSettingKey: "amazon_deals_sync_at_popular",
    strictTodayPubDate: true,
  },
  {
    key: "recent",
    label: "即時降價",
    url: "https://ca.camelcamelcamel.com/top_drops/feed?t=recent",
    syncIntervalMinutes: 10,
    syncSettingKey: "amazon_deals_sync_at_recent",
    strictTodayPubDate: true,
  },
  {
    key: "daily",
    label: "每日降價",
    url: "https://ca.camelcamelcamel.com/top_drops/feed?t=daily",
    syncIntervalMinutes: 360,
    syncSettingKey: "amazon_deals_sync_at_daily",
    strictTodayPubDate: false,
  },
];

export const AMAZON_DEALS_SYNC_INTERVAL_MS = 10 * 60 * 1000; // Fastest feed cadence (recent = 10 min)
const FEED_DUE_GRACE_MS = 60 * 1000; // 60s grace so aligned 10-min Cron ticks never miss due feeds

export function isAmazonFeedDue(
  lastSyncedAt: string | null | undefined,
  intervalMinutes: number,
  nowMs: number = Date.now()
): boolean {
  if (!lastSyncedAt) return true;
  const parsed = Date.parse(lastSyncedAt);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed + FEED_DUE_GRACE_MS >= intervalMinutes * 60_000;
}
const CAMEL_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function extractXmlTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = block.match(re);
  if (!match) return "";
  return match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1").trim();
}

function stripTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function parseCamelPubDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Normalize North American timezone abbreviations so V8 & Workers Date.parse always resolve accurately
  const normalized = trimmed
    .replace(/\bPST\b/i, "-0800")
    .replace(/\bPDT\b/i, "-0700")
    .replace(/\bEST\b/i, "-0500")
    .replace(/\bEDT\b/i, "-0400")
    .replace(/\bUTC\b/i, "+0000")
    .replace(/\bGMT\b/i, "+0000");
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function extractAsinFromCamelUrl(url: string): string | null {
  const match = url.match(/\/product\/([A-Z0-9]{10})(?:[/?#]|$)/i);
  return match?.[1] ? match[1].toUpperCase() : null;
}

function parseDollarNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) && val > 0 ? val : null;
}

export interface ParsedCamelDeal {
  feedKey: AmazonDealFeedKey;
  guid: string;
  asin: string | null;
  title: string;
  priceSummary: string;
  discountPct: number | null;
  currentPrice: string | null;
  originalPrice: string | null;
  dealBadge: string | null;
  camelUrl: string;
  amazonUrl: string | null;
  pubDate: string;
  pubDateVancouver: string;
}

/**
 * Parses a CamelCamelCamel CA RSS 2.0 feed (`popular.xml?deal=0`, `top_drops/feed?t=recent`, `t=daily`).
 * - Extracts clean product title, ASIN, direct Amazon.ca URL, current/original prices, and discount %.
 * - Applies today-only pubDate filtering when `strictTodayPubDate` is true.
 * - Always returns items sorted newest -> oldest (`pubDate` DESC).
 */
export function parseCamelRssXml(
  xml: string,
  feedKey: AmazonDealFeedKey,
  options?: { todayDate?: string; strictTodayPubDate?: boolean; maxItems?: number }
): ParsedCamelDeal[] {
  const todayDate = options?.todayDate ?? getVancouverDateString();
  const strictToday =
    options?.strictTodayPubDate ??
    (AMAZON_DEAL_FEEDS.find((f) => f.key === feedKey)?.strictTodayPubDate ?? true);
  const maxItems = Math.max(1, Math.min(100, options?.maxItems ?? 50));

  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const parsed: ParsedCamelDeal[] = [];
  const seenGuids = new Set<string>();

  for (const block of itemMatches) {
    const rawTitle = decodeHtmlEntities(extractXmlTag(block, "title")).replace(/\s+/g, " ").trim();
    const link = decodeHtmlEntities(extractXmlTag(block, "link")).trim();
    const rawDesc = decodeHtmlEntities(extractXmlTag(block, "description"));
    const rawPubDate = extractXmlTag(block, "pubDate");
    const rawGuid = extractXmlTag(block, "guid").trim();

    if (!rawTitle || !link) continue;

    const pubDateIso = parseCamelPubDate(rawPubDate);
    if (!pubDateIso) continue;
    const pubDateVancouver = getVancouverDateString(new Date(pubDateIso));

    if (strictToday && pubDateVancouver !== todayDate) {
      continue;
    }

    const asin = extractAsinFromCamelUrl(link);
    const amazonUrl = asin ? `https://www.amazon.ca/dp/${asin}` : null;
    const guid = rawGuid || asin || link;
    if (seenGuids.has(guid)) continue;
    seenGuids.add(guid);

    let title = rawTitle;
    let discountPct: number | null = null;
    let currentPrice: string | null = null;
    let originalPrice: string | null = null;
    let dealBadge: string | null = null;
    let priceSummary = "";

    // Top Drops format: "Product Name - down 24.72% ($130.99) to $399.00 from $529.99"
    const dropMatch = rawTitle.match(
      /^(.+?)\s*-\s*down\s+([\d.]+)%\s*\(\$([\d,.]+)\)\s*to\s*\$([\d,.]+)\s*from\s*\$([\d,.]+)\s*$/i
    );
    if (dropMatch) {
      title = dropMatch[1].trim();
      const pctNum = Number.parseFloat(dropMatch[2]);
      discountPct = Number.isFinite(pctNum) ? Math.round(pctNum * 10) / 10 : null;
      const savedDollar = `$${dropMatch[3]}`;
      currentPrice = `$${dropMatch[4]}`;
      originalPrice = `$${dropMatch[5]}`;
      priceSummary = `現價 ${currentPrice}（原價 ${originalPrice}，減 ${dropMatch[2]}% / 省 ${savedDollar}）`;
    } else {
      // Popular Products description format:
      // "Current Price: $89.94 - Best Price / List Price: $136.89 / Avg. Price: $122.22"
      const descText = stripTags(rawDesc);
      const curMatch = descText.match(
        /Current Price:\s*(\$[\d,.]+)(?:\s*-\s*(Best Price|Good Deal))?/i
      );
      const listMatch = descText.match(/List Price:\s*(\$[\d,.]+)/i);
      const avgMatch = descText.match(/Avg\.?\s*Price:\s*(\$[\d,.]+)/i);

      if (curMatch?.[1]) {
        currentPrice = curMatch[1];
      }
      if (curMatch?.[2]) {
        dealBadge = curMatch[2];
      }

      const curNum = parseDollarNumber(currentPrice);
      const listNum = parseDollarNumber(listMatch?.[1]);
      const avgNum = parseDollarNumber(avgMatch?.[1]);

      if (listNum && (!curNum || listNum > curNum)) {
        originalPrice = listMatch![1];
      } else if (avgNum && (!curNum || avgNum > curNum)) {
        originalPrice = avgMatch![1];
      }

      const origNum = parseDollarNumber(originalPrice);
      if (curNum && origNum && origNum > curNum) {
        const pct = ((origNum - curNum) / origNum) * 100;
        if (pct >= 1 && pct < 99) {
          discountPct = Math.round(pct * 10) / 10;
        }
      }

      const summaryBits: string[] = [];
      if (currentPrice) {
        summaryBits.push(`現價 ${currentPrice}${dealBadge ? ` (${dealBadge})` : ""}`);
      }
      if (listNum && listMatch?.[1]) {
        summaryBits.push(`定價 ${listMatch[1]}`);
      }
      if (avgNum && avgMatch?.[1]) {
        summaryBits.push(`歷史均價 ${avgMatch[1]}`);
      }
      if (discountPct && discountPct > 0) {
        summaryBits.push(`約省 ${discountPct}%`);
      }
      priceSummary = summaryBits.join("｜");
    }

    parsed.push({
      feedKey,
      guid,
      asin,
      title: title.slice(0, 500),
      priceSummary: priceSummary.slice(0, 300),
      discountPct,
      currentPrice,
      originalPrice,
      dealBadge,
      camelUrl: link,
      amazonUrl,
      pubDate: pubDateIso,
      pubDateVancouver,
    });
  }

  // Fixed newest -> oldest order
  parsed.sort((a, b) => Date.parse(b.pubDate) - Date.parse(a.pubDate));
  return parsed.slice(0, maxItems);
}

export interface AmazonDealsSyncResult {
  todayDate: string;
  syncedAt: string;
  prunedExpired: number;
  skippedDisabled?: boolean;
  enrichedCount?: number;
  creatorsFallback?: boolean;
  feeds: Record<
    AmazonDealFeedKey,
    {
      ok: boolean;
      fetched: number;
      inserted: number;
      skipped?: boolean;
      error?: string;
    }
  >;
}

export const AMAZON_TOMBSTONE_RETENTION_DAYS = 7;

export function getAmazonTombstoneCutoffDate(now: Date = new Date()): string {
  const today = getVancouverDateString(now);
  const [y, m, d] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - AMAZON_TOMBSTONE_RETENTION_DAYS, 12, 0, 0))
    .toISOString()
    .slice(0, 10);
}

/**
 * Syncs due CamelCamelCamel CA RSS feeds into `amazon_deals`:
 * - Per-feed smart cadence: `recent` every 10m, `popular` every 1h, `daily` every 6h
 *   (all 3 feeds sync immediately on manual refresh or Vancouver midnight rollover).
 * - Respects `amazon_camel_enabled` (paused when false — still cleans up expired rows without calling CamelCamelCamel).
 * - Purges previous-day un-published/un-deleted rows (`fetched_date < today`), while retaining
 *   `is_deleted = 1` / `status = 'published'` tombstones for 7 days so multi-day `daily` chart
 *   items that were already published or deleted never reappear the next day.
 * - Best-effort batch enrichment via Amazon Creators API (Scheme B) when enabled & healthy;
 *   automatically skips and falls back cleanly to CamelCamelCamel RSS whenever API is ineligible or cooling down.
 */
export async function syncAmazonDeals(
  db: D1Database,
  options?: { env?: WorkerEnv; now?: Date; manual?: boolean }
): Promise<AmazonDealsSyncResult> {
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const todayDate = getVancouverDateString(now);
  const tombstoneCutoffDate = getAmazonTombstoneCutoffDate(now);

  // 1. Read per-feed sync state, prune previous days' ACTIVE deals, and only purge tombstones > 7 days old
  const [metaBatch, pruneActiveRes, pruneTombRes] = await db.batch([
    db.prepare(
      `SELECT key, value FROM system_settings
       WHERE key IN (
         'amazon_camel_enabled',
         'amazon_deals_last_sync_date',
         'amazon_deals_last_synced_at',
         'amazon_deals_sync_at_popular',
         'amazon_deals_sync_at_recent',
         'amazon_deals_sync_at_daily'
       )`
    ),
    db
      .prepare(
        `DELETE FROM amazon_deals
         WHERE is_deleted = 0
           AND status != 'published'
           AND (
             fetched_date < ?
             OR (feed_key IN ('popular', 'recent') AND pub_date_vancouver < ?)
           )`
      )
      .bind(todayDate, todayDate),
    db
      .prepare(
        `DELETE FROM amazon_deals
         WHERE (is_deleted = 1 OR status = 'published')
           AND fetched_date < ?`
      )
      .bind(tombstoneCutoffDate),
  ]);

  const metaMap = new Map(
    ((metaBatch.results as unknown as Array<{ key: string; value: string }>) ?? []).map((r) => [
      r.key,
      r.value,
    ])
  );
  const camelEnabled = (metaMap.get("amazon_camel_enabled") ?? "false") === "true";
  const lastSyncDate = metaMap.get("amazon_deals_last_sync_date") ?? null;
  const isNewDay = lastSyncDate !== todayDate;
  const prunedExpired =
    Number(pruneActiveRes.meta?.changes ?? 0) + Number(pruneTombRes.meta?.changes ?? 0);

  const feedSummary: AmazonDealsSyncResult["feeds"] = {
    popular: { ok: true, fetched: 0, inserted: 0, skipped: true },
    recent: { ok: true, fetched: 0, inserted: 0, skipped: true },
    daily: { ok: true, fetched: 0, inserted: 0, skipped: true },
  };

  if (!camelEnabled) {
    return {
      todayDate,
      syncedAt: metaMap.get("amazon_deals_last_synced_at") ?? nowIso,
      prunedExpired,
      skippedDisabled: true,
      feeds: feedSummary,
    };
  }

  const dueFeeds = AMAZON_DEAL_FEEDS.filter(
    (feed) =>
      Boolean(options?.manual) ||
      isNewDay ||
      isAmazonFeedDue(metaMap.get(feed.syncSettingKey), feed.syncIntervalMinutes, nowMs)
  );

  if (dueFeeds.length === 0) {
    return {
      todayDate,
      syncedAt: metaMap.get("amazon_deals_last_synced_at") ?? nowIso,
      prunedExpired,
      feeds: feedSummary,
    };
  }

  // 2. Fetch only due CamelCamelCamel RSS feeds in parallel (1-3 subrequests)
  const settled = await Promise.all(
    dueFeeds.map(async (feed) => {
      try {
        const resp = await fetch(feed.url, {
          headers: {
            "User-Agent": CAMEL_USER_AGENT,
            Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
            "Accept-Language": "en-CA,en;q=0.9",
            "Cache-Control": "no-cache",
            Pragma: "no-cache",
          },
          cf: { cacheTtl: 0, cacheEverything: false },
          signal: AbortSignal.timeout(10_000),
        } as RequestInit);

        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const xml = await resp.text();
        const items = parseCamelRssXml(xml, feed.key, {
          todayDate,
          strictTodayPubDate: feed.strictTodayPubDate,
          maxItems: 50,
        });
        return { feed, ok: true as const, items };
      } catch (err) {
        return {
          feed,
          ok: false as const,
          items: [] as ParsedCamelDeal[],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })
  );

  // 3. Check existing today keys AND 7-day deleted/published tombstones (by ASIN & GUID) so items
  // published/deleted yesterday (especially on Camel's multi-day `daily` chart) never reappear!
  const existingKeys = new Set<string>();
  const hiddenAsins = new Set<string>();
  const hiddenFeedGuids = new Set<string>();
  const { results: existingRows } = await db
    .prepare(
      `SELECT feed_key, guid, asin, is_deleted, status, fetched_date
       FROM amazon_deals
       WHERE fetched_date = ?
          OR ((is_deleted = 1 OR status = 'published') AND fetched_date >= ?)`
    )
    .bind(todayDate, tombstoneCutoffDate)
    .all<{
      feed_key: string;
      guid: string;
      asin: string | null;
      is_deleted: number;
      status: string;
      fetched_date: string;
    }>();

  for (const row of existingRows) {
    const composite = `${row.feed_key}|${row.guid}`;
    if (row.fetched_date === todayDate) {
      existingKeys.add(composite);
    }
    if (row.is_deleted === 1 || row.status === "published") {
      hiddenFeedGuids.add(composite);
      if (row.asin) {
        hiddenAsins.add(row.asin.toUpperCase());
      }
    }
  }

  // Note: Never overwrite Creators-API-enriched full title or prices with truncated Camel RSS values,
  // and never resurrect is_deleted = 1 or status = 'published' rows!
  const upsertStmt = db.prepare(
    `INSERT INTO amazon_deals (
      id, feed_key, guid, asin, title, price_summary, discount_pct,
      current_price, original_price, deal_badge, camel_url, amazon_url,
      pub_date, pub_date_vancouver, fetched_date, fetched_at, status, is_deleted
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)
    ON CONFLICT(feed_key, guid) DO UPDATE SET
      title = CASE
        WHEN amazon_deals.api_enriched_at IS NOT NULL AND amazon_deals.title != ''
        THEN amazon_deals.title
        ELSE excluded.title
      END,
      price_summary = CASE
        WHEN amazon_deals.api_enriched_at IS NOT NULL AND amazon_deals.price_summary != ''
        THEN amazon_deals.price_summary
        ELSE excluded.price_summary
      END,
      discount_pct = CASE
        WHEN amazon_deals.api_enriched_at IS NOT NULL AND amazon_deals.discount_pct IS NOT NULL
        THEN amazon_deals.discount_pct
        ELSE excluded.discount_pct
      END,
      current_price = CASE
        WHEN amazon_deals.api_enriched_at IS NOT NULL AND amazon_deals.current_price IS NOT NULL
        THEN amazon_deals.current_price
        ELSE excluded.current_price
      END,
      original_price = CASE
        WHEN amazon_deals.api_enriched_at IS NOT NULL AND amazon_deals.original_price IS NOT NULL
        THEN amazon_deals.original_price
        ELSE excluded.original_price
      END,
      deal_badge = CASE
        WHEN amazon_deals.api_enriched_at IS NOT NULL AND amazon_deals.deal_badge IS NOT NULL
        THEN amazon_deals.deal_badge
        ELSE excluded.deal_badge
      END,
      camel_url = excluded.camel_url,
      amazon_url = COALESCE(excluded.amazon_url, amazon_deals.amazon_url),
      pub_date = excluded.pub_date,
      pub_date_vancouver = excluded.pub_date_vancouver,
      fetched_date = CASE
        WHEN amazon_deals.is_deleted = 1 OR amazon_deals.status = 'published'
        THEN amazon_deals.fetched_date
        ELSE excluded.fetched_date
      END,
      fetched_at = excluded.fetched_at,
      is_deleted = CASE
        WHEN amazon_deals.is_deleted = 1 OR excluded.is_deleted = 1 THEN 1
        ELSE 0
      END`
  );

  const writeStmts: D1PreparedStatement[] = [];
  const settingUpdates: Array<[string, string]> = [
    ["amazon_deals_last_synced_at", nowIso],
    ["amazon_deals_last_sync_date", todayDate],
  ];
  let totalInserted = 0;

  for (const res of settled) {
    const k = res.feed.key;
    if (!res.ok) {
      feedSummary[k] = { ok: false, fetched: 0, inserted: 0, skipped: false, error: res.error };
      continue;
    }

    settingUpdates.push([res.feed.syncSettingKey, nowIso]);
    let insertedForFeed = 0;
    for (const item of res.items) {
      const compositeKey = `${item.feedKey}|${item.guid}`;
      const isNew = !existingKeys.has(compositeKey);
      const alreadyHidden =
        hiddenFeedGuids.has(compositeKey) ||
        Boolean(item.asin && hiddenAsins.has(item.asin.toUpperCase()));
      if (isNew && !alreadyHidden) {
        insertedForFeed++;
        totalInserted++;
      }
      // If a previous-day tombstone already hides this (feed_key, guid), skip rewriting it completely
      if (hiddenFeedGuids.has(compositeKey)) {
        continue;
      }
      writeStmts.push(
        upsertStmt.bind(
          `amz_${item.feedKey}_${item.guid.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32)}`,
          item.feedKey,
          item.guid,
          item.asin,
          item.title,
          item.priceSummary,
          item.discountPct,
          item.currentPrice,
          item.originalPrice,
          item.dealBadge,
          item.camelUrl,
          item.amazonUrl,
          item.pubDate,
          item.pubDateVancouver,
          todayDate,
          nowIso,
          alreadyHidden ? 1 : 0
        )
      );
    }

    feedSummary[k] = {
      ok: true,
      fetched: res.items.length,
      inserted: insertedForFeed,
      skipped: false,
    };
  }

  for (let i = 0; i < writeStmts.length; i += 40) {
    await db.batch(writeStmts.slice(i, i + 40));
  }

  await upsertSettingsBatch(db, settingUpdates);

  // Best-effort Scheme B enrichment: fetch thumbnails, live prices, stock, features & affiliate URLs
  // in batches of 10 ASINs. Completely isolated so CamelCamelCamel RSS sync NEVER fails if API is unavailable.
  let enrichedCount = 0;
  let creatorsFallback = false;
  if (options?.env) {
    try {
      const enrichRes = await enrichPendingAmazonDealsWithCreatorsApi(db, options.env, {
        todayDate,
        now,
        maxBatches: options.manual ? 3 : 2,
      });
      enrichedCount = enrichRes.enrichedCount;
      creatorsFallback = enrichRes.degraded;
    } catch (err) {
      creatorsFallback = true;
      console.error(
        JSON.stringify({
          message: "amazon creators enrichment skipped due to unexpected error",
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  const errors = Object.entries(feedSummary)
    .filter(([, v]) => !v.ok)
    .map(([k, v]) => `${k}: ${v.error}`);

  if (options?.manual || totalInserted > 0 || enrichedCount > 0 || errors.length > 0) {
    const syncedLabels = dueFeeds.map((f) => `${f.label} ${feedSummary[f.key].fetched}`).join("、");
    const enrichNote = enrichedCount > 0 ? `，API 補齊 ${enrichedCount} 筆` : "";
    await writeLog(
      db,
      errors.length > 0 ? "warn" : "success",
      "amazon",
      `Amazon Deals RSS 同步完成（${todayDate}）：新增 ${totalInserted} 項（${syncedLabels}）${enrichNote}${
        errors.length > 0 ? `；異常：${errors.join(" / ")}` : ""
      }`,
      {
        manual: Boolean(options?.manual),
        todayDate,
        prunedExpired,
        enrichedCount,
        creatorsFallback,
        dueFeeds: dueFeeds.map((f) => f.key),
        feeds: feedSummary,
      }
    );
  }

  return {
    todayDate,
    syncedAt: nowIso,
    prunedExpired,
    enrichedCount,
    creatorsFallback,
    feeds: feedSummary,
  };
}

export async function enrichPendingAmazonDealsWithCreatorsApi(
  db: D1Database,
  env: WorkerEnv,
  options?: { todayDate?: string; now?: Date; maxBatches?: number; interBatchDelayMs?: number }
): Promise<{ enrichedCount: number; queriedCount: number; degraded: boolean }> {
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const todayDate = options?.todayDate ?? getVancouverDateString(now);
  const maxBatches = Math.max(1, Math.min(3, options?.maxBatches ?? 2));
  const limitAsins = maxBatches * 10;

  const { results } = await db
    .prepare(
      `SELECT DISTINCT UPPER(asin) AS asin
       FROM amazon_deals
       WHERE fetched_date = ?
         AND is_deleted = 0
         AND status != 'published'
         AND asin IS NOT NULL
         AND TRIM(asin) != ''
         AND api_enriched_at IS NULL
       ORDER BY pub_date DESC
       LIMIT ?`
    )
    .bind(todayDate, limitAsins)
    .all<{ asin: string }>();

  const pendingAsins = (results ?? [])
    .map((r) => r.asin?.trim().toUpperCase())
    .filter((a): a is string => Boolean(a));

  if (pendingAsins.length === 0) {
    return { enrichedCount: 0, queriedCount: 0, degraded: false };
  }

  const batchRes = await getAmazonCreatorsItemsBatch(env, db, pendingAsins, {
    maxBatches,
    interBatchDelayMs: options?.interBatchDelayMs,
    now,
  });

  if (batchRes.queriedAsins.length === 0) {
    return { enrichedCount: 0, queriedCount: 0, degraded: batchRes.degraded };
  }

  const updateEnrichedStmt = db.prepare(
    `UPDATE amazon_deals
     SET title = CASE WHEN ? != '' AND UPPER(?) != UPPER(asin) THEN ? ELSE title END,
         image_url = COALESCE(?, image_url),
         brand = COALESCE(?, brand),
         availability = ?,
         is_out_of_stock = ?,
         merchant_name = COALESCE(?, merchant_name),
         features_json = COALESCE(?, features_json),
         affiliate_url = COALESCE(?, affiliate_url),
         current_price = COALESCE(?, current_price),
         original_price = COALESCE(?, original_price),
         discount_pct = COALESCE(?, discount_pct),
         deal_badge = COALESCE(?, deal_badge),
         price_summary = CASE WHEN ? != '' THEN ? ELSE price_summary END,
         api_enriched_at = ?
     WHERE fetched_date = ? AND UPPER(asin) = ?`
  );

  const markCheckedStmt = db.prepare(
    `UPDATE amazon_deals
     SET api_enriched_at = ?
     WHERE fetched_date = ? AND UPPER(asin) = ? AND api_enriched_at IS NULL`
  );

  const stmts: D1PreparedStatement[] = [];
  let enrichedCount = 0;

  for (const asin of batchRes.queriedAsins) {
    const item = batchRes.itemsByAsin.get(asin);
    if (item) {
      enrichedCount++;
      const outOfStock = isCreatorsItemOutOfStock(item) ? 1 : 0;
      const liveSummary = buildCreatorsPriceSummary(item);
      const featuresJson = item.features.length > 0 ? JSON.stringify(item.features) : null;
      const discountPct =
        typeof item.savingsPercent === "number" && item.savingsPercent > 0
          ? item.savingsPercent
          : null;
      const officialTitle = (item.title ?? "").trim().slice(0, 500);

      stmts.push(
        updateEnrichedStmt.bind(
          officialTitle,
          officialTitle,
          officialTitle,
          item.imageUrl,
          item.brand,
          item.availability,
          outOfStock,
          item.merchantName,
          featuresJson,
          item.detailPageUrl,
          item.priceDisplay,
          item.savingBasisDisplay,
          discountPct,
          item.dealBadge,
          liveSummary,
          liveSummary,
          nowIso,
          todayDate,
          asin
        )
      );
    } else {
      stmts.push(markCheckedStmt.bind(nowIso, todayDate, asin));
    }
  }

  for (let i = 0; i < stmts.length; i += 30) {
    await db.batch(stmts.slice(i, i + 30));
  }

  return {
    enrichedCount,
    queriedCount: batchRes.queriedAsins.length,
    degraded: batchRes.degraded,
  };
}

export function getAmazonDealDedupeKey(
  deal: Pick<AmazonDeal, "asin" | "amazon_url" | "camel_url" | "title">
): string {
  const asin = deal.asin?.trim().toUpperCase();
  if (asin) return `asin:${asin}`;

  const fromUrl =
    extractAsinFromCamelUrl(deal.camel_url || "") ||
    (deal.amazon_url?.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?#]|$)/i)?.[1]?.toUpperCase() ??
      null);
  if (fromUrl) return `asin:${fromUrl}`;

  const normalizedTitle = (deal.title || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .trim();
  return normalizedTitle
    ? `title:${normalizedTitle}`
    : `url:${(deal.camel_url || "").trim().toLowerCase()}`;
}

/**
 * Deduplicates overlapping products between `recent` (即時降價) and `daily` (每日降價),
 * keeping overlapping items ONLY in `daily` (每日降價) and removing duplicates from `recent`.
 */
export function deduplicateRecentAgainstDaily(
  recent: AmazonDeal[],
  daily: AmazonDeal[]
): { recent: AmazonDeal[]; daily: AmazonDeal[] } {
  const dailyKeys = new Set<string>();
  const dedupedDaily: AmazonDeal[] = [];
  for (const deal of daily) {
    const key = getAmazonDealDedupeKey(deal);
    if (dailyKeys.has(key)) continue;
    dailyKeys.add(key);
    dedupedDaily.push(deal);
  }

  const recentKeys = new Set<string>();
  const dedupedRecent: AmazonDeal[] = [];
  for (const deal of recent) {
    const key = getAmazonDealDedupeKey(deal);
    if (dailyKeys.has(key) || recentKeys.has(key)) continue;
    recentKeys.add(key);
    dedupedRecent.push(deal);
  }

  return { recent: dedupedRecent, daily: dedupedDaily };
}

export async function listTodayAmazonDeals(
  db: D1Database,
  options?: { now?: Date; search?: string }
): Promise<{
  popular: AmazonDeal[];
  recent: AmazonDeal[];
  daily: AmazonDeal[];
  todayDate: string;
}> {
  const todayDate = getVancouverDateString(options?.now ?? new Date());
  const search = options?.search?.trim() ?? "";

  const where: string[] = [
    "is_deleted = 0",
    "status != 'published'",
    "fetched_date = ?",
    "(feed_key = 'daily' OR pub_date_vancouver = ?)",
  ];
  const params: unknown[] = [todayDate, todayDate];

  if (search) {
    where.push("(title LIKE ? OR price_summary LIKE ? OR COALESCE(asin, '') LIKE ?)");
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const { results } = await db
    .prepare(
      `SELECT *
       FROM amazon_deals
       WHERE ${where.join(" AND ")}
       ORDER BY pub_date DESC, fetched_at DESC
       LIMIT 180`
    )
    .bind(...params)
    .all<AmazonDeal>();

  const popular: AmazonDeal[] = [];
  const rawRecent: AmazonDeal[] = [];
  const rawDaily: AmazonDeal[] = [];

  for (const row of results) {
    if (row.feed_key === "popular") popular.push(row);
    else if (row.feed_key === "recent") rawRecent.push(row);
    else if (row.feed_key === "daily") rawDaily.push(row);
  }

  const { recent, daily } = deduplicateRecentAgainstDaily(rawRecent, rawDaily);
  return { popular, recent, daily, todayDate };
}

export async function pruneExpiredAmazonPublishHistory(
  db: D1Database,
  retentionDays: number,
  now: Date = new Date()
): Promise<number> {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return 0;
  }
  const cutoffIso = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const res = await db
    .prepare(`DELETE FROM amazon_publish_history WHERE published_at < ?`)
    .bind(cutoffIso)
    .run();
  return Number(res.meta?.changes ?? 0);
}

export async function listAmazonPublishHistory(
  db: D1Database,
  options?: {
    search?: string;
    sourceType?: "" | AmazonPublishSourceType;
    sortBy?: "newest" | "oldest" | "title_asc" | "title_desc" | "source";
    limit?: number;
    offset?: number;
  }
): Promise<{ items: AmazonPublishHistoryItem[]; total: number }> {
  const search = options?.search?.trim() ?? "";
  const sourceType = options?.sourceType ?? "";
  const limit = Math.max(1, Math.min(100, Math.round(options?.limit ?? 50)));
  const offset = Math.max(0, Math.round(options?.offset ?? 0));

  const orderBySql = (() => {
    switch (options?.sortBy) {
      case "oldest":
        return "published_at ASC, created_at ASC";
      case "title_asc":
        return "LOWER(product_title) ASC, published_at DESC";
      case "title_desc":
        return "LOWER(product_title) DESC, published_at DESC";
      case "source":
        return "source_type ASC, published_at DESC";
      case "newest":
      default:
        return "published_at DESC, created_at DESC";
    }
  })();

  const where: string[] = [];
  const params: unknown[] = [];

  if (sourceType === "camel" || sourceType === "search" || sourceType === "manual") {
    where.push("source_type = ?");
    params.push(sourceType);
  }
  if (search) {
    where.push("(product_title LIKE ? OR COALESCE(asin, '') LIKE ? OR COALESCE(product_url, '') LIKE ?)");
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const [rowsRes, countRes] = await Promise.all([
    db
      .prepare(
        `SELECT *
         FROM amazon_publish_history
         ${whereSql}
         ORDER BY ${orderBySql}
         LIMIT ? OFFSET ?`
      )
      .bind(...params, limit, offset)
      .all<AmazonPublishHistoryItem>(),
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM amazon_publish_history ${whereSql}`)
      .bind(...params)
      .first<{ cnt: number }>(),
  ]);

  return {
    items: rowsRes.results ?? [],
    total: Number(countRes?.cnt ?? 0),
  };
}

export async function getAmazonPublishCountsByAsin(
  db: D1Database,
  options?: { retentionDays?: number; now?: Date }
): Promise<{
  counts: Record<string, number>;
  lastPublishedAt: Record<string, string>;
}> {
  const retentionDays = options?.retentionDays ?? 0;
  const now = options?.now ?? new Date();
  let rows: Array<{ asin: string | null; product_url: string | null; published_at: string }> = [];

  try {
    if (Number.isFinite(retentionDays) && retentionDays > 0) {
      const cutoffIso = new Date(
        now.getTime() - retentionDays * 24 * 60 * 60 * 1000
      ).toISOString();
      const res = await db
        .prepare(
          `SELECT asin, product_url, published_at
           FROM amazon_publish_history
           WHERE published_at >= ?
           ORDER BY published_at DESC`
        )
        .bind(cutoffIso)
        .all<{ asin: string | null; product_url: string | null; published_at: string }>();
      rows = res.results ?? [];
    } else {
      const res = await db
        .prepare(
          `SELECT asin, product_url, published_at
           FROM amazon_publish_history
           ORDER BY published_at DESC`
        )
        .all<{ asin: string | null; product_url: string | null; published_at: string }>();
      rows = res.results ?? [];
    }
  } catch {
    return { counts: {}, lastPublishedAt: {} };
  }

  const counts: Record<string, number> = {};
  const lastPublishedAt: Record<string, string> = {};
  for (const row of rows) {
    const rawAsin = row.asin?.trim() || "";
    const asin =
      (rawAsin ? extractAmazonAsinFromInput(rawAsin) : null) ||
      (row.product_url ? extractAmazonAsinFromInput(row.product_url) : null);
    if (!asin) continue;
    counts[asin] = (counts[asin] ?? 0) + 1;
    if (!lastPublishedAt[asin] && row.published_at) {
      lastPublishedAt[asin] = row.published_at;
    }
  }

  return { counts, lastPublishedAt };
}

