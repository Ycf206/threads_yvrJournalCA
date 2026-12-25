-- Migration 0039: Add What's on Netflix 新片上架 (daily 1440-min check) under 影視 / 影視台

-- Ensure 影視台 channel exists without overwriting existing user-managed channels
INSERT OR IGNORE INTO channels (
  id, name, slug, icon, color, description, default_topic_tag, default_style_id, prompt_hint, sort_order
) VALUES (
  'ch_entertainment',
  '影視台',
  'entertainment',
  '🎬',
  '#ec4899',
  '電影上映、劇集討論、串流平台新片與本地演出',
  '加拿大加拿大加拿大',
  NULL,
  '強調看點與話題性，避免劇透，整理上架日期、類型與評分亮點。',
  5
);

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
  'src_whats_on_netflix',
  'What''s on Netflix 新片上架',
  'html',
  'https://www.whats-on-netflix.com/whats-new/',
  NULL,
  (SELECT id FROM channels WHERE name = '影視台' LIMIT 1),
  1440,
  1,
  '影視',
  '{"maxItems": 25, "parser": "whats_on_netflix"}'
);
