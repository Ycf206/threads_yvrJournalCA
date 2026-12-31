import type {
  AmazonCamelDealItem,
  AmazonCamelDealsResponse,
  AmazonCreatorsItemSummary,
} from "../../shared/types";
import type { WorkerEnv } from "../types";
import { writeLog } from "../lib/logger";
import { upsertSetting } from "../lib/settings";
import { getVancouverDateString } from "../lib/time";
import {
  applyAmazonPartnerTagToUrl,
  getAmazonCreatorsItemsBatch,
  isCreatorsItemOutOfStock,
  retagCreatorsItem,
} from "./amazonCreators";
import { getAmazonPublishCountsByAsin } from "./productHistory";
import { decodeHtmlEntities } from "./crawler";

export const CAMEL_RECENT_SOURCE_NAME = "CamelCamelCamel 即時降價";
export const CAMEL_RECENT_PAGE_URL = "https://ca.camelcamelcamel.com/top_drops?t=recent";
export const CAMEL_RECENT_RSS_URL = "https://ca.camelcamelcamel.com/top_drops/feed?t=recent";

const CAMEL_USER_AGENT = "Mozilla/5.0 (compatible; YVRJournalBot/1.0)";
const CAMEL_SYNC_SETTING_KEY = "amazon_camel_last_synced_at";
const CAMEL_SYNC_FRESHNESS_MS = 9 * 60 * 1000; // Matches 10-min cron with 1-min grace
const CAMEL_MANUAL_COOLDOWN_MS = 15 * 1000; // Anti-spam cooldown for manual refresh
const CAMEL_FETCH_TIMEOUT_MS = 12_000;

interface CamelDealDbRow {
  id: string;
  asin: string;
  guid: string;
  title: string;
  raw_title: string;
  price_summary: string;
  discount_pct: number | null;
  savings_amount: number | null;
  current_price: number | null;
  original_price: number | null;
  current_price_display: string | null;
  original_price_display: string | null;
  savings_display: string | null;
  camel_url: string;
  amazon_url: string;
  image_url: string | null;
  brand: string | null;
  deal_badge: string | null;
  features_json: string | null;
  creators_json: string | null;
  is_out_of_stock: number;
  pub_date: string;
  fetched_date: string;
  fetched_at: string;
  enriched_at: string | null;
}

interface ParsedCamelRecentItem {
  asin: string;
  guid: string;
  title: string;
  rawTitle: string;
  priceSummary: string;
  discountPct: number | null;
  savingsAmount: number | null;
  currentPrice: number | null;
  originalPrice: number | null;
  currentPriceDisplay: string | null;
  originalPriceDisplay: string | null;
  savingsDisplay: string | null;
  camelUrl: string;
  amazonUrl: string;
  pubDate: string;
  pubDateVancouver: string;
}

let tableEnsured = false;

async function ensureCamelDealsTable(db: D1Database): Promise<void> {
  if (tableEnsured) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS amazon_camel_deals (
        id TEXT PRIMARY KEY,
        asin TEXT NOT NULL,
        guid TEXT NOT NULL,
        title TEXT NOT NULL,
        raw_title TEXT NOT NULL,
        price_summary TEXT NOT NULL DEFAULT '',
        discount_pct REAL,
        savings_amount REAL,
        current_price REAL,
        original_price REAL,
        current_price_display TEXT,
        original_price_display TEXT,
        savings_display TEXT,
        camel_url TEXT NOT NULL,
        amazon_url TEXT NOT NULL,
        image_url TEXT,
        brand TEXT,
        deal_badge TEXT,
        features_json TEXT,
        creators_json TEXT,
        is_out_of_stock INTEGER NOT NULL DEFAULT 0,
        pub_date TEXT NOT NULL,
        fetched_date TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        enriched_at TEXT
      )`
    ),
    db.prepare(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_amazon_camel_deals_day_asin
       ON amazon_camel_deals (fetched_date, asin)`
    ),
    db.prepare(
      `CREATE INDEX IF NOT EXISTS idx_amazon_camel_deals_date_pub
       ON amazon_camel_deals (fetched_date, pub_date DESC)`
    ),
  ]);
  tableEnsured = true;
}

function extractXmlTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = block.match(re);
  if (!match) return "";
  return match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1").trim();
}

export function parseCamelPubDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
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

function extractAsinFromCamelUrl(url: string): string | null {
  const match = url.match(/\/product\/([A-Z0-9]{10})(?:[/?#]|$)/i);
  return match?.[1] ? match[1].toUpperCase() : null;
}

function parseDollarNum(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * Parses CamelCamelCamel CA `top_drops/feed?t=recent` XML and strictly keeps ONLY items
 * whose Vancouver calendar date (`America/Vancouver`) matches `todayDate`.
 */
export function parseCamelRecentRssXml(
  xml: string,
  todayDate: string,
  partnerTag?: string | null
): ParsedCamelRecentItem[] {
  const itemBlocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const parsed: ParsedCamelRecentItem[] = [];
  const seenAsins = new Set<string>();

  for (const block of itemBlocks) {
    const rawTitle = decodeHtmlEntities(extractXmlTag(block, "title")).replace(/\s+/g, " ").trim();
    const link = decodeHtmlEntities(extractXmlTag(block, "link")).trim();
    const rawPubDate = extractXmlTag(block, "pubDate");
    const rawGuid = extractXmlTag(block, "guid").trim();

    if (!rawTitle || !link) continue;

    const pubDateIso = parseCamelPubDate(rawPubDate);
    if (!pubDateIso) continue;
    const pubDateVancouver = getVancouverDateString(new Date(pubDateIso));
    // Strict today-only policy: drop any previous-day entries immediately
    if (pubDateVancouver !== todayDate) continue;

    const asin = extractAsinFromCamelUrl(link);
    if (!asin || seenAsins.has(asin)) continue;
    seenAsins.add(asin);

    let title = rawTitle;
    let discountPct: number | null = null;
    let savingsAmount: number | null = null;
    let currentPrice: number | null = null;
    let originalPrice: number | null = null;
    let currentPriceDisplay: string | null = null;
    let originalPriceDisplay: string | null = null;
    let savingsDisplay: string | null = null;
    let priceSummary = "";

    // Standard Camel Top Drops format:
    // "Product Name - down 24.72% ($130.99) to $399.00 from $529.99"
    const dropMatch = rawTitle.match(
      /^(.+?)\s*-\s*down\s+([\d.]+)%\s*\(\$([\d,.]+)\)\s*to\s*\$([\d,.]+)\s*from\s*\$([\d,.]+)\s*$/i
    );
    if (dropMatch) {
      title = dropMatch[1].trim();
      const pctNum = Number.parseFloat(dropMatch[2]);
      discountPct = Number.isFinite(pctNum) ? Math.round(pctNum * 10) / 10 : null;
      savingsDisplay = `$${dropMatch[3]}`;
      currentPriceDisplay = `$${dropMatch[4]}`;
      originalPriceDisplay = `$${dropMatch[5]}`;
      savingsAmount = parseDollarNum(dropMatch[3]);
      currentPrice = parseDollarNum(dropMatch[4]);
      originalPrice = parseDollarNum(dropMatch[5]);
      priceSummary = `現價 ${currentPriceDisplay}（原價 ${originalPriceDisplay}，減 ${Math.round(pctNum)}% / 省 ${savingsDisplay}）`;
    }

    const amazonUrl =
      applyAmazonPartnerTagToUrl(null, asin, partnerTag) ?? `https://www.amazon.ca/dp/${asin}`;

    parsed.push({
      asin,
      guid: rawGuid || asin,
      title: title.slice(0, 500),
      rawTitle: rawTitle.slice(0, 500),
      priceSummary: priceSummary.slice(0, 300),
      discountPct,
      savingsAmount,
      currentPrice,
      originalPrice,
      currentPriceDisplay,
      originalPriceDisplay,
      savingsDisplay,
      camelUrl: link,
      amazonUrl,
      pubDate: pubDateIso,
      pubDateVancouver,
    });
  }

  parsed.sort((a, b) => Date.parse(b.pubDate) - Date.parse(a.pubDate));
  return parsed;
}

/**
 * Permanently deletes all CamelCamelCamel deals from previous Vancouver calendar days.
 */
export async function prunePastDayCamelDeals(
  db: D1Database,
  todayDate: string = getVancouverDateString()
): Promise<number> {
  try {
    await ensureCamelDealsTable(db);
    const res = await db
      .prepare(`DELETE FROM amazon_camel_deals WHERE fetched_date < ?`)
      .bind(todayDate)
      .run();
    return Number(res.meta?.changes ?? 0);
  } catch {
    return 0;
  }
}

function mapDbRowToCamelItem(
  row: CamelDealDbRow,
  partnerTag: string | null
): AmazonCamelDealItem {
  let creatorsItem: AmazonCreatorsItemSummary | null = null;
  if (row.creators_json) {
    try {
      const parsed = JSON.parse(row.creators_json) as AmazonCreatorsItemSummary;
      if (parsed && typeof parsed === "object" && parsed.asin) {
        creatorsItem = retagCreatorsItem(parsed, partnerTag);
      }
    } catch {
      creatorsItem = null;
    }
  }

  let features: string[] = [];
  if (row.features_json) {
    try {
      const parsed = JSON.parse(row.features_json);
      if (Array.isArray(parsed)) {
        features = parsed.map((f) => String(f).trim()).filter(Boolean);
      }
    } catch {
      features = [];
    }
  }

  const amazonUrl =
    applyAmazonPartnerTagToUrl(
      creatorsItem?.detailPageUrl || row.amazon_url,
      row.asin,
      partnerTag
    ) ?? `https://www.amazon.ca/dp/${row.asin}`;

  return {
    id: row.id,
    asin: row.asin,
    title: row.title,
    rawTitle: row.raw_title,
    priceSummary: row.price_summary,
    discountPercent: typeof row.discount_pct === "number" ? row.discount_pct : null,
    savingsAmount: typeof row.savings_amount === "number" ? row.savings_amount : null,
    currentPrice: typeof row.current_price === "number" ? row.current_price : null,
    originalPrice: typeof row.original_price === "number" ? row.original_price : null,
    currentPriceDisplay: row.current_price_display,
    originalPriceDisplay: row.original_price_display,
    savingsDisplay: row.savings_display,
    camelUrl: row.camel_url,
    amazonUrl,
    imageUrl: row.image_url,
    brand: row.brand,
    dealBadge: row.deal_badge,
    features,
    isOutOfStock: row.is_out_of_stock === 1,
    pubDate: row.pub_date,
    fetchedDate: row.fetched_date,
    fetchedAt: row.fetched_at,
    enrichedAt: row.enriched_at,
    creatorsItem,
  };
}

async function readTodayCamelDeals(
  db: D1Database,
  todayDate: string,
  partnerTag: string | null,
  historyRetentionDays: number
): Promise<AmazonCamelDealItem[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM amazon_camel_deals
       WHERE fetched_date = ?
       ORDER BY pub_date DESC`
    )
    .bind(todayDate)
    .all<CamelDealDbRow>();

  const items = (results ?? []).map((row) => mapDbRowToCamelItem(row, partnerTag));
  if (items.length === 0) return items;

  try {
    const { counts, lastPublishedAt } = await getAmazonPublishCountsByAsin(db, {
      retentionDays: historyRetentionDays,
    });
    return items.map((item) => {
      const key = item.asin.toUpperCase();
      return {
        ...item,
        publishCount: counts[key] ?? 0,
        lastPublishedAt: lastPublishedAt[key] ?? null,
      };
    });
  } catch {
    return items;
  }
}

async function readLastSyncIso(db: D1Database): Promise<string | null> {
  try {
    const row = await db
      .prepare(`SELECT value FROM system_settings WHERE key = ?`)
      .bind(CAMEL_SYNC_SETTING_KEY)
      .first<{ value: string }>();
    return row?.value?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Fetches & syncs CamelCamelCamel CA `top_drops/feed?t=recent` into D1:
 * - Strictly retains only today's (America/Vancouver) price drops; deletes previous-day rows immediately.
 * - Accumulates all of today's drops across 10-minute polls so none are lost when the 20-item RSS rolls over.
 * - Best-effort enriches newly discovered ASINs via Amazon Creators API (max 2 batches / sync) for
 *   high-res thumbnails, untruncated titles, brand, ratings, and stock status.
 */
export async function fetchAmazonCamelDeals(
  env: WorkerEnv,
  db: D1Database,
  options?: {
    force?: boolean;
    historyRetentionDays?: number;
    now?: Date;
  }
): Promise<AmazonCamelDealsResponse> {
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const todayDate = getVancouverDateString(now);
  const partnerTag = env.AMAZON_PARTNER_TAG?.trim() || null;
  const force = Boolean(options?.force);
  const historyRetentionDays = options?.historyRetentionDays ?? 0;

  await ensureCamelDealsTable(db);

  // 1. Always purge previous-day items immediately on day rollover (Vancouver timezone)
  const prunedCount = await prunePastDayCamelDeals(db, todayDate);

  const lastSyncedAt = await readLastSyncIso(db);
  const lastSyncedMs = lastSyncedAt ? Date.parse(lastSyncedAt) : 0;
  const lastSyncDateVancouver =
    lastSyncedAt && Number.isFinite(lastSyncedMs)
      ? getVancouverDateString(new Date(lastSyncedMs))
      : null;
  const isSameDayFresh =
    lastSyncDateVancouver === todayDate &&
    Number.isFinite(lastSyncedMs) &&
    nowMs - lastSyncedMs < CAMEL_SYNC_FRESHNESS_MS;

  // 2. Fast cache hit on non-forced read within 9-minute freshness window
  if (!force && isSameDayFresh) {
    const cachedItems = await readTodayCamelDeals(db, todayDate, partnerTag, historyRetentionDays);
    if (cachedItems.length > 0) {
      return {
        ok: true,
        sourceName: CAMEL_RECENT_SOURCE_NAME,
        sourceUrl: CAMEL_RECENT_PAGE_URL,
        todayDate,
        items: cachedItems,
        fetchedAt: lastSyncedAt,
        cached: true,
        prunedCount,
        enrichedCount: 0,
        error: null,
      };
    }
  }

  // 3. Manual refresh anti-spam cooldown (15s)
  if (
    force &&
    lastSyncDateVancouver === todayDate &&
    Number.isFinite(lastSyncedMs) &&
    nowMs - lastSyncedMs < CAMEL_MANUAL_COOLDOWN_MS
  ) {
    const cachedItems = await readTodayCamelDeals(db, todayDate, partnerTag, historyRetentionDays);
    return {
      ok: true,
      sourceName: CAMEL_RECENT_SOURCE_NAME,
      sourceUrl: CAMEL_RECENT_PAGE_URL,
      todayDate,
      items: cachedItems,
      fetchedAt: lastSyncedAt,
      cached: true,
      prunedCount,
      enrichedCount: 0,
      error: null,
    };
  }

  // 4. Single clean RSS request to CamelCamelCamel CA recent price drops
  let parsedItems: ParsedCamelRecentItem[] = [];
  try {
    const resp = await fetch(CAMEL_RECENT_RSS_URL, {
      method: "GET",
      headers: {
        "User-Agent": CAMEL_USER_AGENT,
        Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
      },
      signal: AbortSignal.timeout(CAMEL_FETCH_TIMEOUT_MS),
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const xml = await resp.text();
    if (!/<rss\b/i.test(xml)) {
      throw new Error("回傳內容非有效 RSS XML");
    }
    parsedItems = parseCamelRecentRssXml(xml, todayDate, partnerTag);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await writeLog(
      db,
      "warn",
      "amazon",
      `抓取 CamelCamelCamel 即時降價 RSS 失敗：${errMsg}`
    );
    const existingItems = await readTodayCamelDeals(db, todayDate, partnerTag, historyRetentionDays);
    return {
      ok: existingItems.length > 0,
      sourceName: CAMEL_RECENT_SOURCE_NAME,
      sourceUrl: CAMEL_RECENT_PAGE_URL,
      todayDate,
      items: existingItems,
      fetchedAt: lastSyncedAt,
      cached: true,
      prunedCount,
      enrichedCount: 0,
      error: `CamelCamelCamel 同步失敗（${errMsg}）`,
    };
  }

  // 5. Upsert today's items into D1 (keep Creators-enriched full titles/images/brand when already enriched)
  if (parsedItems.length > 0) {
    const upsertStmt = db.prepare(
      `INSERT INTO amazon_camel_deals (
        id, asin, guid, title, raw_title, price_summary,
        discount_pct, savings_amount, current_price, original_price,
        current_price_display, original_price_display, savings_display,
        camel_url, amazon_url, pub_date, fetched_date, fetched_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(fetched_date, asin) DO UPDATE SET
        guid = excluded.guid,
        raw_title = excluded.raw_title,
        title = CASE
          WHEN amazon_camel_deals.enriched_at IS NOT NULL AND LENGTH(amazon_camel_deals.title) > LENGTH(excluded.title)
            THEN amazon_camel_deals.title
          ELSE excluded.title
        END,
        price_summary = excluded.price_summary,
        discount_pct = excluded.discount_pct,
        savings_amount = excluded.savings_amount,
        current_price = excluded.current_price,
        original_price = excluded.original_price,
        current_price_display = excluded.current_price_display,
        original_price_display = excluded.original_price_display,
        savings_display = excluded.savings_display,
        camel_url = excluded.camel_url,
        amazon_url = CASE
          WHEN amazon_camel_deals.enriched_at IS NOT NULL THEN amazon_camel_deals.amazon_url
          ELSE excluded.amazon_url
        END,
        pub_date = CASE
          WHEN excluded.pub_date > amazon_camel_deals.pub_date THEN excluded.pub_date
          ELSE amazon_camel_deals.pub_date
        END,
        fetched_at = excluded.fetched_at`
    );

    await db.batch(
      parsedItems.map((it) =>
        upsertStmt.bind(
          `camel_${todayDate}_${it.asin}`,
          it.asin,
          it.guid,
          it.title,
          it.rawTitle,
          it.priceSummary,
          it.discountPct,
          it.savingsAmount,
          it.currentPrice,
          it.originalPrice,
          it.currentPriceDisplay,
          it.originalPriceDisplay,
          it.savingsDisplay,
          it.camelUrl,
          it.amazonUrl,
          it.pubDate,
          todayDate,
          nowIso
        )
      )
    );
  }

  // 6. Best-effort batch enrichment via Amazon Creators API for unenriched today items (up to 20 ASINs)
  let enrichedCount = 0;
  try {
    const { results: unenrichedRows } = await db
      .prepare(
        `SELECT asin, current_price, original_price, discount_pct, savings_amount,
                current_price_display, original_price_display, savings_display
         FROM amazon_camel_deals
         WHERE fetched_date = ? AND enriched_at IS NULL
         ORDER BY pub_date DESC
         LIMIT 20`
      )
      .bind(todayDate)
      .all<{
        asin: string;
        current_price: number | null;
        original_price: number | null;
        discount_pct: number | null;
        savings_amount: number | null;
        current_price_display: string | null;
        original_price_display: string | null;
        savings_display: string | null;
      }>();

    const asinsToEnrich = (unenrichedRows ?? []).map((r) => r.asin);
    if (asinsToEnrich.length > 0) {
      const batchRes = await getAmazonCreatorsItemsBatch(env, db, asinsToEnrich, {
        maxBatches: 2,
        interBatchDelayMs: 1100,
        now,
      });

      if (batchRes.queriedAsins.length > 0) {
        const rowByAsin = new Map((unenrichedRows ?? []).map((r) => [r.asin.toUpperCase(), r]));
        const updateStmt = db.prepare(
          `UPDATE amazon_camel_deals
           SET title = COALESCE(NULLIF(?, ''), title),
               image_url = COALESCE(?, image_url),
               brand = COALESCE(?, brand),
               deal_badge = COALESCE(?, deal_badge),
               features_json = COALESCE(?, features_json),
               creators_json = ?,
               amazon_url = COALESCE(?, amazon_url),
               is_out_of_stock = ?,
               current_price = COALESCE(?, current_price),
               current_price_display = COALESCE(?, current_price_display),
               original_price = COALESCE(?, original_price),
               original_price_display = COALESCE(?, original_price_display),
               discount_pct = COALESCE(?, discount_pct),
               savings_amount = COALESCE(?, savings_amount),
               savings_display = COALESCE(?, savings_display),
               enriched_at = ?
           WHERE fetched_date = ? AND asin = ?`
        );

        const updates: D1PreparedStatement[] = [];
        for (const queriedAsin of batchRes.queriedAsins) {
          const upper = queriedAsin.toUpperCase();
          const creatorsItem = batchRes.itemsByAsin.get(upper) ?? null;
          const prevRow = rowByAsin.get(upper);
          if (!creatorsItem) {
            // Mark enriched_at so missing/delisted ASINs aren't repeatedly re-queried every 10 min
            updates.push(
              db
                .prepare(
                  `UPDATE amazon_camel_deals SET enriched_at = ? WHERE fetched_date = ? AND asin = ?`
                )
                .bind(nowIso, todayDate, upper)
            );
            continue;
          }

          const outOfStock = isCreatorsItemOutOfStock(creatorsItem) ? 1 : 0;
          const fullTitle =
            creatorsItem.title && creatorsItem.title.toUpperCase() !== upper
              ? creatorsItem.title.slice(0, 500)
              : "";
          const featuresJson =
            creatorsItem.features.length > 0 ? JSON.stringify(creatorsItem.features) : null;
          const retagged = retagCreatorsItem(creatorsItem, partnerTag);

          // Keep CamelCamelCamel's original price/discount if Creators API lacks savingBasisDisplay
          const liveCur = creatorsItem.priceAmount ?? prevRow?.current_price ?? null;
          const liveCurDisp = creatorsItem.priceDisplay ?? prevRow?.current_price_display ?? null;
          const liveOrig =
            parseDollarNum(creatorsItem.savingBasisDisplay) ?? prevRow?.original_price ?? null;
          const liveOrigDisp =
            creatorsItem.savingBasisDisplay ?? prevRow?.original_price_display ?? null;

          let finalDiscountPct = prevRow?.discount_pct ?? null;
          let finalSavingsAmt = prevRow?.savings_amount ?? null;
          let finalSavingsDisp = prevRow?.savings_display ?? null;

          if (liveCur !== null && liveOrig !== null && liveOrig > liveCur) {
            const diff = Math.round((liveOrig - liveCur) * 100) / 100;
            finalSavingsAmt = diff;
            finalSavingsDisp = `$${diff.toFixed(2)}`;
            finalDiscountPct = Math.round(((liveOrig - liveCur) / liveOrig) * 1000) / 10;
          } else if (typeof creatorsItem.savingsPercent === "number" && creatorsItem.savingsPercent > 0) {
            finalDiscountPct = creatorsItem.savingsPercent;
          }

          updates.push(
            updateStmt.bind(
              fullTitle,
              creatorsItem.imageUrl,
              creatorsItem.brand,
              creatorsItem.dealBadge,
              featuresJson,
              JSON.stringify(retagged),
              retagged.detailPageUrl,
              outOfStock,
              liveCur,
              liveCurDisp,
              liveOrig,
              liveOrigDisp,
              finalDiscountPct,
              finalSavingsAmt,
              finalSavingsDisp,
              nowIso,
              todayDate,
              upper
            )
          );
          enrichedCount++;
        }

        if (updates.length > 0) {
          await db.batch(updates);
        }
      }
    }
  } catch {
    // Non-fatal: RSS items remain fully usable even if Creators API enrichment fails
  }

  await upsertSetting(db, CAMEL_SYNC_SETTING_KEY, nowIso).catch(() => undefined);

  const items = await readTodayCamelDeals(db, todayDate, partnerTag, historyRetentionDays);

  if (force || prunedCount > 0) {
    await writeLog(
      db,
      "info",
      "amazon",
      `CamelCamelCamel 即時降價同步完成（今日共 ${items.length} 件${
        enrichedCount > 0 ? ` · 新補全 ${enrichedCount} 件官方資料` : ""
      }${prunedCount > 0 ? ` · 清除昨日 ${prunedCount} 件` : ""}）`
    );
  }

  return {
    ok: true,
    sourceName: CAMEL_RECENT_SOURCE_NAME,
    sourceUrl: CAMEL_RECENT_PAGE_URL,
    todayDate,
    items,
    fetchedAt: nowIso,
    cached: false,
    prunedCount,
    enrichedCount,
    error: null,
  };
}
