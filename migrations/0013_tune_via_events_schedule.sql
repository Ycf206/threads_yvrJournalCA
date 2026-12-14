-- Migration 0013: Tune Vancouver Is Awesome Events RSS frequency from 24h -> 6h
-- Because feed_items are today-only for editorial RSS feeds, a 24-hour schedule can miss
-- weekday afternoon articles until the following morning (when they become yesterday's items).
UPDATE data_sources
SET frequency_minutes = 360,
    next_fetch_at = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'src_via_events'
  AND frequency_minutes = 1440;
