-- Migration 0015: Remove Amazon Creators API data source, cached OAuth settings,
-- and initialize standalone Amazon tab style reference setting.

DELETE FROM feed_items WHERE source_id = 'src_amazon_deals_ca';
DELETE FROM data_sources WHERE id = 'src_amazon_deals_ca' OR type = 'amazon';

DELETE FROM system_settings
WHERE key IN (
  'amazon_marketplace',
  'amazon_credential_version',
  'amazon_partner_tag',
  'amazon_oauth_token_encrypted',
  'amazon_oauth_expires_at'
);

INSERT OR IGNORE INTO system_settings (key, value)
VALUES ('amazon_style_reference', '');
