-- Idempotency & short-window content deduplication table for direct Threads publishing.
-- Prevents duplicate Threads posts when mobile browsers suspend/retry in-flight publish requests
-- after the user switches away to another app and returns.

CREATE TABLE IF NOT EXISTS publish_idempotency (
  idempotency_key TEXT PRIMARY KEY,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  post_id TEXT,
  threads_post_id TEXT,
  response_json TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_publish_idempotency_content_hash
  ON publish_idempotency (content_hash, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_publish_idempotency_updated_at
  ON publish_idempotency (updated_at DESC);
