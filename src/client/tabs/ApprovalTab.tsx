import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Edit3,
  ExternalLink,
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

interface ApprovalTabProps {
  channels: Channel[];
  sources: DataSource[];
  geminiModel: string;
  approvalSettings: ApprovalAutomationSettings;
  todayApprovalGeneratedCount: number;
  refreshSignal: number;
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
  const [settingsOpen, setSettingsOpen] = useState(false);

  const fetchSeqRef = useRef(0);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const prevRemovedSeqRef = useRef<number>(removedApprovalNotice?.seq ?? 0);
  const prevUpdatedSeqRef = useRef<number>(updatedApprovalNotice?.seq ?? 0);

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

  function handleOpenEdit(item: ApprovalItem) {
    const draft: PostComposeDraft = {
      approval_id: item.id,
      feed_item_id: item.feed_item_id,
      feed_title: item.feed_title,
      feed_url: item.feed_url,
      is_event: false,
      channel_id: item.channel_id,
      tone: item.tone === "serious" ? "serious" : "casual",
      emoji_level: item.emoji_level === "none" ? "none" : "light",
      content: item.content,
      media_type: item.media_type === "IMAGE" && item.image_url ? "IMAGE" : "TEXT",
      image_url: item.image_url,
      topic_tag: item.topic_tag || DEFAULT_TOPIC_TAG,
      source_url: item.source_url,
      include_source_url: Boolean(item.include_source_url),
      pastPostsUsed: item.past_posts_used,
      articleEnriched: Boolean(item.article_enriched),
    };
    onOpenPostComposer(draft);
  }

  async function handleDirectPublish(item: ApprovalItem) {
    const chName = item.channel_name ?? (item.channel_id ? channelNameById.get(item.channel_id) ?? null : null);
    const includeUrl = Boolean(item.include_source_url && item.source_url?.trim());
    const previewText = buildPreviewContent({
      body: item.content,
      channelName: chName,
      includeSourceUrl: includeUrl,
      sourceUrl: item.source_url,
    });
    if (previewText.length > 500) {
      notify("error", `最終帖文長度 ${previewText.length} 字元超過 500 上限，請先點編輯精簡`);
      return;
    }

    setBusyPublishIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const mediaType: "TEXT" | "IMAGE" =
        item.media_type === "IMAGE" && item.image_url?.trim() ? "IMAGE" : "TEXT";
      const imageUrls = mediaType === "IMAGE" && item.image_url?.trim() ? [item.image_url.trim()] : [];
      const linkAttachment = mediaType === "TEXT" ? extractFirstHttpUrl(previewText) : null;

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
        source_url: item.source_url?.trim() || null,
        include_source_url: includeUrl,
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
      notify("success", "已發佈至 Threads，並同步從資訊分頁移除！");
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
  }

  async function handleReject(item: ApprovalItem) {
    setBusyRejectIds((prev) => ({ ...prev, [item.id]: true }));
    hiddenIdsRef.current.add(item.id);
    try {
      await api.rejectApproval(item.id);
      setItems((prev) => {
        const next = prev.filter((it) => it.id !== item.id);
        onCountsChanged({ pendingCount: next.length, todayGeneratedCount: todayGenerated });
        return next;
      });
      notify("info", "已否決此審批帖文（原項目仍保留於資訊分頁）");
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
  }

  async function handleRejectAll() {
    if (items.length === 0) return;
    if (!confirm(`確定否決目前全部 ${items.length} 則待審批帖文？（不會刪除資訊分頁的原始項目）`)) {
      return;
    }
    setRejectingAll(true);
    try {
      const res = await api.rejectAllApprovals();
      for (const it of items) hiddenIdsRef.current.add(it.id);
      setItems([]);
      onCountsChanged({ pendingCount: 0, todayGeneratedCount: todayGenerated });
      notify("info", `已否決 ${res.rejectedCount} 則待審批帖文`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "全部否決失敗");
    } finally {
      setRejectingAll(false);
    }
  }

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

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            title="審批自動生成設定"
            aria-label="審批自動生成設定"
            className="relative inline-flex lg:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Bot className="h-4 w-4" />
            {approvalSettings.enabled && (
              <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-white" />
            )}
          </button>
        </div>

        <div className="flex items-center gap-2">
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
            className="relative hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Bot className="h-4 w-4" />
            {approvalSettings.enabled && (
              <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-white" />
            )}
          </button>
        </div>
      </div>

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
          {items.map((item) => {
            const isPublishing = Boolean(busyPublishIds[item.id]);
            const isRejecting = Boolean(busyRejectIds[item.id]);
            const isBusy = isPublishing || isRejecting;
            const channelName =
              item.channel_name ??
              (item.channel_id ? channelNameById.get(item.channel_id) ?? null : null);
            const includeUrl = Boolean(item.include_source_url && item.source_url?.trim());
            const previewText = buildPreviewContent({
              body: item.content,
              channelName,
              includeSourceUrl: includeUrl,
              sourceUrl: item.source_url,
            });
            const charCount = previewText.length;
            const isOverLimit = charCount > 500;

            return (
              <article
                key={item.id}
                className="rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4 shadow-xs space-y-2.5"
              >
                {/* Header Badges & Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="max-w-full truncate rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                      {item.source_name || "資訊來源"}
                    </span>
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
                    {includeUrl && (
                      <span
                        className="inline-flex items-center gap-0.5 rounded bg-sky-50 px-1.5 py-0.5 text-sky-700"
                        title={item.source_url ?? undefined}
                      >
                        <Link2 className="h-2.5 w-2.5" />
                        附連結
                      </span>
                    )}
                    <span
                      className={`font-mono text-[10px] ${
                        isOverLimit ? "font-bold text-rose-600" : "text-slate-400"
                      }`}
                    >
                      {charCount}/500
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {formatVancouverTime(item.created_at)}
                    </span>
                  </div>

                  {/* Action Icon Buttons: Edit, Publish, Reject */}
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleOpenEdit(item)}
                      title="編輯（分台、內文、標籤、網址）並發佈"
                      aria-label="編輯並發佈"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || isOverLimit}
                      onClick={() => void handleDirectPublish(item)}
                      title={isOverLimit ? "字數超過 500，請先編輯" : "直接發佈至 Threads（並從資訊分頁移除）"}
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
                      onClick={() => void handleReject(item)}
                      title="否決（僅從審批移除，保留原資訊分頁項目）"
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

                {/* Generated Post Preview */}
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-[13px] sm:text-sm leading-relaxed text-slate-900 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                  {previewText}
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
