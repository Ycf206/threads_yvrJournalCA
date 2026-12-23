import type { GeminiFileSearchLiveCheck } from "../../shared/types";
import { sha256Hex } from "../lib/crypto";
import { writeLog } from "../lib/logger";
import { getAllSettings, upsertSettingsBatch, type SettingsMap } from "../lib/settings";
import type { WorkerEnv } from "../types";

const GEMINI_V1BETA_BASE = "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_UPLOAD_V1BETA_BASE = "https://generativelanguage.googleapis.com/upload/v1beta";
const FILE_SEARCH_STORE_DISPLAY_NAME = "yvr-journal-ca-past-posts";
const LEADING_CHANNEL_PREFIX_RE = /^【([^】]{1,16})】\s*/;

export interface PublishedPostCorpusRow {
  id: string;
  channel_id: string | null;
  content: string;
  published_at: string | null;
}

export interface FileSearchCorpusBuildResult {
  markdown: string;
  postCount: number;
  byteSize: number;
}

export interface FileSearchSyncResult {
  synced: boolean;
  skippedReason?: "empty" | "unchanged";
  storeName: string | null;
  documentName: string | null;
  postCount: number;
  byteSize: number;
  syncedAt: string | null;
  indexingPending?: boolean;
}

interface FileSearchStoreResource {
  name?: string;
  displayName?: string;
  activeDocumentsCount?: string;
  pendingDocumentsCount?: string;
  failedDocumentsCount?: string;
  sizeBytes?: string;
}

interface FileSearchOperation {
  name?: string;
  done?: boolean;
  error?: { code?: number; message?: string };
  response?: {
    parent?: string;
    documentName?: string;
    mimeType?: string;
    sizeBytes?: string;
  };
}

interface FileSearchDocumentsListResponse {
  documents?: Array<{ name?: string; displayName?: string; state?: string }>;
  nextPageToken?: string;
}

function normalizePostBody(raw: string): {
  clean: string;
  extractedChannel: string | null;
  isPaidLink: boolean;
} {
  const trimmed = raw.trim();
  const isPaidLink = /\bPaid\s+link\s*:/i.test(trimmed);
  const prefixMatch = trimmed.match(LEADING_CHANNEL_PREFIX_RE);
  const extractedChannel = prefixMatch?.[1]?.trim() || null;
  const withoutPrefix = prefixMatch ? trimmed.slice(prefixMatch[0].length) : trimmed;
  const clean = withoutPrefix
    .replace(/\s*(?:Paid\s+link\s*:\s*)?https?:\/\/\S+\s*$/gi, "")
    .trim();
  return { clean, extractedChannel, isPaidLink };
}

/**
 * Formats all published Threads posts into a clean, structured Markdown corpus
 * optimized for Gemini File Search semantic retrieval:
 * - Preserves channel context and publish date per entry
 * - Strips trailing URLs / Paid link markers so old links never leak into new posts
 * - Skips empty, media-only, or ultra-short (< 15 chars) bodies and deduplicates exact matches
 * - Excludes Amazon `Paid link:` affiliate posts when sufficient editorial posts exist
 */
export function buildPastPostsFileSearchCorpus(
  rows: PublishedPostCorpusRow[],
  channelNameById: ReadonlyMap<string, string>
): FileSearchCorpusBuildResult {
  interface Entry {
    channelName: string;
    dateLabel: string;
    body: string;
    isPaidLink: boolean;
  }

  const editorialEntries: Entry[] = [];
  const paidEntries: Entry[] = [];
  const seenIds = new Set<string>();
  const seenBodies = new Set<string>();

  for (const row of rows) {
    if (!row?.id || seenIds.has(row.id)) continue;
    seenIds.add(row.id);

    const { clean, extractedChannel, isPaidLink } = normalizePostBody(row.content ?? "");
    if (!clean || clean === "(媒體帖文)" || clean.length < 15) continue;
    if (seenBodies.has(clean)) continue;
    seenBodies.add(clean);

    const channelName =
      (row.channel_id ? channelNameById.get(row.channel_id) : undefined) ||
      extractedChannel ||
      "綜合";
    const dateLabel = row.published_at ? row.published_at.slice(0, 10) : "未知日期";

    const entry: Entry = { channelName, dateLabel, body: clean, isPaidLink };
    if (isPaidLink) {
      paidEntries.push(entry);
    } else {
      editorialEntries.push(entry);
    }
  }

  const selected = editorialEntries.length >= 5 ? editorialEntries : [...editorialEntries, ...paidEntries];
  if (selected.length === 0) {
    return { markdown: "", postCount: 0, byteSize: 0 };
  }

  const lines: string[] = [
    "# @yvr_journal.ca 過往 Threads 帖文語料庫",
    "",
    "本語料庫收錄溫哥華資訊 Threads 帳號 @yvr_journal.ca 過往實際發佈的帖文，供寫作時學習帳號真實語感、用詞習慣、分段空行節奏與自然收尾方式。",
    "",
  ];

  for (const entry of selected) {
    lines.push(
      "---",
      `## 分台：${entry.channelName}｜日期：${entry.dateLabel}`,
      entry.body,
      ""
    );
  }

  const markdown = lines.join("\n").trim() + "\n";
  const byteSize = new TextEncoder().encode(markdown).byteLength;
  return { markdown, postCount: selected.length, byteSize };
}

async function fetchGeminiJson<T>(
  url: string,
  apiKey: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<{ ok: boolean; status: number; data: T | null; errorText: string }> {
  const { timeoutMs = 20_000, headers, ...rest } = init ?? {};
  const resp = await fetch(url, {
    ...rest,
    headers: {
      "x-goog-api-key": apiKey,
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!resp.ok) {
    const errorText = (await resp.text()).slice(0, 400);
    return { ok: false, status: resp.status, data: null, errorText };
  }

  const text = await resp.text();
  if (!text.trim()) {
    return { ok: true, status: resp.status, data: null, errorText: "" };
  }
  try {
    return { ok: true, status: resp.status, data: JSON.parse(text) as T, errorText: "" };
  } catch {
    return { ok: true, status: resp.status, data: null, errorText: "" };
  }
}

async function ensureFileSearchStore(
  apiKey: string,
  existingStoreName: string | null
): Promise<{ storeName: string; created: boolean }> {
  if (existingStoreName && existingStoreName.startsWith("fileSearchStores/")) {
    const check = await fetchGeminiJson<FileSearchStoreResource>(
      `${GEMINI_V1BETA_BASE}/${existingStoreName}`,
      apiKey,
      { method: "GET", timeoutMs: 12_000 }
    );
    if (check.ok && check.data?.name) {
      return { storeName: check.data.name, created: false };
    }
    if (check.status !== 404 && check.status !== 400) {
      throw new Error(
        `檢查 Gemini File Search Store 失敗 (HTTP ${check.status}): ${check.errorText}`
      );
    }
  }

  const created = await fetchGeminiJson<FileSearchStoreResource>(
    `${GEMINI_V1BETA_BASE}/fileSearchStores`,
    apiKey,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: FILE_SEARCH_STORE_DISPLAY_NAME }),
      timeoutMs: 15_000,
    }
  );

  if (!created.ok || !created.data?.name) {
    throw new Error(
      `建立 Gemini File Search Store 失敗 (HTTP ${created.status}): ${created.errorText}`
    );
  }

  return { storeName: created.data.name, created: true };
}

async function uploadMarkdownToFileSearchStore(
  apiKey: string,
  storeName: string,
  markdown: string,
  displayName: string
): Promise<FileSearchOperation> {
  const bytes = new TextEncoder().encode(markdown);
  const startUrl = `${GEMINI_UPLOAD_V1BETA_BASE}/${storeName}:uploadToFileSearchStore`;

  const startResp = await fetch(startUrl, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(bytes.byteLength),
      "X-Goog-Upload-Header-Content-Type": "text/markdown",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      displayName,
      mimeType: "text/markdown",
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!startResp.ok) {
    const errText = (await startResp.text()).slice(0, 400);
    throw new Error(
      `啟動 File Search 語料上傳失敗 (HTTP ${startResp.status}): ${errText}`
    );
  }

  const uploadUrl = startResp.headers.get("x-goog-upload-url");
  if (!uploadUrl) {
    throw new Error("Gemini File Search 上傳未回傳 x-goog-upload-url 標頭");
  }

  const finalizeResp = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(bytes.byteLength),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
      "Content-Type": "text/markdown; charset=utf-8",
    },
    body: bytes,
    signal: AbortSignal.timeout(20_000),
  });

  if (!finalizeResp.ok) {
    const errText = (await finalizeResp.text()).slice(0, 400);
    throw new Error(
      `上傳 File Search 語料失敗 (HTTP ${finalizeResp.status}): ${errText}`
    );
  }

  return (await finalizeResp.json()) as FileSearchOperation;
}

async function waitForFileSearchOperation(
  apiKey: string,
  initialOp: FileSearchOperation,
  maxWaitMs = 15_000
): Promise<{ done: boolean; documentName: string | null }> {
  let op = initialOp;
  const deadline = Date.now() + maxWaitMs;

  while (!op.done && op.name && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const poll = await fetchGeminiJson<FileSearchOperation>(
      `${GEMINI_V1BETA_BASE}/${op.name}`,
      apiKey,
      { method: "GET", timeoutMs: 10_000 }
    );
    if (!poll.ok || !poll.data) {
      break;
    }
    op = poll.data;
  }

  if (op.error?.message) {
    throw new Error(`Gemini File Search 索引處理失敗：${op.error.message}`);
  }

  return {
    done: Boolean(op.done),
    documentName: op.response?.documentName ?? null,
  };
}

async function cleanupOldStoreDocuments(
  apiKey: string,
  storeName: string,
  keepDocumentName: string
): Promise<number> {
  const listRes = await fetchGeminiJson<FileSearchDocumentsListResponse>(
    `${GEMINI_V1BETA_BASE}/${storeName}/documents?pageSize=20`,
    apiKey,
    { method: "GET", timeoutMs: 10_000 }
  );

  if (!listRes.ok || !listRes.data?.documents?.length) {
    return 0;
  }

  let deleted = 0;
  for (const doc of listRes.data.documents) {
    if (!doc.name || doc.name === keepDocumentName) continue;
    const del = await fetchGeminiJson<unknown>(
      `${GEMINI_V1BETA_BASE}/${doc.name}?force=true`,
      apiKey,
      { method: "DELETE", timeoutMs: 10_000 }
    );
    if (del.ok) deleted++;
  }
  return deleted;
}

/**
 * Syncs all published Threads posts from D1 into a persistent Gemini FileSearchStore.
 * Uses SHA-256 content hashing to avoid redundant re-uploads when no new posts were published.
 */
export async function syncPastPostsToGeminiFileSearch(
  db: D1Database,
  env: WorkerEnv,
  options?: { force?: boolean; preloadedSettings?: SettingsMap }
): Promise<FileSearchSyncResult> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("尚未設定 GEMINI_API_KEY，無法同步 Gemini File Search 語料庫。");
  }

  const settings = options?.preloadedSettings ?? (await getAllSettings(db, env));

  const [postsRes, channelsRes] = await db.batch([
    db.prepare(
      `SELECT id, channel_id, content, published_at
       FROM posts
       WHERE status = 'published' AND LENGTH(TRIM(content)) >= 15
       ORDER BY published_at DESC`
    ),
    db.prepare(`SELECT id, name FROM channels`),
  ]);

  const postRows = (postsRes.results as unknown as PublishedPostCorpusRow[]) ?? [];
  const channelRows = (channelsRes.results as unknown as Array<{ id: string; name: string }>) ?? [];
  const channelMap = new Map(channelRows.map((ch) => [ch.id, ch.name]));

  const corpus = buildPastPostsFileSearchCorpus(postRows, channelMap);
  if (corpus.postCount === 0) {
    return {
      synced: false,
      skippedReason: "empty",
      storeName: settings.gemini_file_search_store_name,
      documentName: settings.gemini_file_search_doc_name,
      postCount: 0,
      byteSize: 0,
      syncedAt: settings.gemini_file_search_synced_at,
    };
  }

  const corpusHash = await sha256Hex(corpus.markdown);
  if (
    !options?.force &&
    settings.gemini_file_search_store_name &&
    settings.gemini_file_search_corpus_hash === corpusHash &&
    settings.gemini_file_search_post_count === corpus.postCount
  ) {
    return {
      synced: false,
      skippedReason: "unchanged",
      storeName: settings.gemini_file_search_store_name,
      documentName: settings.gemini_file_search_doc_name,
      postCount: corpus.postCount,
      byteSize: corpus.byteSize,
      syncedAt: settings.gemini_file_search_synced_at,
    };
  }

  const { storeName, created } = await ensureFileSearchStore(
    apiKey,
    settings.gemini_file_search_store_name
  );

  const displayName = `yvr-journal-ca-posts-${new Date().toISOString().slice(0, 10)}.md`;
  let operation: FileSearchOperation;
  try {
    operation = await uploadMarkdownToFileSearchStore(
      apiKey,
      storeName,
      corpus.markdown,
      displayName
    );
  } catch (err) {
    // Newly created FileSearchStores can briefly return 404 due to propagation delay; retry once
    if (created && err instanceof Error && /HTTP\s*404/i.test(err.message)) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      operation = await uploadMarkdownToFileSearchStore(
        apiKey,
        storeName,
        corpus.markdown,
        displayName
      );
    } else {
      throw err;
    }
  }

  const opResult = await waitForFileSearchOperation(apiKey, operation, 15_000);
  const newDocName = opResult.documentName;

  if (opResult.done && newDocName) {
    try {
      await cleanupOldStoreDocuments(apiKey, storeName, newDocName);
    } catch {
      // Non-fatal: old docs can be cleaned up on the next sync
    }
  }

  const syncedAt = new Date().toISOString();
  await upsertSettingsBatch(db, [
    ["gemini_file_search_store_name", storeName],
    ["gemini_file_search_doc_name", newDocName ?? settings.gemini_file_search_doc_name ?? ""],
    ["gemini_file_search_corpus_hash", corpusHash],
    ["gemini_file_search_synced_at", syncedAt],
    ["gemini_file_search_post_count", String(corpus.postCount)],
    ["gemini_file_search_last_error", ""],
  ]);

  await writeLog(
    db,
    "success",
    "gemini",
    `已同步 ${corpus.postCount} 篇過往帖文至 Gemini File Search 語料庫（${Math.max(1, Math.round(corpus.byteSize / 1024))} KB）`,
    {
      storeName,
      documentName: newDocName,
      postCount: corpus.postCount,
      byteSize: corpus.byteSize,
      indexingPending: !opResult.done,
    }
  );

  return {
    synced: true,
    storeName,
    documentName: newDocName,
    postCount: corpus.postCount,
    byteSize: corpus.byteSize,
    syncedAt,
    indexingPending: !opResult.done,
  };
}

/**
 * Ensures the persistent Gemini File Search store is ready for Feed generation.
 * - If already synced, returns immediately with zero network overhead.
 * - If not synced yet, automatically bootstraps from D1 published posts once.
 * - Never throws so post generation remains resilient even if sync temporarily fails.
 */
export async function resolveFileSearchStoreForGeneration(
  db: D1Database,
  env: WorkerEnv,
  settings: SettingsMap
): Promise<{ storeName: string; indexedPostCount: number } | null> {
  if (settings.gemini_file_search_store_name && settings.gemini_file_search_post_count > 0) {
    return {
      storeName: settings.gemini_file_search_store_name,
      indexedPostCount: settings.gemini_file_search_post_count,
    };
  }

  try {
    const syncRes = await syncPastPostsToGeminiFileSearch(db, env, {
      force: false,
      preloadedSettings: settings,
    });
    if (syncRes.storeName && syncRes.postCount > 0) {
      return {
        storeName: syncRes.storeName,
        indexedPostCount: syncRes.postCount,
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await recordFileSearchGenerationTelemetry(db, { used: false, chunks: 0, error: msg }).catch(
      () => undefined
    );
    await writeLog(
      db,
      "warn",
      "gemini",
      `自動初始化 Gemini File Search 語料庫失敗（本次將改用純風格清單生成）：${msg}`
    );
  }

  return null;
}

/**
 * Clears cached store reference when Google reports the remote FileSearchStore no longer exists.
 */
export async function clearInvalidFileSearchStoreReference(db: D1Database): Promise<void> {
  await upsertSettingsBatch(db, [
    ["gemini_file_search_store_name", ""],
    ["gemini_file_search_doc_name", ""],
    ["gemini_file_search_corpus_hash", ""],
  ]);
}

/**
 * Persists lightweight telemetry after each Feed/Manual generation so users can verify
 * whether Gemini File Search was actually attached and retrieved past-post chunks.
 */
export async function recordFileSearchGenerationTelemetry(
  db: D1Database,
  params: { used: boolean; chunks: number; error?: string | null }
): Promise<void> {
  const entries: Array<[string, string]> = [];
  if (params.used) {
    entries.push(
      ["gemini_file_search_last_used_at", new Date().toISOString()],
      ["gemini_file_search_last_chunks", String(Math.max(0, Math.floor(params.chunks)))],
      ["gemini_file_search_last_error", ""]
    );
  } else if (params.error) {
    entries.push(["gemini_file_search_last_error", params.error.slice(0, 300)]);
  }
  if (entries.length > 0) {
    await upsertSettingsBatch(db, entries);
  }
}

/**
 * Queries the live Google Gemini FileSearchStore endpoint to verify active document indexing
 * and remote connection health.
 */
export async function checkGeminiFileSearchStatus(
  db: D1Database,
  env: WorkerEnv,
  preloadedSettings?: SettingsMap
): Promise<GeminiFileSearchLiveCheck> {
  const settings = preloadedSettings ?? (await getAllSettings(db, env));
  const base = {
    storeName: settings.gemini_file_search_store_name,
    syncedAt: settings.gemini_file_search_synced_at,
    indexedPostCount: settings.gemini_file_search_post_count,
    lastUsedAt: settings.gemini_file_search_last_used_at,
    lastChunks: settings.gemini_file_search_last_chunks,
    lastError: settings.gemini_file_search_last_error,
  };

  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return {
      ...base,
      connected: false,
      state: "error",
      activeDocumentsCount: 0,
      pendingDocumentsCount: 0,
      failedDocumentsCount: 0,
      sizeBytes: 0,
      message: "尚未設定 GEMINI_API_KEY",
    };
  }

  if (!settings.gemini_file_search_store_name) {
    return {
      ...base,
      connected: false,
      state: "not_initialized",
      activeDocumentsCount: 0,
      pendingDocumentsCount: 0,
      failedDocumentsCount: 0,
      sizeBytes: 0,
      message: "尚未建立語料庫（按「立即同步」或首次生成資訊帖文時會自動建立）",
    };
  }

  const res = await fetchGeminiJson<FileSearchStoreResource>(
    `${GEMINI_V1BETA_BASE}/${settings.gemini_file_search_store_name}`,
    apiKey,
    { method: "GET", timeoutMs: 12_000 }
  );

  if (!res.ok) {
    if (res.status === 404) {
      await clearInvalidFileSearchStoreReference(db).catch(() => undefined);
      return {
        ...base,
        storeName: null,
        connected: false,
        state: "missing_remote",
        activeDocumentsCount: 0,
        pendingDocumentsCount: 0,
        failedDocumentsCount: 0,
        sizeBytes: 0,
        message: "遠端語料庫不存在或已被清除，請按「立即同步」重新建立",
      };
    }
    const errMsg = `HTTP ${res.status}: ${res.errorText}`;
    await upsertSettingsBatch(db, [["gemini_file_search_last_error", errMsg.slice(0, 300)]]).catch(
      () => undefined
    );
    return {
      ...base,
      lastError: errMsg,
      connected: false,
      state: "error",
      activeDocumentsCount: 0,
      pendingDocumentsCount: 0,
      failedDocumentsCount: 0,
      sizeBytes: 0,
      message: `檢查遠端語料庫失敗（${errMsg}）`,
    };
  }

  const activeDocumentsCount = Number(res.data?.activeDocumentsCount ?? "0") || 0;
  const pendingDocumentsCount = Number(res.data?.pendingDocumentsCount ?? "0") || 0;
  const failedDocumentsCount = Number(res.data?.failedDocumentsCount ?? "0") || 0;
  const sizeBytes = Number(res.data?.sizeBytes ?? "0") || 0;

  if (activeDocumentsCount > 0) {
    if (settings.gemini_file_search_last_error) {
      await upsertSettingsBatch(db, [["gemini_file_search_last_error", ""]]).catch(() => undefined);
    }
    return {
      ...base,
      lastError: null,
      connected: true,
      state: "connected",
      activeDocumentsCount,
      pendingDocumentsCount,
      failedDocumentsCount,
      sizeBytes,
      message: `遠端語料庫已連線且就緒（${activeDocumentsCount} 份啟用文件 · ${Math.max(1, Math.round(sizeBytes / 1024))} KB）`,
    };
  }

  if (pendingDocumentsCount > 0) {
    return {
      ...base,
      connected: false,
      state: "indexing",
      activeDocumentsCount,
      pendingDocumentsCount,
      failedDocumentsCount,
      sizeBytes,
      message: `遠端語料庫正在建立索引中（${pendingDocumentsCount} 份處理中），請稍候再測`,
    };
  }

  return {
    ...base,
    connected: false,
    state: "not_initialized",
    activeDocumentsCount,
    pendingDocumentsCount,
    failedDocumentsCount,
    sizeBytes,
    message:
      failedDocumentsCount > 0
        ? `遠端語料庫有 ${failedDocumentsCount} 份索引失敗文件，請按「立即同步」重建`
        : "遠端語料庫目前沒有啟用文件，請按「立即同步」上傳過往帖文",
  };
}
