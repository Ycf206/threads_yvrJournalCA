-- Migration 0021:
-- 1. Remove Vancouver Is Awesome News, CTV News Canada, and Global News Canada data sources
-- 2. Normalize gemini_default_emoji to 'light' (only 'none' and 'light' remain in UI)
-- 3. Correct already-stored CTV News Vancouver timestamps shifted +4 hours by Arc XP's bogus '-0400' suffix

DELETE FROM feed_items
WHERE source_id IN (
  'src_via_news',
  'src_ctvnews_canada',
  'src_globalnews_canada'
);

DELETE FROM data_sources
WHERE id IN (
  'src_via_news',
  'src_ctvnews_canada',
  'src_globalnews_canada'
);

UPDATE system_settings
SET value = 'light', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'gemini_default_emoji' AND value IN ('moderate', 'high');

-- Fix existing CTV News Vancouver items whose published_at was shifted +4 hours by Arc XP's bogus '-0400' suffix
UPDATE feed_items
SET published_at = strftime('%Y-%m-%dT%H:%M:%SZ', datetime(published_at, '-4 hours'))
WHERE source_id = 'src_ctvnews_vancouver'
  AND published_at IS NOT NULL;
