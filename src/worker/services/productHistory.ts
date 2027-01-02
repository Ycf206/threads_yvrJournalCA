import type {
  ProductPublishHistoryItem,
  ProductPublishHistorySortBy,
  ProductPublishPlatform,
  ProductPublishSourceType,
} from "../../shared/types";
import { extractAmazonAsinFromInput } from "./amazonCreators";
import { extractWalmartItemIdFromUrl } from "./walmart";

const VALID_SOURCES: readonly ProductPublishSourceType[] = [
  "curated",
  "camel",
  "search",
  "manual",
  "clearance",
  "rollback",
  "roundup",
];

export async function pruneExpiredProductPublishHistory(
  db: D1Database,
  retentionDays: number,
  now: Date = new Date()
): Promise<number> {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return 0;
  }
  const cutoffIso = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const res = await db
    .prepare(`DELETE FROM product_publish_history WHERE published_at < ?`)
    .bind(cutoffIso)
    .run();
  return Number(res.meta?.changes ?? 0);
}

export async function listProductPublishHistory(
  db: D1Database,
  options?: {
    platform?: "" | ProductPublishPlatform;
    sourceType?: "" | ProductPublishSourceType;
    search?: string;
    sortBy?: ProductPublishHistorySortBy;
    limit?: number;
    offset?: number;
  }
): Promise<{ items: ProductPublishHistoryItem[]; total: number }> {
  const platform = options?.platform ?? "";
  const sourceType = options?.sourceType ?? "";
  const search = options?.search?.trim() ?? "";
  const limit = Math.max(1, Math.min(100, Math.round(options?.limit ?? 30)));
  const offset = Math.max(0, Math.round(options?.offset ?? 0));

  const orderBySql = (() => {
    switch (options?.sortBy) {
      case "oldest":
        return "published_at ASC, created_at ASC";
      case "title_asc":
        return "LOWER(product_title) ASC, published_at DESC";
      case "title_desc":
        return "LOWER(product_title) DESC, published_at DESC";
      case "platform":
        return "platform ASC, published_at DESC";
      case "source":
        return "source_type ASC, published_at DESC";
      case "newest":
      default:
        return "published_at DESC, created_at DESC";
    }
  })();

  const where: string[] = [];
  const params: unknown[] = [];

  if (platform === "amazon" || platform === "walmart") {
    where.push("platform = ?");
    params.push(platform);
  }
  if (sourceType && VALID_SOURCES.includes(sourceType)) {
    where.push("source_type = ?");
    params.push(sourceType);
  }
  if (search) {
    where.push(
      "(product_title LIKE ? OR COALESCE(product_code, '') LIKE ? OR COALESCE(product_url, '') LIKE ?)"
    );
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const [rowsRes, countRes] = await Promise.all([
    db
      .prepare(
        `SELECT *
         FROM product_publish_history
         ${whereSql}
         ORDER BY ${orderBySql}
         LIMIT ? OFFSET ?`
      )
      .bind(...params, limit, offset)
      .all<ProductPublishHistoryItem>(),
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM product_publish_history ${whereSql}`)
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
  let rows: Array<{
    product_code: string | null;
    product_url: string | null;
    published_at: string;
  }> = [];

  try {
    if (Number.isFinite(retentionDays) && retentionDays > 0) {
      const cutoffIso = new Date(
        now.getTime() - retentionDays * 24 * 60 * 60 * 1000
      ).toISOString();
      const res = await db
        .prepare(
          `SELECT product_code, product_url, published_at
           FROM product_publish_history
           WHERE platform = 'amazon' AND published_at >= ?
           ORDER BY published_at DESC`
        )
        .bind(cutoffIso)
        .all<{ product_code: string | null; product_url: string | null; published_at: string }>();
      rows = res.results ?? [];
    } else {
      const res = await db
        .prepare(
          `SELECT product_code, product_url, published_at
           FROM product_publish_history
           WHERE platform = 'amazon'
           ORDER BY published_at DESC`
        )
        .all<{ product_code: string | null; product_url: string | null; published_at: string }>();
      rows = res.results ?? [];
    }
  } catch {
    return { counts: {}, lastPublishedAt: {} };
  }

  const counts: Record<string, number> = {};
  const lastPublishedAt: Record<string, string> = {};
  for (const row of rows) {
    const rawCode = row.product_code?.trim() || "";
    const rowAsins = new Set<string>();
    if (rawCode) {
      const codeAsin = extractAmazonAsinFromInput(rawCode);
      if (codeAsin) rowAsins.add(codeAsin);
    }
    if (row.product_url) {
      const urlAsin = extractAmazonAsinFromInput(row.product_url);
      if (urlAsin) rowAsins.add(urlAsin);
    }
    if (rowAsins.size === 0) continue;
    for (const asin of rowAsins) {
      counts[asin] = (counts[asin] ?? 0) + 1;
      if (!lastPublishedAt[asin] && row.published_at) {
        lastPublishedAt[asin] = row.published_at;
      }
    }
  }

  return { counts, lastPublishedAt };
}

export async function getWalmartPublishCountsByItemId(
  db: D1Database,
  options?: { retentionDays?: number; now?: Date }
): Promise<{
  counts: Record<string, number>;
  lastPublishedAt: Record<string, string>;
}> {
  const retentionDays = options?.retentionDays ?? 0;
  const now = options?.now ?? new Date();
  let rows: Array<{
    product_code: string | null;
    product_url: string | null;
    published_at: string;
  }> = [];

  try {
    if (Number.isFinite(retentionDays) && retentionDays > 0) {
      const cutoffIso = new Date(
        now.getTime() - retentionDays * 24 * 60 * 60 * 1000
      ).toISOString();
      const res = await db
        .prepare(
          `SELECT product_code, product_url, published_at
           FROM product_publish_history
           WHERE platform = 'walmart' AND published_at >= ?
           ORDER BY published_at DESC`
        )
        .bind(cutoffIso)
        .all<{ product_code: string | null; product_url: string | null; published_at: string }>();
      rows = res.results ?? [];
    } else {
      const res = await db
        .prepare(
          `SELECT product_code, product_url, published_at
           FROM product_publish_history
           WHERE platform = 'walmart'
           ORDER BY published_at DESC`
        )
        .all<{ product_code: string | null; product_url: string | null; published_at: string }>();
      rows = res.results ?? [];
    }
  } catch {
    return { counts: {}, lastPublishedAt: {} };
  }

  const counts: Record<string, number> = {};
  const lastPublishedAt: Record<string, string> = {};
  for (const row of rows) {
    const cleanId =
      row.product_code?.trim().toUpperCase() ||
      (row.product_url ? extractWalmartItemIdFromUrl(row.product_url) : null);
    if (!cleanId) continue;
    counts[cleanId] = (counts[cleanId] ?? 0) + 1;
    if (!lastPublishedAt[cleanId] && row.published_at) {
      lastPublishedAt[cleanId] = row.published_at;
    }
  }

  return { counts, lastPublishedAt };
}

export async function findLatestAmazonHistoryByAsin(
  db: D1Database,
  asin: string
): Promise<{ product_title: string; product_url: string | null } | null> {
  return db
    .prepare(
      `SELECT product_title, product_url
       FROM product_publish_history
       WHERE platform = 'amazon' AND UPPER(product_code) = ?
       ORDER BY published_at DESC
       LIMIT 1`
    )
    .bind(asin.trim().toUpperCase())
    .first<{ product_title: string; product_url: string | null }>();
}
