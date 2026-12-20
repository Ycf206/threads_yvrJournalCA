import {
  DEFAULT_TOPIC_TAG,
  GEMINI_MODELS,
  POST_DETAIL_OPTIONS,
  POST_TONE_OPTIONS,
  type AmazonDealOptions,
  type Channel,
  type EmojiLevel,
  type FeedItem,
  type FlippFlyerItem,
  type PostDetailLevel,
  type PostTone,
  type ThinkingLevel,
} from "../../shared/types";
import { FREE_TIER_LIMITS } from "../../shared/quota";
import { writeLog } from "../lib/logger";
import { getAllSettings, type SettingsMap } from "../lib/settings";
import type { WorkerEnv } from "../types";
import { getVancouverDateString } from "./crawler";

function getCurrentVancouverYear(): number {
  return Number(getVancouverDateString().slice(0, 4)) || new Date().getUTCFullYear();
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

export interface GeminiReferenceImage {
  mimeType: "image/jpeg" | "image/png";
  base64Data: string;
}

export interface GeneratedPostResult {
  content: string;
  topicTag: string;
  model: string;
  thinkingLevel: ThinkingLevel;
  tone: PostTone;
  detailLevel: PostDetailLevel;
  emojiLevel: EmojiLevel;
  pastPostsUsed: number;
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
 * When Gemini's initial draft still exceeds `hardMax`, runs one fast low-thinking condensation
 * call so the post finishes naturally within the character cap without awkward "..." cutoffs.
 */
async function ensureContentFitsLimit(params: {
  env: WorkerEnv;
  model: string;
  content: string;
  hardMax: number;
  preserveStripRegex?: RegExp;
  bulletsOnly?: boolean;
}): Promise<{ content: string; condensed: boolean }> {
  const { env, model, hardMax, bulletsOnly } = params;
  const initial = params.content.trim();
  if (initial.length <= hardMax) {
    return { content: initial, condensed: false };
  }

  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      content: trimContentToCompleteBoundary(initial, hardMax),
      condensed: false,
    };
  }

  const targetChars = Math.max(70, Math.floor(hardMax * 0.9));
  const fastThinking = resolveValidThinkingLevel(model, "minimal");
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [
            {
              text: (bulletsOnly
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
                    "1. 保留核心事實、商店、活動日期、時間、地點與具體價格數據，精簡冗字或合併次要敘述。",
                    "2. 若條列項目過多，請縮短每行措辭（保留品名與價格），確保每一句與每一項條列皆完整收尾。",
                    "3. 嚴禁在句子中途截斷，亦嚴禁使用省略號（... 或 …）。",
                    "4. 切勿加上【XX台】前綴或網址，直接輸出純文字正文即可。",
                  ]
              ).join("\n"),
            },
          ],
        },
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `目前草稿（${initial.length} 字元，超過上限 ${hardMax} 字元）：\n\n${initial}`,
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.25,
          maxOutputTokens: 1024,
          thinkingConfig: {
            thinkingLevel: fastThinking.toUpperCase(),
          },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (resp.ok) {
      const data = (await resp.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const rawCondensed =
        data.candidates?.[0]?.content?.parts
          ?.filter((p) => !p.thought && p.text)
          .map((p) => p.text ?? "")
          .join("")
          .trim() ?? "";

      if (rawCondensed) {
        let cleaned = extractGeminiPostText(rawCondensed)
          .replace(/^【[^】]{1,16}】\s*/, "")
          .trim();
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
    }
  } catch {
    // Fall through to clean boundary trim without failing the user request
  }

  return {
    content: trimContentToCompleteBoundary(initial, hardMax),
    condensed: false,
  };
}

const EMOJI_INSTRUCTIONS: Record<EmojiLevel, string> = {
  none: "嚴禁使用任何 emoji 或表情符號，僅使用純文字與標點符號（即使過往範例含有 emoji 亦須完全省略）。",
  light: "僅少量點綴，全篇最多使用 1–2 個精準的 emoji。",
  moderate: "適度使用 emoji，優先遵循參考風格的擺放習慣與視覺節奏。",
  high: "豐富活潑地使用 emoji 標記重點段落與提升視覺節奏。",
};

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
      result = result.replace(/^【[^】]{1,16}】\s*/, "");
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

export function buildGeminiSystemInstruction(params: {
  tone: PostTone;
  detailLevel?: PostDetailLevel;
  emojiLevel: EmojiLevel;
  explicitEmojiLevel?: boolean;
  maxBodyLength: number;
  channel: Channel | null;
  pastPosts: string[];
  writingRules?: string[];
  eventStyleReference?: string;
  eventWritingRules?: string[];
  hasCustomInstruction?: boolean;
  hasCurrentDraft?: boolean;
  isEvent?: boolean;
  currentYear?: number;
}): string {
  const year = params.currentYear ?? getCurrentVancouverYear();
  const toneMeta =
    POST_TONE_OPTIONS.find((t) => t.id === params.tone) ?? POST_TONE_OPTIONS[0];
  const detailMeta =
    POST_DETAIL_OPTIONS.find((d) => d.id === (params.detailLevel ?? "standard")) ??
    POST_DETAIL_OPTIONS[1];
  const softTarget = Math.max(70, Math.floor(params.maxBodyLength * 0.85));

  if (params.isEvent) {
    const eventRef = (params.eventStyleReference ?? "").trim();
    const eventRules = (params.eventWritingRules ?? []).map((r) => r.trim()).filter(Boolean);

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

    if (eventRef) {
      lines.push(
        "【首要任務 — 嚴格依照下方「活動帖文風格參考」統一排版撰寫】",
        "請仔細模仿以下提供的活動帖文風格參考（包含排版結構、換行分段、開頭格式、符號／Emoji 運用、語氣與收尾方式），確保所有活動帖文保持一致統一的風格，切勿套用其他不相關範本或過往其他類型帖文：",
        "",
        "=== 活動帖文風格參考 ===",
        eventRef,
        "========================",
        ""
      );
    } else {
      lines.push(
        "【寫作風格】：請以流暢自然的繁體中文書面語撰寫，清楚呈現溫哥華本地活動亮點與實用參加資訊，真誠自然不浮誇。",
        ""
      );
    }

    lines.push(
      "【事實與數據準確性】：請從原文中提取並保留具體可驗證的事實與數字（例如日期時段、場地地址、票價、品牌／主辦單位與參加方式）；嚴禁憑空捏造原文未提及的數字或細節。",
      "【活動帖文必備基本資料（嚴格遵守）】：這是一篇活動資訊帖文，內容必須清楚包含活動的三大基本資料（若上方「活動帖文風格參考」或下方「活動帖文生成風格清單」已有指定排版格式，請依該格式呈現）：",
      "1. 日期：明確寫出活動日期或起訖日期範圍（依下方日期年份規則，今年日期不加年份）。",
      "2. 時間：若原文或活動資料有提供開始時間、開放時段或場次時間，務必明確寫出；若為全天活動請註明；若原文確實未註明具體時間，則切勿憑空捏造。",
      "3. 地點：明確寫出活動場地名稱、地址或所在城市區域（依原文資訊準確呈現）。",
      ""
    );

    if (eventRef) {
      lines.push(
        params.explicitEmojiLevel && params.emojiLevel === "none"
          ? `【表情符號】：${EMOJI_INSTRUCTIONS.none}`
          : "【語氣與符號】：請嚴格跟隨上方「活動帖文風格參考」與下方「活動帖文生成風格清單」的語氣、篇幅及符號／Emoji 使用習慣，切勿自行加入與風格參考不符的問候語或格式。"
      );
    } else {
      lines.push(
        `【本次語氣（${toneMeta.label}）】：${toneMeta.promptRule}`,
        `【本次內容詳盡度（${detailMeta.label}）】：${detailMeta.promptRule}`,
        `【表情符號】：${EMOJI_INSTRUCTIONS[params.emojiLevel] ?? EMOJI_INSTRUCTIONS.light}`
      );
    }

    lines.push(
      `【日期年份規則（嚴格遵守）】：今年為 ${year} 年。凡原文日期、活動日期或優惠期屬於今年（${year} 年），請一律不要加上年份，只寫月與日（例如寫「12 月 19 日」或「12 月 19 日至 22 日」，切勿寫成「${year} 年 12 月 19 日」）；僅在日期屬於其他年份（如跨年至 ${year + 1} 年）時才標示年份。`,
      params.channel
        ? `【目標分台】：${params.channel.name}（系統會自動於最終帖文起首加上【${params.channel.name}】，請勿自行重複加入【${params.channel.name}】前綴）。`
        : "請勿於開頭自行加入【XX台】前綴。",
      `【字數與完整收尾（嚴格遵守）】：請將正文控制在約 ${softTarget} 字元以內、絕對不可超過 ${params.maxBodyLength} 字元（系統會另外加上分台前綴與連結，確保總長 ≤ 500 字元）。請務必完整收尾每一句話與每一項條列，寧可精簡措辭或精選重點，嚴禁寫到一半斷尾或使用省略號（...／…）。`,
      "【連結與標籤】：請勿在正文中附上網址連結（系統會依選項自動附加），亦勿堆砌 #hashtag。"
    );

    if (eventRules.length > 0) {
      lines.push("【活動帖文生成風格清單（最高優先，請逐條嚴格遵守）】：");
      eventRules.forEach((rule, idx) => {
        lines.push(`${idx + 1}. ${rule}`);
      });
    }

    lines.push(
      "\n請直接輸出最終帖文純文字正文即可，切勿使用 JSON 格式、Markdown 程式碼區塊或任何前言／結語說明。"
    );

    return lines.join("\n");
  }

  const lines: string[] = [
    "你是經營溫哥華本地資訊 Threads 帳號「@yvr_journal.ca」的作者。",
  ];

  if (params.hasCustomInstruction) {
    lines.push(
      "【最高優先規則 — 嚴格執行本次額外／修改指令】",
      params.hasCurrentDraft
        ? "使用者提供了【目前編輯中的上一版草稿】與【本次最高優先修改／額外指令】。請直接以原文完整內容為事實依據，針對上一版草稿執行使用者的每一項修改或補充要求（例如補充機票價格、原價對比、日期、改條列或縮短篇幅）。當本次指令與過往範例的字數或排版習慣衝突時，一律以本次指令為最高優先，切勿交出與上一版雷同的結果。"
        : "使用者提供了【本次最高優先修改／額外指令】。當本次指令與過往範例的字數或排版習慣衝突時，一律以本次指令為最高優先，務必完整落實。",
      ""
    );
  }

  lines.push(
    "【事實與數據準確性】：請從原文中提取並保留具體可驗證的事實與數字（例如確切價格、原價對比、折扣幅度、日期時段、城市地點、航空／品牌名稱與訂購方式）；嚴禁憑空捏造原文未提及的數字或細節，亦勿在原文已有具體數據時僅用空泛字眼帶過。",
    ""
  );

  // Authentic past-post style imitation (expressly subordinate to explicit detailLevel / customInstruction)
  if (params.pastPosts.length > 0) {
    lines.push(
      "【帳號語感與排版風格參考】",
      `以下提供本帳號過往實際發佈的 ${params.pastPosts.length} 篇 Threads 帖文。請學習這些範例的用詞口吻、空行節奏、標點習慣與自然收尾方式，讓帖文像同一位作者所寫（勿套用制式範本或硬塞無關的結尾提問）；若本次「內容詳盡度」或「本次最高優先指令」要求補充更多數據或調整格式，請優先滿足本次要求，不受範例短篇幅限制。`,
      ""
    );
    params.pastPosts.forEach((sample, idx) => {
      lines.push(`=== 過往帖文範例 ${idx + 1} ===\n${sample}`);
    });
    lines.push("");
  }

  lines.push(
    `【本次語氣（${toneMeta.label}）】：${toneMeta.promptRule}`,
    `【本次內容詳盡度（${detailMeta.label}）】：${detailMeta.promptRule}`,
    `【日期年份規則（嚴格遵守）】：今年為 ${year} 年。凡原文日期、活動日期或優惠期屬於今年（${year} 年），請一律不要加上年份，只寫月與日（例如寫「12 月 19 日」或「12 月 19 日至 22 日」，切勿寫成「${year} 年 12 月 19 日」）；僅在日期屬於其他年份（如跨年至 ${year + 1} 年）時才標示年份。`,
    params.channel
      ? `【目標分台】：${params.channel.name}（系統會自動於最終帖文起首加上【${params.channel.name}】，請勿自行重複加入【${params.channel.name}】前綴）。`
      : "請勿於開頭自行加入【XX台】前綴。",
    `【表情符號】：${EMOJI_INSTRUCTIONS[params.emojiLevel] ?? EMOJI_INSTRUCTIONS.moderate}`,
    `【字數與完整收尾（嚴格遵守）】：請將正文控制在約 ${softTarget} 字元以內、絕對不可超過 ${params.maxBodyLength} 字元（系統會另外加上分台前綴與連結，確保總長 ≤ 500 字元）。請務必完整收尾每一句話與每一項條列，寧可精簡措辭或精選重點，嚴禁寫到一半斷尾或使用省略號（...／…）。`,
    "【連結與標籤】：請勿在正文中附上網址連結（系統會依選項自動附加），亦勿堆砌 #hashtag。"
  );

  const rules = (params.writingRules ?? []).map((r) => r.trim()).filter(Boolean);
  if (rules.length > 0) {
    lines.push("【帳號長期寫作規則（請逐條遵守）】：");
    rules.forEach((rule, idx) => {
      lines.push(`${idx + 1}. ${rule}`);
    });
  }

  lines.push(
    "\n請直接輸出最終帖文純文字正文即可，切勿使用 JSON 格式、Markdown 程式碼區塊或任何前言／結語說明。"
  );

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
      ? "【活動基本資料提醒】：請務必從上方資料提取並於帖文中清楚呈現「日期」、「時間」與「地點」（原文有提供者不可遺漏，未提及者切勿捏造）。"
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

export interface PastPostSampleRow {
  id: string;
  content: string;
  channel_id?: string | null;
}

/**
 * Cleans and selects authentic past Threads posts for Gemini style imitation:
 * - Strips 【XX台】 prefixes, trailing Paid link / URLs, and skips media-only or short (< 15 char) bodies
 * - Deduplicates identical cleaned bodies
 * - Deprioritizes Amazon `Paid link:` posts when generating non-shopping content
 */
export function selectPastThreadsSamples(
  channelRows: PastPostSampleRow[],
  recentRows: PastPostSampleRow[],
  options: { limit: number; allowPaidLinkPriority?: boolean }
): string[] {
  const capped = Math.max(10, Math.min(100, options.limit));
  const preferNonAffiliate = !options.allowPaidLinkPriority;

  const normalizeSample = (raw: string): { clean: string; isPaidLink: boolean } => {
    const isPaidLink = /\bPaid\s+link\s*:/i.test(raw);
    const clean = raw
      .trim()
      .replace(/^【[^】]{1,16}】\s*/, "")
      .replace(/\s*(?:Paid\s+link\s*:\s*)?https?:\/\/\S+\s*$/gi, "")
      .trim()
      .slice(0, 500);
    return { clean, isPaidLink };
  };

  const samples: string[] = [];
  const deferredPaidSamples: string[] = [];
  const seenIds = new Set<string>();
  const seenBodies = new Set<string>();

  const consume = (rows: PastPostSampleRow[]) => {
    for (const row of rows) {
      if (samples.length >= capped) break;
      if (!row?.id || seenIds.has(row.id)) continue;
      seenIds.add(row.id);

      const { clean, isPaidLink } = normalizeSample(row.content ?? "");
      if (!clean || clean === "(媒體帖文)" || clean.length < 15) continue;
      if (seenBodies.has(clean)) continue;
      seenBodies.add(clean);

      if (preferNonAffiliate && isPaidLink) {
        deferredPaidSamples.push(clean);
      } else {
        samples.push(clean);
      }
    }
  };

  consume(channelRows);
  consume(recentRows);

  for (const fallback of deferredPaidSamples) {
    if (samples.length >= capped) break;
    samples.push(fallback);
  }

  return samples;
}

async function loadPastThreadsSamples(
  db: D1Database,
  channel: Channel | null,
  limit: number
): Promise<string[]> {
  const capped = Math.max(10, Math.min(100, limit));
  const channelId = channel?.id ?? null;
  const allowPaidLinkPriority = Boolean(
    channel &&
      /shopping|deal|購物|優惠/i.test(`${channel.slug ?? ""} ${channel.name ?? ""}`)
  );

  // Run channel-specific + recent fallback lookups in a SINGLE D1 batch round-trip
  // backed by idx_posts_status_channel_published and idx_posts_status_published.
  const recentStmt = db
    .prepare(
      `SELECT id, channel_id, content FROM posts
       WHERE status = 'published' AND LENGTH(TRIM(content)) >= 15
       ORDER BY published_at DESC
       LIMIT ?`
    )
    .bind(capped + 25);

  if (channelId) {
    const channelStmt = db
      .prepare(
        `SELECT id, channel_id, content FROM posts
         WHERE status = 'published' AND channel_id = ? AND LENGTH(TRIM(content)) >= 15
         ORDER BY published_at DESC
         LIMIT ?`
      )
      .bind(channelId, capped + 10);

    const [channelRes, recentRes] = await db.batch([channelStmt, recentStmt]);
    return selectPastThreadsSamples(
      (channelRes.results as unknown as PastPostSampleRow[]) ?? [],
      (recentRes.results as unknown as PastPostSampleRow[]) ?? [],
      { limit: capped, allowPaidLinkPriority }
    );
  }

  const { results: recentRows } = await recentStmt.all<PastPostSampleRow>();
  return selectPastThreadsSamples([], recentRows, { limit: capped, allowPaidLinkPriority });
}

export async function generateThreadsPostWithGemini(
  db: D1Database,
  env: WorkerEnv,
  params: {
    item: FeedItem;
    channel: Channel | null;
    tone?: PostTone;
    detailLevel?: PostDetailLevel;
    emojiLevel?: EmojiLevel;
    includeSourceUrl?: boolean;
    customInstruction?: string;
    currentContent?: string;
    articleEnriched?: boolean;
    isEvent?: boolean;
    referenceImages?: GeminiReferenceImage[];
    preloadedSettings?: SettingsMap;
  }
): Promise<GeneratedPostResult> {
  if (!env.GEMINI_API_KEY) {
    throw new Error("尚未設定 GEMINI_API_KEY，請於 Cloudflare Workers Secrets 或 .dev.vars 中加入。");
  }

  const settings = params.preloadedSettings ?? (await getAllSettings(db, env));
  const model = settings.gemini_model || "gemini-4-hydrogen";
  const thinkingLevel = resolveValidThinkingLevel(model, settings.gemini_thinking_level || "low");
  const rawTone = params.tone || settings.gemini_default_tone || "casual";
  const tone: PostTone = rawTone === "serious" ? "serious" : "casual";
  const detailLevel: PostDetailLevel =
    params.detailLevel === "concise" || params.detailLevel === "detailed"
      ? params.detailLevel
      : "standard";
  const emojiLevel: EmojiLevel = params.emojiLevel || settings.gemini_default_emoji || "moderate";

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

  // Event posts follow ONLY the dedicated Event Style Reference & Event Writing Rules (never past Threads posts)
  const pastPosts =
    !isEventPost && settings.gemini_use_past_posts
      ? await loadPastThreadsSamples(db, params.channel, settings.gemini_past_posts_limit)
      : [];

  const systemInstruction = buildGeminiSystemInstruction({
    tone,
    detailLevel,
    emojiLevel,
    explicitEmojiLevel: Boolean(params.emojiLevel),
    maxBodyLength,
    channel: params.channel,
    pastPosts,
    writingRules: isEventPost ? undefined : settings.gemini_writing_rules,
    eventStyleReference: isEventPost ? settings.event_style_reference : undefined,
    eventWritingRules: isEventPost ? settings.event_writing_rules : undefined,
    hasCustomInstruction: Boolean(cleanCustomInstruction),
    hasCurrentDraft: Boolean(cleanCurrentContent),
    isEvent: isEventPost,
  });

  const refImages = (params.referenceImages ?? []).slice(0, 4);
  const userPromptText = buildThreadsUserPrompt({
    item: params.item,
    referenceImageCount: refImages.length,
    currentContent: cleanCurrentContent || undefined,
    customInstruction: cleanCustomInstruction || undefined,
    articleEnriched: params.articleEnriched,
    isEvent: isEventPost,
  });

  const userParts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  > = [{ text: userPromptText }];
  for (const img of refImages) {
    userParts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64Data,
      },
    });
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.GEMINI_API_KEY,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
      contents: [
        {
          role: "user",
          parts: userParts,
        },
      ],
      generationConfig: {
        temperature: cleanCustomInstruction ? 0.75 : tone === "serious" ? 0.5 : 0.7,
        maxOutputTokens: 2048,
        thinkingConfig: {
          thinkingLevel: thinkingLevel.toUpperCase(),
        },
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    const errText = (await response.text()).slice(0, 400);
    await writeLog(db, "error", "gemini", `Gemini API 生成失敗 (HTTP ${response.status})`, {
      model,
      itemId: params.item.id,
      error: errText,
    });
    throw new Error(`Gemini API 錯誤 (HTTP ${response.status}): ${errText}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
  };

  const rawText =
    data.candidates?.[0]?.content?.parts
      ?.filter((p) => !p.thought && p.text)
      .map((p) => p.text ?? "")
      .join("")
      .trim() ?? "";

  if (!rawText) {
    throw new Error("Gemini API 回傳空白內容，請重試。");
  }

  let content = extractGeminiPostText(rawText)
    .replace(/^【[^】]{1,16}】\s*/, "")
    .trim();

  const fitted = await ensureContentFitsLimit({
    env,
    model,
    content,
    hardMax: maxBodyLength,
  });
  content = fitted.content;

  const hasEventStyleRef = Boolean(settings.event_style_reference.trim());
  const eventRulesCount = settings.event_writing_rules.length;
  const logSummary = isEventPost
    ? `已使用 ${model} 生成活動帖文（${params.articleEnriched ? "含原文全文 · " : ""}套用活動專屬風格${
        hasEventStyleRef ? "範例" : ""
      }與 ${eventRulesCount} 條規則${refImages.length > 0 ? `＋${refImages.length} 張參考圖` : ""}）`
    : `已使用 ${model} (${tone}/${detailLevel}) 生成帖文（${params.articleEnriched ? "含原文全文 · " : ""}打包參考 ${pastPosts.length} 篇過往帖文${
        refImages.length > 0 ? `＋${refImages.length} 張參考圖` : ""
      }）`;

  await writeLog(db, "success", "gemini", logSummary, {
    itemId: params.item.id,
    isEvent: isEventPost,
    channel: params.channel?.name ?? null,
    tone,
    detailLevel,
    articleEnriched: Boolean(params.articleEnriched),
    hasCurrentDraft: Boolean(cleanCurrentContent),
    hasCustomInstruction: Boolean(cleanCustomInstruction),
    pastPostsUsed: pastPosts.length,
    referenceImagesCount: refImages.length,
    samplePreviews: pastPosts.slice(0, 3).map((s) => s.slice(0, 40)),
    writingRulesCount: isEventPost ? eventRulesCount : settings.gemini_writing_rules.length,
    hasEventStyleReference: isEventPost ? hasEventStyleRef : undefined,
    charLength: content.length,
  });

  return {
    content,
    topicTag: DEFAULT_TOPIC_TAG,
    model,
    thinkingLevel,
    tone,
    detailLevel,
    emojiLevel,
    pastPostsUsed: pastPosts.length,
  };
}

/**
 * Builds system prompt exclusively for the Amazon tab using ONLY the user-supplied style reference
 * (explicitly NOT referencing past Threads posts).
 */
export function buildAmazonGeminiSystemInstruction(params: {
  styleReference: string;
  maxBodyLength: number;
  channel: Channel | null;
  emojiLevel?: EmojiLevel;
  amazonWritingRules?: string[];
  writingRules?: string[];
}): string {
  const lines: string[] = [
    "你是經營溫哥華本地資訊 Threads 帳號「@yvr_journal.ca」的作者，專門撰寫加拿大 Amazon.ca 精選好物與優惠分享帖文。",
  ];

  const ref = params.styleReference.trim();
  if (ref) {
    lines.push(
      "【首要任務 — 嚴格依照下方「帖文風格參考」撰寫】",
      "請仔細模仿以下提供的風格參考（包含排版結構、換行分段、開頭格式、符號運用、語氣與收尾方式），切勿套用其他不相關的範本：",
      "",
      "=== 帖文風格參考 ===",
      ref,
      "====================",
      ""
    );
  } else {
    lines.push(
      "【寫作風格】：請以流暢自然的繁體中文書面語撰寫，重點突出商品核心賣點、價格或優惠亮點與適用場景，真誠自然不浮誇。"
    );
  }

  const effectiveEmoji: EmojiLevel = params.emojiLevel ?? "moderate";
  const softTarget = Math.max(70, Math.floor(params.maxBodyLength * 0.85));
  lines.push(
    params.channel
      ? `【目標分台】：${params.channel.name}（系統會自動於最終帖文起首加上【${params.channel.name}】，請勿自行重複加入【${params.channel.name}】前綴）。`
      : "請勿於開頭自行加入【XX台】前綴。",
    `【表情符號】：${EMOJI_INSTRUCTIONS[effectiveEmoji] ?? EMOJI_INSTRUCTIONS.moderate}`,
    `【字數與完整收尾（嚴格遵守）】：請將正文控制在約 ${softTarget} 字元以內、絕對不可超過 ${params.maxBodyLength} 字元（系統會另外處理分台前綴與文末「Paid link: 網址」，確保總長 ≤ 500 字元）。請務必完整寫完每一句話，嚴禁中途斷尾或使用省略號（...／…）。`,
    "【價格與優惠標示】：請保留並清楚呈現商品原有的原價、現價及優惠百分比；若下方另有提供【額外優惠選項】（例如結帳優惠碼或頁面優惠券），務必一併清楚寫出優惠碼、額外折扣或優惠券節省金額與使用方式，切勿遺漏（若下方風格清單對標題或價格格式另有要求，請優先依風格清單執行）。",
    "【連結與標籤】：請勿在正文中自行附上任何網址連結或「Paid link:」字樣（系統會自動於文末加上「Paid link: <網址>」），亦勿堆砌 #hashtag。"
  );

  const amazonRules = (params.amazonWritingRules ?? []).map((r) => r.trim()).filter(Boolean);
  if (amazonRules.length > 0) {
    lines.push("【Amazon 帖文生成風格清單（最高優先，請逐條嚴格遵守）】：");
    amazonRules.forEach((rule, idx) => {
      lines.push(`${idx + 1}. ${rule}`);
    });
  }

  const amazonRuleSet = new Set(amazonRules);
  const rules = (params.writingRules ?? [])
    .map((r) => r.trim())
    .filter((r) => Boolean(r) && !amazonRuleSet.has(r));
  if (rules.length > 0) {
    lines.push("【帳號通用寫作規則（請一併遵守）】：");
    rules.forEach((rule, idx) => {
      lines.push(`${idx + 1}. ${rule}`);
    });
  }

  lines.push(
    "\n請直接輸出最終帖文純文字正文即可，切勿使用 JSON 格式、Markdown 程式碼區塊或任何前言／結語說明。"
  );

  return lines.join("\n");
}

/**
 * Builds the structured user prompt for Amazon post generation, preserving original price /
 * discount info while explicitly appending any checked promo-code or coupon deal options.
 */
export function buildAmazonUserPrompt(params: {
  productTitle?: string;
  productInfo: string;
  paidLink: string;
  customInstruction?: string;
  dealOptions?: AmazonDealOptions;
}): string {
  const cleanTitle = params.productTitle?.trim() ?? "";
  const cleanInfo = params.productInfo.trim();
  const cleanPaidLink = params.paidLink.trim();

  const dealLines: string[] = [];
  if (params.dealOptions?.usePromoCode) {
    const code = params.dealOptions.promoCode?.trim() ?? "";
    const discount = params.dealOptions.promoDiscount?.trim() ?? "";
    if (code && discount) {
      dealLines.push(`- 結帳時使用優惠碼：輸入優惠碼「${code}」可享額外優惠 ${discount}`);
    } else if (code) {
      dealLines.push(`- 結帳時使用優惠碼：結帳時輸入優惠碼「${code}」`);
    } else if (discount) {
      dealLines.push(`- 結帳時使用優惠碼：可享額外優惠 ${discount}`);
    } else {
      dealLines.push("- 結帳時使用優惠碼（請提醒讀者結帳時套用商品頁面顯示的優惠碼）");
    }
  }

  if (params.dealOptions?.useCoupon) {
    const savings = params.dealOptions.couponSavings?.trim() ?? "";
    if (savings) {
      dealLines.push(`- 優惠券（Coupon）：勾選商品頁面優惠券可再節省 ${savings}`);
    } else {
      dealLines.push("- 優惠券（Coupon）：請提醒讀者記得勾選商品頁面的優惠券");
    }
  }

  const userPromptParts = [
    cleanTitle ? `【Amazon 產品標題】：${cleanTitle}` : "",
    cleanInfo ? `【Amazon 產品內容與優惠資訊】：\n${cleanInfo}` : "",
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
    emojiLevel?: EmojiLevel;
    customInstruction?: string;
    dealOptions?: AmazonDealOptions;
    amazonWritingRules?: string[];
  }
): Promise<GeneratedPostResult> {
  if (!env.GEMINI_API_KEY) {
    throw new Error("尚未設定 GEMINI_API_KEY，請於 Cloudflare Workers Secrets 或 .dev.vars 中加入。");
  }

  const settings = await getAllSettings(db, env);
  const model = settings.gemini_model || "gemini-4-hydrogen";
  const thinkingLevel = resolveValidThinkingLevel(model, settings.gemini_thinking_level || "low");
  const emojiLevel: EmojiLevel = params.emojiLevel || settings.gemini_default_emoji || "moderate";

  const cleanPaidLink = params.paidLink.trim();
  const prefixReserve = params.channel ? params.channel.name.length + 2 : 0;
  const linkReserve = cleanPaidLink ? `Paid link: ${cleanPaidLink}`.length + 2 : 0;
  const { hardMax: maxBodyLength } = computeSafeBodyTargets(
    settings.gemini_default_max_length || 450,
    prefixReserve,
    linkReserve
  );

  const effectiveAmazonRules = params.amazonWritingRules ?? settings.amazon_writing_rules;
  const systemInstruction = buildAmazonGeminiSystemInstruction({
    styleReference: params.styleReference,
    maxBodyLength,
    channel: params.channel,
    emojiLevel,
    amazonWritingRules: effectiveAmazonRules,
    writingRules: settings.gemini_writing_rules,
  });

  const userPromptText = buildAmazonUserPrompt({
    productTitle: params.productTitle,
    productInfo: params.productInfo,
    paidLink: cleanPaidLink,
    customInstruction: params.customInstruction,
    dealOptions: params.dealOptions,
  });

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.GEMINI_API_KEY,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userPromptText }],
        },
      ],
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 2048,
        thinkingConfig: {
          thinkingLevel: thinkingLevel.toUpperCase(),
        },
      },
    }),
    signal: AbortSignal.timeout(25_000),
  });

  if (!response.ok) {
    const errText = (await response.text()).slice(0, 400);
    await writeLog(db, "error", "amazon", `Amazon 帖文 Gemini 生成失敗 (HTTP ${response.status})`, {
      model,
      error: errText,
    });
    throw new Error(`Gemini API 錯誤 (HTTP ${response.status}): ${errText}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
  };

  const rawText =
    data.candidates?.[0]?.content?.parts
      ?.filter((p) => !p.thought && p.text)
      .map((p) => p.text ?? "")
      .join("")
      .trim() ?? "";

  if (!rawText) {
    throw new Error("Gemini API 回傳空白內容，請重試。");
  }

  let content = extractGeminiPostText(rawText)
    .replace(/^【[^】]{1,16}】\s*/, "")
    .replace(/\n*\s*Paid\s+link:\s*https?:\/\/\S+\s*$/i, "")
    .trim();

  const fitted = await ensureContentFitsLimit({
    env,
    model,
    content,
    hardMax: maxBodyLength,
    preserveStripRegex: /\n*\s*Paid\s+link:\s*https?:\/\/\S+\s*$/i,
  });
  content = fitted.content;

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
    tone: "casual",
    detailLevel: "standard",
    emojiLevel,
    pastPostsUsed: 0,
  };
}

/**
 * Dedicated Flyer system prompt (fixed casual tone, strict selected-items adherence,
 * conservative length target to prevent any mid-sentence truncation).
 */
export const FLYER_PER_POUND_NOTE = "（部份產品以每磅計算）";

/**
 * Builds the deterministic fixed header line for Flyer posts (placed right after 【購物台】):
 * - Default: `{merchant} {period}優惠清單`
 * - With per-pound note: `{merchant} {period}優惠清單（部份產品以每磅計算）`
 */
export function buildFlyerHeaderLine(params: {
  merchant: string;
  period: string;
  includePerPoundNote?: boolean;
  currentYear?: number;
}): string {
  const merchant = params.merchant.trim();
  const displayPeriod = formatPeriodOmittingCurrentYear(params.period, params.currentYear).trim();
  const base = displayPeriod ? `${merchant} ${displayPeriod}優惠清單` : `${merchant} 優惠清單`;
  return params.includePerPoundNote ? `${base}${FLYER_PER_POUND_NOTE}` : base;
}

/**
 * Strips any accidental 【XX台】 prefix or duplicate header line from Gemini's flyer bullet output.
 */
export function sanitizeFlyerBullets(raw: string, merchant: string): string {
  const cleaned = extractGeminiPostText(raw)
    .replace(/^【[^】]{1,16}】\s*/, "")
    .trim();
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
  emojiLevel: EmojiLevel;
  pastPosts?: string[];
  writingRules?: string[];
  selectedCount: number;
  currentYear?: number;
}): string {
  const year = params.currentYear ?? getCurrentVancouverYear();
  const softTarget = Math.max(60, Math.floor(params.maxBodyLength * 0.88));
  const useEmoji = params.emojiLevel !== "none";

  const lines: string[] = [
    "你是經營溫哥華本地資訊 Threads 帳號「@yvr_journal.ca」的作者，專門整理大溫哥華各大商店最新一期的優惠傳單（Flyer）清單。",
    "【禁止問候語與開場白（嚴格遵守）】：絕對不可加上任何問候語、開場白、標題行或結語（例如「溫哥華的朋友們好」、「大家好」、「Michaels 優惠清單」、「快去選購」等），系統已自動固定加入開頭標題與結尾傳單網址。",
    `【日期年份規則（嚴格遵守）】：今年為 ${year} 年。若內容提及今年（${year} 年）日期，一律不要加上年份，只寫月與日；僅在跨年至其他年份（如 ${year + 1} 年）時才標示年份。`,
  ];

  if (params.selectedCount > 0) {
    lines.push(
      "【固定產品清單格式（嚴格遵守）】：",
      "1. 使用者已勾選本次要列出的傳單商品，請**完整且只輸出**這些商品的清單，每項獨立一行，嚴禁自行捏造或加入清單以外的商品。",
      useEmoji
        ? "2. 每一行開頭加上 1 個最貼合該商品類型的 Emoji + 1 個空格，接著寫精簡繁體中文（可保留常用英文品牌名）品名與確切價格或折扣，例如：\n🎁 Studio Decor 聖誕相框系列 50% OFF\n🍪 Makery 等聖誕烘焙用品 50% OFF\n✨ Cricut EasyPress SE 加墊組特價 $109.99"
        : "2. 嚴禁使用任何 Emoji。每一行以「- 」開頭，接著寫精簡繁體中文（可保留常用英文品牌名）品名與確切價格或折扣，例如：\n- Studio Decor 聖誕相框系列 50% OFF\n- Cricut EasyPress SE 加墊組特價 $109.99",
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

  const rules = (params.writingRules ?? []).map((r) => r.trim()).filter(Boolean);
  if (rules.length > 0) {
    lines.push("【帳號長期寫作規則（與上述固定格式不衝突處請遵守）】：");
    rules.forEach((rule, idx) => {
      lines.push(`${idx + 1}. ${rule}`);
    });
  }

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
  currentYear?: number;
}): string {
  const displayPeriod = formatPeriodOmittingCurrentYear(params.period, params.currentYear);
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
  if (!env.GEMINI_API_KEY) {
    throw new Error("尚未設定 GEMINI_API_KEY，請於 Cloudflare Workers Secrets 或 .dev.vars 中加入。");
  }

  const settings = params.preloadedSettings ?? (await getAllSettings(db, env));
  const model = settings.gemini_model || "gemini-4-hydrogen";
  const thinkingLevel = resolveValidThinkingLevel(model, settings.gemini_thinking_level || "low");
  const emojiLevel: EmojiLevel =
    settings.gemini_default_emoji === "none" ? "none" : "light";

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

  const headerLine = buildFlyerHeaderLine({
    merchant: params.merchant,
    period: params.period,
    includePerPoundNote: params.includePerPoundNote,
  });
  const bulletHardMax = Math.max(60, maxBodyLength - headerLine.length - 2);

  const systemInstruction = buildFlyerGeminiSystemInstruction({
    maxBodyLength: bulletHardMax,
    channel: params.channel,
    emojiLevel,
    writingRules: settings.gemini_writing_rules,
    selectedCount: params.selectedItems.length,
  });

  const userPromptText = buildFlyerUserPrompt({
    merchant: params.merchant,
    flyerName: params.flyerName,
    period: params.period,
    selectedItems: params.selectedItems,
  });

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.GEMINI_API_KEY,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: "user", parts: [{ text: userPromptText }] }],
      generationConfig: {
        temperature: 0.45,
        maxOutputTokens: 1536,
        thinkingConfig: {
          thinkingLevel: thinkingLevel.toUpperCase(),
        },
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!response.ok) {
    const errText = (await response.text()).slice(0, 400);
    await writeLog(db, "error", "gemini", `Flyer 帖文 Gemini 生成失敗 (HTTP ${response.status})`, {
      model,
      flyerId: params.flyerId,
      error: errText,
    });
    throw new Error(`Gemini API 錯誤 (HTTP ${response.status}): ${errText}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
  };
  const rawText =
    data.candidates?.[0]?.content?.parts
      ?.filter((p) => !p.thought && p.text)
      .map((p) => p.text ?? "")
      .join("")
      .trim() ?? "";

  if (!rawText) {
    throw new Error("Gemini API 回傳空白內容，請重試。");
  }

  let bodySection =
    params.selectedItems.length > 0
      ? sanitizeFlyerBullets(rawText, params.merchant)
      : extractGeminiPostText(rawText)
          .replace(/^【[^】]{1,16}】\s*/, "")
          .trim();

  const fitted = await ensureContentFitsLimit({
    env,
    model,
    content: bodySection,
    hardMax: bulletHardMax,
    bulletsOnly: params.selectedItems.length > 0,
  });
  bodySection =
    params.selectedItems.length > 0
      ? sanitizeFlyerBullets(fitted.content, params.merchant)
      : fitted.content.trim();

  const content = bodySection ? `${headerLine}\n\n${bodySection}` : headerLine;

  await writeLog(
    db,
    "success",
    "gemini",
    `已使用 ${model} 生成 Flyer 帖文（${params.merchant} · 勾選 ${params.selectedItems.length} 項商品${
      fitted.condensed ? " · 已自動精簡至 500 字內" : ""
    }）`,
    {
      flyerId: params.flyerId,
      merchant: params.merchant,
      period: params.period,
      includePerPoundNote: Boolean(params.includePerPoundNote),
      selectedItemsCount: params.selectedItems.length,
      condensed: fitted.condensed,
      charLength: content.length,
    }
  );

  return {
    content,
    topicTag: DEFAULT_TOPIC_TAG,
    model,
    thinkingLevel,
    tone: "casual",
    detailLevel: "standard",
    emojiLevel,
    pastPostsUsed: 0,
  };
}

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
  if (!env.GEMINI_API_KEY) {
    return { ok: false, model, thinkingLevel: effectiveLevel, error: "未設定 GEMINI_API_KEY" };
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.GEMINI_API_KEY,
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: "回覆 OK 即可" }] }],
      generationConfig: {
        maxOutputTokens: 256,
        thinkingConfig: {
          thinkingLevel: effectiveLevel.toUpperCase(),
        },
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!resp.ok) {
    const err = (await resp.text()).slice(0, 320);
    return {
      ok: false,
      model,
      thinkingLevel: effectiveLevel,
      error: `HTTP ${resp.status}: ${err}`,
    };
  }
  const data = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
  };
  const reply =
    data.candidates?.[0]?.content?.parts
      ?.filter((p) => !p.thought && p.text)
      .map((p) => p.text)
      .join("")
      .trim() || "OK";
  return { ok: true, model, thinkingLevel: effectiveLevel, reply };
}
