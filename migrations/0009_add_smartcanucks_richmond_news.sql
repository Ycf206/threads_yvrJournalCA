-- Migration 0009: Add SmartCanucks Deals & Richmond News (Local News) RSS sources

INSERT OR IGNORE INTO data_sources (
  id, name, type, url, fallback_url, channel_id, frequency_minutes, enabled, config_json
) VALUES
  (
    'src_smartcanucks',
    'SmartCanucks 加拿大優惠',
    'rss',
    'https://smartcanucks.ca/feed/',
    NULL,
    NULL,
    360,
    1,
    '{"maxItems": 20}'
  ),
  (
    'src_richmond_news',
    'Richmond News 列治文新聞',
    'rss',
    'https://www.richmond-news.com/rss/local-news',
    'https://www.richmond-news.com/rss',
    NULL,
    60,
    1,
    '{"maxItems": 20}'
  );
