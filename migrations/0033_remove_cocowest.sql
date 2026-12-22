-- Migration 0033: Remove CocoWest Costco 加西優惠 (src_cocowest) data source,
-- stored feed items, pending/historical approval drafts, schedule entry, whitelist entry, and logs.

DELETE FROM approval_queue
WHERE source_id = 'src_cocowest'
   OR feed_url LIKE '%cocowest.ca%';

DELETE FROM feed_items
WHERE source_id = 'src_cocowest'
   OR url LIKE '%cocowest.ca%';

DELETE FROM data_sources
WHERE id = 'src_cocowest'
   OR url LIKE '%cocowest.ca%';

DELETE FROM system_logs
WHERE message LIKE '%CocoWest%'
   OR metadata_json LIKE '%src_cocowest%'
   OR metadata_json LIKE '%cocowest.ca%';

UPDATE system_settings
SET value = COALESCE(
      (
        SELECT json_group_array(je.value)
        FROM json_each(system_settings.value) AS je
        WHERE je.value != 'src_cocowest'
      ),
      '[]'
    ),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'approval_source_ids'
  AND json_valid(value) = 1
  AND value LIKE '%src_cocowest%';
