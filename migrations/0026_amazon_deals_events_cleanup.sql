-- Migration 0026:
-- 1. Create dedicated amazon_deals table for CamelCamelCamel CA 3 RSS feeds (10-min refresh, today-only)
-- 2. Remove Eventbrite Vancouver data source and its stored feed_items
-- 3. Add Vancity.me Events & Active Vancouver Events and normalize all 5 event sources to daily (1440 min)
-- 4. Reconcile existing published Threads posts channel_id with leading 【XX台】 prefix in content

CREATE TABLE IF NOT EXISTS amazon_deals (
  id TEXT PRIMARY KEY,
  feed_key TEXT NOT NULL CHECK (feed_key IN ('popular', 'recent', 'daily')),
  guid TEXT NOT NULL,
  asin TEXT,
  title TEXT NOT NULL,
  price_summary TEXT NOT NULL DEFAULT '',
  discount_pct REAL,
  current_price TEXT,
  original_price TEXT,
  deal_badge TEXT,
  camel_url TEXT NOT NULL,
  amazon_url TEXT,
  pub_date TEXT NOT NULL,
  pub_date_vancouver TEXT NOT NULL,
  fetched_date TEXT NOT NULL,
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'published')),
  is_deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  UNIQUE(feed_key, guid)
);

CREATE INDEX IF NOT EXISTS idx_amazon_deals_active
  ON amazon_deals(fetched_date, feed_key, is_deleted, status, pub_date DESC);

CREATE INDEX IF NOT EXISTS idx_amazon_deals_asin
  ON amazon_deals(asin);

-- Remove Eventbrite Vancouver completely
DELETE FROM feed_items WHERE source_id = 'src_eventbrite_vancouver';
DELETE FROM data_sources WHERE id = 'src_eventbrite_vancouver';

-- Add 2 new dedicated Event Calendar sources (daily 1x)
INSERT OR IGNORE INTO data_sources (
  id,
  name,
  type,
  url,
  fallback_url,
  channel_id,
  frequency_minutes,
  enabled,
  category,
  config_json
) VALUES
  (
    'src_vancity_events',
    'Vancity.me Events',
    'html',
    'https://vancity.me/events',
    'https://vancity.me/sitemap.xml',
    NULL,
    1440,
    1,
    '活動',
    '{"maxItems": 40, "parser": "vancity_events"}'
  ),
  (
    'src_active_vancouver_events',
    'Active Vancouver Events',
    'html',
    'https://activevancouver.ca/events/',
    NULL,
    NULL,
    1440,
    1,
    '活動',
    '{"maxItems": 40, "parser": "active_vancouver_events"}'
  );

-- Normalize all 5 Event Calendar sources to 1x daily (1440 min) and category '活動'
UPDATE data_sources
SET frequency_minutes = 1440,
    category = '活動',
    enabled = 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id IN (
  'src_destination_vancouver',
  'src_604now_events',
  'src_via_events',
  'src_vancity_events',
  'src_active_vancouver_events'
);

-- Ensure existing Vancouver Is Awesome Events items are flagged as events with dates for calendar display
UPDATE feed_items
SET is_event = 1,
    event_start_date = COALESCE(NULLIF(event_start_date, ''), substr(COALESCE(published_at, fetched_at), 1, 10)),
    event_end_date = COALESCE(NULLIF(event_end_date, ''), NULLIF(event_start_date, ''), substr(COALESCE(published_at, fetched_at), 1, 10))
WHERE source_id IN (
  'src_destination_vancouver',
  'src_604now_events',
  'src_via_events',
  'src_vancity_events',
  'src_active_vancouver_events'
)
  AND (is_event = 0 OR event_start_date IS NULL OR event_start_date = '');

-- Sync existing published posts channel_id to strictly match the leading 【XX台】 prefix in post content
UPDATE posts
SET channel_id = (
  SELECT c.id
  FROM channels c
  WHERE trim(posts.content) LIKE ('【' || c.name || '】%')
  LIMIT 1
),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (
  SELECT 1
  FROM channels c
  WHERE trim(posts.content) LIKE ('【' || c.name || '】%')
    AND COALESCE(posts.channel_id, '') != c.id
);
