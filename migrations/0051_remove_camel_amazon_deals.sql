-- Completely remove CamelCamelCamel RSS deals table, indexes, settings, and logs.
-- Keeps `amazon_publish_history` and `amazon_search_cache` for Amazon Creators API workflow.

DROP INDEX IF EXISTS idx_amazon_deals_active;
DROP INDEX IF EXISTS idx_amazon_deals_asin;
DROP TABLE IF EXISTS amazon_deals;

DELETE FROM system_settings
WHERE key IN (
  'amazon_camel_enabled',
  'amazon_deals_last_sync_date',
  'amazon_deals_last_synced_at',
  'amazon_deals_sync_at_popular',
  'amazon_deals_sync_at_recent',
  'amazon_deals_sync_at_daily'
);

DELETE FROM system_logs
WHERE message LIKE '%CamelCamelCamel%'
   OR message LIKE '%Amazon Deals RSS%'
   OR category = 'amazon_deals';
