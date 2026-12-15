-- Migration 0016: Remove Richmond News data source and normalize threads_sync_limit off removed option 30

DELETE FROM feed_items WHERE source_id = 'src_richmond_news';
DELETE FROM data_sources WHERE id = 'src_richmond_news';

UPDATE system_settings
SET value = '50', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'threads_sync_limit' AND value = '30';
