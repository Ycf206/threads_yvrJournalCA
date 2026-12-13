-- Migration 0004: v2 overhaul
-- 1. Add 時事台 channel
-- 2. Clear default channel_id on data_sources, remove WAF-blocked vancouver.ca,
--    keep Amazon paused until Associate eligibility is met, and add new Vancouver news/events/alerts/flyers sources
-- 3. Remove legacy approval columns/rows from posts and add unique index on threads_post_id for account sync
-- 4. Add feed retention & Gemini past-post style settings

-- 1. Add 時事台 channel
INSERT OR IGNORE INTO channels (
  id, name, slug, icon, color, description, default_topic_tag, default_style_id, prompt_hint, sort_order
) VALUES (
  'ch_news',
  '時事台',
  'news',
  '📰',
  '#dc2626',
  '',
  '加拿大加拿大加拿大',
  NULL,
  '',
  0
);

-- Update default_topic_tag across channels to default "加拿大加拿大加拿大"
UPDATE channels
SET default_topic_tag = '加拿大加拿大加拿大',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

-- 2. Clean up legacy approval workflow rows & unused columns on posts
DELETE FROM posts WHERE status != 'published';

CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_threads_post_id_unique
  ON posts(threads_post_id)
  WHERE threads_post_id IS NOT NULL;

ALTER TABLE posts DROP COLUMN approval_note;
ALTER TABLE posts DROP COLUMN approved_at;

-- 3. Clean up data_sources: remove default channel assignment & WAF-blocked vancouver.ca
UPDATE data_sources
SET channel_id = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

DELETE FROM data_sources WHERE id = 'src_city_vancouver';

-- Keep Amazon paused with clear eligibility message
UPDATE data_sources
SET enabled = 0,
    last_status = 'idle',
    last_error = 'Amazon Associates 需於過去 30 天內累積 10 筆合格出貨訂單方可啟用 Creators API',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'src_amazon_deals_ca';

-- Normalize Global News BC name
UPDATE data_sources
SET name = 'Global News BC',
    url = 'https://globalnews.ca/bc/feed/',
    frequency_minutes = 60,
    channel_id = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'src_globalnews_bc';

-- Add new system-managed sources
INSERT OR IGNORE INTO data_sources (
  id, name, type, url, fallback_url, channel_id, frequency_minutes, enabled, config_json
) VALUES
  (
    'src_dailyhive_news',
    'Daily Hive Vancouver News',
    'rss',
    'https://dailyhive.com/feed/vancouver/news',
    'https://dailyhive.com/feed/vancouver',
    NULL,
    60,
    1,
    '{"maxItems": 20}'
  ),
  (
    'src_citynews_vancouver',
    'CityNews Vancouver',
    'rss',
    'https://vancouver.citynews.ca/feed/',
    NULL,
    NULL,
    60,
    1,
    '{"maxItems": 20}'
  ),
  (
    'src_bc_gov_news',
    'BC Gov News',
    'rss',
    'https://news.gov.bc.ca/feed',
    'https://news.gov.bc.ca/',
    NULL,
    720,
    1,
    '{"maxItems": 20}'
  ),
  (
    'src_eventbrite_vancouver',
    'Eventbrite Vancouver',
    'html',
    'https://www.eventbrite.ca/d/canada--vancouver/events/',
    NULL,
    NULL,
    1440,
    1,
    '{"maxItems": 20, "parser": "eventbrite_jsonld"}'
  ),
  (
    'src_destination_vancouver',
    'Destination Vancouver Events',
    'html',
    'https://www.destinationvancouver.com/events/events-calendar',
    'https://www.destinationvancouver.com/events',
    NULL,
    1440,
    1,
    '{"maxItems": 20, "parser": "destination_vancouver"}'
  ),
  (
    'src_translink_allalerts',
    'TransLink Alert API',
    'html',
    'https://getaway.translink.ca/api/allalerts',
    NULL,
    NULL,
    10,
    1,
    '{"maxItems": 20, "parser": "translink_alerts"}'
  ),
  (
    'src_translink_banner_alerts',
    'TransLink Banner Alert API',
    'html',
    'https://getaway.translink.ca/api/webbanneralerts',
    NULL,
    NULL,
    10,
    1,
    '{"maxItems": 10, "parser": "translink_banner"}'
  ),
  (
    'src_via_events',
    'Vancouver Is Awesome Events',
    'rss',
    'https://www.vancouverisawesome.com/rss/events-and-entertainment',
    NULL,
    NULL,
    1440,
    1,
    '{"maxItems": 20}'
  ),
  (
    'src_via_news',
    'Vancouver Is Awesome News',
    'rss',
    'https://www.vancouverisawesome.com/rss/local-news',
    NULL,
    NULL,
    720,
    1,
    '{"maxItems": 20}'
  ),
  (
    'src_tnt_eflyers',
    'T&T 大統華每週傳單 (週五更新)',
    'html',
    'https://www.tntsupermarket.com/rest/V3/xmapi/get-store-eflyers?postcode=V6P&default=1',
    NULL,
    NULL,
    1440,
    1,
    '{"maxItems": 15, "parser": "tnt_eflyer", "fridayOnly": true}'
  ),
  (
    'src_flipp_flyers',
    'Flipp 今日優惠傳單 (僅封面圖/連結)',
    'html',
    'https://dam.flippenterprise.net/api/flipp/data?locale=en&postal_code=V5P1W3&sid=3473992339819012',
    NULL,
    NULL,
    1440,
    0,
    '{"maxItems": 20, "parser": "flipp_flyers"}'
  );

-- 4. New settings defaults (feed retention = 1 day / today only, Gemini auto past-post style reference)
INSERT OR IGNORE INTO system_settings (key, value) VALUES
  ('feed_retention_days', '1'),
  ('gemini_use_past_posts', 'true'),
  ('gemini_past_posts_limit', '10'),
  ('gemini_default_tone', 'casual'),
  ('gemini_default_emoji', 'moderate'),
  ('gemini_default_max_length', '450'),
  ('gemini_default_instruction', '');
