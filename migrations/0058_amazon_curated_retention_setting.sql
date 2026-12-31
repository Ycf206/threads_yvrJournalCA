-- Default retention window (days) for Amazon Curated Deals (SoFarSoCheap) list items (0 = unlimited)
INSERT OR IGNORE INTO system_settings (key, value, updated_at)
VALUES ('amazon_curated_retention_days', '7', datetime('now'));
