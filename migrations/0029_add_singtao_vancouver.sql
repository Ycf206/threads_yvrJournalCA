-- Migration 0029: Add Sing Tao Canada Vancouver provincial/local news (溫哥華省市 cat=65) to 時事 data sources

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
  'src_singtao_vancouver',
  '星島溫哥華 省市',
  'html',
  'https://www.singtao.ca/category/65-%E6%BA%AB%E5%93%A5%E8%8F%AF%E7%9C%81%E5%B8%82/',
  NULL,
  NULL,
  60,
  1,
  '時事',
  '{"maxItems": 20, "parser": "singtao_ca"}'
);
