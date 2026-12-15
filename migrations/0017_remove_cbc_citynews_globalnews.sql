-- Migration 0017: Remove CBC British Columbia News, CityNews Vancouver, and Global News BC data sources

DELETE FROM feed_items
WHERE source_id IN (
  'src_cbc_bc',
  'src_citynews_vancouver',
  'src_globalnews_bc'
);

DELETE FROM data_sources
WHERE id IN (
  'src_cbc_bc',
  'src_citynews_vancouver',
  'src_globalnews_bc'
);
