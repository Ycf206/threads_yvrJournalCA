-- Migration 0028: Remove Vancouver Is Awesome Events data source and all stored items
DELETE FROM feed_items WHERE source_id = 'src_via_events';
DELETE FROM data_sources WHERE id = 'src_via_events';
