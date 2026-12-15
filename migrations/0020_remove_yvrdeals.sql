-- Migration 0020: Remove YVR Deals source (Cloudflare WAF blocks Workers edge AS13335 fetches with HTTP 403)

DELETE FROM feed_items WHERE source_id = 'src_yvrdeals';
DELETE FROM data_sources WHERE id = 'src_yvrdeals';
