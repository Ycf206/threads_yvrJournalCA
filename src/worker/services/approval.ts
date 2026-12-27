import {
  DEFAULT_TOPIC_TAG,
  EVENT_SOURCE_IDS,
  type ApprovalItem,
  type Channel,
  type FeedItem,
} from "../../shared/types";
import { writeLog } from "../lib/logger";
import { parseSettingsRows, type SettingsMap } from "../lib/settings";
import {
  getVancouverDateString,
  getVancouverRetentionCutoffIso,
  getVancouverTomorrowStartUtcIso,
} from "../lib/time";
import type { WorkerEnv } from "../types";
import { resolveUrl } from "./crawler";
import { generateThreadsPostWithGemini } from "./gemini";
import { fetchPageContentForGemini, isSafePublicPreviewUrl } from "./linkPreview";

export const MAX_AUTO_APPROVAL_PER_CRON = 2;
export const MAX_AUTO_APPROVAL_MANUAL_BATCH = 3;

/**
 * Matches a data source category (e.g. 時事 / 餐飲 / 購物 / 交通) to the most relevant Threads channel.
 */
export function inferChannelForSourceCategory(
  sourceCategory: string | null | undefined,
  channels: Channel[]
): Channel | null {
  if (channels.length === 0) return null;
  const cat = (sourceCategory ?? "").trim();
  if (!cat) return channels[0] ?? null;

  const patternsByCategory: Record<string, RegExp> = {
    時事: /時事|新聞|news/i,
    氣象: /氣象|天氣|weather/i,
    餐飲: /飲食|美食|餐飲|food/i,
    購物: /購物|優惠|deal|shopping/i,
    旅遊: /旅遊|旅行|機票|哩程|travel/i,
    活動: /活動|生活|event|lifestyle/i,
    交通: /交通|transit|生活|lifestyle/i,
    影視: /影視|娛樂|entertainment/i,
    遊戲: /遊戲|gaming/i,
    財經: /財經|經濟|finance/i,
  };

  const direct = channels.find(
    (c) => c.name.includes(cat) || cat.includes(c.name.replace(/台$/, ""))
  );
  if (direct) return direct;

  const re = patternsByCategory[cat];
  if (re) {
    const matched = channels.find((c) => re.test(`${c.name} ${c.slug}`));
    if (matched) return matched;
  }

  return channels[0] ?? null;
}

/**
 * Filters whitelisted source IDs to Feed-only sources (never Event Calendar sources)
 * and computes remaining daily auto-generation quota.
 */
export function resolveApprovalBatchPlan(params: {
  sourceIds: string[];
  dailyLimit: number;
  todayGeneratedCount: number;
  maxBatch: number;
}): {
  eligibleSourceIds: string[];
  remainingDaily: number;
  batchSize: number;
} {
  const eventSet = new Set<string>(EVENT_SOURCE_IDS);
  const eligibleSourceIds = [
    ...new Set(params.sourceIds.map((s) => s.trim()).filter((s) => Boolean(s) && !eventSet.has(s))),
  ];
  const safeLimit = Math.max(1, Math.min(50, Math.floor(params.dailyLimit || 50)));
  const remainingDaily = Math.max(0, safeLimit - Math.max(0, params.todayGeneratedCount));
  const batchSize =
    eligibleSourceIds.length === 0
      ? 0
      : Math.min(remainingDaily, Math.max(1, Math.floor(params.maxBatch)));

  return { eligibleSourceIds, remainingDaily, batchSize };
}

function canEnrichFeedArticle(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || !isSafePublicPreviewUrl(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (/^#(?:alert|banner|eccc|drivebc)-/i.test(parsed.hash)) return false;
    if (host.includes("flipp.com")) return false;
    if (host.includes("translink.ca") && parsed.pathname === "/alerts") return false;
    if (host === "weather.gc.ca" || host.endsWith(".weather.gc.ca")) return false;
    if (host === "drivebc.ca" || host.endsWith(".drivebc.ca")) return false;
    if (host === "netflix.com" || host.endsWith(".netflix.com")) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes approval queue rows from previous Vancouver calendar days so stale drafts never linger.
 */
export async function pruneExpiredApprovals(
  db: D1Database,
  now: Date = new Date()
): Promise<number> {
  const todayDate = getVancouverDateString(now);
  const res = await db
    .prepare(`DELETE FROM approval_queue WHERE generated_date < ?`)
    .bind(todayDate)
    .run();
  return Number(res.meta?.changes ?? 0);
}

export interface AutoApprovalRunResult {
  todayDate: string;
  generatedCount: number;
  todayGeneratedCount: number;
  dailyLimit: number;
  remainingDaily: number;
  skippedReason?: string;
  errors: string[];
  items: ApprovalItem[];
}

interface CandidateFeedRow extends FeedItem {
  source_feed_url?: string | null;
  source_category?: string | null;
  source_channel_id?: string | null;
}

/**
 * Automatically generates pending approval drafts for newly fetched Feed items from whitelisted
 * sources, strictly bounded by dailyLimit and per-run maxBatch (using the system's configured
 * Gemini model and Feed writing style settings).
 */
export async function runAutoApprovalGeneration(
  db: D1Database,
  env: WorkerEnv,
  options?: { manual?: boolean; maxBatch?: number; now?: Date; preloadedSettings?: SettingsMap }
): Promise<AutoApprovalRunResult> {
  const now = options?.now ?? new Date();
  const todayDate = getVancouverDateString(now);

  // Daily active quota counts ONLY pending (un-published in queue) + published posts.
  // Rejected (deleted from approval without publishing) rows do NOT consume daily quota,
  // while still blocking re-generation of the same feed_item_id via NOT EXISTS below.
  const preQueries: D1PreparedStatement[] = [
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM approval_queue
         WHERE generated_date = ?
           AND status IN ('pending', 'published')`
      )
      .bind(todayDate),
    db.prepare(`SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC`),
  ];
  if (!options?.preloadedSettings) {
    preQueries.push(db.prepare(`SELECT key, value FROM system_settings`));
  }

  const batchRes = await db.batch(preQueries);
  const todayGeneratedStart = Number(
    (batchRes[0].results[0] as { cnt?: number } | undefined)?.cnt ?? 0
  );
  const channels = (batchRes[1].results as unknown as Channel[]) ?? [];
  const settings =
    options?.preloadedSettings ??
    parseSettingsRows(
      (batchRes[2]?.results as unknown as Array<{ key: string; value: string }>) ?? [],
      env
    );

  const dailyLimit = settings.approval_daily_limit;

  const makeEmptyResult = (skippedReason?: string): AutoApprovalRunResult => ({
    todayDate,
    generatedCount: 0,
    todayGeneratedCount: todayGeneratedStart,
    dailyLimit,
    remainingDaily: Math.max(0, dailyLimit - todayGeneratedStart),
    skippedReason,
    errors: [],
    items: [],
  });

  if (!env.GEMINI_API_KEY?.trim()) {
    return makeEmptyResult("未設定 GEMINI_API_KEY");
  }
  if (!options?.manual && !settings.approval_auto_enabled) {
    return makeEmptyResult("自動審批生成未啟用");
  }

  const plan = resolveApprovalBatchPlan({
    sourceIds: settings.approval_source_ids,
    dailyLimit,
    todayGeneratedCount: todayGeneratedStart,
    maxBatch:
      options?.maxBatch ??
      (options?.manual ? MAX_AUTO_APPROVAL_MANUAL_BATCH : MAX_AUTO_APPROVAL_PER_CRON),
  });

  if (plan.eligibleSourceIds.length === 0) {
    return makeEmptyResult("尚未勾選自動生成的資料來源白名單");
  }
  if (plan.remainingDaily <= 0 || plan.batchSize <= 0) {
    return makeEmptyResult(`已達今日自動生成上限（${todayGeneratedStart}/${dailyLimit}）`);
  }

  const cutoffIso = getVancouverRetentionCutoffIso(1, now);
  const tomorrowStartIso = getVancouverTomorrowStartUtcIso(now);
  const sourcePlaceholders = plan.eligibleSourceIds.map(() => "?").join(",");

  const { results: candidates } = await db
    .prepare(
      `SELECT f.*,
              ds.name AS source_name,
              ds.type AS source_type,
              ds.url AS source_feed_url,
              ds.category AS source_category,
              ds.channel_id AS source_channel_id
       FROM feed_items f
       LEFT JOIN data_sources ds ON ds.id = f.source_id
       WHERE f.is_deleted = 0
         AND f.is_event = 0
         AND f.status = 'new'
         AND f.source_id IN (${sourcePlaceholders})
         AND COALESCE(f.published_at, f.fetched_at) >= ?
         AND COALESCE(f.published_at, f.fetched_at) < ?
         AND NOT EXISTS (
           SELECT 1 FROM approval_queue aq WHERE aq.feed_item_id = f.id
         )
       ORDER BY COALESCE(f.published_at, f.fetched_at) DESC
       LIMIT ?`
    )
    .bind(...plan.eligibleSourceIds, cutoffIso, tomorrowStartIso, plan.batchSize)
    .all<CandidateFeedRow>();

  if (candidates.length === 0) {
    return makeEmptyResult("目前白名單來源沒有待生成的新資訊");
  }

  const createdItems: ApprovalItem[] = [];
  const errors: string[] = [];

  for (const rawItem of candidates) {
    const normalizedUrl =
      rawItem.source_feed_url && rawItem.url
        ? resolveUrl(rawItem.url, rawItem.source_feed_url) ?? rawItem.url
        : rawItem.url;

    const item: FeedItem = {
      ...rawItem,
      url: normalizedUrl,
    };

    const effectiveChannelId = item.channel_id || rawItem.source_channel_id || null;
    const targetChannel =
      (effectiveChannelId ? channels.find((c) => c.id === effectiveChannelId) ?? null : null) ??
      inferChannelForSourceCategory(rawItem.source_category, channels);

      const enriched = await enrichApprovalFeedItem(item);

    const sourceUrl = item.affiliate_url || item.url;
    const includeSourceUrl = Boolean(
      (settings.approval_include_source_url || Boolean(item.affiliate_url)) && sourceUrl
    );
    const linkInFirstReply = Boolean(includeSourceUrl && settings.approval_link_in_first_reply);
    const topicTag = settings.approval_topic_tag?.trim() || DEFAULT_TOPIC_TAG;

    try {
      const generated = await generateThreadsPostWithGemini(db, env, {
        item: enriched.enrichedItem,
        channel: targetChannel,
        includeSourceUrl: includeSourceUrl && !linkInFirstReply,
        customInstruction: settings.approval_custom_instruction || undefined,
        articleEnriched: enriched.articleEnriched,
        isEvent: false,
        preloadedSettings: settings,
      });

      const fileSearchIndicator = generated.fileSearchUsed
        ? Math.max(1, generated.fileSearchChunks)
        : 0;

      const approvalId = `apr_${crypto.randomUUID()}`;
      const ts = new Date().toISOString();
      const writeBatch: D1PreparedStatement[] = [
        db
          .prepare(
            `INSERT OR IGNORE INTO approval_queue (
              id, feed_item_id, source_id, source_name, feed_title, feed_url,
              channel_id, content, media_type, image_url,
              topic_tag, source_url, include_source_url, link_in_first_reply, status, generated_date,
              model, past_posts_used, article_enriched, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'TEXT', ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            approvalId,
            item.id,
            item.source_id,
            item.source_name ?? "",
            item.title,
            item.url,
            targetChannel?.id ?? null,
            generated.content,
            item.image_url ?? null,
            topicTag,
            sourceUrl || null,
            includeSourceUrl ? 1 : 0,
            linkInFirstReply ? 1 : 0,
            todayDate,
            generated.model,
            fileSearchIndicator,
            enriched.articleEnriched ? 1 : 0,
            ts,
            ts
          ),
      ];

      if (enriched.newlyFetchedArticle && enriched.nextMetadataJson) {
        writeBatch.push(
          db
            .prepare(`UPDATE feed_items SET metadata_json = ? WHERE id = ?`)
            .bind(enriched.nextMetadataJson, item.id)
        );
      }

      const batchRes = await db.batch(writeBatch);
      const insertedChanges = batchRes[0]?.meta?.changes;
      if (insertedChanges !== undefined && Number(insertedChanges) === 0) {
        continue;
      }

      createdItems.push({
        id: approvalId,
        feed_item_id: item.id,
        source_id: item.source_id,
        source_name: item.source_name ?? "",
        feed_title: item.title,
        feed_url: item.url,
        channel_id: targetChannel?.id ?? null,
        channel_name: targetChannel?.name ?? null,
        content: generated.content,
        media_type: "TEXT",
        image_url: item.image_url ?? null,
        topic_tag: topicTag,
        source_url: sourceUrl || null,
        include_source_url: includeSourceUrl ? 1 : 0,
        link_in_first_reply: linkInFirstReply ? 1 : 0,
        status: "pending",
        generated_date: todayDate,
        model: generated.model,
        past_posts_used: fileSearchIndicator,
        article_enriched: enriched.articleEnriched ? 1 : 0,
        created_at: ts,
        updated_at: ts,
        resolved_at: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${item.title.slice(0, 40)}: ${msg}`);
      // Stop immediately on Gemini 429 rate-limit / quota errors to avoid cascading failures
      if (/HTTP\s*429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
        break;
      }
    }
  }

  const todayGeneratedTotal = todayGeneratedStart + createdItems.length;
  if (createdItems.length > 0 || errors.length > 0) {
    await writeLog(
      db,
      errors.length > 0 ? "warn" : "success",
      "gemini",
      `審批自動生成完成：新增 ${createdItems.length} 則待審批帖文（今日 ${todayGeneratedTotal}/${dailyLimit}）${
        errors.length > 0 ? `；失敗 ${errors.length} 則` : ""
      }`,
      {
        manual: Boolean(options?.manual),
        generatedCount: createdItems.length,
        todayGeneratedCount: todayGeneratedTotal,
        dailyLimit,
        errors: errors.slice(0, 3),
      }
    );
  }

  return {
    todayDate,
    generatedCount: createdItems.length,
    todayGeneratedCount: todayGeneratedTotal,
    dailyLimit,
    remainingDaily: Math.max(0, dailyLimit - todayGeneratedTotal),
    errors,
    items: createdItems,
  };
}

async function enrichApprovalFeedItem(item: FeedItem): Promise<{
  enrichedItem: FeedItem;
  articleEnriched: boolean;
  newlyFetchedArticle: boolean;
  nextMetadataJson: string | null;
}> {
  let parsedMeta: Record<string, unknown> = {};
  let cachedArticleText = "";
  try {
    parsedMeta = JSON.parse(item.metadata_json || "{}") as Record<string, unknown>;
    if (
      typeof parsedMeta.articleText === "string" &&
      parsedMeta.articleText.trim().length >= 120
    ) {
      cachedArticleText = parsedMeta.articleText.trim();
    }
  } catch {
    parsedMeta = {};
  }

  let articleText = cachedArticleText;
  let newlyFetchedArticle = false;
  if (!articleText && item.summary.trim().length < 1800 && canEnrichFeedArticle(item.url)) {
    const fetched = await fetchPageContentForGemini(item.url, 5_500).catch(() => null);
    if (fetched?.bodyText && fetched.bodyText.trim().length >= 100) {
      articleText = fetched.bodyText.trim().slice(0, 4500);
      newlyFetchedArticle = true;
    }
  }

  const articleEnriched = Boolean(articleText);
  return {
    enrichedItem: articleEnriched ? { ...item, summary: articleText } : item,
    articleEnriched,
    newlyFetchedArticle,
    nextMetadataJson: newlyFetchedArticle ? JSON.stringify({ ...parsedMeta, articleText }) : null,
  };
}

export interface RegenerateApprovalResult {
  item: ApprovalItem;
  model: string;
  articleEnriched: boolean;
  fileSearchUsed: boolean;
  fileSearchChunks: number;
}

/**
 * Quickly regenerates an existing pending approval item's Threads post copy in place
 * using its underlying feed article, current channel/link settings, and Gemini settings.
 * Does not consume an extra daily approval quota slot.
 */
export async function regenerateApprovalItem(
  db: D1Database,
  env: WorkerEnv,
  approvalId: string,
  overrides?: {
    channelId?: string | null;
    includeSourceUrl?: boolean;
    linkInFirstReply?: boolean;
    customInstruction?: string;
  }
): Promise<RegenerateApprovalResult | null> {
  const [existingBatch, channelsBatch, settingsBatch] = await db.batch([
    db
      .prepare(`SELECT * FROM approval_queue WHERE id = ? AND status = 'pending'`)
      .bind(approvalId),
    db.prepare(`SELECT * FROM channels ORDER BY sort_order ASC, created_at ASC`),
    db.prepare(`SELECT key, value FROM system_settings`),
  ]);

  const existing = (existingBatch.results[0] as unknown as ApprovalItem | undefined) ?? null;
  if (!existing) return null;

  const channels = (channelsBatch.results as unknown as Channel[]) ?? [];
  const settings = parseSettingsRows(
    (settingsBatch.results as unknown as Array<{ key: string; value: string }>) ?? [],
    env
  );

  if (!env.GEMINI_API_KEY?.trim()) {
    throw new Error("未設定 GEMINI_API_KEY，無法重新生成帖文");
  }

  const rawFeed = await db
    .prepare(
      `SELECT f.*,
              ds.name AS source_name,
              ds.type AS source_type,
              ds.url AS source_feed_url,
              ds.category AS source_category,
              ds.channel_id AS source_channel_id
       FROM feed_items f
       LEFT JOIN data_sources ds ON ds.id = f.source_id
       WHERE f.id = ?`
    )
    .bind(existing.feed_item_id)
    .first<CandidateFeedRow>();

  const hasFeedRow = Boolean(rawFeed);
  const normalizedUrl =
    rawFeed?.source_feed_url && rawFeed.url
      ? resolveUrl(rawFeed.url, rawFeed.source_feed_url) ?? rawFeed.url
      : rawFeed?.url || existing.feed_url;

  const baseFeedItem: FeedItem = rawFeed
    ? {
        ...rawFeed,
        url: normalizedUrl,
      }
    : {
        id: existing.feed_item_id,
        source_id: existing.source_id,
        source_name: existing.source_name,
        channel_id: existing.channel_id,
        external_id: null,
        dedupe_hash: "",
        title_fingerprint: "",
        title: existing.feed_title,
        summary: "",
        url: normalizedUrl,
        affiliate_url: existing.source_url,
        image_url: existing.image_url,
        author: null,
        price_text: null,
        metadata_json: "{}",
        published_at: existing.created_at,
        fetched_at: existing.created_at,
        status: "new",
        is_deleted: 0,
      };

  const requestedChannelId =
    overrides?.channelId !== undefined ? overrides.channelId || null : existing.channel_id;
  const targetChannel =
    (requestedChannelId ? channels.find((c) => c.id === requestedChannelId) ?? null : null) ??
    (overrides?.channelId === undefined
      ? (baseFeedItem.channel_id || rawFeed?.source_channel_id
          ? channels.find(
              (c) => c.id === (baseFeedItem.channel_id || rawFeed?.source_channel_id)
            ) ?? null
          : null) ?? inferChannelForSourceCategory(rawFeed?.source_category, channels)
      : null);

  const enriched = await enrichApprovalFeedItem(baseFeedItem);

  const effectiveSourceUrl = existing.source_url?.trim() || baseFeedItem.affiliate_url || normalizedUrl || null;
  const includeSourceUrl =
    overrides?.includeSourceUrl !== undefined
      ? Boolean(overrides.includeSourceUrl && effectiveSourceUrl)
      : Boolean(existing.include_source_url && effectiveSourceUrl);
  const linkInFirstReply =
    !includeSourceUrl
      ? false
      : overrides?.linkInFirstReply !== undefined
        ? Boolean(overrides.linkInFirstReply)
        : Boolean(existing.link_in_first_reply);

  const customInstruction =
    overrides?.customInstruction !== undefined
      ? overrides.customInstruction.trim() || undefined
      : settings.approval_custom_instruction || undefined;

  const generated = await generateThreadsPostWithGemini(db, env, {
    item: enriched.enrichedItem,
    channel: targetChannel,
    includeSourceUrl: includeSourceUrl && !linkInFirstReply,
    customInstruction,
    articleEnriched: enriched.articleEnriched,
    isEvent: false,
    preloadedSettings: settings,
  });

  const fileSearchIndicator = generated.fileSearchUsed
    ? Math.max(1, generated.fileSearchChunks)
    : 0;
  const ts = new Date().toISOString();

  const writeBatch: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE approval_queue
         SET channel_id = ?,
             content = ?,
             include_source_url = ?,
             link_in_first_reply = ?,
             model = ?,
             past_posts_used = ?,
             article_enriched = ?,
             updated_at = ?
         WHERE id = ? AND status = 'pending'`
      )
      .bind(
        targetChannel?.id ?? null,
        generated.content,
        includeSourceUrl ? 1 : 0,
        linkInFirstReply ? 1 : 0,
        generated.model,
        fileSearchIndicator,
        enriched.articleEnriched ? 1 : 0,
        ts,
        approvalId
      ),
  ];

  if (hasFeedRow && enriched.newlyFetchedArticle && enriched.nextMetadataJson) {
    writeBatch.push(
      db
        .prepare(`UPDATE feed_items SET metadata_json = ? WHERE id = ?`)
        .bind(enriched.nextMetadataJson, baseFeedItem.id)
    );
  }

  await db.batch(writeBatch);

  const updatedItem: ApprovalItem = {
    ...existing,
    channel_id: targetChannel?.id ?? null,
    channel_name: targetChannel?.name ?? null,
    content: generated.content,
    include_source_url: includeSourceUrl ? 1 : 0,
    link_in_first_reply: linkInFirstReply ? 1 : 0,
    model: generated.model,
    past_posts_used: fileSearchIndicator,
    article_enriched: enriched.articleEnriched ? 1 : 0,
    updated_at: ts,
  };

  return {
    item: updatedItem,
    model: generated.model,
    articleEnriched: enriched.articleEnriched,
    fileSearchUsed: generated.fileSearchUsed,
    fileSearchChunks: generated.fileSearchChunks,
  };
}

