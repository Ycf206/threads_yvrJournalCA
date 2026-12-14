-- Migration 0014: Add 604 Now Events Calendar source (Tribe Events REST API)
-- and trigger an immediate Destination Vancouver refresh to backfill official websites.

INSERT OR IGNORE INTO data_sources (
  id,
  name,
  type,
  url,
  fallback_url,
  default_channel_id,
  frequency_minutes,
  enabled,
  category,
  config_json
) VALUES (
  'src_604now_events',
  '604 Now Events',
  'html',
  'https://604now.com/wp-json/tribe/events/v1/events',
  NULL,
  NULL,
  720,
  1,
  '活動',
  '{"maxItems": 20, "parser": "six04now_events"}'
);

UPDATE data_sources
SET config_json = '{"maxItems": 30, "parser": "destination_vancouver"}',
    next_fetch_at = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'src_destination_vancouver';
