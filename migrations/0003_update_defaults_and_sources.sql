-- Migration 0003: Update deprecated Gemini model default, add thinking level,
-- fix CBC BC feed URL, pause WAF-blocked vancouver.ca, and add Global News BC RSS.

UPDATE system_settings
SET value = 'gemini-4-hydrogen', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'gemini_model' AND value IN ('gemini-2.5-flash', 'gemini-2.0-flash');

INSERT OR IGNORE INTO system_settings (key, value) VALUES
  ('gemini_thinking_level', 'low');

-- Fix CBC British Columbia feed URL and clear stale HTTP 520 error
UPDATE data_sources
SET url = 'https://www.cbc.ca/cmlink/rss-canada-britishcolumbia',
    fallback_url = 'https://www.cbc.ca/webfeed/rss/rss-canada-britishcolumbia',
    last_status = 'idle',
    last_error = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'src_cbc_bc';

-- Pause City of Vancouver (vancouver.ca WAF blocks automated fetches with HTTP 403)
UPDATE data_sources
SET enabled = 0,
    last_error = 'vancouver.ca 網站已啟用 WAF 防爬蟲驗證（HTTP 403），已自動暫停；改以 Global News BC 作為溫哥華本地新聞來源',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'src_city_vancouver';

-- Add Global News BC (verified HTTP 200 RSS feed for Vancouver / BC news)
INSERT OR IGNORE INTO data_sources (
  id, name, type, url, fallback_url, channel_id, frequency_minutes, enabled, config_json
) VALUES (
  'src_globalnews_bc',
  'Global News BC (溫哥華本地新聞)',
  'rss',
  'https://globalnews.ca/bc/feed/',
  NULL,
  'ch_lifestyle',
  60,
  1,
  '{"maxItems": 15}'
);
