import { memo, useMemo } from "react";
import { AlertTriangle, CornerDownRight, Globe, Image as ImageIcon, Link2, X } from "lucide-react";
import type { LinkPreviewData } from "../../../shared/types";
import type { ComposerImageItem } from "../../imageUpload";
import { splitTextWithHttpUrls } from "../../utils";

export interface PreviewReplyItem {
  key: string;
  label: string;
  text: string;
  isLinkReply: boolean;
}

interface ThreadsPreviewCardProps {
  username: string | null;
  topicTag: string;
  previewText: string;
  emptyPlaceholder?: string;
  effectiveMediaType: "TEXT" | "IMAGE";
  images?: ComposerImageItem[];
  failedImageIds?: Record<string, boolean>;
  imgDimensions?: { w: number; h: number } | null;
  onImageLoaded?: (dims: { w: number; h: number }) => void;
  onImageError?: (id: string) => void;
  showSmallImageWarning?: boolean;
  firstUrlInText: string | null;
  activeLinkAttachment: string | null;
  activeLinkPreview: LinkPreviewData | null;
  loadingLinkPreview: boolean;
  isLinkDismissed: boolean;
  linkPreviewImgFailed: boolean;
  linkPreviewFaviconFailed: boolean;
  onLinkPreviewImgError: () => void;
  onLinkPreviewFaviconError: () => void;
  onDismissLinkPreview: () => void;
  onRestoreLinkPreview: () => void;
  onSwitchToLinkCard?: () => void;
  switchToLinkCardTooltip?: string;
  onRestoreImage?: () => void;
  restoreImageLabel?: string;
  replyItems?: PreviewReplyItem[];
}

export const ThreadsPreviewCard = memo(function ThreadsPreviewCard({
  username,
  topicTag,
  previewText,
  emptyPlaceholder = "帖文內容將即時顯示於此...",
  effectiveMediaType,
  images = [],
  failedImageIds = {},
  imgDimensions = null,
  onImageLoaded,
  onImageError,
  showSmallImageWarning = false,
  firstUrlInText,
  activeLinkAttachment,
  activeLinkPreview,
  loadingLinkPreview,
  isLinkDismissed,
  linkPreviewImgFailed,
  linkPreviewFaviconFailed,
  onLinkPreviewImgError,
  onLinkPreviewFaviconError,
  onDismissLinkPreview,
  onRestoreLinkPreview,
  onSwitchToLinkCard,
  switchToLinkCardTooltip = "改用連結卡片",
  onRestoreImage,
  restoreImageLabel = "加入預設圖",
  replyItems = [],
}: ThreadsPreviewCardProps) {
  const segments = useMemo(
    () => (previewText ? splitTextWithHttpUrls(previewText) : []),
    [previewText]
  );

  const nonLinkReplyCount = replyItems.filter((r) => !r.isLinkReply).length;
  const hasLinkReply = replyItems.some((r) => r.isLinkReply);
  const totalChainPosts = 1 + replyItems.length;
  const handle = username ? `@${username}` : "@yvr_journal.ca";

  return (
    <div className="lg:sticky lg:top-0 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-500">
        <span>Threads 即時預覽</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {replyItems.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
              <CornerDownRight className="h-3 w-3" />
              {hasLinkReply && nonLinkReplyCount === 0
                ? "首則留言附連結"
                : `串文共 ${totalChainPosts} 則`}
            </span>
          )}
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
          {effectiveMediaType === "IMAGE" && firstUrlInText && onSwitchToLinkCard && (
            <button
              type="button"
              onClick={onSwitchToLinkCard}
              title={switchToLinkCardTooltip}
              aria-label={switchToLinkCardTooltip}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700"
            >
              <Link2 className="h-3 w-3 shrink-0" />
              <span>改用連結卡片</span>
            </button>
          )}
          {effectiveMediaType === "TEXT" && onRestoreImage && (
            <button
              type="button"
              onClick={onRestoreImage}
              title={restoreImageLabel}
              aria-label={restoreImageLabel}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50/80 px-2 py-0.5 text-[11px] font-medium text-emerald-800 transition hover:border-emerald-300 hover:bg-emerald-100"
            >
              <ImageIcon className="h-3 w-3 shrink-0" />
              <span>{restoreImageLabel}</span>
            </button>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 shadow-xs">
        <div className="flex items-stretch gap-2.5 sm:gap-3">
          <div className="flex shrink-0 flex-col items-center">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
              YVR
            </div>
            {replyItems.length > 0 && (
              <div className="mt-1.5 w-0.5 flex-1 rounded-full bg-slate-200" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="shrink-0 text-xs font-semibold text-slate-900">{handle}</span>
              {topicTag.trim() && (
                <span className="min-w-0 truncate rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                  {topicTag.trim()}
                </span>
              )}
              <span className="ml-auto shrink-0 whitespace-nowrap text-[11px] text-slate-400">
                剛剛
              </span>
            </div>

            <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">
              {previewText ? (
                segments.map((seg, idx) =>
                  seg.isUrl ? (
                    <span key={idx} className="break-all text-sky-600">
                      {seg.text}
                    </span>
                  ) : (
                    <span key={idx}>{seg.text}</span>
                  )
                )
              ) : (
                <span className="text-slate-400">{emptyPlaceholder}</span>
              )}
            </p>

            {/* Link Preview Card */}
            {effectiveMediaType === "TEXT" && activeLinkAttachment && (
              <div className="mt-3">
                {loadingLinkPreview || !activeLinkPreview ? (
                  <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white">
                    <button
                      type="button"
                      onClick={onDismissLinkPreview}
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
                              onError={onLinkPreviewImgError}
                            />
                            <button
                              type="button"
                              onClick={onDismissLinkPreview}
                              title="移除連結預覽卡片"
                              aria-label="移除連結預覽卡片"
                              className="absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-900/75 text-white hover:bg-slate-900"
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
                                  onError={onLinkPreviewFaviconError}
                                />
                              ) : (
                                <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                              )}
                              <span className="truncate">{cardDomain}</span>
                            </div>
                            {!cardImage && (
                              <button
                                type="button"
                                onClick={onDismissLinkPreview}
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
                  onClick={onRestoreLinkPreview}
                  title="恢復連結預覽卡片"
                  aria-label="恢復連結預覽卡片"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
                >
                  <Link2 className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Single Image Preview */}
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
                        onImageLoaded?.({ w: img.naturalWidth, h: img.naturalHeight });
                      }}
                      onError={() => onImageError?.(images[0].id)}
                    />
                  </div>
                )}
                {imgDimensions && !failedImageIds[images[0].id] && (
                  <div className="flex items-center justify-between text-[10px] text-slate-500">
                    <span className="font-mono">
                      原圖尺寸：{imgDimensions.w} × {imgDimensions.h} px
                    </span>
                    {showSmallImageWarning && imgDimensions.w < 600 && (
                      <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
                        <AlertTriangle className="h-3 w-3" /> 來源縮圖偏小
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Multi-Image Carousel Preview */}
            {effectiveMediaType === "IMAGE" && images.length >= 2 && (
              <div className="mt-3 flex gap-2 overflow-x-auto pb-1 snap-x">
                {images.map((img, idx) => (
                  <div
                    key={img.id}
                    className="relative h-44 w-40 shrink-0 snap-start overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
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
                        onError={() => onImageError?.(img.id)}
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
              <span>💬 {replyItems.length}</span>
              <span>🔁 0</span>
              <span>↗</span>
            </div>
          </div>
        </div>

        {/* Connected Thread Chain & First-Reply Link Replies */}
        {replyItems.map((reply, idx) => {
          const isLast = idx === replyItems.length - 1;
          return (
            <div key={reply.key} className="mt-2 flex items-stretch gap-2.5 sm:gap-3">
              <div className="flex shrink-0 flex-col items-center">
                <div
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white ${
                    reply.isLinkReply ? "bg-indigo-600" : "bg-slate-700"
                  }`}
                >
                  {reply.isLinkReply ? <Link2 className="h-3.5 w-3.5" /> : `#${idx + 2}`}
                </div>
                {!isLast && <div className="mt-1.5 w-0.5 flex-1 rounded-full bg-slate-200" />}
              </div>
              <div
                className={`min-w-0 flex-1 rounded-xl border px-3 py-2 ${
                  reply.isLinkReply
                    ? "border-indigo-100 bg-indigo-50/50"
                    : "border-slate-100 bg-slate-50/70"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-800">{handle}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      reply.isLinkReply
                        ? "bg-indigo-100 text-indigo-700"
                        : "bg-slate-200/70 text-slate-600"
                    }`}
                  >
                    {reply.label}
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700">
                  {splitTextWithHttpUrls(reply.text).map((seg, sIdx) =>
                    seg.isUrl ? (
                      <span key={sIdx} className="break-all text-sky-600">
                        {seg.text}
                      </span>
                    ) : (
                      <span key={sIdx}>{seg.text}</span>
                    )
                  )}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});
