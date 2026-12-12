-- Migration 0001: Initial schema for YVR Journal Threads Publishing System
-- Optimized for Cloudflare D1 Free Tier (minimal row reads/writes via targeted indexes)

PRAGMA foreign_keys = ON;

-- 1. Post Styles (自定帖文風格)
CREATE TABLE IF NOT EXISTS post_styles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL,
  tone TEXT NOT NULL DEFAULT 'friendly',
  max_length INTEGER NOT NULL DEFAULT 460,
  include_link INTEGER NOT NULL DEFAULT 1,
  include_hashtags INTEGER NOT NULL DEFAULT 1,
  emoji_level TEXT NOT NULL DEFAULT 'moderate' CHECK (emoji_level IN ('none', 'light', 'moderate', 'high')),
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 2. Channels (分台管理)
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  icon TEXT NOT NULL DEFAULT '📰',
  color TEXT NOT NULL DEFAULT '#6366f1',
  description TEXT NOT NULL DEFAULT '',
  default_topic_tag TEXT NOT NULL DEFAULT '',
  default_style_id TEXT REFERENCES post_styles(id) ON DELETE SET NULL,
  prompt_hint TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 3. Data Sources (資料來源)
CREATE TABLE IF NOT EXISTS data_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('rss', 'html', 'amazon')),
  url TEXT NOT NULL,
  fallback_url TEXT,
  channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
  frequency_minutes INTEGER NOT NULL DEFAULT 60 CHECK (frequency_minutes IN (10, 60, 360, 720, 1440)),
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}',
  last_fetched_at TEXT,
  next_fetch_at TEXT,
  last_status TEXT NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle', 'ok', 'error')),
  last_error TEXT,
  last_new_count INTEGER NOT NULL DEFAULT 0,
  total_fetched_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_data_sources_due
  ON data_sources(enabled, next_fetch_at);

-- 4. Feed Items (爬取資訊清單 - 含防重複雜湊與軟刪除墓碑)
CREATE TABLE IF NOT EXISTS feed_items (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
  external_id TEXT,
  dedupe_hash TEXT NOT NULL UNIQUE,
  title_fingerprint TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  affiliate_url TEXT,
  image_url TEXT,
  author TEXT,
  price_text TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  published_at TEXT,
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'drafted', 'published', 'archived')),
  is_deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_feed_items_visible
  ON feed_items(is_deleted, fetched_at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_items_source
  ON feed_items(source_id, is_deleted);
CREATE INDEX IF NOT EXISTS idx_feed_items_channel
  ON feed_items(channel_id, is_deleted, fetched_at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_items_title_fp
  ON feed_items(title_fingerprint);

-- 5. Posts (帖文草稿、審批流程與 Threads 數據)
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  feed_item_id TEXT REFERENCES feed_items(id) ON DELETE SET NULL,
  channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
  style_id TEXT REFERENCES post_styles(id) ON DELETE SET NULL,
  content TEXT NOT NULL,
  media_type TEXT NOT NULL DEFAULT 'TEXT' CHECK (media_type IN ('TEXT', 'IMAGE')),
  image_url TEXT,
  topic_tag TEXT,
  source_url TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'published', 'rejected', 'failed')),
  approval_note TEXT,
  approved_at TEXT,
  threads_container_id TEXT,
  threads_post_id TEXT,
  threads_permalink TEXT,
  published_at TEXT,
  error_message TEXT,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  replies INTEGER NOT NULL DEFAULT 0,
  reposts INTEGER NOT NULL DEFAULT 0,
  quotes INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  metrics_synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_posts_status_created
  ON posts(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_channel
  ON posts(channel_id, status);
CREATE INDEX IF NOT EXISTS idx_posts_threads_id
  ON posts(threads_post_id);

-- 6. Account Insights Snapshots (Threads 帳號每日數據快照)
CREATE TABLE IF NOT EXISTS account_insights_snapshots (
  id TEXT PRIMARY KEY,
  snapshot_date TEXT NOT NULL UNIQUE,
  followers_count INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  replies INTEGER NOT NULL DEFAULT 0,
  reposts INTEGER NOT NULL DEFAULT 0,
  quotes INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 7. System Settings (系統設定與自動刷新憑證狀態)
CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 8. System Logs (系統日誌)
CREATE TABLE IF NOT EXISTS system_logs (
  id TEXT PRIMARY KEY,
  level TEXT NOT NULL CHECK (level IN ('info', 'success', 'warn', 'error')),
  category TEXT NOT NULL CHECK (category IN ('crawler', 'gemini', 'threads', 'amazon', 'auth', 'quota', 'system')),
  message TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_system_logs_created
  ON system_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_logs_cat_level
  ON system_logs(category, level, created_at DESC);
