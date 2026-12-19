import type { LogCategory, LogLevel } from "../../shared/types";
import { getVancouverRetentionCutoffIso } from "./time";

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

/**
 * Computes the UTC ISO cutoff timestamp for system_logs retention using Vancouver calendar days:
 * - retentionDays = 1 => today 00:00:00 America/Vancouver (today only)
 * - retentionDays = 3 => 2 calendar days ago 00:00:00 America/Vancouver (today + past 2 days)
 */
export function getLogRetentionCutoffIso(
  retentionDays: number,
  now: Date = new Date()
): string {
  const safeDays = Math.max(1, Math.min(30, Math.floor(retentionDays || 1)));
  return getVancouverRetentionCutoffIso(safeDays, now);
}

export async function pruneExpiredLogs(
  db: D1Database,
  retentionDays: number,
  now: Date = new Date()
): Promise<number> {
  const cutoff = getLogRetentionCutoffIso(retentionDays, now);
  const res = await db
    .prepare(`DELETE FROM system_logs WHERE created_at < ?`)
    .bind(cutoff)
    .run();
  return res.meta.changes ?? 0;
}
