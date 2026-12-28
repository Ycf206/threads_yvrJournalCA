-- Remove BC Ferries Service Notices data source, feed items, and related system logs.

DELETE FROM feed_items
WHERE source_id = 'src_bcferries_notices';

DELETE FROM data_sources
WHERE id = 'src_bcferries_notices';

DELETE FROM system_logs
WHERE message LIKE '%BC Ferries%'
   OR message LIKE '%bcferries%'
   OR metadata_json LIKE '%src_bcferries_notices%';
