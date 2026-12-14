import type { LinkPreviewData } from "../../shared/types";
import { decodeHtmlEntities } from "./crawler";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MAX_PREVIEW_HTML_BYTES = 96 * 1024; // 96 KB is plenty for <head> Open Graph tags

function trimTrailingUrlPunctuation(raw: string): string {
  let cleaned = raw.replace(/[.,!?;:'"\]]+$/, "");
  while (cleaned.endsWith(")")) {
    const opens = (cleaned.match(/\(/g) ?? []).length;
    const closes = (cleaned.match(/\)/g) ?? []).length;
    if (closes > opens) {
      cleaned = cleaned.slice(0, -1);
    } else {
      break;
    }
  }
  return cleaned;
}

/**
 * Extracts the first HTTP(S) URL from post text, trimming trailing CJK/Latin punctuation.
 */
export function extractFirstHttpUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]\u3000-\u9fff\uff00-\uffef]+/i);
  if (!match?.[0]) return null;
  const cleaned = trimTrailingUrlPunctuation(match[0]);
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Guards against SSRF by blocking localhost, private IP ranges, and non-HTTP(S) schemes.
 */
export function isSafePublicPreviewUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.includes(":") // Block raw IPv6 literals (loopback/ULA/link-local)
  ) {
    return false;
  }

  // Block raw IPv4 private / loopback / link-local / CGNAT / unspecified ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return false;
    }
  }

  return host.includes(".");
}

function resolveMaybeRelative(raw: string | null | undefined, baseUrl: string): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  try {
    const u = new URL(decodeHtmlEntities(trimmed), baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

function getMetaTagContent(html: string, keys: string[]): string | null {
  const normalizedKeys = keys.map((k) => k.toLowerCase());
  const keySet = new Set(normalizedKeys);
  const found = new Map<string, string>();
  const metaRegex = /<meta\b([^>]+)>/gi;
  let match: RegExpExecArray | null;

  while ((match = metaRegex.exec(html)) !== null) {
    const attrs = match[1];
    const nameMatch = attrs.match(/(?:property|name)=(?:"([^"]+)"|'([^']+)')/i);
    const rawKey = (nameMatch?.[1] ?? nameMatch?.[2] ?? "").trim().toLowerCase();
    if (!rawKey || !keySet.has(rawKey) || found.has(rawKey)) continue;

    const contentMatch = attrs.match(/content=(?:"([^"]+)"|'([^']+)')/i);
    const rawVal = (contentMatch?.[1] ?? contentMatch?.[2] ?? "").trim();
    if (rawVal) {
      found.set(rawKey, decodeHtmlEntities(rawVal).replace(/\s+/g, " ").trim());
    }
  }

  for (const key of normalizedKeys) {
    const val = found.get(key);
    if (val) return val;
  }
  return null;
}

function getFaviconUrl(html: string, finalUrl: string): string | null {
  const linkRegex = /<link\b([^>]+)>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(html)) !== null) {
    const attrs = match[1];
    const relMatch = attrs.match(/rel=(?:"([^"]+)"|'([^']+)')/i);
    const relVal = relMatch?.[1] ?? relMatch?.[2] ?? "";
    if (!relVal || !/\b(?:icon|shortcut icon|apple-touch-icon)\b/i.test(relVal)) {
      continue;
    }
    const hrefMatch = attrs.match(/href=(?:"([^"]+)"|'([^']+)')/i);
    const resolved = resolveMaybeRelative(hrefMatch?.[1] ?? hrefMatch?.[2], finalUrl);
    if (resolved) return resolved;
  }

  try {
    return `${new URL(finalUrl).origin}/favicon.ico`;
  } catch {
    return null;
  }
}

export function parseLinkPreviewHtml(html: string, finalUrl: string): LinkPreviewData {
  const parsed = new URL(finalUrl);
  const domain = parsed.hostname.replace(/^www\./i, "");

  const headSlice = html.match(/<head\b[\s\S]*?<\/head>/i)?.[0] ?? html;

  const rawTitle =
    getMetaTagContent(headSlice, ["og:title", "twitter:title"]) ??
    (() => {
      const m = headSlice.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      return m?.[1] ? decodeHtmlEntities(m[1]).replace(/\s+/g, " ").trim() : null;
    })();

  const description = getMetaTagContent(headSlice, [
    "og:description",
    "twitter:description",
    "description",
  ]);

  const rawImage = getMetaTagContent(headSlice, [
    "og:image:secure_url",
    "og:image",
    "og:image:url",
    "twitter:image",
    "twitter:image:src",
  ]);
  const imageUrl = resolveMaybeRelative(rawImage, finalUrl);
  const siteName = getMetaTagContent(headSlice, ["og:site_name"]) || domain;
  const faviconUrl = getFaviconUrl(headSlice, finalUrl);

  return {
    url: finalUrl,
    domain,
    title: (rawTitle || domain).slice(0, 220),
    description: description ? description.slice(0, 300) : null,
    imageUrl,
    siteName: siteName.slice(0, 80),
    faviconUrl,
  };
}

async function readBoundedHtml(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (value.byteLength <= remaining) {
        chunks.push(value);
        total += value.byteLength;
      } else {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(combined);
}

export async function fetchLinkPreview(rawUrl: string): Promise<LinkPreviewData> {
  if (!isSafePublicPreviewUrl(rawUrl)) {
    throw new Error("不支援預覽此網址");
  }

  const fallbackParsed = new URL(rawUrl.trim());
  const fallbackDomain = fallbackParsed.hostname.replace(/^www\./i, "");

  try {
    const resp = await fetch(fallbackParsed.toString(), {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-CA,en;q=0.9,zh-TW;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(8_000),
    });

    const finalUrl = resp.url && isSafePublicPreviewUrl(resp.url) ? resp.url : fallbackParsed.toString();
    const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();

    if (!resp.ok || (!contentType.includes("text/html") && !contentType.includes("xhtml"))) {
      return {
        url: finalUrl,
        domain: new URL(finalUrl).hostname.replace(/^www\./i, ""),
        title: new URL(finalUrl).hostname.replace(/^www\./i, ""),
        description: null,
        imageUrl: null,
        siteName: new URL(finalUrl).hostname.replace(/^www\./i, ""),
        faviconUrl: `${new URL(finalUrl).origin}/favicon.ico`,
      };
    }

    const html = await readBoundedHtml(resp, MAX_PREVIEW_HTML_BYTES);
    return parseLinkPreviewHtml(html, finalUrl);
  } catch {
    return {
      url: fallbackParsed.toString(),
      domain: fallbackDomain,
      title: fallbackDomain,
      description: null,
      imageUrl: null,
      siteName: fallbackDomain,
      faviconUrl: `${fallbackParsed.origin}/favicon.ico`,
    };
  }
}
