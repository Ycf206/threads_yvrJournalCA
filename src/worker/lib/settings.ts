import { decryptSecret, encryptSecret, sha256Hex } from "./crypto";
import {
  DEFAULT_AMAZON_WRITING_RULES,
  DEFAULT_EVENT_WRITING_RULES,
  DEFAULT_FLYER_WRITING_RULES,
  DEFAULT_TOPIC_TAG,
  DEFAULT_WRITING_RULES,
  type EmojiLevel,
  type PostTone,
  type ThinkingLevel,
} from "../../shared/types";
import type { WorkerEnv } from "../types";

export interface SettingsMap {
  crawler_enabled: boolean;
  log_retention_days: number;
  feed_retention_days: number;
  threads_sync_limit: number;
  gemini_model: string;
  gemini_thinking_level: ThinkingLevel;
  gemini_use_past_posts: boolean;
  gemini_past_posts_limit: number;
  gemini_default_tone: PostTone;
  gemini_default_emoji: EmojiLevel;
  gemini_default_max_length: number;
  gemini_writing_rules: string[];
  amazon_style_reference: string;
  amazon_writing_rules: string[];
  event_style_reference: string;
  event_writing_rules: string[];
  flyer_style_reference: string;
  flyer_writing_rules: string[];
  approval_auto_enabled: boolean;
  approval_source_ids: string[];
  approval_daily_limit: number;
  approval_tone: PostTone;
  approval_emoji: EmojiLevel;
  approval_include_source_url: boolean;
  approval_topic_tag: string;
  approval_custom_instruction: string;
  auto_refresh_threads_token: boolean;
  max_sources_per_cron: number;
  threads_token_encrypted: string | null;
  threads_token_refreshed_at: string | null;
  threads_token_expires_at: string | null;
  threads_env_token_hash: string | null;
  threads_username: string | null;
}

const VALID_THINKING_LEVELS: readonly ThinkingLevel[] = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

const VALID_TONES: readonly PostTone[] = ["casual", "serious"];

function parseThinkingLevel(raw: string | undefined, fallback: ThinkingLevel): ThinkingLevel {
  const lower = (raw ?? "").toLowerCase() as ThinkingLevel;
  return VALID_THINKING_LEVELS.includes(lower) ? lower : fallback;
}

function parseTone(raw: string | undefined, fallback: PostTone): PostTone {
  const lower = (raw ?? "").toLowerCase();
  if (lower === "serious") return "serious";
  if (lower === "casual" || lower === "concise" || lower === "energetic") return "casual";
  return VALID_TONES.includes(fallback) ? fallback : "casual";
}

function parseEmoji(raw: string | undefined, fallback: EmojiLevel): EmojiLevel {
  const lower = (raw ?? "").toLowerCase();
  if (lower === "none") return "none";
  if (lower === "light" || lower === "moderate" || lower === "high") return "light";
  return fallback === "none" ? "none" : "light";
}

function parseWritingRules(rawJson: string | undefined, legacyInstruction: string | undefined): string[] {
  if (rawJson !== undefined) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        return parsed.map((x) => String(x).trim()).filter(Boolean);
      }
    } catch {
      // fall through
    }
  }
  const base = [...DEFAULT_WRITING_RULES];
  if (legacyInstruction?.trim()) {
    base.push(legacyInstruction.trim());
  }
  return base;
}

function parseAmazonWritingRules(rawJson: string | undefined): string[] {
  if (rawJson !== undefined) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        return parsed.map((x) => String(x).trim()).filter(Boolean);
      }
    } catch {
      // fall through
    }
  }
  return [...DEFAULT_AMAZON_WRITING_RULES];
}

function parseStringArrayJson(rawJson: string | undefined): string[] {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed)) {
      return [...new Set(parsed.map((x) => String(x).trim()).filter(Boolean))];
    }
  } catch {
    // ignore malformed JSON
  }
  return [];
}

function parseEventWritingRules(rawJson: string | undefined): string[] {
  if (rawJson !== undefined) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        return parsed.map((x) => String(x).trim()).filter(Boolean);
      }
    } catch {
      // fall through
    }
  }
  return [...DEFAULT_EVENT_WRITING_RULES];
}

function parseFlyerWritingRules(rawJson: string | undefined): string[] {
  if (rawJson !== undefined) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        return parsed.map((x) => String(x).trim()).filter(Boolean);
      }
    } catch {
      // fall through
    }
  }
  return [...DEFAULT_FLYER_WRITING_RULES];
}

export function parseSettingsRows(
  rows: Array<{ key: string; value: string }>,
  env: Partial<Pick<WorkerEnv, "GEMINI_DEFAULT_MODEL" | "GEMINI_DEFAULT_THINKING_LEVEL">>
): SettingsMap {
  const raw = new Map<string, string>();
  for (const row of rows) {
    raw.set(row.key, row.value);
  }

  const rawFeedDays = Number(raw.get("feed_retention_days") ?? "1") || 1;
  const feedRetentionDays = rawFeedDays >= 3 ? 3 : 1;

  const rawLogDays = Number(raw.get("log_retention_days") ?? "3") || 3;
  const logRetentionDays = rawLogDays <= 1 ? 1 : 3;

  return {
    crawler_enabled: (raw.get("crawler_enabled") ?? "true") === "true",
    log_retention_days: logRetentionDays,
    feed_retention_days: feedRetentionDays,
    threads_sync_limit: Math.max(10, Math.min(100, Number(raw.get("threads_sync_limit") ?? "50") || 50)),
    gemini_model: raw.get("gemini_model") || env.GEMINI_DEFAULT_MODEL || "gemini-4-hydrogen",
    gemini_thinking_level: parseThinkingLevel(
      raw.get("gemini_thinking_level") || env.GEMINI_DEFAULT_THINKING_LEVEL,
      "low"
    ),
    gemini_use_past_posts: (raw.get("gemini_use_past_posts") ?? "true") === "true",
    gemini_past_posts_limit: Math.max(
      10,
      Math.min(100, Number(raw.get("gemini_past_posts_limit") ?? "10") || 10)
    ),
    gemini_default_tone: parseTone(raw.get("gemini_default_tone"), "casual"),
    gemini_default_emoji: parseEmoji(raw.get("gemini_default_emoji"), "light"),
    gemini_default_max_length: Math.max(
      120,
      Math.min(490, Number(raw.get("gemini_default_max_length") ?? "450") || 450)
    ),
    gemini_writing_rules: parseWritingRules(
      raw.get("gemini_writing_rules"),
      raw.get("gemini_default_instruction")
    ),
    amazon_style_reference: raw.get("amazon_style_reference") ?? "",
    amazon_writing_rules: parseAmazonWritingRules(raw.get("amazon_writing_rules")),
    event_style_reference: raw.get("event_style_reference") ?? "",
    event_writing_rules: parseEventWritingRules(raw.get("event_writing_rules")),
    flyer_style_reference: raw.get("flyer_style_reference") ?? "",
    flyer_writing_rules: parseFlyerWritingRules(raw.get("flyer_writing_rules")),
    approval_auto_enabled: (raw.get("approval_auto_enabled") ?? "false") === "true",
    approval_source_ids: parseStringArrayJson(raw.get("approval_source_ids")),
    approval_daily_limit: Math.max(
      1,
      Math.min(50, Number(raw.get("approval_daily_limit") ?? "15") || 15)
    ),
    approval_tone: parseTone(raw.get("approval_tone"), "casual"),
    approval_emoji: parseEmoji(raw.get("approval_emoji"), "light"),
    approval_include_source_url: (raw.get("approval_include_source_url") ?? "false") === "true",
    approval_topic_tag: (raw.get("approval_topic_tag") ?? DEFAULT_TOPIC_TAG).trim() || DEFAULT_TOPIC_TAG,
    approval_custom_instruction: (raw.get("approval_custom_instruction") ?? "").trim().slice(0, 1000),
    auto_refresh_threads_token: (raw.get("auto_refresh_threads_token") ?? "true") === "true",
    max_sources_per_cron: Math.max(1, Math.min(12, Number(raw.get("max_sources_per_cron") ?? "6") || 6)),
    threads_token_encrypted: raw.get("threads_token_encrypted") ?? null,
    threads_token_refreshed_at: raw.get("threads_token_refreshed_at") ?? null,
    threads_token_expires_at: raw.get("threads_token_expires_at") ?? null,
    threads_env_token_hash: raw.get("threads_env_token_hash") ?? null,
    threads_username: raw.get("threads_username") ?? null,
  };
}

export async function getAllSettings(db: D1Database, env: WorkerEnv): Promise<SettingsMap> {
  const { results } = await db
    .prepare(`SELECT key, value FROM system_settings`)
    .all<{ key: string; value: string }>();

  return parseSettingsRows(results, env);
}

export async function upsertSetting(db: D1Database, key: string, value: string): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(key, value, now)
    .run();
}

export async function upsertSettingsBatch(
  db: D1Database,
  entries: Array<[string, string]>
): Promise<void> {
  if (entries.length === 0) return;
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );
  await db.batch(entries.map(([k, v]) => stmt.bind(k, v, now)));
}

export function getMasterEncryptionSecret(env: WorkerEnv): string {
  return env.THREADS_APP_SECRET || env.ADMIN_PASSWORD || "";
}

export async function getEffectiveThreadsToken(
  db: D1Database,
  env: WorkerEnv,
  preloadedSettings?: SettingsMap
): Promise<{
  token: string | null;
  source: "d1_refreshed" | "env_seed" | "missing";
  refreshedAt: string | null;
  expiresAt: string | null;
  username: string | null;
}> {
  const settings = preloadedSettings ?? (await getAllSettings(db, env));
  const masterKey = getMasterEncryptionSecret(env);
  const envToken = env.THREADS_ACCESS_TOKEN?.trim() || "";
  const envTokenHash = envToken ? await sha256Hex(envToken) : null;

  const envTokenRotated = Boolean(
    envTokenHash && settings.threads_env_token_hash && envTokenHash !== settings.threads_env_token_hash
  );

  if (!envTokenRotated && settings.threads_token_encrypted) {
    const decrypted = await decryptSecret(settings.threads_token_encrypted, masterKey);
    if (decrypted) {
      const expiresMs = settings.threads_token_expires_at
        ? Date.parse(settings.threads_token_expires_at)
        : NaN;
      if (!Number.isFinite(expiresMs) || expiresMs > Date.now() + 60_000) {
        return {
          token: decrypted,
          source: "d1_refreshed",
          refreshedAt: settings.threads_token_refreshed_at,
          expiresAt: settings.threads_token_expires_at,
          username: settings.threads_username,
        };
      }
    }
  }

  if (envToken) {
    if (envTokenHash && envTokenHash !== settings.threads_env_token_hash) {
      await upsertSetting(db, "threads_env_token_hash", envTokenHash);
    }
    return {
      token: envToken,
      source: "env_seed",
      refreshedAt: envTokenRotated ? null : settings.threads_token_refreshed_at,
      expiresAt: envTokenRotated ? null : settings.threads_token_expires_at,
      username: settings.threads_username,
    };
  }

  return {
    token: null,
    source: "missing",
    refreshedAt: null,
    expiresAt: null,
    username: settings.threads_username,
  };
}

export async function saveRefreshedThreadsToken(
  db: D1Database,
  env: WorkerEnv,
  token: string,
  expiresInSeconds: number,
  username?: string | null
): Promise<{ refreshedAt: string; expiresAt: string }> {
  const masterKey = getMasterEncryptionSecret(env);
  const encrypted = await encryptSecret(token, masterKey);
  const refreshedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();

  const batch: Array<[string, string]> = [
    ["threads_token_encrypted", encrypted],
    ["threads_token_refreshed_at", refreshedAt],
    ["threads_token_expires_at", expiresAt],
  ];
  if (env.THREADS_ACCESS_TOKEN?.trim()) {
    batch.push(["threads_env_token_hash", await sha256Hex(env.THREADS_ACCESS_TOKEN.trim())]);
  }
  if (username) {
    batch.push(["threads_username", username]);
  }
  await upsertSettingsBatch(db, batch);
  return { refreshedAt, expiresAt };
}
