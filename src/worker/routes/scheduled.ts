import { Hono } from "hono";
import { DEFAULT_TOPIC_TAG, type ApprovalItem } from "../../shared/types";
import { writeLog } from "../lib/logger";
import { getVancouverDateString } from "../lib/time";
import type { WorkerEnv } from "../types";
import {
  executeScheduledPostRow,
  mapScheduledPostRow,
  type ScheduledPostRow,
} from "../services/scheduler";

const scheduledRoutes = new Hono<{ Bindings: WorkerEnv }>();

function parseScheduledTimestamp(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

// List scheduled posts (pending/publishing/failed first, plus recent 20 published/cancelled)
scheduledRoutes.get("/", async (c) => {
  const statusFilter = c.req.query("status")?.trim() || "";
  try {
    let sql = `
      SELECT sp.*, ch.name AS channel_name
      FROM scheduled_posts sp
      LEFT JOIN channels ch ON ch.id = sp.channel_id
    `;
    const params: unknown[] = [];
    if (statusFilter && ["pending", "publishing", "published", "failed", "cancelled"].includes(statusFilter)) {
      sql += ` WHERE sp.status = ?`;
      params.push(statusFilter);
    } else {
      sql += ` WHERE sp.status IN ('pending', 'publishing', 'failed')
               OR (sp.status = 'published' AND sp.published_at >= datetime('now', '-3 days'))`;
    }
    sql += ` ORDER BY
      CASE sp.status
        WHEN 'publishing' THEN 0
        WHEN 'pending' THEN 1
        WHEN 'failed' THEN 2
        ELSE 3
      END ASC,
      sp.scheduled_for ASC
      LIMIT 100`;

    const { results } = await c.env.DB.prepare(sql).bind(...params).all<ScheduledPostRow>();
    const items = results.map(mapScheduledPostRow);
    const pendingCount = items.filter((it) => it.status === "pending" || it.status === "publishing").length;
    return c.json({ items, pendingCount });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err), items: [], pendingCount: 0 },
      500
    );
  }
});

// Create a single scheduled post
scheduledRoutes.post("/", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    scheduled_for?: string;
    content?: string;
    channel_id?: string | null;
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
    feed_item_id?: string | null;
    approval_id?: string | null;
    flipp_flyer_id?: string | null;
    amazon_deal_id?: string | null;
    amazon_publish?: Record<string, unknown> | null;
  } | null;

  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }

  const content = body.content?.trim() ?? "";
  if (!content) {
    return c.json({ error: "帖文內容不能為空" }, 400);
  }

  const scheduledForIso = parseScheduledTimestamp(body.scheduled_for);
  if (!scheduledForIso) {
    return c.json({ error: "請選擇有效的排程發佈時間" }, 400);
  }

  const rawImages =
    Array.isArray(body.image_urls) && body.image_urls.length > 0
      ? body.image_urls
      : body.image_url?.trim()
        ? [body.image_url.trim()]
        : [];
  const cleanImages =
    body.media_type === "IMAGE"
      ? [
          ...new Set(
            rawImages.map((u) => String(u ?? "").trim()).filter((u) => /^https?:\/\//i.test(u))
          ),
        ].slice(0, 20)
      : [];
  const mediaType: "TEXT" | "IMAGE" = cleanImages.length > 0 ? "IMAGE" : "TEXT";

  const cleanReplies = Array.isArray(body.thread_replies)
    ? body.thread_replies.map((r) => String(r ?? "").trim()).filter(Boolean).slice(0, 5)
    : [];
  for (let i = 0; i < cleanReplies.length; i++) {
    if (cleanReplies[i].length > 500) {
      return c.json(
        { error: `第 ${i + 2} 則串文長度為 ${cleanReplies[i].length} 字元，不可超過 500 字元` },
        400
      );
    }
  }

  const id = `sched_${crypto.randomUUID()}`;
  const nowIso = new Date().toISOString();
  const approvalId = body.approval_id?.trim() || null;

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO scheduled_posts (
        id, scheduled_for, status, channel_id, content, media_type,
        image_urls_json, link_attachment, topic_tag, source_url,
        include_source_url, link_in_first_reply, source_url_prefix,
        thread_replies_json, feed_item_id, approval_id, flipp_flyer_id,
        amazon_deal_id, amazon_publish_json, attempts, created_at, updated_at
      ) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).bind(
      id,
      scheduledForIso,
      body.channel_id?.trim() || null,
      content,
      mediaType,
      JSON.stringify(cleanImages),
      body.link_attachment?.trim() || null,
      body.topic_tag?.trim() || DEFAULT_TOPIC_TAG,
      body.source_url?.trim() || null,
      body.include_source_url ? 1 : 0,
      body.link_in_first_reply ? 1 : 0,
      body.source_url_prefix?.trim() || null,
      JSON.stringify(cleanReplies),
      body.feed_item_id?.trim() || null,
      approvalId,
      body.flipp_flyer_id?.trim() || null,
      body.amazon_deal_id?.trim() || null,
      body.amazon_publish ? JSON.stringify(body.amazon_publish) : null,
      nowIso,
      nowIso
    ),
  ];

  // Mark linked approval item resolved so it leaves the pending approval queue immediately
  if (approvalId) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE approval_queue
         SET status = 'published', resolved_at = COALESCE(resolved_at, ?), updated_at = ?
         WHERE id = ? AND status = 'pending'`
      ).bind(nowIso, nowIso, approvalId)
    );
  }

  await c.env.DB.batch(stmts);

  const saved = await c.env.DB.prepare(
    `SELECT sp.*, ch.name AS channel_name
     FROM scheduled_posts sp
     LEFT JOIN channels ch ON ch.id = sp.channel_id
     WHERE sp.id = ?`
  )
    .bind(id)
    .first<ScheduledPostRow>();

  await writeLog(
    c.env.DB,
    "info",
    "threads",
    `已加入排程發佈佇列（預計 ${scheduledForIso}）`,
    { scheduledId: id, approvalId }
  );

  return c.json({ ok: true, item: saved ? mapScheduledPostRow(saved) : null }, 201);
});

// Batch-schedule multiple pending approval items with staggered intervals
scheduledRoutes.post("/batch-from-approvals", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    approvalIds?: string[];
    startAt?: string;
    intervalMinutes?: number;
  } | null;

  if (!body || !Array.isArray(body.approvalIds) || body.approvalIds.length === 0) {
    return c.json({ error: "請至少勾選一則待審批帖文" }, 400);
  }

  const uniqueIds = [...new Set(body.approvalIds.map((x) => String(x ?? "").trim()).filter(Boolean))].slice(
    0,
    30
  );
  if (uniqueIds.length === 0) {
    return c.json({ error: "請至少勾選一則待審批帖文" }, 400);
  }

  const startIso = parseScheduledTimestamp(body.startAt);
  if (!startIso) {
    return c.json({ error: "請選擇有效的開始排程時間" }, 400);
  }
  const startMs = Date.parse(startIso);
  const intervalMinutes = Math.max(10, Math.min(360, Math.round(Number(body.intervalMinutes ?? 60) || 60)));

  const placeholders = uniqueIds.map(() => "?").join(",");
  const { results: approvalRows } = await c.env.DB.prepare(
    `SELECT * FROM approval_queue WHERE status = 'pending' AND id IN (${placeholders})`
  )
    .bind(...uniqueIds)
    .all<ApprovalItem>();

  // Preserve the caller's selection order
  const rowById = new Map(approvalRows.map((r) => [r.id, r]));
  const orderedRows = uniqueIds
    .map((id) => rowById.get(id))
    .filter((r): r is ApprovalItem => Boolean(r));

  if (orderedRows.length === 0) {
    return c.json({ error: "找不到可排程的待審批項目（可能已處理或過期）" }, 404);
  }

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  const scheduledIds: string[] = [];

  orderedRows.forEach((apr, idx) => {
    const schedId = `sched_${crypto.randomUUID()}`;
    scheduledIds.push(schedId);
    const slotIso = new Date(startMs + idx * intervalMinutes * 60_000).toISOString();
    const images = apr.media_type === "IMAGE" && apr.image_url?.trim() ? [apr.image_url.trim()] : [];
    const mediaType: "TEXT" | "IMAGE" = images.length > 0 ? "IMAGE" : "TEXT";

    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO scheduled_posts (
          id, scheduled_for, status, channel_id, content, media_type,
          image_urls_json, link_attachment, topic_tag, source_url,
          include_source_url, link_in_first_reply, source_url_prefix,
          thread_replies_json, feed_item_id, approval_id, flipp_flyer_id,
          amazon_deal_id, amazon_publish_json, attempts, created_at, updated_at
        ) VALUES (?, ?, 'pending', ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, '[]', ?, ?, NULL, NULL, NULL, 0, ?, ?)`
      ).bind(
        schedId,
        slotIso,
        apr.channel_id ?? null,
        apr.content,
        mediaType,
        JSON.stringify(images),
        apr.topic_tag?.trim() || DEFAULT_TOPIC_TAG,
        apr.source_url ?? null,
        apr.include_source_url ? 1 : 0,
        apr.link_in_first_reply ? 1 : 0,
        apr.feed_item_id ?? null,
        apr.id,
        nowIso,
        nowIso
      )
    );
    stmts.push(
      c.env.DB.prepare(
        `UPDATE approval_queue
         SET status = 'published', resolved_at = COALESCE(resolved_at, ?), updated_at = ?
         WHERE id = ? AND status = 'pending'`
      ).bind(nowIso, nowIso, apr.id)
    );
  });

  await c.env.DB.batch(stmts);

  const todayDate = getVancouverDateString();
  const countsRow = await c.env.DB.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_cnt,
       COALESCE(SUM(CASE WHEN status IN ('pending', 'published') THEN 1 ELSE 0 END), 0) AS today_cnt
     FROM approval_queue
     WHERE generated_date = ?`
  )
    .bind(todayDate)
    .first<{ pending_cnt?: number; today_cnt?: number }>();

  await writeLog(
    c.env.DB,
    "success",
    "threads",
    `批次排程 ${orderedRows.length} 則審批帖文（起點 ${startIso}，每 ${intervalMinutes} 分鐘發佈 1 則）`,
    { scheduledIds, intervalMinutes }
  );

  return c.json({
    ok: true,
    scheduledCount: orderedRows.length,
    scheduledIds,
    pendingApprovalsCount: Number(countsRow?.pending_cnt ?? 0),
    todayApprovalGeneratedCount: Number(countsRow?.today_cnt ?? 0),
  });
});

// Reschedule or edit a pending/failed scheduled post
scheduledRoutes.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT * FROM scheduled_posts WHERE id = ?`)
    .bind(id)
    .first<ScheduledPostRow>();
  if (!existing) {
    return c.json({ error: "找不到該排程帖文" }, 404);
  }
  if (existing.status !== "pending" && existing.status !== "failed") {
    return c.json({ error: "僅可修改等待中或失敗的排程帖文" }, 400);
  }

  const body = (await c.req.json().catch(() => null)) as {
    scheduled_for?: string;
    content?: string;
  } | null;
  if (!body || typeof body !== "object") {
    return c.json({ error: "請求內容必須為有效的 JSON 格式" }, 400);
  }

  let nextScheduledFor = existing.scheduled_for;
  if (body.scheduled_for !== undefined) {
    const parsed = parseScheduledTimestamp(body.scheduled_for);
    if (!parsed) {
      return c.json({ error: "請提供有效的排程時間" }, 400);
    }
    nextScheduledFor = parsed;
  }

  const nextContent =
    body.content !== undefined ? body.content.trim() : existing.content;
  if (!nextContent) {
    return c.json({ error: "帖文內容不能為空" }, 400);
  }

  const nowIso = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE scheduled_posts
     SET scheduled_for = ?,
         content = ?,
         status = 'pending',
         error_message = NULL,
         updated_at = ?
     WHERE id = ?`
  )
    .bind(nextScheduledFor, nextContent, nowIso, id)
    .run();

  const updated = await c.env.DB.prepare(
    `SELECT sp.*, ch.name AS channel_name
     FROM scheduled_posts sp
     LEFT JOIN channels ch ON ch.id = sp.channel_id
     WHERE sp.id = ?`
  )
    .bind(id)
    .first<ScheduledPostRow>();

  return c.json({ ok: true, item: updated ? mapScheduledPostRow(updated) : null });
});

// Immediately publish a pending or failed scheduled post
scheduledRoutes.post("/:id/publish-now", async (c) => {
  const id = c.req.param("id");
  const nowIso = new Date().toISOString();
  const claimRes = await c.env.DB.prepare(
    `UPDATE scheduled_posts
     SET status = 'publishing',
         attempts = attempts + 1,
         updated_at = ?
     WHERE id = ? AND status IN ('pending', 'failed')`
  )
    .bind(nowIso, id)
    .run();

  if (Number(claimRes.meta?.changes ?? 0) === 0) {
    return c.json({ error: "該排程帖文不存在、已發佈或正在發佈中" }, 409);
  }

  const row = await c.env.DB.prepare(`SELECT * FROM scheduled_posts WHERE id = ?`)
    .bind(id)
    .first<ScheduledPostRow>();
  if (!row) {
    return c.json({ error: "找不到該排程帖文" }, 404);
  }

  const res = await executeScheduledPostRow(c.env.DB, c.env, row, { maxAttempts: 1 });
  if (!res.ok) {
    return c.json({ ok: false, error: res.error }, res.status);
  }
  return c.json({
    ok: true,
    post: res.post,
    threadsPostId: res.threadsPostId,
    permalink: res.permalink,
  });
});

// Delete / cancel a scheduled post (and restore linked today's approval item if it wasn't published yet)
scheduledRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(`SELECT * FROM scheduled_posts WHERE id = ?`)
    .bind(id)
    .first<ScheduledPostRow>();
  if (!existing) {
    return c.json({ error: "找不到該排程帖文" }, 404);
  }

  const nowIso = new Date().toISOString();
  const todayDate = getVancouverDateString();
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(`DELETE FROM scheduled_posts WHERE id = ?`).bind(id),
  ];

  // If cancelling an unpublished scheduled post created from today's approval queue, restore it to pending
  if (
    existing.approval_id &&
    (existing.status === "pending" || existing.status === "failed")
  ) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE approval_queue
         SET status = 'pending', resolved_at = NULL, updated_at = ?
         WHERE id = ? AND status = 'published' AND generated_date = ?`
      ).bind(nowIso, existing.approval_id, todayDate)
    );
  }

  await c.env.DB.batch(stmts);
  return c.json({ ok: true, deletedId: id, restoredApprovalId: existing.approval_id ?? null });
});

export { scheduledRoutes };
