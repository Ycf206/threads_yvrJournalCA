-- Migration 0027:
-- 1. Purge any expired undeleted events (ended strictly before today in Vancouver time)
-- 2. Clear legacy soft-deleted tombstones for Destination Vancouver & Vancouver Is Awesome Events
--    so the dedicated Events Calendar can repopulate cleanly while preserving published history
-- 3. Reset next_fetch_at on all 5 event sources so the next sync/cron refreshes them immediately

DELETE FROM feed_items
WHERE is_event = 1
  AND is_deleted = 0
  AND status != 'published'
  AND COALESCE(NULLIF(event_end_date, ''), event_start_date) IS NOT NULL
  AND COALESCE(NULLIF(event_end_date, ''), event_start_date) < date('now', '-8 hours');

DELETE FROM feed_items
WHERE source_id IN ('src_destination_vancouver', 'src_via_events')
  AND is_deleted = 1
  AND status != 'published';

UPDATE data_sources
SET next_fetch_at = NULL,
    last_error = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id IN (
  'src_destination_vancouver',
  'src_604now_events',
  'src_via_events',
  'src_vancity_events',
  'src_active_vancouver_events'
);
