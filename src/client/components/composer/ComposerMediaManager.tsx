import { useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { MAX_THREADS_CAROUSEL_IMAGES, type ComposerImageItem } from "../../imageUpload";

interface ComposerMediaManagerProps {
  images: ComposerImageItem[];
  uploadingImage: boolean;
  uploadingCount: number;
  r2UploadsConfigured: boolean;
  onSelectFiles: (files: FileList | File[] | null | undefined) => void | Promise<void>;
  onAddImageUrl?: (url: string) => boolean;
  onRemoveImage: (id: string) => void;
  onMoveImage: (index: number, delta: -1 | 1) => void;
  onClearAllImages: () => void;
  suggestedImageUrl?: string | null;
  onAddSuggestedImage?: () => void;
  /** "full" shows dropzone + thumbnails + URL input; "compactStrip" shows only attached thumbnails strip */
  variant?: "full" | "compactStrip";
}

export function ComposerMediaManager({
  images,
  uploadingImage,
  uploadingCount,
  r2UploadsConfigured,
  onSelectFiles,
  onAddImageUrl,
  onRemoveImage,
  onMoveImage,
  onClearAllImages,
  suggestedImageUrl,
  onAddSuggestedImage,
  variant = "full",
}: ComposerMediaManagerProps) {
  const [dragActive, setDragActive] = useState(false);
  const [imageUrlInput, setImageUrlInput] = useState("");
  const [suggestedThumbFailed, setSuggestedThumbFailed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const showSuggestedCard = Boolean(
    suggestedImageUrl &&
      onAddSuggestedImage &&
      images.length < MAX_THREADS_CAROUSEL_IMAGES &&
      !images.some((img) => img.url === suggestedImageUrl)
  );

  if (variant === "compactStrip") {
    if (images.length === 0) return null;
    return (
      <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 text-[11px] font-medium text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>
              已附帶 {images.length} 張圖片
              {images.length >= 2 ? "（多圖輪播）" : ""}
            </span>
          </div>
          <button
            type="button"
            onClick={onClearAllImages}
            title="清除全部圖片"
            aria-label="清除全部圖片"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-0.5">
          {images.map((img, idx) => (
            <div
              key={img.id}
              className="group relative h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-white"
            >
              <img src={img.url} alt={`圖片 ${idx + 1}`} className="h-full w-full object-cover" />
              <span className="absolute left-1 top-1 rounded bg-slate-900/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                {idx + 1}
              </span>
              <button
                type="button"
                onClick={() => onRemoveImage(img.id)}
                title="移除此圖片"
                aria-label={`移除第 ${idx + 1} 張圖片`}
                className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/75 text-white hover:bg-rose-600"
              >
                <X className="h-3 w-3" />
              </button>
              {images.length > 1 && (
                <div className="absolute inset-x-1 bottom-1 flex items-center justify-between">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => onMoveImage(idx, -1)}
                    title="向左移動"
                    className="inline-flex h-5 w-5 items-center justify-center rounded bg-slate-900/70 text-white hover:bg-slate-900 disabled:opacity-30"
                  >
                    <ChevronLeft className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === images.length - 1}
                    onClick={() => onMoveImage(idx, 1)}
                    title="向右移動"
                    className="inline-flex h-5 w-5 items-center justify-center rounded bg-slate-900/70 text-white hover:bg-slate-900 disabled:opacity-30"
                  >
                    <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
      {showSuggestedCard && suggestedImageUrl && onAddSuggestedImage && (
        <div className="flex items-center justify-between gap-2.5 rounded-xl border border-emerald-200/80 bg-emerald-50/60 px-2.5 py-2">
          <div className="flex min-w-0 items-center gap-2.5">
            {!suggestedThumbFailed && (
              <img
                src={suggestedImageUrl}
                alt="來源預設圖片"
                onError={() => setSuggestedThumbFailed(true)}
                className="h-10 w-10 shrink-0 rounded-lg border border-slate-200 bg-white object-cover"
              />
            )}
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-slate-800">來源預設圖片</p>
              <p className="truncate text-[11px] text-slate-500">已保留原文封面圖，需要時可一鍵加入</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onAddSuggestedImage}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-800 active:scale-95"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>加入預設圖</span>
          </button>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void onSelectFiles(e.target.files);
          e.target.value = "";
        }}
      />

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          void onSelectFiles(e.dataTransfer.files);
        }}
        className={`flex items-center justify-between gap-2.5 rounded-xl border border-dashed px-3 py-2.5 transition ${
          dragActive ? "border-indigo-500 bg-indigo-50" : "border-slate-300 bg-white"
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-slate-600">
          {uploadingImage ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600" />
          ) : (
            <Upload className="h-4 w-4 shrink-0 text-slate-500" />
          )}
          <span className="min-w-0 break-words sm:truncate">
            {uploadingImage
              ? `壓縮並上傳中（尚餘 ${uploadingCount} 張）...`
              : r2UploadsConfigured
                ? `選擇、拖放或貼上多張圖片（${images.length}/${MAX_THREADS_CAROUSEL_IMAGES}）`
                : "尚未設定 R2_PUBLIC_BASE_URL，暫僅支援貼上網址"}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={
              uploadingImage ||
              !r2UploadsConfigured ||
              images.length >= MAX_THREADS_CAROUSEL_IMAGES
            }
            onClick={() => fileInputRef.current?.click()}
            title="新增圖片"
            aria-label="新增圖片"
            className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40"
          >
            <Upload className="h-3.5 w-3.5" />
          </button>
          {images.length > 0 && (
            <button
              type="button"
              onClick={onClearAllImages}
              title="清除全部圖片"
              aria-label="清除全部圖片"
              className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-rose-50 hover:text-rose-600"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {images.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              已加入 {images.length} 張圖片
              {images.length >= 2 ? "（將以多圖輪播發佈）" : ""}
              {images.some((i) => i.r2Key) ? " · R2 暫存圖發佈後自動清除" : ""}
            </span>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {images.map((img, idx) => (
              <div
                key={img.id}
                className="group relative h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-white"
              >
                <img src={img.url} alt={`圖片 ${idx + 1}`} className="h-full w-full object-cover" />
                <span className="absolute left-1 top-1 rounded bg-slate-900/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                  {idx + 1}
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveImage(img.id)}
                  title="移除此圖片"
                  aria-label={`移除第 ${idx + 1} 張圖片`}
                  className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/75 text-white hover:bg-rose-600"
                >
                  <X className="h-3 w-3" />
                </button>
                {images.length > 1 && (
                  <div className="absolute inset-x-1 bottom-1 flex items-center justify-between">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => onMoveImage(idx, -1)}
                      title="向左移動"
                      className="inline-flex h-5 w-5 items-center justify-center rounded bg-slate-900/70 text-white hover:bg-slate-900 disabled:opacity-30"
                    >
                      <ChevronLeft className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === images.length - 1}
                      onClick={() => onMoveImage(idx, 1)}
                      title="向右移動"
                      className="inline-flex h-5 w-5 items-center justify-center rounded bg-slate-900/70 text-white hover:bg-slate-900 disabled:opacity-30"
                    >
                      <ChevronRight className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {onAddImageUrl && (
        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-500">
            或加入公開圖片網址 (HTTPS)
          </label>
          <div className="flex items-center gap-1.5">
            <input
              type="url"
              value={imageUrlInput}
              onChange={(e) => setImageUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (onAddImageUrl(imageUrlInput)) setImageUrlInput("");
                }
              }}
              placeholder="https://..."
              className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-base sm:text-xs focus:border-slate-900 focus:outline-none"
            />
            <button
              type="button"
              disabled={!imageUrlInput.trim() || images.length >= MAX_THREADS_CAROUSEL_IMAGES}
              onClick={() => {
                if (onAddImageUrl(imageUrlInput)) setImageUrlInput("");
              }}
              title="加入圖片網址"
              aria-label="加入圖片網址"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
