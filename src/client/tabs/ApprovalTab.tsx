import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Check,
  Copy,
  CornerDownRight,
  Edit3,
  ExternalLink,
  Filter,
  Keyboard,
  Link2,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Send,
  Sparkles,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  EVENT_SOURCE_IDS,
  type ApprovalAutomationSettings,
  type ApprovalItem,
  type Channel,
  type DataSource,
  type PostComposeDraft,
} from "../../shared/types";
import { api } from "../api";
import { ApprovalSettingsModal } from "../components/ApprovalSettingsModal";
import { buildPreviewContent, extractFirstHttpUrl, formatVancouverTime } from "../utils";

type LinkPlacementMode = "none" | "body" | "first_reply";

function getApprovalLinkMode(item: Pick<ApprovalItem, "include_source_url" | "link_in_first_reply" | "source_url">): LinkPlacementMode {
  if (!item.source_url?.trim() || !item.include_source_url) return "none";
  return item.link_in_first_reply ? "first_reply" : "body";
}

function nextApprovalLinkMode(current: LinkPlacementMode): LinkPlacementMode {
  if (current === "none") return "first_reply";
  if (current === "first_reply") return "body";
  return "none";
}

interface ApprovalTabProps {
  channels: Channel[];
  sources: DataSource[];
  geminiModel: string;
  approvalSettings: ApprovalAutomationSettings;
  todayApprovalGeneratedCount: number;
  refreshSignal: number;
  isComposerOpen?: boolean;
  removedApprovalNotice?: { seq: number; ids: string[] };
  updatedApprovalNotice?: { seq: number; item: ApprovalItem | null };
  onOpenPostComposer: (draft: PostComposeDraft) => void;
  onApprovalSettingsSaved: (next: ApprovalAutomationSettings) => void;
  onCountsChanged: (counts: { pendingCount: number; todayGeneratedCount: number }) => void;
  onPublishedFromApproval: (info: {
    publishedFeedItemIds: string[];
    publishedApprovalIds: string[];
  }) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const ApprovalTab = memo(function ApprovalTab({
  channels,
  sources,
  geminiModel,
  approvalSettings,
  todayApprovalGeneratedCount,
  refreshSignal,
  isComposerOpen = false,
  removedApprovalNotice,
  updatedApprovalNotice,
  onOpenPostComposer,
  onApprovalSettingsSaved,
  onCountsChanged,
  onPublishedFromApproval,
  notify,
}: ApprovalTabProps) {
  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [generatingNow, setGeneratingNow] = useState(false);
  const [rejectingAll, setRejectingAll] = useState(false);
  const [todayGenerated, setTodayGenerated] = useState(todayApprovalGeneratedCount);
  const [sourceId, setSourceId] = useState("");
  const [search, setSearch] = useState("");
  const [busyPublishIds, setBusyPublishIds] = useState<Record<string, boolean>>({});
  const [busyRejectIds, setBusyRejectIds] = useState<Record<string, boolean>>({});
  const [busyLinkIds, setBusyLinkIds] = useState<Record<string, boolean>>({});
  const [copiedCardId, setCopiedCardId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Inline quick-edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editChannelId, setEditChannelId] = useState<string>("");
  const [editLinkMode, setEditLinkMode] = useState<LinkPlacementMode>("none");
  const [savingInlineId, setSavingInlineId] = useState<string | null>(null);

  // Keyboard shortcut triage state
  const [focusedIndex, setFocusedIndex] = useState<number>(0);
  const [keyboardNavActive, setKeyboardNavActive] = useState<boolean>(false);
  const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState<boolean>(false);

  const fetchSeqRef = useRef(0);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const prevRemovedSeqRef = useRef<number>(removedApprovalNotice?.seq ?? 0);
  const prevUpdatedSeqRef = useRef<number>(updatedApprovalNotice?.seq ?? 0);
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());
  const inlineTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const feedSources = useMemo(
    () => sources.filter((src) => !(EVENT_SOURCE_IDS as readonly string[]).includes(src.id)),
    [sources]
  );

  const channelNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ch of channels) map.set(ch.id, ch.name);
    return map;
  }, [channels]);

  useEffect(() => {
    setTodayGenerated(todayApprovalGeneratedCount);
  }, [todayApprovalGeneratedCount]);

  // Keep focusedIndex clamped whenever the list shrinks/changes
  useEffect(() => {
    if (items.length === 0) {
      setFocusedIndex(0);
      return;
    }
    setFocusedIndex((prev) => Math.min(prev, items.length - 1));
  }, [items.length]);

  // Focus inline textarea when entering inline edit mode
  useEffect(() => {
    if (!editingId) return;
    const frame = window.requestAnimationFrame(() => {
      const el = inlineTextareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editingId]);

  const loadApprovals = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      const seq = ++fetchSeqRef.current;
      if (silent) {
        setSyncing(true);
      } else {
        setLoading(true);
      }
      try {
        const res = await api.getApprovals({
          sourceId: sourceId || undefined,
          search: search.trim() || undefined,
        });
        if (seq !== fetchSeqRef.current) return;
        const visible = res.items.filter((it) => !hiddenIdsRef.current.has(it.id));
        setItems(visible);
        setTodayGenerated(res.todayGeneratedCount);
        onCountsChanged({
          pendingCount: res.total,
          todayGeneratedCount: res.todayGeneratedCount,
        });
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        notify("error", err instanceof Error ? err.message : "載入審批清單失敗");
      } finally {
        if (seq === fetchSeqRef.current) {
          setSyncing(false);
          if (!silent) setLoading(false);
        }
      }
    },
    [sourceId, search, onCountsChanged, notify]
  );

  useEffect(() => {
    const delayMs = search.trim() ? 180 : 0;
    if (delayMs === 0) {
      void loadApprovals();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadApprovals();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [loadApprovals, refreshSignal, search]);

  // Immediately remove published approval items when published via PostEditorModal
  useEffect(() => {
    if (!removedApprovalNotice || removedApprovalNotice.seq === prevRemovedSeqRef.current) return;
    prevRemovedSeqRef.current = removedApprovalNotice.seq;
    if (removedApprovalNotice.ids.length === 0) return;

    const idSet = new Set(removedApprovalNotice.ids);
    for (const id of idSet) hiddenIdsRef.current.add(id);
    if (editingId && idSet.has(editingId)) {
      setEditingId(null);
    }
    setItems((prev) => {
      const next = prev.filter((it) => !idSet.has(it.id));
      onCountsChanged({ pendingCount: next.length, todayGeneratedCount: todayGenerated });
      return next;
    });
  }, [removedApprovalNotice, onCountsChanged, todayGenerated, editingId]);

  // Immediately reflect saved draft edits coming back from PostEditorModal
  useEffect(() => {
    if (!updatedApprovalNotice || updatedApprovalNotice.seq === prevUpdatedSeqRef.current) return;
    prevUpdatedSeqRef.current = updatedApprovalNotice.seq;
    const updated = updatedApprovalNotice.item;
    if (!updated) return;
    setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
  }, [updatedApprovalNotice]);

  async function handleGenerateNow() {
    if (approvalSettings.sourceIds.length === 0) {
      notify("info", "請先於設定中勾選要自動生成的資料來源白名單");
      setSettingsOpen(true);
      return;
    }
    setGeneratingNow(true);
    try {
      const res = await api.generateApprovalsNow();
      setTodayGenerated(res.todayGeneratedCount);
      if (res.generatedCount > 0) {
        notify(
          "success",
          `已自動生成 ${res.generatedCount} 則待審批帖文（今日 ${res.todayGeneratedCount}/${res.dailyLimit}）`
        );
        await loadApprovals({ silent: true });
      } else {
        notify("info", res.skippedReason || "目前沒有符合條件的新資訊需要生成");
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "自動生成失敗");
    } finally {
      setGeneratingNow(false);
    }
  }

  const startInlineEdit = useCallback((item: ApprovalItem) => {
    setEditingId(item.id);
    setEditContent(item.content);
    setEditChannelId(item.channel_id ?? "");
    setEditLinkMode(getApprovalLinkMode(item));
  }, []);

  const cancelInlineEdit = useCallback(() => {
    setEditingId(null);
  }, []);

  const handleOpenEdit = useCallback(
    (
      item: ApprovalItem,
      overrides?: { content?: string; channelId?: string | null; linkMode?: LinkPlacementMode }
    ) => {
      const mode = overrides?.linkMode ?? getApprovalLinkMode(item);
      const draft: PostComposeDraft = {
        approval_id: item.id,
        feed_item_id: item.feed_item_id,
        feed_title: item.feed_title,
        feed_url: item.feed_url,
        is_event: false,
        channel_id: overrides?.channelId !== undefined ? overrides.channelId : item.channel_id,
        content: overrides?.content ?? item.content,
        media_type: item.media_type === "IMAGE" && item.image_url ? "IMAGE" : "TEXT",
        image_url: item.image_url,
        topic_tag: item.topic_tag || DEFAULT_TOPIC_TAG,
        source_url: item.source_url,
        include_source_url: mode !== "none",
        link_in_first_reply: mode === "first_reply",
        fileSearchUsed: item.past_posts_used > 0,
        fileSearchChunks: item.past_posts_used,
        articleEnriched: Boolean(item.article_enriched),
      };
      setEditingId(null);
      onOpenPostComposer(draft);
    },
    [onOpenPostComposer]
  );

  const handleDirectPublish = useCallback(
    async (item: ApprovalItem) => {
      const chName =
        item.channel_name ??
        (item.channel_id ? channelNameById.get(item.channel_id) ?? null : null);
      const trimmedUrl = item.source_url?.trim() || null;
      const mode = getApprovalLinkMode(item);
      const useFirstReplyLink = mode === "first_reply" && Boolean(trimmedUrl);
      const appendLinkToBody = mode === "body" && Boolean(trimmedUrl);

      const previewText = buildPreviewContent({
        body: item.content,
        channelName: chName,
        includeSourceUrl: appendLinkToBody,
        sourceUrl: trimmedUrl,
      });
      if (previewText.length > 500) {
        notify("error", `最終帖文長度 ${previewText.length} 字元超過 500 上限，請先精簡`);
        return;
      }

      setBusyPublishIds((prev) => ({ ...prev, [item.id]: true }));
      try {
        const mediaType: "TEXT" | "IMAGE" =
          item.media_type === "IMAGE" && item.image_url?.trim() ? "IMAGE" : "TEXT";
        const imageUrls =
          mediaType === "IMAGE" && item.image_url?.trim() ? [item.image_url.trim()] : [];
        const linkAttachment =
          mediaType === "TEXT" && !useFirstReplyLink ? extractFirstHttpUrl(previewText) : null;

        const res = await api.publishDirectPost({
          content: item.content,
          channel_id: item.channel_id,
          approval_id: item.id,
          feed_item_id: item.feed_item_id,
          media_type: mediaType,
          image_url: imageUrls[0] ?? null,
          image_urls: imageUrls,
          link_attachment: linkAttachment,
          topic_tag: item.topic_tag?.trim() || DEFAULT_TOPIC_TAG,
          source_url: trimmedUrl,
          include_source_url: appendLinkToBody,
          link_in_first_reply: useFirstReplyLink,
        });

        const publishedApprovalIds = [
          ...new Set([item.id, ...(res.publishedApprovalIds ?? [])]),
        ];
        const publishedFeedItemIds = [
          ...new Set([item.feed_item_id, ...(res.publishedFeedItemIds ?? [])]),
        ];
        for (const id of publishedApprovalIds) hiddenIdsRef.current.add(id);

        setItems((prev) => {
          const next = prev.filter((it) => !publishedApprovalIds.includes(it.id));
          onCountsChanged({ pendingCount: next.length, todayGeneratedCount: todayGenerated });
          return next;
        });
        const replyErrors = res.replyErrors ?? [];
        if (replyErrors.length > 0) {
          notify("error", `主帖已發佈，但首則留言連結失敗：${replyErrors[0]}`);
        } else if (res.linkReplyPublished) {
          notify("success", "已發佈至 Threads（首則留言已附連結），並同步從資訊分頁移除！");
        } else {
          notify("success", "已發佈至 Threads，並同步從資訊分頁移除！");
        }
        onPublishedFromApproval({ publishedFeedItemIds, publishedApprovalIds });
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "發佈至 Threads 失敗");
      } finally {
        setBusyPublishIds((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
      }
    },
    [channelNameById, notify, onCountsChanged, onPublishedFromApproval, todayGenerated]
  );

  const handleSaveInline = useCallback(
    async (item: ApprovalItem, options?: { publishAfter?: boolean }) => {
      const trimmed = editContent.trim();
      if (!trimmed) {
        notify("error", "帖文內容不能為空");
        return;
      }
      const trimmedUrl = item.source_url?.trim() || null;
      const effectiveMode: LinkPlacementMode = trimmedUrl ? editLinkMode : "none";
      const nextChName = editChannelId ? channelNameById.get(editChannelId) ?? null : null;
      const previewText = buildPreviewContent({
        body: trimmed,
        channelName: nextChName,
        includeSourceUrl: effectiveMode === "body",
        sourceUrl: trimmedUrl,
      });
      if (options?.publishAfter && previewText.length > 500) {
        notify("error", `最終帖文長度 ${previewText.length} 字元超過 500 上限，請先精簡`);
        return;
      }

      setSavingInlineId(item.id);
      try {
        const res = await api.updateApproval(item.id, {
          channel_id: editChannelId || null,
          content: trimmed,
          include_source_url: effectiveMode !== "none",
          link_in_first_reply: effectiveMode === "first_reply",
        });
        setItems((prev) => prev.map((it) => (it.id === item.id ? res.item : it)));
        setEditingId(null);
        if (options?.publishAfter) {
          await handleDirectPublish(res.item);
        } else {
          notify("success", "已儲存快速微調");
        }
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "儲存失敗");
      } finally {
        setSavingInlineId(null);
      }
    },
    [channelNameById, editChannelId, editContent, editLinkMode, handleDirectPublish, notify]
  );

  const handleCycleLinkMode = useCallback(
    async (item: ApprovalItem) => {
      if (!item.source_url?.trim()) {
        notify("info", "此項目沒有來源網址");
        return;
      }
      const nextMode = nextApprovalLinkMode(getApprovalLinkMode(item));
      setBusyLinkIds((prev) => ({ ...prev, [item.id]: true }));
      try {
        const res = await api.updateApproval(item.id, {
          include_source_url: nextMode !== "none",
          link_in_first_reply: nextMode === "first_reply",
        });
        setItems((prev) => prev.map((it) => (it.id === item.id ? res.item : it)));
        const label =
          nextMode === "first_reply"
            ? "首則留言附連結"
            : nextMode === "body"
              ? "文末附連結"
              : "不附連結";
        notify("info", `已切換為：${label}`);
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "切換連結位置失敗");
      } finally {
        setBusyLinkIds((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
      }
    },
    [notify]
  );

  const handleCopyPreviewText = useCallback(
    async (id: string, text: string) => {
      const clean = text.trim();
      if (!clean) return;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(clean);
        } else {
          const ta = document.createElement("textarea");
          ta.value = clean;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        }
        setCopiedCardId(id);
        window.setTimeout(() => {
          setCopiedCardId((curr) => (curr === id ? null : curr));
        }, 1500);
        notify("success", "已複製帖文內容");
      } catch {
        notify("error", "複製文字失敗");
      }
    },
    [notify]
  );

  const handleReject = useCallback(
    async (item: ApprovalItem) => {
      setBusyRejectIds((prev) => ({ ...prev, [item.id]: true }));
      hiddenIdsRef.current.add(item.id);
      if (editingId === item.id) {
        setEditingId(null);
      }
      try {
        const res = await api.rejectApproval(item.id);
        const nextToday =
          typeof res.todayGeneratedCount === "number"
            ? res.todayGeneratedCount
            : Math.max(0, todayGenerated - 1);
        setTodayGenerated(nextToday);
        setItems((prev) => {
          const next = prev.filter((it) => it.id !== item.id);
          const nextPending =
            typeof res.pendingCount === "number" ? res.pendingCount : next.length;
          onCountsChanged({ pendingCount: nextPending, todayGeneratedCount: nextToday });
          return next;
        });
        notify("info", "已否決此審批帖文（不佔每日限額，原項目仍保留於資訊分頁）");
      } catch (err) {
        hiddenIdsRef.current.delete(item.id);
        notify("error", err instanceof Error ? err.message : "否決失敗");
      } finally {
        setBusyRejectIds((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
      }
    },
    [editingId, notify, onCountsChanged, todayGenerated]
  );

  async function handleRejectAll() {
    if (items.length === 0) return;
    if (!confirm(`確定否決目前全部 ${items.length} 則待審批帖文？（不會刪除資訊分頁的原始項目）`)) {
      return;
    }
    setRejectingAll(true);
    try {
      const res = await api.rejectAllApprovals();
      const nextToday =
        typeof res.todayGeneratedCount === "number"
          ? res.todayGeneratedCount
          : Math.max(0, todayGenerated - res.rejectedCount);
      for (const it of items) hiddenIdsRef.current.add(it.id);
      setItems([]);
      setEditingId(null);
      setTodayGenerated(nextToday);
      onCountsChanged({
        pendingCount: typeof res.pendingCount === "number" ? res.pendingCount : 0,
        todayGeneratedCount: nextToday,
      });
      notify("info", `已否決 ${res.rejectedCount} 則待審批帖文（已釋出對應每日限額）`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "全部否決失敗");
    } finally {
      setRejectingAll(false);
    }
  }

  // Keyboard shortcut triage (J/K/E/O/L/P/X/?)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (settingsOpen || isComposerOpen || editingId !== null) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        e.preventDefault();
        setShortcutsHelpOpen((prev) => !prev);
        return;
      }

      if (items.length === 0) return;

      const key = e.key.toLowerCase();
      if (key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        setKeyboardNavActive(true);
        setFocusedIndex((prev) => {
          const next = Math.min(items.length - 1, prev + 1);
          const nextItem = items[next];
          if (nextItem) {
            cardRefs.current
              .get(nextItem.id)
              ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
          }
          return next;
        });
        return;
      }

      if (key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        setKeyboardNavActive(true);
        setFocusedIndex((prev) => {
          const next = Math.max(0, prev - 1);
          const nextItem = items[next];
          if (nextItem) {
            cardRefs.current
              .get(nextItem.id)
              ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
          }
          return next;
        });
        return;
      }

      const activeItem = items[Math.min(focusedIndex, items.length - 1)];
      if (!activeItem) return;
      const activeBusy = Boolean(
        busyPublishIds[activeItem.id] ||
          busyRejectIds[activeItem.id] ||
          busyLinkIds[activeItem.id] ||
          savingInlineId === activeItem.id
      );

      if (key === "e") {
        e.preventDefault();
        setKeyboardNavActive(true);
        if (!activeBusy) startInlineEdit(activeItem);
        return;
      }
      if (key === "o") {
        e.preventDefault();
        setKeyboardNavActive(true);
        if (!activeBusy) handleOpenEdit(activeItem);
        return;
      }
      if (key === "l") {
        e.preventDefault();
        setKeyboardNavActive(true);
        if (!activeBusy) void handleCycleLinkMode(activeItem);
        return;
      }
      if (key === "p") {
        e.preventDefault();
        setKeyboardNavActive(true);
        if (!activeBusy) void handleDirectPublish(activeItem);
        return;
      }
      if (key === "x") {
        e.preventDefault();
        setKeyboardNavActive(true);
        if (!activeBusy) void handleReject(activeItem);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    settingsOpen,
    isComposerOpen,
    editingId,
    items,
    focusedIndex,
    busyPublishIds,
    busyRejectIds,
    busyLinkIds,
    savingInlineId,
    startInlineEdit,
    handleOpenEdit,
    handleCycleLinkMode,
    handleDirectPublish,
    handleReject,
  ]);

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2 lg:space-y-0 lg:flex lg:items-center lg:gap-2">
        <div className="flex items-center gap-1.5 sm:gap-2 lg:flex-1">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜尋待審批標題、來源或帖文內容..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setMobileFiltersOpen((v) => !v)}
            title="篩選來源與設定"
            aria-label="篩選來源與設定"
            aria-expanded={mobileFiltersOpen}
            className={`relative inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition ${
              mobileFiltersOpen || sourceId
                ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <Filter className="h-4 w-4" />
            {sourceId && (
              <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-indigo-600 ring-2 ring-white" />
            )}
          </button>

          <button
            type="button"
            disabled={generatingNow}
            onClick={() => void handleGenerateNow()}
            title="立即依白名單自動生成一批待審批帖文"
            aria-label="立即自動生成"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50"
          >
            {generatingNow ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void loadApprovals({ silent: true })}
            title="重新整理待審批清單"
            aria-label="重新整理待審批清單"
            className="inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>
        </div>

        <div
          className={`${
            mobileFiltersOpen ? "flex" : "hidden"
          } lg:flex flex-wrap items-center gap-2 pt-1 lg:pt-0 border-t border-slate-100 lg:border-0`}
        >
          <select
            aria-label="篩選資料來源"
            value={sourceId}
            onChange={(e) => setSourceId(e.target.value)}
            className="min-w-0 flex-1 truncate lg:flex-none lg:max-w-[190px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="">全部來源</option>
            {feedSources.map((src) => (
              <option key={src.id} value={src.id}>
                {src.name}
              </option>
            ))}
          </select>

          <span
            className={`shrink-0 rounded-xl border px-2.5 py-1.5 font-mono text-[11px] font-medium ${
              approvalSettings.enabled
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-slate-200 bg-slate-50 text-slate-500"
            }`}
            title={
              approvalSettings.enabled
                ? `自動審批已啟用（白名單 ${approvalSettings.sourceIds.length} 個來源）`
                : "自動審批未啟用"
            }
          >
            今日 {todayGenerated}/{approvalSettings.dailyLimit}
          </span>

          {items.length > 0 && (
            <button
              type="button"
              disabled={rejectingAll}
              onClick={() => void handleRejectAll()}
              title="全部否決（保留原資訊分頁項目）"
              aria-label="全部否決"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
            >
              {rejectingAll ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShortcutsHelpOpen((prev) => !prev)}
            title="鍵盤快捷鍵說明（按 ? 切換）"
            aria-label="鍵盤快捷鍵說明"
            aria-pressed={shortcutsHelpOpen}
            className={`hidden md:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition ${
              shortcutsHelpOpen
                ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            <Keyboard className="h-4 w-4" />
          </button>

          <button
            type="button"
            disabled={generatingNow}
            onClick={() => void handleGenerateNow()}
            title="立即依白名單自動生成一批待審批帖文"
            aria-label="立即自動生成"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50"
          >
            {generatingNow ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void loadApprovals({ silent: true })}
            title="重新整理待審批清單"
            aria-label="重新整理待審批清單"
            className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            title="審批自動生成設定"
            aria-label="審批自動生成設定"
            className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Bot className="h-4 w-4" />
            {approvalSettings.enabled && (
              <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-white" />
            )}
          </button>
        </div>
      </div>

      {/* Desktop Keyboard Shortcuts Cheat-sheet */}
      {shortcutsHelpOpen && (
        <div className="hidden md:flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3.5 py-2 text-[11px] text-indigo-950">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1 font-semibold text-indigo-700">
              <Keyboard className="h-3.5 w-3.5" /> 審批快捷鍵
            </span>
            <span>
              <kbd className="rounded border border-indigo-200 bg-white px-1.5 py-0.5 font-mono text-[10px]">J</kbd>
              {" / "}
              <kbd className="rounded border border-indigo-200 bg-white px-1.5 py-0.5 font-mono text-[10px]">K</kbd>{" "}
              切換卡片
            </span>
            <span>
              <kbd className="rounded border border-indigo-200 bg-white px-1.5 py-0.5 font-mono text-[10px]">E</kbd>{" "}
              行內微調
            </span>
            <span>
              <kbd className="rounded border border-indigo-200 bg-white px-1.5 py-0.5 font-mono text-[10px]">O</kbd>{" "}
              完整編輯
            </span>
            <span>
              <kbd className="rounded border border-indigo-200 bg-white px-1.5 py-0.5 font-mono text-[10px]">L</kbd>{" "}
              切換連結位置
            </span>
            <span>
              <kbd className="rounded border border-indigo-200 bg-white px-1.5 py-0.5 font-mono text-[10px]">P</kbd>{" "}
              直接發佈
            </span>
            <span>
              <kbd className="rounded border border-indigo-200 bg-white px-1.5 py-0.5 font-mono text-[10px]">X</kbd>{" "}
              否決
            </span>
            <span className="text-indigo-700/80">
              （編輯中：⌘/Ctrl+S 儲存 · ⌘/Ctrl+Enter 儲存並發佈 · Esc 取消）
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShortcutsHelpOpen(false)}
            className="rounded-md p-0.5 text-indigo-500 hover:bg-indigo-100 hover:text-indigo-800"
            aria-label="關閉快捷鍵提示"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* List */}
      {loading ? (
        <div className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white py-14 text-xs text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-slate-400" />
          載入待審批清單中...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center space-y-3">
          <p className="text-sm font-medium text-slate-700">
            {approvalSettings.sourceIds.length === 0
              ? "尚未設定自動生成的來源白名單"
              : "今日暫無待審批帖文"}
          </p>
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="設定自動審批白名單與上限"
              aria-label="設定自動審批白名單與上限"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            >
              <Bot className="h-4 w-4" />
            </button>
            {approvalSettings.sourceIds.length > 0 && (
              <button
                type="button"
                disabled={generatingNow}
                onClick={() => void handleGenerateNow()}
                title="立即依白名單生成待審批帖文"
                aria-label="立即依白名單生成待審批帖文"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50"
              >
                {generatingNow ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item, idx) => {
            const isEditing = editingId === item.id;
            const isSavingInline = savingInlineId === item.id;
            const isPublishing = Boolean(busyPublishIds[item.id]);
            const isRejecting = Boolean(busyRejectIds[item.id]);
            const isTogglingLink = Boolean(busyLinkIds[item.id]);
            const isBusy = isPublishing || isRejecting || isSavingInline;
            const isFocused = keyboardNavActive && idx === focusedIndex;

            const channelName =
              item.channel_name ??
              (item.channel_id ? channelNameById.get(item.channel_id) ?? null : null);
            const trimmedUrl = item.source_url?.trim() || null;
            const linkMode = getApprovalLinkMode(item);

            const activeChannelName = isEditing
              ? editChannelId
                ? channelNameById.get(editChannelId) ?? null
                : null
              : channelName;
            const activeLinkMode = isEditing ? (trimmedUrl ? editLinkMode : "none") : linkMode;
            const activeBody = isEditing ? editContent : item.content;

            const previewText = buildPreviewContent({
              body: activeBody,
              channelName: activeChannelName,
              includeSourceUrl: activeLinkMode === "body",
              sourceUrl: trimmedUrl,
            });
            const charCount = previewText.length;
            const isOverLimit = charCount > 500;

            return (
              <article
                key={item.id}
                ref={(el) => {
                  if (el) {
                    cardRefs.current.set(item.id, el);
                  } else {
                    cardRefs.current.delete(item.id);
                  }
                }}
                onClick={() => setFocusedIndex(idx)}
                className={`rounded-2xl border bg-white p-3.5 sm:p-4 shadow-xs space-y-2.5 transition ${
                  isEditing
                    ? "border-indigo-400 ring-2 ring-indigo-500/20"
                    : isFocused
                      ? "border-indigo-400 ring-2 ring-indigo-500/30"
                      : "border-slate-200"
                }`}
              >
                {/* Header Badges & Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="max-w-full truncate rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                      {item.source_name || "資訊來源"}
                    </span>
                    {activeChannelName && (
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700">
                        【{activeChannelName}】
                      </span>
                    )}
                    {item.topic_tag && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-violet-50 px-1.5 py-0.5 text-violet-700">
                        <Tag className="h-2.5 w-2.5" />
                        {item.topic_tag}
                      </span>
                    )}
                    {trimmedUrl && !isEditing && (
                      <button
                        type="button"
                        disabled={isBusy || isTogglingLink}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCycleLinkMode(item);
                        }}
                        title="點擊一鍵切換連結位置（無連結 → 首則留言 → 附於文末）"
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition disabled:opacity-50 ${
                          linkMode === "first_reply"
                            ? "bg-indigo-100 text-indigo-800 hover:bg-indigo-200/80"
                            : linkMode === "body"
                              ? "bg-sky-50 text-sky-700 hover:bg-sky-100"
                              : "bg-slate-100 text-slate-500 hover:bg-slate-200/80 hover:text-slate-700"
                        }`}
                      >
                        {isTogglingLink ? (
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        ) : linkMode === "first_reply" ? (
                          <CornerDownRight className="h-2.5 w-2.5" />
                        ) : (
                          <Link2 className="h-2.5 w-2.5" />
                        )}
                        {linkMode === "first_reply"
                          ? "首則留言連結"
                          : linkMode === "body"
                            ? "文末連結"
                            : "無連結"}
                      </button>
                    )}
                    <span
                      className={`font-mono text-[10px] ${
                        isOverLimit
                          ? "font-bold text-rose-600"
                          : charCount > 450
                            ? "text-amber-600"
                            : "text-slate-400"
                      }`}
                    >
                      {charCount}/500
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {formatVancouverTime(item.created_at)}
                    </span>
                  </div>

                  {/* Desktop/Tablet Action Icon Buttons: Copy, Quick Inline Edit, Full Edit, Publish, Reject */}
                  {!isEditing && (
                    <div className="hidden sm:flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCopyPreviewText(item.id, previewText);
                        }}
                        title={copiedCardId === item.id ? "已複製帖文內容" : "複製帖文內容"}
                        aria-label="複製帖文內容"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:bg-slate-100 hover:text-indigo-600"
                      >
                        {copiedCardId === item.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          startInlineEdit(item);
                        }}
                        title="行內快速微調（快捷鍵 E）"
                        aria-label="行內快速微調"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50/70 text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenEdit(item);
                        }}
                        title="開啟完整編輯器（串文、圖片、AI 重寫，快捷鍵 O）"
                        aria-label="開啟完整編輯器"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      >
                        <Edit3 className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={isBusy || isOverLimit}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDirectPublish(item);
                        }}
                        title={
                          isOverLimit
                            ? "字數超過 500，請先編輯"
                            : linkMode === "first_reply"
                              ? "直接發佈至 Threads（首則留言附連結，快捷鍵 P）"
                              : "直接發佈至 Threads（快捷鍵 P）"
                        }
                        aria-label="發佈至 Threads"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        {isPublishing ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Send className="h-4 w-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleReject(item);
                        }}
                        title="否決（僅從審批移除，保留原資訊分頁項目，快捷鍵 X）"
                        aria-label="否決此待審批帖文"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                      >
                        {isRejecting ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <X className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  )}
                </div>

                {/* Original Source Headline */}
                <div className="flex items-center gap-1.5 text-xs text-slate-500">
                  <a
                    href={item.feed_url}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 truncate hover:text-indigo-700 hover:underline"
                  >
                    {item.feed_title}
                  </a>
                  <a
                    href={item.feed_url}
                    target="_blank"
                    rel="noreferrer"
                    title="開啟原文網頁"
                    aria-label="開啟原文網頁"
                    className="shrink-0 text-slate-400 hover:text-indigo-600"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>

                {/* Inline Quick Editor OR Read-only Preview */}
                {isEditing ? (
                  <div className="space-y-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 p-2.5 sm:p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="選擇分台"
                        value={editChannelId}
                        onChange={(e) => setEditChannelId(e.target.value)}
                        className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                      >
                        <option value="">不指定分台</option>
                        {channels.map((ch) => (
                          <option key={ch.id} value={ch.id}>
                            {ch.name}
                          </option>
                        ))}
                      </select>

                      {trimmedUrl && (
                        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                          {(
                            [
                              { id: "none", label: "不附連結" },
                              { id: "body", label: "附於文末" },
                              { id: "first_reply", label: "首則留言" },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setEditLinkMode(opt.id)}
                              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                                editLinkMode === opt.id
                                  ? opt.id === "first_reply"
                                    ? "bg-indigo-600 text-white"
                                    : "bg-slate-900 text-white"
                                  : "text-slate-600 hover:text-slate-900"
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="ml-auto flex items-center gap-1.5">
                        <span
                          className={`font-mono text-xs ${
                            isOverLimit
                              ? "font-semibold text-rose-600"
                              : charCount > 450
                                ? "text-amber-600"
                                : "text-slate-500"
                          }`}
                        >
                          {charCount}/500
                        </span>
                        <button
                          type="button"
                          disabled={!previewText.trim()}
                          onClick={() => void handleCopyPreviewText(item.id, previewText)}
                          title={copiedCardId === item.id ? "已複製帖文內容" : "複製帖文內容"}
                          aria-label="複製帖文內容"
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 hover:bg-slate-100 hover:text-indigo-600 disabled:opacity-35"
                        >
                          {copiedCardId === item.id ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <textarea
                      ref={inlineTextareaRef}
                      rows={5}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          cancelInlineEdit();
                        } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                          e.preventDefault();
                          if (!isBusy && !isOverLimit && editContent.trim()) {
                            void handleSaveInline(item, { publishAfter: true });
                          }
                        } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                          e.preventDefault();
                          if (!isBusy && editContent.trim()) {
                            void handleSaveInline(item);
                          }
                        }
                      }}
                      className={`w-full rounded-xl border bg-white px-3 py-2 text-base sm:text-sm leading-relaxed text-slate-900 focus:outline-none ${
                        isOverLimit
                          ? "border-rose-400 focus:border-rose-600"
                          : "border-slate-300 focus:border-slate-900"
                      }`}
                    />

                    {trimmedUrl && editLinkMode === "first_reply" && (
                      <div className="flex items-center gap-1.5 rounded-lg border border-indigo-200/70 bg-white/80 px-2.5 py-1.5 text-[11px] text-indigo-800">
                        <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                        <span className="shrink-0 font-medium">首則留言：</span>
                        <span className="truncate font-mono text-sky-700">{trimmedUrl}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          handleOpenEdit(item, {
                            content: editContent,
                            channelId: editChannelId || null,
                            linkMode: editLinkMode,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        完整編輯
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={cancelInlineEdit}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || !editContent.trim()}
                          onClick={() => void handleSaveInline(item)}
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                        >
                          {isSavingInline && !isPublishing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Save className="h-3.5 w-3.5" />
                          )}
                          儲存
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || isOverLimit || !editContent.trim()}
                          onClick={() => void handleSaveInline(item, { publishAfter: true })}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          {isPublishing ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          儲存並發佈
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => !isBusy && startInlineEdit(item)}
                      onKeyDown={(e) => {
                        if ((e.key === "Enter" || e.key === " ") && !isBusy) {
                          e.preventDefault();
                          startInlineEdit(item);
                        }
                      }}
                      title="點擊直接行內快速微調"
                      className="cursor-text rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-[13px] sm:text-sm leading-relaxed text-slate-900 whitespace-pre-wrap break-words [overflow-wrap:anywhere] transition hover:border-indigo-300/80 hover:bg-indigo-50/25"
                    >
                      {previewText}
                    </div>
                    {trimmedUrl && linkMode === "first_reply" && (
                      <div className="flex items-center gap-1.5 rounded-lg border border-indigo-100 bg-indigo-50/50 px-3 py-1.5 text-xs text-indigo-900">
                        <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                        <span className="shrink-0 font-medium text-indigo-700">首則留言：</span>
                        <span className="truncate font-mono text-[11px] text-sky-700">
                          🔗 {trimmedUrl}
                        </span>
                      </div>
                    )}

                    {/* Mobile Thumb-Friendly Bottom Action Strip (< sm) */}
                    <div className="grid grid-cols-4 gap-1.5 pt-0.5 sm:hidden">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          startInlineEdit(item);
                        }}
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50/70 text-xs font-medium text-indigo-700 active:bg-indigo-100 disabled:opacity-50"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        微調
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenEdit(item);
                        }}
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-xl border border-slate-300 bg-white text-xs font-medium text-slate-700 active:bg-slate-100 disabled:opacity-50"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        編輯
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleReject(item);
                        }}
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-500 active:bg-rose-50 active:text-rose-600 disabled:opacity-50"
                      >
                        {isRejecting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <X className="h-3.5 w-3.5" />
                        )}
                        否決
                      </button>
                      <button
                        type="button"
                        disabled={isBusy || isOverLimit}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDirectPublish(item);
                        }}
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-xl bg-slate-900 text-xs font-semibold text-white active:bg-slate-800 disabled:opacity-50"
                      >
                        {isPublishing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        發佈
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <ApprovalSettingsModal
        open={settingsOpen}
        sources={sources}
        geminiModel={geminiModel}
        settings={approvalSettings}
        todayGeneratedCount={todayGenerated}
        onClose={() => setSettingsOpen(false)}
        onSaved={onApprovalSettingsSaved}
        notify={notify}
      />
    </div>
  );
});
