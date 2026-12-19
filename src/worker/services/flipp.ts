import type { FlippFlyer } from "../../shared/types";
import { writeLog } from "../lib/logger";
import { upsertSettingsBatch } from "../lib/settings";
import { getVancouverDateString, getVancouverRetentionCutoffIso } from "./crawler";

export const FLIPP_VANCOUVER_DATA_URL =
  "https://dam.flippenterprise.net/api/flipp/data?locale=en&postal_code=V5P1W3&sid=3473992339819012";

const FLIPP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export interface ParsedFlippFlyer {
  flippId: string;
  merchant: string;
  merchantLogo: string | null;
  name: string;
  categories: string[];
  validFrom: string;
  validTo: string;
  thumbnailUrl: string | null;
  flyerUrl: string;
}

function normalizeImageHttps(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (s.startsWith("//")) return `https:${s}`;
  if (/^http:\/\//i.test(s)) return s.replace(/^http:\/\//i, "https://");
  if (/^https:\/\//i.test(s)) return s;
  return null;
}

/**
 * Parses Flipp Vancouver `/api/flipp/data` JSON and keeps ONLY flyers whose `valid_from`
 * matches `targetDate` (YYYY-MM-DD, America/Vancouver). Ongoing unchanged flyers (`valid_from < targetDate`)
 * and future flyers (`valid_from > targetDate`) are intentionally skipped.
 */
export function parseFlippVancouverFlyers(
  jsonText: string,
  targetDate?: string
): {
  totalInFeed: number;
  skippedOngoing: number;
  todayFlyers: ParsedFlippFlyer[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { totalInFeed: 0, skippedOngoing: 0, todayFlyers: [] };
  }

  const rawFlyers =
    parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).flyers)
      ? ((parsed as Record<string, unknown>).flyers as Array<Record<string, unknown>>)
      : [];

  const today = targetDate || getVancouverDateString();
  const seenIds = new Set<string>();
  const todayFlyers: ParsedFlippFlyer[] = [];
  let skippedOngoing = 0;

  for (const flyer of rawFlyers) {
    if (!flyer || typeof flyer !== "object") continue;
    const flippId = String(flyer.id ?? "").trim();
    if (!flippId || seenIds.has(flippId)) continue;

    const validFrom = String(flyer.valid_from ?? "").trim().slice(0, 10);
    const validTo = String(flyer.valid_to ?? "").trim().slice(0, 10) || validFrom;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(validFrom)) continue;

    if (validFrom !== today) {
      if (validFrom < today && validTo >= today) {
        skippedOngoing++;
      }
      continue;
    }

    seenIds.add(flippId);
    const merchant = String(flyer.merchant ?? "").trim() || "未知商店";
    const name = String(flyer.name ?? "").trim() || "每週優惠傳單";
    const categories = Array.isArray(flyer.categories)
      ? [
          ...new Set(
            flyer.categories
              .map((c) => String(c ?? "").trim())
              .filter((c) => c && c !== "All Flyers")
          ),
        ]
      : [];

    const thumbnailUrl =
      normalizeImageHttps(flyer.premium_thumbnail_url) ??
      normalizeImageHttps(flyer.mobile_thumbnail_url) ??
      normalizeImageHttps(flyer.thumbnail_url);
    const merchantLogo = normalizeImageHttps(flyer.merchant_logo);

    todayFlyers.push({
      flippId,
      merchant: merchant.slice(0, 120),
      merchantLogo,
      name: name.slice(0, 180),
      categories,
      validFrom,
      validTo,
      thumbnailUrl,
      flyerUrl: `https://flipp.com/en-ca/vancouver-bc/flyer/${encodeURIComponent(flippId)}`,
    });
  }

  return {
    totalInFeed: rawFlyers.length,
    skippedOngoing,
    todayFlyers,
  };
}

/**
 * Parses Flipp flyer detail JSON (`backflipp.wishabi.com/flipp/flyers/:id`) into a concise,
 * factual list of discounted products & prices for Gemini post generation.
 */
export function parseFlippFlyerItemsSummary(jsonText: string, maxItems = 35): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return "";
  }
  if (!parsed || typeof parsed !== "object") return "";
  const rawItems = Array.isArray((parsed as Record<string, unknown>).items)
    ? ((parsed as Record<string, unknown>).items as Array<Record<string, unknown>>)
    : [];

  const pricedLines: string[] = [];
  const otherLines: string[] = [];
  const seen = new Set<string>();

  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const name = String(item.name ?? "").replace(/\s+/g, " ").trim();
    if (!name || name.length < 3) continue;

    const pre = String(item.pre_price_text ?? "").replace(/\s+/g, " ").trim();
    const price = String(item.price ?? item.price_text ?? "").replace(/\s+/g, " ").trim();
    const post = String(item.post_price_text ?? "").replace(/\s+/g, " ").trim();

    const priceDisplay = [
      pre,
      price ? (/^\d+(?:\.\d{1,2})?$/.test(price) ? `$${price}` : price) : "",
      post,
    ]
      .filter(Boolean)
      .join(" ")
      .trim();

    const key = `${name.toLowerCase()}|${priceDisplay.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (priceDisplay) {
      pricedLines.push(`- ${name.slice(0, 90)}：${priceDisplay.slice(0, 40)}`);
    } else if (otherLines.length < 10) {
      otherLines.push(`- ${name.slice(0, 90)}`);
    }
  }

  const combined = [...pricedLines, ...otherLines].slice(0, maxItems);
  return combined.join("\n").slice(0, 3200);
}

export interface FlippSyncResult {
  todayDate: string;
  totalInFeed: number;
  matchedToday: number;
  insertedCount: number;
  skippedExisting: number;
  skippedOngoing: number;
  prunedExpired: number;
  syncedAt: string;
}

/**
 * Syncs Flipp Vancouver flyers into D1:
 * - Inserts ONLY flyers whose `valid_from` equals today's Vancouver date (skips unchanged ongoing flyers)
 * - Never overwrites or resurrects already stored, published, or deleted flyers
 * - Prunes expired flyers (`valid_to < today`, retaining deleted/published tombstones for 14 days)
 */
export async function syncFlippFlyers(
  db: D1Database,
  options?: { now?: Date; manual?: boolean }
): Promise<FlippSyncResult> {
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const todayDate = getVancouverDateString(now);
  const tombstoneCutoffIso = getVancouverRetentionCutoffIso(14, now);

  const response = await fetch(FLIPP_VANCOUVER_DATA_URL, {
    headers: {
      "User-Agent": FLIPP_USER_AGENT,
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "en-CA,en;q=0.9",
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
    },
    cf: { cacheTtl: 0, cacheEverything: false },
    signal: AbortSignal.timeout(12_000),
  } as RequestInit);

  if (!response.ok) {
    throw new Error(`Flipp API 錯誤 (HTTP ${response.status})`);
  }

  const jsonText = await response.text();
  const { totalInFeed, skippedOngoing, todayFlyers } = parseFlippVancouverFlyers(
    jsonText,
    todayDate
  );

  // Check existing flipp_ids (including deleted/published tombstones) to compute accurate inserted count
  const existingIds = new Set<string>();
  for (let i = 0; i < todayFlyers.length; i += 40) {
    const chunk = todayFlyers.slice(i, i + 40);
    const placeholders = chunk.map(() => "?").join(",");
    const { results } = await db
      .prepare(`SELECT flipp_id FROM flipp_flyers WHERE flipp_id IN (${placeholders})`)
      .bind(...chunk.map((f) => f.flippId))
      .all<{ flipp_id: string }>();
    for (const row of results) {
      if (row.flipp_id) existingIds.add(row.flipp_id);
    }
  }

  const toInsert = todayFlyers.filter((f) => !existingIds.has(f.flippId));
  const writeBatch: D1PreparedStatement[] = [];

  if (toInsert.length > 0) {
    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO flipp_flyers (
        id, flipp_id, merchant, merchant_logo, name, categories_json,
        valid_from, valid_to, thumbnail_url, flyer_url, status, is_deleted,
        fetched_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', 0, ?, ?)`
    );
    for (const f of toInsert) {
      writeBatch.push(
        insertStmt.bind(
          `flipp_${f.flippId}`,
          f.flippId,
          f.merchant,
          f.merchantLogo,
          f.name,
          JSON.stringify(f.categories),
          f.validFrom,
          f.validTo,
          f.thumbnailUrl,
          f.flyerUrl,
          nowIso,
          nowIso
        )
      );
    }
  }

  // Prune expired active flyers immediately; prune expired deleted/published tombstones after 14 days
  writeBatch.push(
    db
      .prepare(
        `DELETE FROM flipp_flyers
         WHERE is_deleted = 0
           AND status != 'published'
           AND valid_to < ?`
      )
      .bind(todayDate),
    db
      .prepare(
        `DELETE FROM flipp_flyers
         WHERE (is_deleted = 1 OR status = 'published')
           AND valid_to < ?
           AND COALESCE(deleted_at, updated_at, fetched_at) < ?`
      )
      .bind(todayDate, tombstoneCutoffIso)
  );

  const batchRes = await db.batch(writeBatch);
  const pruneActiveIdx = toInsert.length;
  const prunedExpired = Number(batchRes[pruneActiveIdx]?.meta?.changes ?? 0);

  await upsertSettingsBatch(db, [
    ["flipp_last_synced_at", nowIso],
    ["flipp_last_sync_date", todayDate],
  ]);

  const skippedExisting = todayFlyers.length - toInsert.length;
  await writeLog(
    db,
    "success",
    "crawler",
    `Flipp 溫哥華傳單同步完成（${todayDate}）：今日更新 ${todayFlyers.length} 家，新增 ${toInsert.length} 家（已存在 ${skippedExisting}、持續優惠略過 ${skippedOngoing}、清理過期 ${prunedExpired}）`,
    {
      manual: Boolean(options?.manual),
      todayDate,
      totalInFeed,
      matchedToday: todayFlyers.length,
      insertedCount: toInsert.length,
      skippedExisting,
      skippedOngoing,
      prunedExpired,
    }
  );

  return {
    todayDate,
    totalInFeed,
    matchedToday: todayFlyers.length,
    insertedCount: toInsert.length,
    skippedExisting,
    skippedOngoing,
    prunedExpired,
    syncedAt: nowIso,
  };
}

/**
 * Fetches itemized deals & prices for a single Flipp flyer on demand (when user clicks Generate),
 * caching the extracted summary into `flipp_flyers.items_summary` so regeneration is instant.
 */
export async function fetchFlippFlyerItemsSummary(flippId: string): Promise<string> {
  const safeId = flippId.trim();
  if (!safeId) return "";
  try {
    const resp = await fetch(
      `https://backflipp.wishabi.com/flipp/flyers/${encodeURIComponent(safeId)}?locale=en-ca`,
      {
        headers: {
          "User-Agent": FLIPP_USER_AGENT,
          Accept: "application/json, text/plain, */*",
        },
        signal: AbortSignal.timeout(6_500),
      }
    );
    if (!resp.ok) return "";
    const text = await resp.text();
    return parseFlippFlyerItemsSummary(text, 35);
  } catch {
    return "";
  }
}

export interface FlippFlyerRow {
  id: string;
  flipp_id: string;
  merchant: string;
  merchant_logo: string | null;
  name: string;
  categories_json: string;
  valid_from: string;
  valid_to: string;
  thumbnail_url: string | null;
  flyer_url: string;
  items_summary: string | null;
  status: "new" | "published";
  is_deleted: number;
  fetched_at: string;
  updated_at: string;
}

export function mapFlippFlyerRow(row: FlippFlyerRow): FlippFlyer {
  let categories: string[] = [];
  try {
    const parsed = JSON.parse(row.categories_json || "[]");
    if (Array.isArray(parsed)) {
      categories = parsed.map((c) => String(c)).filter(Boolean);
    }
  } catch {
    categories = [];
  }
  return {
    id: row.id,
    flipp_id: row.flipp_id,
    merchant: row.merchant,
    merchant_logo: row.merchant_logo,
    name: row.name,
    categories,
    valid_from: row.valid_from,
    valid_to: row.valid_to,
    thumbnail_url: row.thumbnail_url,
    flyer_url: row.flyer_url,
    items_summary: row.items_summary,
    status: row.status,
    is_deleted: row.is_deleted,
    fetched_at: row.fetched_at,
    updated_at: row.updated_at,
  };
}
