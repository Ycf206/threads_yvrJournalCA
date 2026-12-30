import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Eraser,
  ExternalLink,
  ImagePlus,
  Link2,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Star,
  Store,
  Tag,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  type Channel,
  type WalmartClearanceItem,
} from "../../shared/types";
import { api } from "../api";
import { buildPreviewContent, extractFirstHttpUrl } from "../utils";
import { CharCapacityBar } from "./composer/CharCapacityBar";
import { ComposerMediaManager } from "./composer/ComposerMediaManager";
import { ThreadsPreviewCard, type PreviewReplyItem } from "./composer/ThreadsPreviewCard";
import {
  cleanupTempUploadKeys,
  useComposerMedia,
  useContentHistory,
  useIsDesktop,
} from "./composer/useComposerMedia";
import { useLinkPreview } from "./composer/useLinkPreview";

interface WalmartEditorModalProps {
  item: WalmartClearanceItem;
  channels: Channel[];
  username: string | null;
  r2UploadsConfigured: boolean;
  onClose: () => void;
  onPublished: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

interface WalmartStructuredFields {
  usItemId: string;
  currentPrice: string;
  originalPrice: string;
  savingsAmount: string;
  discountPercent: string;
  flag: string;
  ratingText: string;
  sellerName: string;
}

const WALMART_LINK_IN_FIRST_REPLY_STORAGE_KEY = "yvr_walmart_editor_link_in_first_reply_v1";

function readWalmartLinkInFirstReplyPref(): boolean {
  try {
    return window.localStorage.getItem(WALMART_LINK_IN_FIRST_REPLY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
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

function parsePriceNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 100) / 100 : null;
}

function formatRatingSummary(item: WalmartClearanceItem): string {
  if (typeof item.averageRating !== "number" || item.averageRating <= 0) return "";
  const ratingStr = `${item.averageRating.toFixed(1)} / 5`;
  if (typeof item.reviewCount === "number" && item.reviewCount > 0) {
    return `${ratingStr}（${item.reviewCount.toLocaleString()} 則評價）`;
  }
  return ratingStr;
}

function buildInitialFieldsFromItem(item: WalmartClearanceItem): WalmartStructuredFields {
  const curDisplay =
    item.priceDisplay ?? (item.priceAmount !== null ? `$${item.priceAmount.toFixed(2)}` : "");
  const wasDisplay =
    item.wasPriceDisplay ??
    (item.wasPriceAmount !== null ? `$${item.wasPriceAmount.toFixed(2)}` : "");
  const savingsDisplay =
    item.savingsDisplay ??
    (item.savingsAmount !== null ? `$${item.savingsAmount.toFixed(2)}` : "");
  const discountPercent =
    typeof item.discountPercent === "number" && item.discountPercent > 0
      ? `${Math.round(item.discountPercent)}% OFF`
      : "";

  return {
    usItemId: item.usItemId ?? "",
    currentPrice: curDisplay,
    originalPrice: wasDisplay,
    savingsAmount: savingsDisplay,
    discountPercent,
    flag: item.flag ?? "",
    ratingText: formatRatingSummary(item),
    sellerName: item.soldByWalmart ? "Walmart Canada 官方自營" : item.sellerName ?? "",
  };
}

function recomputePricingFields(
  prev: WalmartStructuredFields,
  changedKey: "currentPrice" | "originalPrice" | "savingsAmount",
  nextVal: string
): WalmartStructuredFields {
  const next = { ...prev, [changedKey]: nextVal };
  const cur = parsePriceNumber(next.currentPrice);
  const orig = parsePriceNumber(next.originalPrice);
  const sav = parsePriceNumber(next.savingsAmount);

  if (changedKey === "currentPrice" || changedKey === "originalPrice") {
    if (cur !== null && orig !== null && orig > cur) {
      const diff = Math.round((orig - cur) * 100) / 100;
      next.savingsAmount = `$${diff.toFixed(2)}`;
      const pct = Math.round((diff / orig) * 100);
      next.discountPercent = pct > 0 && pct < 100 ? `${pct}% OFF` : "";
    }
  } else if (changedKey === "savingsAmount") {
    if (sav !== null && orig !== null && orig > 0 && sav < orig) {
      const pct = Math.round((sav / orig) * 100);
      next.discountPercent = pct > 0 && pct < 100 ? `${pct}% OFF` : "";
    } else if (sav !== null && cur !== null && cur > 0) {
      const inferredOrig = cur + sav;
      const pct = Math.round((sav / inferredOrig) * 100);
      next.discountPercent = pct > 0 && pct < 100 ? `${pct}% OFF` : "";
    }
  }
  return next;
}

export function WalmartEditorModal({
  item,
  channels,
  username,
  r2UploadsConfigured,
  onClose,
  onPublished,
  notify,
}: WalmartEditorModalProps) {
  const [productUrl, setProductUrl] = useState(() => item.productUrl ?? "");
  const [productTitle, setProductTitle] = useState(() => item.title ?? "");
  const [imageUrl, setImageUrl] = useState(() => item.imageUrl ?? "");
  const [fields, setFields] = useState<WalmartStructuredFields>(() =>
    buildInitialFieldsFromItem(item)
  );
  const [extraNotes, setExtraNotes] = useState("");
  const [linkInFirstReply, setLinkInFirstReply] = useState<boolean>(() =>
    readWalmartLinkInFirstReplyPref()
  );
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const [content, setContent] = useState("");
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [mobilePane, setMobilePane] = useState<"edit" | "preview">("edit");
  const [thumbFailed, setThumbFailed] = useState(false);

  const isDesktop = useIsDesktop();
  const selectedChannel = useMemo(() => findShoppingChannel(channels), [channels]);
  const history = useContentHistory("", 5);
  const media = useComposerMedia({ r2UploadsConfigured, notify });

  useEffect(() => {
    try {
      window.localStorage.setItem(
        WALMART_LINK_IN_FIRST_REPLY_STORAGE_KEY,
        linkInFirstReply ? "1" : "0"
      );
    } catch {
      // ignore storage errors
    }
  }, [linkInFirstReply]);

  const cleanProductUrl = productUrl.trim();
  const effectiveLinkInFirstReply = Boolean(cleanProductUrl && linkInFirstReply);
  const appendLinkToBody = Boolean(cleanProductUrl && !linkInFirstReply);

  const finalPreviewText = useMemo(() => {
    if (!content.trim() && !appendLinkToBody) return "";
    return buildPreviewContent({
      body: content,
      channelName: selectedChannel?.name ?? null,
      includeSourceUrl: appendLinkToBody,
      sourceUrl: cleanProductUrl || null,
    });
  }, [content, selectedChannel?.name, cleanProductUrl, appendLinkToBody]);

  const deferredPreviewText = useDeferredValue(finalPreviewText);
  const charCount = finalPreviewText.length;
  const isOverLimit = charCount > 500;

  const effectiveMediaType: "TEXT" | "IMAGE" = media.images.length > 0 ? "IMAGE" : "TEXT";
  const firstUrlInText = useMemo(
    () => extractFirstHttpUrl(deferredPreviewText),
    [deferredPreviewText]
  );

  const linkPreview = useLinkPreview({
    detectedUrl: firstUrlInText,
    enabled: effectiveMediaType === "TEXT",
    fallbackTitle: productTitle.trim() || undefined,
  });

  const previewReplyItems = useMemo<PreviewReplyItem[]>(
    () =>
      effectiveLinkInFirstReply
        ? [
            {
              key: "first-reply-walmart-link",
              label: "首則留言連結",
              text: cleanProductUrl,
              isLinkReply: true,
            },
          ]
        : [],
    [effectiveLinkInFirstReply, cleanProductUrl]
  );

  const cleanImageUrl = imageUrl.trim();
  const isMainImageAttached = useMemo(
    () => Boolean(cleanImageUrl && media.images.some((img) => img.url === cleanImageUrl)),
    [cleanImageUrl, media.images]
  );

  const handleAttachMainImage = useCallback(() => {
    if (!/^https?:\/\//i.test(cleanImageUrl)) return;
    if (isMainImageAttached) {
      notify("info", "商品主圖已加入帖文圖片中");
      return;
    }
    media.setImages((prev) => [
      {
        id: `walmart-${item.usItemId}-${Date.now()}`,
        url: cleanImageUrl,
        r2Key: null,
        sizeKb: null,
      },
      ...prev.filter((img) => img.url !== cleanImageUrl),
    ]);
    notify("success", "已將商品高解析主圖加入帖文");
  }, [cleanImageUrl, isMainImageAttached, item.usItemId, media, notify]);

  const updateField = useCallback(
    (key: keyof WalmartStructuredFields, value: string) => {
      if (key === "currentPrice" || key === "originalPrice" || key === "savingsAmount") {
        setFields((prev) => recomputePricingFields(prev, key, value));
      } else {
        setFields((prev) => ({ ...prev, [key]: value }));
      }
    },
    []
  );

  function handleResetForm() {
    media.handleClearAllImages();
    setProductUrl(item.productUrl ?? "");
    setProductTitle(item.title ?? "");
    setImageUrl(item.imageUrl ?? "");
    setThumbFailed(false);
    setFields(buildInitialFieldsFromItem(item));
    setExtraNotes("");
    setContent("");
    history.resetHistory("");
    linkPreview.resetDismissed();
  }

  const handleGenerate = useCallback(async () => {
    if (!productTitle.trim()) {
      notify("error", "請輸入 Walmart 產品標題");
      return;
    }

    const parsedCur = parsePriceNumber(fields.currentPrice);
    const parsedOrig = parsePriceNumber(fields.originalPrice);
    const parsedSav = parsePriceNumber(fields.savingsAmount);
    const parsedPctMatch = fields.discountPercent.match(/(\d+(?:\.\d+)?)/);
    const parsedPct = parsedPctMatch ? Math.round(Number(parsedPctMatch[1])) : item.discountPercent;

    setGenerating(true);
    try {
      const res = await api.generateWalmartPost({
        item: {
          ...item,
          usItemId: fields.usItemId.trim() || item.usItemId,
          title: productTitle.trim(),
          productUrl: cleanProductUrl || item.productUrl,
          imageUrl: cleanImageUrl || null,
          priceAmount: parsedCur ?? item.priceAmount,
          priceDisplay: fields.currentPrice.trim() || null,
          wasPriceAmount: parsedOrig ?? item.wasPriceAmount,
          wasPriceDisplay: fields.originalPrice.trim() || null,
          savingsAmount: parsedSav ?? item.savingsAmount,
          savingsDisplay: fields.savingsAmount.trim() || null,
          discountPercent: parsedPct ?? null,
          flag: fields.flag.trim() || null,
          sellerName: fields.sellerName.trim() || item.sellerName,
        },
        channelId: selectedChannel?.id ?? null,
        customInstruction: extraNotes.trim() || undefined,
      });
      const generatedBody = res.content ?? res.draft?.content ?? "";
      history.recordVersion(content, generatedBody);
      setContent(generatedBody);
      notify("success", `已透過 ${res.model} 生成 Walmart 清倉帖文`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setGenerating(false);
    }
  }, [
    productTitle,
    fields,
    item,
    cleanProductUrl,
    cleanImageUrl,
    selectedChannel?.id,
    extraNotes,
    history,
    content,
    notify,
  ]);

  const handlePublish = useCallback(async () => {
    if (publishing || media.uploadingImage) return;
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
      const finalMediaType = media.images.length > 0 ? "IMAGE" : "TEXT";
      const finalUrls = finalMediaType === "IMAGE" ? media.images.map((img) => img.url) : [];

      const res = await api.publishDirectPost({
        content,
        channel_id: selectedChannel?.id ?? null,
        feed_item_id: null,
        media_type: finalMediaType,
        image_url: finalUrls[0] ?? null,
        image_urls: finalUrls,
        link_attachment: finalMediaType === "TEXT" ? linkPreview.activeLinkAttachment : null,
        topic_tag: selectedChannel?.default_topic_tag || DEFAULT_TOPIC_TAG,
        source_url: cleanProductUrl || null,
        include_source_url: appendLinkToBody,
        link_in_first_reply: effectiveLinkInFirstReply,
      });

      media.markCommitted();
      if (finalMediaType !== "IMAGE") {
        cleanupTempUploadKeys(media.images.map((img) => img.r2Key));
      }
      media.setImages([]);

      const replyErrors = res.replyErrors ?? [];
      if (replyErrors.length > 0) {
        notify("error", `主帖已發佈，但首則留言連結發佈失敗：${replyErrors[0]}`);
      } else if (res.linkReplyPublished) {
        notify("success", "已發佈 Walmart 清倉帖文至 Threads，並於首則留言附上連結！");
      } else {
        notify(
          "success",
          finalUrls.length >= 2
            ? `已發佈 Walmart 多圖輪播帖文（${finalUrls.length} 張）至 Threads！`
            : "已發佈 Walmart 清倉帖文至 Threads！"
        );
      }
      onPublished();
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "發佈至 Threads 失敗");
    } finally {
      setPublishing(false);
    }
  }, [
    publishing,
    media,
    content,
    isOverLimit,
    charCount,
    selectedChannel?.id,
    selectedChannel?.default_topic_tag,
    linkPreview.activeLinkAttachment,
    cleanProductUrl,
    appendLinkToBody,
    effectiveLinkInFirstReply,
    notify,
    onPublished,
    onClose,
  ]);

  const hasUnsavedChanges = Boolean(content.trim()) || media.images.length > 0;
  const forceCloseModal = useCallback(() => {
    cleanupTempUploadKeys(media.imagesRef.current.map((img) => img.r2Key));
    onClose();
  }, [media, onClose]);

  const requestCloseModal = useCallback(() => {
    if (publishing || generating || media.uploadingImage) return;
    if (hasUnsavedChanges && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    forceCloseModal();
  }, [
    publishing,
    generating,
    media.uploadingImage,
    hasUnsavedChanges,
    confirmDiscard,
    forceCloseModal,
  ]);

  useEffect(() => {
    if (confirmDiscard) setConfirmDiscard(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, media.images]);

  const handlePublishRef = useRef(handlePublish);
  handlePublishRef.current = handlePublish;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !publishing && !generating && !media.uploadingImage) {
        e.preventDefault();
        requestCloseModal();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !generating) {
        e.preventDefault();
        void handlePublishRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [publishing, generating, media.uploadingImage, requestCloseModal]);

  const shouldRenderPreview = isDesktop || mobilePane === "preview";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4"
      onPaste={(e) => {
        media.handlePasteImages(e);
      }}
    >
      <div className="animate-yvr-modal flex max-h-[95dvh] sm:max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-3xl sm:rounded-2xl bg-white shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
              <Store className="h-4 w-4" />
            </div>
            <h2 className="truncate text-sm sm:text-base font-bold text-slate-900">
              Walmart 清倉帖文生成
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div className="inline-flex lg:hidden rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setMobilePane("edit")}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  mobilePane === "edit"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                編輯
              </button>
              <button
                type="button"
                onClick={() => setMobilePane("preview")}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  mobilePane === "preview"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                預覽
              </button>
            </div>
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
              disabled={publishing || generating}
              onClick={requestCloseModal}
              title="關閉"
              aria-label="關閉"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 sm:p-5">
          <div className="grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12">
            {/* Left Column: Imported Product Details & Post Content */}
            <div
              className={`min-w-0 space-y-3.5 lg:col-span-7 ${
                mobilePane === "preview" ? "hidden lg:block" : ""
              }`}
            >
              {/* Quick Product Reference Strip with High-Res Image Preview */}
              <div className="flex items-center gap-3 rounded-xl border border-sky-200 bg-sky-50/70 p-2.5">
                {cleanImageUrl && !thumbFailed && (
                  <a
                    href={cleanImageUrl}
                    target="_blank"
                    rel="noreferrer"
                    title="開啟高解析主圖"
                    className="shrink-0"
                  >
                    <img
                      src={cleanImageUrl}
                      alt={productTitle}
                      onError={() => setThumbFailed(true)}
                      className="h-14 w-14 rounded-lg border border-sky-200/80 bg-white object-contain p-1"
                    />
                  </a>
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    {fields.discountPercent && (
                      <span className="inline-flex items-center rounded-md bg-rose-600 px-1.5 py-0.5 font-mono text-[11px] font-bold text-white">
                        -{fields.discountPercent.replace(/\s*OFF/i, "")}
                      </span>
                    )}
                    {fields.currentPrice && (
                      <span className="font-mono font-bold text-emerald-700">
                        {fields.currentPrice}
                      </span>
                    )}
                    {fields.originalPrice && (
                      <span className="font-mono text-slate-400 line-through">
                        {fields.originalPrice}
                      </span>
                    )}
                    {fields.savingsAmount && (
                      <span className="font-mono text-[11px] font-medium text-rose-600">
                        省 {fields.savingsAmount}
                      </span>
                    )}
                    {fields.usItemId && (
                      <span className="font-mono text-[10px] text-slate-500">
                        ID: {fields.usItemId}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                    {item.soldByWalmart && (
                      <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">
                        Sold by Walmart
                      </span>
                    )}
                    {fields.flag && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                        <Tag className="h-2.5 w-2.5" />
                        {fields.flag}
                      </span>
                    )}
                    {typeof item.averageRating === "number" && item.averageRating > 0 && (
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-amber-700">
                        <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                        {item.averageRating.toFixed(1)}
                        {typeof item.reviewCount === "number" && item.reviewCount > 0 && (
                          <span className="font-normal text-slate-400">
                            ({item.reviewCount.toLocaleString()})
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {cleanImageUrl && (
                    <button
                      type="button"
                      onClick={handleAttachMainImage}
                      title={isMainImageAttached ? "商品主圖已加入帖文" : "將高解析主圖加入帖文"}
                      aria-label="將高解析主圖加入帖文"
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                        isMainImageAttached
                          ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                          : "border-sky-300 bg-white text-sky-700 hover:bg-sky-100"
                      }`}
                    >
                      <ImagePlus className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {cleanProductUrl && (
                    <a
                      href={cleanProductUrl}
                      target="_blank"
                      rel="noreferrer"
                      title="開啟 Walmart.ca 商品頁"
                      aria-label="開啟 Walmart.ca 商品頁"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>

              {/* Product Link */}
              <div>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                    <Link2 className="h-3.5 w-3.5 text-slate-500" />
                    商品頁連結
                  </label>
                  <div className="flex items-center gap-1.5">
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                      <button
                        type="button"
                        disabled={!cleanProductUrl}
                        onClick={() => setLinkInFirstReply(false)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-40 ${
                          !linkInFirstReply
                            ? "bg-slate-900 text-white shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        附於文末
                      </button>
                      <button
                        type="button"
                        disabled={!cleanProductUrl}
                        onClick={() => setLinkInFirstReply(true)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-40 ${
                          linkInFirstReply
                            ? "bg-sky-600 text-white shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        首則留言
                      </button>
                    </div>
                  </div>
                </div>
                <div className="relative flex items-center">
                  <input
                    type="url"
                    value={productUrl}
                    onChange={(e) => setProductUrl(e.target.value)}
                    placeholder="https://www.walmart.ca/en/ip/..."
                    className="w-full rounded-xl border border-slate-300 bg-white pl-3.5 pr-9 py-2.5 sm:py-2 font-mono text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                  {productUrl && (
                    <button
                      type="button"
                      onClick={() => setProductUrl("")}
                      title="清除商品頁連結"
                      aria-label="清除商品頁連結"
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
                    placeholder="Walmart 商品標題..."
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

              {/* Structured Product Info, Price & Popularity Grid */}
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">
                    商品價格、折扣與熱度資料
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <WalmartFieldInput
                    label="商品 ID (usItemId)"
                    value={fields.usItemId}
                    onChange={(v) => updateField("usItemId", v)}
                    mono
                  />
                  <WalmartFieldInput
                    label="現價"
                    value={fields.currentPrice}
                    onChange={(v) => updateField("currentPrice", v)}
                    placeholder="例：$59.00"
                    mono
                  />
                  <WalmartFieldInput
                    label="原價"
                    value={fields.originalPrice}
                    onChange={(v) => updateField("originalPrice", v)}
                    placeholder="例：$220.00"
                    mono
                  />
                  <WalmartFieldInput
                    label="省下金額"
                    value={fields.savingsAmount}
                    onChange={(v) => updateField("savingsAmount", v)}
                    placeholder="例：$161.00"
                    mono
                  />
                  <WalmartFieldInput
                    label="折扣百分比"
                    value={fields.discountPercent}
                    onChange={(v) => updateField("discountPercent", v)}
                    placeholder="例：73% OFF"
                    mono
                  />
                  <WalmartFieldInput
                    label="熱度標籤 (flag)"
                    value={fields.flag}
                    onChange={(v) => updateField("flag", v)}
                    placeholder="例：500+ bought in past month"
                  />
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <WalmartFieldInput
                    label="評分與評價"
                    value={fields.ratingText}
                    onChange={(v) => updateField("ratingText", v)}
                    placeholder="例：4.7 / 5（299 則評價）"
                  />
                  <WalmartFieldInput
                    label="高解析主圖網址"
                    value={imageUrl}
                    onChange={(v) => {
                      setImageUrl(v);
                      setThumbFailed(false);
                    }}
                    placeholder="https://i5.walmartimages.ca/..."
                    mono
                  />
                </div>
              </div>

              {/* Extra Instructions (optional) */}
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-700">補充說明／生成指示（選填）</label>
                  {extraNotes && (
                    <button
                      type="button"
                      onClick={() => setExtraNotes("")}
                      title="清除補充說明"
                      aria-label="清除補充說明"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <Eraser className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <textarea
                  rows={2}
                  value={extraNotes}
                  onChange={(e) => setExtraNotes(e.target.value)}
                  placeholder="可補充產品規格、亮點或給 Gemini 的特別要求..."
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-base sm:text-xs leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {/* Post Content + Capacity Bar + Unified Generate Button */}
              <div className="space-y-1.5">
                <CharCapacityBar
                  label="帖文正文"
                  charCount={charCount}
                  versionCount={history.versionCount}
                  versionIndex={history.versionIndex}
                  canStepPrev={history.canStepPrev}
                  canStepNext={history.canStepNext}
                  onStepPrev={() => {
                    const prev = history.stepPrev();
                    if (prev !== null) setContent(prev);
                  }}
                  onStepNext={() => {
                    const next = history.stepNext();
                    if (next !== null) setContent(next);
                  }}
                  copyText={finalPreviewText.trim() || content.trim()}
                  onCopied={() => notify("success", "已複製帖文內容")}
                  rightSlot={
                    <button
                      type="button"
                      disabled={generating || !productTitle.trim()}
                      onClick={() => void handleGenerate()}
                      title={content.trim() ? "重新生成 Walmart 帖文" : "生成 Walmart 帖文"}
                      aria-label={content.trim() ? "重新生成 Walmart 帖文" : "生成 Walmart 帖文"}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-sky-600 to-indigo-600 text-white shadow-xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95 disabled:opacity-50"
                    >
                      {generating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                    </button>
                  }
                />
                <textarea
                  rows={6}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="點擊右上 ✨ 生成或自行輸入正文..."
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm leading-relaxed focus:outline-none ${
                    isOverLimit
                      ? "border-rose-400 focus:border-rose-600"
                      : "border-slate-300 focus:border-slate-900"
                  }`}
                />
              </div>

              {/* Compact attached-image strip */}
              <ComposerMediaManager
                variant="compactStrip"
                images={media.images}
                uploadingImage={media.uploadingImage}
                uploadingCount={media.uploadingCount}
                r2UploadsConfigured={r2UploadsConfigured}
                suggestedImageUrl={cleanImageUrl || null}
                onAddSuggestedImage={handleAttachMainImage}
                onSelectFiles={media.handleImageFilesSelected}
                onRemoveImage={media.handleRemoveImage}
                onMoveImage={media.handleMoveImage}
                onClearAllImages={media.handleClearAllImages}
              />
            </div>

            {/* Right Column: Live Threads Preview */}
            {shouldRenderPreview && (
              <div className="min-w-0 lg:col-span-5">
                <ThreadsPreviewCard
                  username={username}
                  topicTag={selectedChannel?.default_topic_tag || DEFAULT_TOPIC_TAG}
                  previewText={deferredPreviewText}
                  emptyPlaceholder="已匯入 Walmart 商品資料，點擊 ✨ 生成或輸入內容即可即時預覽..."
                  effectiveMediaType={effectiveMediaType}
                  images={media.images}
                  failedImageIds={media.failedImageIds}
                  imgDimensions={media.imgDimensions}
                  onImageLoaded={media.setImgDimensions}
                  onImageError={(id) => {
                    media.markImageFailed(id);
                    media.setImgDimensions(null);
                  }}
                  firstUrlInText={firstUrlInText}
                  activeLinkAttachment={linkPreview.activeLinkAttachment}
                  activeLinkPreview={linkPreview.activeLinkPreview}
                  loadingLinkPreview={linkPreview.loadingLinkPreview}
                  isLinkDismissed={linkPreview.isLinkDismissed}
                  linkPreviewImgFailed={linkPreview.linkPreviewImgFailed}
                  linkPreviewFaviconFailed={linkPreview.linkPreviewFaviconFailed}
                  onLinkPreviewImgError={() => linkPreview.setLinkPreviewImgFailed(true)}
                  onLinkPreviewFaviconError={() => linkPreview.setLinkPreviewFaviconFailed(true)}
                  onDismissLinkPreview={linkPreview.dismissLinkPreview}
                  onRestoreLinkPreview={linkPreview.restoreLinkPreview}
                  onSwitchToLinkCard={media.handleClearAllImages}
                  switchToLinkCardTooltip="移除圖片並改用連結卡片"
                  onRestoreImage={
                    cleanImageUrl && !isMainImageAttached ? handleAttachMainImage : undefined
                  }
                  restoreImageLabel="加入商品主圖"
                  replyItems={previewReplyItems}
                />
              </div>
            )}
          </div>
        </div>

        {/* Modal Sticky Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5 sm:py-3">
          {confirmDiscard ? (
            <div className="flex w-full items-center justify-between gap-2 text-xs">
              <span className="font-medium text-amber-800">
                尚有未發佈的修改，確定要放棄離開嗎？
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  繼續編輯
                </button>
                <button
                  type="button"
                  onClick={forceCloseModal}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                >
                  放棄關閉
                </button>
              </div>
            </div>
          ) : (
            <>
              <span className="hidden sm:inline text-[11px] text-slate-400">
                Cmd/Ctrl+Enter 快速發佈 · 可直接貼上商品截圖
              </span>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={publishing || generating}
                  onClick={requestCloseModal}
                  title="取消"
                  aria-label="取消"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 transition hover:bg-slate-100 active:scale-95 disabled:opacity-50"
                >
                  <X className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={
                    publishing || media.uploadingImage || isOverLimit || !content.trim()
                  }
                  onClick={() => void handlePublish()}
                  title={
                    publishing
                      ? "發佈中..."
                      : effectiveLinkInFirstReply
                        ? "發佈至 Threads（首則留言附連結）"
                        : "發佈至 Threads"
                  }
                  aria-label={
                    effectiveLinkInFirstReply ? "發佈至 Threads（首則留言附連結）" : "發佈至 Threads"
                  }
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white shadow-xs transition hover:bg-slate-800 active:scale-95 disabled:opacity-50"
                >
                  {publishing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function WalmartFieldInput({
  label,
  value,
  onChange,
  placeholder,
  mono = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0">
      <label className="mb-0.5 block truncate text-[11px] font-medium text-slate-600">
        {label}
      </label>
      <div className="relative flex items-center">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={`w-full rounded-lg border border-slate-300 bg-white pl-2.5 pr-7 py-1.5 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none ${
            mono ? "font-mono" : ""
          }`}
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange("")}
            title={`清除${label}`}
            aria-label={`清除${label}`}
            className="absolute right-1 inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
}
