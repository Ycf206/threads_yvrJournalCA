-- Dedicated publish history table for Amazon posts (CamelCamelCamel, Official Search, Manual)
CREATE TABLE IF NOT EXISTS amazon_publish_history (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL DEFAULT 'manual',
  asin TEXT,
  product_title TEXT NOT NULL,
  product_url TEXT,
  threads_post_id TEXT,
  threads_permalink TEXT,
  post_id TEXT,
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_amazon_publish_history_published_at
  ON amazon_publish_history (published_at DESC);

CREATE INDEX IF NOT EXISTS idx_amazon_publish_history_source_type
  ON amazon_publish_history (source_type, published_at DESC);

INSERT INTO system_settings (key, value, updated_at)
VALUES ('amazon_history_retention_days', '90', datetime('now'))
ON CONFLICT(key) DO NOTHING;
