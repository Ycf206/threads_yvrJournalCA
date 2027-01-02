-- Migration 0067: Real-time flight search cache, API quota usage tracking,
-- and default flight settings for SerpApi Google Flights (+ optional HasData backup).

CREATE TABLE IF NOT EXISTS flight_search_cache (
  cache_key TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('explore', 'one_way', 'round_trip', 'calendar', 'account')),
  provider TEXT NOT NULL CHECK (provider IN ('serpapi', 'hasdata')),
  params_json TEXT NOT NULL DEFAULT '{}',
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_count INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_flight_search_cache_mode_fetched
  ON flight_search_cache (mode, fetched_at DESC);

CREATE INDEX IF NOT EXISTS idx_flight_search_cache_expires
  ON flight_search_cache (expires_at ASC);

CREATE TABLE IF NOT EXISTS flight_api_usage (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('serpapi', 'hasdata')),
  engine TEXT NOT NULL,
  mode TEXT NOT NULL,
  credits_used INTEGER NOT NULL DEFAULT 1,
  query_summary TEXT NOT NULL DEFAULT '',
  vancouver_date TEXT NOT NULL,
  vancouver_month TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_flight_api_usage_provider_month
  ON flight_api_usage (provider, vancouver_month, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_flight_api_usage_provider_date
  ON flight_api_usage (provider, vancouver_date);

INSERT OR IGNORE INTO system_settings (key, value) VALUES
  ('flight_default_origin', 'YVR'),
  ('flight_daily_warmup_mode', 'round_trip'),
  ('flight_cache_ttl_minutes', '120');
