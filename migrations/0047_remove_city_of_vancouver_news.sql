-- Migration 0047: Remove City of Vancouver News (src_city_of_vancouver_news) data source,
-- stored feed items, pending/historical approval drafts, scheduled posts, whitelist entry, and logs.
-- Note: Uses vancouver.ca/news-calendar specifically so activevancouver.ca/events is never affected.

DELETE FROM scheduled_posts
WHERE source_url LIKE '%vancouver.ca/news-calendar%'
   OR feed_item_id IN (
     SELECT id FROM feed_items
     WHERE source_id IN ('src_city_of_vancouver_news', 'src_city_vancouver')
        OR url LIKE '%vancouver.ca/news-calendar%'
   );

DELETE FROM approval_queue
WHERE source_id IN ('src_city_of_vancouver_news', 'src_city_vancouver')
   OR feed_url LIKE '%vancouver.ca/news-calendar%'
   OR source_name = '溫哥華市政府新聞'
   OR source_name = 'City of Vancouver News';

DELETE FROM feed_items
WHERE source_id IN ('src_city_of_vancouver_news', 'src_city_vancouver')
   OR url LIKE '%vancouver.ca/news-calendar%';

DELETE FROM data_sources
WHERE id IN ('src_city_of_vancouver_news', 'src_city_vancouver')
   OR url LIKE '%vancouver.ca/news-calendar%'
   OR name = '溫哥華市政府新聞';

DELETE FROM system_logs
WHERE message LIKE '%溫哥華市政府新聞%'
   OR metadata_json LIKE '%src_city_of_vancouver_news%'
   OR metadata_json LIKE '%vancouver.ca/news-calendar%';

UPDATE system_settings
SET value = COALESCE(
      (
        SELECT json_group_array(je.value)
        FROM json_each(system_settings.value) AS je
        WHERE je.value NOT IN ('src_city_of_vancouver_news', 'src_city_vancouver')
      ),
      '[]'
    ),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'approval_source_ids'
  AND json_valid(value) = 1
  AND (
    value LIKE '%src_city_of_vancouver_news%'
    OR value LIKE '%src_city_vancouver%'
  );
