-- Cross-node D1 cache for Amazon Creators API SearchItems results (TTL 30-35 minutes)
CREATE TABLE IF NOT EXISTS amazon_search_cache (
  cache_key TEXT PRIMARY KEY,
  search_index TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_amazon_search_cache_expires_at
  ON amazon_search_cache (expires_at ASC);
