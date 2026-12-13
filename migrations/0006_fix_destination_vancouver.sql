-- Migration 0006: Fix Destination Vancouver Events source
-- 1. Remove fallback_url so Destination Vancouver never falls back to expired static HTML editorial links
-- 2. Reset next_fetch_at so the next scheduled or manual crawl immediately fetches live Sanity CMS events
-- 3. Purge stale/broken Destination Vancouver feed items (old /events/<slug> 404 links)

UPDATE data_sources
SET fallback_url = NULL,
    next_fetch_at = NULL,
    last_error = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'src_destination_vancouver';

DELETE FROM feed_items
WHERE source_id = 'src_destination_vancouver';
