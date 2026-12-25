-- Migration 0037: Add DriveBC Lower Mainland, Daily Hive Vancouver Dished,
-- Vancouver Is Awesome Food & Drink, and YVR Deals (official canonical ydeals.com Atom mirror)

-- Ensure target channels exist without overwriting existing user-managed channels
INSERT OR IGNORE INTO channels (
  id, name, slug, icon, color, description, default_topic_tag, default_style_id, prompt_hint, sort_order
) VALUES
  (
    'ch_traffic',
    '交通台',
    'traffic',
    '🚗',
    '#f59e0b',
    '大溫公共交通、道路出行資訊與加拿大車輛安全召回快訊',
    '溫哥華交通',
    NULL,
    '重點整理受影響路線或公路路段、影響方向、封路或延誤詳情與出行提醒。',
    10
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
) VALUES
  (
    'src_drivebc_lower_mainland',
    'DriveBC 大溫路況警報',
    'html',
    'https://api.open511.gov.bc.ca/events?area_id=drivebc.ca/1&status=ACTIVE&limit=100',
    NULL,
    (SELECT id FROM channels WHERE name = '交通台' LIMIT 1),
    60,
    1,
    '交通',
    '{"maxItems": 20, "parser": "drivebc_events"}'
  ),
  (
    'src_dailyhive_dished',
    'Daily Hive Dished 溫哥華飲食',
    'rss',
    'https://dailyhive.com/feed/vancouver/dished',
    NULL,
    (SELECT id FROM channels WHERE name = '飲食台' LIMIT 1),
    60,
    1,
    '餐飲',
    '{"maxItems": 20}'
  ),
  (
    'src_via_food_drink',
    'Vancouver Is Awesome 餐飲美食',
    'rss',
    'https://www.vancouverisawesome.com/rss/food-and-drink',
    NULL,
    (SELECT id FROM channels WHERE name = '飲食台' LIMIT 1),
    60,
    1,
    '餐飲',
    '{"maxItems": 20}'
  ),
  (
    'src_yvrdeals',
    'YVR Deals 溫哥華特價機票',
    'rss',
    'https://ydeals.com/output/rss/yvr.xml',
    'https://yvrdeals.com/atom/1',
    (SELECT id FROM channels WHERE name = '旅遊台' LIMIT 1),
    360,
    1,
    '旅遊',
    '{"maxItems": 15}'
  );
