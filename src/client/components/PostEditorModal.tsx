import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Check,
  CornerDownRight,
  Eraser,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Link2,
  Loader2,
  MessageSquarePlus,
  Plus,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  MAX_THREAD_CHAIN_REPLIES,
  type ApprovalItem,
  type Channel,
  type PostComposeDraft,
} from "../../shared/types";
import { api } from "../api";
import { prepareImageForThreads, type ComposerImageItem } from "../imageUpload";
import {
  buildPreviewContent,
  extractFirstHttpUrl,
  formatVancouverTime,
  toDateTimeLocalValue,
} from "../utils";
import { CharCapacityBar } from "./composer/CharCapacityBar";
import { ComposerLinkBar } from "./composer/ComposerLinkBar";
import { ComposerMediaManager } from "./composer/ComposerMediaManager";
import { ThreadsPreviewCard, type PreviewReplyItem } from "./composer/ThreadsPreviewCard";
import { TopicTagCombobox } from "./composer/TopicTagCombobox";
import {
  cleanupTempUploadKeys,
  useComposerMedia,
  useContentHistory,
  useIsDesktop,
} from "./composer/useComposerMedia";
import { useLinkPreview } from "./composer/useLinkPreview";

type ActiveToolPanel = "ai" | "link" | "media" | "thread" | null;

const MANUAL_DRAFT_STORAGE_KEY = "yvr_manual_post_draft_v1";
const MAX_GEMINI_REF_IMAGES = 4;

interface SavedManualDraft {
  content: string;
  manualSourceText: string;
  sourceUrl: string;
  includeSourceUrl: boolean;
  linkInFirstReply: boolean;
  channelId: string;
  topicTag: string;
  threadReplies: string[];
  savedAt: number;
}

function readSavedManualDraft(): SavedManualDraft | null {
  try {
    const raw = window.sessionStorage.getItem(MANUAL_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedManualDraft>;
    const hasContent =
      Boolean(parsed.content?.trim()) ||
      Boolean(parsed.manualSourceText?.trim()) ||
      Boolean(parsed.threadReplies?.some((t) => t?.trim()));
    if (!hasContent) return null;
    return {
      content: String(parsed.content ?? ""),
      manualSourceText: String(parsed.manualSourceText ?? ""),
      sourceUrl: String(parsed.sourceUrl ?? ""),
      includeSourceUrl: Boolean(parsed.includeSourceUrl),
      linkInFirstReply: Boolean(parsed.linkInFirstReply),
      channelId: String(parsed.channelId ?? ""),
      topicTag: String(parsed.topicTag ?? DEFAULT_TOPIC_TAG),
      threadReplies: Array.isArray(parsed.threadReplies)
        ? parsed.threadReplies.map((t) => String(t ?? "")).slice(0, MAX_THREAD_CHAIN_REPLIES)
        : [],
      savedAt: Number(parsed.savedAt ?? Date.now()),
    };
  } catch {
    return null;
  }
}

function clearSavedManualDraft(): void {
  try {
    window.sessionStorage.removeItem(MANUAL_DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

interface PostEditorModalProps {
  draft: PostComposeDraft | null; // null = compose manual new Threads post
  channels: Channel[];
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
  username,
  r2UploadsConfigured,
  onClose,
  onPublished,
  onApprovalUpdated,
  notify,
}: PostEditorModalProps) {
  const isApprovalMode = Boolean(draft?.approval_id);
  const isFeedMode = Boolean(draft?.feed_item_id);
  const isEventMode = Boolean(draft?.is_event);
  const isManualMode = !isFeedMode;

  const [content, setContent] = useState(draft?.content ?? "");
  const [channelId, setChannelId] = useState<string>(draft?.channel_id ?? channels[0]?.id ?? "");
  const [topicTag, setTopicTag] = useState(draft?.topic_tag || DEFAULT_TOPIC_TAG);
  const [mediaType, setMediaType] = useState<"TEXT" | "IMAGE">(draft?.media_type ?? "TEXT");
  const [sourceUrl, setSourceUrl] = useState(draft?.source_url ?? "");
  const [includeSourceUrl, setIncludeSourceUrl] = useState<boolean>(
    draft?.include_source_url ?? false
  );
  const [linkInFirstReply, setLinkInFirstReply] = useState<boolean>(
    Boolean(draft?.link_in_first_reply)
  );
  const [threadReplies, setThreadReplies] = useState<Array<{ id: string; text: string }>>(() =>
    Array.isArray(draft?.thread_replies) && draft.thread_replies.length > 0
      ? draft.thread_replies
          .slice(0, MAX_THREAD_CHAIN_REPLIES)
          .map((text) => ({ id: crypto.randomUUID(), text }))
      : []
  );
  const [customInstruction, setCustomInstruction] = useState("");
  const [manualSourceText, setManualSourceText] = useState("");

  // Collapsible toolbar panel state: Manual mode starts with AI panel open; Feed/Approval/Event/Roundup start content-first
  const [activePanel, setActivePanel] = useState<ActiveToolPanel>(() =>
    isManualMode && !draft?.content?.trim() ? "ai" : null
  );

  // Recoverable session draft for manual mode
  const [recoverableDraft, setRecoverableDraft] = useState<SavedManualDraft | null>(() =>
    isManualMode && !draft?.content?.trim() ? readSavedManualDraft() : null
  );
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const [geminiRefImages, setGeminiRefImages] = useState<ComposerImageItem[]>([]);
  const [uploadingRefCount, setUploadingRefCount] = useState(0);
  const [regenerating, setRegenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [schedulePickerOpen, setSchedulePickerOpen] = useState(false);
  const [scheduleDateTime, setScheduleDateTime] = useState(() => toDateTimeLocalValue(undefined, 30));
  const [savingApproval, setSavingApproval] = useState(false);
  const [mobilePane, setMobilePane] = useState<"edit" | "preview">("edit");

  const refFileInputRef = useRef<HTMLInputElement | null>(null);
  const geminiRefImagesRef = useRef<ComposerImageItem[]>([]);
  geminiRefImagesRef.current = geminiRefImages;

  const isDesktop = useIsDesktop();
  const uploadingRefImage = uploadingRefCount > 0;

  const history = useContentHistory(draft?.content ?? "", 5);

  const handleImagesAdded = useCallback(() => {
    setMediaType("IMAGE");
    setActivePanel("media");
  }, []);

  const media = useComposerMedia({
    initialImageUrl: draft?.image_url,
    initialImageUrls: draft?.image_urls,
    r2UploadsConfigured,
    onImagesAdded: handleImagesAdded,
    notify,
  });

  // Clean up abandoned Gemini reference images on unexpected unmount
  useEffect(() => {
    return () => {
      if (geminiRefImagesRef.current.length > 0) {
        cleanupTempUploadKeys(geminiRefImagesRef.current.map((img) => img.r2Key));
      }
    };
  }, []);

  // Auto-save manual compose draft to sessionStorage (debounced 350ms)
  useEffect(() => {
    if (!isManualMode) return;
    const hasData =
      Boolean(content.trim()) ||
      Boolean(manualSourceText.trim()) ||
      threadReplies.some((r) => Boolean(r.text.trim()));
    const timer = window.setTimeout(() => {
      if (!hasData) {
        clearSavedManualDraft();
        return;
      }
      try {
        const payload: SavedManualDraft = {
          content,
          manualSourceText,
          sourceUrl,
          includeSourceUrl,
          linkInFirstReply,
          channelId,
          topicTag,
          threadReplies: threadReplies.map((r) => r.text),
          savedAt: Date.now(),
        };
        window.sessionStorage.setItem(MANUAL_DRAFT_STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Ignore quota errors
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    isManualMode,
    content,
    manualSourceText,
    sourceUrl,
    includeSourceUrl,
    linkInFirstReply,
    channelId,
    topicTag,
    threadReplies,
  ]);

  const selectedChannel = useMemo(
    () => channels.find((c) => c.id === channelId) ?? null,
    [channels, channelId]
  );

  const trimmedSourceUrl = sourceUrl.trim();
  const effectiveLinkInFirstReply = Boolean(
    includeSourceUrl && linkInFirstReply && trimmedSourceUrl
  );
  const appendLinkToMainBody = Boolean(
    includeSourceUrl && !linkInFirstReply && trimmedSourceUrl
  );

  const finalPreviewText = useMemo(
    () =>
      buildPreviewContent({
        body: content,
        channelName: selectedChannel?.name ?? null,
        includeSourceUrl: appendLinkToMainBody,
        sourceUrl: trimmedSourceUrl || null,
      }),
    [content, selectedChannel?.name, appendLinkToMainBody, trimmedSourceUrl]
  );

  // Defer preview text updates so typing remains 60fps even with long text & link cards
  const deferredPreviewText = useDeferredValue(finalPreviewText);

  const charCount = finalPreviewText.length;
  const isOverLimit = charCount > 500;
  const nonEmptyThreadReplies = useMemo(
    () =>
      threadReplies
        .map((r) => r.text.trim())
        .filter(Boolean)
        .slice(0, MAX_THREAD_CHAIN_REPLIES),
    [threadReplies]
  );
  const hasOverLimitReply = threadReplies.some((r) => r.text.trim().length > 500);

  const previewReplyItems = useMemo<PreviewReplyItem[]>(
    () => [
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
    ],
    [nonEmptyThreadReplies, effectiveLinkInFirstReply, trimmedSourceUrl]
  );
  const totalChainPosts = 1 + previewReplyItems.length;

  const effectiveMediaType: "TEXT" | "IMAGE" =
    mediaType === "IMAGE" && media.images.length > 0 ? "IMAGE" : "TEXT";

  const firstUrlInText = useMemo(
    () => extractFirstHttpUrl(deferredPreviewText),
    [deferredPreviewText]
  );

  const linkPreview = useLinkPreview({
    detectedUrl: firstUrlInText,
    enabled: effectiveMediaType === "TEXT",
    fallbackTitle: draft?.feed_title ?? undefined,
  });

  const hasUnsavedChanges = useMemo(() => {
    const hasNewTempImage = media.images.some((img) => Boolean(img.r2Key));
    const hasReplies = threadReplies.some((r) => Boolean(r.text.trim()));
    if (isManualMode) {
      return (
        Boolean(content.trim()) ||
        Boolean(manualSourceText.trim()) ||
        hasNewTempImage ||
        hasReplies
      );
    }
    return content !== (draft?.content ?? "") || hasNewTempImage || hasReplies;
  }, [isManualMode, content, manualSourceText, media.images, threadReplies, draft?.content]);

  const forceCloseModal = useCallback(() => {
    media.markCommitted();
    cleanupTempUploadKeys([
      ...media.imagesRef.current.map((img) => img.r2Key),
      ...geminiRefImagesRef.current.map((img) => img.r2Key),
    ]);
    geminiRefImagesRef.current = [];
    onClose();
  }, [media, onClose]);

  const requestCloseModal = useCallback(() => {
    if (publishing || savingApproval) return;
    if (hasUnsavedChanges && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    forceCloseModal();
  }, [publishing, savingApproval, hasUnsavedChanges, confirmDiscard, forceCloseModal]);

  // Reset inline discard confirmation if user starts typing again
  useEffect(() => {
    if (confirmDiscard) setConfirmDiscard(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, manualSourceText, threadReplies]);

  function handleRestoreSavedDraft() {
    if (!recoverableDraft) return;
    setContent(recoverableDraft.content);
    setManualSourceText(recoverableDraft.manualSourceText);
    setSourceUrl(recoverableDraft.sourceUrl);
    setIncludeSourceUrl(recoverableDraft.includeSourceUrl);
    setLinkInFirstReply(recoverableDraft.linkInFirstReply);
    if (recoverableDraft.channelId) setChannelId(recoverableDraft.channelId);
    if (recoverableDraft.topicTag) setTopicTag(recoverableDraft.topicTag);
    if (recoverableDraft.threadReplies.length > 0) {
      setThreadReplies(
        recoverableDraft.threadReplies.map((text) => ({ id: crypto.randomUUID(), text }))
      );
    }
    if (recoverableDraft.content.trim()) {
      history.resetHistory(recoverableDraft.content);
    }
    setRecoverableDraft(null);
    notify("info", "已恢復上次未發佈的手動草稿");
  }

  function handleDismissSavedDraft() {
    clearSavedManualDraft();
    setRecoverableDraft(null);
  }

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

  async function handleGenerateManual(overrideInstruction?: string) {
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
    try {
      const res = await api.generateManualPost({
        url: targetUrl || undefined,
        sourceText: trimmedManual || undefined,
        channelId: channelId || null,
        includeSourceUrl: appendLinkToMainBody,
        customInstruction: trimmedCustom || undefined,
        currentContent: currentDraft || undefined,
        referenceImageKeys: refKeys.length > 0 ? refKeys : undefined,
      });
      history.recordVersion(content, res.content);
      setContent(res.content);
      if (refKeys.length > 0) {
        setGeminiRefImages([]);
        geminiRefImagesRef.current = [];
      }
      const refSuffix =
        (res.cleanedReferenceImages ?? 0) > 0
          ? `（已清除 ${res.cleanedReferenceImages} 張 R2 參考圖）`
          : "";
      notify("success", `已以 ${res.model} 生成帖文${refSuffix}`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成帖文失敗");
    } finally {
      setRegenerating(false);
    }
  }

  async function handleRegenerate(overrideInstruction?: string) {
    if (!draft?.feed_item_id) {
      await handleGenerateManual(overrideInstruction);
      return;
    }
    const refKeys = geminiRefImages
      .map((img) => img.r2Key)
      .filter((k): k is string => Boolean(k));
    const effectiveInstruction = (overrideInstruction ?? customInstruction).trim();
    const currentDraft = content.trim();
    setRegenerating(true);
    try {
      const res = await api.generatePostFromFeed(draft.feed_item_id, {
        channelId: channelId || null,
        includeSourceUrl: appendLinkToMainBody,
        customInstruction: effectiveInstruction || undefined,
        currentContent: currentDraft || undefined,
        referenceImageKeys: refKeys.length > 0 ? refKeys : undefined,
      });
      history.recordVersion(content, res.draft.content);
      setContent(res.draft.content);
      if (refKeys.length > 0) {
        setGeminiRefImages([]);
        geminiRefImagesRef.current = [];
      }
      const refSuffix =
        (res.cleanedReferenceImages ?? 0) > 0
          ? `（已清除 ${res.cleanedReferenceImages} 張 R2 參考圖）`
          : "";
      notify("success", `已以 Gemini 重新生成${refSuffix}`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setRegenerating(false);
    }
  }

  const handleSaveApprovalDraft = useCallback(async () => {
    if (!draft?.approval_id || savingApproval || publishing) return;
    if (!content.trim()) {
      notify("error", "請輸入帖文內容");
      return;
    }
    setSavingApproval(true);
    try {
      const finalMediaType = mediaType === "IMAGE" && media.images.length > 0 ? "IMAGE" : "TEXT";
      const res = await api.updateApproval(draft.approval_id, {
        channel_id: channelId || null,
        content,
        topic_tag: topicTag.trim() || DEFAULT_TOPIC_TAG,
        source_url: trimmedSourceUrl || null,
        include_source_url: includeSourceUrl && Boolean(trimmedSourceUrl),
        link_in_first_reply: effectiveLinkInFirstReply,
        media_type: finalMediaType,
        image_url: finalMediaType === "IMAGE" ? media.images[0]?.url ?? null : null,
      });
      if (finalMediaType === "IMAGE") {
        media.markCommitted();
      }
      if (geminiRefImagesRef.current.length > 0) {
        cleanupTempUploadKeys(geminiRefImagesRef.current.map((img) => img.r2Key));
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
  }, [
    draft?.approval_id,
    savingApproval,
    publishing,
    content,
    mediaType,
    media,
    channelId,
    topicTag,
    trimmedSourceUrl,
    includeSourceUrl,
    effectiveLinkInFirstReply,
    onApprovalUpdated,
    notify,
    onClose,
  ]);

  const handlePublish = useCallback(async () => {
    if (publishing || savingApproval || media.uploadingImage) return;
    if (!content.trim()) {
      notify("error", "請輸入帖文內容");
      return;
    }
    if (isOverLimit) {
      notify("error", `最終帖文長度 ${charCount} 字元，超過 Threads 500 字元上限`);
      return;
    }
    if (hasOverLimitReply) {
      notify("error", "部分串文續篇超過 Threads 500 字元上限，請先精簡後再發佈");
      return;
    }
    setPublishing(true);
    try {
      const finalMediaType = mediaType === "IMAGE" && media.images.length > 0 ? "IMAGE" : "TEXT";
      const finalUrls = finalMediaType === "IMAGE" ? media.images.map((img) => img.url) : [];
      const publishRes = await api.publishDirectPost({
        content,
        channel_id: channelId || null,
        approval_id: draft?.approval_id ?? null,
        feed_item_id: draft?.feed_item_id ?? null,
        amazon_publish: draft?.amazon_publish ?? undefined,
        media_type: finalMediaType,
        image_url: finalUrls[0] ?? null,
        image_urls: finalUrls,
        link_attachment: finalMediaType === "TEXT" ? linkPreview.activeLinkAttachment : null,
        topic_tag: topicTag.trim() || DEFAULT_TOPIC_TAG,
        source_url: trimmedSourceUrl || null,
        include_source_url: appendLinkToMainBody,
        link_in_first_reply: effectiveLinkInFirstReply,
        thread_replies: nonEmptyThreadReplies.length > 0 ? nonEmptyThreadReplies : undefined,
      });

      media.markCommitted();
      if (finalMediaType !== "IMAGE") {
        cleanupTempUploadKeys(media.images.map((img) => img.r2Key));
      }
      if (geminiRefImagesRef.current.length > 0) {
        cleanupTempUploadKeys(geminiRefImagesRef.current.map((img) => img.r2Key));
        setGeminiRefImages([]);
        geminiRefImagesRef.current = [];
      }
      if (isManualMode) {
        clearSavedManualDraft();
      }
      media.setImages([]);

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
  }, [
    publishing,
    savingApproval,
    media,
    content,
    isOverLimit,
    charCount,
    hasOverLimitReply,
    mediaType,
    channelId,
    draft?.approval_id,
    draft?.feed_item_id,
    draft?.amazon_publish,
    linkPreview.activeLinkAttachment,
    topicTag,
    trimmedSourceUrl,
    appendLinkToMainBody,
    effectiveLinkInFirstReply,
    nonEmptyThreadReplies,
    isManualMode,
    notify,
    onPublished,
    onClose,
  ]);

  const handleSchedulePublish = useCallback(async () => {
    if (scheduling || publishing || savingApproval || media.uploadingImage) return;
    if (!content.trim()) {
      notify("error", "請輸入帖文內容");
      return;
    }
    if (isOverLimit || hasOverLimitReply) {
      notify("error", "帖文或串文超出 500 字元上限，請先精簡內容");
      return;
    }
    const parsedMs = Date.parse(scheduleDateTime);
    if (!Number.isFinite(parsedMs)) {
      notify("error", "請選擇有效的排程發佈時間");
      return;
    }
    setScheduling(true);
    try {
      const scheduledForIso = new Date(parsedMs).toISOString();
      const finalMediaType = mediaType === "IMAGE" && media.images.length > 0 ? "IMAGE" : "TEXT";
      const finalUrls = finalMediaType === "IMAGE" ? media.images.map((img) => img.url) : [];
      await api.createScheduledPost({
        scheduled_for: scheduledForIso,
        content,
        channel_id: channelId || null,
        approval_id: draft?.approval_id ?? null,
        feed_item_id: draft?.feed_item_id ?? null,
        amazon_publish: draft?.amazon_publish ?? undefined,
        media_type: finalMediaType,
        image_url: finalUrls[0] ?? null,
        image_urls: finalUrls,
        link_attachment: finalMediaType === "TEXT" ? linkPreview.activeLinkAttachment : null,
        topic_tag: topicTag.trim() || DEFAULT_TOPIC_TAG,
        source_url: trimmedSourceUrl || null,
        include_source_url: appendLinkToMainBody,
        link_in_first_reply: effectiveLinkInFirstReply,
        thread_replies: nonEmptyThreadReplies.length > 0 ? nonEmptyThreadReplies : undefined,
      });

      // Keep R2 images alive until the scheduled post publishes!
      media.markCommitted();
      if (geminiRefImagesRef.current.length > 0) {
        cleanupTempUploadKeys(geminiRefImagesRef.current.map((img) => img.r2Key));
        setGeminiRefImages([]);
        geminiRefImagesRef.current = [];
      }
      if (isManualMode) {
        clearSavedManualDraft();
      }
      notify("success", `已加入排程發佈佇列（預計 ${formatVancouverTime(scheduledForIso)} 溫哥華時間）`);
      onPublished({
        feedItemId: null,
        publishedFeedItemIds: [],
        publishedApprovalIds: draft?.approval_id ? [draft.approval_id] : [],
      });
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "加入排程發佈失敗");
    } finally {
      setScheduling(false);
    }
  }, [
    scheduling,
    publishing,
    savingApproval,
    media,
    content,
    isOverLimit,
    hasOverLimitReply,
    scheduleDateTime,
    mediaType,
    channelId,
    draft?.approval_id,
    draft?.feed_item_id,
    draft?.amazon_publish,
    linkPreview.activeLinkAttachment,
    topicTag,
    trimmedSourceUrl,
    appendLinkToMainBody,
    effectiveLinkInFirstReply,
    nonEmptyThreadReplies,
    isManualMode,
    notify,
    onPublished,
    onClose,
  ]);

  // Global keyboard shortcuts: Esc (safe close), Cmd/Ctrl+S (save approval), Cmd/Ctrl+Enter (publish)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (publishing || regenerating || media.uploadingImage || uploadingRefImage) return;
        e.preventDefault();
        requestCloseModal();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && isApprovalMode) {
        e.preventDefault();
        void handleSaveApprovalDraft();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        const target = e.target as HTMLElement | null;
        if (target?.dataset.composerRole === "ai-input") return;
        e.preventDefault();
        void handlePublish();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    publishing,
    regenerating,
    media.uploadingImage,
    uploadingRefImage,
    isApprovalMode,
    requestCloseModal,
    handleSaveApprovalDraft,
    handlePublish,
  ]);

  function togglePanel(panel: Exclude<ActiveToolPanel, null>) {
    if (panel === "thread" && activePanel !== "thread" && threadReplies.length === 0) {
      setThreadReplies([{ id: crypto.randomUUID(), text: "" }]);
    }
    setActivePanel((prev) => (prev === panel ? null : panel));
  }

  const canRunGemini = isFeedMode
    ? true
    : Boolean(manualSourceText.trim()) || geminiRefImages.length > 0;
  const generateTooltip = isFeedMode
    ? "重新生成"
    : content.trim()
      ? "以 Gemini 重新生成"
      : "以 Gemini 生成帖文";

  const linkPillStatus = !trimmedSourceUrl || !includeSourceUrl
    ? "無"
    : linkInFirstReply
      ? "首則"
      : "文末";

  const shouldRenderPreview = isDesktop || mobilePane === "preview";

  return (
    <div
      className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-[2px] p-0 sm:p-6"
      onPaste={(e) => {
        media.handlePasteImages(e);
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestCloseModal();
      }}
    >
      <div className="animate-yvr-modal flex max-h-[95dvh] sm:max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-3xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 sm:px-5 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="min-w-0 truncate text-sm sm:text-base font-semibold text-slate-900">
              {isApprovalMode
                ? "編輯審批帖文並發佈"
                : isFeedMode
                  ? "編輯並發佈 Threads 帖文"
                  : "新增 Threads 帖文"}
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
              onClick={requestCloseModal}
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
          {/* Left: Content-First Editor */}
          <div
            className={`min-w-0 space-y-3 lg:col-span-7 ${
              mobilePane === "preview" ? "hidden lg:block" : ""
            }`}
          >
            {/* Source reference strip (feed / event / approval mode) */}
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

            {/* Recoverable manual draft banner */}
            {isManualMode && recoverableDraft && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-900">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <RotateCcw className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                  發現上次未發佈的手動草稿
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleRestoreSavedDraft}
                    className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
                  >
                    恢復草稿
                  </button>
                  <button
                    type="button"
                    onClick={handleDismissSavedDraft}
                    className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                  >
                    清除
                  </button>
                </div>
              </div>
            )}

            {/* 1. Always-Visible Metadata Row: 分台 (Left) + Threads 主題標籤 (Right) */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="min-w-0">
                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-600">
                  <Layers className="h-3.5 w-3.5 shrink-0" />
                  <span>分台</span>
                </label>
                <select
                  aria-label="選擇分台"
                  value={channelId}
                  onChange={(e) => setChannelId(e.target.value)}
                  className="h-9 sm:h-[34px] w-full rounded-xl border border-slate-300 bg-white px-2.5 text-base sm:text-xs font-medium text-slate-800 hover:border-slate-400 focus:border-slate-900 focus:outline-none"
                >
                  <option value="">不指定分台</option>
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.name}
                    </option>
                  ))}
                </select>
              </div>
              <TopicTagCombobox value={topicTag} onChange={setTopicTag} label="主題標籤" />
            </div>

            {/* 2. Primary Content-First Post Body Editor */}
            <div className="space-y-1.5">
              <CharCapacityBar
                label="帖文內容"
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
              />
              <textarea
                rows={isManualMode && !content.trim() ? 5 : 7}
                autoFocus={!isManualMode}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={
                  isFeedMode
                    ? "輸入或微調 Threads 帖文內容（可直接貼上截圖，Cmd/Ctrl+Enter 發佈）..."
                    : "直接撰寫 Threads 帖文，或使用下方 ✨ AI 生成（可直接貼上截圖）..."
                }
                className={`w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm leading-relaxed focus:outline-none ${
                  isOverLimit
                    ? "border-rose-400 focus:border-rose-600"
                    : "border-slate-300 focus:border-slate-900"
                }`}
              />
            </div>

            {/* 3. Structured Tool Drawer Bar: AI 改寫 / 連結 / 圖片 / 串文 */}
            <div
              className={`grid gap-1.5 ${
                isEventMode ? "grid-cols-3" : "grid-cols-2 sm:grid-cols-4"
              }`}
            >
              {/* AI Rewrite / Generate */}
              {!isEventMode && (
                <button
                  type="button"
                  onClick={() => togglePanel("ai")}
                  className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                    activePanel === "ai"
                      ? "border-indigo-600 bg-indigo-600 text-white shadow-2xs"
                      : "border-indigo-200 bg-indigo-50/70 text-indigo-700 hover:bg-indigo-100"
                  }`}
                >
                  {regenerating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="truncate">{isManualMode ? "AI 生成" : "AI 改寫"}</span>
                  {geminiRefImages.length > 0 && (
                    <span
                      className={`rounded-full px-1 font-mono text-[10px] font-bold ${
                        activePanel === "ai"
                          ? "bg-white/25 text-white"
                          : "bg-indigo-600 text-white"
                      }`}
                    >
                      {geminiRefImages.length}
                    </span>
                  )}
                </button>
              )}

              {/* Link Placement */}
              <button
                type="button"
                onClick={() => togglePanel("link")}
                className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                  activePanel === "link"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : effectiveLinkInFirstReply
                      ? "border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                      : appendLinkToMainBody
                        ? "border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                <Link2 className="h-3.5 w-3.5 shrink-0" />
                <span>連結</span>
                <span
                  className={`rounded-full px-1.5 py-0.2 text-[10px] font-semibold ${
                    activePanel === "link"
                      ? "bg-white/20 text-white"
                      : effectiveLinkInFirstReply
                        ? "bg-indigo-100 text-indigo-800"
                        : appendLinkToMainBody
                          ? "bg-sky-100 text-sky-800"
                          : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {linkPillStatus}
                </span>
              </button>

              {/* Media / Images */}
              <button
                type="button"
                onClick={() => togglePanel("media")}
                className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                  activePanel === "media"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : effectiveMediaType === "IMAGE"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                <span>圖片</span>
                {media.images.length > 0 && (
                  <span
                    className={`rounded-full px-1.5 font-mono text-[10px] font-bold ${
                      activePanel === "media"
                        ? "bg-white/25 text-white"
                        : effectiveMediaType === "IMAGE"
                          ? "bg-emerald-600 text-white"
                          : "bg-slate-200 text-slate-600"
                    }`}
                  >
                    {media.images.length}
                  </span>
                )}
              </button>

              {/* Thread Chain */}
              <button
                type="button"
                onClick={() => togglePanel("thread")}
                className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                  activePanel === "thread"
                    ? "border-slate-900 bg-slate-900 text-white"
                    : nonEmptyThreadReplies.length > 0
                      ? "border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                <MessageSquarePlus className="h-3.5 w-3.5 shrink-0" />
                <span>串文</span>
                {nonEmptyThreadReplies.length > 0 && (
                  <span
                    className={`rounded-full px-1.5 font-mono text-[10px] font-bold ${
                      activePanel === "thread"
                        ? "bg-white/25 text-white"
                        : "bg-indigo-600 text-white"
                    }`}
                  >
                    +{nonEmptyThreadReplies.length}
                  </span>
                )}
              </button>
            </div>

            {/* 4. Expandable Active Tool Panel */}
            {activePanel === "ai" && !isEventMode && (
              <div className="space-y-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-2.5 sm:p-3">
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
                        rows={3}
                        autoFocus={!content.trim()}
                        data-composer-role="ai-input"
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
                        placeholder="輸入或貼上新聞、活動、優惠詳情，或直接輸入給 Gemini 的寫作指令（Cmd/Ctrl+Enter 生成）..."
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
                      data-composer-role="ai-input"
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
                      placeholder="輸入修改或補充指令（Enter 立即重新生成）..."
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

                {(geminiRefImages.length > 0 || uploadingRefImage) && (
                  <div className="space-y-1.5 border-t border-indigo-100/90 pt-2">
                    <div className="text-[11px] text-indigo-800/80">
                      {uploadingRefImage
                        ? `上傳參考圖中（尚餘 ${uploadingRefCount} 張）...`
                        : `Gemini 參考圖（${geminiRefImages.length}/${MAX_GEMINI_REF_IMAGES} · 生成後自動清除 R2）`}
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
            )}

            {activePanel === "link" && (
              <ComposerLinkBar
                url={sourceUrl}
                onUrlChange={setSourceUrl}
                includeUrl={includeSourceUrl}
                onIncludeUrlChange={setIncludeSourceUrl}
                linkInFirstReply={linkInFirstReply}
                onLinkInFirstReplyChange={setLinkInFirstReply}
                notify={notify}
              />
            )}

            {activePanel === "media" && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-xs font-medium text-slate-600">帖文類型</span>
                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setMediaType("TEXT")}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition ${
                        mediaType === "TEXT"
                          ? "bg-slate-900 text-white shadow-2xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      <FileText className="h-3 w-3" />
                      純文字
                    </button>
                    <button
                      type="button"
                      onClick={() => setMediaType("IMAGE")}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition ${
                        mediaType === "IMAGE"
                          ? "bg-slate-900 text-white shadow-2xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      <ImageIcon className="h-3 w-3" />
                      附圖片
                    </button>
                  </div>
                </div>
                <ComposerMediaManager
                  images={media.images}
                  uploadingImage={media.uploadingImage}
                  uploadingCount={media.uploadingCount}
                  r2UploadsConfigured={r2UploadsConfigured}
                  onSelectFiles={media.handleImageFilesSelected}
                  onAddImageUrl={media.handleAddImageUrl}
                  onRemoveImage={media.handleRemoveImage}
                  onMoveImage={media.handleMoveImage}
                  onClearAllImages={media.handleClearAllImages}
                />
              </div>
            )}

            {activePanel === "thread" && (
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
                    title="新增續篇"
                    aria-label="新增續篇"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-100 active:scale-95 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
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

          {/* Right: Live Threads Preview (skipped on mobile "edit" pane for zero hidden DOM overhead) */}
          {shouldRenderPreview && (
            <div className="min-w-0 lg:col-span-5">
              <ThreadsPreviewCard
                username={username}
                topicTag={topicTag}
                previewText={deferredPreviewText}
                effectiveMediaType={effectiveMediaType}
                images={media.images}
                failedImageIds={media.failedImageIds}
                imgDimensions={media.imgDimensions}
                onImageLoaded={media.setImgDimensions}
                onImageError={(id) => {
                  media.markImageFailed(id);
                  media.setImgDimensions(null);
                }}
                showSmallImageWarning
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
                onSwitchToLinkCard={() => setMediaType("TEXT")}
                replyItems={previewReplyItems}
              />
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 sm:px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:py-3">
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
                {isApprovalMode
                  ? "Cmd/Ctrl+S 儲存草稿 · Cmd/Ctrl+Enter 發佈"
                  : "Cmd/Ctrl+Enter 快速發佈"}
              </span>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                {schedulePickerOpen && (
                  <div className="flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 px-2 py-1.5">
                    <CalendarClock className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                    <input
                      type="datetime-local"
                      value={scheduleDateTime}
                      onChange={(e) => setScheduleDateTime(e.target.value)}
                      className="min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                    />
                    <button
                      type="button"
                      disabled={
                        scheduling ||
                        publishing ||
                        media.uploadingImage ||
                        isOverLimit ||
                        hasOverLimitReply ||
                        !content.trim()
                      }
                      onClick={() => void handleSchedulePublish()}
                      title={scheduling ? "排程中..." : "確認排程"}
                      aria-label={scheduling ? "排程中..." : "確認排程"}
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white transition hover:bg-indigo-700 active:scale-95 disabled:opacity-50"
                    >
                      {scheduling ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Check className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  disabled={publishing || savingApproval || scheduling}
                  onClick={requestCloseModal}
                  title="取消"
                  aria-label="取消"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 transition hover:bg-slate-100 active:scale-95 disabled:opacity-50"
                >
                  <X className="h-4 w-4" />
                </button>
                {isApprovalMode && (
                  <button
                    type="button"
                    disabled={
                      publishing || savingApproval || scheduling || media.uploadingImage || !content.trim()
                    }
                    onClick={() => void handleSaveApprovalDraft()}
                    title="儲存修改回審批清單（Cmd/Ctrl+S）"
                    aria-label="儲存草稿"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-indigo-300 bg-indigo-50 text-indigo-800 transition hover:bg-indigo-100 active:scale-95 disabled:opacity-50"
                  >
                    {savingApproval ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Save className="h-4 w-4" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  disabled={
                    publishing ||
                    savingApproval ||
                    scheduling ||
                    media.uploadingImage ||
                    isOverLimit ||
                    hasOverLimitReply ||
                    !content.trim()
                  }
                  onClick={() => {
                    if (!schedulePickerOpen) {
                      setScheduleDateTime(toDateTimeLocalValue(undefined, 30));
                    }
                    setSchedulePickerOpen((v) => !v);
                  }}
                  title="排程發佈"
                  aria-label="排程發佈"
                  aria-expanded={schedulePickerOpen}
                  className={`inline-flex h-9 w-9 items-center justify-center rounded-xl border transition active:scale-95 disabled:opacity-50 ${
                    schedulePickerOpen
                      ? "border-indigo-500 bg-indigo-600 text-white"
                      : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  <CalendarClock className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={
                    publishing ||
                    savingApproval ||
                    scheduling ||
                    media.uploadingImage ||
                    isOverLimit ||
                    hasOverLimitReply ||
                    !content.trim()
                  }
                  onClick={() => void handlePublish()}
                  title={
                    publishing
                      ? totalChainPosts > 1
                        ? "連發串文中..."
                        : "發佈中..."
                      : totalChainPosts === 1
                        ? "發佈至 Threads"
                        : effectiveLinkInFirstReply && nonEmptyThreadReplies.length === 0
                          ? "發佈至 Threads（首則留言附連結）"
                          : `連發串文至 Threads（共 ${totalChainPosts} 則）`
                  }
                  aria-label={
                    totalChainPosts === 1
                      ? "發佈至 Threads"
                      : `連發串文至 Threads（共 ${totalChainPosts} 則）`
                  }
                  className="relative inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white shadow-xs transition hover:bg-slate-800 active:scale-95 disabled:opacity-50"
                >
                  {publishing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  {totalChainPosts > 1 && !publishing && (
                    <span className="absolute -right-1.5 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-indigo-600 px-1 font-mono text-[9px] font-bold leading-none text-white ring-2 ring-slate-50 tabular-nums">
                      {totalChainPosts}
                    </span>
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
