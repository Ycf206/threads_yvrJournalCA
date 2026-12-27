-- Migration 0046:
-- 1. Scheduled publishing queue (scheduled_posts) processed by the existing 10-minute Cron
-- 2. Per-source consecutive failure tracking (data_sources.consecutive_failures) for automatic backoff
-- 3. Performance index on amazon_publish_history(asin, published_at DESC)
-- 4. Three new data sources:
--    - Epic Games Store free games (遊戲台, 12h JSON API)
--    - BC Ferries Service Notices (旅遊台, 60m official service notices)
--    - City of Vancouver News (時事台, 6h official RSS)

CREATE TABLE IF NOT EXISTS scheduled_posts (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'publishing', 'published', 'failed', 'cancelled')),
  scheduled_for TEXT NOT NULL,
  content TEXT NOT NULL,
  channel_id TEXT REFERENCES channels(id) ON DELETE SET NULL,
  media_type TEXT NOT NULL DEFAULT 'TEXT' CHECK (media_type IN ('TEXT', 'IMAGE')),
  image_urls_json TEXT NOT NULL DEFAULT '[]',
  link_attachment TEXT,
  topic_tag TEXT,
  source_url TEXT,
  include_source_url INTEGER NOT NULL DEFAULT 0,
  link_in_first_reply INTEGER NOT NULL DEFAULT 0,
  source_url_prefix TEXT,
  thread_replies_json TEXT NOT NULL DEFAULT '[]',
  feed_item_id TEXT,
  approval_id TEXT,
  flipp_flyer_id TEXT,
  amazon_deal_id TEXT,
  amazon_publish_json TEXT,
  published_post_id TEXT,
  threads_permalink TEXT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  published_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_scheduled_posts_due
  ON scheduled_posts (status, scheduled_for ASC);

ALTER TABLE data_sources
  ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_amazon_publish_history_asin
  ON amazon_publish_history (asin, published_at DESC);

INSERT OR IGNORE INTO data_sources (
  id, name, type, url, channel_id, frequency_minutes, enabled, category, config_json
) VALUES
  (
    'src_epic_free_games',
    'Epic Games Store 限免遊戲',
    'html',
    'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=CA&allowCountries=CA',
    (SELECT id FROM channels WHERE name = '遊戲台' LIMIT 1),
    720,
    1,
    '遊戲',
    '{"maxItems": 10, "parser": "epic_free_games"}'
  ),
  (
    'src_bcferries_notices',
    'BC Ferries 渡輪服務通告',
    'html',
    'https://www.bcferries.com/current-conditions/service-notices',
    (SELECT id FROM channels WHERE name = '旅遊台' LIMIT 1),
    60,
    1,
    '旅遊',
    '{"maxItems": 20, "parser": "bcferries_notices"}'
  ),
  (
    'src_city_of_vancouver_news',
    '溫哥華市政府新聞',
    'rss',
    'https://vancouver.ca/news-calendar/vancouver-news.rss',
    (SELECT id FROM channels WHERE name = '時事台' LIMIT 1),
    360,
    1,
    '時事',
    '{"maxItems": 15}'
  );
