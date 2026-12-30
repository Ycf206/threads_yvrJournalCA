-- Walmart Publish History table (mirrors amazon_publish_history)
CREATE TABLE IF NOT EXISTS walmart_publish_history (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL, -- 'clearance' | 'roundup'
  item_id TEXT,
  product_title TEXT NOT NULL,
  product_url TEXT,
  threads_post_id TEXT,
  threads_permalink TEXT,
  post_id TEXT,
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_walmart_publish_history_published_at
  ON walmart_publish_history (published_at DESC);

CREATE INDEX IF NOT EXISTS idx_walmart_publish_history_source_published
  ON walmart_publish_history (source_type, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_walmart_publish_history_item_id
  ON walmart_publish_history (item_id);

INSERT OR IGNORE INTO system_settings (key, value, updated_at)
VALUES ('walmart_history_retention_days', '90', datetime('now'));
