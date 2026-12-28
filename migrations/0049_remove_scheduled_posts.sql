-- Remove scheduled publishing queue feature (scheduled_posts table, index, and related logs).

DROP INDEX IF EXISTS idx_scheduled_posts_due;
DROP TABLE IF EXISTS scheduled_posts;

DELETE FROM system_logs
WHERE message LIKE '%排程發佈%'
   OR metadata_json LIKE '%"scheduledId"%'
   OR metadata_json LIKE '%"scheduled_post_id"%';
