-- Migration 0066: Replace Epic Games Store free games source (src_epic_free_games)
-- with GamerPower PC free games API (src_gamerpower_pc_free_games), cleaning up
-- old Epic Games feed items, data source row, and crawler logs.

DELETE FROM feed_items
WHERE source_id = 'src_epic_free_games'
   OR source_id IN (
     SELECT id FROM data_sources
     WHERE url LIKE '%store-site-backend-static.ak.epicgames.com%'
        OR config_json LIKE '%"epic_free_games"%'
   );

DELETE FROM data_sources
WHERE id = 'src_epic_free_games'
   OR url LIKE '%store-site-backend-static.ak.epicgames.com%'
   OR config_json LIKE '%"epic_free_games"%';

DELETE FROM system_logs
WHERE message LIKE '%Epic Games Store 限免遊戲%'
   OR metadata_json LIKE '%src_epic_free_games%'
   OR metadata_json LIKE '%epic_free_games%';

INSERT OR IGNORE INTO data_sources (
  id, name, type, url, channel_id, frequency_minutes, enabled, category, config_json
) VALUES (
  'src_gamerpower_pc_free_games',
  'GamerPower PC 限免遊戲',
  'html',
  'https://www.gamerpower.com/api/giveaways?platform=pc&type=game&sort-by=date',
  (SELECT id FROM channels WHERE name = '遊戲台' LIMIT 1),
  720,
  1,
  '遊戲',
  '{"maxItems": 15, "parser": "gamerpower_pc_free_games"}'
);
