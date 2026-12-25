-- Migration 0040: Remove Sing Tao Vancouver 省市 (src_singtao_vancouver) data source,
-- stored feed items, pending/historical approval drafts, schedule entry, whitelist entry, and logs.

DELETE FROM approval_queue
WHERE source_id = 'src_singtao_vancouver'
   OR feed_url LIKE '%singtao.ca%'
   OR source_name LIKE '%星島%';

DELETE FROM feed_items
WHERE source_id = 'src_singtao_vancouver'
   OR url LIKE '%singtao.ca%'
   OR external_id LIKE 'singtao:%';

DELETE FROM data_sources
WHERE id = 'src_singtao_vancouver'
   OR url LIKE '%singtao.ca%';

DELETE FROM system_logs
WHERE message LIKE '%星島%'
   OR metadata_json LIKE '%src_singtao_vancouver%'
   OR metadata_json LIKE '%singtao.ca%';

UPDATE system_settings
SET value = COALESCE(
      (
        SELECT json_group_array(je.value)
        FROM json_each(system_settings.value) AS je
        WHERE je.value != 'src_singtao_vancouver'
      ),
      '[]'
    ),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'approval_source_ids'
  AND json_valid(value) = 1
  AND value LIKE '%src_singtao_vancouver%';
