import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  CornerDownRight,
  Eraser,
  ExternalLink,
  FileText,
  Globe,
  Image as ImageIcon,
  ImagePlus,
  Link2,
  Loader2,
  MessageSquarePlus,
  Plus,
  Save,
  Send,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  EMOJI_LEVEL_OPTIONS,
  GEMINI_QUICK_REFINE_CHIPS,
  MAX_THREAD_CHAIN_REPLIES,
  PRESET_TOPIC_TAGS,
  type ApprovalItem,
  type Channel,
  type EmojiLevel,
  type LinkPreviewData,
  type PostComposeDraft,
} from "../../shared/types";
import { api } from "../api";
import {
  MAX_THREADS_CAROUSEL_IMAGES,
  prepareImageForThreads,
  type ComposerImageItem,
} from "../imageUpload";
import { buildPreviewContent, extractFirstHttpUrl, splitTextWithHttpUrls } from "../utils";

interface PostEditorModalProps {
  draft: PostComposeDraft | null; // null = compose manual new Threads post
  channels: Channel[];
  defaultEmoji: EmojiLevel;
  username: string | null;
  r2UploadsConfigured: boolean;
  onClose: () => void;
  onPublished: (info?: {
    feedItemId?: string | null;
    publishedFeedItemIds?: string[];
    publishedApprovalIds?: string[];
  }) => void;
  onApprovalUpdated?: (item: ApprovalItem) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function PostEditorModal({
  draft,
  channels,
  defaultEmoji,
  username,
  r2UploadsConfigured,
  onClose,
  onPublished,
  onApprovalUpdated,
  notify,
}: PostEditorModalProps) {
  const [content, setContent] = useState(draft?.content ?? "");
  const [channelId, setChannelId] = useState<string>(draft?.channel_id ?? channels[0]?.id ?? "");
  const [emojiLevel, setEmojiLevel] = useState<EmojiLevel>(
    (draft?.emoji_level ?? defaultEmoji) === "none" ? "none" : "light"
  );
  const [topicTag, setTopicTag] = useState(draft?.topic_tag || DEFAULT_TOPIC_TAG);
  const [topicMenuOpen, setTopicMenuOpen] = useState(false);
  const [mediaType, setMediaType] = useState<"TEXT" | "IMAGE">(draft?.media_type ?? "TEXT");
  const [images, setImages] = useState<ComposerImageItem[]>(() =>
    draft?.image_url?.trim()
      ? [{ id: crypto.randomUUID(), url: draft.image_url.trim(), r2Key: null, sizeKb: null }]
      : []
  );
  const [imageUrlInput, setImageUrlInput] = useState("");
  const [sourceUrl, setSourceUrl] = useState(draft?.source_url ?? "");
  const [includeSourceUrl, setIncludeSourceUrl] = useState<boolean>(
    draft?.include_source_url ?? false
  );
  const [linkInFirstReply, setLinkInFirstReply] = useState<boolean>(
    Boolean(draft?.link_in_first_reply)
  );
  const [threadReplies, setThreadReplies] = useState<Array<{ id: string; text: string }>>([]);
  const [customInstruction, setCustomInstruction] = useState("");
  const [imgDimensions, setImgDimensions] = useState<{ w: number; h: number } | null>(null);
  const [failedImageIds, setFailedImageIds] = useState<Record<string, boolean>>({});

  const [uploadingCount, setUploadingCount] = useState(0);
  const [geminiRefImages, setGeminiRefImages] = useState<ComposerImageItem[]>([]);
  const [uploadingRefCount, setUploadingRefCount] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [activeQuickChip, setActiveQuickChip] = useState<string | null>(null);
  const [manualSourceText, setManualSourceText] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [savingApproval, setSavingApproval] = useState(false);
  const [copiedSourceUrl, setCopiedSourceUrl] = useState(false);
  const [mobilePane, setMobilePane] = useState<"edit" | "preview">("edit");

  const isApprovalMode = Boolean(draft?.approval_id);
  const isFeedMode = Boolean(draft?.feed_item_id);
  const isEventMode = Boolean(draft?.is_event);
  const uploadingImage = uploadingCount > 0;
  const uploadingRefImage = uploadingRefCount > 0;
  const MAX_GEMINI_REF_IMAGES = 4;

  const [dismissedLinkUrls, setDismissedLinkUrls] = useState<Record<string, boolean>>({});
  const [linkPreviewState, setLinkPreviewState] = useState<{
    requestedUrl: string;
    data: LinkPreviewData;
  } | null>(null);
  const [loadingLinkPreview, setLoadingLinkPreview] = useState(false);
  const [linkPreviewImgFailed, setLinkPreviewImgFailed] = useState(false);
  const [linkPreviewFaviconFailed, setLinkPreviewFaviconFailed] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const refFileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCacheRef = useRef<Map<string, LinkPreviewData>>(new Map());
  const imagesRef = useRef<ComposerImageItem[]>([]);
  const geminiRefImagesRef = useRef<ComposerImageItem[]>([]);
  const cleanedUpOnExitRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);
  imagesRef.current = images;
  geminiRefImagesRef.current = geminiRefImages;

  // Safety cleanup of any abandoned temporary R2 images & copy timer if modal unmounts unexpectedly
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (cleanedUpOnExitRef.current) return;
      const keys = [
        ...imagesRef.current.map((img) => img.r2Key),
        ...geminiRefImagesRef.current.map((img) => img.r2Key),
      ];
      for (const key of keys) {
        if (!key) continue;
        void api.deleteUploadedImage({ key }).catch(() => undefined);
      }
    };
  }, []);

  async function handleCopySourceUrl() {
    if (!trimmedSourceUrl) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(trimmedSourceUrl);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = trimmedSourceUrl;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCopiedSourceUrl(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedSourceUrl(false);
      }, 1500);
      notify("success", "已複製連結");
    } catch {
      notify("error", "複製連結失敗，請手動複製");
    }
  }

  const selectedChannel = channels.find((c) => c.id === channelId) ?? null;

  // Live preview automatically prepends 【XX台】 and optionally appends custom/source URL at the end
  const trimmedSourceUrl = sourceUrl.trim();
  const effectiveLinkInFirstReply = Boolean(
    includeSourceUrl && linkInFirstReply && trimmedSourceUrl
  );
  const appendLinkToMainBody = Boolean(
    includeSourceUrl && !linkInFirstReply && trimmedSourceUrl
  );
  const finalPreviewText = buildPreviewContent({
    body: content,
    channelName: selectedChannel?.name ?? null,
    includeSourceUrl: appendLinkToMainBody,
    sourceUrl: trimmedSourceUrl || null,
  });

  const charCount = finalPreviewText.length;
  const isOverLimit = charCount > 500;
  const nonEmptyThreadReplies = threadReplies
    .map((r) => r.text.trim())
    .filter(Boolean)
    .slice(0, MAX_THREAD_CHAIN_REPLIES);
  const hasOverLimitReply = threadReplies.some((r) => r.text.trim().length > 500);
  const previewReplyItems: Array<{
    key: string;
    label: string;
    text: string;
    isLinkReply: boolean;
  }> = [
    ...nonEmptyThreadReplies.map((text, idx) => ({
      key: `reply-${idx}`,
      label: `續篇 #${idx + 2}`,
      text,
      isLinkReply: false,
    })),
    ...(effectiveLinkInFirstReply
      ? [
          {
            key: "first-reply-link",
            label: nonEmptyThreadReplies.length === 0 ? "首則留言連結" : "串文末則連結",
            text: `🔗 ${trimmedSourceUrl}`,
            isLinkReply: true,
          },
        ]
      : []),
  ];
  const totalChainPosts = 1 + previewReplyItems.length;

  function handleAddThreadReply() {
    if (threadReplies.length >= MAX_THREAD_CHAIN_REPLIES) return;
    setThreadReplies((prev) => [...prev, { id: crypto.randomUUID(), text: "" }]);
  }

  function handleUpdateThreadReply(id: string, text: string) {
    setThreadReplies((prev) => prev.map((r) => (r.id === id ? { ...r, text } : r)));
  }

  function handleRemoveThreadReply(id: string) {
    setThreadReplies((prev) => prev.filter((r) => r.id !== id));
  }

  function handleMoveThreadReply(index: number, delta: -1 | 1) {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= threadReplies.length) return;
    setThreadReplies((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIdx, 0, moved);
      return next;
    });
  }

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
            title: domain,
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
  }, [activeLinkAttachment]);

  function handleDismissLinkPreview() {
    if (!detectedLinkUrl) return;
    setDismissedLinkUrls((prev) => ({ ...prev, [detectedLinkUrl]: true }));
  }

  function handleRestoreLinkPreview() {
    if (!detectedLinkUrl) return;
    setDismissedLinkUrls((prev) => {
      const next = { ...prev };
      delete next[detectedLinkUrl];
      return next;
    });
  }

  function cleanupTempUploadKeys(keys: Array<string | null | undefined>) {
    for (const key of keys) {
      if (!key) continue;
      void api.deleteUploadedImage({ key }).catch(() => undefined);
    }
  }

  function handleCloseModal() {
    cleanedUpOnExitRef.current = true;
    // Delete all abandoned temporary R2 images (both post attachments & Gemini reference images)
    cleanupTempUploadKeys([
      ...images.map((img) => img.r2Key),
      ...geminiRefImages.map((img) => img.r2Key),
    ]);
    onClose();
  }

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !topicMenuOpen &&
        !publishing &&
        !regenerating &&
        !uploadingImage &&
        !uploadingRefImage
      ) {
        cleanedUpOnExitRef.current = true;
        cleanupTempUploadKeys([
          ...imagesRef.current.map((img) => img.r2Key),
          ...geminiRefImagesRef.current.map((img) => img.r2Key),
        ]);
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [topicMenuOpen, publishing, regenerating, uploadingImage, uploadingRefImage, onClose]);

  async function handleRefImageFilesSelected(fileList: FileList | File[] | null | undefined) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) {
      notify("error", "請選擇圖片檔案（JPG、PNG、WebP 等）");
      return;
    }
    if (!r2UploadsConfigured) {
      notify("error", "尚未偵測到 R2_PUBLIC_BASE_URL，無法上傳參考圖片");
      return;
    }

    const remainingSlots = MAX_GEMINI_REF_IMAGES - geminiRefImages.length;
    if (remainingSlots <= 0) {
      notify("error", `每次生成最多可附帶 ${MAX_GEMINI_REF_IMAGES} 張 Gemini 參考圖`);
      return;
    }

    const toUpload = files.slice(0, remainingSlots);
    setUploadingRefCount((c) => c + toUpload.length);
    const added: ComposerImageItem[] = [];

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
          notify("error", err instanceof Error ? err.message : "參考圖片上傳失敗");
        } finally {
          setUploadingRefCount((c) => Math.max(0, c - 1));
        }
      }

      if (added.length > 0) {
        setGeminiRefImages((prev) => [...prev, ...added].slice(0, MAX_GEMINI_REF_IMAGES));
        notify("success", `已加入 ${added.length} 張參考圖給 Gemini（生成後將自動自 R2 刪除）`);
      }
    } finally {
      if (refFileInputRef.current) {
        refFileInputRef.current.value = "";
      }
    }
  }

  function handleRemoveRefImage(id: string) {
    const target = geminiRefImages.find((img) => img.id === id);
    if (target?.r2Key) {
      cleanupTempUploadKeys([target.r2Key]);
    }
    setGeminiRefImages((prev) => prev.filter((img) => img.id !== id));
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

  async function handleGenerateManual(overrideInstruction?: string, chipLabel?: string) {
    const targetUrl = sourceUrl.trim();
    const trimmedManual = manualSourceText.trim();
    const trimmedCustom = (overrideInstruction ?? "").trim();
    const currentDraft = content.trim();
    const refKeys = geminiRefImages
      .map((img) => img.r2Key)
      .filter((k): k is string => Boolean(k));

    if (!trimmedManual && !trimmedCustom && refKeys.length === 0) {
      notify("error", "請先輸入文字內容、指令或加入參考圖片");
      return;
    }

    setRegenerating(true);
    setActiveQuickChip(chipLabel ?? null);
    try {
      const res = await api.generateManualPost({
        url: targetUrl || undefined,
        sourceText: trimmedManual || undefined,
        channelId: channelId || null,
        emojiLevel,
        includeSourceUrl: appendLinkToMainBody,
        customInstruction: trimmedCustom || undefined,
        currentContent: currentDraft || undefined,
        referenceImageKeys: refKeys.length > 0 ? refKeys : undefined,
      });
      setContent(res.content);
      if (refKeys.length > 0) {
        setGeminiRefImages([]);
      }
      const refSuffix =
        (res.cleanedReferenceImages ?? 0) > 0
          ? `（已清除 ${res.cleanedReferenceImages} 張 R2 參考圖）`
          : "";
      notify(
        "success",
        chipLabel
          ? `已依「${chipLabel}」重新生成${refSuffix}`
          : `已以 ${res.model} 生成帖文${refSuffix}`
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成帖文失敗");
    } finally {
      setRegenerating(false);
      setActiveQuickChip(null);
    }
  }

  async function handleRegenerate(overrideInstruction?: string, chipLabel?: string) {
    if (!draft?.feed_item_id) {
      await handleGenerateManual(overrideInstruction, chipLabel);
      return;
    }
    const refKeys = geminiRefImages
      .map((img) => img.r2Key)
      .filter((k): k is string => Boolean(k));
    const effectiveInstruction = (overrideInstruction ?? customInstruction).trim();
    const currentDraft = content.trim();
    setRegenerating(true);
    setActiveQuickChip(chipLabel ?? null);
    try {
      const res = await api.generatePostFromFeed(draft.feed_item_id, {
        channelId: channelId || null,
        emojiLevel,
        includeSourceUrl: appendLinkToMainBody,
        customInstruction: effectiveInstruction || undefined,
        currentContent: currentDraft || undefined,
        referenceImageKeys: refKeys.length > 0 ? refKeys : undefined,
      });
      setContent(res.draft.content);
      if (refKeys.length > 0) {
        setGeminiRefImages([]);
      }
      const refSuffix =
        (res.cleanedReferenceImages ?? 0) > 0
          ? `（已清除 ${res.cleanedReferenceImages} 張 R2 參考圖）`
          : "";
      notify(
        "success",
        chipLabel
          ? `已依「${chipLabel}」重新生成${refSuffix}`
          : `已以 Gemini 重新生成${refSuffix}`
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setRegenerating(false);
      setActiveQuickChip(null);
    }
  }

  async function handleSaveApprovalDraft() {
    if (!draft?.approval_id) return;
    if (!content.trim()) {
      notify("error", "請輸入帖文內容");
      return;
    }
    setSavingApproval(true);
    try {
      const finalMediaType = mediaType === "IMAGE" && images.length > 0 ? "IMAGE" : "TEXT";
      const res = await api.updateApproval(draft.approval_id, {
        channel_id: channelId || null,
        content,
        topic_tag: topicTag.trim() || DEFAULT_TOPIC_TAG,
        source_url: trimmedSourceUrl || null,
        include_source_url: includeSourceUrl && Boolean(trimmedSourceUrl),
        link_in_first_reply: effectiveLinkInFirstReply,
        emoji_level: emojiLevel,
        media_type: finalMediaType,
        image_url: finalMediaType === "IMAGE" ? images[0]?.url ?? null : null,
      });
      if (finalMediaType === "IMAGE") {
        // Preserve saved image in R2 if kept on the approval draft
        cleanedUpOnExitRef.current = true;
      }
      if (geminiRefImages.length > 0) {
        cleanupTempUploadKeys(geminiRefImages.map((img) => img.r2Key));
        setGeminiRefImages([]);
        geminiRefImagesRef.current = [];
      }
      onApprovalUpdated?.(res.item);
      notify("success", "已儲存審批草稿修改");
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "儲存審批草稿失敗");
    } finally {
      setSavingApproval(false);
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
    if (hasOverLimitReply) {
      notify("error", "有串文續篇超過 500 字元上限，請縮短後再發佈");
      return;
    }

    setPublishing(true);
    try {
      const finalMediaType = mediaType === "IMAGE" && images.length > 0 ? "IMAGE" : "TEXT";
      const finalUrls = finalMediaType === "IMAGE" ? images.map((img) => img.url) : [];
      const publishRes = await api.publishDirectPost({
        content,
        channel_id: channelId || null,
        approval_id: draft?.approval_id ?? null,
        feed_item_id: draft?.feed_item_id ?? null,
        media_type: finalMediaType,
        image_url: finalUrls[0] ?? null,
        image_urls: finalUrls,
        link_attachment: finalMediaType === "TEXT" ? activeLinkAttachment : null,
        topic_tag: topicTag.trim() || DEFAULT_TOPIC_TAG,
        source_url: trimmedSourceUrl || null,
        include_source_url: appendLinkToMainBody,
        link_in_first_reply: effectiveLinkInFirstReply,
        thread_replies: nonEmptyThreadReplies.length > 0 ? nonEmptyThreadReplies : undefined,
      });
      // If user uploaded temp R2 images but switched back to TEXT before publishing, clean them up
      cleanedUpOnExitRef.current = true;
      if (finalMediaType !== "IMAGE") {
        cleanupTempUploadKeys(images.map((img) => img.r2Key));
      }
      if (geminiRefImages.length > 0) {
        cleanupTempUploadKeys(geminiRefImages.map((img) => img.r2Key));
        setGeminiRefImages([]);
        geminiRefImagesRef.current = [];
      }
      setImages([]);
      imagesRef.current = [];
      const replyErrors = publishRes.replyErrors ?? [];
      const repliesCount = publishRes.publishedRepliesCount ?? 0;
      if (replyErrors.length > 0) {
        notify("error", `主帖已發佈，但部分續篇失敗：${replyErrors[0]}`);
      } else if (repliesCount > 0) {
        if (publishRes.linkReplyPublished && nonEmptyThreadReplies.length === 0) {
          notify("success", "已發佈至 Threads，並於首則留言附上連結！");
        } else {
          notify("success", `已連發串文（共 ${1 + repliesCount} 則）至 Threads！`);
        }
      } else {
        notify(
          "success",
          finalUrls.length >= 2
            ? `已發佈多圖輪播帖文（${finalUrls.length} 張）至 Threads！`
            : "已發佈至 Threads！"
        );
      }
      const publishedIds = [
        ...new Set([
          ...(draft?.feed_item_id ? [draft.feed_item_id] : []),
          ...(publishRes.publishedFeedItemIds ?? []),
        ]),
      ];
      const publishedApprovalIds = [
        ...new Set([
          ...(draft?.approval_id ? [draft.approval_id] : []),
          ...(publishRes.publishedApprovalIds ?? []),
        ]),
      ];
      onPublished({
        feedItemId: draft?.feed_item_id ?? null,
        publishedFeedItemIds: publishedIds,
        publishedApprovalIds,
      });
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "發佈至 Threads 失敗");
    } finally {
      setPublishing(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-6"
      onPaste={handlePaste}
    >
      <div className="flex max-h-[95dvh] sm:max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 sm:px-5 py-3">
          <h2 className="min-w-0 truncate text-sm sm:text-base font-semibold text-slate-900">
            {isApprovalMode
              ? "編輯審批帖文並發佈"
              : isFeedMode
                ? "編輯並發佈 Threads 帖文"
                : "新增 Threads 帖文"}
          </h2>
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
              onClick={handleCloseModal}
              title="關閉"
              aria-label="關閉"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="grid flex-1 grid-cols-1 gap-4 sm:gap-5 overflow-y-auto overscroll-contain p-3.5 sm:p-5 lg:grid-cols-12">
          {/* Left: Editor */}
          <div
            className={`min-w-0 space-y-3.5 lg:col-span-7 ${
              mobilePane === "preview" ? "hidden lg:block" : ""
            }`}
          >
            {isFeedMode && draft?.feed_title && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                <span className="truncate font-medium text-slate-800">{draft.feed_title}</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {isEventMode && (
                    <button
                      type="button"
                      disabled={regenerating}
                      onClick={() => void handleRegenerate()}
                      title="重新生成活動帖文"
                      aria-label="重新生成活動帖文"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {regenerating ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                    </button>
                  )}
                  {(draft.feed_url || draft.source_url) && (
                    <a
                      href={draft.feed_url || draft.source_url || undefined}
                      target="_blank"
                      rel="noreferrer"
                      title="開啟資料來源頁面"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-indigo-600 hover:bg-indigo-50 hover:text-indigo-800"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>
            )}

            {isEventMode ? (
              /* Event Composer Top Row: 分台 + Threads 主題標籤 + 帖文類型（圖示按鈕） */
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_auto] items-end gap-2 sm:gap-2.5">
                <div className="min-w-0">
                  <label className="mb-1 block truncate text-xs font-medium text-slate-600">
                    分台
                  </label>
                  <select
                    value={channelId}
                    onChange={(e) => setChannelId(e.target.value)}
                    className="h-9 sm:h-[34px] w-full rounded-xl border border-slate-300 bg-white px-2 sm:px-2.5 text-xs focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">不指定分台</option>
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="relative min-w-0">
                  <label className="mb-1 flex items-center gap-1 truncate text-xs font-medium text-slate-600">
                    <Tag className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Threads 主題標籤</span>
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
                      className="h-9 sm:h-[34px] w-full rounded-xl border border-slate-300 bg-white pl-2.5 pr-7 text-base sm:text-xs focus:border-slate-900 focus:outline-none"
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label="展開預設主題標籤"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setTopicMenuOpen((open) => !open);
                      }}
                      className="absolute right-1 inline-flex h-6 w-6 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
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

                <div className="shrink-0">
                  <label className="mb-1 flex items-center gap-1 whitespace-nowrap text-xs font-medium text-slate-600">
                    帖文類型
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setMediaType("TEXT")}
                      title="純文字"
                      aria-label="純文字"
                      aria-pressed={mediaType === "TEXT"}
                      className={`inline-flex h-9 w-9 sm:h-[34px] sm:w-[34px] items-center justify-center rounded-xl border transition ${
                        mediaType === "TEXT"
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                      }`}
                    >
                      <FileText className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setMediaType("IMAGE")}
                      title={images.length > 0 ? `附圖片（已加入 ${images.length} 張）` : "附圖片"}
                      aria-label="附圖片"
                      aria-pressed={mediaType === "IMAGE"}
                      className={`relative inline-flex h-9 w-9 sm:h-[34px] sm:w-[34px] items-center justify-center rounded-xl border transition ${
                        mediaType === "IMAGE"
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                      }`}
                    >
                      <ImageIcon className="h-4 w-4" />
                      {images.length > 0 && (
                        <span
                          className={`absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[9px] font-bold ${
                            mediaType === "IMAGE"
                              ? "bg-indigo-500 text-white"
                              : "bg-slate-900 text-white"
                          }`}
                        >
                          {images.length}
                        </span>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">分台</label>
                  <select
                    value={channelId}
                    onChange={(e) => setChannelId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-2 sm:px-2.5 py-2 text-xs focus:border-slate-900 focus:outline-none"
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
                  <label className="mb-1 block text-xs font-medium text-slate-600">Emoji</label>
                  <select
                    value={emojiLevel}
                    onChange={(e) => setEmojiLevel(e.target.value as EmojiLevel)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-2 sm:px-2.5 py-2 text-xs focus:border-slate-900 focus:outline-none"
                  >
                    {EMOJI_LEVEL_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* Unified single Gemini Generate / Regenerate action bar + Gemini reference images (hidden in Event mode) */}
            {!isEventMode && (() => {
              const isManualMode = !isFeedMode;
              const canRunGemini = isFeedMode
                ? true
                : Boolean(manualSourceText.trim()) || geminiRefImages.length > 0;
              const generateTooltip = isFeedMode
                ? "重新生成"
                : content.trim()
                  ? "以 Gemini 重新生成"
                  : "以 Gemini 生成帖文";
              return (
                <div className="space-y-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-2.5">
                  <input
                    ref={refFileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => void handleRefImageFilesSelected(e.target.files)}
                  />

                  {isManualMode ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs font-medium text-indigo-950">
                          資訊詳情／Gemini 指令
                        </label>
                        <div className="flex items-center gap-2">
                          {regenerating && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              生成中...
                            </span>
                          )}
                          {manualSourceText && (
                            <button
                              type="button"
                              onClick={() => setManualSourceText("")}
                              title="清除文字"
                              aria-label="清除文字"
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-indigo-100/70 hover:text-slate-700"
                            >
                              <Eraser className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="flex items-end gap-2">
                        <textarea
                          rows={4}
                          autoFocus
                          value={manualSourceText}
                          onChange={(e) => setManualSourceText(e.target.value)}
                          onKeyDown={(e) => {
                            if (
                              (e.ctrlKey || e.metaKey) &&
                              e.key === "Enter" &&
                              !regenerating &&
                              !uploadingRefImage &&
                              canRunGemini
                            ) {
                              e.preventDefault();
                              void handleRegenerate();
                            }
                          }}
                          placeholder="輸入或貼上新聞、活動、優惠詳情，或直接輸入給 Gemini 的寫作指令..."
                          className="min-w-0 flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-2 text-base sm:text-xs leading-relaxed text-slate-800 focus:border-indigo-500 focus:outline-none"
                        />
                        <div className="flex shrink-0 flex-col gap-1.5">
                          <button
                            type="button"
                            disabled={
                              uploadingRefImage ||
                              regenerating ||
                              !r2UploadsConfigured ||
                              geminiRefImages.length >= MAX_GEMINI_REF_IMAGES
                            }
                            onClick={() => refFileInputRef.current?.click()}
                            title={
                              r2UploadsConfigured
                                ? `加入參考圖片給 Gemini（${geminiRefImages.length}/${MAX_GEMINI_REF_IMAGES}，生成後自動自 R2 刪除）`
                                : "尚未設定 R2_PUBLIC_BASE_URL，無法上傳參考圖片"
                            }
                            aria-label="加入參考圖片給 Gemini"
                            className="relative inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-lg border border-indigo-200 bg-white text-indigo-600 hover:bg-indigo-100/70 disabled:opacity-40"
                          >
                            {uploadingRefImage ? (
                              <Loader2 className="h-4 w-4 sm:h-3.5 sm:w-3.5 animate-spin" />
                            ) : (
                              <ImagePlus className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                            )}
                            {geminiRefImages.length > 0 && (
                              <span className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-indigo-600 px-1 font-mono text-[9px] font-bold text-white">
                                {geminiRefImages.length}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={regenerating || uploadingRefImage || !canRunGemini}
                            onClick={() => void handleRegenerate()}
                            title={generateTooltip}
                            aria-label={generateTooltip}
                            className="inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                          >
                            {regenerating ? (
                              <Loader2 className="h-4 w-4 sm:h-3.5 sm:w-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={customInstruction}
                        onChange={(e) => setCustomInstruction(e.target.value)}
                        onKeyDown={(e) => {
                          if (
                            e.key === "Enter" &&
                            !regenerating &&
                            !uploadingRefImage &&
                            canRunGemini
                          ) {
                            e.preventDefault();
                            void handleRegenerate();
                          }
                        }}
                        placeholder="額外指令"
                        className="min-w-0 flex-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-2 sm:py-1.5 text-base sm:text-xs focus:border-indigo-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={
                          uploadingRefImage ||
                          regenerating ||
                          !r2UploadsConfigured ||
                          geminiRefImages.length >= MAX_GEMINI_REF_IMAGES
                        }
                        onClick={() => refFileInputRef.current?.click()}
                        title={
                          r2UploadsConfigured
                            ? `加入參考圖片給 Gemini（${geminiRefImages.length}/${MAX_GEMINI_REF_IMAGES}，生成後自動自 R2 刪除）`
                            : "尚未設定 R2_PUBLIC_BASE_URL，無法上傳參考圖片"
                        }
                        aria-label="加入參考圖片給 Gemini"
                        className="relative inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-lg border border-indigo-200 bg-white text-indigo-600 hover:bg-indigo-100/70 disabled:opacity-40"
                      >
                        {uploadingRefImage ? (
                          <Loader2 className="h-4 w-4 sm:h-3.5 sm:w-3.5 animate-spin" />
                        ) : (
                          <ImagePlus className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                        )}
                        {geminiRefImages.length > 0 && (
                          <span className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-indigo-600 px-1 font-mono text-[9px] font-bold text-white">
                            {geminiRefImages.length}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={regenerating || uploadingRefImage || !canRunGemini}
                        onClick={() => void handleRegenerate()}
                        title={generateTooltip}
                        aria-label={generateTooltip}
                        className="inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        {regenerating ? (
                          <Loader2 className="h-4 w-4 sm:h-3.5 sm:w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                        )}
                      </button>
                    </div>
                  )}

                  {/* Quick one-click refinement chips (immediately apply targeted edits with Gemini) */}
                  {(!isManualMode || canRunGemini || Boolean(content.trim())) && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {GEMINI_QUICK_REFINE_CHIPS.map((chip) => {
                        const chipEnabled = isManualMode
                          ? canRunGemini || Boolean(content.trim())
                          : canRunGemini;
                        const isRunningChip = regenerating && activeQuickChip === chip.label;
                        return (
                          <button
                            key={chip.label}
                            type="button"
                            disabled={regenerating || uploadingRefImage || !chipEnabled}
                            onClick={() => void handleRegenerate(chip.instruction, chip.label)}
                            title={chip.instruction}
                            className="inline-flex items-center gap-1 rounded-full border border-indigo-200/90 bg-white/90 px-2.5 py-1 text-[11px] font-medium text-indigo-800 transition hover:border-indigo-400 hover:bg-indigo-100/70 disabled:opacity-40"
                          >
                            {isRunningChip ? (
                              <Loader2 className="h-3 w-3 animate-spin text-indigo-600" />
                            ) : (
                              <Sparkles className="h-2.5 w-2.5 text-indigo-500" />
                            )}
                            <span>{chip.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {(geminiRefImages.length > 0 || uploadingRefImage) && (
                    <div className="space-y-1.5 border-t border-indigo-100/90 pt-2">
                      <div className="flex items-center justify-between text-[11px] text-indigo-800/80">
                        <span>
                          {uploadingRefImage
                            ? `上傳參考圖中（尚餘 ${uploadingRefCount} 張）...`
                            : `Gemini 參考圖（${geminiRefImages.length}/${MAX_GEMINI_REF_IMAGES} · 生成後自動清除 R2）`}
                        </span>
                      </div>
                      {geminiRefImages.length > 0 && (
                        <div className="flex gap-2 overflow-x-auto pb-0.5">
                          {geminiRefImages.map((img, idx) => (
                            <div
                              key={img.id}
                              className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-indigo-200 bg-white"
                            >
                              <img
                                src={img.url}
                                alt={`參考圖 ${idx + 1}`}
                                className="h-full w-full object-cover"
                              />
                              <button
                                type="button"
                                onClick={() => handleRemoveRefImage(img.id)}
                                title="移除此參考圖"
                                aria-label={`移除第 ${idx + 1} 張參考圖`}
                                className="absolute right-0.5 top-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/75 text-white hover:bg-rose-600"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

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
                placeholder={
                  isFeedMode
                    ? "輸入或由 Gemini 生成 Threads 帖文內容（亦可直接貼上截圖）..."
                    : "點擊上方 ✨ 由 Gemini 生成帖文，或直接手動撰寫內容（亦可貼上截圖）..."
                }
                className={`w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm leading-relaxed focus:outline-none ${
                  isOverLimit
                    ? "border-rose-400 focus:border-rose-600"
                    : "border-slate-300 focus:border-slate-900"
                }`}
              />
            </div>

            {/* Thread Chain (串文連發) */}
            <div className="space-y-2">
              {threadReplies.length === 0 ? (
                <button
                  type="button"
                  onClick={handleAddThreadReply}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 px-3 py-2 text-xs font-medium text-slate-600 transition hover:border-slate-400 hover:bg-slate-100 hover:text-slate-900"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  新增串文續篇（連發多則回覆，最多 {MAX_THREAD_CHAIN_REPLIES} 則）
                </button>
              ) : (
                <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 sm:p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                      <CornerDownRight className="h-3.5 w-3.5 text-indigo-600" />
                      串文續篇（{threadReplies.length}/{MAX_THREAD_CHAIN_REPLIES}）
                    </span>
                    <button
                      type="button"
                      disabled={threadReplies.length >= MAX_THREAD_CHAIN_REPLIES}
                      onClick={handleAddThreadReply}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                    >
                      <Plus className="h-3 w-3" />
                      新增續篇
                    </button>
                  </div>

                  {threadReplies.map((reply, idx) => {
                    const replyLen = reply.text.trim().length;
                    const replyOver = replyLen > 500;
                    return (
                      <div
                        key={reply.id}
                        className="rounded-xl border border-slate-200 bg-white p-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                              #{idx + 2}
                            </span>
                            續篇回覆
                          </span>
                          <div className="flex items-center gap-1">
                            <span
                              className={`mr-1 font-mono text-[11px] ${
                                replyOver
                                  ? "font-semibold text-rose-600"
                                  : replyLen > 450
                                    ? "text-amber-600"
                                    : "text-slate-400"
                              }`}
                            >
                              {replyLen}/500
                            </span>
                            {threadReplies.length > 1 && (
                              <>
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => handleMoveThreadReply(idx, -1)}
                                  title="上移"
                                  aria-label={`上移續篇 #${idx + 2}`}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30"
                                >
                                  <ArrowUp className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === threadReplies.length - 1}
                                  onClick={() => handleMoveThreadReply(idx, 1)}
                                  title="下移"
                                  aria-label={`下移續篇 #${idx + 2}`}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30"
                                >
                                  <ArrowDown className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveThreadReply(reply.id)}
                              title="移除此續篇"
                              aria-label={`移除續篇 #${idx + 2}`}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        <textarea
                          rows={3}
                          value={reply.text}
                          onChange={(e) => handleUpdateThreadReply(reply.id, e.target.value)}
                          placeholder={`輸入第 ${idx + 2} 則串文內容（將自動回覆在上一則下方）...`}
                          className={`w-full rounded-lg border px-3 py-2 text-base sm:text-xs leading-relaxed focus:outline-none ${
                            replyOver
                              ? "border-rose-400 focus:border-rose-600"
                              : "border-slate-200 focus:border-slate-900"
                          }`}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Customizable Post URL & 3-way Placement Selector */}
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                  <Link2 className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                  <span>連結位置</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                    {(
                      [
                        { id: "none", label: "不附連結" },
                        { id: "body", label: "附於文末" },
                        { id: "first_reply", label: "首則留言" },
                      ] as const
                    ).map((opt) => {
                      const active =
                        opt.id === "none"
                          ? !includeSourceUrl || !trimmedSourceUrl
                          : opt.id === "body"
                            ? includeSourceUrl && !linkInFirstReply && Boolean(trimmedSourceUrl)
                            : includeSourceUrl && linkInFirstReply && Boolean(trimmedSourceUrl);
                      const disabled = opt.id !== "none" && !trimmedSourceUrl;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            if (opt.id === "none") {
                              setIncludeSourceUrl(false);
                              setLinkInFirstReply(false);
                            } else if (opt.id === "body") {
                              setIncludeSourceUrl(true);
                              setLinkInFirstReply(false);
                            } else {
                              setIncludeSourceUrl(true);
                              setLinkInFirstReply(true);
                            }
                          }}
                          className={`rounded-md px-2 py-1 text-[11px] font-medium transition disabled:opacity-40 ${
                            active
                              ? opt.id === "first_reply"
                                ? "bg-indigo-600 text-white shadow-2xs"
                                : "bg-slate-900 text-white shadow-2xs"
                              : "text-slate-600 hover:text-slate-900"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                  {trimmedSourceUrl && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => void handleCopySourceUrl()}
                        title={copiedSourceUrl ? "已複製連結" : "複製連結"}
                        aria-label="複製連結"
                        className="rounded-md p-1 text-slate-400 hover:bg-slate-200/70 hover:text-indigo-600"
                      >
                        {copiedSourceUrl ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      {/^https?:\/\//i.test(trimmedSourceUrl) && (
                        <a
                          href={trimmedSourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="開啟連結"
                          aria-label="開啟連結"
                          className="rounded-md p-1 text-slate-400 hover:bg-slate-200/70 hover:text-indigo-600"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className="relative flex items-center">
                <input
                  type="url"
                  value={sourceUrl}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setSourceUrl(nextVal);
                    const trimmed = nextVal.trim();
                    if (!trimmed) {
                      setIncludeSourceUrl(false);
                    } else if (/^https?:\/\//i.test(trimmed)) {
                      setIncludeSourceUrl(true);
                    }
                  }}
                  placeholder="貼上或自訂網址（https://...），可放文末或首則留言"
                  className="w-full rounded-lg border border-slate-300 bg-white pl-3 pr-8 py-1.5 font-mono text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                />
                {sourceUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setSourceUrl("");
                      setIncludeSourceUrl(false);
                      setLinkInFirstReply(false);
                    }}
                    title="清除網址"
                    aria-label="清除網址"
                    className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {effectiveLinkInFirstReply && (
                <p className="flex items-center gap-1 text-[11px] text-indigo-700">
                  <CornerDownRight className="h-3 w-3 shrink-0" />
                  主帖不放外部連結（保留 500 字空間與觸及率），發佈後自動於回覆貼上連結
                </p>
              )}
            </div>

            {/* Topic Tag & Media Type (rendered below in non-Event mode; Event mode places them beside 分台) */}
            {!isEventMode && (
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
                <div className="relative min-w-0">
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
                      className="h-9 sm:h-[34px] w-full rounded-xl border border-slate-300 bg-white pl-3 pr-8 text-base sm:text-xs focus:border-slate-900 focus:outline-none"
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
                <div className="shrink-0">
                  <label className="mb-1 flex items-center gap-1 whitespace-nowrap text-xs font-medium text-slate-600">
                    帖文類型
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setMediaType("TEXT")}
                      title="純文字"
                      aria-label="純文字"
                      aria-pressed={mediaType === "TEXT"}
                      className={`inline-flex h-9 w-9 sm:h-[34px] sm:w-[34px] items-center justify-center rounded-xl border transition ${
                        mediaType === "TEXT"
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                      }`}
                    >
                      <FileText className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setMediaType("IMAGE")}
                      title={images.length > 0 ? `附圖片（已加入 ${images.length} 張）` : "附圖片"}
                      aria-label="附圖片"
                      aria-pressed={mediaType === "IMAGE"}
                      className={`relative inline-flex h-9 w-9 sm:h-[34px] sm:w-[34px] items-center justify-center rounded-xl border transition ${
                        mediaType === "IMAGE"
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                      }`}
                    >
                      <ImageIcon className="h-4 w-4" />
                      {images.length > 0 && (
                        <span
                          className={`absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[9px] font-bold ${
                            mediaType === "IMAGE"
                              ? "bg-indigo-500 text-white"
                              : "bg-slate-900 text-white"
                          }`}
                        >
                          {images.length}
                        </span>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {mediaType === "IMAGE" && (
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                {/* Multi-file Local R2 Upload Dropzone */}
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
                    dragActive
                      ? "border-indigo-500 bg-indigo-50"
                      : "border-slate-300 bg-white"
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

                {/* Uploaded / Added Images Strip */}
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
                            className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/75 text-white hover:bg-rose-600"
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
                                className="inline-flex h-5 w-5 items-center justify-center rounded bg-slate-900/70 text-white hover:bg-slate-900 disabled:opacity-30"
                              >
                                <ChevronLeft className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === images.length - 1}
                                onClick={() => handleMoveImage(idx, 1)}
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
                      className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-base sm:text-xs focus:border-slate-900 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={
                        !imageUrlInput.trim() || images.length >= MAX_THREADS_CAROUSEL_IMAGES
                      }
                      onClick={handleAddImageUrl}
                      title="加入圖片網址"
                      aria-label="加入圖片網址"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right: Live Threads Preview */}
          <div
            className={`min-w-0 lg:col-span-5 ${
              mobilePane === "edit" ? "hidden lg:block" : ""
            }`}
          >
            <div className="lg:sticky lg:top-0 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 sm:p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-500">
                <span>Threads 即時預覽</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {previewReplyItems.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                      <CornerDownRight className="h-3 w-3" />
                      {effectiveLinkInFirstReply && nonEmptyThreadReplies.length === 0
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
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 shadow-xs">
                <div className="flex items-stretch gap-3">
                  <div className="flex shrink-0 flex-col items-center">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
                      YVR
                    </div>
                    {previewReplyItems.length > 0 && (
                      <div className="mt-1.5 w-0.5 flex-1 rounded-full bg-slate-200" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="shrink-0 text-xs font-semibold text-slate-900">
                        {username ? `@${username}` : "@yvr_journal.ca"}
                      </span>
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
                        <span className="text-slate-400">帖文內容將即時顯示於此...</span>
                      )}
                    </p>

                    {effectiveMediaType === "TEXT" && activeLinkAttachment && (
                      <div className="mt-3">
                        {loadingLinkPreview || !activeLinkPreview ? (
                          <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-white">
                            <button
                              type="button"
                              onClick={handleDismissLinkPreview}
                              title="移除連結預覽卡片"
                              aria-label="移除連結預覽卡片"
                              className="absolute right-2 top-2 z-10 inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/70 text-white hover:bg-slate-900"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                            <div className="h-36 w-full animate-pulse bg-slate-100" />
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
                                      className="max-h-52 w-full object-cover"
                                      onError={() => setLinkPreviewImgFailed(true)}
                                    />
                                    <button
                                      type="button"
                                      onClick={handleDismissLinkPreview}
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
                                        onClick={handleDismissLinkPreview}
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
                          onClick={handleRestoreLinkPreview}
                          title="恢復連結預覽卡片"
                          aria-label="恢復連結預覽卡片"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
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
                              className="max-h-60 w-auto max-w-full object-contain"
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
                            {imgDimensions.w < 600 && (
                              <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
                                <AlertTriangle className="h-3 w-3" /> 來源縮圖偏小
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {effectiveMediaType === "IMAGE" && images.length >= 2 && (
                      <div className="mt-3 flex gap-2 overflow-x-auto pb-1 snap-x">
                        {images.map((img, idx) => (
                          <div
                            key={img.id}
                            className="relative h-48 w-44 shrink-0 snap-start overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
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
                      <span>💬 {previewReplyItems.length}</span>
                      <span>🔁 0</span>
                      <span>↗</span>
                    </div>
                  </div>
                </div>

                {/* Connected Thread Chain & First-Reply Link Preview */}
                {previewReplyItems.map((reply, idx) => {
                  const isLast = idx === previewReplyItems.length - 1;
                  return (
                    <div key={reply.key} className="mt-2 flex items-stretch gap-3">
                      <div className="flex shrink-0 flex-col items-center">
                        <div
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white ${
                            reply.isLinkReply ? "bg-indigo-600" : "bg-slate-700"
                          }`}
                        >
                          {reply.isLinkReply ? <Link2 className="h-3.5 w-3.5" /> : `#${idx + 2}`}
                        </div>
                        {!isLast && (
                          <div className="mt-1.5 w-0.5 flex-1 rounded-full bg-slate-200" />
                        )}
                      </div>
                      <div
                        className={`min-w-0 flex-1 rounded-xl border px-3 py-2 ${
                          reply.isLinkReply
                            ? "border-indigo-100 bg-indigo-50/50"
                            : "border-slate-100 bg-slate-50/70"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-slate-800">
                            {username ? `@${username}` : "@yvr_journal.ca"}
                          </span>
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
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-3.5 sm:px-5 py-3">
          <button
            type="button"
            disabled={publishing || savingApproval}
            onClick={handleCloseModal}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            取消
          </button>
          {isApprovalMode && (
            <button
              type="button"
              disabled={publishing || savingApproval || uploadingImage || !content.trim()}
              onClick={() => void handleSaveApprovalDraft()}
              title="儲存修改回審批清單（稍後再發佈）"
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
            >
              {savingApproval ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              儲存草稿
            </button>
          )}
          <button
            type="button"
            disabled={
              publishing ||
              savingApproval ||
              uploadingImage ||
              isOverLimit ||
              hasOverLimitReply ||
              !content.trim()
            }
            onClick={() => void handlePublish()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {publishing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            {publishing
              ? totalChainPosts > 1
                ? "連發串文中..."
                : "發佈中..."
              : totalChainPosts === 1
                ? "發佈至 Threads"
                : effectiveLinkInFirstReply && nonEmptyThreadReplies.length === 0
                  ? "發佈＋首則留言連結"
                  : `連發串文（共 ${totalChainPosts} 則）`}
          </button>
        </div>
      </div>
    </div>
  );
}
