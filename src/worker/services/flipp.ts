import type { FlippFlyer, FlippFlyerItem } from "../../shared/types";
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

function formatFlippPriceValue(raw: unknown): string {
  const s = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  if (/^\d+$/.test(s)) return `$${s}`;
  if (/^\d+\.\d$/.test(s)) return `$${s}0`;
  if (/^\d+\.\d{2}$/.test(s)) return `$${s}`;
  return s;
}

/**
 * Parses Flipp Vancouver `/api/flipp/data` JSON.
 * - Default (normal daily sync): keeps flyers whose `valid_from` matches `targetDate` (todayFlyers)
 *   AND upcoming flyers whose `valid_from > targetDate` (upcomingFlyers), skipping unchanged ongoing flyers.
 * - When `options.includeOngoing` is true (one-time initial seed): also keeps all currently active ongoing flyers
 *   (`valid_from < targetDate && valid_to >= targetDate`) in `todayFlyers`.
 */
export function parseFlippVancouverFlyers(
  jsonText: string,
  targetDate?: string,
  options?: { includeOngoing?: boolean }
): {
  totalInFeed: number;
  skippedOngoing: number;
  todayFlyers: ParsedFlippFlyer[];
  upcomingFlyers: ParsedFlippFlyer[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { totalInFeed: 0, skippedOngoing: 0, todayFlyers: [], upcomingFlyers: [] };
  }

  const rawFlyers =
    parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).flyers)
      ? ((parsed as Record<string, unknown>).flyers as Array<Record<string, unknown>>)
      : [];

  const today = targetDate || getVancouverDateString();
  const includeOngoing = Boolean(options?.includeOngoing);
  const seenIds = new Set<string>();
  const todayFlyers: ParsedFlippFlyer[] = [];
  const upcomingFlyers: ParsedFlippFlyer[] = [];
  let skippedOngoing = 0;

  for (const flyer of rawFlyers) {
    if (!flyer || typeof flyer !== "object") continue;
    const flippId = String(flyer.id ?? "").trim();
    if (!flippId || seenIds.has(flippId)) continue;

    const validFrom = String(flyer.valid_from ?? "").trim().slice(0, 10);
    const validTo = String(flyer.valid_to ?? "").trim().slice(0, 10) || validFrom;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(validFrom)) continue;

    const isToday = validFrom === today;
    const isUpcoming = validFrom > today && validTo >= validFrom;
    const isActiveOngoing = validFrom < today && validTo >= today;

    if (!isToday && !isUpcoming) {
      if (!includeOngoing) {
        if (isActiveOngoing) {
          skippedOngoing++;
        }
        continue;
      }
      if (!isActiveOngoing) {
        continue;
      }
    }

    seenIds.add(flippId);
    const merchant = String(flyer.merchant ?? "").trim() || "未知商店";
    const name = String(flyer.name ?? "").trim() || "每週優惠傳單";

    const thumbnailUrl =
      normalizeImageHttps(flyer.premium_thumbnail_url) ??
      normalizeImageHttps(flyer.mobile_thumbnail_url) ??
      normalizeImageHttps(flyer.thumbnail_url);
    const merchantLogo = normalizeImageHttps(flyer.merchant_logo);

    const parsedEntry: ParsedFlippFlyer = {
      flippId,
      merchant: merchant.slice(0, 120),
      merchantLogo,
      name: name.slice(0, 180),
      validFrom,
      validTo,
      thumbnailUrl,
      flyerUrl: `https://flipp.com/en-ca/vancouver-bc/flyer/${encodeURIComponent(flippId)}`,
    };

    if (isUpcoming) {
      upcomingFlyers.push(parsedEntry);
    } else {
      todayFlyers.push(parsedEntry);
    }
  }

  return {
    totalInFeed: rawFlyers.length,
    skippedOngoing,
    todayFlyers,
    upcomingFlyers,
  };
}

function parseNumericPrice(raw: unknown): number | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (/^\d+(?:\.\d{1,2})?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const m = s.match(/^\$\s*(\d+(?:\.\d{1,2})?)$/);
  if (m) {
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

function parseDiscountPct(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(String(raw).replace(/%$/i, "").trim());
  if (!Number.isFinite(n) || n <= 0 || n >= 100) return null;
  return Math.round(n);
}

/**
 * Parses Flipp flyer detail JSON (`backflipp.wishabi.com/flipp/flyers/:id`) into a structured,
 * deduplicated list of products with prices, discount percentages, and flyer layout prominence
 * (front-page first) for interactive selection and smart quick-pick modes.
 */
export function parseFlippFlyerItems(jsonText: string, maxItems = 400): FlippFlyerItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const rawItems = Array.isArray((parsed as Record<string, unknown>).items)
    ? ((parsed as Record<string, unknown>).items as Array<Record<string, unknown>>)
    : [];

  const featuredItems: FlippFlyerItem[] = [];
  const otherItems: FlippFlyerItem[] = [];
  const seen = new Set<string>();

  for (let idx = 0; idx < rawItems.length; idx++) {
    const item = rawItems[idx];
    if (!item || typeof item !== "object") continue;
    const name = String(item.name ?? "").replace(/\s+/g, " ").trim();
    if (!name || name.length < 3) continue;

    const rawPrice = item.price ?? item.price_text ?? item.current_price ?? "";
    const pre = String(item.pre_price_text ?? "").replace(/\s+/g, " ").trim();
    const formattedPrice = formatFlippPriceValue(rawPrice);
    const post = String(item.post_price_text ?? "").replace(/\s+/g, " ").trim();
    const priceNum = parseNumericPrice(rawPrice);
    const discountPct = parseDiscountPct(item.discount);
    const brand = String(item.brand ?? "").replace(/\s+/g, " ").trim() || null;
    const saleStory = String(item.sale_story ?? "").replace(/\s+/g, " ").trim() || null;

    const basePriceText = [pre, formattedPrice, post].filter(Boolean).join(" ").trim();
    const discountText = discountPct ? `${discountPct}% OFF` : "";
    const priceDisplay = (
      basePriceText && discountText
        ? `${basePriceText} (${discountText})`
        : basePriceText || discountText
    ).slice(0, 60);

    const key = `${name.toLowerCase()}|${priceDisplay.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const leftVal = Number(item.left);
    const rightVal = Number(item.right);
    const topVal = Number(item.top);
    const bottomVal = Number(item.bottom);
    const pageLeft = Number.isFinite(leftVal) ? Math.round(leftVal) : null;
    const area =
      Number.isFinite(leftVal) &&
      Number.isFinite(rightVal) &&
      Number.isFinite(topVal) &&
      Number.isFinite(bottomVal)
        ? Math.round(Math.abs(rightVal - leftVal) * Math.abs(topVal - bottomVal))
        : null;

    const rawId = String(item.id ?? item.flyer_item_id ?? "").trim();
    const imageUrl =
      normalizeImageHttps(item.cutout_image_url) ?? normalizeImageHttps(item.image_url);

    const parsedItem: FlippFlyerItem = {
      id: rawId || `item_${idx}_${featuredItems.length + otherItems.length}`,
      name: name.slice(0, 120),
      priceDisplay,
      priceNum,
      discountPct,
      pageLeft,
      area,
      brand: brand ? brand.slice(0, 60) : null,
      saleStory: saleStory ? saleStory.slice(0, 80) : null,
      imageUrl,
    };

    if (priceDisplay) {
      featuredItems.push(parsedItem);
    } else if (otherItems.length < 40) {
      otherItems.push(parsedItem);
    }
  }

  // Sort front-page items first (smaller pageLeft = earlier flyer page), then larger visual hero area
  featuredItems.sort((a, b) => {
    const la = a.pageLeft ?? Number.MAX_SAFE_INTEGER;
    const lb = b.pageLeft ?? Number.MAX_SAFE_INTEGER;
    if (la !== lb) return la - lb;
    return (b.area ?? 0) - (a.area ?? 0);
  });

  return [...featuredItems, ...otherItems].slice(0, maxItems);
}

/**
 * Formats parsed Flipp flyer items into concise bullet lines for Gemini prompts.
 */
export function formatFlippFlyerItemsSummary(items: FlippFlyerItem[], maxItems = 35): string {
  return items
    .slice(0, maxItems)
    .map((item) => {
      const details = [item.priceDisplay, item.saleStory].filter(Boolean).join(" · ");
      return details
        ? `- ${item.name.slice(0, 90)}：${details.slice(0, 60)}`
        : `- ${item.name.slice(0, 90)}`;
    })
    .join("\n")
    .slice(0, 3200);
}

/**
 * Convenience parser returning bullet summary text directly from Flipp flyer detail JSON.
 */
export function parseFlippFlyerItemsSummary(jsonText: string, maxItems = 35): string {
  return formatFlippFlyerItemsSummary(parseFlippFlyerItems(jsonText, maxItems), maxItems);
}

export interface FlippSyncResult {
  todayDate: string;
  totalInFeed: number;
  matchedToday: number;
  matchedUpcoming: number;
  insertedCount: number;
  skippedExisting: number;
  skippedOngoing: number;
  prunedExpired: number;
  syncedAt: string;
}

export const FLIPP_ONGOING_SEEDED_KEY = "flipp_ongoing_seeded_v1";
export const FLIPP_UPCOMING_SEEDED_KEY = "flipp_upcoming_seeded_v1";

/**
 * Syncs Flipp Vancouver flyers into D1:
 * - On the very first run (`flipp_ongoing_seeded_v1 !== '1'`), performs a ONE-TIME backfill
 *   importing all currently active ongoing flyers (`valid_from <= today && valid_to >= today`)
 *   so the "進行中" collapsible list is populated immediately.
 * - Always imports both today's newly updated flyers (`valid_from = today`) AND upcoming flyers
 *   (`valid_from > today`), skipping unchanged ongoing flyers after initial seed.
 * - Never overwrites or resurrects already stored, published, or deleted flyers.
 * - Prunes expired flyers (`valid_to < today`, retaining deleted/published tombstones for 14 days).
 */
export async function syncFlippFlyers(
  db: D1Database,
  options?: { now?: Date; manual?: boolean; includeOngoing?: boolean }
): Promise<FlippSyncResult> {
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const todayDate = getVancouverDateString(now);
  const tombstoneCutoffIso = getVancouverRetentionCutoffIso(14, now);

  const seedFlagRow = await db
    .prepare(`SELECT value FROM system_settings WHERE key = ?`)
    .bind(FLIPP_ONGOING_SEEDED_KEY)
    .first<{ value: string }>();
  const isInitialBackfill = Boolean(options?.includeOngoing) || seedFlagRow?.value !== "1";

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
  const { totalInFeed, skippedOngoing, todayFlyers, upcomingFlyers } = parseFlippVancouverFlyers(
    jsonText,
    todayDate,
    { includeOngoing: isInitialBackfill }
  );
  const candidateFlyers = [...todayFlyers, ...upcomingFlyers];

  // Check existing flipp_ids (including deleted/published tombstones) to compute accurate inserted count
  const existingIds = new Set<string>();
  for (let i = 0; i < candidateFlyers.length; i += 40) {
    const chunk = candidateFlyers.slice(i, i + 40);
    const placeholders = chunk.map(() => "?").join(",");
    const { results } = await db
      .prepare(`SELECT flipp_id FROM flipp_flyers WHERE flipp_id IN (${placeholders})`)
      .bind(...chunk.map((f) => f.flippId))
      .all<{ flipp_id: string }>();
    for (const row of results) {
      if (row.flipp_id) existingIds.add(row.flipp_id);
    }
  }

  const toInsert = candidateFlyers.filter((f) => !existingIds.has(f.flippId));
  if (toInsert.length > 0) {
    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO flipp_flyers (
        id, flipp_id, merchant, merchant_logo, name, categories_json,
        valid_from, valid_to, thumbnail_url, flyer_url, status, is_deleted,
        fetched_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, 'new', 0, ?, ?)`
    );
    const insertStmts = toInsert.map((f) =>
      insertStmt.bind(
        `flipp_${f.flippId}`,
        f.flippId,
        f.merchant,
        f.merchantLogo,
        f.name,
        f.validFrom,
        f.validTo,
        f.thumbnailUrl,
        f.flyerUrl,
        nowIso,
        nowIso
      )
    );
    for (let i = 0; i < insertStmts.length; i += 50) {
      await db.batch(insertStmts.slice(i, i + 50));
    }
  }

  // Prune expired active flyers immediately; prune expired deleted/published tombstones after 14 days
  const pruneRes = await db.batch([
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
      .bind(todayDate, tombstoneCutoffIso),
  ]);
  const prunedExpired = Number(pruneRes[0]?.meta?.changes ?? 0);

  await upsertSettingsBatch(db, [
    ["flipp_last_synced_at", nowIso],
    ["flipp_last_sync_date", todayDate],
    [FLIPP_ONGOING_SEEDED_KEY, "1"],
    [FLIPP_UPCOMING_SEEDED_KEY, "1"],
  ]);

  const skippedExisting = candidateFlyers.length - toInsert.length;
  await writeLog(
    db,
    "success",
    "crawler",
    isInitialBackfill
      ? `Flipp 溫哥華傳單首次回補完成（${todayDate}）：收錄有效傳單 ${todayFlyers.length} 家、即將開始 ${upcomingFlyers.length} 家，新增 ${toInsert.length} 家（已存在 ${skippedExisting}、清理過期 ${prunedExpired}）`
      : `Flipp 溫哥華傳單同步完成（${todayDate}）：今日更新 ${todayFlyers.length} 家、即將開始 ${upcomingFlyers.length} 家，新增 ${toInsert.length} 家（已存在 ${skippedExisting}、持續優惠略過 ${skippedOngoing}、清理過期 ${prunedExpired}）`,
    {
      manual: Boolean(options?.manual),
      initialBackfill: isInitialBackfill,
      todayDate,
      totalInFeed,
      matchedToday: todayFlyers.length,
      matchedUpcoming: upcomingFlyers.length,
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
    matchedUpcoming: upcomingFlyers.length,
    insertedCount: toInsert.length,
    skippedExisting,
    skippedOngoing,
    prunedExpired,
    syncedAt: nowIso,
  };
}

/**
 * Fetches structured product items & prices for a single Flipp flyer on demand.
 */
export async function fetchFlippFlyerItems(flippId: string): Promise<FlippFlyerItem[]> {
  const safeId = flippId.trim();
  if (!safeId) return [];
  try {
    const resp = await fetch(
      `https://backflipp.wishabi.com/flipp/flyers/${encodeURIComponent(safeId)}?locale=en-ca`,
      {
        headers: {
          "User-Agent": FLIPP_USER_AGENT,
          Accept: "application/json, text/plain, */*",
        },
        signal: AbortSignal.timeout(8_000),
      }
    );
    if (!resp.ok) return [];
    const text = await resp.text();
    return parseFlippFlyerItems(text, 400);
  } catch {
    return [];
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
  items_json?: string | null;
  status: "new" | "published";
  is_deleted: number;
  fetched_at: string;
  updated_at: string;
}

export function mapFlippFlyerRow(row: FlippFlyerRow): FlippFlyer {
  return {
    id: row.id,
    flipp_id: row.flipp_id,
    merchant: row.merchant,
    merchant_logo: row.merchant_logo,
    name: row.name,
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
