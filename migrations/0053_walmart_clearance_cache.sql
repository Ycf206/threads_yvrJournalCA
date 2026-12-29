-- Lightweight single-row D1 cache for Walmart.ca Clearance page (60-min TTL, zero extra cron triggers)
CREATE TABLE IF NOT EXISTS walmart_clearance_cache (
  cache_key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  cooldown_until TEXT,
  last_error TEXT
);

INSERT OR IGNORE INTO system_settings (key, value, updated_at)
VALUES ('walmart_default_min_discount', '30', datetime('now'));
