-- Migration 0010: Clamp log_retention_days to supported options (1, 3, or 7 days)

UPDATE system_settings
SET value = '7', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'log_retention_days' AND CAST(value AS INTEGER) > 7;
