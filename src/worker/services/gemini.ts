import {
  DEFAULT_TOPIC_TAG,
  GEMINI_MODELS,
  type AmazonDealOptions,
  type AmazonStructuredFields,
  type Channel,
  type FeedItem,
  type FlippFlyerItem,
  type ThinkingLevel,
} from "../../shared/types";
import { computeAmazonDealMetrics, formatDollarAmount } from "../../shared/amazonPromo";
import { FREE_TIER_LIMITS } from "../../shared/quota";
import { writeLog } from "../lib/logger";
import { getAllSettings, type SettingsMap } from "../lib/settings";
import type { WorkerEnv } from "../types";
import { getVancouverDateString } from "./crawler";
import {
  clearInvalidFileSearchStoreReference,
  recordFileSearchGenerationTelemetry,
  resolveFileSearchStoreForGeneration,
} from "./geminiFileSearch";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen";
const LEADING_CHANNEL_PREFIX_RE = /^【[^】]{1,16}】\s*/;
const AMAZON_PAID_LINK_TAIL_RE = /\n*\s*Paid\s+link:\s*https?:\/\/\S+\s*$/i;
const PLAIN_TEXT_OUTPUT_FOOTER =
  "\n請直接輸出最終帖文純文字正文即可，切勿使用 JSON 格式、Markdown 程式碼區塊或任何前言／結語說明。";

export interface GeminiReferenceImage {
  mimeType: "image/jpeg" | "image/png";
  base64Data: string;
}

export interface GeneratedPostResult {
  content: string;
  topicTag: string;
  model: string;
  thinkingLevel: ThinkingLevel;
  fileSearchUsed: boolean;
  fileSearchChunks: number;
  fileSearchSnippets: string[];
}

type GeminiContentPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

interface GeminiApiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    groundingMetadata?: {
      groundingChunks?: Array<{
        retrievedContext?: {
          title?: string;
          text?: string;
          fileSearchStore?: string;
        };
      }>;
    };
  }>;
}

type GeminiApiCallResult =
  | { ok: true; text: string; fileSearchChunks: number; fileSearchSnippets: string[] }
  | { ok: false; status: number; errorText: string };

interface GeminiRuntime {
  apiKey: string;
  settings: SettingsMap;
  model: string;
  thinkingLevel: ThinkingLevel;
}

function getCurrentVancouverYear(): number {
  return Number(getVancouverDateString().slice(0, 4)) || new Date().getUTCFullYear();
}

function stripLeadingChannelPrefix(text: string): string {
  return text.replace(LEADING_CHANNEL_PREFIX_RE, "").trim();
}

function cleanRulesList(rules?: string[]): string[] {
  return (rules ?? []).map((r) => r.trim()).filter(Boolean);
}

function appendRuleListSection(lines: string[], heading: string, rules?: string[]): void {
  const cleaned = cleanRulesList(rules);
  if (cleaned.length === 0) return;
  lines.push(heading);
  cleaned.forEach((rule, idx) => {
    lines.push(`${idx + 1}. ${rule}`);
  });
}

function buildCurrentYearDateRule(year: number): string {
  return `【日期年份規則（嚴格遵守）】：今年為 ${year} 年。凡原文日期、活動日期或優惠期屬於今年（${year} 年），請一律不要加上年份，只寫月與日（例如寫「12 月 19 日」或「12 月 19 日至 22 日」，切勿寫成「${year} 年 12 月 19 日」）；僅在日期屬於其他年份（如跨年至 ${year + 1} 年）時才標示年份。`;
}

function buildChannelPrefixRule(channel: Channel | null): string {
  return channel
    ? `【目標分台】：${channel.name}（系統會自動於最終帖文起首加上【${channel.name}】，請勿自行重複加入【${channel.name}】前綴）。`
    : "請勿於開頭自行加入【XX台】前綴。";
}

function buildLengthBudgetRule(
  maxBodyLength: number,
  suffixHint: string,
  softRatio = 0.85
): string {
  const softTarget = Math.max(70, Math.floor(maxBodyLength * softRatio));
  return `【字數與完整收尾（嚴格遵守）】：請將正文控制在約 ${softTarget} 字元以內、絕對不可超過 ${maxBodyLength} 字元（${suffixHint}）。請務必完整收尾每一句話與每一項條列，寧可精簡措辭或精選重點，嚴禁寫到一半斷尾或使用省略號（...／…）。`;
}

function appendStyleReferenceBlock(
  lines: string[],
  options: {
    reference: string;
    heading: string;
    intro: string;
    dividerLabel: string;
    fallbackStyle: string;
  }
): void {
  const ref = options.reference.trim();
  if (ref) {
    const bar = "=".repeat(Math.max(16, options.dividerLabel.length * 2 + 8));
    lines.push(
      options.heading,
      options.intro,
      "",
      `=== ${options.dividerLabel} ===`,
      ref,
      bar,
      ""
    );
  } else {
    lines.push(options.fallbackStyle, "");
  }
}

/**
 * Formats ISO dates (`YYYY-MM-DD`) inside a period string into Traditional Chinese,
 * omitting the year when a date falls in `currentYear` (e.g. `2026-12-19 至 2026-12-22` -> `12 月 19 日至 12 月 22 日`),
 * while preserving the year for cross-year / non-current-year dates (e.g. `2027 年 1 月 4 日`).
 */
export function formatPeriodOmittingCurrentYear(
  period: string,
  currentYear: number = getCurrentVancouverYear()
): string {
  return period
    .trim()
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_match, yStr: string, mStr: string, dStr: string) => {
      const y = Number(yStr);
      const m = Number(mStr);
      const d = Number(dStr);
      return y === currentYear ? `${m} 月 ${d} 日` : `${y} 年 ${m} 月 ${d} 日`;
    })
    .replace(/\s*至\s*/g, "至 ");
}

export function resolveValidThinkingLevel(
  modelId: string,
  requested: ThinkingLevel
): ThinkingLevel {
  const modelMeta = GEMINI_MODELS.find((m) => m.id === modelId);
  if (!modelMeta) return requested;
  if (modelMeta.supportedThinkingLevels.includes(requested)) {
    return requested;
  }
  return modelMeta.defaultThinkingLevel;
}

/**
 * Computes both the hard body character limit (so 【XX台】 + body + \n\n + URL stays <= 500)
 * and a conservative ~85% soft target for Gemini prompts to prevent token-vs-char overshoot.
 */
export function computeSafeBodyTargets(
  configuredMax: number,
  prefixReserve: number,
  urlReserve: number
): { hardMax: number; softTarget: number } {
  const totalCap = Math.min(
    FREE_TIER_LIMITS.THREADS_POST_MAX_CHARS,
    Math.max(120, configuredMax || 450)
  );
  const hardMax = Math.max(80, totalCap - prefixReserve - urlReserve);
  const softTarget = Math.max(70, Math.floor(hardMax * 0.85));
  return { hardMax, softTarget };
}

/**
 * Trims over-length text strictly at a complete line or sentence boundary — NEVER slices mid-word
 * or appends awkward "..." / "…" truncation marks.
 */
export function trimContentToCompleteBoundary(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 20) return clean.slice(0, maxChars).trim();

  // 1. Prefer dropping trailing complete lines (ideal for bulleted deal / flyer lists)
  const lines = clean.split("\n");
  if (lines.length > 1) {
    const kept: string[] = [];
    let currentLen = 0;
    for (const line of lines) {
      const sep = kept.length > 0 ? 1 : 0;
      if (currentLen + sep + line.length <= maxChars) {
        kept.push(line);
        currentLen += sep + line.length;
      } else {
        break;
      }
    }
    // Avoid leaving a dangling heading line ending with ":" / "：" when all bullets beneath it were dropped
    while (kept.length > 1 && /[：:]\s*$/.test(kept[kept.length - 1].trim())) {
      kept.pop();
    }
    const lineCandidate = kept.join("\n").trim();
    if (lineCandidate.length >= Math.floor(maxChars * 0.45) || kept.length >= 2) {
      if (lineCandidate.length > 0) return lineCandidate;
    }
  }

  const windowText = clean.slice(0, maxChars);

  // 2. Cut at the last complete sentence boundary (。！？!?) within the limit
  let lastSentenceEnd = -1;
  for (let i = windowText.length - 1; i >= Math.floor(maxChars * 0.4); i--) {
    const ch = windowText[i];
    if (ch === "。" || ch === "！" || ch === "？" || ch === "!" || ch === "?") {
      lastSentenceEnd = i + 1;
      break;
    }
  }
  if (lastSentenceEnd > 0) {
    return windowText.slice(0, lastSentenceEnd).trim();
  }

  // 3. Fallback: cut cleanly at last clause punctuation or whitespace (no trailing ellipsis)
  for (let i = windowText.length - 1; i >= Math.floor(maxChars * 0.5); i--) {
    const ch = windowText[i];
    if (ch === "；" || ch === "，" || ch === "," || ch === "\n" || ch === " ") {
      const trimmed = windowText.slice(0, i).replace(/[，,、；;：:\s]+$/, "").trim();
      if (trimmed) return trimmed;
    }
  }

  return windowText.trim();
}

/**
 * Safely extracts plain Threads post text even if a Gemini model unexpectedly wraps
 * the reply in Markdown code fences or malformed JSON (e.g. unescaped literal newlines).
 */
export function extractGeminiPostText(rawText: string): string {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json|text|markdown)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  if (cleaned.startsWith("{") && /"content"\s*:/i.test(cleaned)) {
    try {
      const parsed = JSON.parse(cleaned) as { content?: unknown };
      if (typeof parsed.content === "string" && parsed.content.trim()) {
        return parsed.content.trim();
      }
    } catch {
      // Fallback for JSON containing unescaped literal newlines/quotes inside "content"
      const match = cleaned.match(/"content"\s*:\s*"([\s\S]*)"\s*\}?\s*$/i);
      if (match?.[1]) {
        return match[1]
          .replace(/\\n/g, "\n")
          .replace(/\\r/g, "")
          .replace(/\\t/g, "\t")
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, "\\")
          .trim();
      }
    }
  }

  return cleaned;
}

/**
 * Formats final Threads post text with automatic 【XX台】 prefix and optional trailing source URL.
 * Safe against duplicate prefix or duplicate URL.
 */
export function buildFinalThreadsContent(params: {
  body: string;
  channelName?: string | null;
  includeSourceUrl?: boolean;
  sourceUrl?: string | null;
  sourceUrlPrefix?: string | null;
}): string {
  const cleanBody = params.body.trim();
  let result = cleanBody;

  const chName = params.channelName?.trim();
  if (chName) {
    const prefix = `【${chName}】`;
    if (!result.startsWith(prefix)) {
      result = stripLeadingChannelPrefix(result);
      result = result ? `${prefix}${result}` : prefix;
    }
  }

  const url = params.sourceUrl?.trim();
  if (params.includeSourceUrl && url && !result.includes(url)) {
    const urlLine = params.sourceUrlPrefix ? `${params.sourceUrlPrefix}${url}` : url;
    result = result ? `${result}\n\n${urlLine}` : urlLine;
  }

  return result;
}

// ========================
// Unified Gemini API Client & Runtime Pipeline
// ========================

async function resolveGeminiRuntime(
  db: D1Database,
  env: WorkerEnv,
  preloadedSettings?: SettingsMap
): Promise<GeminiRuntime> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("尚未設定 GEMINI_API_KEY，請於 Cloudflare Workers Secrets 或 .dev.vars 中加入。");
  }
  const settings = preloadedSettings ?? (await getAllSettings(db, env));
  const model = settings.gemini_model || DEFAULT_GEMINI_MODEL;
  const thinkingLevel = resolveValidThinkingLevel(model, settings.gemini_thinking_level || "low");
  return { apiKey, settings, model, thinkingLevel };
}

function extractNonThoughtParts(data: GeminiApiResponse): string {
  return (
    data.candidates?.[0]?.content?.parts
      ?.filter((p) => !p.thought && p.text)
      .map((p) => p.text ?? "")
      .join("")
      .trim() ?? ""
  );
}

function extractFileSearchGrounding(data: GeminiApiResponse): {
  chunks: number;
  snippets: string[];
} {
  const groundingChunks = data.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(groundingChunks)) return { chunks: 0, snippets: [] };

  let chunks = 0;
  const snippets: string[] = [];
  const seen = new Set<string>();

  for (const chunk of groundingChunks) {
    const ctx = chunk?.retrievedContext;
    if (!ctx) continue;
    chunks++;
    const raw = (ctx.text ?? "").replace(/\s+/g, " ").trim();
    if (!raw || snippets.length >= 3) continue;
    const preview = raw.length > 90 ? `${raw.slice(0, 90)}…` : raw;
    if (!seen.has(preview)) {
      seen.add(preview);
      snippets.push(preview);
    }
  }

  return { chunks, snippets };
}

async function callGeminiGenerateContent(
  apiKey: string,
  options: {
    model: string;
    thinkingLevel: ThinkingLevel;
    systemInstruction?: string;
    userParts: GeminiContentPart[];
    fileSearchStoreNames?: string[];
    temperature?: number;
    maxOutputTokens: number;
    timeoutMs?: number;
    maxErrorChars?: number;
  }
): Promise<GeminiApiCallResult> {
  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(options.model)}:generateContent`;
  const effectiveThinking = resolveValidThinkingLevel(options.model, options.thinkingLevel);

  const payload: Record<string, unknown> = {
    contents: [{ role: "user", parts: options.userParts }],
    generationConfig: {
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      maxOutputTokens: options.maxOutputTokens,
      thinkingConfig: {
        thinkingLevel: effectiveThinking.toUpperCase(),
      },
    },
  };
  if (options.systemInstruction) {
    payload.systemInstruction = {
      parts: [{ text: options.systemInstruction }],
    };
  }
  if (options.fileSearchStoreNames && options.fileSearchStoreNames.length > 0) {
    payload.tools = [
      {
        fileSearch: {
          fileSearchStoreNames: options.fileSearchStoreNames,
        },
      },
    ];
  }

  const resp = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
  });

  if (!resp.ok) {
    const errText = (await resp.text()).slice(0, options.maxErrorChars ?? 400);
    return { ok: false, status: resp.status, errorText: errText };
  }

  const data = (await resp.json()) as GeminiApiResponse;
  const grounding = extractFileSearchGrounding(data);
  return {
    ok: true,
    text: extractNonThoughtParts(data),
    fileSearchChunks: grounding.chunks,
    fileSearchSnippets: grounding.snippets,
  };
}

async function invokeGeminiOrThrow(
  db: D1Database,
  runtime: GeminiRuntime,
  options: {
    systemInstruction: string;
    userParts: GeminiContentPart[];
    fileSearchStoreNames?: string[];
    temperature: number;
    maxOutputTokens: number;
    timeoutMs?: number;
    logCategory: "gemini" | "amazon" | "walmart";
    errorLabel: string;
    errorMeta?: Record<string, unknown>;
  }
): Promise<{
  text: string;
  fileSearchUsed: boolean;
  fileSearchChunks: number;
  fileSearchSnippets: string[];
  fileSearchFallbackError: string | null;
}> {
  const hasFileSearch = Boolean(options.fileSearchStoreNames?.length);
  let result = await callGeminiGenerateContent(runtime.apiKey, {
    model: runtime.model,
    thinkingLevel: runtime.thinkingLevel,
    systemInstruction: options.systemInstruction,
    userParts: options.userParts,
    fileSearchStoreNames: options.fileSearchStoreNames,
    temperature: options.temperature,
    maxOutputTokens: options.maxOutputTokens,
    timeoutMs: options.timeoutMs,
  });

  let usedFileSearch = hasFileSearch && result.ok;
  let fileSearchFallbackError: string | null = null;

  // Resilient fallback: if File Search store is missing/temporarily unavailable, retry once without File Search
  if (!result.ok && hasFileSearch) {
    fileSearchFallbackError = `HTTP ${result.status}: ${result.errorText}`;
    if (result.status === 404 || /NOT_FOUND|fileSearchStore/i.test(result.errorText)) {
      await clearInvalidFileSearchStoreReference(db).catch(() => undefined);
    }
    await writeLog(
      db,
      "warn",
      options.logCategory,
      `Gemini File Search 檢索失敗 (HTTP ${result.status})，已自動改用純風格清單重試`,
      {
        model: runtime.model,
        ...options.errorMeta,
        error: result.errorText,
      }
    );
    result = await callGeminiGenerateContent(runtime.apiKey, {
      model: runtime.model,
      thinkingLevel: runtime.thinkingLevel,
      systemInstruction: options.systemInstruction,
      userParts: options.userParts,
      temperature: options.temperature,
      maxOutputTokens: options.maxOutputTokens,
      timeoutMs: options.timeoutMs,
    });
    usedFileSearch = false;
  }

  if (!result.ok) {
    await writeLog(
      db,
      "error",
      options.logCategory,
      `${options.errorLabel} (HTTP ${result.status})`,
      {
        model: runtime.model,
        ...options.errorMeta,
        error: result.errorText,
      }
    );
    throw new Error(`Gemini API 錯誤 (HTTP ${result.status}): ${result.errorText}`);
  }

  if (!result.text) {
    throw new Error("Gemini API 回傳空白內容，請重試。");
  }

  return {
    text: result.text,
    fileSearchUsed: usedFileSearch,
    fileSearchChunks: usedFileSearch ? result.fileSearchChunks : 0,
    fileSearchSnippets: usedFileSearch ? result.fileSearchSnippets : [],
    fileSearchFallbackError,
  };
}

/**
 * When Gemini's initial draft still exceeds `hardMax`, runs one fast low-thinking condensation
 * call so the post finishes naturally within the character cap without awkward "..." cutoffs.
 */
async function ensureContentFitsLimit(params: {
  apiKey: string;
  model: string;
  content: string;
  hardMax: number;
  preserveStripRegex?: RegExp;
  bulletsOnly?: boolean;
}): Promise<{ content: string; condensed: boolean }> {
  const { apiKey, model, hardMax, bulletsOnly } = params;
  const initial = params.content.trim();
  if (initial.length <= hardMax) {
    return { content: initial, condensed: false };
  }

  if (!apiKey) {
    return {
      content: trimContentToCompleteBoundary(initial, hardMax),
      condensed: false,
    };
  }

  const targetChars = Math.max(70, Math.floor(hardMax * 0.9));
  const systemInstruction = (
    bulletsOnly
      ? [
          "你是專業繁體中文社群編輯，負責精簡過長的優惠商品條列清單。",
          `請將下方清單縮短至不超過 ${targetChars} 字元（硬上限 ${hardMax} 字元）：`,
          "1. 保持「每行 1 項商品」的條列格式（保留行首 emoji、精簡品名與確切價格／折扣 %）。",
          "2. 盡量保留全部商品，僅縮短過長品名措辭；確保每一行皆完整收尾，嚴禁斷尾或使用省略號（... 或 …）。",
          "3. 嚴禁加上標題、開場白、結語、【XX台】前綴或網址，直接輸出商品條列純文字即可。",
        ]
      : [
          "你是專業繁體中文社群編輯，負責精簡過長的 Threads 帖文草稿。",
          `請將下方草稿改寫為不超過 ${targetChars} 字元（硬上限 ${hardMax} 字元）的完整帖文：`,
          "1. 保留核心事實、商店、活動日期（含年份）、時間、地點與具體價格數據，精簡冗字或合併次要敘述。",
          "2. 若條列項目過多，請縮短每行措辭（保留品名與價格），確保每一句與每一項條列皆完整收尾。",
          "3. 嚴禁在句子中途截斷，亦嚴禁使用省略號（... 或 …）。",
          "4. 切勿加上【XX台】前綴或網址，直接輸出純文字正文即可。",
        ]
  ).join("\n");

  try {
    const res = await callGeminiGenerateContent(apiKey, {
      model,
      thinkingLevel: "minimal",
      systemInstruction,
      userParts: [
        {
          text: `目前草稿（${initial.length} 字元，超過上限 ${hardMax} 字元）：\n\n${initial}`,
        },
      ],
      temperature: 0.25,
      maxOutputTokens: 1024,
      timeoutMs: 15_000,
    });

    if (res.ok && res.text) {
      let cleaned = stripLeadingChannelPrefix(extractGeminiPostText(res.text));
      if (params.preserveStripRegex) {
        cleaned = cleaned.replace(params.preserveStripRegex, "").trim();
      }
      if (cleaned.length > 0 && cleaned.length <= hardMax) {
        return { content: cleaned, condensed: true };
      }
      if (cleaned.length > 0 && cleaned.length < initial.length) {
        return {
          content: trimContentToCompleteBoundary(cleaned, hardMax),
          condensed: true,
        };
      }
    }
  } catch {
    // Fall through to clean boundary trim without failing the user request
  }

  return {
    content: trimContentToCompleteBoundary(initial, hardMax),
    condensed: false,
  };
}

// ========================
// Tab 1 (資訊) & Tab 1.5 (活動) — Strictly Isolated Prompts & Generator
// ========================

export function buildGeminiSystemInstruction(params: {
  maxBodyLength: number;
  channel: Channel | null;
  useFileSearch?: boolean;
  writingRules?: string[];
  eventStyleReference?: string;
  eventWritingRules?: string[];
  hasCustomInstruction?: boolean;
  hasCurrentDraft?: boolean;
  isEvent?: boolean;
  currentYear?: number;
}): string {
  const year = params.currentYear ?? getCurrentVancouverYear();

  // Event Tab: strictly isolated to Event Style Reference + Event Writing Rules (never Feed rules or File Search)
  if (params.isEvent) {
    const eventRef = (params.eventStyleReference ?? "").trim();
    const lines: string[] = [
      "你是經營溫哥華本地資訊 Threads 帳號「@yvr_journal.ca」的作者，專門撰寫大溫哥華本地活動資訊帖文。",
    ];

    if (params.hasCustomInstruction) {
      lines.push(
        "【最高優先規則 — 嚴格執行本次額外／修改指令】",
        params.hasCurrentDraft
          ? "使用者提供了【目前編輯中的上一版草稿】與【本次最高優先修改／額外指令】。請直接以原文完整內容為事實依據，針對上一版草稿執行使用者的每一項修改或補充要求。當本次指令與活動風格範例的篇幅或排版習慣衝突時，一律以本次指令為最高優先，切勿交出與上一版雷同的結果。"
          : "使用者提供了【本次最高優先修改／額外指令】。當本次指令與活動風格範例衝突時，一律以本次指令為最高優先，務必完整落實。",
        ""
      );
    }

    appendStyleReferenceBlock(lines, {
      reference: eventRef,
      heading: "【首要任務 — 嚴格依照下方「活動帖文風格參考」統一排版撰寫】",
      intro:
        "請仔細模仿以下提供的活動帖文風格參考（包含排版結構、換行分段、開頭格式、符號／Emoji 運用與收尾方式），確保所有活動帖文保持一致統一的風格，切勿套用其他不相關範本或過往其他類型帖文：",
      dividerLabel: "活動帖文風格參考",
      fallbackStyle:
        "【寫作風格】：請以流暢自然的繁體中文書面語撰寫，清楚呈現溫哥華本地活動亮點與實用參加資訊，真誠自然不浮誇。",
    });

    lines.push(
      "【事實與數據準確性】：請從原文中提取並保留具體可驗證的事實與數字（例如日期時段、場地地址、票價、品牌／主辦單位與參加方式）；嚴禁憑空捏造原文未提及的數字或細節。",
      "【活動帖文必備基本資料（嚴格遵守）】：這是一篇活動資訊帖文，內容必須清楚包含活動的三大基本資料（若上方「活動帖文風格參考」或下方「活動帖文生成風格清單」已有指定排版格式，請依該格式呈現）：",
      `1. 日期：明確寫出活動日期或起訖日期範圍（今年為 ${year} 年；請完整保留年份並嚴格依照上方「活動帖文風格參考」與下方「活動帖文生成風格清單」指定的日期格式呈現，切勿自行省略年份）。`,
      "2. 時間：若原文或活動資料有提供開始時間、開放時段或場次時間，務必明確寫出；若為全天活動請註明；若原文確實未註明具體時間，則切勿憑空捏造。",
      "3. 地點：明確寫出活動場地名稱、地址或所在城市區域（依原文資訊準確呈現）。",
      ""
    );

    if (eventRef) {
      lines.push(
        "【風格與符號】：請嚴格跟隨上方「活動帖文風格參考」與下方「活動帖文生成風格清單」的篇幅及符號／Emoji 使用習慣，切勿自行加入與風格參考不符的問候語或格式。"
      );
    }

    lines.push(
      buildChannelPrefixRule(params.channel),
      buildLengthBudgetRule(
        params.maxBodyLength,
        "系統會另外加上分台前綴與連結，確保總長 ≤ 500 字元"
      ),
      "【連結與標籤】：請勿在正文中附上網址連結（系統會依選項自動附加），亦勿堆砌 #hashtag。"
    );

    appendRuleListSection(
      lines,
      "【活動帖文生成風格清單（最高優先，請逐條嚴格遵守）】：",
      params.eventWritingRules
    );

    lines.push(PLAIN_TEXT_OUTPUT_FOOTER);
    return lines.join("\n");
  }

  // Feed Tab (including Manual New Post): uses Feed writing rules + Gemini File Search past-posts corpus
  const lines: string[] = [
    "你是經營溫哥華本地資訊 Threads 帳號「@yvr_journal.ca」的作者。",
  ];

  if (params.hasCustomInstruction) {
    lines.push(
      "【最高優先規則 — 嚴格執行本次額外／修改指令】",
      params.hasCurrentDraft
        ? "使用者提供了【目前編輯中的上一版草稿】與【本次最高優先修改／額外指令】。請直接以原文完整內容為事實依據，針對上一版草稿執行使用者的每一項修改或補充要求（例如補充機票價格、原價對比、日期、改條列或縮短篇幅）。當本次指令與過往風格範例的字數或排版習慣衝突時，一律以本次指令為最高優先，切勿交出與上一版雷同的結果。"
        : "使用者提供了【本次最高優先修改／額外指令】。當本次指令與過往風格範例的字數或排版習慣衝突時，一律以本次指令為最高優先，務必完整落實。",
      ""
    );
  }

  lines.push(
    "【事實與數據準確性】：請從原文中提取並保留具體可驗證的事實與數字（例如確切價格、原價對比、折扣幅度、日期時段、城市地點、航空／品牌名稱與訂購方式）；嚴禁憑空捏造原文未提及的數字或細節，亦勿在原文已有具體數據時僅用空泛字眼帶過。",
    ""
  );

  // Managed RAG style retrieval via Gemini File Search (exclusively for Feed/Manual posts)
  if (params.useFileSearch) {
    const channelHint = params.channel ? `（特別參考「${params.channel.name}」的過往寫法）` : "";
    lines.push(
      "【帳號語感與排版風格參考（Gemini File Search 語料庫）】",
      `你已連接本帳號「@yvr_journal.ca」的過往 Threads 帖文語料庫。請先透過 File Search 檢索與本次主題或目標分台最相關的過往帖文${channelHint}，學習本帳號真實的用詞口吻、繁體中文表達、空行節奏、標點習慣與自然收尾方式，讓新帖文像同一位作者所寫（勿套用制式範本或硬塞無關的結尾提問，亦嚴禁將過往帖文的舊事實、舊日期或舊網址混入本次新聞內容）；若「本次最高優先指令」要求補充更多數據或調整格式，請優先滿足本次要求。`,
      ""
    );
  }

  lines.push(
    buildCurrentYearDateRule(year),
    buildChannelPrefixRule(params.channel),
    buildLengthBudgetRule(
      params.maxBodyLength,
      "系統會另外加上分台前綴與連結，確保總長 ≤ 500 字元"
    ),
    "【連結與標籤】：請勿在正文中附上網址連結（系統會依選項自動附加），亦勿堆砌 #hashtag。"
  );

  appendRuleListSection(
    lines,
    "【資訊帖文生成風格清單（請逐條嚴格遵守）】：",
    params.writingRules
  );

  lines.push(PLAIN_TEXT_OUTPUT_FOOTER);
  return lines.join("\n");
}

/**
 * Builds the structured user prompt for Threads post generation, combining full article content,
 * optional current draft (for targeted rewrites), reference image hints, and high-priority instructions.
 */
export function buildThreadsUserPrompt(params: {
  item: Pick<
    FeedItem,
    | "source_name"
    | "title"
    | "price_text"
    | "summary"
    | "published_at"
    | "is_event"
    | "event_start_date"
    | "event_end_date"
  >;
  referenceImageCount?: number;
  currentContent?: string;
  customInstruction?: string;
  articleEnriched?: boolean;
  isEvent?: boolean;
}): string {
  const cleanCurrent = params.currentContent?.trim() ?? "";
  const cleanInstruction = params.customInstruction?.trim() ?? "";
  const refCount = params.referenceImageCount ?? 0;
  const isEventPost = Boolean(params.isEvent || params.item.is_event === 1);
  const eventDateSpan =
    params.item.event_start_date &&
    params.item.event_end_date &&
    params.item.event_end_date !== params.item.event_start_date
      ? `${params.item.event_start_date} 至 ${params.item.event_end_date}`
      : params.item.event_start_date || params.item.event_end_date || "";

  const parts = [
    `【資料來源】：${params.item.source_name ?? "新聞/優惠來源"}`,
    params.item.title ? `【標題】：${params.item.title}` : "",
    isEventPost && eventDateSpan ? `【活動日期】：${eventDateSpan}` : "",
    params.item.price_text ? `【價格與優惠期】：${params.item.price_text}` : "",
    params.item.summary
      ? `${params.articleEnriched ? "【原文完整內容與重點資訊】" : "【摘要與資訊內容】"}：\n${params.item.summary}`
      : "",
    isEventPost
      ? "【活動基本資料提醒】：請務必從上方資料提取並於帖文中清楚呈現「日期」、「時間」與「地點」（日期請完整保留年份並遵循活動風格設定之日期格式；原文有提供者不可遺漏，未提及者切勿捏造）。"
      : "",
    params.item.published_at ? `【發佈時間】：${params.item.published_at}` : "",
    refCount > 0
      ? `【附帶參考圖片（共 ${refCount} 張）】：請仔細閱讀附圖中的文字、日期、地點、價格、優惠內容或重點細節，並結合上述資訊撰寫準確流暢的 Threads 帖文。`
      : "",
    cleanCurrent
      ? `【目前編輯中的上一版草稿（供修改參考，請依下方指令明確改寫或補充內容，切勿直接原封不動照抄）】：\n${cleanCurrent}`
      : "",
    cleanInstruction
      ? `【本次最高優先修改／額外指令（務必嚴格逐項落實）】：\n${cleanInstruction}`
      : "",
  ].filter(Boolean);

  return parts.join("\n\n");
}

export async function generateThreadsPostWithGemini(
  db: D1Database,
  env: WorkerEnv,
  params: {
    item: FeedItem;
    channel: Channel | null;
    includeSourceUrl?: boolean;
    customInstruction?: string;
    currentContent?: string;
    articleEnriched?: boolean;
    isEvent?: boolean;
    referenceImages?: GeminiReferenceImage[];
    preloadedSettings?: SettingsMap;
  }
): Promise<GeneratedPostResult> {
  const runtime = await resolveGeminiRuntime(db, env, params.preloadedSettings);
  const { settings, model, thinkingLevel } = runtime;

  const linkToUse = params.item.affiliate_url || params.item.url;
  const includeUrl = params.includeSourceUrl ?? Boolean(params.item.affiliate_url);
  const prefixReserve = params.channel ? params.channel.name.length + 2 : 0;
  const urlReserve = includeUrl && linkToUse ? linkToUse.length + 2 : 0;
  const { hardMax: maxBodyLength } = computeSafeBodyTargets(
    settings.gemini_default_max_length || 450,
    prefixReserve,
    urlReserve
  );

  const cleanCustomInstruction = params.customInstruction?.trim() ?? "";
  const cleanCurrentContent = params.currentContent?.trim() ?? "";
  const isEventPost = Boolean(params.isEvent || params.item.is_event === 1);

  // Strict per-tab style isolation:
  // - Events tab uses ONLY event_style_reference + event_writing_rules (never File Search)
  // - Feed tab uses gemini_writing_rules + always-on Gemini File Search past-posts corpus
  const fileSearchStore = !isEventPost
    ? await resolveFileSearchStoreForGeneration(db, env, settings)
    : null;

  const systemInstruction = buildGeminiSystemInstruction({
    maxBodyLength,
    channel: params.channel,
    useFileSearch: Boolean(fileSearchStore),
    writingRules: isEventPost ? undefined : settings.gemini_writing_rules,
    eventStyleReference: isEventPost ? settings.event_style_reference : undefined,
    eventWritingRules: isEventPost ? settings.event_writing_rules : undefined,
    hasCustomInstruction: Boolean(cleanCustomInstruction),
    hasCurrentDraft: Boolean(cleanCurrentContent),
    isEvent: isEventPost,
  });

  const refImages = (params.referenceImages ?? []).slice(0, 4);
  const userParts: GeminiContentPart[] = [
    {
      text: buildThreadsUserPrompt({
        item: params.item,
        referenceImageCount: refImages.length,
        currentContent: cleanCurrentContent || undefined,
        customInstruction: cleanCustomInstruction || undefined,
        articleEnriched: params.articleEnriched,
        isEvent: isEventPost,
      }),
    },
    ...refImages.map((img) => ({
      inlineData: { mimeType: img.mimeType, data: img.base64Data },
    })),
  ];

  const genRes = await invokeGeminiOrThrow(db, runtime, {
    systemInstruction,
    userParts,
    fileSearchStoreNames: fileSearchStore ? [fileSearchStore.storeName] : undefined,
    temperature: cleanCustomInstruction ? 0.75 : 0.7,
    maxOutputTokens: 2048,
    timeoutMs: 30_000,
    logCategory: "gemini",
    errorLabel: "Gemini API 生成失敗",
    errorMeta: { itemId: params.item.id, isEvent: isEventPost },
  });

  const initialContent = stripLeadingChannelPrefix(extractGeminiPostText(genRes.text));
  const { content } = await ensureContentFitsLimit({
    apiKey: runtime.apiKey,
    model,
    content: initialContent,
    hardMax: maxBodyLength,
  });

  const hasEventStyleRef = Boolean(settings.event_style_reference.trim());
  const eventRulesCount = settings.event_writing_rules.length;
  const feedRulesCount = settings.gemini_writing_rules.length;
  const fileSearchNote = genRes.fileSearchUsed
    ? ` · Gemini File Search 語料庫${
        genRes.fileSearchChunks > 0 ? `（檢索 ${genRes.fileSearchChunks} 段）` : ""
      }`
    : "";
  const logSummary = isEventPost
    ? `已使用 ${model} 生成活動帖文（${params.articleEnriched ? "含原文全文 · " : ""}套用活動專屬風格${
        hasEventStyleRef ? "範例" : ""
      }與 ${eventRulesCount} 條規則${refImages.length > 0 ? `＋${refImages.length} 張參考圖` : ""}）`
    : `已使用 ${model} 生成資訊帖文（${params.articleEnriched ? "含原文全文 · " : ""}套用 ${feedRulesCount} 條資訊風格規則${fileSearchNote}${
        refImages.length > 0 ? `＋${refImages.length} 張參考圖` : ""
      }）`;

  if (!isEventPost && (genRes.fileSearchUsed || genRes.fileSearchFallbackError)) {
    await recordFileSearchGenerationTelemetry(db, {
      used: genRes.fileSearchUsed,
      chunks: genRes.fileSearchChunks,
      error: genRes.fileSearchFallbackError,
    }).catch(() => undefined);
  }

  await writeLog(db, "success", "gemini", logSummary, {
    itemId: params.item.id,
    isEvent: isEventPost,
    channel: params.channel?.name ?? null,
    articleEnriched: Boolean(params.articleEnriched),
    hasCurrentDraft: Boolean(cleanCurrentContent),
    hasCustomInstruction: Boolean(cleanCustomInstruction),
    fileSearchUsed: genRes.fileSearchUsed,
    fileSearchChunks: genRes.fileSearchChunks,
    fileSearchSnippets: genRes.fileSearchSnippets,
    fileSearchIndexedPosts: fileSearchStore?.indexedPostCount ?? 0,
    referenceImagesCount: refImages.length,
    writingRulesCount: isEventPost ? eventRulesCount : feedRulesCount,
    hasEventStyleReference: isEventPost ? hasEventStyleRef : undefined,
    charLength: content.length,
  });

  return {
    content,
    topicTag: DEFAULT_TOPIC_TAG,
    model,
    thinkingLevel,
    fileSearchUsed: genRes.fileSearchUsed,
    fileSearchChunks: genRes.fileSearchChunks,
    fileSearchSnippets: genRes.fileSearchSnippets,
  };
}

// ========================
// Tab 3 (Amazon) — Strictly Isolated to Amazon Style Reference + Amazon Rules
// ========================

/**
 * Builds system prompt exclusively for the Amazon tab using ONLY Amazon style reference
 * and Amazon writing rules (never Feed writing rules or past Threads posts).
 */
export function buildAmazonGeminiSystemInstruction(params: {
  styleReference: string;
  maxBodyLength: number;
  channel: Channel | null;
  amazonWritingRules?: string[];
}): string {
  const lines: string[] = [
    "你是經營溫哥華本地資訊 Threads 帳號「@yvr_journal.ca」的作者，專門撰寫加拿大 Amazon.ca 精選好物與優惠分享帖文，請以流暢自然的繁體中文書面語撰寫。",
  ];

  appendStyleReferenceBlock(lines, {
    reference: params.styleReference,
    heading: "【首要任務 — 嚴格依照下方「帖文風格參考」撰寫】",
    intro:
      "請仔細模仿以下提供的風格參考（包含排版結構、換行分段、開頭格式、符號／Emoji 運用、語氣與收尾方式），切勿套用其他不相關的範本：",
    dividerLabel: "帖文風格參考",
    fallbackStyle:
      "【寫作風格】：請重點突出商品核心賣點、價格或優惠亮點與適用場景，真誠自然不浮誇。",
  });

  lines.push(
    buildChannelPrefixRule(params.channel),
    buildLengthBudgetRule(
      params.maxBodyLength,
      "系統會另外處理分台前綴與文末「Paid link: 網址」，確保總長 ≤ 500 字元"
    ),
    "【價格與優惠標示】：請保留並清楚呈現商品原有的原價、現價及原本的優惠百分比；若下方有提供【目前價格紀錄】（例如近 30 天最低價／歷史最低價）或【額外優惠選項】（例如頁面優惠券的折後價格與額外 $xx OFF、結帳優惠碼與額外 % OFF，或其他優惠），務必依帖文風格一併清楚寫出低價紀錄、原價、原本商品折扣、折後價格、優惠碼、額外節省金額／額外折扣百分比與使用方式，切勿遺漏（若下方風格清單對標題或價格格式另有要求，請優先依風格清單執行）。",
    "【連結與標籤】：請勿在正文中自行附上任何網址連結或「Paid link:」字樣（系統會自動於文末加上「Paid link: <網址>」），亦勿堆砌 #hashtag。"
  );

  appendRuleListSection(
    lines,
    "【Amazon 帖文生成風格清單（最高優先，請逐條嚴格遵守）】：",
    params.amazonWritingRules
  );

  lines.push(PLAIN_TEXT_OUTPUT_FOOTER);
  return lines.join("\n");
}

/**
 * Builds the structured user prompt for Amazon post generation, combining structured price/promo
 * fields (brand, current/original price, savings, discount %, deal badge, percent claimed, promo
 * window, extra coupon/promo note) with product highlight bullet points.
 */
export function buildAmazonUserPrompt(params: {
  productTitle?: string;
  productInfo: string;
  paidLink: string;
  customInstruction?: string;
  dealOptions?: AmazonDealOptions;
  structuredFields?: AmazonStructuredFields;
}): string {
  const cleanTitle = params.productTitle?.trim() ?? "";
  const cleanInfo = params.productInfo.trim();
  const cleanPaidLink = params.paidLink.trim();
  const sf = params.structuredFields;

  const structuredLines: string[] = [];
  if (sf) {
    if (sf.brand?.trim()) structuredLines.push(`- 品牌：${sf.brand.trim()}`);
    if (sf.currentPrice?.trim()) structuredLines.push(`- 現價：${sf.currentPrice.trim()}`);
    if (sf.originalPrice?.trim()) structuredLines.push(`- 原價：${sf.originalPrice.trim()}`);
    if (sf.savingsAmount?.trim()) structuredLines.push(`- 節省差額：${sf.savingsAmount.trim()}`);
    if (sf.discountPercent?.trim()) structuredLines.push(`- 折扣百分比：${sf.discountPercent.trim()}`);
    if (sf.lowestPriceDays?.trim()) {
      const rawLowest = sf.lowestPriceDays.trim();
      const formattedLowest = /^\d+$/.test(rawLowest) ? `近 ${rawLowest} 天最低價` : rawLowest;
      structuredLines.push(`- 目前價格紀錄：${formattedLowest}`);
    }
    if (sf.dealBadge?.trim()) structuredLines.push(`- 促銷活動徽章：${sf.dealBadge.trim()}`);
    if (sf.dealPercentClaimed?.trim()) {
      structuredLines.push(`- 活動已被搶購百分比：${sf.dealPercentClaimed.trim()}`);
    }
    if (sf.dealStartTime?.trim()) structuredLines.push(`- 促銷開始時間：${sf.dealStartTime.trim()}`);
    if (sf.dealEndTime?.trim()) structuredLines.push(`- 促銷結束時間：${sf.dealEndTime.trim()}`);
    if (sf.extraPromo?.trim()) {
      structuredLines.push(`- 額外優惠說明（優惠券／優惠碼等）：${sf.extraPromo.trim()}`);
    }
  }

  const dealMetrics = computeAmazonDealMetrics(sf, params.dealOptions);
  const dealLines: string[] = [];

  if (params.dealOptions?.useCoupon) {
    const rawFinal = params.dealOptions.couponFinalPrice?.trim() ?? "";
    const finalDisplay = dealMetrics.coupon.finalPriceDisplay ?? rawFinal;
    const extraOff = dealMetrics.coupon.extraOffDisplay;
    const extraPct = dealMetrics.coupon.extraPctOffDisplay;
    const discountDisplay = dealMetrics.coupon.discountAmountDisplay;
    if (finalDisplay && extraOff && dealMetrics.basePriceNum !== null) {
      dealLines.push(
        `- 頁面優惠券（Coupon）：商品頁面勾選優惠券可再減 ${discountDisplay ?? extraOff}${extraPct ? `（約 ${extraPct}）` : ""}，套用頁面優惠券後價格為 ${finalDisplay}（原現價 ${formatDollarAmount(dealMetrics.basePriceNum)} − 頁面優惠券 ${discountDisplay ?? extraOff} = ${finalDisplay}）。請提醒讀者記得在商品頁勾選優惠券。`
      );
    } else if (extraOff) {
      dealLines.push(
        `- 頁面優惠券（Coupon）：勾選商品頁面優惠券可額外減 ${discountDisplay ?? extraOff}${extraPct ? `（約 ${extraPct}）` : ""}，請提醒讀者記得勾選頁面優惠券。`
      );
    } else if (finalDisplay) {
      dealLines.push(
        `- 頁面優惠券（Coupon）：勾選商品頁面優惠券後折後價格為 ${finalDisplay}，請提醒讀者記得勾選頁面優惠券。`
      );
    } else {
      dealLines.push("- 頁面優惠券（Coupon）：請提醒讀者記得勾選商品頁面的優惠券");
    }
  }

  if (params.dealOptions?.usePromoCode) {
    const code = params.dealOptions.promoCode?.trim() ?? "";
    const rawDiscount = params.dealOptions.promoDiscountAmount?.trim() ?? "";
    const rawPromoFinal = params.dealOptions.promoFinalPrice?.trim() ?? "";
    const discountDisplay = dealMetrics.promoCode.discountAmountDisplay ?? rawDiscount;
    const extraPctOff = dealMetrics.promoCode.extraPctOffDisplay;
    const afterPromoDisplay = dealMetrics.promoCode.afterPromoPriceDisplay ?? rawPromoFinal;
    const afterPromoNote = afterPromoDisplay ? `，最終折後價格為 ${afterPromoDisplay}` : "";

    if (code && discountDisplay) {
      dealLines.push(
        `- 結帳輸入優惠碼：結帳時輸入優惠碼「${code}」可再減 ${discountDisplay}${extraPctOff ? `（相當於額外 ${extraPctOff}）` : ""}${afterPromoNote}。請清楚列出優惠碼「${code}」與折後價。`
      );
    } else if (!code && discountDisplay) {
      dealLines.push(
        `- 結帳輸入優惠碼：結帳套用優惠碼可再減 ${discountDisplay}${extraPctOff ? `（相當於額外 ${extraPctOff}）` : ""}${afterPromoNote}。`
      );
    } else if (code && afterPromoDisplay) {
      dealLines.push(
        `- 結帳輸入優惠碼：結帳時輸入優惠碼「${code}」，最終折後價格為 ${afterPromoDisplay}。`
      );
    } else if (code) {
      dealLines.push(`- 結帳輸入優惠碼：結帳時輸入優惠碼「${code}」`);
    } else if (afterPromoDisplay) {
      dealLines.push(`- 結帳輸入優惠碼：結帳套用優惠碼後最終折後價格為 ${afterPromoDisplay}`);
    } else {
      dealLines.push("- 結帳輸入優惠碼（請提醒讀者結帳時套用商品頁面顯示的優惠碼）");
    }
  }

  if (
    dealMetrics.combined.isStacked &&
    dealMetrics.combined.finalPriceDisplay &&
    dealMetrics.combined.totalExtraSavingsDisplay
  ) {
    dealLines.push(
      `- 雙重優惠疊加總結：同時勾選頁面優惠券並於結帳輸入優惠碼後，合共額外省 ${dealMetrics.combined.totalExtraSavingsDisplay}${dealMetrics.combined.totalDiscountPctDisplay ? `（總計約 ${dealMetrics.combined.totalDiscountPctDisplay}）` : ""}，最終實付折後價為 ${dealMetrics.combined.finalPriceDisplay}。請清楚分步說明優惠步驟並突出最終折後價 ${dealMetrics.combined.finalPriceDisplay}。`
    );
  }

  if (params.dealOptions?.useOtherPromo) {
    const otherText = params.dealOptions.otherPromoText?.trim() ?? "";
    if (otherText) {
      dealLines.push(`- 其他額外優惠：${otherText}`);
    }
  }

  const userPromptParts = [
    cleanTitle ? `【Amazon 產品標題】：${cleanTitle}` : "",
    structuredLines.length > 0
      ? `【Amazon 商品價格與促銷資訊】：\n${structuredLines.join("\n")}`
      : "",
    cleanInfo
      ? `${structuredLines.length > 0 ? "【商品重點介紹】" : "【Amazon 產品內容與優惠資訊】"}：\n${cleanInfo}`
      : "",
    dealLines.length > 0
      ? `【額外優惠選項（請在原有的原價及優惠百分比之外，一併清楚加入帖文）】：\n${dealLines.join("\n")}`
      : "",
    cleanPaidLink ? `【商品連結（僅供參考上下文，請勿寫入正文）】：${cleanPaidLink}` : "",
    params.customInstruction?.trim()
      ? `【本次額外指示】：${params.customInstruction.trim()}`
      : "",
  ].filter(Boolean);

  return userPromptParts.join("\n\n");
}

export async function generateAmazonPostWithGemini(
  db: D1Database,
  env: WorkerEnv,
  params: {
    styleReference: string;
    productTitle?: string;
    productInfo: string;
    paidLink: string;
    channel: Channel | null;
    customInstruction?: string;
    dealOptions?: AmazonDealOptions;
    structuredFields?: AmazonStructuredFields;
    amazonWritingRules?: string[];
    preloadedSettings?: SettingsMap;
  }
): Promise<GeneratedPostResult> {
  const runtime = await resolveGeminiRuntime(db, env, params.preloadedSettings);
  const { settings, model, thinkingLevel } = runtime;

  const cleanPaidLink = params.paidLink.trim();
  const prefixReserve = params.channel ? params.channel.name.length + 2 : 0;
  const linkReserve = cleanPaidLink ? `Paid link: ${cleanPaidLink}`.length + 2 : 0;
  const { hardMax: maxBodyLength } = computeSafeBodyTargets(
    settings.gemini_default_max_length || 450,
    prefixReserve,
    linkReserve
  );

  // Strictly isolated to Amazon style reference + Amazon writing rules only
  const effectiveAmazonRules = params.amazonWritingRules ?? settings.amazon_writing_rules;
  const systemInstruction = buildAmazonGeminiSystemInstruction({
    styleReference: params.styleReference,
    maxBodyLength,
    channel: params.channel,
    amazonWritingRules: effectiveAmazonRules,
  });

  const userPromptText = buildAmazonUserPrompt({
    productTitle: params.productTitle,
    productInfo: params.productInfo,
    paidLink: cleanPaidLink,
    customInstruction: params.customInstruction,
    dealOptions: params.dealOptions,
    structuredFields: params.structuredFields,
  });

  const { text: rawText } = await invokeGeminiOrThrow(db, runtime, {
    systemInstruction,
    userParts: [{ text: userPromptText }],
    temperature: 0.7,
    maxOutputTokens: 2048,
    timeoutMs: 25_000,
    logCategory: "amazon",
    errorLabel: "Amazon 帖文 Gemini 生成失敗",
  });

  const initialContent = stripLeadingChannelPrefix(extractGeminiPostText(rawText))
    .replace(AMAZON_PAID_LINK_TAIL_RE, "")
    .trim();

  const { content } = await ensureContentFitsLimit({
    apiKey: runtime.apiKey,
    model,
    content: initialContent,
    hardMax: maxBodyLength,
    preserveStripRegex: AMAZON_PAID_LINK_TAIL_RE,
  });

  await writeLog(
    db,
    "success",
    "amazon",
    `已使用 ${model} 生成 Amazon 帖文（套用風格參考與 ${effectiveAmazonRules.length} 條專屬風格規則）`,
    {
      channel: params.channel?.name ?? null,
      hasStyleReference: Boolean(params.styleReference.trim()),
      amazonWritingRulesCount: effectiveAmazonRules.length,
      charLength: content.length,
    }
  );

  return {
    content,
    topicTag: DEFAULT_TOPIC_TAG,
    model,
    thinkingLevel,
    fileSearchUsed: false,
    fileSearchChunks: 0,
    fileSearchSnippets: [],
  };
}

// ========================
// Tab 4 (Flyer) — Fixed ISO Period Format + Dedicated Flyer Style Settings
// ========================

export const FLYER_PER_POUND_NOTE = "（部份產品以每磅計算）";

/**
 * Normalizes a flyer promotion period strictly into `yyyy-MM-dd 至 yyyy-MM-dd` format.
 * Preserves full 4-digit years for all dates (never strips current year).
 */
export function formatFlyerPeriodIso(period: string): string {
  const trimmed = period.trim();
  if (!trimmed) return "";
  const isoDates = trimmed.match(/\b\d{4}-\d{2}-\d{2}\b/g);
  if (isoDates && isoDates.length >= 2) {
    return `${isoDates[0]} 至 ${isoDates[1]}`;
  }
  if (isoDates && isoDates.length === 1) {
    return `${isoDates[0]} 至 ${isoDates[0]}`;
  }
  return trimmed.replace(/\s*至\s*/g, " 至 ");
}

/**
 * Builds the deterministic fixed header line for Flyer posts (placed right after 【購物台】):
 * - Default: `{merchant} {yyyy-MM-dd 至 yyyy-MM-dd} 優惠清單`
 * - With per-pound note: `{merchant} {yyyy-MM-dd 至 yyyy-MM-dd} 優惠清單（部份產品以每磅計算）`
 */
export function buildFlyerHeaderLine(params: {
  merchant: string;
  period: string;
  includePerPoundNote?: boolean;
}): string {
  const merchant = params.merchant.trim();
  const displayPeriod = formatFlyerPeriodIso(params.period).trim();
  const base = displayPeriod ? `${merchant} ${displayPeriod} 優惠清單` : `${merchant} 優惠清單`;
  return params.includePerPoundNote ? `${base}${FLYER_PER_POUND_NOTE}` : base;
}

/**
 * Strips any accidental 【XX台】 prefix or duplicate header line from Gemini's flyer bullet output.
 */
export function sanitizeFlyerBullets(raw: string, merchant: string): string {
  const cleaned = stripLeadingChannelPrefix(extractGeminiPostText(raw));
  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";

  const merchantLower = merchant.trim().toLowerCase();
  if (
    lines.length > 1 &&
    (lines[0].includes("優惠清單") ||
      lines[0].includes(FLYER_PER_POUND_NOTE) ||
      (merchantLower &&
        lines[0].toLowerCase().startsWith(merchantLower) &&
        /優惠|傳單|特價/.test(lines[0])))
  ) {
    lines.shift();
  }
  return lines.join("\n");
}

export function buildFlyerGeminiSystemInstruction(params: {
  maxBodyLength: number;
  channel: Channel | null;
  selectedCount: number;
  flyerStyleReference?: string;
  flyerWritingRules?: string[];
}): string {
  const softTarget = Math.max(60, Math.floor(params.maxBodyLength * 0.88));
  const flyerRef = (params.flyerStyleReference ?? "").trim();

  const lines: string[] = [
    "你是經營溫哥華本地資訊 Threads 帳號「@yvr_journal.ca」的作者，專門整理大溫哥華各大商店最新一期的優惠傳單（Flyer）清單。",
    "【禁止問候語與開場白（嚴格遵守）】：絕對不可加上任何問候語、開場白、標題行或結語（例如「溫哥華的朋友們好」、「大家好」、「Michaels 優惠清單」、「快去選購」等），系統已自動固定加入開頭標題與結尾傳單網址。",
    "【優惠期日期格式（嚴格遵守）】：優惠期日期一律固定採用 yyyy-MM-dd 至 yyyy-MM-dd 格式（例如 2026-12-18 至 2026-12-24）；若內容提及優惠期或日期，請完整保留年份並維持 yyyy-MM-dd 格式，切勿省略年份或改寫為其他日期格式。",
  ];

  if (flyerRef) {
    lines.push("");
    appendStyleReferenceBlock(lines, {
      reference: flyerRef,
      heading: "【Flyer 帖文風格參考】",
      intro:
        "請參考以下提供的 Flyer 帖文風格範例（包含商品條列格式、品牌與品名寫法、價格呈現與符號／Emoji 習慣），同時遵守系統自動附加開頭標題與文末連結的規範，切勿重複輸出商店標題行或網址：",
      dividerLabel: "Flyer 帖文風格參考",
      fallbackStyle: "",
    });
  }

  if (params.selectedCount > 0) {
    lines.push(
      "【固定產品清單格式（嚴格遵守）】：",
      "1. 使用者已勾選本次要列出的傳單商品，請**完整且只輸出**這些商品的清單，每項獨立一行，嚴禁自行捏造或加入清單以外的商品。",
      flyerRef
        ? "2. 請優先依照上方「Flyer 帖文風格參考」與下方「Flyer 帖文生成風格清單」撰寫每行商品；若參考範例未指定行首格式，則每行開頭加上 1 個貼合商品類型的 Emoji + 1 個空格，接著寫精簡繁體中文品名與確切價格或折扣。"
        : "2. 每一行開頭加上 1 個最貼合該商品類型的 Emoji + 1 個空格，接著寫精簡繁體中文（可保留常用英文品牌名）品名與確切價格或折扣，例如：\n🎁 Studio Decor 聖誕相框系列 50% OFF\n🍪 Makery 等聖誕烘焙用品 50% OFF\n✨ Cricut EasyPress SE 加墊組特價 $109.99",
      "3. 各行之間單換行即可，不要加入空白行、項目編號、分台【購物台】前綴、商店標題行、優惠期、網址或 #hashtag。",
      `4. 【字數與完整收尾（嚴格遵守）】：產品清單總字數請控制在約 ${softTarget} 字元以內、絕對不可超過 ${params.maxBodyLength} 字元。請將每項品名精簡扼要，務必每一行皆完整收尾，嚴禁斷尾或使用省略號（...／…）。`
    );
  } else {
    lines.push(
      "【傳單簡介規則】：本次未勾選特定商品，請根據商店名稱、傳單主題與優惠期，直接撰寫 1–2 句簡短自然的最新傳單上架重點提醒（切勿重複商店與優惠期標題行，亦勿憑空編造未提供的商品價格）。",
      `【字數與完整收尾（嚴格遵守）】：請控制在約 ${softTarget} 字元以內、絕對不可超過 ${params.maxBodyLength} 字元，嚴禁斷尾或使用省略號（...／…）。`,
      "【連結與標籤】：請勿加入【購物台】前綴、網址連結或 #hashtag。"
    );
  }

  appendRuleListSection(
    lines,
    "【Flyer 帖文生成風格清單（最高優先，請逐條嚴格遵守）】：",
    params.flyerWritingRules
  );

  lines.push(
    "\n請直接輸出純文字清單內容即可，切勿使用 JSON 格式、Markdown 程式碼區塊或任何前言／結語說明。"
  );
  return lines.join("\n");
}

export function buildFlyerUserPrompt(params: {
  merchant: string;
  flyerName?: string;
  period: string;
  selectedItems: Array<Pick<FlippFlyerItem, "name" | "priceDisplay" | "saleStory">>;
}): string {
  const displayPeriod = formatFlyerPeriodIso(params.period);
  const parts = [
    `【商店】：${params.merchant.trim()}`,
    params.flyerName?.trim() ? `【傳單名稱】：${params.flyerName.trim()}` : "",
    `【優惠期】：${displayPeriod}`,
  ].filter(Boolean);

  if (params.selectedItems.length > 0) {
    const bulletLines = params.selectedItems.map((item) => {
      const details = [item.priceDisplay?.trim(), item.saleStory?.trim()]
        .filter(Boolean)
        .join(" · ");
      return details ? `- ${item.name.trim()}：${details}` : `- ${item.name.trim()}`;
    });
    parts.push(
      `【已勾選要列出的傳單產品（共 ${params.selectedItems.length} 項，請依固定格式逐行輸出，不要輸出標題或開場白）】：\n${bulletLines.join("\n")}`
    );
  }

  return parts.join("\n\n");
}

export async function generateFlyerPostWithGemini(
  db: D1Database,
  env: WorkerEnv,
  params: {
    flyerId: string;
    merchant: string;
    flyerName?: string;
    period: string;
    includePerPoundNote?: boolean;
    selectedItems: Array<Pick<FlippFlyerItem, "name" | "priceDisplay" | "saleStory">>;
    channel: Channel | null;
    includeSourceUrl: boolean;
    sourceUrl: string;
    preloadedSettings?: SettingsMap;
  }
): Promise<GeneratedPostResult> {
  const runtime = await resolveGeminiRuntime(db, env, params.preloadedSettings);
  const { settings, model, thinkingLevel } = runtime;

  const cleanUrl = params.sourceUrl.trim();
  const prefixReserve = params.channel ? params.channel.name.length + 2 : 0;
  const urlReserve = params.includeSourceUrl && cleanUrl ? cleanUrl.length + 2 : 0;
  // Flyer fixed lists can use the full Threads 500-char ceiling safely since header + URL are deterministic
  const flyerTotalCap = Math.max(
    settings.gemini_default_max_length || 450,
    FREE_TIER_LIMITS.THREADS_POST_MAX_CHARS
  );
  const { hardMax: maxBodyLength } = computeSafeBodyTargets(
    flyerTotalCap,
    prefixReserve,
    urlReserve
  );

  const normalizedPeriod = formatFlyerPeriodIso(params.period);
  const headerLine = buildFlyerHeaderLine({
    merchant: params.merchant,
    period: normalizedPeriod,
    includePerPoundNote: params.includePerPoundNote,
  });
  const bulletHardMax = Math.max(60, maxBodyLength - headerLine.length - 2);

  // Strictly isolated to Flyer style reference + Flyer writing rules (never Feed rules or past posts)
  const systemInstruction = buildFlyerGeminiSystemInstruction({
    maxBodyLength: bulletHardMax,
    channel: params.channel,
    selectedCount: params.selectedItems.length,
    flyerStyleReference: settings.flyer_style_reference,
    flyerWritingRules: settings.flyer_writing_rules,
  });

  const userPromptText = buildFlyerUserPrompt({
    merchant: params.merchant,
    flyerName: params.flyerName,
    period: normalizedPeriod,
    selectedItems: params.selectedItems,
  });

  const { text: rawText } = await invokeGeminiOrThrow(db, runtime, {
    systemInstruction,
    userParts: [{ text: userPromptText }],
    temperature: 0.45,
    maxOutputTokens: 1536,
    timeoutMs: 30_000,
    logCategory: "gemini",
    errorLabel: "Flyer 帖文 Gemini 生成失敗",
    errorMeta: { flyerId: params.flyerId },
  });

  const initialBody =
    params.selectedItems.length > 0
      ? sanitizeFlyerBullets(rawText, params.merchant)
      : stripLeadingChannelPrefix(extractGeminiPostText(rawText));

  const fitted = await ensureContentFitsLimit({
    apiKey: runtime.apiKey,
    model,
    content: initialBody,
    hardMax: bulletHardMax,
    bulletsOnly: params.selectedItems.length > 0,
  });
  const bodySection =
    params.selectedItems.length > 0
      ? sanitizeFlyerBullets(fitted.content, params.merchant)
      : fitted.content.trim();

  const content = bodySection ? `${headerLine}\n\n${bodySection}` : headerLine;

  const hasFlyerStyleRef = Boolean(settings.flyer_style_reference.trim());
  const flyerRulesCount = settings.flyer_writing_rules.length;
  await writeLog(
    db,
    "success",
    "gemini",
    `已使用 ${model} 生成 Flyer 帖文（${params.merchant} · 勾選 ${params.selectedItems.length} 項商品 · 套用 Flyer 風格${
      hasFlyerStyleRef ? "範例" : ""
    }與 ${flyerRulesCount} 條規則${fitted.condensed ? " · 已自動精簡至 500 字內" : ""}）`,
    {
      flyerId: params.flyerId,
      merchant: params.merchant,
      period: normalizedPeriod,
      includePerPoundNote: Boolean(params.includePerPoundNote),
      selectedItemsCount: params.selectedItems.length,
      hasFlyerStyleReference: hasFlyerStyleRef,
      flyerWritingRulesCount: flyerRulesCount,
      condensed: fitted.condensed,
      charLength: content.length,
    }
  );

  return {
    content,
    topicTag: DEFAULT_TOPIC_TAG,
    model,
    thinkingLevel,
    fileSearchUsed: false,
    fileSearchChunks: 0,
    fileSearchSnippets: [],
  };
}

// ========================
// Walmart Clearance Post Generator
// ========================

export async function generateWalmartPostWithGemini(
  db: D1Database,
  env: WorkerEnv,
  params: {
    productTitle: string;
    productInfo: string;
    productUrl?: string;
    channel: Channel | null;
    customInstruction?: string;
    preloadedSettings?: SettingsMap;
  }
): Promise<GeneratedPostResult> {
  const runtime = await resolveGeminiRuntime(db, env, params.preloadedSettings);
  const { settings, model, thinkingLevel } = runtime;

  const prefixReserve = params.channel ? params.channel.name.length + 2 : 0;
  const { hardMax: maxBodyLength } = computeSafeBodyTargets(
    settings.gemini_default_max_length || 450,
    prefixReserve,
    0
  );

  const effectiveRules = settings.walmart_writing_rules;
  const styleRef = settings.walmart_style_reference.trim();

  const systemParts: string[] = [
    "你是溫哥華／加拿大生活優惠 Threads 帳號 @yvr_journal.ca 的專業小編，負責撰寫 Walmart Canada 清倉優惠帖文。",
    `字數必須嚴格控制在 ${maxBodyLength} 字以內（不含開頭分台前綴）。`,
    "不要在開頭輸出任何【XX台】前綴（系統會自動加上），也不要在內文中貼上網址連結（系統會另行處理連結）。",
    "嚴禁使用 Markdown 語法（例如 **粗體**、## 標題），直接輸出可發佈的純文字與適當換行／Emoji。",
    "所有價格、原價、折扣與評價必須嚴格依據提供資料，切勿捏造。",
  ];

  if (effectiveRules.length > 0) {
    systemParts.push(
      "【Walmart 專屬風格規則】\n" +
        effectiveRules.map((rule, idx) => `${idx + 1}. ${rule}`).join("\n")
    );
  }

  if (styleRef) {
    systemParts.push(`【參考帖文風格範例（請模仿其排版節奏與語氣，勿照抄內容）】\n${styleRef}`);
  }

  const userParts: string[] = [
    `商品標題：${params.productTitle}`,
    `商品詳細資訊：\n${params.productInfo}`,
  ];
  if (params.customInstruction?.trim()) {
    userParts.push(`額外指示：\n${params.customInstruction.trim()}`);
  }
  userParts.push("請直接輸出最終 Threads 帖文正文：");

  const { text: rawText } = await invokeGeminiOrThrow(db, runtime, {
    systemInstruction: systemParts.join("\n\n"),
    userParts: [{ text: userParts.join("\n\n") }],
    temperature: 0.7,
    maxOutputTokens: 2048,
    timeoutMs: 25_000,
    logCategory: "walmart",
    errorLabel: "Walmart 帖文 Gemini 生成失敗",
  });

  const initialContent = stripLeadingChannelPrefix(extractGeminiPostText(rawText)).trim();

  const { content } = await ensureContentFitsLimit({
    apiKey: runtime.apiKey,
    model,
    content: initialContent,
    hardMax: maxBodyLength,
  });

  await writeLog(
    db,
    "success",
    "walmart",
    `已使用 ${model} 生成 Walmart 清倉帖文（套用 ${effectiveRules.length} 條規則）`,
    {
      channel: params.channel?.name ?? null,
      hasStyleReference: Boolean(styleRef),
      walmartWritingRulesCount: effectiveRules.length,
      charLength: content.length,
    }
  );

  return {
    content,
    topicTag: DEFAULT_TOPIC_TAG,
    model,
    thinkingLevel,
    fileSearchUsed: false,
    fileSearchChunks: 0,
    fileSearchSnippets: [],
  };
}

// ========================
// Connection Health Check
// ========================

export async function testGeminiConnection(
  env: WorkerEnv,
  model: string,
  thinkingLevel: ThinkingLevel = "low"
): Promise<{
  ok: boolean;
  model: string;
  thinkingLevel: ThinkingLevel;
  reply?: string;
  error?: string;
}> {
  const effectiveLevel = resolveValidThinkingLevel(model, thinkingLevel);
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, model, thinkingLevel: effectiveLevel, error: "未設定 GEMINI_API_KEY" };
  }

  const res = await callGeminiGenerateContent(apiKey, {
    model,
    thinkingLevel: effectiveLevel,
    userParts: [{ text: "回覆 OK 即可" }],
    maxOutputTokens: 256,
    timeoutMs: 15_000,
    maxErrorChars: 320,
  });

  if (!res.ok) {
    return {
      ok: false,
      model,
      thinkingLevel: effectiveLevel,
      error: `HTTP ${res.status}: ${res.errorText}`,
    };
  }

  return { ok: true, model, thinkingLevel: effectiveLevel, reply: res.text || "OK" };
}
