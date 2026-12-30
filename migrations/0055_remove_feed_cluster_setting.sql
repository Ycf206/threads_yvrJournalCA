-- Remove cross-source feed clustering setting from system_settings.
DELETE FROM system_settings WHERE key = 'feed_cluster_enabled';
