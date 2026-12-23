import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import {
  Eraser,
  ExternalLink,
  Flame,
  Link2,
  Loader2,
  RotateCcw,
  Send,
  ShoppingBag,
  Sparkles,
  TrendingDown,
  X,
} from "lucide-react";
import { DEFAULT_TOPIC_TAG, type AmazonDeal, type Channel } from "../../shared/types";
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
  const styleReference = initialStyleReference;

  const [paidLink, setPaidLink] = useState("");
  const [linkInFirstReply, setLinkInFirstReply] = useState(false);
  const [productTitle, setProductTitle] = useState(() => deal?.title ?? "");
  const [productInfo, setProductInfo] = useState(() => deal?.price_summary ?? "");
  const [usePromoCode, setUsePromoCode] = useState(false);
  const [promoCode, setPromoCode] = useState("");
  const [promoDiscount, setPromoDiscount] = useState("");
  const [useCoupon, setUseCoupon] = useState(false);
  const [couponSavings, setCouponSavings] = useState("");

  const [content, setContent] = useState("");
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [mobilePane, setMobilePane] = useState<"edit" | "preview">("edit");

  const isDesktop = useIsDesktop();
  const selectedChannel = useMemo(() => findShoppingChannel(channels), [channels]);
  const history = useContentHistory("", 5);
  const media = useComposerMedia({ r2UploadsConfigured, notify });

  const cleanPaidLink = paidLink.trim().replace(/^Paid\s+link\s*:\s*/i, "").trim();
  const effectiveLinkInFirstReply = Boolean(cleanPaidLink && linkInFirstReply);
  const appendPaidLinkToBody = Boolean(cleanPaidLink && !linkInFirstReply);

  const finalPreviewText = useMemo(() => {
    if (!content.trim() && !appendPaidLinkToBody) return "";
    return buildPreviewContent({
      body: content,
      channelName: selectedChannel?.name ?? null,
      includeSourceUrl: appendPaidLinkToBody,
      sourceUrl: cleanPaidLink || null,
      sourceUrlPrefix: "Paid link: ",
    });
  }, [content, selectedChannel?.name, cleanPaidLink, appendPaidLinkToBody]);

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
              key: "first-reply-paid-link",
              label: "首則留言連結",
              text: `Paid link: ${cleanPaidLink}`,
              isLinkReply: true,
            },
          ]
        : [],
    [effectiveLinkInFirstReply, cleanPaidLink]
  );

  function handleResetForm() {
    media.handleClearAllImages();
    setPaidLink("");
    setLinkInFirstReply(false);
    setProductTitle(deal?.title ?? "");
    setProductInfo(deal?.price_summary ?? "");
    setUsePromoCode(false);
    setPromoCode("");
    setPromoDiscount("");
    setUseCoupon(false);
    setCouponSavings("");
    setContent("");
    history.resetHistory("");
    linkPreview.resetDismissed();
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
      history.recordVersion(content, res.content);
      setContent(res.content);
      notify("success", `已透過 ${res.model} 生成 Amazon 帖文`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setGenerating(false);
    }
  }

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
        amazon_deal_id: deal?.id ?? null,
        media_type: finalMediaType,
        image_url: finalUrls[0] ?? null,
        image_urls: finalUrls,
        link_attachment: finalMediaType === "TEXT" ? linkPreview.activeLinkAttachment : null,
        topic_tag: DEFAULT_TOPIC_TAG,
        source_url: cleanPaidLink || null,
        include_source_url: appendPaidLinkToBody,
        link_in_first_reply: effectiveLinkInFirstReply,
        source_url_prefix: cleanPaidLink ? "Paid link: " : null,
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
        notify("success", "已發佈 Amazon 帖文至 Threads，並於首則留言附上 Paid link！");
      } else {
        notify(
          "success",
          finalUrls.length >= 2
            ? `已發佈 Amazon 多圖輪播帖文（${finalUrls.length} 張）至 Threads！`
            : "已發佈 Amazon 帖文至 Threads！"
        );
      }
      const publishedIds = res.publishedAmazonDealIds ?? (deal ? [deal.id] : []);
      onPublished({ publishedAmazonDealIds: publishedIds });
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
    deal,
    linkPreview.activeLinkAttachment,
    cleanPaidLink,
    appendPaidLinkToBody,
    effectiveLinkInFirstReply,
    notify,
    onPublished,
    onClose,
  ]);

  // Keyboard shortcuts: Esc to close, Cmd/Ctrl+Enter to publish
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !publishing && !generating) {
        onClose();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !generating) {
        e.preventDefault();
        void handlePublish();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [publishing, generating, onClose, handlePublish]);

  const shouldRenderPreview = isDesktop || mobilePane === "preview";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4"
      onPaste={(e) => {
        media.handlePasteImages(e);
      }}
    >
      <div className="flex max-h-[95dvh] sm:max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-white shadow-xl">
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
        <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 sm:p-5">
          <div className="grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12">
            {/* Left Column: Inputs & Content */}
            <div
              className={`min-w-0 space-y-3.5 lg:col-span-7 ${
                mobilePane === "preview" ? "hidden lg:block" : ""
              }`}
            >
              {/* Quick Deal Reference Strip */}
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
                      <span className="font-mono text-[10px] text-slate-500">{deal.asin}</span>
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

              {/* Paid Link */}
              <div>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                    <Link2 className="h-3.5 w-3.5 text-slate-500" />
                    付款連結
                  </label>
                  <div className="flex items-center gap-1.5">
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                      <button
                        type="button"
                        disabled={!cleanPaidLink}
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
                        disabled={!cleanPaidLink}
                        onClick={() => setLinkInFirstReply(true)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-40 ${
                          linkInFirstReply
                            ? "bg-indigo-600 text-white shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        首則留言
                      </button>
                    </div>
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

              {/* Post Content + Capacity Bar + Version History + Direct Gemini Generate Button */}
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
                  rightSlot={
                    <button
                      type="button"
                      disabled={generating || (!productTitle.trim() && !productInfo.trim())}
                      onClick={() => void handleGenerate()}
                      title={content.trim() ? "重新生成 Amazon 帖文" : "生成 Amazon 帖文"}
                      aria-label={content.trim() ? "重新生成 Amazon 帖文" : "生成 Amazon 帖文"}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50"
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
                  placeholder="點擊右上 ✨ 生成或自行輸入正文（文末會自動加入 Paid link: 網址）..."
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm leading-relaxed focus:outline-none ${
                    isOverLimit
                      ? "border-rose-400 focus:border-rose-600"
                      : "border-slate-300 focus:border-slate-900"
                  }`}
                />
              </div>

              {/* Compact attached-image strip (only shown if user pasted screenshots) */}
              <ComposerMediaManager
                variant="compactStrip"
                images={media.images}
                uploadingImage={media.uploadingImage}
                uploadingCount={media.uploadingCount}
                r2UploadsConfigured={r2UploadsConfigured}
                onSelectFiles={media.handleImageFilesSelected}
                onRemoveImage={media.handleRemoveImage}
                onMoveImage={media.handleMoveImage}
                onClearAllImages={media.handleClearAllImages}
              />
            </div>

            {/* Right Column: Live Threads Preview (skipped on mobile edit pane) */}
            {shouldRenderPreview && (
              <div className="min-w-0 lg:col-span-5">
                <ThreadsPreviewCard
                  username={username}
                  topicTag={DEFAULT_TOPIC_TAG}
                  previewText={deferredPreviewText}
                  emptyPlaceholder="輸入產品內容與付款連結後，帖文預覽將即時顯示於此..."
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
                  replyItems={previewReplyItems}
                />
              </div>
            )}
          </div>
        </div>

        {/* Modal Sticky Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-5">
          <span className="hidden sm:inline text-[11px] text-slate-400">
            Cmd/Ctrl+Enter 快速發佈 · 可直接貼上商品截圖
          </span>
          <div className="ml-auto flex items-center gap-2">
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
              disabled={publishing || media.uploadingImage || isOverLimit || !content.trim()}
              onClick={() => void handlePublish()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {publishing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {effectiveLinkInFirstReply ? "發佈＋首則留言連結" : "發佈至 Threads"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
