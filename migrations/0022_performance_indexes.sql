-- Migration 0022: Add targeted D1 composite indexes for hot queries
-- Reduces row reads & eliminates temp B-tree sorts across feed listing, crawler dedupe,
-- Gemini past-post sampling, posts pagination, and level-filtered system logs.

CREATE INDEX IF NOT EXISTS idx_posts_status_published
  ON posts(status, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_posts_status_channel_published
  ON posts(status, channel_id, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_feed_items_source_external
  ON feed_items(source_id, external_id);

CREATE INDEX IF NOT EXISTS idx_feed_items_main_feed
  ON feed_items(is_deleted, is_event, status, fetched_at DESC);

CREATE INDEX IF NOT EXISTS idx_system_logs_level_created
  ON system_logs(level, created_at DESC);
