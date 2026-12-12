import {
  GEMINI_MODELS,
  type Channel,
  type FeedItem,
  type PostStyle,
  type ThinkingLevel,
} from "../../shared/types";
import { FREE_TIER_LIMITS } from "../../shared/quota";
import { writeLog } from "../lib/logger";
import { getAllSettings } from "../lib/settings";
import type { WorkerEnv } from "../types";

export interface GeneratedPostResult {
  content: string;
  topicTag: string;
  model: string;
  thinkingLevel: ThinkingLevel;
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

const EMOJI_INSTRUCTIONS: Record<string, string> = {
  none: "不要使用任何 emoji。",
  light: "只使用 1-2 個精準的 emoji 點綴標題或重點。",
  moderate: "適度使用 3-5 個自然貼切的 emoji 提升可讀性。",
  high: "活潑使用豐富 emoji 強化視覺吸引力與優惠感。",
};

function sanitizeTopicTag(raw: string): string {
  return raw
    .replace(/[#&.,!?;:()[\]{}"'`]/g, "")
    .trim()
    .slice(0, 48);
}

export async function generateThreadsPostWithGemini(
  db: D1Database,
  env: WorkerEnv,
  params: {
    item: FeedItem;
    style: PostStyle;
    channel: Channel | null;
    customInstruction?: string;
  }
): Promise<GeneratedPostResult> {
  if (!env.GEMINI_API_KEY) {
    throw new Error("尚未設定 GEMINI_API_KEY，請於 Cloudflare Workers Secrets 或 .dev.vars 中加入。");
  }

  const settings = await getAllSettings(db, env);
  const model = settings.gemini_model || "gemini-4-hydrogen";
  const thinkingLevel = resolveValidThinkingLevel(model, settings.gemini_thinking_level || "low");
  const maxLength = Math.min(
    FREE_TIER_LIMITS.THREADS_POST_MAX_CHARS - 10,
    Math.max(120, params.style.max_length || 450)
  );

  const linkToUse = params.item.affiliate_url || params.item.url;
  const isAffiliate = Boolean(params.item.affiliate_url);

  const systemInstruction = [
    params.style.system_prompt,
    params.channel
      ? `目標分台：【${params.channel.name}】(${params.channel.description})。分台專屬要求：${params.channel.prompt_hint || "符合該分台讀者興趣"}`
      : "",
    `表情符號要求：${EMOJI_INSTRUCTIONS[params.style.emoji_level] ?? EMOJI_INSTRUCTIONS.moderate}`,
    `字數硬性限制：總字元數（包含換行、標點與連結）絕對不可超過 ${maxLength} 字元（Threads 上限為 500 字元）。`,
    params.style.include_link
      ? isAffiliate
        ? `請務必在文末附上此 Amazon 聯盟購買連結，且不可改動連結內容：${linkToUse}`
        : `可在文末附上原文參考連結（保留完整 URL）：${linkToUse}`
      : "不要在正文中附上網址連結。",
    params.style.include_hashtags
      ? "可自然加入 1-2 個精簡相關標籤或透過 topicTag 回傳主要主題標籤（勿堆砌大量 hashtag）。"
      : "不要在正文中加入 #hashtag。",
    "請務必以 JSON 格式回覆，包含欄位：{\"content\": \"帖文正文\", \"topicTag\": \"單一精簡Threads主題標籤(不含#與句號)\"}。",
  ]
    .filter(Boolean)
    .join("\n");

  const userPromptParts = [
    `【資料來源】：${params.item.source_name ?? "新聞/優惠來源"}`,
    `【標題】：${params.item.title}`,
    params.item.price_text ? `【價格與優惠】：${params.item.price_text}` : "",
    params.item.summary ? `【摘要內容】：\n${params.item.summary}` : "",
    `【連結】：${linkToUse}`,
    params.item.published_at ? `【發佈時間】：${params.item.published_at}` : "",
    params.customInstruction?.trim()
      ? `【本次額外補充指示】：${params.customInstruction.trim()}`
      : "",
  ].filter(Boolean);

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
          parts: [{ text: userPromptParts.join("\n") }],
        },
      ],
      generationConfig: {
        temperature: 0.75,
        maxOutputTokens: 2048,
        responseMimeType: "application/json",
        thinkingConfig: {
          thinkingLevel: thinkingLevel.toUpperCase(),
        },
      },
    }),
    signal: AbortSignal.timeout(25_000),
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

  let content = rawText;
  let topicTag = params.channel?.default_topic_tag ?? "";

  try {
    const cleaned = rawText.replace(/^```json\s*/i, "").replace(/\s*```$/i, "").trim();
    const parsed = JSON.parse(cleaned) as { content?: string; topicTag?: string };
    if (parsed.content) {
      content = parsed.content.trim();
    }
    if (parsed.topicTag) {
      topicTag = sanitizeTopicTag(parsed.topicTag);
    }
  } catch {
    // Plain text fallback if JSON wasn't returned cleanly
    content = rawText;
  }

  // Ensure affiliate link is present if style includes link and item is an Amazon deal
  if (params.style.include_link && isAffiliate && !content.includes(linkToUse)) {
    const suffix = `\n🛒 ${linkToUse}`;
    const allowedBody = FREE_TIER_LIMITS.THREADS_POST_MAX_CHARS - suffix.length;
    content = `${content.slice(0, Math.max(50, allowedBody)).trim()}${suffix}`;
  }

  // Hard cap at 500 chars for Threads API compliance
  if (content.length > FREE_TIER_LIMITS.THREADS_POST_MAX_CHARS) {
    content = `${content.slice(0, FREE_TIER_LIMITS.THREADS_POST_MAX_CHARS - 1).trim()}…`;
  }

  await writeLog(
    db,
    "success",
    "gemini",
    `已使用 ${model} (thinking: ${thinkingLevel}) 生成「${params.style.name}」帖文`,
    {
      itemId: params.item.id,
      channel: params.channel?.name ?? null,
      charLength: content.length,
      thinkingLevel,
    }
  );

  return {
    content,
    topicTag: sanitizeTopicTag(topicTag || params.channel?.default_topic_tag || ""),
    model,
    thinkingLevel,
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
