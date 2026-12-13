-- Migration 0005: v2.1 fixes
-- 1. Remove Flipp source (using T&T Friday eFlyer API instead)
-- 2. Reset account_insights_snapshots so next sync writes true per-day metrics (not 30-day cumulative sum)
-- 3. Seed structured gemini_writing_rules list (including Traditional Chinese written-style rule)
-- 4. Add threads_sync_limit setting (default 50) & normalize feed_retention_days to 1 or 3

DELETE FROM data_sources WHERE id = 'src_flipp_flyers';

DELETE FROM account_insights_snapshots;

UPDATE system_settings
SET value = '3', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'feed_retention_days' AND CAST(value AS INTEGER) > 3;

UPDATE system_settings
SET value = '10', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'gemini_past_posts_limit' AND CAST(value AS INTEGER) < 10;

INSERT OR IGNORE INTO system_settings (key, value) VALUES
  ('threads_sync_limit', '50'),
  (
    'gemini_writing_rules',
    '["必須使用流暢自然的繁體中文書面語撰寫，切勿使用廣東話口語字詞（如：係、嘅、唔、咁、啲、喺、咗、咩）"]'
  );
