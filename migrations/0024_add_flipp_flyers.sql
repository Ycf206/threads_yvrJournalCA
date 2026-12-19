-- Migration 0024: Dedicated Flipp Vancouver Flyers table for Flyer tab
-- Daily sync inserts only stores whose flyer valid_from matches today (skipping unchanged ongoing flyers).

CREATE TABLE IF NOT EXISTS flipp_flyers (
  id TEXT PRIMARY KEY,
  flipp_id TEXT NOT NULL UNIQUE,
  merchant TEXT NOT NULL,
  merchant_logo TEXT,
  name TEXT NOT NULL,
  categories_json TEXT NOT NULL DEFAULT '[]',
  valid_from TEXT NOT NULL,
  valid_to TEXT NOT NULL,
  thumbnail_url TEXT,
  flyer_url TEXT NOT NULL,
  items_summary TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'published')),
  is_deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_flipp_flyers_active
  ON flipp_flyers(is_deleted, status, valid_from DESC, merchant ASC);

CREATE INDEX IF NOT EXISTS idx_flipp_flyers_valid_to
  ON flipp_flyers(valid_to);

-- Remove legacy standalone T&T eFlyer (and any leftover Flipp feed source) now superseded by the Flyer tab
DELETE FROM feed_items
WHERE source_id IN (
  SELECT id FROM data_sources
  WHERE id IN ('src_tnt_eflyers', 'src_flipp_flyers')
     OR url LIKE '%tntsupermarket.com%'
);

DELETE FROM data_sources
WHERE id IN ('src_tnt_eflyers', 'src_flipp_flyers')
   OR url LIKE '%tntsupermarket.com%';
