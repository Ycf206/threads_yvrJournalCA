-- Migration 0036: Add Amazon Creators API enrichment columns to amazon_deals
-- and enable Creators API integration flag with graceful fallback support.

ALTER TABLE amazon_deals ADD COLUMN image_url TEXT;
ALTER TABLE amazon_deals ADD COLUMN brand TEXT;
ALTER TABLE amazon_deals ADD COLUMN availability TEXT;
ALTER TABLE amazon_deals ADD COLUMN is_out_of_stock INTEGER NOT NULL DEFAULT 0;
ALTER TABLE amazon_deals ADD COLUMN merchant_name TEXT;
ALTER TABLE amazon_deals ADD COLUMN features_json TEXT;
ALTER TABLE amazon_deals ADD COLUMN affiliate_url TEXT;
ALTER TABLE amazon_deals ADD COLUMN api_enriched_at TEXT;

INSERT OR IGNORE INTO system_settings (key, value)
VALUES ('amazon_creators_enabled', 'true');
