-- Merge amazon_publish_history and walmart_publish_history into a single unified
-- product_publish_history table, and unify their retention setting into product_history_retention_days.

-- Ensure legacy tables exist so migration is idempotent on fresh databases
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

CREATE TABLE IF NOT EXISTS walmart_publish_history (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL,
  item_id TEXT,
  product_title TEXT NOT NULL,
  product_url TEXT,
  threads_post_id TEXT,
  threads_permalink TEXT,
  post_id TEXT,
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Unified publish history table for Amazon + Walmart products
CREATE TABLE IF NOT EXISTS product_publish_history (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL, -- 'amazon' | 'walmart'
  source_type TEXT NOT NULL, -- amazon: 'curated'|'camel'|'search'|'manual'; walmart: 'clearance'|'roundup'
  product_code TEXT, -- Amazon ASIN or Walmart usItemId
  product_title TEXT NOT NULL,
  product_url TEXT,
  threads_post_id TEXT,
  threads_permalink TEXT,
  post_id TEXT,
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_product_publish_history_published_at
  ON product_publish_history (published_at DESC);

CREATE INDEX IF NOT EXISTS idx_product_publish_history_platform_published
  ON product_publish_history (platform, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_product_publish_history_platform_source
  ON product_publish_history (platform, source_type, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_product_publish_history_platform_code
  ON product_publish_history (platform, product_code, published_at DESC);

-- Losslessly migrate all existing Amazon publish history rows
INSERT OR IGNORE INTO product_publish_history (
  id, platform, source_type, product_code, product_title, product_url,
  threads_post_id, threads_permalink, post_id, published_at, created_at
)
SELECT
  id,
  'amazon',
  source_type,
  asin,
  product_title,
  product_url,
  threads_post_id,
  threads_permalink,
  post_id,
  published_at,
  created_at
FROM amazon_publish_history;

-- Losslessly migrate all existing Walmart publish history rows
INSERT OR IGNORE INTO product_publish_history (
  id, platform, source_type, product_code, product_title, product_url,
  threads_post_id, threads_permalink, post_id, published_at, created_at
)
SELECT
  id,
  'walmart',
  source_type,
  item_id,
  product_title,
  product_url,
  threads_post_id,
  threads_permalink,
  post_id,
  published_at,
  created_at
FROM walmart_publish_history;

-- Drop legacy split tables
DROP TABLE IF EXISTS amazon_publish_history;
DROP TABLE IF EXISTS walmart_publish_history;

-- Unify history retention days setting (preserve '0' permanent if either was 0, otherwise keep the longer retention, default 90)
INSERT OR REPLACE INTO system_settings (key, value, updated_at)
SELECT
  'product_history_retention_days',
  CASE
    WHEN EXISTS (
      SELECT 1 FROM system_settings
      WHERE key IN ('amazon_history_retention_days', 'walmart_history_retention_days')
        AND CAST(value AS INTEGER) = 0
    ) THEN '0'
    ELSE COALESCE(
      CAST(
        (SELECT MAX(CAST(value AS INTEGER))
         FROM system_settings
         WHERE key IN ('amazon_history_retention_days', 'walmart_history_retention_days')
           AND CAST(value AS INTEGER) > 0)
        AS TEXT
      ),
      '90'
    )
  END,
  datetime('now');

DELETE FROM system_settings
WHERE key IN ('amazon_history_retention_days', 'walmart_history_retention_days');
