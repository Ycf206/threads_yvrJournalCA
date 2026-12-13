-- Migration 0007: Purge stale legacy Destination Vancouver events (/events/<slug>)
-- that were re-inserted by the 20:40 UTC cron race right before Worker 358ae7c finished deploying.
-- Keeps any valid new /events/listings/<slug> items and resets next_fetch_at for immediate live sync.

DELETE FROM feed_items
WHERE source_id = 'src_destination_vancouver'
  AND url NOT LIKE '%/events/listings/%';

UPDATE data_sources
SET next_fetch_at = NULL,
    last_error = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'src_destination_vancouver';
