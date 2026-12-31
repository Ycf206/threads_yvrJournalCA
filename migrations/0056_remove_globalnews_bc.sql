-- Migration 0056: Remove Global News BC (src_globalnews_bc) data source,
-- stored feed items, and related crawler/system logs.

DELETE FROM feed_items
WHERE source_id = 'src_globalnews_bc'
   OR url LIKE '%globalnews.ca%'
   OR source_id IN (
     SELECT id FROM data_sources
     WHERE name LIKE 'Global News BC%'
        OR url LIKE '%globalnews.ca/bc%'
   );

DELETE FROM data_sources
WHERE id = 'src_globalnews_bc'
   OR name LIKE 'Global News BC%'
   OR url LIKE '%globalnews.ca/bc%';

DELETE FROM system_logs
WHERE message LIKE '%Global News BC%'
   OR metadata_json LIKE '%src_globalnews_bc%'
   OR metadata_json LIKE '%globalnews.ca%';
