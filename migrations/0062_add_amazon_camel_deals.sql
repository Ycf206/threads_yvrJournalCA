-- CamelCamelCamel CA Real-Time Price Drops (top_drops/feed?t=recent)
-- Strictly retains today-only (America/Vancouver) price drops; previous-day rows are purged on rollover.
CREATE TABLE IF NOT EXISTS amazon_camel_deals (
  id TEXT PRIMARY KEY,
  asin TEXT NOT NULL,
  guid TEXT NOT NULL,
  title TEXT NOT NULL,
  raw_title TEXT NOT NULL,
  price_summary TEXT NOT NULL DEFAULT '',
  discount_pct REAL,
  savings_amount REAL,
  current_price REAL,
  original_price REAL,
  current_price_display TEXT,
  original_price_display TEXT,
  savings_display TEXT,
  camel_url TEXT NOT NULL,
  amazon_url TEXT NOT NULL,
  image_url TEXT,
  brand TEXT,
  deal_badge TEXT,
  features_json TEXT,
  creators_json TEXT,
  is_out_of_stock INTEGER NOT NULL DEFAULT 0,
  pub_date TEXT NOT NULL,
  fetched_date TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  enriched_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_amazon_camel_deals_day_asin
  ON amazon_camel_deals (fetched_date, asin);

CREATE INDEX IF NOT EXISTS idx_amazon_camel_deals_date_pub
  ON amazon_camel_deals (fetched_date, pub_date DESC);
