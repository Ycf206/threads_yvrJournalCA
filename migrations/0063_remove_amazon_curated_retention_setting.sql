-- Remove legacy amazon_curated_retention_days setting (curated deals now strictly display today-only items).
DELETE FROM system_settings WHERE key = 'amazon_curated_retention_days';
