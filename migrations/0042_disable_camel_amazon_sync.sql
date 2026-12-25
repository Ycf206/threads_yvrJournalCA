-- Temporarily pause CamelCamelCamel RSS schedule by default (controllable from Amazon Tab settings)
INSERT INTO system_settings (key, value, updated_at)
VALUES ('amazon_camel_enabled', 'false', datetime('now'))
ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
