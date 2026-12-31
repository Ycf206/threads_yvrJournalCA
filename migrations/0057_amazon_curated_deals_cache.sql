-- Lightweight single-row D1 cache for curated Amazon.ca deals (SoFarSoCheap WP JSON, 60-min TTL)
CREATE TABLE IF NOT EXISTS amazon_curated_deals_cache (
  cache_key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_error TEXT
);
