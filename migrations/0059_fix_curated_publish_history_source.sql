-- Correct source_type for Monster Headphones (B0HWHPF91J) published from Curated Deals before curated source_type was added
UPDATE amazon_publish_history
SET source_type = 'curated'
WHERE UPPER(asin) = 'B0HWHPF91J'
  AND source_type = 'search';
