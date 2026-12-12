import type { LogCategory, LogLevel } from "../../shared/types";

export async function writeLog(
  db: D1Database,
  level: LogLevel,
  category: LogCategory,
  message: string,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  const id = `log_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  const payload = {
    level,
    category,
    message,
    ...metadata,
    timestamp: createdAt,
  };

  // Structured JSON logging for Cloudflare Workers Observability Logs
  if (level === "error") {
    console.error(JSON.stringify(payload));
  } else {
    console.log(JSON.stringify(payload));
  }

  try {
    await db
      .prepare(
        `INSERT INTO system_logs (id, level, category, message, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(id, level, category, message, JSON.stringify(metadata), createdAt)
      .run();
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "Failed to persist system log to D1",
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }
}

export async function pruneExpiredLogs(
  db: D1Database,
  retentionDays: number
): Promise<number> {
  const safeDays = Math.max(1, Math.min(365, Math.floor(retentionDays)));
  const cutoff = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString();
  const res = await db
    .prepare(`DELETE FROM system_logs WHERE created_at < ?`)
    .bind(cutoff)
    .run();
  return res.meta.changes ?? 0;
}
