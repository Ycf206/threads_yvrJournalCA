const MAX_THREADS_BYTES = 8 * 1024 * 1024;
const DIRECT_PASSTHROUGH_BYTES = 2.5 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 2048;

export const MAX_THREADS_CAROUSEL_IMAGES = 20;

export interface ComposerImageItem {
  id: string;
  url: string;
  r2Key: string | null;
  sizeKb: number | null;
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("無法讀取此圖片檔案，請改用常見的 JPG、PNG 或 WebP 圖片"));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("圖片壓縮轉換失敗"));
      },
      "image/jpeg",
      quality
    );
  });
}

/**
 * Prepares a browser File for Threads API (<= 2048px, JPEG/PNG, <= 8 MB).
 */
export async function prepareImageForThreads(
  file: File
): Promise<{ blob: Blob; filename: string }> {
  const isJpegOrPng = file.type === "image/jpeg" || file.type === "image/png";
  const img = await loadImageElement(file);
  const { naturalWidth: w, naturalHeight: h } = img;

  if (
    isJpegOrPng &&
    file.size <= DIRECT_PASSTHROUGH_BYTES &&
    w <= MAX_IMAGE_DIMENSION &&
    h <= MAX_IMAGE_DIMENSION
  ) {
    return {
      blob: file,
      filename: file.name || (file.type === "image/png" ? "image.png" : "image.jpg"),
    };
  }

  const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(w, h, 1));
  const targetW = Math.max(1, Math.round(w * scale));
  const targetH = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("瀏覽器不支援圖片畫布壓縮");
  }

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let blob = await canvasToBlob(canvas, 0.88);
  if (blob.size > MAX_THREADS_BYTES) {
    blob = await canvasToBlob(canvas, 0.76);
  }
  if (blob.size > MAX_THREADS_BYTES) {
    throw new Error("圖片壓縮後仍超過 Threads 8 MB 上限，請改用較小尺寸的圖片");
  }

  const baseName = (file.name || "upload").replace(/\.[^.]+$/, "");
  return { blob, filename: `${baseName}.jpg` };
}
