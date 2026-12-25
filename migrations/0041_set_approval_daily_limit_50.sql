-- Migration 0041: Raise default approval_daily_limit to 50 in system_settings

INSERT INTO system_settings (key, value, updated_at)
VALUES ('approval_daily_limit', '50', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(key) DO UPDATE SET
  value = '50',
  updated_at = excluded.updated_at;
