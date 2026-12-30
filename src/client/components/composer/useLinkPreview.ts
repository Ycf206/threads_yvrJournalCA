import { useCallback, useEffect, useState } from "react";
import type { LinkPreviewData } from "../../../shared/types";
import { api } from "../../api";

const MAX_CACHE_ENTRIES = 60;
// Module-level LRU cache shared across editor sessions & modal switches to avoid duplicate Worker calls
const globalLinkPreviewCache = new Map<string, LinkPreviewData>();

function readCachedPreview(url: string): LinkPreviewData | undefined {
  const hit = globalLinkPreviewCache.get(url);
  if (!hit) return undefined;
  // Refresh LRU recency
  globalLinkPreviewCache.delete(url);
  globalLinkPreviewCache.set(url, hit);
  return hit;
}

function writeCachedPreview(url: string, data: LinkPreviewData): void {
  if (globalLinkPreviewCache.has(url)) {
    globalLinkPreviewCache.delete(url);
  }
  globalLinkPreviewCache.set(url, data);
  if (globalLinkPreviewCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = globalLinkPreviewCache.keys().next().value;
    if (oldestKey) globalLinkPreviewCache.delete(oldestKey);
  }
}

export interface UseLinkPreviewOptions {
  /** First detected HTTP(S) URL in the main post body, or null */
  detectedUrl: string | null;
  /** Whether link preview attachment is eligible (e.g. effectiveMediaType === "TEXT") */
  enabled: boolean;
  /** Optional fallback title if metadata fetch fails */
  fallbackTitle?: string;
  /** Optional fallback image URL if metadata fetch fails */
  fallbackImageUrl?: string | null;
}

const BOT_CHECK_TITLE_RE =
  /^(?:verify your identity|robot or human|just a moment\.{0,3}|attention required!?|access denied|sorry!\s*something went wrong|captcha|security check|are you a robot\??|pardon our interruption)$/i;

function applyPreviewFallbacks(
  preview: LinkPreviewData,
  fallbackTitle?: string,
  fallbackImageUrl?: string | null
): LinkPreviewData {
  const cleanFallbackTitle = fallbackTitle?.trim() || "";
  const cleanFallbackImage = fallbackImageUrl?.trim() || null;
  const rawTitle = (preview.title || "").trim();
  const isBlockedTitle =
    !rawTitle ||
    BOT_CHECK_TITLE_RE.test(rawTitle) ||
    rawTitle.toLowerCase() === (preview.domain || "").toLowerCase();

  return {
    ...preview,
    title: isBlockedTitle && cleanFallbackTitle ? cleanFallbackTitle : rawTitle || cleanFallbackTitle || preview.domain,
    imageUrl: preview.imageUrl || cleanFallbackImage,
  };
}

export function useLinkPreview({
  detectedUrl,
  enabled,
  fallbackTitle,
  fallbackImageUrl,
}: UseLinkPreviewOptions) {
  const [dismissedLinkUrls, setDismissedLinkUrls] = useState<Record<string, boolean>>({});
  const [linkPreviewState, setLinkPreviewState] = useState<{
    requestedUrl: string;
    data: LinkPreviewData;
  } | null>(null);
  const [loadingLinkPreview, setLoadingLinkPreview] = useState(false);
  const [linkPreviewImgFailed, setLinkPreviewImgFailed] = useState(false);
  const [linkPreviewFaviconFailed, setLinkPreviewFaviconFailed] = useState(false);

  const detectedLinkUrl = enabled ? detectedUrl : null;
  const isLinkDismissed = Boolean(detectedLinkUrl && dismissedLinkUrls[detectedLinkUrl]);
  const activeLinkAttachment =
    enabled && detectedLinkUrl && !isLinkDismissed ? detectedLinkUrl : null;

  const activeLinkPreview =
    activeLinkAttachment && linkPreviewState?.requestedUrl === activeLinkAttachment
      ? linkPreviewState.data
      : null;

  useEffect(() => {
    if (!activeLinkAttachment) {
      setLoadingLinkPreview(false);
      return;
    }

    const cached = readCachedPreview(activeLinkAttachment);
    if (cached) {
      const mergedCached = applyPreviewFallbacks(cached, fallbackTitle, fallbackImageUrl);
      setLinkPreviewState({ requestedUrl: activeLinkAttachment, data: mergedCached });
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
        const merged = applyPreviewFallbacks(res.preview, fallbackTitle, fallbackImageUrl);
        writeCachedPreview(activeLinkAttachment, merged);
        setLinkPreviewState({ requestedUrl: activeLinkAttachment, data: merged });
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
            title: fallbackTitle?.trim() || domain,
            description: null,
            imageUrl: fallbackImageUrl ?? null,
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
  }, [activeLinkAttachment, fallbackTitle, fallbackImageUrl]);

  const dismissLinkPreview = useCallback(() => {
    if (!detectedLinkUrl) return;
    setDismissedLinkUrls((prev) => ({ ...prev, [detectedLinkUrl]: true }));
  }, [detectedLinkUrl]);

  const restoreLinkPreview = useCallback(() => {
    if (!detectedLinkUrl) return;
    setDismissedLinkUrls((prev) => {
      const next = { ...prev };
      delete next[detectedLinkUrl];
      return next;
    });
  }, [detectedLinkUrl]);

  const resetDismissed = useCallback(() => {
    setDismissedLinkUrls({});
  }, []);

  return {
    detectedLinkUrl,
    isLinkDismissed,
    activeLinkAttachment,
    activeLinkPreview,
    loadingLinkPreview,
    linkPreviewImgFailed,
    linkPreviewFaviconFailed,
    setLinkPreviewImgFailed,
    setLinkPreviewFaviconFailed,
    dismissLinkPreview,
    restoreLinkPreview,
    resetDismissed,
  };
}
