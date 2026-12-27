-- Migration 0048: Completely remove the Approval Queue (審批系統) table,
-- indexes, scheduled_posts.approval_id column, system_settings keys, and logs.

DROP INDEX IF EXISTS idx_approval_queue_status_date;
DROP INDEX IF EXISTS idx_approval_queue_generated_date;
DROP INDEX IF EXISTS idx_approval_queue_source_status;
DROP TABLE IF EXISTS approval_queue;

ALTER TABLE scheduled_posts DROP COLUMN approval_id;

DELETE FROM system_settings
WHERE key LIKE 'approval_%';

DELETE FROM system_logs
WHERE message LIKE '%審批%'
   OR metadata_json LIKE '%approval%';
