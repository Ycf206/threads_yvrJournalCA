import type { WorkerEnv } from "../types";

export const MAX_THREADS_IMAGE_BYTES = 8 * 1024 * 1024; // Meta Threads API limit: 8 MB
export const R2_UPLOAD_PREFIX = "threads-uploads/";

export interface AllowedImageInfo {
  mime: "image/jpeg" | "image/png";
  ext: "jpg" | "png";
}

/**
 * Validates and normalizes R2_PUBLIC_BASE_URL (must be HTTPS, strips trailing slashes).
 */
export function normalizeR2PublicBaseUrl(raw?: string | null): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/**
 * Validates image binary header magic bytes to ensure only Threads-compatible JPEG or PNG is stored.
 */
export function detectAllowedImageType(bytes: Uint8Array): AllowedImageInfo | null {
  if (bytes.byteLength < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }

  return null;
}

export function isSafeManagedUploadKey(key: string): boolean {
  if (!key.startsWith(R2_UPLOAD_PREFIX)) return false;
  if (key.includes("..") || key.includes("\\")) return false;
  return /^[a-zA-Z0-9/_.-]+$/.test(key) && key.length > R2_UPLOAD_PREFIX.length && key.length <= 200;
}

/**
 * If `imageUrl` points to a temporary object managed by our R2 public base URL under `threads-uploads/`,
 * returns its exact R2 object key; otherwise returns null.
 */
export function extractManagedR2KeyFromUrl(
  imageUrl: string | null | undefined,
  publicBaseUrl?: string | null
): string | null {
  const normalizedBase = normalizeR2PublicBaseUrl(publicBaseUrl);
  const trimmedUrl = (imageUrl ?? "").trim();
  if (!normalizedBase || !trimmedUrl) return null;

  try {
    const base = new URL(normalizedBase);
    const target = new URL(trimmedUrl);
    if (target.origin !== base.origin) return null;

    const basePath = base.pathname.replace(/\/+$/, "");
    const expectedPrefix = `${basePath}/${R2_UPLOAD_PREFIX}`;
    if (!target.pathname.startsWith(expectedPrefix)) return null;

    const rawKey = decodeURIComponent(target.pathname.slice(basePath.length + 1));
    return isSafeManagedUploadKey(rawKey) ? rawKey : null;
  } catch {
    return null;
  }
}

export async function uploadTempThreadsImage(
  env: WorkerEnv,
  file: { arrayBuffer: () => Promise<ArrayBuffer>; size?: number }
): Promise<{
  key: string;
  url: string;
  contentType: "image/jpeg" | "image/png";
  sizeBytes: number;
}> {
  if (!env.UPLOADS_BUCKET) {
    throw new Error("尚未綁定 Cloudflare R2 儲存桶（UPLOADS_BUCKET），無法上傳圖片。");
  }

  const publicBaseUrl = normalizeR2PublicBaseUrl(env.R2_PUBLIC_BASE_URL);
  if (!publicBaseUrl) {
    throw new Error(
      "尚未設定有效的 R2_PUBLIC_BASE_URL（須為 https:// 開頭的公開 r2.dev 或自訂網域網址）。"
    );
  }

  if (typeof file.size === "number" && file.size > MAX_THREADS_IMAGE_BYTES) {
    throw new Error("圖片大小不可超過 8 MB（Threads API 限制）。");
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (bytes.byteLength === 0) {
    throw new Error("上傳的圖片檔案為空。");
  }
  if (bytes.byteLength > MAX_THREADS_IMAGE_BYTES) {
    throw new Error("圖片大小不可超過 8 MB（Threads API 限制）。");
  }

  const detected = detectAllowedImageType(bytes);
  if (!detected) {
    throw new Error("僅支援 JPEG 或 PNG 格式圖片（Threads API 限制）。");
  }

  const key = `${R2_UPLOAD_PREFIX}${Date.now()}_${crypto.randomUUID()}.${detected.ext}`;
  await env.UPLOADS_BUCKET.put(key, bytes, {
    httpMetadata: {
      contentType: detected.mime,
      cacheControl: "public, max-age=86400",
    },
    customMetadata: {
      source: "threads-composer",
      uploadedAt: new Date().toISOString(),
    },
  });

  return {
    key,
    url: `${publicBaseUrl}/${key}`,
    contentType: detected.mime,
    sizeBytes: bytes.byteLength,
  };
}

export async function deleteManagedR2Image(env: WorkerEnv, key: string): Promise<boolean> {
  if (!env.UPLOADS_BUCKET || !isSafeManagedUploadKey(key)) return false;
  await env.UPLOADS_BUCKET.delete(key);
  return true;
}

const MAX_GEMINI_REF_IMAGE_BYTES = 5 * 1024 * 1024; // Keep multimodal payload fast & lean

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x2000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Reads a managed temporary image directly from Cloudflare R2 and encodes it as base64
 * for Gemini multimodal generation (avoids extra HTTP subrequests).
 */
export async function readManagedR2ImageAsBase64(
  env: WorkerEnv,
  key: string
): Promise<{
  key: string;
  mimeType: "image/jpeg" | "image/png";
  base64Data: string;
  sizeBytes: number;
} | null> {
  if (!env.UPLOADS_BUCKET || !isSafeManagedUploadKey(key)) return null;
  const obj = await env.UPLOADS_BUCKET.get(key);
  if (!obj) return null;

  const buffer = await obj.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_GEMINI_REF_IMAGE_BYTES) {
    return null;
  }

  const detected = detectAllowedImageType(bytes);
  if (!detected) return null;

  return {
    key,
    mimeType: detected.mime,
    base64Data: uint8ArrayToBase64(bytes),
    sizeBytes: bytes.byteLength,
  };
}

/**
 * Deletes any abandoned temporary composer uploads in R2 older than `maxAgeHours` (default 24h).
 * Runs in daily Cron maintenance as a fallback alongside R2 lifecycle rules.
 */
export async function pruneOrphanedR2Uploads(
  bucket: R2Bucket | undefined,
  maxAgeHours = 24,
  protectedKeys?: ReadonlySet<string>
): Promise<number> {
  if (!bucket) return 0;
  const cutoffMs = Date.now() - Math.max(1, maxAgeHours) * 60 * 60 * 1000;
  let cursor: string | undefined;
  let totalDeleted = 0;

  for (let page = 0; page < 3; page++) {
    const listed = await bucket.list({ prefix: R2_UPLOAD_PREFIX, limit: 200, cursor });
    const staleKeys = listed.objects
      .filter(
        (obj) =>
          isSafeManagedUploadKey(obj.key) &&
          obj.uploaded.getTime() < cutoffMs &&
          !(protectedKeys && protectedKeys.has(obj.key))
      )
      .map((obj) => obj.key);

    if (staleKeys.length > 0) {
      await bucket.delete(staleKeys);
      totalDeleted += staleKeys.length;
    }

    if (!listed.truncated) break;
    cursor = listed.cursor;
  }

  return totalDeleted;
}
