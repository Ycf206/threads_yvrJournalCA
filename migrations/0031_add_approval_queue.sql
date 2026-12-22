-- Migration 0031: Dedicated approval_queue table for automated Feed draft review
-- - Keeps pending/rejected/published approval drafts strictly separated from published posts history
-- - UNIQUE(feed_item_id) ensures each feed item is auto-generated at most once (rejected items never regenerate)
-- - Rejecting an item updates only approval_queue.status = 'rejected' without deleting from feed_items

CREATE TABLE IF NOT EXISTS approval_queue (
  id TEXT PRIMARY KEY,
  feed_item_id TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL,
  source_name TEXT NOT NULL DEFAULT '',
  feed_title TEXT NOT NULL,
  feed_url TEXT NOT NULL,
  channel_id TEXT,
  tone TEXT NOT NULL DEFAULT 'casual',
  emoji_level TEXT NOT NULL DEFAULT 'light',
  content TEXT NOT NULL,
  media_type TEXT NOT NULL DEFAULT 'TEXT',
  image_url TEXT,
  topic_tag TEXT NOT NULL DEFAULT '加拿大加拿大加拿大',
  source_url TEXT,
  include_source_url INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'rejected')),
  generated_date TEXT NOT NULL,
  model TEXT,
  past_posts_used INTEGER NOT NULL DEFAULT 0,
  article_enriched INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_approval_queue_status_date
  ON approval_queue(status, generated_date, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approval_queue_generated_date
  ON approval_queue(generated_date);

CREATE INDEX IF NOT EXISTS idx_approval_queue_source_status
  ON approval_queue(source_id, status);
