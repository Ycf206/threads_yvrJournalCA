import { decryptSecret, encryptSecret, sha256Hex } from "./crypto";
import {
  AMAZON_CREATORS_SEARCH_CATEGORIES,
  AMAZON_CURATED_RETENTION_MAX_DAYS,
  DEFAULT_AMAZON_WRITING_RULES,
  DEFAULT_EVENT_WRITING_RULES,
  DEFAULT_FLYER_WRITING_RULES,
  DEFAULT_WALMART_MIN_DISCOUNT,
  DEFAULT_WALMART_WRITING_RULES,
  DEFAULT_WRITING_RULES,
  WALMART_MIN_DISCOUNT_MAX,
  type AmazonCaSearchIndex,
  type ThinkingLevel,
} from "../../shared/types";
import type { WorkerEnv } from "../types";

export interface SettingsMap {
  crawler_enabled: boolean;
  event_cluster_enabled: boolean;
  feed_filter_keywords: string[];
  log_retention_days: number;
  feed_retention_past_days: number;
  feed_retention_days: number;
  threads_sync_limit: number;
  gemini_model: string;
  gemini_thinking_level: ThinkingLevel;
  gemini_default_max_length: number;
  gemini_writing_rules: string[];
  gemini_file_search_store_name: string | null;
  gemini_file_search_doc_name: string | null;
  gemini_file_search_corpus_hash: string | null;
  gemini_file_search_synced_at: string | null;
  gemini_file_search_post_count: number;
  gemini_file_search_last_used_at: string | null;
  gemini_file_search_last_chunks: number;
  gemini_file_search_last_error: string | null;
  amazon_style_reference: string;
  amazon_writing_rules: string[];
  amazon_search_default_category: AmazonCaSearchIndex;
  amazon_search_default_min_discount: number;
  amazon_history_retention_days: number;
  amazon_curated_retention_days: number;
  amazon_creators_enabled: boolean;
  amazon_creators_cooldown_until: string | null;
  amazon_creators_cooldown_reason: "ineligible" | "rate_limit" | "error" | null;
  amazon_creators_last_error: string | null;
  amazon_creators_last_success_at: string | null;
  walmart_default_min_discount: number;
  walmart_history_retention_days: number;
  walmart_style_reference: string;
  walmart_writing_rules: string[];
  event_style_reference: string;
  event_writing_rules: string[];
  flyer_style_reference: string;
  flyer_writing_rules: string[];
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

function parseThinkingLevel(raw: string | undefined, fallback: ThinkingLevel): ThinkingLevel {
  const lower = (raw ?? "").toLowerCase() as ThinkingLevel;
  return VALID_THINKING_LEVELS.includes(lower) ? lower : fallback;
}

export function parseFeedRetentionPastDays(rawVal: string | undefined): number {
  if (rawVal === undefined || rawVal.trim() === "") return 0;
  const n = Math.floor(Number(rawVal));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(30, n));
}

export function parseFeedFilterKeywords(rawJson: string | undefined): string[] {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      const clean = String(item ?? "").trim().slice(0, 120);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= 100) break;
    }
    return out;
  } catch {
    return [];
  }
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

function parseWalmartWritingRules(rawJson: string | undefined): string[] {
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
  return [...DEFAULT_WALMART_WRITING_RULES];
}

export function parseSettingsRows(
  rows: Array<{ key: string; value: string }>,
  env: Partial<Pick<WorkerEnv, "GEMINI_DEFAULT_MODEL" | "GEMINI_DEFAULT_THINKING_LEVEL">>
): SettingsMap {
  const raw = new Map<string, string>();
  for (const row of rows) {
    raw.set(row.key, row.value);
  }

  const feedRetentionPastDays = parseFeedRetentionPastDays(raw.get("feed_retention_past_days"));
  const feedRetentionDays = feedRetentionPastDays + 1;

  const rawLogDays = Number(raw.get("log_retention_days") ?? "3") || 3;
  const logRetentionDays = rawLogDays <= 1 ? 1 : 3;

  return {
    crawler_enabled: (raw.get("crawler_enabled") ?? "true") === "true",
    event_cluster_enabled: (raw.get("event_cluster_enabled") ?? "true") !== "false",
    feed_filter_keywords: parseFeedFilterKeywords(raw.get("feed_filter_keywords")),
    log_retention_days: logRetentionDays,
    feed_retention_past_days: feedRetentionPastDays,
    feed_retention_days: feedRetentionDays,
    threads_sync_limit: raw.get("threads_sync_limit") === "0" ? 0 : 100,
    gemini_model: raw.get("gemini_model") || env.GEMINI_DEFAULT_MODEL || "gemini-4-hydrogen",
    gemini_thinking_level: parseThinkingLevel(
      raw.get("gemini_thinking_level") || env.GEMINI_DEFAULT_THINKING_LEVEL,
      "low"
    ),
    gemini_default_max_length: Math.max(
      120,
      Math.min(490, Number(raw.get("gemini_default_max_length") ?? "450") || 450)
    ),
    gemini_writing_rules: parseWritingRules(
      raw.get("gemini_writing_rules"),
      raw.get("gemini_default_instruction")
    ),
    gemini_file_search_store_name: raw.get("gemini_file_search_store_name")?.trim() || null,
    gemini_file_search_doc_name: raw.get("gemini_file_search_doc_name")?.trim() || null,
    gemini_file_search_corpus_hash: raw.get("gemini_file_search_corpus_hash")?.trim() || null,
    gemini_file_search_synced_at: raw.get("gemini_file_search_synced_at")?.trim() || null,
    gemini_file_search_post_count: Math.max(
      0,
      Number(raw.get("gemini_file_search_post_count") ?? "0") || 0
    ),
    gemini_file_search_last_used_at: raw.get("gemini_file_search_last_used_at")?.trim() || null,
    gemini_file_search_last_chunks: Math.max(
      0,
      Number(raw.get("gemini_file_search_last_chunks") ?? "0") || 0
    ),
    gemini_file_search_last_error: raw.get("gemini_file_search_last_error")?.trim() || null,
    amazon_style_reference: raw.get("amazon_style_reference") ?? "",
    amazon_writing_rules: parseAmazonWritingRules(raw.get("amazon_writing_rules")),
    amazon_search_default_category: (() => {
      const cat = raw.get("amazon_search_default_category")?.trim() || "All";
      const match = AMAZON_CREATORS_SEARCH_CATEGORIES.find((c) => c.value === cat);
      return match ? match.value : "All";
    })(),
    amazon_search_default_min_discount: (() => {
      const rawVal = raw.get("amazon_search_default_min_discount");
      if (rawVal === undefined || rawVal.trim() === "") return 0;
      const n = Math.round(Number(rawVal));
      if (!Number.isFinite(n)) return 0;
      return Math.max(0, Math.min(99, n));
    })(),
    amazon_history_retention_days: (() => {
      const rawVal = raw.get("amazon_history_retention_days");
      if (rawVal === undefined || rawVal.trim() === "") return 90;
      const n = Math.round(Number(rawVal));
      if (!Number.isFinite(n)) return 90;
      return Math.max(0, Math.min(3650, n));
    })(),
    amazon_curated_retention_days: (() => {
      const rawVal = raw.get("amazon_curated_retention_days");
      if (rawVal === undefined || rawVal.trim() === "") return 7;
      const n = Math.round(Number(rawVal));
      if (!Number.isFinite(n)) return 7;
      return Math.max(0, Math.min(AMAZON_CURATED_RETENTION_MAX_DAYS, n));
    })(),
    amazon_creators_enabled: (raw.get("amazon_creators_enabled") ?? "true") !== "false",
    amazon_creators_cooldown_until: raw.get("amazon_creators_cooldown_until")?.trim() || null,
    amazon_creators_cooldown_reason: (() => {
      const r = raw.get("amazon_creators_cooldown_reason")?.trim();
      return r === "ineligible" || r === "rate_limit" || r === "error" ? r : null;
    })(),
    amazon_creators_last_error: raw.get("amazon_creators_last_error")?.trim() || null,
    amazon_creators_last_success_at: raw.get("amazon_creators_last_success_at")?.trim() || null,
    walmart_default_min_discount: (() => {
      const rawVal = raw.get("walmart_default_min_discount");
      if (rawVal === undefined || rawVal.trim() === "") return DEFAULT_WALMART_MIN_DISCOUNT;
      const n = Math.round(Number(rawVal));
      if (!Number.isFinite(n)) return DEFAULT_WALMART_MIN_DISCOUNT;
      return Math.max(0, Math.min(WALMART_MIN_DISCOUNT_MAX, n));
    })(),
    walmart_history_retention_days: (() => {
      const rawVal = raw.get("walmart_history_retention_days");
      if (rawVal === undefined || rawVal.trim() === "") return 90;
      const n = Math.round(Number(rawVal));
      if (!Number.isFinite(n)) return 90;
      return Math.max(0, Math.min(3650, n));
    })(),
    walmart_style_reference: raw.get("walmart_style_reference") ?? "",
    walmart_writing_rules: parseWalmartWritingRules(raw.get("walmart_writing_rules")),
    event_style_reference: raw.get("event_style_reference") ?? "",
    event_writing_rules: parseEventWritingRules(raw.get("event_writing_rules")),
    flyer_style_reference: raw.get("flyer_style_reference") ?? "",
    flyer_writing_rules: parseFlyerWritingRules(raw.get("flyer_writing_rules")),
    auto_refresh_threads_token: (raw.get("auto_refresh_threads_token") ?? "true") === "true",
    max_sources_per_cron: Math.max(1, Math.min(12, Number(raw.get("max_sources_per_cron") ?? "6") || 6)),
    threads_token_encrypted: raw.get("threads_token_encrypted") ?? null,
    threads_token_refreshed_at: raw.get("threads_token_refreshed_at") ?? null,
    threads_token_expires_at: raw.get("threads_token_expires_at") ?? null,
    threads_env_token_hash: raw.get("threads_env_token_hash") ?? null,
    threads_username: raw.get("threads_username") ?? null,
  };
}

const SETTINGS_L1_CACHE_TTL_MS = 30_000;

interface SettingsL1CacheEntry {
  expiresAtMs: number;
  envKey: string;
  value: SettingsMap;
}

const settingsL1Cache = new WeakMap<object, SettingsL1CacheEntry>();

function buildSettingsEnvKey(
  env: Partial<Pick<WorkerEnv, "GEMINI_DEFAULT_MODEL" | "GEMINI_DEFAULT_THINKING_LEVEL">>
): string {
  return `${env.GEMINI_DEFAULT_MODEL ?? ""}|${env.GEMINI_DEFAULT_THINKING_LEVEL ?? ""}`;
}

export function clearSettingsCache(db?: D1Database): void {
  if (db && typeof db === "object") {
    settingsL1Cache.delete(db);
  }
}

export function getCachedSettings(
  db: D1Database,
  env: Partial<Pick<WorkerEnv, "GEMINI_DEFAULT_MODEL" | "GEMINI_DEFAULT_THINKING_LEVEL">>
): SettingsMap | null {
  if (!db || typeof db !== "object") return null;
  const cached = settingsL1Cache.get(db);
  if (!cached) return null;
  if (cached.envKey !== buildSettingsEnvKey(env) || cached.expiresAtMs <= Date.now()) {
    return null;
  }
  return cached.value;
}

export function primeSettingsCache(
  db: D1Database,
  env: Partial<Pick<WorkerEnv, "GEMINI_DEFAULT_MODEL" | "GEMINI_DEFAULT_THINKING_LEVEL">>,
  value: SettingsMap
): void {
  if (!db || typeof db !== "object") return;
  settingsL1Cache.set(db, {
    expiresAtMs: Date.now() + SETTINGS_L1_CACHE_TTL_MS,
    envKey: buildSettingsEnvKey(env),
    value,
  });
}

export async function getAllSettings(
  db: D1Database,
  env: WorkerEnv,
  options?: { bypassCache?: boolean }
): Promise<SettingsMap> {
  const envKey = buildSettingsEnvKey(env);
  const nowMs = Date.now();
  if (!options?.bypassCache && db && typeof db === "object") {
    const cached = settingsL1Cache.get(db);
    if (cached && cached.envKey === envKey && cached.expiresAtMs > nowMs) {
      return cached.value;
    }
  }

  const { results } = await db
    .prepare(`SELECT key, value FROM system_settings`)
    .all<{ key: string; value: string }>();

  const parsed = parseSettingsRows(results, env);
  if (db && typeof db === "object") {
    settingsL1Cache.set(db, {
      expiresAtMs: nowMs + SETTINGS_L1_CACHE_TTL_MS,
      envKey,
      value: parsed,
    });
  }
  return parsed;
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
  clearSettingsCache(db);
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
  clearSettingsCache(db);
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
