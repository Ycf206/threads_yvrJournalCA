-- Remove legacy Gemini File Search corpus settings from system_settings.
DELETE FROM system_settings
WHERE key IN (
  'gemini_file_search_store_name',
  'gemini_file_search_doc_name',
  'gemini_file_search_corpus_hash',
  'gemini_file_search_synced_at',
  'gemini_file_search_post_count',
  'gemini_file_search_last_used_at',
  'gemini_file_search_last_chunks',
  'gemini_file_search_last_error'
);
