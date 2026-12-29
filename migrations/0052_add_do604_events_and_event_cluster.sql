-- Add Do604 Vancouver Events source and cross-source event clustering toggle setting.

INSERT OR IGNORE INTO data_sources (
  id,
  name,
  type,
  url,
  fallback_url,
  channel_id,
  frequency_minutes,
  enabled,
  category,
  config_json
) VALUES (
  'src_do604_events',
  'Do604 溫哥華活動',
  'html',
  'https://do604.com/events/today/__data.json',
  'https://do604.com/events/weekend/__data.json',
  NULL,
  1440,
  1,
  '活動',
  '{"maxItems": 60, "parser": "do604_events"}'
);

INSERT OR IGNORE INTO system_settings (key, value, updated_at)
VALUES ('event_cluster_enabled', 'true', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
