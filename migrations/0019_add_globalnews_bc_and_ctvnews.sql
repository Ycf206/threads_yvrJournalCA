-- Migration 0019: Add Global News BC/Canada and CTV News Vancouver/Canada RSS sources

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
    'src_globalnews_bc',
    'Global News BC',
    'rss',
    'https://globalnews.ca/bc/feed/',
    NULL,
    NULL,
    60,
    1,
    '時事',
    '{"maxItems": 15}'
  ),
  (
    'src_globalnews_canada',
    'Global News Canada',
    'rss',
    'https://globalnews.ca/canada/feed/',
    NULL,
    NULL,
    60,
    1,
    '時事',
    '{"maxItems": 15}'
  ),
  (
    'src_ctvnews_vancouver',
    'CTV News Vancouver',
    'rss',
    'https://www.ctvnews.ca/arc/outboundfeeds/rss/category/vancouver/',
    NULL,
    NULL,
    60,
    1,
    '時事',
    '{"maxItems": 15}'
  ),
  (
    'src_ctvnews_canada',
    'CTV News Canada',
    'rss',
    'https://www.ctvnews.ca/arc/outboundfeeds/rss/category/canada/',
    NULL,
    NULL,
    60,
    1,
    '時事',
    '{"maxItems": 15}'
  );
