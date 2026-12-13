-- Migration 0008: v2.2 event lifecycle columns, BrandEating food source, and strip "免費" event badges

-- 1. Add structured event classification columns to feed_items
ALTER TABLE feed_items ADD COLUMN is_event INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feed_items ADD COLUMN event_start_date TEXT;
ALTER TABLE feed_items ADD COLUMN event_end_date TEXT;

CREATE INDEX IF NOT EXISTS idx_feed_items_event_dates
  ON feed_items(is_event, event_start_date, event_end_date, is_deleted, status);

-- 2. Backfill existing event rows from metadata_json
UPDATE feed_items
SET is_event = CASE
      WHEN json_extract(metadata_json, '$.isUpcomingEvent') = 1
        OR source_id IN ('src_destination_vancouver', 'src_eventbrite_vancouver')
      THEN 1
      ELSE 0
    END,
    event_start_date = NULLIF(substr(COALESCE(json_extract(metadata_json, '$.startDate'), ''), 1, 10), ''),
    event_end_date = NULLIF(
      substr(
        COALESCE(
          NULLIF(json_extract(metadata_json, '$.endDate'), ''),
          json_extract(metadata_json, '$.startDate'),
          ''
        ),
        1,
        10
      ),
      ''
    );

-- 3. Remove "免費" text tag from event price_text
UPDATE feed_items
SET price_text = CASE
      WHEN trim(price_text) = '免費' THEN NULL
      WHEN price_text LIKE '免費 · %' THEN substr(price_text, 6)
      ELSE price_text
    END
WHERE is_event = 1 AND price_text IS NOT NULL;

-- 4. Increase Destination Vancouver maxItems to 30 so both ongoing & upcoming future events are captured
UPDATE data_sources
SET config_json = '{"maxItems": 30, "parser": "destination_vancouver"}',
    next_fetch_at = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'src_destination_vancouver';

-- 5. Add BrandEating food & fast-food news source (Atom feed)
INSERT OR IGNORE INTO data_sources (
  id, name, type, url, fallback_url, channel_id, frequency_minutes, enabled, config_json
) VALUES (
  'src_brandeating',
  'BrandEating 餐飲新品',
  'rss',
  'https://www.brandeating.com/feeds/posts/default',
  NULL,
  NULL,
  360,
  1,
  '{"maxItems": 20}'
);
