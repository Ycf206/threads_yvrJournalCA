-- Migration 0011: Lock feed retention to today-only (1 day) and purge past non-event items

UPDATE system_settings
SET value = '1', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'feed_retention_days';

DELETE FROM feed_items
WHERE is_deleted = 0
  AND is_event = 0
  AND COALESCE(published_at, fetched_at) < strftime('%Y-%m-%dT07:00:00.000Z', 'now', '-8 hours');
