import { decryptSecret, encryptSecret, sha256Hex } from "./crypto";
import type { ThinkingLevel } from "../../shared/types";
import type { WorkerEnv } from "../types";

export interface SettingsMap {
  crawler_enabled: boolean;
  log_retention_days: number;
  gemini_model: string;
  gemini_thinking_level: ThinkingLevel;
  amazon_marketplace: string;
  amazon_credential_version: string;
  amazon_partner_tag: string;
  auto_refresh_threads_token: boolean;
  max_sources_per_cron: number;
  threads_token_encrypted: string | null;
  threads_token_refreshed_at: string | null;
  threads_token_expires_at: string | null;
  threads_env_token_hash: string | null;
  threads_username: string | null;
  amazon_oauth_token_encrypted: string | null;
  amazon_oauth_expires_at: string | null;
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

export async function getAllSettings(db: D1Database, env: WorkerEnv): Promise<SettingsMap> {
  const { results } = await db
    .prepare(`SELECT key, value FROM system_settings`)
    .all<{ key: string; value: string }>();

  const raw = new Map<string, string>();
  for (const row of results) {
    raw.set(row.key, row.value);
  }

  return {
    crawler_enabled: (raw.get("crawler_enabled") ?? "true") === "true",
    log_retention_days: Math.max(1, Math.min(365, Number(raw.get("log_retention_days") ?? "14") || 14)),
    gemini_model: raw.get("gemini_model") || env.GEMINI_DEFAULT_MODEL || "gemini-4-hydrogen",
    gemini_thinking_level: parseThinkingLevel(
      raw.get("gemini_thinking_level") || env.GEMINI_DEFAULT_THINKING_LEVEL,
      "low"
    ),
    amazon_marketplace: raw.get("amazon_marketplace") || env.AMAZON_MARKETPLACE || "www.amazon.ca",
    amazon_credential_version: raw.get("amazon_credential_version") || env.AMAZON_CREDENTIAL_VERSION || "3.1",
    amazon_partner_tag: raw.get("amazon_partner_tag") || env.AMAZON_PARTNER_TAG || "",
    auto_refresh_threads_token: (raw.get("auto_refresh_threads_token") ?? "true") === "true",
    max_sources_per_cron: Math.max(1, Math.min(12, Number(raw.get("max_sources_per_cron") ?? "6") || 6)),
    threads_token_encrypted: raw.get("threads_token_encrypted") ?? null,
    threads_token_refreshed_at: raw.get("threads_token_refreshed_at") ?? null,
    threads_token_expires_at: raw.get("threads_token_expires_at") ?? null,
    threads_env_token_hash: raw.get("threads_env_token_hash") ?? null,
    threads_username: raw.get("threads_username") ?? null,
    amazon_oauth_token_encrypted: raw.get("amazon_oauth_token_encrypted") ?? null,
    amazon_oauth_expires_at: raw.get("amazon_oauth_expires_at") ?? null,
  };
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
  return env.THREADS_APP_SECRET || env.ADMIN_PASSWORD || env.AMAZON_CREDENTIAL_SECRET || "";
}

export async function getEffectiveThreadsToken(
  db: D1Database,
  env: WorkerEnv
): Promise<{
  token: string | null;
  source: "d1_refreshed" | "env_seed" | "missing";
  refreshedAt: string | null;
  expiresAt: string | null;
  username: string | null;
}> {
  const settings = await getAllSettings(db, env);
  const masterKey = getMasterEncryptionSecret(env);
  const envToken = env.THREADS_ACCESS_TOKEN?.trim() || "";
  const envTokenHash = envToken ? await sha256Hex(envToken) : null;

  // If the user explicitly rotated THREADS_ACCESS_TOKEN in GitHub/Worker Secrets, adopt the new seed!
  const envTokenRotated = Boolean(
    envTokenHash && settings.threads_env_token_hash && envTokenHash !== settings.threads_env_token_hash
  );

  if (!envTokenRotated && settings.threads_token_encrypted) {
    const decrypted = await decryptSecret(settings.threads_token_encrypted, masterKey);
    if (decrypted) {
      const expiresMs = settings.threads_token_expires_at
        ? Date.parse(settings.threads_token_expires_at)
        : NaN;
      // Use D1 token if not expired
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
