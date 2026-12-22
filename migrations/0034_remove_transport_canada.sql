-- Migration 0034: Remove Transport Canada 車輛召回 (src_tc_vehicle_recalls) data source,
-- stored feed items, pending/historical approval drafts, schedule entry, whitelist entry, and logs.

DELETE FROM approval_queue
WHERE source_id = 'src_tc_vehicle_recalls'
   OR feed_url LIKE '%tc.gc.ca%'
   OR source_name LIKE '%Transport Canada%';

DELETE FROM feed_items
WHERE source_id = 'src_tc_vehicle_recalls'
   OR url LIKE '%tc.gc.ca%'
   OR external_id LIKE 'tc-recall:%';

DELETE FROM data_sources
WHERE id = 'src_tc_vehicle_recalls'
   OR url LIKE '%tc.gc.ca%';

DELETE FROM system_logs
WHERE message LIKE '%Transport Canada%'
   OR metadata_json LIKE '%src_tc_vehicle_recalls%'
   OR metadata_json LIKE '%tc.gc.ca%';

UPDATE system_settings
SET value = COALESCE(
      (
        SELECT json_group_array(je.value)
        FROM json_each(system_settings.value) AS je
        WHERE je.value != 'src_tc_vehicle_recalls'
      ),
      '[]'
    ),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'approval_source_ids'
  AND json_valid(value) = 1
  AND value LIKE '%src_tc_vehicle_recalls%';
