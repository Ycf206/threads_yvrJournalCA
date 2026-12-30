import type {
  WalmartPublishHistoryItem,
  WalmartPublishHistorySortBy,
  WalmartPublishSourceType,
} from "../../shared/types";
import { extractWalmartItemIdFromUrl } from "./walmart";

let walmartHistoryTableEnsured = false;

export async function ensureWalmartHistoryTable(db: D1Database): Promise<void> {
  if (walmartHistoryTableEnsured) return;
  try {
    await db.batch([
      db.prepare(
        `CREATE TABLE IF NOT EXISTS walmart_publish_history (
           id TEXT PRIMARY KEY,
           source_type TEXT NOT NULL,
           item_id TEXT,
           product_title TEXT NOT NULL,
           product_url TEXT,
           threads_post_id TEXT,
           threads_permalink TEXT,
           post_id TEXT,
           published_at TEXT NOT NULL,
           created_at TEXT NOT NULL DEFAULT (datetime('now'))
         )`
      ),
      db.prepare(
        `CREATE INDEX IF NOT EXISTS idx_walmart_publish_history_published_at
           ON walmart_publish_history (published_at DESC)`
      ),
      db.prepare(
        `CREATE INDEX IF NOT EXISTS idx_walmart_publish_history_item_id
           ON walmart_publish_history (item_id)`
      ),
    ]);
    walmartHistoryTableEnsured = true;
  } catch {
    // Ignore if already exists or read-only
  }
}

export async function pruneExpiredWalmartPublishHistory(
  db: D1Database,
  retentionDays: number,
  now: Date = new Date()
): Promise<number> {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return 0;
  }
  await ensureWalmartHistoryTable(db);
  const cutoffIso = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const res = await db
    .prepare(`DELETE FROM walmart_publish_history WHERE published_at < ?`)
    .bind(cutoffIso)
    .run();
  return Number(res.meta?.changes ?? 0);
}

export async function listWalmartPublishHistory(
  db: D1Database,
  options?: {
    search?: string;
    sourceType?: "" | WalmartPublishSourceType;
    sortBy?: WalmartPublishHistorySortBy;
    limit?: number;
    offset?: number;
  }
): Promise<{ items: WalmartPublishHistoryItem[]; total: number }> {
  await ensureWalmartHistoryTable(db);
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

  if (sourceType === "clearance" || sourceType === "roundup") {
    where.push("source_type = ?");
    params.push(sourceType);
  }
  if (search) {
    where.push(
      "(product_title LIKE ? OR COALESCE(item_id, '') LIKE ? OR COALESCE(product_url, '') LIKE ?)"
    );
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const [rowsRes, countRes] = await Promise.all([
    db
      .prepare(
        `SELECT *
         FROM walmart_publish_history
         ${whereSql}
         ORDER BY ${orderBySql}
         LIMIT ? OFFSET ?`
      )
      .bind(...params, limit, offset)
      .all<WalmartPublishHistoryItem>(),
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM walmart_publish_history ${whereSql}`)
      .bind(...params)
      .first<{ cnt: number }>(),
  ]);

  return {
    items: rowsRes.results ?? [],
    total: Number(countRes?.cnt ?? 0),
  };
}

export async function getWalmartPublishCountsByItemId(
  db: D1Database,
  options?: { retentionDays?: number; now?: Date }
): Promise<{
  counts: Record<string, number>;
  lastPublishedAt: Record<string, string>;
}> {
  await ensureWalmartHistoryTable(db);
  const retentionDays = options?.retentionDays ?? 0;
  const now = options?.now ?? new Date();
  let rows: Array<{ item_id: string | null; product_url: string | null; published_at: string }> =
    [];

  try {
    if (Number.isFinite(retentionDays) && retentionDays > 0) {
      const cutoffIso = new Date(
        now.getTime() - retentionDays * 24 * 60 * 60 * 1000
      ).toISOString();
      const res = await db
        .prepare(
          `SELECT item_id, product_url, published_at
           FROM walmart_publish_history
           WHERE published_at >= ?
           ORDER BY published_at DESC`
        )
        .bind(cutoffIso)
        .all<{ item_id: string | null; product_url: string | null; published_at: string }>();
      rows = res.results ?? [];
    } else {
      const res = await db
        .prepare(
          `SELECT item_id, product_url, published_at
           FROM walmart_publish_history
           ORDER BY published_at DESC`
        )
        .all<{ item_id: string | null; product_url: string | null; published_at: string }>();
      rows = res.results ?? [];
    }
  } catch {
    return { counts: {}, lastPublishedAt: {} };
  }

  const counts: Record<string, number> = {};
  const lastPublishedAt: Record<string, string> = {};
  for (const row of rows) {
    const cleanId =
      row.item_id?.trim().toUpperCase() ||
      (row.product_url ? extractWalmartItemIdFromUrl(row.product_url) : null);
    if (!cleanId) continue;
    counts[cleanId] = (counts[cleanId] ?? 0) + 1;
    if (!lastPublishedAt[cleanId] && row.published_at) {
      lastPublishedAt[cleanId] = row.published_at;
    }
  }

  return { counts, lastPublishedAt };
}
