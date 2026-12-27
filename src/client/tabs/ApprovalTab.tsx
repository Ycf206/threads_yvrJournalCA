import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  CalendarClock,
  Check,
  Copy,
  CornerDownRight,
  Edit3,
  ExternalLink,
  Filter,
  Keyboard,
  Layers,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { clusterCrossSourceStories } from "../../shared/storyCluster";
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
import {
  buildPreviewContent,
  extractFirstHttpUrl,
  formatVancouverTime,
  toDateTimeLocalValue,
} from "../utils";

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
  const [busyRegenerateIds, setBusyRegenerateIds] = useState<Record<string, boolean>>({});
  const [copiedCardId, setCopiedCardId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Multi-select & staggered batch scheduling state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchScheduleOpen, setBatchScheduleOpen] = useState(false);
  const [batchStartTime, setBatchStartTime] = useState(() => toDateTimeLocalValue(undefined, 30));
  const [batchIntervalMinutes, setBatchIntervalMinutes] = useState(60);
  const [batchScheduling, setBatchScheduling] = useState(false);
  const [batchRejecting, setBatchRejecting] = useState(false);

  // Keyboard shortcut triage state
  const [focusedIndex, setFocusedIndex] = useState<number>(0);
  const [keyboardNavActive, setKeyboardNavActive] = useState<boolean>(false);
  const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState<boolean>(false);

  const fetchSeqRef = useRef(0);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const prevRemovedSeqRef = useRef<number>(removedApprovalNotice?.seq ?? 0);
  const prevUpdatedSeqRef = useRef<number>(updatedApprovalNotice?.seq ?? 0);
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());

  const feedSources = useMemo(
    () => sources.filter((src) => !(EVENT_SOURCE_IDS as readonly string[]).includes(src.id)),
    [sources]
  );

  const channelNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ch of channels) map.set(ch.id, ch.name);
    return map;
  }, [channels]);

  const duplicatePeersById = useMemo(() => {
    const map = new Map<string, string[]>();
    if (items.length < 2) return map;
    const clusters = clusterCrossSourceStories(
      items.map((it) => ({
        id: it.id,
        source_id: it.source_id,
        title: it.feed_title || it.content.slice(0, 80),
        source_name: it.source_name || "其他來源",
      }))
    );
    for (const c of clusters) {
      if (c.related.length === 0) continue;
      const members = [c.primary, ...c.related];
      for (const m of members) {
        const peers = members
          .filter((other) => other.id !== m.id)
          .map((other) => other.source_name);
        map.set(m.id, [...new Set(peers)]);
      }
    }
    return map;
  }, [items]);

  useEffect(() => {
    setTodayGenerated(todayApprovalGeneratedCount);
  }, [todayApprovalGeneratedCount]);

  // Keep focusedIndex clamped and prune stale selected IDs whenever the list shrinks/changes
  useEffect(() => {
    const validIds = new Set(items.map((it) => it.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    if (items.length === 0) {
      setFocusedIndex(0);
      return;
    }
    setFocusedIndex((prev) => Math.min(prev, items.length - 1));
  }, [items]);

  function toggleSelectOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelectedIds((prev) =>
      prev.size === items.length ? new Set() : new Set(items.map((it) => it.id))
    );
  }

  async function handleBatchSchedule() {
    if (selectedIds.size === 0 || batchScheduling) return;
    const parsedMs = Date.parse(batchStartTime);
    if (!Number.isFinite(parsedMs)) {
      notify("error", "請選擇有效的開始排程時間");
      return;
    }
    const orderedIds = items.filter((it) => selectedIds.has(it.id)).map((it) => it.id);
    if (orderedIds.length === 0) return;

    setBatchScheduling(true);
    try {
      const startIso = new Date(parsedMs).toISOString();
      const res = await api.batchScheduleApprovals({
        approvalIds: orderedIds,
        startAt: startIso,
        intervalMinutes: batchIntervalMinutes,
      });
      for (const id of orderedIds) hiddenIdsRef.current.add(id);
      setItems((prev) => prev.filter((it) => !selectedIds.has(it.id)));
      setSelectedIds(new Set());
      setBatchScheduleOpen(false);
      onCountsChanged({
        pendingCount: res.pendingApprovalsCount,
        todayGeneratedCount: res.todayApprovalGeneratedCount,
      });
      onPublishedFromApproval({
        publishedFeedItemIds: [],
        publishedApprovalIds: orderedIds,
      });
      notify(
        "success",
        `已將 ${res.scheduledCount} 則帖文依每 ${batchIntervalMinutes} 分鐘間隔加入排程發佈佇列！`
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "批次排程失敗");
    } finally {
      setBatchScheduling(false);
    }
  }

  async function handleBatchReject() {
    if (selectedIds.size === 0 || batchRejecting) return;
    const ids = [...selectedIds];
    setBatchRejecting(true);
    try {
      const res = await api.rejectApprovalBatch(ids);
      for (const id of ids) hiddenIdsRef.current.add(id);
      setItems((prev) => prev.filter((it) => !selectedIds.has(it.id)));
      setSelectedIds(new Set());
      setBatchScheduleOpen(false);
      onCountsChanged({
        pendingCount: res.pendingCount ?? Math.max(0, items.length - ids.length),
        todayGeneratedCount: res.todayGeneratedCount ?? todayGenerated,
      });
      notify("info", `已批次拒絕 ${res.rejectedCount} 則待審批帖文`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "批次拒絕失敗");
    } finally {
      setBatchRejecting(false);
    }
  }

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
    setItems((prev) => {
      const next = prev.filter((it) => !idSet.has(it.id));
      onCountsChanged({ pendingCount: next.length, todayGeneratedCount: todayGenerated });
      return next;
    });
  }, [removedApprovalNotice, onCountsChanged, todayGenerated]);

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

  const handleOpenEdit = useCallback(
    (item: ApprovalItem) => {
      const mode = getApprovalLinkMode(item);
      const draft: PostComposeDraft = {
        approval_id: item.id,
        feed_item_id: item.feed_item_id,
        feed_title: item.feed_title,
        feed_url: item.feed_url,
        is_event: false,
        channel_id: item.channel_id,
        content: item.content,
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

  const handleRegenerate = useCallback(
    async (item: ApprovalItem) => {
      setBusyRegenerateIds((prev) => ({ ...prev, [item.id]: true }));
      try {
        const res = await api.regenerateApproval(item.id);
        setItems((prev) => prev.map((it) => (it.id === item.id ? res.item : it)));
        notify("success", "已快速重新生成帖文");
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "重新生成帖文失敗");
      } finally {
        setBusyRegenerateIds((prev) => {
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
    [notify, onCountsChanged, todayGenerated]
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

  // Keyboard shortcut triage (J/K/R/E/L/P/X/?)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (settingsOpen || isComposerOpen) return;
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
          busyRegenerateIds[activeItem.id]
      );

      if (key === "r") {
        e.preventDefault();
        setKeyboardNavActive(true);
        if (!activeBusy) void handleRegenerate(activeItem);
        return;
      }
      if (key === "e" || key === "o") {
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
    items,
    focusedIndex,
    busyPublishIds,
    busyRejectIds,
    busyLinkIds,
    busyRegenerateIds,
    handleOpenEdit,
    handleCycleLinkMode,
    handleRegenerate,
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
              <kbd className="rounded border border-indigo-200 bg-white px-1.5 py-0.5 font-mono text-[10px]">R</kbd>{" "}
              重新生成
            </span>
            <span>
              <kbd className="rounded border border-indigo-200 bg-white px-1.5 py-0.5 font-mono text-[10px]">E</kbd>{" "}
              編輯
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

      {/* Batch Selection & Staggered Scheduling Bar */}
      {!loading && items.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 shadow-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={items.length > 0 && selectedIds.size === items.length}
                onChange={toggleSelectAll}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>
                {selectedIds.size > 0
                  ? `已勾選 ${selectedIds.size} / ${items.length} 則`
                  : `全選（共 ${items.length} 則待審批）`}
              </span>
            </label>

            {selectedIds.size > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (!batchScheduleOpen) {
                      setBatchStartTime(toDateTimeLocalValue(undefined, 30));
                    }
                    setBatchScheduleOpen((v) => !v);
                  }}
                  title={`批次錯峰排程發佈（已選 ${selectedIds.size} 則）`}
                  aria-label={`批次排程發佈（${selectedIds.size} 則）`}
                  aria-expanded={batchScheduleOpen}
                  className={`relative inline-flex h-8 w-8 items-center justify-center rounded-xl border transition active:scale-95 ${
                    batchScheduleOpen
                      ? "border-indigo-500 bg-indigo-600 text-white"
                      : "border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100"
                  }`}
                >
                  <CalendarClock className="h-4 w-4" />
                  <span className="absolute -right-1.5 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-indigo-600 px-1 font-mono text-[9px] font-bold leading-none text-white ring-2 ring-white tabular-nums">
                    {selectedIds.size}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={batchRejecting || batchScheduling}
                  onClick={() => void handleBatchReject()}
                  title={`批次否決已勾選的 ${selectedIds.size} 則項目`}
                  aria-label="批次否決"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700 transition hover:bg-rose-100 active:scale-95 disabled:opacity-50"
                >
                  {batchRejecting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Trash2 className="h-4 w-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedIds(new Set());
                    setBatchScheduleOpen(false);
                  }}
                  title="清除勾選"
                  aria-label="清除勾選"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 active:scale-95"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>

          {batchScheduleOpen && selectedIds.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50/60 p-2.5 text-xs">
              <span className="font-semibold text-indigo-900">依間隔錯峰排程：</span>
              <label className="inline-flex items-center gap-1 text-slate-700">
                <span>起點</span>
                <input
                  type="datetime-local"
                  value={batchStartTime}
                  onChange={(e) => setBatchStartTime(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                />
              </label>
              <label className="inline-flex items-center gap-1 text-slate-700">
                <span>間隔</span>
                <select
                  value={batchIntervalMinutes}
                  onChange={(e) => setBatchIntervalMinutes(Number(e.target.value))}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                >
                  <option value={30}>30 分鐘</option>
                  <option value={45}>45 分鐘</option>
                  <option value={60}>60 分鐘</option>
                  <option value={90}>90 分鐘</option>
                  <option value={120}>120 分鐘</option>
                </select>
              </label>
              <button
                type="button"
                disabled={batchScheduling}
                onClick={() => void handleBatchSchedule()}
                title={batchScheduling ? "排程中..." : `確認排程 ${selectedIds.size} 則`}
                aria-label={batchScheduling ? "排程中..." : `確認排程 ${selectedIds.size} 則`}
                className="ml-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs transition hover:bg-indigo-700 active:scale-95 disabled:opacity-50"
              >
                {batchScheduling ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
              </button>
            </div>
          )}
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
            const isPublishing = Boolean(busyPublishIds[item.id]);
            const isRejecting = Boolean(busyRejectIds[item.id]);
            const isTogglingLink = Boolean(busyLinkIds[item.id]);
            const isRegenerating = Boolean(busyRegenerateIds[item.id]);
            const isBusy = isPublishing || isRejecting || isRegenerating;
            const isFocused = keyboardNavActive && idx === focusedIndex;
            const isSelected = selectedIds.has(item.id);
            const crossSourcePeers = duplicatePeersById.get(item.id) ?? [];

            const channelName =
              item.channel_name ??
              (item.channel_id ? channelNameById.get(item.channel_id) ?? null : null);
            const trimmedUrl = item.source_url?.trim() || null;
            const linkMode = getApprovalLinkMode(item);

            const previewText = buildPreviewContent({
              body: item.content,
              channelName,
              includeSourceUrl: linkMode === "body",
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
                  isSelected
                    ? "border-indigo-400 bg-indigo-50/20 ring-1 ring-indigo-300"
                    : isFocused
                      ? "border-indigo-400 ring-2 ring-indigo-500/30"
                      : "border-slate-200"
                }`}
              >
                {/* Header Badges & Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleSelectOne(item.id)}
                      aria-label={`勾選審批帖文 ${item.feed_title}`}
                      className="h-4 w-4 shrink-0 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="max-w-full truncate rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                      {item.source_name || "資訊來源"}
                    </span>
                    {crossSourcePeers.length > 0 && (
                      <span
                        title={`另有相同議題待審批來源：${crossSourcePeers.join("、")}`}
                        className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800"
                      >
                        <Layers className="h-2.5 w-2.5" />
                        同議題跨來源 (+{crossSourcePeers.length})
                      </span>
                    )}
                    {channelName && (
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700">
                        【{channelName}】
                      </span>
                    )}
                    {item.topic_tag && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-violet-50 px-1.5 py-0.5 text-violet-700">
                        <Tag className="h-2.5 w-2.5" />
                        {item.topic_tag}
                      </span>
                    )}
                    {trimmedUrl && (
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

                  {/* Desktop/Tablet Action Icon Buttons: Copy, Quick Regenerate, Edit, Publish, Reject */}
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
                        void handleRegenerate(item);
                      }}
                      title="快速重新生成帖文（不佔每日限額，快捷鍵 R）"
                      aria-label="快速重新生成帖文"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50"
                    >
                      {isRegenerating ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Sparkles className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenEdit(item);
                      }}
                      title="編輯帖文（串文、圖片、AI 重寫，快捷鍵 E）"
                      aria-label="編輯帖文"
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

                {/* Read-only Post Preview */}
                <div className="space-y-2">
                  <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-[13px] sm:text-sm leading-relaxed text-slate-900 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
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
                        void handleRegenerate(item);
                      }}
                      title="快速重新生成帖文"
                      aria-label="快速重新生成帖文"
                      className="inline-flex h-9 items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white transition active:scale-95 active:from-indigo-700 active:to-violet-700 disabled:opacity-50"
                    >
                      {isRegenerating ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Sparkles className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenEdit(item);
                      }}
                      title="編輯帖文"
                      aria-label="編輯帖文"
                      className="inline-flex h-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 transition active:scale-95 active:bg-slate-100 disabled:opacity-50"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleReject(item);
                      }}
                      title="否決此待審批帖文"
                      aria-label="否決此待審批帖文"
                      className="inline-flex h-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 transition active:scale-95 active:bg-rose-50 active:text-rose-600 disabled:opacity-50"
                    >
                      {isRejecting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <X className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || isOverLimit}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDirectPublish(item);
                      }}
                      title={isOverLimit ? "字數超過 500，請先編輯" : "直接發佈至 Threads"}
                      aria-label="直接發佈至 Threads"
                      className="inline-flex h-9 items-center justify-center rounded-xl bg-slate-900 text-white transition active:scale-95 active:bg-slate-800 disabled:opacity-50"
                    >
                      {isPublishing ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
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
