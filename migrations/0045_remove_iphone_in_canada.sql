-- Migration 0045: Remove iPhone in Canada (src_iphone_in_canada) data source,
-- stored feed items, pending/historical approval drafts, schedule entry, whitelist entry, and logs.

DELETE FROM approval_queue
WHERE source_id = 'src_iphone_in_canada'
   OR feed_url LIKE '%iphoneincanada.ca%'
   OR source_name LIKE '%iPhone in Canada%';

DELETE FROM feed_items
WHERE source_id = 'src_iphone_in_canada'
   OR url LIKE '%iphoneincanada.ca%';

DELETE FROM data_sources
WHERE id = 'src_iphone_in_canada'
   OR url LIKE '%iphoneincanada.ca%'
   OR name = 'iPhone in Canada';

DELETE FROM system_logs
WHERE message LIKE '%iPhone in Canada%'
   OR metadata_json LIKE '%src_iphone_in_canada%'
   OR metadata_json LIKE '%iphoneincanada.ca%';

UPDATE system_settings
SET value = COALESCE(
      (
        SELECT json_group_array(je.value)
        FROM json_each(system_settings.value) AS je
        WHERE je.value != 'src_iphone_in_canada'
      ),
      '[]'
    ),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'approval_source_ids'
  AND json_valid(value) = 1
  AND value LIKE '%src_iphone_in_canada%';
