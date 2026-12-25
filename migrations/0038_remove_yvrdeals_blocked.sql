-- Migration 0038: Remove YVR Deals source (ydeals.com & yvrdeals.com Cloudflare WAF blocks Workers AS13335 with HTTP 403)

DELETE FROM approval_queue WHERE source_id = 'src_yvrdeals';
DELETE FROM feed_items WHERE source_id = 'src_yvrdeals';
DELETE FROM data_sources WHERE id = 'src_yvrdeals';
