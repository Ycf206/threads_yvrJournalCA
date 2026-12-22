-- Migration 0032: Ensure 氣象台 / 旅遊台 / 交通台 channels exist and add 6 verified Canadian & Vancouver data sources
-- Sources added:
-- 1. Environment Canada 大溫天氣警報 -> 氣象台 (60 min, custom GeoMet GeoJSON parser)
-- 2. Noms Magazine 溫哥華美食       -> 飲食台 (60 min, RSS)
-- 3. Prince of Travel               -> 旅遊台 (360 min, RSS)
-- 4. Health Canada 消費品召回       -> 時事台 (360 min, RSS)
-- 5. Transport Canada 車輛召回      -> 交通台 (720 min, custom Atom parser)
-- 6. iPhone in Canada               -> 時事台 (60 min, RSS)

-- Ensure target channels exist without overwriting any existing user-created channels with the same name/slug
INSERT OR IGNORE INTO channels (
  id, name, slug, icon, color, description, default_topic_tag, default_style_id, prompt_hint, sort_order
) VALUES
  (
    'ch_weather',
    '氣象台',
    'weather',
    '🌦️',
    '#06b6d4',
    '大溫及卑詩省天氣警報、極端氣候與出行安全提醒',
    '溫哥華天氣',
    NULL,
    '清楚列明警報等級、受影響區域、生效與預計結束時間，提醒大溫居民出行與居家防範重點。',
    8
  ),
  (
    'ch_travel',
    '旅遊台',
    'travel',
    '✈️',
    '#14b8a6',
    '加拿大機票優惠、Aeroplan 哩程、信用卡旅遊福利與出遊情報',
    '加拿大旅遊',
    NULL,
    '突出實際機票、哩程或信用卡旅遊亮點、適用航線、兌換條件與期限，實用清晰。',
    9
  ),
  (
    'ch_traffic',
    '交通台',
    'traffic',
    '🚗',
    '#f59e0b',
    '大溫公共交通、道路出行資訊與加拿大車輛安全召回快訊',
    '溫哥華交通',
    NULL,
    '重點整理受影響路線或召回車款年份、影響原因與車主／通勤族應採取的行動。',
    10
  );

-- Insert the 6 new data sources linked dynamically to their matching channel IDs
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
) VALUES
  (
    'src_eccc_weather_alerts',
    'Environment Canada 大溫天氣警報',
    'html',
    'https://api.weather.gc.ca/collections/weather-alerts/items?lang=en&f=json&bbox=-123.35,49.0,-122.3,49.45&limit=20',
    NULL,
    (SELECT id FROM channels WHERE name = '氣象台' LIMIT 1),
    60,
    1,
    '氣象',
    '{"maxItems": 10, "parser": "eccc_weather_alerts"}'
  ),
  (
    'src_noms_magazine',
    'Noms Magazine 溫哥華美食',
    'rss',
    'https://nomsmagazine.com/feed/',
    NULL,
    (SELECT id FROM channels WHERE name = '飲食台' LIMIT 1),
    60,
    1,
    '餐飲',
    '{"maxItems": 15}'
  ),
  (
    'src_prince_of_travel',
    'Prince of Travel',
    'rss',
    'https://princeoftravel.com/feed/',
    NULL,
    (SELECT id FROM channels WHERE name = '旅遊台' LIMIT 1),
    360,
    1,
    '旅遊',
    '{"maxItems": 15}'
  ),
  (
    'src_hc_consumer_recalls',
    'Health Canada 消費品召回',
    'rss',
    'https://recalls-rappels.canada.ca/en/feed/consumer-products-alerts-recalls',
    NULL,
    (SELECT id FROM channels WHERE name = '時事台' LIMIT 1),
    360,
    1,
    '時事',
    '{"maxItems": 15}'
  ),
  (
    'src_tc_vehicle_recalls',
    'Transport Canada 車輛召回',
    'rss',
    'https://wwwapps.tc.gc.ca/saf-sec-sur/7/vrdb-bdrv/search-recherche/rss.aspx?lang=eng',
    NULL,
    (SELECT id FROM channels WHERE name = '交通台' LIMIT 1),
    720,
    1,
    '交通',
    '{"maxItems": 15, "parser": "transport_canada_recalls"}'
  ),
  (
    'src_iphone_in_canada',
    'iPhone in Canada',
    'rss',
    'https://www.iphoneincanada.ca/feed/',
    NULL,
    (SELECT id FROM channels WHERE name = '時事台' LIMIT 1),
    60,
    1,
    '時事',
    '{"maxItems": 15}'
  );
