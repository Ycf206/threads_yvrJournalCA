import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eraser,
  ExternalLink,
  Flame,
  Globe,
  Image as ImageIcon,
  Link2,
  Loader2,
  Plus,
  RotateCcw,
  Send,
  ShoppingBag,
  Sparkles,
  Trash2,
  TrendingDown,
  Upload,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  type AmazonDeal,
  type Channel,
  type LinkPreviewData,
} from "../../shared/types";
import { api } from "../api";
import {
  MAX_THREADS_CAROUSEL_IMAGES,
  prepareImageForThreads,
  type ComposerImageItem,
} from "../imageUpload";
import { buildPreviewContent, extractFirstHttpUrl, splitTextWithHttpUrls } from "../utils";

interface AmazonEditorModalProps {
  deal: AmazonDeal | null;
  channels: Channel[];
  initialStyleReference: string;
  username: string | null;
  r2UploadsConfigured: boolean;
  onClose: () => void;
  onPublished: (info: { publishedAmazonDealIds: string[] }) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

function findShoppingChannel(channels: Channel[]): Channel | null {
  return (
    channels.find(
      (c) =>
        c.slug.toLowerCase() === "shopping" ||
        c.slug.toLowerCase().includes("deal") ||
        c.name.includes("購物") ||
        c.name.includes("優惠")
    ) ??
    channels[0] ??
    null
  );
}

export function AmazonEditorModal({
  deal,
  channels,
  initialStyleReference,
  username,
  r2UploadsConfigured,
  onClose,
  onPublished,
  notify,
}: AmazonEditorModalProps) {
  const [styleReference, setStyleReference] = useState(initialStyleReference);
  const [styleExpanded, setStyleExpanded] = useState(false);
  const [styleSaveState, setStyleSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const lastSavedStyleRef = useRef(initialStyleReference);

  const [paidLink, setPaidLink] = useState("");
  const [productTitle, setProductTitle] = useState(() => deal?.title ?? "");
  const [productInfo, setProductInfo] = useState(() => deal?.price_summary ?? "");
  const [usePromoCode, setUsePromoCode] = useState(false);
  const [promoCode, setPromoCode] = useState("");
  const [promoDiscount, setPromoDiscount] = useState("");
  const [useCoupon, setUseCoupon] = useState(false);
  const [couponSavings, setCouponSavings] = useState("");
  const [customInstruction, setCustomInstruction] = useState("");

  const [content, setContent] = useState("");
  const [mediaType, setMediaType] = useState<"TEXT" | "IMAGE">("TEXT");
  const [images, setImages] = useState<ComposerImageItem[]>([]);
  const [imageUrlInput, setImageUrlInput] = useState("");
  const [imgDimensions, setImgDimensions] = useState<{ w: number; h: number } | null>(null);
  const [failedImageIds, setFailedImageIds] = useState<Record<string, boolean>>({});

  const [uploadingCount, setUploadingCount] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const [dismissedLinkUrls, setDismissedLinkUrls] = useState<Record<string, boolean>>({});
  const [linkPreviewState, setLinkPreviewState] = useState<{
    requestedUrl: string;
    data: LinkPreviewData;
  } | null>(null);
  const [loadingLinkPreview, setLoadingLinkPreview] = useState(false);
  const [linkPreviewImgFailed, setLinkPreviewImgFailed] = useState(false);
  const [linkPreviewFaviconFailed, setLinkPreviewFaviconFailed] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCacheRef = useRef<Map<string, LinkPreviewData>>(new Map());
  const imagesRef = useRef<ComposerImageItem[]>([]);
  const publishedRef = useRef(false);
  imagesRef.current = images;

  const selectedChannel = useMemo(() => findShoppingChannel(channels), [channels]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !publishing && !generating) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [publishing, generating, onClose]);

  // Clean up any temporary R2 images if user closes without publishing
  useEffect(() => {
    return () => {
      if (publishedRef.current) return;
      for (const img of imagesRef.current) {
        if (img.r2Key) {
          void api.deleteUploadedImage({ key: img.r2Key }).catch(() => undefined);
        }
      }
    };
  }, []);

  const uploadingImage = uploadingCount > 0;
  const cleanPaidLink = paidLink.trim().replace(/^Paid\s+link\s*:\s*/i, "").trim();

  const hasPreviewContent = Boolean(content.trim() || cleanPaidLink);
  const finalPreviewText = hasPreviewContent
    ? buildPreviewContent({
        body: content,
        channelName: selectedChannel?.name ?? null,
        includeSourceUrl: Boolean(cleanPaidLink),
        sourceUrl: cleanPaidLink || null,
        sourceUrlPrefix: "Paid link: ",
      })
    : "";

  const charCount = finalPreviewText.length;
  const isOverLimit = charCount > 500;

  const effectiveMediaType: "TEXT" | "IMAGE" =
    mediaType === "IMAGE" && images.length > 0 ? "IMAGE" : "TEXT";
  const firstUrlInText = extractFirstHttpUrl(finalPreviewText);
  const detectedLinkUrl = effectiveMediaType === "TEXT" ? firstUrlInText : null;
  const isLinkDismissed = Boolean(detectedLinkUrl && dismissedLinkUrls[detectedLinkUrl]);
  const activeLinkAttachment =
    effectiveMediaType === "TEXT" && detectedLinkUrl && !isLinkDismissed
      ? detectedLinkUrl
      : null;

  const activeLinkPreview =
    activeLinkAttachment && linkPreviewState?.requestedUrl === activeLinkAttachment
      ? linkPreviewState.data
      : null;

  useEffect(() => {
    if (!activeLinkAttachment) {
      setLoadingLinkPreview(false);
      return;
    }

    const cached = previewCacheRef.current.get(activeLinkAttachment);
    if (cached) {
      setLinkPreviewState({ requestedUrl: activeLinkAttachment, data: cached });
      setLinkPreviewImgFailed(false);
      setLinkPreviewFaviconFailed(false);
      setLoadingLinkPreview(false);
      return;
    }

    let cancelled = false;
    setLoadingLinkPreview(true);

    const timer = window.setTimeout(async () => {
      try {
        const res = await api.getLinkPreview(activeLinkAttachment);
        if (cancelled) return;
        previewCacheRef.current.set(activeLinkAttachment, res.preview);
        setLinkPreviewState({ requestedUrl: activeLinkAttachment, data: res.preview });
        setLinkPreviewImgFailed(false);
        setLinkPreviewFaviconFailed(false);
      } catch {
        if (cancelled) return;
        try {
          const parsed = new URL(activeLinkAttachment);
          const domain = parsed.hostname.replace(/^www\./i, "");
          const fallback: LinkPreviewData = {
            url: activeLinkAttachment,
            domain,
            title: productTitle.trim() || domain,
            description: null,
            imageUrl: null,
            siteName: domain,
            faviconUrl: `${parsed.origin}/favicon.ico`,
          };
          setLinkPreviewState({ requestedUrl: activeLinkAttachment, data: fallback });
          setLinkPreviewImgFailed(false);
          setLinkPreviewFaviconFailed(false);
        } catch {
          setLinkPreviewState(null);
        }
      } finally {
        if (!cancelled) {
          setLoadingLinkPreview(false);
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeLinkAttachment, productTitle]);

  async function saveStyleReferenceIfChanged(value: string) {
    if (value === lastSavedStyleRef.current) return;
    setStyleSaveState("saving");
    try {
      await api.updateSettings({ amazonStyleReference: value });
      lastSavedStyleRef.current = value;
      setStyleSaveState("saved");
      window.setTimeout(() => {
        setStyleSaveState((curr) => (curr === "saved" ? "idle" : curr));
      }, 2000);
    } catch (err) {
      setStyleSaveState("idle");
      notify("error", err instanceof Error ? err.message : "無法儲存風格參考");
    }
  }

  function cleanupTempUploadKeys(keys: Array<string | null | undefined>) {
    for (const key of keys) {
      if (!key) continue;
      void api.deleteUploadedImage({ key }).catch(() => undefined);
    }
  }

  async function handleImageFilesSelected(fileList: FileList | File[] | null | undefined) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) {
      notify("error", "請選擇圖片檔案（JPG、PNG、WebP 等）");
      return;
    }
    if (!r2UploadsConfigured) {
      notify("error", "尚未偵測到 R2_PUBLIC_BASE_URL，請確認 GitHub Secret 已同步部署");
      return;
    }

    const remainingSlots = MAX_THREADS_CAROUSEL_IMAGES - images.length;
    if (remainingSlots <= 0) {
      notify("error", `單則 Threads 帖文最多可附帶 ${MAX_THREADS_CAROUSEL_IMAGES} 張圖片`);
      return;
    }

    const toUpload = files.slice(0, remainingSlots);
    if (files.length > remainingSlots) {
      notify("info", `已達 ${MAX_THREADS_CAROUSEL_IMAGES} 張上限，本次僅上傳前 ${toUpload.length} 張`);
    }

    setUploadingCount((c) => c + toUpload.length);
    const added: ComposerImageItem[] = [];
    let failedCount = 0;

    try {
      for (const file of toUpload) {
        try {
          const { blob, filename } = await prepareImageForThreads(file);
          const uploaded = await api.uploadImage(blob, filename);
          added.push({
            id: crypto.randomUUID(),
            url: uploaded.url,
            r2Key: uploaded.key,
            sizeKb: Math.max(1, Math.round(uploaded.sizeBytes / 1024)),
          });
        } catch (err) {
          failedCount++;
          notify("error", err instanceof Error ? err.message : "部分圖片上傳失敗");
        } finally {
          setUploadingCount((c) => Math.max(0, c - 1));
        }
      }

      if (added.length > 0) {
        setMediaType("IMAGE");
        setImages((prev) => [...prev, ...added].slice(0, MAX_THREADS_CAROUSEL_IMAGES));
        setImgDimensions(null);
        const totalKb = added.reduce((s, a) => s + (a.sizeKb ?? 0), 0);
        notify(
          "success",
          added.length === 1
            ? `已新增 1 張圖片至 R2（${totalKb} KB）`
            : `已新增 ${added.length} 張圖片至 R2（共 ${totalKb} KB）${failedCount > 0 ? `，${failedCount} 張失敗` : ""}`
        );
      }
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  function handleAddImageUrl() {
    const trimmed = imageUrlInput.trim();
    if (!trimmed) return;
    if (!/^https?:\/\//i.test(trimmed)) {
      notify("error", "請輸入有效的公開圖片網址（https://...）");
      return;
    }
    if (images.length >= MAX_THREADS_CAROUSEL_IMAGES) {
      notify("error", `單則帖文最多支援 ${MAX_THREADS_CAROUSEL_IMAGES} 張圖片`);
      return;
    }
    if (images.some((img) => img.url === trimmed)) {
      notify("info", "此圖片網址已在清單中");
      return;
    }
    setMediaType("IMAGE");
    setImages((prev) => [
      ...prev,
      { id: crypto.randomUUID(), url: trimmed, r2Key: null, sizeKb: null },
    ]);
    setImageUrlInput("");
    setImgDimensions(null);
  }

  function handleRemoveImage(id: string) {
    const target = images.find((img) => img.id === id);
    if (target?.r2Key) {
      cleanupTempUploadKeys([target.r2Key]);
    }
    setImages((prev) => prev.filter((img) => img.id !== id));
    setFailedImageIds((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setImgDimensions(null);
  }

  function handleMoveImage(index: number, delta: -1 | 1) {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= images.length) return;
    setImages((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
  }

  function handleClearAllImages() {
    cleanupTempUploadKeys(images.map((img) => img.r2Key));
    setImages([]);
    setFailedImageIds({});
    setImgDimensions(null);
  }

  function handlePaste(e: React.ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const pastedFile = item.getAsFile();
        if (pastedFile) pastedFiles.push(pastedFile);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void handleImageFilesSelected(pastedFiles);
    }
  }

  function handleResetForm() {
    cleanupTempUploadKeys(images.map((img) => img.r2Key));
    setPaidLink("");
    setProductTitle(deal?.title ?? "");
    setProductInfo(deal?.price_summary ?? "");
    setUsePromoCode(false);
    setPromoCode("");
    setPromoDiscount("");
    setUseCoupon(false);
    setCouponSavings("");
    setCustomInstruction("");
    setContent("");
    setMediaType("TEXT");
    setImages([]);
    setImageUrlInput("");
    setFailedImageIds({});
    setImgDimensions(null);
    setDismissedLinkUrls({});
  }

  async function handleGenerate() {
    if (!productTitle.trim() && !productInfo.trim()) {
      notify("error", "請先輸入 Amazon 產品標題或產品內容");
      return;
    }

    setGenerating(true);
    try {
      const hasDealOptions = usePromoCode || useCoupon;
      const res = await api.generateAmazonPost({
        styleReference,
        productTitle: productTitle.trim(),
        productInfo: productInfo.trim(),
        paidLink: cleanPaidLink,
        channelId: selectedChannel?.id ?? null,
        emojiLevel: "light",
        customInstruction: customInstruction.trim() || undefined,
        dealOptions: hasDealOptions
          ? {
              usePromoCode,
              promoCode: usePromoCode ? promoCode.trim() : "",
              promoDiscount: usePromoCode ? promoDiscount.trim() : "",
              useCoupon,
              couponSavings: useCoupon ? couponSavings.trim() : "",
            }
          : undefined,
      });
      lastSavedStyleRef.current = styleReference;
      setContent(res.content);
      notify("success", `已透過 ${res.model} 生成 Amazon 帖文`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setGenerating(false);
    }
  }

  async function handlePublish() {
    if (!content.trim()) {
      notify("error", "請先生成或輸入帖文內容");
      return;
    }
    if (isOverLimit) {
      notify("error", `最終帖文長度 ${charCount} 字元，不可超過 500 字元`);
      return;
    }

    setPublishing(true);
    try {
      const finalMediaType = mediaType === "IMAGE" && images.length > 0 ? "IMAGE" : "TEXT";
      const finalUrls = finalMediaType === "IMAGE" ? images.map((img) => img.url) : [];

      const res = await api.publishDirectPost({
        content,
        channel_id: selectedChannel?.id ?? null,
        feed_item_id: null,
        amazon_deal_id: deal?.id ?? null,
        media_type: finalMediaType,
        image_url: finalUrls[0] ?? null,
        image_urls: finalUrls,
        link_attachment: finalMediaType === "TEXT" ? activeLinkAttachment : null,
        topic_tag: DEFAULT_TOPIC_TAG,
        source_url: cleanPaidLink || null,
        include_source_url: Boolean(cleanPaidLink),
        source_url_prefix: cleanPaidLink ? "Paid link: " : null,
      });

      if (finalMediaType !== "IMAGE") {
        cleanupTempUploadKeys(images.map((img) => img.r2Key));
      }

      publishedRef.current = true;
      imagesRef.current = [];
      notify(
        "success",
        finalUrls.length >= 2
          ? `已發佈 Amazon 多圖輪播帖文（${finalUrls.length} 張）至 Threads！`
          : "已發佈 Amazon 帖文至 Threads！"
      );
      const publishedIds = res.publishedAmazonDealIds ?? (deal ? [deal.id] : []);
      onPublished({ publishedAmazonDealIds: publishedIds });
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "發佈至 Threads 失敗");
    } finally {
      setPublishing(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 p-0 sm:p-4 backdrop-blur-xs"
      onPaste={handlePaste}
    >
      <div className="flex max-h-[95dvh] sm:max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-white shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
              <ShoppingBag className="h-4 w-4" />
            </div>
            <h2 className="truncate text-sm sm:text-base font-bold text-slate-900">
              {deal ? "Amazon 優惠帖文生成" : "新增 Amazon 帖文"}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleResetForm}
              title="重設商品與帖文欄位"
              aria-label="重設商品與帖文欄位"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={publishing}
              onClick={onClose}
              title="關閉"
              aria-label="關閉"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-5">
          <div className="grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12">
            {/* Left Column: Inputs & Content */}
            <div className="min-w-0 space-y-3.5 lg:col-span-7">
              {/* Quick Deal Reference Strip (when launched from a CamelCamelCamel item) */}
              {deal && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {deal.discount_pct && deal.discount_pct > 0 && (
                      <span className="inline-flex items-center gap-0.5 rounded-md bg-rose-600 px-1.5 py-0.5 font-mono text-[11px] font-bold text-white">
                        -{Math.round(deal.discount_pct)}%
                      </span>
                    )}
                    {deal.deal_badge && (
                      <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-600 px-1.5 py-0.5 text-[11px] font-semibold text-white">
                        <Flame className="h-3 w-3" />
                        {deal.deal_badge}
                      </span>
                    )}
                    {deal.current_price && (
                      <span className="font-mono font-bold text-emerald-700">
                        {deal.current_price}
                      </span>
                    )}
                    {deal.original_price && (
                      <span className="font-mono text-slate-400 line-through">
                        {deal.original_price}
                      </span>
                    )}
                    {deal.asin && (
                      <span className="font-mono text-[10px] text-slate-500">
                        {deal.asin}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {deal.amazon_url && (
                      <a
                        href={deal.amazon_url}
                        target="_blank"
                        rel="noreferrer"
                        title="開啟 Amazon.ca 商品頁（產生聯盟連結）"
                        aria-label="開啟 Amazon.ca 商品頁（產生聯盟連結）"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    <a
                      href={deal.camel_url}
                      target="_blank"
                      rel="noreferrer"
                      title="查看 CamelCamelCamel 歷史價格走勢"
                      aria-label="查看 CamelCamelCamel 歷史價格走勢"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-amber-300 bg-white text-amber-900 hover:bg-amber-100/70"
                    >
                      <TrendingDown className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>
              )}

              {/* Paid Link (Top priority for fast Amazon Associate pasting) */}
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                    <Link2 className="h-3.5 w-3.5 text-slate-500" />
                    付款連結
                  </label>
                  {/^https?:\/\//i.test(cleanPaidLink) && (
                    <a
                      href={cleanPaidLink}
                      target="_blank"
                      rel="noreferrer"
                      title="開啟付款連結"
                      aria-label="開啟付款連結"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-indigo-600 hover:bg-indigo-50 hover:text-indigo-800"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
                <div className="relative flex items-center">
                  <input
                    type="url"
                    value={paidLink}
                    onChange={(e) => setPaidLink(e.target.value)}
                    placeholder="https://amzn.to/... 或 https://www.amazon.ca/..."
                    className="w-full rounded-xl border border-slate-300 bg-white pl-3.5 pr-9 py-2.5 sm:py-2 font-mono text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                  {paidLink && (
                    <button
                      type="button"
                      onClick={() => setPaidLink("")}
                      title="清除付款連結"
                      aria-label="清除付款連結"
                      className="absolute right-1.5 inline-flex h-7 w-7 sm:h-5 sm:w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Product Title */}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">產品標題</label>
                <div className="relative flex items-center">
                  <input
                    type="text"
                    value={productTitle}
                    onChange={(e) => setProductTitle(e.target.value)}
                    placeholder="貼上或輸入 Amazon 商品標題..."
                    className="w-full rounded-xl border border-slate-300 bg-white pl-3.5 pr-9 py-2.5 sm:py-2 text-base sm:text-sm text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                  {productTitle && (
                    <button
                      type="button"
                      onClick={() => setProductTitle("")}
                      title="清除產品標題"
                      aria-label="清除產品標題"
                      className="absolute right-1.5 inline-flex h-7 w-7 sm:h-5 sm:w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Product Info */}
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-700">產品內容</label>
                  {productInfo && (
                    <button
                      type="button"
                      onClick={() => setProductInfo("")}
                      title="清除產品內容"
                      aria-label="清除產品內容"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <Eraser className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <textarea
                  rows={4}
                  value={productInfo}
                  onChange={(e) => setProductInfo(e.target.value)}
                  placeholder="貼上現價／原價折扣、特色重點或規格..."
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base sm:text-sm leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {/* Collapsible Style Reference (Collapsed by default for clean mobile & rapid workflow) */}
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50/60">
                <button
                  type="button"
                  onClick={() => setStyleExpanded((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100/70"
                >
                  <span className="flex items-center gap-1.5">
                    <span>帖文風格參考</span>
                    <span className="rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-normal text-slate-600">
                      {styleSaveState === "saving"
                        ? "儲存中..."
                        : styleSaveState === "saved"
                          ? "已自動儲存"
                          : styleReference.trim()
                            ? "已設定"
                            : "選填"}
                    </span>
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 text-slate-400 transition-transform ${
                      styleExpanded ? "rotate-180" : ""
                    }`}
                  />
                </button>
                {styleExpanded && (
                  <div className="border-t border-slate-200 bg-white p-2.5">
                    <textarea
                      rows={4}
                      value={styleReference}
                      onChange={(e) => setStyleReference(e.target.value)}
                      onBlur={() => void saveStyleReferenceIfChanged(styleReference)}
                      placeholder="貼上希望 Gemini 模仿的 Amazon 帖文範例、排版格式或語氣要求（不參考過往帖文 · 自動儲存）..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base sm:text-xs leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                )}
              </div>

              {/* Extra Deal Options (Promo Code & Coupon) */}
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="text-xs font-medium text-slate-700">優惠選項</div>

                {/* Option 1: Promo Code */}
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={usePromoCode}
                      onChange={(e) => setUsePromoCode(e.target.checked)}
                      className="rounded border-slate-300 text-slate-900 shrink-0"
                    />
                    <span className="font-medium">優惠碼：結帳時使用優惠碼</span>
                  </label>

                  {usePromoCode && (
                    <div className="grid grid-cols-1 gap-2 pl-6 sm:grid-cols-2">
                      <div className="relative flex items-center">
                        <input
                          type="text"
                          value={promoCode}
                          onChange={(e) => setPromoCode(e.target.value)}
                          placeholder="優惠碼（例如：SAVE20）"
                          className="w-full rounded-lg border border-slate-300 bg-white pl-3 pr-8 py-2 sm:py-1.5 font-mono text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                        />
                        {promoCode && (
                          <button
                            type="button"
                            onClick={() => setPromoCode("")}
                            title="清除優惠碼"
                            aria-label="清除優惠碼"
                            className="absolute right-1.5 inline-flex h-6 w-6 sm:h-5 sm:w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="relative flex items-center">
                        <input
                          type="text"
                          value={promoDiscount}
                          onChange={(e) => setPromoDiscount(e.target.value)}
                          placeholder="優惠（例如：20% OFF）"
                          className="w-full rounded-lg border border-slate-300 bg-white pl-3 pr-8 py-2 sm:py-1.5 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                        />
                        {promoDiscount && (
                          <button
                            type="button"
                            onClick={() => setPromoDiscount("")}
                            title="清除優惠幅度"
                            aria-label="清除優惠幅度"
                            className="absolute right-1.5 inline-flex h-6 w-6 sm:h-5 sm:w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Option 2: Coupon */}
                <div className="space-y-2 border-t border-slate-200/70 pt-2">
                  <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={useCoupon}
                      onChange={(e) => setUseCoupon(e.target.checked)}
                      className="rounded border-slate-300 text-slate-900 shrink-0"
                    />
                    <span className="font-medium">優惠券</span>
                  </label>

                  {useCoupon && (
                    <div className="pl-6">
                      <div className="relative flex items-center">
                        <input
                          type="text"
                          value={couponSavings}
                          onChange={(e) => setCouponSavings(e.target.value)}
                          placeholder="節省金額（例如：$10 或 15%）"
                          className="w-full rounded-lg border border-slate-300 bg-white pl-3 pr-8 py-2 sm:py-1.5 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                        />
                        {couponSavings && (
                          <button
                            type="button"
                            onClick={() => setCouponSavings("")}
                            title="清除節省金額"
                            aria-label="清除節省金額"
                            className="absolute right-1.5 inline-flex h-6 w-6 sm:h-5 sm:w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Generate Bar */}
              <div className="flex items-center gap-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-2.5">
                <input
                  type="text"
                  value={customInstruction}
                  onChange={(e) => setCustomInstruction(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !generating &&
                      (productTitle.trim() || productInfo.trim())
                    ) {
                      e.preventDefault();
                      void handleGenerate();
                    }
                  }}
                  placeholder="額外指令（選填）"
                  className="min-w-0 flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-2 sm:py-1.5 text-base sm:text-xs focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={generating || (!productTitle.trim() && !productInfo.trim())}
                  onClick={() => void handleGenerate()}
                  title={content.trim() ? "重新生成" : "生成帖文"}
                  aria-label={content.trim() ? "重新生成" : "生成帖文"}
                  className="inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {generating ? (
                    <Loader2 className="h-4 w-4 sm:h-3.5 sm:w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                  )}
                </button>
              </div>

              {/* Post Content */}
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-600">帖文正文</label>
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
                  rows={5}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="由上方 Gemini 生成或自行輸入正文（文末會自動加入 Paid link: 網址）..."
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm leading-relaxed focus:outline-none ${
                    isOverLimit
                      ? "border-rose-400 focus:border-rose-600"
                      : "border-slate-300 focus:border-slate-900"
                  }`}
                />
              </div>

              {/* Media Type Switch */}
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
                    附圖片{images.length > 0 ? ` (${images.length})` : ""}
                  </button>
                </div>
              </div>

              {/* Multi-Image Upload Panel */}
              {mediaType === "IMAGE" && (
                <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => void handleImageFilesSelected(e.target.files)}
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
                      void handleImageFilesSelected(e.dataTransfer.files);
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
                    <div className="flex items-center gap-1.5 shrink-0">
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
                          onClick={handleClearAllImages}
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
                      <div className="flex items-start gap-1 text-[11px] leading-snug font-medium text-emerald-700">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>
                          已加入 {images.length} 張圖片
                          {images.length >= 2 ? "（多圖輪播）" : ""}
                          {images.some((i) => i.r2Key) ? " · 發佈後自動清除 R2 暫存" : ""}
                        </span>
                      </div>
                      <div className="flex gap-2 overflow-x-auto pb-1">
                        {images.map((img, idx) => (
                          <div
                            key={img.id}
                            className="group relative h-24 w-24 sm:h-20 sm:w-20 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-white"
                          >
                            <img
                              src={img.url}
                              alt={`圖片 ${idx + 1}`}
                              className="h-full w-full object-cover"
                            />
                            <span className="absolute left-1 top-1 rounded bg-slate-900/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                              {idx + 1}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleRemoveImage(img.id)}
                              title="移除此圖片"
                              aria-label={`移除第 ${idx + 1} 張圖片`}
                              className="absolute right-1 top-1 inline-flex h-6 w-6 sm:h-5 sm:w-5 items-center justify-center rounded-full bg-slate-900/75 text-white hover:bg-rose-600"
                            >
                              <X className="h-3 w-3" />
                            </button>
                            {images.length > 1 && (
                              <div className="absolute inset-x-1 bottom-1 flex items-center justify-between">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => handleMoveImage(idx, -1)}
                                  title="向左移動"
                                  className="inline-flex h-6 w-6 sm:h-5 sm:w-5 items-center justify-center rounded bg-slate-900/70 text-white hover:bg-slate-900 disabled:opacity-30"
                                >
                                  <ChevronLeft className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === images.length - 1}
                                  onClick={() => handleMoveImage(idx, 1)}
                                  title="向右移動"
                                  className="inline-flex h-6 w-6 sm:h-5 sm:w-5 items-center justify-center rounded bg-slate-900/70 text-white hover:bg-slate-900 disabled:opacity-30"
                                >
                                  <ChevronRight className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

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
                            handleAddImageUrl();
                          }
                        }}
                        placeholder="https://..."
                        className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 sm:py-1.5 text-base sm:text-xs focus:border-slate-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={
                          !imageUrlInput.trim() || images.length >= MAX_THREADS_CAROUSEL_IMAGES
                        }
                        onClick={handleAddImageUrl}
                        title="加入圖片網址"
                        aria-label="加入圖片網址"
                        className="inline-flex h-10 w-10 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Right Column: Live Threads Preview */}
            <div className="min-w-0 lg:col-span-5">
              <div className="lg:sticky lg:top-0 rounded-2xl border border-slate-200 bg-slate-50/60 p-3.5 sm:p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-500">
                  <span>Threads 即時預覽</span>
                  {activeLinkAttachment && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700">
                      <Link2 className="h-3 w-3" /> 附連結卡片
                    </span>
                  )}
                  {effectiveMediaType === "IMAGE" && images.length >= 2 && !firstUrlInText && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                      <ImageIcon className="h-3 w-3" /> 多圖輪播 ({images.length})
                    </span>
                  )}
                  {effectiveMediaType === "IMAGE" && firstUrlInText && (
                    <button
                      type="button"
                      onClick={() => setMediaType("TEXT")}
                      title="改用連結卡片"
                      aria-label="改用連結卡片"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 transition hover:border-sky-300 hover:text-sky-700"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
                  <div className="flex items-start gap-2.5 sm:gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                      YVR
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="shrink-0 text-xs font-semibold text-slate-900">
                          {username ? `@${username}` : "@yvr_journal.ca"}
                        </span>
                        <span className="min-w-0 truncate rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                          {DEFAULT_TOPIC_TAG}
                        </span>
                        <span className="ml-auto shrink-0 whitespace-nowrap text-[11px] text-slate-400">
                          剛剛
                        </span>
                      </div>

                      <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">
                        {finalPreviewText ? (
                          splitTextWithHttpUrls(finalPreviewText).map((seg, idx) =>
                            seg.isUrl ? (
                              <span key={idx} className="break-all text-sky-600">
                                {seg.text}
                              </span>
                            ) : (
                              <span key={idx}>{seg.text}</span>
                            )
                          )
                        ) : (
                          <span className="text-slate-400">
                            輸入產品內容與付款連結後，帖文預覽將即時顯示於此（連結前自動加入 Paid link: ）...
                          </span>
                        )}
                      </p>

                      {effectiveMediaType === "TEXT" && activeLinkAttachment && (
                        <div className="mt-3">
                          {loadingLinkPreview || !activeLinkPreview ? (
                            <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white">
                              <button
                                type="button"
                                onClick={() =>
                                  detectedLinkUrl &&
                                  setDismissedLinkUrls((prev) => ({
                                    ...prev,
                                    [detectedLinkUrl]: true,
                                  }))
                                }
                                title="移除連結預覽卡片"
                                aria-label="移除連結預覽卡片"
                                className="absolute right-2 top-2 z-10 inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/70 text-white hover:bg-slate-900"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                              <div className="h-32 w-full animate-pulse bg-slate-100" />
                              <div className="space-y-1.5 border-t border-slate-100 px-3 py-2.5">
                                <div className="h-3 w-28 animate-pulse rounded bg-slate-200" />
                                <div className="h-3.5 w-4/5 animate-pulse rounded bg-slate-200" />
                              </div>
                            </div>
                          ) : (
                            (() => {
                              const fallbackDomain = (() => {
                                try {
                                  return new URL(activeLinkAttachment).hostname.replace(/^www\./i, "");
                                } catch {
                                  return activeLinkAttachment;
                                }
                              })();
                              const cardDomain = activeLinkPreview.domain || fallbackDomain;
                              const cardTitle = activeLinkPreview.title || fallbackDomain;
                              const cardImage =
                                !linkPreviewImgFailed && activeLinkPreview.imageUrl
                                  ? activeLinkPreview.imageUrl
                                  : null;
                              const cardFavicon =
                                !linkPreviewFaviconFailed && activeLinkPreview.faviconUrl
                                  ? activeLinkPreview.faviconUrl
                                  : null;

                              return (
                                <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
                                  {cardImage && (
                                    <div className="relative bg-slate-100">
                                      <img
                                        key={cardImage}
                                        src={cardImage}
                                        alt={cardTitle}
                                        className="max-h-48 w-full object-cover"
                                        onError={() => setLinkPreviewImgFailed(true)}
                                      />
                                      <button
                                        type="button"
                                        onClick={() =>
                                          detectedLinkUrl &&
                                          setDismissedLinkUrls((prev) => ({
                                            ...prev,
                                            [detectedLinkUrl]: true,
                                          }))
                                        }
                                        title="移除連結預覽卡片"
                                        aria-label="移除連結預覽卡片"
                                        className="absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-900/75 text-white backdrop-blur-xs transition hover:bg-slate-900"
                                      >
                                        <X className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  )}
                                  <div
                                    className={`px-3 py-2.5 ${cardImage ? "border-t border-slate-100" : ""}`}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex min-w-0 items-center gap-1.5 text-xs text-slate-400">
                                        {cardFavicon ? (
                                          <img
                                            src={cardFavicon}
                                            alt=""
                                            className="h-3.5 w-3.5 shrink-0 rounded-xs object-contain"
                                            onError={() => setLinkPreviewFaviconFailed(true)}
                                          />
                                        ) : (
                                          <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                        )}
                                        <span className="truncate">{cardDomain}</span>
                                      </div>
                                      {!cardImage && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            detectedLinkUrl &&
                                            setDismissedLinkUrls((prev) => ({
                                              ...prev,
                                              [detectedLinkUrl]: true,
                                            }))
                                          }
                                          title="移除連結預覽卡片"
                                          aria-label="移除連結預覽卡片"
                                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500 transition hover:bg-slate-200 hover:text-slate-800"
                                        >
                                          <X className="h-3.5 w-3.5" />
                                        </button>
                                      )}
                                    </div>
                                    <p className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-slate-900">
                                      {cardTitle}
                                    </p>
                                  </div>
                                </div>
                              );
                            })()
                          )}
                        </div>
                      )}

                      {effectiveMediaType === "TEXT" && isLinkDismissed && (
                        <div className="mt-2">
                          <button
                            type="button"
                            onClick={() =>
                              detectedLinkUrl &&
                              setDismissedLinkUrls((prev) => {
                                const next = { ...prev };
                                delete next[detectedLinkUrl];
                                return next;
                              })
                            }
                            title="恢復連結預覽卡片"
                            aria-label="恢復連結預覽卡片"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
                          >
                            <Link2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}

                      {effectiveMediaType === "IMAGE" && images.length === 1 && (
                        <div className="mt-3 space-y-1">
                          {failedImageIds[images[0].id] ? (
                            <div className="flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-xs text-amber-800">
                              <AlertTriangle className="h-4 w-4 shrink-0" />
                              <span>無法載入此圖片預覽，請確認公開網址正確或重新上傳圖片</span>
                            </div>
                          ) : (
                            <div className="flex items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                              <img
                                key={images[0].id}
                                src={images[0].url}
                                alt="預覽圖片"
                                className="max-h-56 w-auto max-w-full object-contain"
                                onLoad={(e) => {
                                  const img = e.currentTarget;
                                  setImgDimensions({
                                    w: img.naturalWidth,
                                    h: img.naturalHeight,
                                  });
                                }}
                                onError={() => {
                                  setFailedImageIds((p) => ({ ...p, [images[0].id]: true }));
                                  setImgDimensions(null);
                                }}
                              />
                            </div>
                          )}
                          {imgDimensions && !failedImageIds[images[0].id] && (
                            <div className="flex items-center justify-between text-[10px] text-slate-500">
                              <span className="font-mono">
                                原圖尺寸：{imgDimensions.w} × {imgDimensions.h} px
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {effectiveMediaType === "IMAGE" && images.length >= 2 && (
                        <div className="mt-3 flex gap-2 overflow-x-auto pb-1 snap-x">
                          {images.map((img, idx) => (
                            <div
                              key={img.id}
                              className="relative h-40 w-36 sm:h-44 sm:w-40 shrink-0 snap-start overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
                            >
                              {failedImageIds[img.id] ? (
                                <div className="flex h-full items-center justify-center p-2 text-center text-[11px] text-amber-700">
                                  無法載入圖片 #{idx + 1}
                                </div>
                              ) : (
                                <img
                                  src={img.url}
                                  alt={`預覽圖片 ${idx + 1}`}
                                  className="h-full w-full object-cover"
                                  onError={() =>
                                    setFailedImageIds((p) => ({ ...p, [img.id]: true }))
                                  }
                                />
                              )}
                              <span className="absolute right-1.5 top-1.5 rounded-full bg-slate-900/75 px-2 py-0.5 font-mono text-[10px] font-semibold text-white">
                                {idx + 1}/{images.length}
                              </span>
                            </div>
                          ))}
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
        </div>

        {/* Modal Sticky Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-5">
          <button
            type="button"
            disabled={publishing}
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            disabled={publishing || uploadingImage || isOverLimit || !content.trim()}
            onClick={() => void handlePublish()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {publishing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            發佈至 Threads
          </button>
        </div>
      </div>
    </div>
  );
}
