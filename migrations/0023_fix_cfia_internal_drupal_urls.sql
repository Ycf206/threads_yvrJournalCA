-- Migration 0023: Repair CFIA recall URLs stored with Drupal internal proxy hostnames
-- (e.g. http://rsams-drupal-nginx/en/alert-recall/...) back to https://recalls-rappels.canada.ca/...

UPDATE feed_items
SET url = 'https://recalls-rappels.canada.ca' || substr(url, 7 + instr(substr(url, 8), '/'))
WHERE source_id = 'src_cfia_recalls'
  AND url LIKE 'http://%'
  AND instr(substr(url, 8), '/') > 0
  AND lower(substr(url, 8, instr(substr(url, 8), '/') - 1)) != 'recalls-rappels.canada.ca';

UPDATE feed_items
SET url = 'https://recalls-rappels.canada.ca' || substr(url, 8 + instr(substr(url, 9), '/'))
WHERE source_id = 'src_cfia_recalls'
  AND url LIKE 'https://%'
  AND instr(substr(url, 9), '/') > 0
  AND lower(substr(url, 9, instr(substr(url, 9), '/') - 1)) != 'recalls-rappels.canada.ca';

UPDATE feed_items
SET url = 'https://' || substr(url, 8)
WHERE source_id = 'src_cfia_recalls'
  AND url LIKE 'http://recalls-rappels.canada.ca/%';
