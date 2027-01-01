import {
  DEFAULT_TOPIC_TAG,
  EVENT_SOURCE_IDS,
  type AmazonPublishSourceType,
  type Channel,
  type Post,
  type WalmartPublishSourceType,
} from "../../shared/types";
import { writeLog } from "../lib/logger";
import { getVancouverDateString } from "../lib/time";
import type { WorkerEnv } from "../types";
import { computeDedupeKeys } from "./dedupe";
import { findCrossSourceDuplicateEvents, type EventDedupeLike } from "./eventDedupe";
import { buildFinalThreadsContent } from "./gemini";
import { deleteManagedR2Image, extractManagedR2KeyFromUrl } from "./media";
import {
  buildThreadReplyPayloads,
  detectChannelIdFromText,
  publishThreadChainToThreads,
} from "./threads";
import { extractAmazonAsinFromInput } from "./amazonCreators";
import { extractWalmartItemIdFromUrl } from "./walmart";

export interface DirectPublishPayload {
  content?: string;
  channel_id?: string | null;
  feed_item_id?: string | null;
  flipp_flyer_id?: string | null;
  amazon_publish?: {
    source_type?: AmazonPublishSourceType;
    product_title?: string | null;
    product_url?: string | null;
    asin?: string | null;
    extra_items?: Array<{
      asin?: string | null;
      product_title?: string | null;
      product_url?: string | null;
    }>;
  } | null;
  walmart_publish?: {
    source_type?: WalmartPublishSourceType;
    product_title?: string | null;
    product_url?: string | null;
    item_id?: string | null;
    extra_items?: Array<{
      item_id?: string | null;
      product_title?: string | null;
      product_url?: string | null;
    }>;
  } | null;
  media_type?: "TEXT" | "IMAGE";
  image_url?: string | null;
  image_urls?: string[] | null;
  link_attachment?: string | null;
  topic_tag?: string | null;
  source_url?: string | null;
  include_source_url?: boolean;
  link_in_first_reply?: boolean;
  source_url_prefix?: string | null;
  thread_replies?: string[] | null;
}

export interface DirectPublishResult {
  ok: true;
  post: Post | null;
  postId: string;
  threadsPostId: string;
  permalink: string | null;
  publishedFeedItemIds: string[];
  publishedFlyerIds: string[];
  publishedRepliesCount: number;
  replyIds: string[];
  replyErrors: string[];
  linkReplyPublished: boolean;
  cleanedTempCount: number;
}

export interface DirectPublishErrorResult {
  ok: false;
  status: 400 | 500;
  error: string;
}

export async function findCrossSourceEventSiblingsInDb(
  db: D1Database,
  target: EventDedupeLike & { id: string }
): Promise<
  Array<{
    id: string;
    source_id: string;
    title: string;
    summary: string;
    metadata_json: string;
    event_start_date: string | null;
    event_end_date: string | null;
    published_at: string | null;
    fetched_at: string | null;
  }>
> {
  const fallback = (target.published_at || target.fetched_at || "").slice(0, 10);
  const start = (target.event_start_date || fallback || "").slice(0, 10);
  const end = (target.event_end_date || start).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return [];

  const eventSourcePlaceholders = EVENT_SOURCE_IDS.map(() => "?").join(",");
  const effStartExpr = `COALESCE(NULLIF(event_start_date, ''), substr(COALESCE(published_at, fetched_at), 1, 10))`;
  const effEndExpr = `COALESCE(NULLIF(event_end_date, ''), NULLIF(event_start_date, ''), substr(COALESCE(published_at, fetched_at), 1, 10))`;

  const { results } = await db
    .prepare(
      `SELECT id, source_id, title, summary, metadata_json,
              event_start_date, event_end_date, published_at, fetched_at
       FROM feed_items
       WHERE (is_event = 1 OR source_id IN (${eventSourcePlaceholders}))
         AND ${effStartExpr} <= ?
         AND ${effEndExpr} >= ?
       LIMIT 250`
    )
    .bind(...EVENT_SOURCE_IDS, end, start)
    .all<{
      id: string;
      source_id: string;
      title: string;
      summary: string;
      metadata_json: string;
      event_start_date: string | null;
      event_end_date: string | null;
      published_at: string | null;
      fetched_at: string | null;
    }>();

  return findCrossSourceDuplicateEvents(target, results);
}

/**
 * Direct Threads publishing execution used by `POST /api/posts/publish`.
 */
export async function executeDirectPublish(
  db: D1Database,
  env: WorkerEnv,
  body: DirectPublishPayload,
  options?: { logPrefix?: string }
): Promise<DirectPublishResult | DirectPublishErrorResult> {
  const rawBody = body.content?.trim() ?? "";
  if (!rawBody) {
    return { ok: false, status: 400, error: "帖文內容不能為空" };
  }

  const rawReplies = Array.isArray(body.thread_replies) ? body.thread_replies : [];
  const trimmedCustomReplies = rawReplies
    .map((r) => String(r ?? "").trim())
    .filter(Boolean)
    .slice(0, 5);
  for (let i = 0; i < trimmedCustomReplies.length; i++) {
    if (trimmedCustomReplies[i].length > 500) {
      return {
        ok: false,
        status: 400,
        error: `第 ${i + 2} 則串文長度為 ${trimmedCustomReplies[i].length} 字元，不可超過 500 字元`,
      };
    }
  }

  const { results: allChannels } = await db
    .prepare(`SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC`)
    .all<Channel>();
  const channel = body.channel_id
    ? allChannels.find((ch) => ch.id === body.channel_id) ?? null
    : null;

  const trimmedSourceUrl = body.source_url?.trim() || null;
  const useFirstReplyLink = Boolean(body.link_in_first_reply && trimmedSourceUrl);
  const appendLinkToMainBody = Boolean(
    body.include_source_url && trimmedSourceUrl && !useFirstReplyLink
  );

  const finalText = buildFinalThreadsContent({
    body: rawBody,
    channelName: channel?.name ?? null,
    includeSourceUrl: appendLinkToMainBody,
    sourceUrl: trimmedSourceUrl,
    sourceUrlPrefix: body.source_url_prefix ?? null,
  });

  // Always align stored channel_id with the actual leading 【XX台】 prefix in finalText
  const effectiveChannelId =
    detectChannelIdFromText(finalText, allChannels) ?? channel?.id ?? null;
  const effectiveChannel =
    (effectiveChannelId ? allChannels.find((ch) => ch.id === effectiveChannelId) : null) ??
    channel;

  if (finalText.length > 500) {
    return {
      ok: false,
      status: 400,
      error: `最終帖文長度為 ${finalText.length} 字元，不可超過 500 字元`,
    };
  }

  const replyPayloads = buildThreadReplyPayloads({
    threadReplies: trimmedCustomReplies,
    linkInFirstReply: useFirstReplyLink,
    sourceUrl: trimmedSourceUrl,
    sourceUrlPrefix: body.source_url_prefix ?? null,
  });

  const rawImageList =
    Array.isArray(body.image_urls) && body.image_urls.length > 0
      ? body.image_urls
      : body.image_url?.trim()
        ? [body.image_url.trim()]
        : [];
  const cleanImageUrls =
    body.media_type === "IMAGE"
      ? [
          ...new Set(
            rawImageList.map((u) => String(u ?? "").trim()).filter((u) => /^https?:\/\//i.test(u))
          ),
        ].slice(0, 20)
      : [];

  const mediaType: "TEXT" | "IMAGE" = cleanImageUrls.length > 0 ? "IMAGE" : "TEXT";
  const linkAttachment =
    mediaType === "TEXT" && !useFirstReplyLink && body.link_attachment?.trim()
      ? body.link_attachment.trim()
      : null;
  const topicTag = body.topic_tag?.trim() || DEFAULT_TOPIC_TAG;
  const managedR2Keys =
    mediaType === "IMAGE"
      ? cleanImageUrls
          .map((u) => extractManagedR2KeyFromUrl(u, env.R2_PUBLIC_BASE_URL))
          .filter((k): k is string => Boolean(k))
      : [];

  try {
    const chainResult = await publishThreadChainToThreads(db, env, {
      text: finalText,
      mediaType,
      imageUrls: cleanImageUrls,
      linkAttachment,
      topicTag,
      replies: replyPayloads,
    });
    const published = chainResult.root;

    // Clean up ALL temporary R2 uploads immediately after Meta finishes publishing
    let cleanedTempCount = 0;
    if (managedR2Keys.length > 0) {
      const results = await Promise.allSettled(
        managedR2Keys.map((key) => deleteManagedR2Image(env, key))
      );
      for (const r of results) {
        if (r.status === "fulfilled" && r.value) cleanedTempCount++;
      }
    }

    const firstExternalImage =
      cleanImageUrls.find((u) => !extractManagedR2KeyFromUrl(u, env.R2_PUBLIC_BASE_URL)) ?? null;
    const persistedImageUrl =
      mediaType === "IMAGE" ? published.mediaUrl || firstExternalImage : null;

    const postId = `th_${published.threadsPostId}`;
    const now = new Date().toISOString();
    const requestedFeedItemId = body.feed_item_id?.trim() || null;
    const requestedFlyerId = body.flipp_flyer_id?.trim() || null;

    let validFeedItemId: string | null = null;
    const matchedFeedIds = new Set<string>();

    if (requestedFeedItemId) {
      const targetItem = await db
        .prepare(
          `SELECT id, source_id, external_id, dedupe_hash, title_fingerprint,
                  is_event, title, summary, metadata_json, event_start_date, event_end_date,
                  published_at, fetched_at
           FROM feed_items
           WHERE id = ?`
        )
        .bind(requestedFeedItemId)
        .first<{
          id: string;
          source_id: string;
          external_id: string | null;
          dedupe_hash: string;
          title_fingerprint: string;
          is_event: number;
          title: string;
          summary: string;
          metadata_json: string;
          event_start_date: string | null;
          event_end_date: string | null;
          published_at: string | null;
          fetched_at: string | null;
        }>();

      if (targetItem) {
        validFeedItemId = targetItem.id;
        matchedFeedIds.add(targetItem.id);
        const extId = targetItem.external_id?.trim() || "";
        const siblingSql = extId
          ? `SELECT id FROM feed_items
             WHERE id = ? OR dedupe_hash = ? OR title_fingerprint = ? OR (source_id = ? AND external_id = ?)`
          : `SELECT id FROM feed_items
             WHERE id = ? OR dedupe_hash = ? OR title_fingerprint = ?`;
        const siblingParams: unknown[] = extId
          ? [
              targetItem.id,
              targetItem.dedupe_hash,
              targetItem.title_fingerprint,
              targetItem.source_id,
              extId,
            ]
          : [targetItem.id, targetItem.dedupe_hash, targetItem.title_fingerprint];
        const isTargetEvent = Boolean(
          targetItem.is_event === 1 ||
            (EVENT_SOURCE_IDS as readonly string[]).includes(targetItem.source_id)
        );
        const [{ results: siblings }, crossEventSiblings] = await Promise.all([
          db.prepare(siblingSql).bind(...siblingParams).all<{ id: string }>(),
          isTargetEvent ? findCrossSourceEventSiblingsInDb(db, targetItem) : Promise.resolve([]),
        ]);
        for (const row of siblings) {
          if (row.id) matchedFeedIds.add(row.id);
        }
        for (const row of crossEventSiblings) {
          if (row.id) matchedFeedIds.add(row.id);
        }
      }
    }

    if (trimmedSourceUrl && /^https?:\/\//i.test(trimmedSourceUrl)) {
      const urlKeys = await computeDedupeKeys(trimmedSourceUrl, "");
      const { results: urlMatches } = await db
        .prepare(
          `SELECT id FROM feed_items
           WHERE dedupe_hash = ? OR url = ? OR affiliate_url = ?`
        )
        .bind(urlKeys.dedupeHash, urlKeys.canonicalUrl, trimmedSourceUrl)
        .all<{ id: string }>();
      for (const row of urlMatches) {
        if (row.id) matchedFeedIds.add(row.id);
      }
    }

    const publishedFeedItemIds = [...matchedFeedIds];
    const matchedFlyerIds = new Set<string>();
    if (requestedFlyerId) {
      matchedFlyerIds.add(requestedFlyerId);
    }
    if (trimmedSourceUrl && /flipp\.com\/.*\/flyer\//i.test(trimmedSourceUrl)) {
      const { results: flyerMatches } = await db
        .prepare(`SELECT id FROM flipp_flyers WHERE flyer_url = ?`)
        .bind(trimmedSourceUrl)
        .all<{ id: string }>();
      for (const row of flyerMatches) {
        if (row.id) matchedFlyerIds.add(row.id);
      }
    }
    const publishedFlyerIds = [...matchedFlyerIds];

    const amazonAsinHints = new Set<string>();
    const amazonUrlByAsin = new Map<string, string>();
    const recordAmazonHint = (raw: string | null | undefined) => {
      const candidate = raw?.trim();
      if (!candidate) return;
      const asin = extractAmazonAsinFromInput(candidate);
      if (asin) {
        amazonAsinHints.add(asin);
        if (/^https?:\/\//i.test(candidate) && !amazonUrlByAsin.has(asin)) {
          amazonUrlByAsin.set(asin, candidate);
        }
      }
    };
    recordAmazonHint(trimmedSourceUrl);
    if (body.amazon_publish && typeof body.amazon_publish === "object") {
      recordAmazonHint(body.amazon_publish.asin);
      recordAmazonHint(body.amazon_publish.product_url);
    }
    const bodyAmazonUrlMatches = rawBody.matchAll(
      /https?:\/\/(?:[a-z0-9-]+\.)*amazon\.[a-z.]+\/[^\s<>()"'」】]+/gi
    );
    for (const match of bodyAmazonUrlMatches) {
      recordAmazonHint(match[0]);
    }

    const batch: D1PreparedStatement[] = [
      db
        .prepare(
          `INSERT INTO posts (
            id, feed_item_id, channel_id, style_id, content, media_type, image_url,
            topic_tag, source_url, status, threads_container_id, threads_post_id,
            threads_permalink, published_at, created_at, updated_at
          ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?, ?, ?)
          ON CONFLICT(threads_post_id) WHERE threads_post_id IS NOT NULL DO UPDATE SET
            content = excluded.content,
            channel_id = COALESCE(excluded.channel_id, posts.channel_id),
            media_type = excluded.media_type,
            image_url = excluded.image_url,
            topic_tag = excluded.topic_tag,
            threads_permalink = excluded.threads_permalink,
            updated_at = excluded.updated_at`
        )
        .bind(
          postId,
          validFeedItemId,
          effectiveChannelId,
          finalText,
          mediaType,
          persistedImageUrl,
          topicTag,
          trimmedSourceUrl,
          published.containerId,
          published.threadsPostId,
          published.permalink,
          now,
          now,
          now
        ),
    ];

    if (publishedFeedItemIds.length > 0) {
      const placeholders = publishedFeedItemIds.map(() => "?").join(",");
      batch.push(
        db
          .prepare(
            `UPDATE feed_items
             SET status = 'published', deleted_at = COALESCE(deleted_at, ?)
             WHERE id IN (${placeholders})`
          )
          .bind(now, ...publishedFeedItemIds)
      );
    }

    if (publishedFlyerIds.length > 0) {
      const flyerPlaceholders = publishedFlyerIds.map(() => "?").join(",");
      batch.push(
        db
          .prepare(
            `UPDATE flipp_flyers
             SET status = 'published', deleted_at = COALESCE(deleted_at, ?), updated_at = ?
             WHERE id IN (${flyerPlaceholders})`
          )
          .bind(now, now, ...publishedFlyerIds)
      );
    }

    await db.batch(batch);

    // Record published Amazon item(s) into unified product_publish_history
    // Supports explicit amazon_publish (single/roundup) AND auto-captures Amazon links posted from general composer
    const amazonPublishMeta =
      body.amazon_publish && typeof body.amazon_publish === "object" ? body.amazon_publish : null;
    const walmartPublishMeta =
      body.walmart_publish && typeof body.walmart_publish === "object" ? body.walmart_publish : null;

    if (amazonPublishMeta || (!walmartPublishMeta && amazonAsinHints.size > 0)) {
      try {
        const rawSource = amazonPublishMeta?.source_type;
        const sourceType: AmazonPublishSourceType =
          rawSource === "search" ||
          rawSource === "curated" ||
          rawSource === "camel" ||
          rawSource === "manual"
            ? rawSource
            : "manual";

        const extraItems = Array.isArray(amazonPublishMeta?.extra_items)
          ? amazonPublishMeta.extra_items.filter(
              (item) => item && (item.asin?.trim() || item.product_title?.trim())
            )
          : [];

        const historyRowsToInsert: Array<{
          asin: string | null;
          title: string;
          url: string | null;
        }> = [];

        const fallbackBodyTitle =
          rawBody
            .split("\n")
            .map((line) => line.trim())
            .find(Boolean)
            ?.slice(0, 200) || "Amazon 商品";

        if (extraItems.length > 0) {
          for (const item of extraItems.slice(0, 10)) {
            const asin =
              (item.asin ? extractAmazonAsinFromInput(item.asin) : null) ||
              (item.product_url ? extractAmazonAsinFromInput(item.product_url) : null) ||
              item.asin?.trim().toUpperCase() ||
              null;
            const title =
              item.product_title?.trim().slice(0, 300) || (asin ? `Amazon ${asin}` : "Amazon 商品");
            const url =
              item.product_url?.trim() || (asin ? `https://www.amazon.ca/dp/${asin}` : null);
            historyRowsToInsert.push({ asin, title, url });
          }
        } else if (amazonPublishMeta) {
          const firstAsin =
            (amazonPublishMeta.asin ? extractAmazonAsinFromInput(amazonPublishMeta.asin) : null) ||
            (amazonPublishMeta.product_url
              ? extractAmazonAsinFromInput(amazonPublishMeta.product_url)
              : null) ||
            amazonPublishMeta.asin?.trim().toUpperCase() ||
            [...amazonAsinHints][0] ||
            null;
          const productTitle =
            amazonPublishMeta.product_title?.trim().slice(0, 300) || fallbackBodyTitle;
          const productUrl =
            amazonPublishMeta.product_url?.trim() ||
            trimmedSourceUrl ||
            (firstAsin ? amazonUrlByAsin.get(firstAsin) || `https://www.amazon.ca/dp/${firstAsin}` : null);
          historyRowsToInsert.push({ asin: firstAsin, title: productTitle, url: productUrl });
        } else {
          // Auto-captured from PostEditorModal / general publish containing Amazon ASIN link(s)
          for (const asin of [...amazonAsinHints].slice(0, 10)) {
            historyRowsToInsert.push({
              asin,
              title: fallbackBodyTitle,
              url: amazonUrlByAsin.get(asin) || trimmedSourceUrl || `https://www.amazon.ca/dp/${asin}`,
            });
          }
        }

        if (historyRowsToInsert.length > 0) {
          const histStmt = db.prepare(
            `INSERT INTO product_publish_history (
              id, platform, source_type, product_code, product_title, product_url,
              threads_post_id, threads_permalink, post_id, published_at, created_at
            ) VALUES (?, 'amazon', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          await db.batch(
            historyRowsToInsert.map((entry) =>
              histStmt.bind(
                `amzh_${crypto.randomUUID()}`,
                sourceType,
                entry.asin,
                entry.title,
                entry.url,
                published.threadsPostId,
                published.permalink,
                postId,
                now,
                now
              )
            )
          );
        }
      } catch (histErr) {
        console.error(
          JSON.stringify({
            message: "product_publish_history (amazon) insert failed",
            error: histErr instanceof Error ? histErr.message : String(histErr),
          })
        );
      }
    }

    if (walmartPublishMeta) {
      try {
        const rawSource = walmartPublishMeta.source_type;
        const sourceType: WalmartPublishSourceType =
          rawSource === "roundup" ? "roundup" : "clearance";

        const extraItems = Array.isArray(walmartPublishMeta.extra_items)
          ? walmartPublishMeta.extra_items.filter(
              (item) => item && (item.item_id?.trim() || item.product_title?.trim())
            )
          : [];

        const historyRowsToInsert: Array<{
          itemId: string | null;
          title: string;
          url: string | null;
        }> = [];

        if (extraItems.length > 0) {
          for (const item of extraItems.slice(0, 10)) {
            const itemId = item.item_id?.trim().toUpperCase() || null;
            const title =
              item.product_title?.trim().slice(0, 300) ||
              (itemId ? `Walmart ${itemId}` : "Walmart 清倉商品");
            const url =
              item.product_url?.trim() ||
              (itemId ? `https://www.walmart.ca/ip/${encodeURIComponent(itemId)}` : null);
            historyRowsToInsert.push({ itemId, title, url });
          }
        } else {
          const itemId =
            walmartPublishMeta.item_id?.trim()?.toUpperCase() ||
            extractWalmartItemIdFromUrl(walmartPublishMeta.product_url || trimmedSourceUrl) ||
            null;
          const productTitle =
            walmartPublishMeta.product_title?.trim().slice(0, 300) ||
            rawBody
              .split("\n")
              .map((line) => line.trim())
              .find(Boolean)
              ?.slice(0, 200) ||
            "Walmart 清倉商品";
          const productUrl =
            walmartPublishMeta.product_url?.trim() ||
            trimmedSourceUrl ||
            (itemId ? `https://www.walmart.ca/ip/${encodeURIComponent(itemId)}` : null);
          historyRowsToInsert.push({ itemId, title: productTitle, url: productUrl });
        }

        const histStmt = db.prepare(
          `INSERT INTO product_publish_history (
            id, platform, source_type, product_code, product_title, product_url,
            threads_post_id, threads_permalink, post_id, published_at, created_at
          ) VALUES (?, 'walmart', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        await db.batch(
          historyRowsToInsert.map((entry) =>
            histStmt.bind(
              `wmh_${crypto.randomUUID()}`,
              sourceType,
              entry.itemId,
              entry.title,
              entry.url,
              published.threadsPostId,
              published.permalink,
              postId,
              now,
              now
            )
          )
        );
      } catch (histErr) {
        console.error(
          JSON.stringify({
            message: "product_publish_history (walmart) insert failed",
            error: histErr instanceof Error ? histErr.message : String(histErr),
          })
        );
      }
    }

    const publishedRepliesCount = chainResult.replyIds.length;
    const replySummaryNote =
      publishedRepliesCount > 0
        ? chainResult.linkReplyPublished && trimmedCustomReplies.length === 0
          ? "（首則留言已附連結）"
          : `（連發串文 +${publishedRepliesCount} 則${chainResult.linkReplyPublished ? "，含首則連結" : ""}）`
        : "";
    const replyErrNote =
      chainResult.replyErrors.length > 0
        ? `；部分續篇發佈失敗（${chainResult.replyErrors.length} 則）`
        : "";
    const prefixLabel = options?.logPrefix ?? "帖文已直接發佈至 Threads";

    await writeLog(
      db,
      chainResult.replyErrors.length > 0 ? "warn" : "success",
      "threads",
      `${prefixLabel} (${published.threadsPostId})${
        published.imageCount >= 2 ? `（多圖輪播 ${published.imageCount} 張）` : ""
      }${replySummaryNote}${replyErrNote}${cleanedTempCount > 0 ? `，並已自動清理 ${cleanedTempCount} 張暫存圖` : ""}`,
      {
        postId,
        threadsPostId: published.threadsPostId,
        permalink: published.permalink,
        channel: effectiveChannel?.name ?? null,
        imageCount: published.imageCount,
        publishedRepliesCount,
        replyIds: chainResult.replyIds,
        replyErrors: chainResult.replyErrors,
        linkReplyPublished: chainResult.linkReplyPublished,
        cleanedTempCount,
        publishedFeedItemIds,
      }
    );

    const saved = await db
      .prepare(
        `SELECT p.*, ch.name AS channel_name, ch.icon AS channel_icon, ch.color AS channel_color
         FROM posts p
         LEFT JOIN channels ch ON ch.id = p.channel_id
         WHERE p.threads_post_id = ?`
      )
      .bind(published.threadsPostId)
      .first<Post>();

    return {
      ok: true,
      post: saved ?? null,
      postId,
      threadsPostId: published.threadsPostId,
      permalink: published.permalink,
      publishedFeedItemIds,
      publishedFlyerIds,
      publishedRepliesCount,
      replyIds: chainResult.replyIds,
      replyErrors: chainResult.replyErrors,
      linkReplyPublished: chainResult.linkReplyPublished,
      cleanedTempCount,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await writeLog(db, "error", "threads", `Threads 發佈失敗：${errMsg}`);
    return { ok: false, status: 400, error: errMsg };
  }
}
