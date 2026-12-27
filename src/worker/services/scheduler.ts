import {
  DEFAULT_TOPIC_TAG,
  type AnalyticsHourStat,
  type ScheduledPostItem,
  type ScheduledPostStatus,
} from "../../shared/types";
import { writeLog } from "../lib/logger";
import { getVancouverHour } from "../lib/time";
import type { WorkerEnv } from "../types";
import { extractManagedR2KeyFromUrl } from "./media";
import {
  executeDirectPublish,
  type DirectPublishErrorResult,
  type DirectPublishPayload,
  type DirectPublishResult,
} from "./publisher";

export interface ScheduledPostRow {
  id: string;
  scheduled_for: string;
  status: ScheduledPostStatus;
  channel_id: string | null;
  channel_name?: string | null;
  content: string;
  media_type: "TEXT" | "IMAGE";
  image_urls_json: string;
  link_attachment: string | null;
  topic_tag: string | null;
  source_url: string | null;
  include_source_url: number;
  link_in_first_reply: number;
  source_url_prefix: string | null;
  thread_replies_json: string;
  feed_item_id: string | null;
  approval_id: string | null;
  flipp_flyer_id: string | null;
  amazon_deal_id: string | null;
  amazon_publish_json: string | null;
  attempts: number;
  error_message: string | null;
  published_post_id: string | null;
  threads_permalink: string | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((x) => String(x ?? "").trim()).filter(Boolean);
    }
  } catch {
    // ignore invalid JSON
  }
  return [];
}

export function mapScheduledPostRow(row: ScheduledPostRow): ScheduledPostItem {
  return {
    id: row.id,
    scheduled_for: row.scheduled_for,
    status: row.status,
    channel_id: row.channel_id ?? null,
    channel_name: row.channel_name ?? null,
    content: row.content,
    media_type: row.media_type === "IMAGE" ? "IMAGE" : "TEXT",
    image_urls: parseJsonStringArray(row.image_urls_json),
    link_attachment: row.link_attachment ?? null,
    topic_tag: row.topic_tag ?? null,
    source_url: row.source_url ?? null,
    include_source_url: Number(row.include_source_url) === 1 ? 1 : 0,
    link_in_first_reply: Number(row.link_in_first_reply) === 1 ? 1 : 0,
    source_url_prefix: row.source_url_prefix ?? null,
    thread_replies: parseJsonStringArray(row.thread_replies_json),
    feed_item_id: row.feed_item_id ?? null,
    approval_id: row.approval_id ?? null,
    flipp_flyer_id: row.flipp_flyer_id ?? null,
    amazon_deal_id: row.amazon_deal_id ?? null,
    attempts: Number(row.attempts ?? 0),
    error_message: row.error_message ?? null,
    published_post_id: row.published_post_id ?? null,
    threads_permalink: row.threads_permalink ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    published_at: row.published_at ?? null,
  };
}

export function scheduledRowToPublishPayload(row: ScheduledPostRow): DirectPublishPayload {
  let amazonPublish: DirectPublishPayload["amazon_publish"] = null;
  if (row.amazon_publish_json) {
    try {
      amazonPublish = JSON.parse(row.amazon_publish_json) as DirectPublishPayload["amazon_publish"];
    } catch {
      amazonPublish = null;
    }
  }

  const imageUrls = parseJsonStringArray(row.image_urls_json);
  const threadReplies = parseJsonStringArray(row.thread_replies_json);

  return {
    content: row.content,
    channel_id: row.channel_id,
    approval_id: row.approval_id,
    feed_item_id: row.feed_item_id,
    flipp_flyer_id: row.flipp_flyer_id,
    amazon_deal_id: row.amazon_deal_id,
    amazon_publish: amazonPublish,
    media_type: imageUrls.length > 0 && row.media_type === "IMAGE" ? "IMAGE" : "TEXT",
    image_urls: imageUrls,
    image_url: imageUrls[0] ?? null,
    link_attachment: row.link_attachment,
    topic_tag: row.topic_tag || DEFAULT_TOPIC_TAG,
    source_url: row.source_url,
    include_source_url: Number(row.include_source_url) === 1,
    link_in_first_reply: Number(row.link_in_first_reply) === 1,
    source_url_prefix: row.source_url_prefix,
    thread_replies: threadReplies,
  };
}

/**
 * Collects all managed R2 temporary upload keys referenced by pending/publishing scheduled posts
 * so daily 24h orphan R2 cleanup never deletes images waiting for future publication.
 */
export async function getProtectedScheduledR2Keys(
  db: D1Database,
  r2PublicBaseUrl: string | undefined
): Promise<Set<string>> {
  const keys = new Set<string>();
  if (!r2PublicBaseUrl?.trim()) return keys;
  try {
    const { results } = await db
      .prepare(
        `SELECT image_urls_json
         FROM scheduled_posts
         WHERE status IN ('pending', 'publishing')
           AND media_type = 'IMAGE'`
      )
      .all<{ image_urls_json: string }>();
    for (const row of results) {
      for (const url of parseJsonStringArray(row.image_urls_json)) {
        const key = extractManagedR2KeyFromUrl(url, r2PublicBaseUrl);
        if (key) keys.add(key);
      }
    }
  } catch {
    // Table may not exist before migration 0046 is applied
  }
  return keys;
}

/**
 * Publishes a single scheduled post row (used by Cron and manual "立即發佈").
 */
export async function executeScheduledPostRow(
  db: D1Database,
  env: WorkerEnv,
  row: ScheduledPostRow,
  options?: {
    publishFn?: (
      db: D1Database,
      env: WorkerEnv,
      payload: DirectPublishPayload,
      opts?: { logPrefix?: string }
    ) => Promise<DirectPublishResult | DirectPublishErrorResult>;
    maxAttempts?: number;
  }
): Promise<DirectPublishResult | DirectPublishErrorResult> {
  const publishFn = options?.publishFn ?? executeDirectPublish;
  const maxAttempts = options?.maxAttempts ?? 2;
  const payload = scheduledRowToPublishPayload(row);
  const res = await publishFn(db, env, payload, {
    logPrefix: "排程帖文已自動發佈至 Threads",
  });
  const nowIso = new Date().toISOString();

  if (res.ok) {
    await db
      .prepare(
        `UPDATE scheduled_posts
         SET status = 'published',
             published_post_id = ?,
             threads_permalink = ?,
             error_message = NULL,
             published_at = ?,
             updated_at = ?
         WHERE id = ?`
      )
      .bind(res.postId, res.permalink, nowIso, nowIso, row.id)
      .run();
    return res;
  }

  const nextStatus: ScheduledPostStatus = row.attempts < maxAttempts ? "pending" : "failed";
  await db
    .prepare(
      `UPDATE scheduled_posts
       SET status = ?,
           error_message = ?,
           updated_at = ?
       WHERE id = ?`
    )
    .bind(nextStatus, res.error.slice(0, 500), nowIso, row.id)
    .run();
  return res;
}

/**
 * Atomically claims and publishes up to `maxPerTick` due scheduled posts during the 10-min Cron.
 * Respects Cloudflare Workers Free Tier subrequest limits by capping each tick to 3 posts.
 */
export async function processDueScheduledPosts(
  db: D1Database,
  env: WorkerEnv,
  options?: {
    now?: Date;
    maxPerTick?: number;
    publishFn?: (
      db: D1Database,
      env: WorkerEnv,
      payload: DirectPublishPayload,
      opts?: { logPrefix?: string }
    ) => Promise<DirectPublishResult | DirectPublishErrorResult>;
  }
): Promise<{
  checked: number;
  published: number;
  failed: number;
  retried: number;
}> {
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const maxPerTick = Math.max(1, Math.min(5, options?.maxPerTick ?? 3));

  let dueRows: ScheduledPostRow[] = [];
  try {
    const { results } = await db
      .prepare(
        `SELECT *
         FROM scheduled_posts
         WHERE status = 'pending' AND scheduled_for <= ?
         ORDER BY scheduled_for ASC
         LIMIT ?`
      )
      .bind(nowIso, maxPerTick)
      .all<ScheduledPostRow>();
    dueRows = results;
  } catch {
    // Gracefully no-op if migration 0046 hasn't been applied yet
    return { checked: 0, published: 0, failed: 0, retried: 0 };
  }

  if (dueRows.length === 0) {
    return { checked: 0, published: 0, failed: 0, retried: 0 };
  }

  let published = 0;
  let failed = 0;
  let retried = 0;

  for (const row of dueRows) {
    // Atomic claim prevents duplicate publishing if two workers overlap
    const claimRes = await db
      .prepare(
        `UPDATE scheduled_posts
         SET status = 'publishing',
             attempts = attempts + 1,
             updated_at = ?
         WHERE id = ? AND status = 'pending'`
      )
      .bind(nowIso, row.id)
      .run();

    const claimed = Number(claimRes.meta?.changes ?? 0) > 0;
    if (!claimed) continue;

    const claimedRow: ScheduledPostRow = {
      ...row,
      status: "publishing",
      attempts: Number(row.attempts ?? 0) + 1,
    };

    try {
      const res = await executeScheduledPostRow(db, env, claimedRow, {
        publishFn: options?.publishFn,
        maxAttempts: 2,
      });
      if (res.ok) {
        published++;
      } else if (claimedRow.attempts < 2) {
        retried++;
      } else {
        failed++;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const nextStatus: ScheduledPostStatus = claimedRow.attempts < 2 ? "pending" : "failed";
      await db
        .prepare(
          `UPDATE scheduled_posts
           SET status = ?, error_message = ?, updated_at = ?
           WHERE id = ?`
        )
        .bind(nextStatus, msg.slice(0, 500), new Date().toISOString(), row.id)
        .run();
      if (nextStatus === "pending") retried++;
      else failed++;
    }
  }

  if (published > 0 || failed > 0) {
    await writeLog(
      db,
      failed > 0 ? "warn" : "success",
      "threads",
      `排程發佈執行完成：成功 ${published} 則${retried > 0 ? `、待重試 ${retried} 則` : ""}${failed > 0 ? `、失敗 ${failed} 則` : ""}`
    );
  }

  return { checked: dueRows.length, published, failed, retried };
}

/**
 * Computes per-hour (0..23 in America/Vancouver) average views and engagement rate
 * across published posts so the user can pick optimal scheduled publishing hours.
 */
export function computeHourlyAnalytics(
  posts: Array<{
    published_at: string | null;
    views: number | null;
    likes: number | null;
    replies: number | null;
    reposts: number | null;
    quotes: number | null;
  }>
): AnalyticsHourStat[] {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    postCount: 0,
    totalViews: 0,
    totalInteractions: 0,
  }));

  for (const post of posts) {
    if (!post.published_at) continue;
    const hr = getVancouverHour(post.published_at);
    if (hr === null) continue;
    const bucket = buckets[hr];
    const views = Math.max(0, Number(post.views) || 0);
    const interactions =
      Math.max(0, Number(post.likes) || 0) +
      Math.max(0, Number(post.replies) || 0) +
      Math.max(0, Number(post.reposts) || 0) +
      Math.max(0, Number(post.quotes) || 0);
    bucket.postCount += 1;
    bucket.totalViews += views;
    bucket.totalInteractions += interactions;
  }

  return buckets.map((b) => ({
    hour: b.hour,
    post_count: b.postCount,
    total_views: b.totalViews,
    avg_views: b.postCount > 0 ? Math.round(b.totalViews / b.postCount) : 0,
    avg_engagements:
      b.postCount > 0 ? Number((b.totalInteractions / b.postCount).toFixed(1)) : 0,
    engagement_rate:
      b.totalViews > 0 ? Number(((b.totalInteractions / b.totalViews) * 100).toFixed(2)) : 0,
  }));
}
