-- Migration 0035: Store per-draft first-reply link preference in approval_queue
-- When include_source_url = 1 and link_in_first_reply = 1, the main post stays link-free
-- and the source URL is automatically published as the first Threads reply (reply_to_id).

ALTER TABLE approval_queue ADD COLUMN link_in_first_reply INTEGER NOT NULL DEFAULT 0;
