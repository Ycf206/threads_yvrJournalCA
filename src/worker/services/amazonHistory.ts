import type {
  AmazonPublishHistoryItem,
  AmazonPublishSourceType,
} from "../../shared/types";
import { extractAmazonAsinFromInput } from "./amazonCreators";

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

  if (sourceType === "search" || sourceType === "curated" || sourceType === "manual") {
    where.push("source_type = ?");
    params.push(sourceType);
  }
  if (search) {
    where.push(
      "(product_title LIKE ? OR COALESCE(asin, '') LIKE ? OR COALESCE(product_url, '') LIKE ?)"
    );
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
