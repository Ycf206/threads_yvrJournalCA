import {
  DEFAULT_TOPIC_TAG,
  GEMINI_MODELS,
  POST_DETAIL_OPTIONS,
  POST_TONE_OPTIONS,
  type AmazonDealOptions,
  type Channel,
  type EmojiLevel,
  type FeedItem,
  type PostDetailLevel,
  type PostTone,
  type ThinkingLevel,
} from "../../shared/types";
import { FREE_TIER_LIMITS } from "../../shared/quota";
import { writeLog } from "../lib/logger";
import { getAllSettings, type SettingsMap } from "../lib/settings";
import type { WorkerEnv } from "../types";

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
  maxBodyLength: number;
  channel: Channel | null;
  pastPosts: string[];
  writingRules?: string[];
  hasCustomInstruction?: boolean;
  hasCurrentDraft?: boolean;
}): string {
  const toneMeta =
    POST_TONE_OPTIONS.find((t) => t.id === params.tone) ?? POST_TONE_OPTIONS[0];
  const detailMeta =
    POST_DETAIL_OPTIONS.find((d) => d.id === (params.detailLevel ?? "standard")) ??
    POST_DETAIL_OPTIONS[1];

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
    params.channel
      ? `【目標分台】：${params.channel.name}（系統會自動於最終帖文起首加上【${params.channel.name}】，請勿自行重複加入【${params.channel.name}】前綴）。`
      : "請勿於開頭自行加入【XX台】前綴。",
    `【表情符號】：${EMOJI_INSTRUCTIONS[params.emojiLevel] ?? EMOJI_INSTRUCTIONS.moderate}`,
    `【字數上限】：正文絕對不可超過 ${params.maxBodyLength} 字元（系統會另外處理分台前綴與原文連結，確保總長 ≤ 500 字元）。`,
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
  item: Pick<FeedItem, "source_name" | "title" | "price_text" | "summary" | "published_at">;
  referenceImageCount?: number;
  currentContent?: string;
  customInstruction?: string;
  articleEnriched?: boolean;
}): string {
  const cleanCurrent = params.currentContent?.trim() ?? "";
  const cleanInstruction = params.customInstruction?.trim() ?? "";
  const refCount = params.referenceImageCount ?? 0;

  const parts = [
    `【資料來源】：${params.item.source_name ?? "新聞/優惠來源"}`,
    params.item.title ? `【標題】：${params.item.title}` : "",
    params.item.price_text ? `【價格與優惠期】：${params.item.price_text}` : "",
    params.item.summary
      ? `${params.articleEnriched ? "【原文完整內容與重點資訊】" : "【摘要與資訊內容】"}：\n${params.item.summary}`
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
  const configuredMax = Math.min(
    FREE_TIER_LIMITS.THREADS_POST_MAX_CHARS - 10,
    Math.max(120, settings.gemini_default_max_length || 450)
  );
  const maxBodyLength = Math.max(100, configuredMax - prefixReserve - urlReserve);

  const pastPosts = settings.gemini_use_past_posts
    ? await loadPastThreadsSamples(db, params.channel, settings.gemini_past_posts_limit)
    : [];

  const cleanCustomInstruction = params.customInstruction?.trim() ?? "";
  const cleanCurrentContent = params.currentContent?.trim() ?? "";

  const systemInstruction = buildGeminiSystemInstruction({
    tone,
    detailLevel,
    emojiLevel,
    maxBodyLength,
    channel: params.channel,
    pastPosts,
    writingRules: settings.gemini_writing_rules,
    hasCustomInstruction: Boolean(cleanCustomInstruction),
    hasCurrentDraft: Boolean(cleanCurrentContent),
  });

  const refImages = (params.referenceImages ?? []).slice(0, 4);
  const userPromptText = buildThreadsUserPrompt({
    item: params.item,
    referenceImageCount: refImages.length,
    currentContent: cleanCurrentContent || undefined,
    customInstruction: cleanCustomInstruction || undefined,
    articleEnriched: params.articleEnriched,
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

  let content = extractGeminiPostText(rawText);

  content = content.replace(/^【[^】]{1,16}】\s*/, "").trim();
  if (content.length > maxBodyLength + 30) {
    content = `${content.slice(0, Math.max(80, maxBodyLength)).trim()}…`;
  }

  await writeLog(
    db,
    "success",
    "gemini",
    `已使用 ${model} (${tone}/${detailLevel}) 生成帖文（${params.articleEnriched ? "含原文全文 · " : ""}打包參考 ${pastPosts.length} 篇過往帖文${
      refImages.length > 0 ? `＋${refImages.length} 張參考圖` : ""
    }）`,
    {
      itemId: params.item.id,
      channel: params.channel?.name ?? null,
      tone,
      detailLevel,
      articleEnriched: Boolean(params.articleEnriched),
      hasCurrentDraft: Boolean(cleanCurrentContent),
      hasCustomInstruction: Boolean(cleanCustomInstruction),
      pastPostsUsed: pastPosts.length,
      referenceImagesCount: refImages.length,
      samplePreviews: pastPosts.slice(0, 3).map((s) => s.slice(0, 40)),
      writingRulesCount: settings.gemini_writing_rules.length,
      charLength: content.length,
    }
  );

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
  lines.push(
    params.channel
      ? `【目標分台】：${params.channel.name}（系統會自動於最終帖文起首加上【${params.channel.name}】，請勿自行重複加入【${params.channel.name}】前綴）。`
      : "請勿於開頭自行加入【XX台】前綴。",
    `【表情符號】：${EMOJI_INSTRUCTIONS[effectiveEmoji] ?? EMOJI_INSTRUCTIONS.moderate}`,
    `【字數上限】：正文絕對不可超過 ${params.maxBodyLength} 字元（系統會另外處理分台前綴與文末「Paid link: 網址」，確保總長 ≤ 500 字元）。`,
    "【價格與優惠標示】：請保留並清楚呈現商品原有的原價、現價及優惠百分比；若下方另有提供【額外優惠選項】（例如結帳優惠碼或頁面優惠券），務必一併清楚寫出優惠碼、額外折扣或優惠券節省金額與使用方式，切勿遺漏。",
    "【連結與標籤】：請勿在正文中自行附上任何網址連結或「Paid link:」字樣（系統會自動於文末加上「Paid link: <網址>」），亦勿堆砌 #hashtag。"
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
  const configuredMax = Math.min(
    FREE_TIER_LIMITS.THREADS_POST_MAX_CHARS - 10,
    Math.max(120, settings.gemini_default_max_length || 450)
  );
  const maxBodyLength = Math.max(100, configuredMax - prefixReserve - linkReserve);

  const systemInstruction = buildAmazonGeminiSystemInstruction({
    styleReference: params.styleReference,
    maxBodyLength,
    channel: params.channel,
    emojiLevel,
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

  if (content.length > maxBodyLength + 30) {
    content = `${content.slice(0, Math.max(80, maxBodyLength)).trim()}…`;
  }

  await writeLog(
    db,
    "success",
    "amazon",
    `已使用 ${model} 生成 Amazon 帖文（套用自訂風格參考）`,
    {
      channel: params.channel?.name ?? null,
      hasStyleReference: Boolean(params.styleReference.trim()),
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
