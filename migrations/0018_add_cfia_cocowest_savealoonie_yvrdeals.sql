-- Migration 0018: Add CFIA Food Recalls, CocoWest (Costco BC), SaveaLoonie, and YVR Deals RSS/Atom sources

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
    'src_cfia_recalls',
    'CFIA 加拿大食品召回警報',
    'rss',
    'https://recalls-rappels.canada.ca/en/feed/cfia-alerts-recalls',
    NULL,
    NULL,
    360,
    1,
    '餐飲',
    '{"maxItems": 20}'
  ),
  (
    'src_cocowest',
    'CocoWest Costco 加西優惠',
    'rss',
    'https://cocowest.ca/feed/',
    NULL,
    NULL,
    720,
    1,
    '購物',
    '{"maxItems": 15}'
  ),
  (
    'src_savealoonie',
    'SaveaLoonie 加拿大優惠',
    'rss',
    'https://www.savealoonie.com/feed/',
    NULL,
    NULL,
    360,
    1,
    '購物',
    '{"maxItems": 20}'
  ),
  (
    'src_yvrdeals',
    'YVR Deals 溫哥華特價機票',
    'rss',
    'https://yvrdeals.com/atom/1',
    NULL,
    NULL,
    360,
    1,
    '購物',
    '{"maxItems": 15}'
  );
