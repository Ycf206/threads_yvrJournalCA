-- Migration 0012: Add custom category tags to data_sources & enforce Free-tier Gemini models

-- 1. Add custom category column to data_sources
ALTER TABLE data_sources ADD COLUMN category TEXT NOT NULL DEFAULT '';

-- 2. Assign default categories (editable/customizable anytime in Sources tab)
UPDATE data_sources SET category = '時事'
WHERE id IN (
  'src_cbc_bc',
  'src_globalnews_bc',
  'src_dailyhive_news',
  'src_citynews_vancouver',
  'src_bc_gov_news',
  'src_via_news',
  'src_richmond_news'
);

UPDATE data_sources SET category = '活動'
WHERE id IN (
  'src_604now',
  'src_eventbrite_vancouver',
  'src_destination_vancouver',
  'src_via_events'
);

UPDATE data_sources SET category = '交通'
WHERE id IN (
  'src_translink',
  'src_translink_allalerts',
  'src_translink_banner_alerts'
);

UPDATE data_sources SET category = '購物'
WHERE id IN (
  'src_redflagdeals',
  'src_amazon_deals_ca',
  'src_tnt_eflyers',
  'src_smartcanucks'
);

UPDATE data_sources SET category = '餐飲'
WHERE id IN (
  'src_brandeating'
);

-- 3. Migrate away from paid-only Gemini models (Carbon / Neon) to Free-tier Hydrogen
UPDATE system_settings
SET value = 'gemini-4-hydrogen', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'gemini_model' AND value IN ('gemini-4-carbon', 'gemini-4-neon');
