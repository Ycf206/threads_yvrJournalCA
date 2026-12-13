import { useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Image as ImageIcon,
  Link2,
  Loader2,
  Send,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  POST_TONE_OPTIONS,
  PRESET_TOPIC_TAGS,
  type Channel,
  type PostComposeDraft,
  type PostTone,
} from "../../shared/types";
import { api } from "../api";
import { buildPreviewContent } from "../utils";

const MAX_THREADS_BYTES = 8 * 1024 * 1024;
const DIRECT_PASSTHROUGH_BYTES = 2.5 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 2048;

interface PostEditorModalProps {
  draft: PostComposeDraft | null; // null = compose manual new Threads post
  channels: Channel[];
  defaultTone: PostTone;
  username: string | null;
  r2UploadsConfigured: boolean;
  onClose: () => void;
  onPublished: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

/**
 * Loads an image file into an HTMLImageElement so we can inspect dimensions
 * and convert/compress into a Threads-compatible JPEG (<= 2048px, <= 8 MB).
 */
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

async function prepareImageForThreads(file: File): Promise<{ blob: Blob; filename: string }> {
  const isJpegOrPng = file.type === "image/jpeg" || file.type === "image/png";
  const img = await loadImageElement(file);
  const { naturalWidth: w, naturalHeight: h } = img;

  // Keep original untouched if already JPEG/PNG, modest size, and within 2048px
  if (
    isJpegOrPng &&
    file.size <= DIRECT_PASSTHROUGH_BYTES &&
    w <= MAX_IMAGE_DIMENSION &&
    h <= MAX_IMAGE_DIMENSION
  ) {
    return { blob: file, filename: file.name || (file.type === "image/png" ? "image.png" : "image.jpg") };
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

  // White background avoids black transparency edges when converting PNG/WebP -> JPEG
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

export function PostEditorModal({
  draft,
  channels,
  defaultTone,
  username,
  r2UploadsConfigured,
  onClose,
  onPublished,
  notify,
}: PostEditorModalProps) {
  const [content, setContent] = useState(draft?.content ?? "");
  const [channelId, setChannelId] = useState<string>(draft?.channel_id ?? channels[0]?.id ?? "");
  const [tone, setTone] = useState<PostTone>(draft?.tone ?? defaultTone);
  const [topicTag, setTopicTag] = useState(draft?.topic_tag || DEFAULT_TOPIC_TAG);
  const [topicMenuOpen, setTopicMenuOpen] = useState(false);
  const [mediaType, setMediaType] = useState<"TEXT" | "IMAGE">(draft?.media_type ?? "TEXT");
  const [imageUrl, setImageUrl] = useState(draft?.image_url ?? "");
  const [uploadedR2Key, setUploadedR2Key] = useState<string | null>(null);
  const [uploadedSizeKb, setUploadedSizeKb] = useState<number | null>(null);
  const [sourceUrl] = useState(draft?.source_url ?? "");
  const [includeSourceUrl, setIncludeSourceUrl] = useState<boolean>(
    draft?.include_source_url ?? false
  );
  const [customInstruction, setCustomInstruction] = useState("");
  const [imgDimensions, setImgDimensions] = useState<{ w: number; h: number } | null>(null);
  const [imgLoadFailed, setImgLoadFailed] = useState(false);

  const [uploadingImage, setUploadingImage] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedChannel = channels.find((c) => c.id === channelId) ?? null;

  // Live preview automatically prepends 【XX台】 and optionally appends source URL at the end
  const finalPreviewText = buildPreviewContent({
    body: content,
    channelName: selectedChannel?.name ?? null,
    includeSourceUrl,
    sourceUrl: sourceUrl || null,
  });

  const charCount = finalPreviewText.length;
  const isOverLimit = charCount > 500;

  function cleanupTempUploadKey(key: string | null) {
    if (!key) return;
    void api.deleteUploadedImage({ key }).catch(() => undefined);
  }

  function handleCloseModal() {
    // Delete abandoned temporary R2 image if user closes modal without publishing
    cleanupTempUploadKey(uploadedR2Key);
    onClose();
  }

  async function handleImageFileSelected(file: File | null | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      notify("error", "請選擇圖片檔案（JPG、PNG、WebP 等）");
      return;
    }
    if (!r2UploadsConfigured) {
      notify("error", "尚未偵測到 R2_PUBLIC_BASE_URL，請確認 GitHub Secret 已同步部署");
      return;
    }

    setUploadingImage(true);
    try {
      const { blob, filename } = await prepareImageForThreads(file);
      const uploaded = await api.uploadImage(blob, filename);

      // Clean up any previously uploaded temp image from this composer session
      if (uploadedR2Key && uploadedR2Key !== uploaded.key) {
        cleanupTempUploadKey(uploadedR2Key);
      }

      setMediaType("IMAGE");
      setImageUrl(uploaded.url);
      setUploadedR2Key(uploaded.key);
      setUploadedSizeKb(Math.max(1, Math.round(uploaded.sizeBytes / 1024)));
      setImgDimensions(null);
      setImgLoadFailed(false);
      notify("success", `圖片已上傳至 R2（${Math.max(1, Math.round(uploaded.sizeBytes / 1024))} KB）`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "圖片上傳失敗");
    } finally {
      setUploadingImage(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  function handleClearImage() {
    if (uploadedR2Key) {
      cleanupTempUploadKey(uploadedR2Key);
      setUploadedR2Key(null);
      setUploadedSizeKb(null);
    }
    setImageUrl("");
    setImgDimensions(null);
    setImgLoadFailed(false);
  }

  function handlePaste(e: React.ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const pastedFile = item.getAsFile();
        if (pastedFile) {
          e.preventDefault();
          void handleImageFileSelected(pastedFile);
          return;
        }
      }
    }
  }

  async function handleRegenerate() {
    if (!draft?.feed_item_id) return;
    setRegenerating(true);
    try {
      const res = await api.generatePostFromFeed(draft.feed_item_id, {
        channelId: channelId || null,
        tone,
        includeSourceUrl,
        customInstruction: customInstruction.trim() || undefined,
      });
      setContent(res.draft.content);
      notify("success", "已以 Gemini 重新生成");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setRegenerating(false);
    }
  }

  async function handlePublish() {
    if (!content.trim()) {
      notify("error", "請輸入帖文內容");
      return;
    }
    if (isOverLimit) {
      notify("error", `最終帖文長度 ${charCount} 字元，不可超過 500 字元`);
      return;
    }

    setPublishing(true);
    try {
      const finalMediaType = mediaType === "IMAGE" && imageUrl.trim() ? "IMAGE" : "TEXT";
      await api.publishDirectPost({
        content,
        channel_id: channelId || null,
        feed_item_id: draft?.feed_item_id ?? null,
        media_type: finalMediaType,
        image_url: finalMediaType === "IMAGE" ? imageUrl.trim() || null : null,
        topic_tag: topicTag.trim() || DEFAULT_TOPIC_TAG,
        source_url: sourceUrl || null,
        include_source_url: includeSourceUrl,
      });
      // If user uploaded a temp R2 image but switched back to TEXT before publishing, clean it up
      if (uploadedR2Key && finalMediaType !== "IMAGE") {
        cleanupTempUploadKey(uploadedR2Key);
      }
      setUploadedR2Key(null);
      notify("success", "已發佈至 Threads！");
      onPublished();
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "發佈至 Threads 失敗");
    } finally {
      setPublishing(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-2 sm:p-6"
      onPaste={handlePaste}
    >
      <div className="flex max-h-[95vh] sm:max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-4 sm:px-5 py-3">
          <h2 className="text-base font-semibold text-slate-900">
            {draft?.feed_item_id ? "編輯並發佈 Threads 帖文" : "撰寫 Threads 帖文"}
          </h2>
          <button
            type="button"
            onClick={handleCloseModal}
            title="關閉"
            aria-label="關閉"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 grid-cols-1 gap-4 sm:gap-5 overflow-y-auto p-4 sm:p-5 lg:grid-cols-12">
          {/* Left: Editor */}
          <div className="space-y-3.5 lg:col-span-7">
            {draft?.feed_title && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                <span className="truncate font-medium text-slate-800">{draft.feed_title}</span>
                {sourceUrl && (
                  <a
                    href={sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    title="開啟原文連結"
                    className="shrink-0 text-indigo-600 hover:text-indigo-800"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">分台</label>
                <select
                  value={channelId}
                  onChange={(e) => setChannelId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:border-slate-900 focus:outline-none"
                >
                  <option value="">不指定分台</option>
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">語氣</label>
                <select
                  value={tone}
                  onChange={(e) => setTone(e.target.value as PostTone)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:border-slate-900 focus:outline-none"
                >
                  {POST_TONE_OPTIONS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Extra instruction bar for Gemini regeneration */}
            {draft?.feed_item_id && (
              <div className="flex items-center gap-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-2.5">
                <input
                  type="text"
                  value={customInstruction}
                  onChange={(e) => setCustomInstruction(e.target.value)}
                  placeholder="額外指令"
                  className="min-w-0 flex-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={regenerating}
                  onClick={() => void handleRegenerate()}
                  title="重新生成"
                  aria-label="重新生成"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {regenerating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            )}

            {/* Main Body Textarea */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-medium text-slate-600">帖文內容</label>
                <span
                  className={`text-xs font-mono ${
                    isOverLimit
                      ? "font-semibold text-rose-600"
                      : charCount > 450
                        ? "text-amber-600"
                        : "text-slate-400"
                  }`}
                >
                  {charCount} / 500
                </span>
              </div>
              <textarea
                rows={7}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="輸入或由 Gemini 生成 Threads 帖文內容（亦可直接貼上截圖）..."
                className={`w-full rounded-xl border px-3.5 py-2.5 text-sm leading-relaxed focus:outline-none ${
                  isOverLimit
                    ? "border-rose-400 focus:border-rose-600"
                    : "border-slate-300 focus:border-slate-900"
                }`}
              />
            </div>

            {/* Source URL append toggle */}
            {sourceUrl && (
              <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 cursor-pointer select-none min-w-0">
                <input
                  type="checkbox"
                  checked={includeSourceUrl}
                  onChange={(e) => setIncludeSourceUrl(e.target.checked)}
                  className="rounded border-slate-300 text-slate-900 shrink-0"
                />
                <Link2 className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                <span className="font-medium shrink-0">於帖文最後附上原文連結</span>
                <span className="ml-auto hidden sm:inline max-w-[200px] truncate font-mono text-[11px] text-slate-400">
                  {sourceUrl}
                </span>
              </label>
            )}

            {/* Topic Tag & Media Type */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="relative">
                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-600">
                  <Tag className="h-3.5 w-3.5" /> Threads 主題標籤
                </label>
                <div className="relative flex items-center">
                  <input
                    type="text"
                    role="combobox"
                    aria-expanded={topicMenuOpen}
                    aria-autocomplete="list"
                    value={topicTag}
                    onFocus={() => setTopicMenuOpen(true)}
                    onBlur={() => setTimeout(() => setTopicMenuOpen(false), 120)}
                    onChange={(e) => setTopicTag(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setTopicMenuOpen(false);
                    }}
                    placeholder={DEFAULT_TOPIC_TAG}
                    className="w-full rounded-xl border border-slate-300 bg-white pl-3 pr-8 py-2 text-xs focus:border-slate-900 focus:outline-none"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label="展開預設主題標籤"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setTopicMenuOpen((open) => !open);
                    }}
                    className="absolute right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${topicMenuOpen ? "rotate-180" : ""}`}
                    />
                  </button>
                </div>
                {topicMenuOpen && (
                  <div className="absolute left-0 right-0 z-20 mt-1 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
                    {PRESET_TOPIC_TAGS.map((tag) => {
                      const active = topicTag.trim() === tag;
                      return (
                        <button
                          key={tag}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setTopicTag(tag);
                            setTopicMenuOpen(false);
                          }}
                          className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-xs transition ${
                            active
                              ? "bg-slate-100 font-semibold text-slate-900"
                              : "text-slate-700 hover:bg-slate-50"
                          }`}
                        >
                          <span>{tag}</span>
                          {active && <Check className="h-3.5 w-3.5 text-slate-900" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <div>
                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-600">
                  <ImageIcon className="h-3.5 w-3.5" /> 帖文類型
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setMediaType("TEXT")}
                    className={`flex-1 rounded-xl border py-2 text-xs font-medium transition ${
                      mediaType === "TEXT"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    純文字
                  </button>
                  <button
                    type="button"
                    onClick={() => setMediaType("IMAGE")}
                    className={`flex-1 rounded-xl border py-2 text-xs font-medium transition ${
                      mediaType === "IMAGE"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    附圖片
                  </button>
                </div>
              </div>
            </div>

            {mediaType === "IMAGE" && (
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                {/* Local R2 Upload Dropzone */}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => void handleImageFileSelected(e.target.files?.[0])}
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
                    void handleImageFileSelected(e.dataTransfer.files?.[0]);
                  }}
                  className={`flex flex-col sm:flex-row items-center justify-between gap-2 rounded-xl border border-dashed px-3 py-2.5 transition ${
                    dragActive
                      ? "border-indigo-500 bg-indigo-50"
                      : "border-slate-300 bg-white"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 text-xs text-slate-600">
                    {uploadingImage ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600" />
                    ) : (
                      <Upload className="h-4 w-4 shrink-0 text-slate-500" />
                    )}
                    <span className="truncate">
                      {uploadingImage
                        ? "壓縮並上傳至 R2 中..."
                        : r2UploadsConfigured
                          ? "選擇、拖放或直接貼上圖片（自動轉 JPEG）"
                          : "尚未設定 R2_PUBLIC_BASE_URL，暫僅支援貼上網址"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={uploadingImage || !r2UploadsConfigured}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      上傳圖片
                    </button>
                    {imageUrl.trim() && (
                      <button
                        type="button"
                        onClick={handleClearImage}
                        title="移除圖片"
                        aria-label="移除圖片"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {uploadedR2Key && (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-[11px] text-emerald-800">
                    <span className="inline-flex items-center gap-1 font-medium">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      已上傳至 R2{uploadedSizeKb ? `（${uploadedSizeKb} KB）` : ""} · 發佈後自動清除
                    </span>
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-500">
                    或貼上公開圖片網址 (HTTPS)
                  </label>
                  <input
                    type="url"
                    value={imageUrl}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      if (uploadedR2Key && nextVal !== imageUrl) {
                        cleanupTempUploadKey(uploadedR2Key);
                        setUploadedR2Key(null);
                        setUploadedSizeKb(null);
                      }
                      setImageUrl(nextVal);
                      setImgDimensions(null);
                      setImgLoadFailed(false);
                    }}
                    placeholder="https://..."
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Right: Live Threads Preview */}
          <div className="lg:col-span-5">
            <div className="sticky top-0 rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="mb-3 flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Threads 即時預覽</span>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                    YVR
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-900">
                        {username ? `@${username}` : "yvrjournalca"}
                      </span>
                      {topicTag.trim() && (
                        <span className="truncate rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                          {topicTag.trim()}
                        </span>
                      )}
                      <span className="ml-auto text-[11px] text-slate-400">剛剛</span>
                    </div>

                    <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">
                      {finalPreviewText || (
                        <span className="text-slate-400">帖文內容將即時顯示於此...</span>
                      )}
                    </p>

                    {mediaType === "IMAGE" && imageUrl.trim() && (
                      <div className="mt-3 space-y-1">
                        {imgLoadFailed ? (
                          <div className="flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-xs text-amber-800">
                            <AlertTriangle className="h-4 w-4 shrink-0" />
                            <span>無法載入此圖片預覽，請確認公開網址正確或重新上傳圖片</span>
                          </div>
                        ) : (
                          <div className="flex items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                            <img
                              key={imageUrl}
                              src={imageUrl}
                              alt="預覽圖片"
                              className="max-h-60 w-auto max-w-full object-contain"
                              onLoad={(e) => {
                                const img = e.currentTarget;
                                setImgLoadFailed(false);
                                setImgDimensions({
                                  w: img.naturalWidth,
                                  h: img.naturalHeight,
                                });
                              }}
                              onError={() => {
                                setImgLoadFailed(true);
                                setImgDimensions(null);
                              }}
                            />
                          </div>
                        )}
                        {imgDimensions && !imgLoadFailed && (
                          <div className="flex items-center justify-between text-[10px] text-slate-500">
                            <span className="font-mono">
                              原圖尺寸：{imgDimensions.w} × {imgDimensions.h} px
                            </span>
                            {imgDimensions.w < 600 && (
                              <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
                                <AlertTriangle className="h-3 w-3" /> 來源縮圖偏小
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="mt-3 flex items-center gap-4 text-xs text-slate-400">
                      <span>♡ 0</span>
                      <span>💬 0</span>
                      <span>🔁 0</span>
                      <span>↗</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions — Direct Publish Only (No Approval Step) */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={handleCloseModal}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            取消
          </button>
          <button
            type="button"
            disabled={publishing || uploadingImage || isOverLimit || !content.trim()}
            onClick={() => void handlePublish()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {publishing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            發佈至 Threads
          </button>
        </div>
      </div>
    </div>
  );
}
