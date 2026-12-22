-- Migration 0030: Remove BrandEating 餐飲新品 data source, stored feed items, schedule entry, and logs

DELETE FROM feed_items WHERE source_id = 'src_brandeating';
DELETE FROM data_sources WHERE id = 'src_brandeating';
DELETE FROM system_logs
WHERE message LIKE '%BrandEating%'
   OR metadata_json LIKE '%src_brandeating%';
