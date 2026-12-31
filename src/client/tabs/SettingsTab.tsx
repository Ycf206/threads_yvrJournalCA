import {
  Fragment,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CalendarDays,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Database,
  Edit3,
  Eraser,
  Filter,
  Flame,
  Gauge,
  KeyRound,
  Layers,
  Loader2,
  Newspaper,
  Palette,
  Plus,
  RefreshCw,
  Rss,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Trash2,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import {
  AMAZON_CREATORS_SEARCH_CATEGORIES,
  AMAZON_CURATED_RETENTION_MAX_DAYS,
  AMAZON_HISTORY_RETENTION_MAX_DAYS,
  AMAZON_SEARCH_MIN_DISCOUNT_MAX,
  FEED_RETENTION_PAST_DAYS_MAX,
  GEMINI_MODELS,
  THINKING_LEVEL_LABELS,
  WALMART_HISTORY_RETENTION_MAX_DAYS,
  WALMART_MIN_DISCOUNT_MAX,
  type AmazonCaSearchIndex,
  type AmazonCreatorsRuntimeState,
  type Channel,
  type DataSource,
  type GlobalPostStyleConfig,
  type PostStyleProfile,
  type SystemStatus,
  type ThinkingLevel,
} from "../../shared/types";
import { api } from "../api";
import { AmazonCreatorsCard } from "../components/AmazonCreatorsCard";
import { PostStyleSettingsPanel } from "../components/PostStyleSettingsPanel";
import {
  formatVancouverTime,
  readAmazonAutoGeneratePref,
  writeAmazonAutoGeneratePref,
} from "../utils";

const SourcesTab = lazy(() =>
  import("./SourcesTab").then((m) => ({ default: m.SourcesTab }))
);

export type SettingsSubTab = "system" | "styles" | "feed" | "events" | "amazon" | "walmart";

const LOG_RETENTION_OPTIONS = [1, 3];

function normalizeLogRetention(days: number): number {
  return days <= 1 ? 1 : 3;
}

const SUB_TABS: Array<{
  id: SettingsSubTab;
  label: string;
  icon: ReactNode;
  dividerAfter?: boolean;
}> = [
  { id: "system", label: "系統", icon: <Settings className="h-3.5 w-3.5" /> },
  {
    id: "styles",
    label: "帖文風格",
    icon: <Palette className="h-3.5 w-3.5" />,
    dividerAfter: true,
  },
  { id: "feed", label: "資訊", icon: <Newspaper className="h-3.5 w-3.5" /> },
  { id: "events", label: "活動", icon: <CalendarDays className="h-3.5 w-3.5" /> },
  { id: "amazon", label: "Amazon", icon: <ShoppingBag className="h-3.5 w-3.5" /> },
  { id: "walmart", label: "Walmart", icon: <Store className="h-3.5 w-3.5" /> },
];

interface SettingsTabProps {
  channels: Channel[];
  sources: DataSource[];
  status: SystemStatus;
  activeSubTab: SettingsSubTab;
  onSubTabChange: (sub: SettingsSubTab) => void;
  onRefresh: () => Promise<void>;
  onDataMutated: () => void;
  onPostStylesSaved: (
    nextGlobal: GlobalPostStyleConfig,
    nextProfiles: PostStyleProfile[]
  ) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const SettingsTab = memo(function SettingsTab({
  channels,
  sources,
  status,
  activeSubTab,
  onSubTabChange,
  onRefresh,
  onDataMutated,
  onPostStylesSaved,
  notify,
}: SettingsTabProps) {
  const [autoSaveState, setAutoSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  const markAutoSave = useCallback((state: "idle" | "saving" | "saved") => {
    if (savedTimerRef.current) {
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
    setAutoSaveState(state);
    if (state === "saved") {
      savedTimerRef.current = window.setTimeout(() => {
        savedTimerRef.current = null;
        setAutoSaveState((cur) => (cur === "saved" ? "idle" : cur));
      }, 1800);
    }
  }, []);

  return (
    <div className="space-y-4">
      {/* Unified Settings Sub-tab Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xs">
        <div
          role="tablist"
          aria-label="設定分類"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {SUB_TABS.map((tab) => {
            const active = activeSubTab === tab.id;
            return (
              <Fragment key={tab.id}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSubTabChange(tab.id)}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-2 text-xs font-semibold transition active:scale-[0.98] ${
                    active
                      ? "bg-slate-900 text-white shadow-2xs"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
                {tab.dividerAfter && (
                  <span
                    aria-hidden="true"
                    className="mx-1 h-5 w-px shrink-0 bg-slate-200"
                  />
                )}
              </Fragment>
            );
          })}
        </div>

        {autoSaveState !== "idle" && (
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700">
            {autoSaveState === "saving" ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" /> 儲存中
              </>
            ) : (
              <>
                <Check className="h-3 w-3" /> 已自動儲存
              </>
            )}
          </span>
        )}
      </div>

      {/* Sub-tab 1: 系統 */}
      {activeSubTab === "system" && (
        <SystemSettingsPanel
          channels={channels}
          status={status}
          onRefresh={onRefresh}
          markAutoSave={markAutoSave}
          notify={notify}
        />
      )}

      {/* Sub-tab 2: 帖文風格 */}
      {activeSubTab === "styles" && (
        <PostStyleSettingsPanel
          initialGlobalStyle={status.globalPostStyle}
          initialProfiles={status.postStyleProfiles}
          onStylesSaved={onPostStylesSaved}
          markAutoSave={markAutoSave}
          notify={notify}
        />
      )}

      {/* Sub-tab 3: 資訊 */}
      {activeSubTab === "feed" && (
        <FeedSettingsPanel
          sources={sources}
          crawlerEnabled={status.crawlerEnabled}
          initialRetentionPastDays={status.feedRetentionPastDays}
          initialFilterKeywords={status.feedFilterKeywords}
          onRefreshSources={async () => {
            await onRefresh();
            onDataMutated();
          }}
          markAutoSave={markAutoSave}
          notify={notify}
        />
      )}

      {/* Sub-tab 4: 活動 */}
      {activeSubTab === "events" && (
        <EventSettingsPanel
          eventClusterEnabled={status.eventClusterEnabled}
          onRefresh={async () => {
            await onRefresh();
            onDataMutated();
          }}
          markAutoSave={markAutoSave}
          notify={notify}
        />
      )}

      {/* Sub-tab 5: Amazon */}
      {activeSubTab === "amazon" && (
        <AmazonSettingsPanel
          status={status}
          onRefresh={async () => {
            await onRefresh();
            onDataMutated();
          }}
          markAutoSave={markAutoSave}
          notify={notify}
        />
      )}

      {/* Sub-tab 6: Walmart */}
      {activeSubTab === "walmart" && (
        <WalmartSettingsPanel
          status={status}
          onRefresh={onRefresh}
          markAutoSave={markAutoSave}
          notify={notify}
        />
      )}
    </div>
  );
});

/* -------------------------------------------------------------------------- */
/* Sub-tab 1: 系統設定                                                          */
/* -------------------------------------------------------------------------- */

function SystemSettingsPanel({
  channels,
  status,
  onRefresh,
  markAutoSave,
  notify,
}: {
  channels: Channel[];
  status: SystemStatus;
  onRefresh: () => Promise<void>;
  markAutoSave: (state: "idle" | "saving" | "saved") => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}) {
  const [geminiModel, setGeminiModel] = useState(status.geminiModel);
  const [geminiThinkingLevel, setGeminiThinkingLevel] = useState<ThinkingLevel>(
    status.geminiThinkingLevel || "low"
  );
  const [defaultMaxLengthInput, setDefaultMaxLengthInput] = useState(
    String(status.geminiDefaultMaxLength)
  );
  const [autoRefreshToken, setAutoRefreshToken] = useState(status.autoRefreshThreadsToken);
  const [maxSourcesPerCronInput, setMaxSourcesPerCronInput] = useState(
    String(status.maxSourcesPerCron)
  );
  const [logRetentionDays, setLogRetentionDays] = useState(() =>
    normalizeLogRetention(status.logRetentionDays)
  );

  const [pruningFeed, setPruningFeed] = useState(false);

  // Connection Testing & Token Refresh
  const [testingSvc, setTestingSvc] = useState<string | null>(null);
  const [refreshingToken, setRefreshingToken] = useState(false);
  const [shortTokenInput, setShortTokenInput] = useState("");
  const [exchangingToken, setExchangingToken] = useState(false);
  const [exchangedLongToken, setExchangedLongToken] = useState<string | null>(null);

  // Channel List CRUD
  const [newChannelName, setNewChannelName] = useState("");
  const [addingChannel, setAddingChannel] = useState(false);
  const [editingChannelId, setEditingChannelId] = useState<string | null>(null);
  const [editingChannelName, setEditingChannelName] = useState("");
  const [busyChannelId, setBusyChannelId] = useState<string | null>(null);

  const channelsListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setGeminiModel(status.geminiModel);
    setGeminiThinkingLevel(status.geminiThinkingLevel || "low");
    setDefaultMaxLengthInput(String(status.geminiDefaultMaxLength));
    setAutoRefreshToken(status.autoRefreshThreadsToken);
    setMaxSourcesPerCronInput(String(status.maxSourcesPerCron));
    setLogRetentionDays(normalizeLogRetention(status.logRetentionDays));
  }, [status]);

  const currentModelMeta =
    GEMINI_MODELS.find((m) => m.id === geminiModel) ?? GEMINI_MODELS[0];

  async function autoSavePatch(patch: Record<string, unknown>) {
    markAutoSave("saving");
    try {
      await api.updateSettings(patch);
      markAutoSave("saved");
      await onRefresh();
    } catch (err) {
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "自動儲存失敗");
    }
  }

  function commitMaxLength() {
    const parsed = Number.parseInt(defaultMaxLengthInput.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setDefaultMaxLengthInput(String(status.geminiDefaultMaxLength));
      return;
    }
    const clamped = Math.max(120, Math.min(490, parsed));
    setDefaultMaxLengthInput(String(clamped));
    if (clamped !== status.geminiDefaultMaxLength) {
      void autoSavePatch({ geminiDefaultMaxLength: clamped });
    }
  }

  function commitMaxSourcesPerCron() {
    const parsed = Number.parseInt(maxSourcesPerCronInput.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setMaxSourcesPerCronInput(String(status.maxSourcesPerCron));
      return;
    }
    const clamped = Math.max(1, Math.min(10, parsed));
    setMaxSourcesPerCronInput(String(clamped));
    if (clamped !== status.maxSourcesPerCron) {
      void autoSavePatch({ maxSourcesPerCron: clamped });
    }
  }

  function handleSelectGeminiModel(nextModelId: string) {
    setGeminiModel(nextModelId);
    const meta = GEMINI_MODELS.find((m) => m.id === nextModelId);
    let nextLevel = geminiThinkingLevel;
    if (meta && !meta.supportedThinkingLevels.includes(geminiThinkingLevel)) {
      nextLevel = meta.defaultThinkingLevel;
      setGeminiThinkingLevel(nextLevel);
    }
    void autoSavePatch({ geminiModel: nextModelId, geminiThinkingLevel: nextLevel });
  }

  async function handlePruneFeedNow() {
    setPruningFeed(true);
    try {
      const res = await api.pruneFeed();
      notify(
        "info",
        `已清理 ${res.deletedItems} 則過期資訊與 ${res.deletedTombstones} 筆舊去重記錄`
      );
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "清理失敗");
    } finally {
      setPruningFeed(false);
    }
  }

  async function handleTestService(svc: "gemini" | "threads") {
    setTestingSvc(svc);
    try {
      const res = await api.testConnection(svc);
      if (svc === "threads" && res.profile) {
        const profile = res.profile as { username?: string };
        notify("success", `Threads 連線成功：@${profile.username}`);
      } else {
        notify("success", `Gemini (${String(res.model ?? geminiModel)}) 連線正常`);
      }
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "連線測試失敗");
    } finally {
      setTestingSvc(null);
    }
  }

  async function handleRefreshThreadsToken() {
    setRefreshingToken(true);
    try {
      const res = await api.refreshThreadsToken();
      notify("success", res.reason || "已更新 Threads 憑證");
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刷新憑證失敗");
    } finally {
      setRefreshingToken(false);
    }
  }

  async function handleExchangeShortToken() {
    if (!shortTokenInput.trim()) return;
    setExchangingToken(true);
    try {
      const res = await api.exchangeShortThreadsToken(shortTokenInput.trim());
      setExchangedLongToken(res.accessToken);
      setShortTokenInput("");
      const accountLabel = res.username ? ` @${res.username}` : "";
      notify(
        "success",
        res.mode === "direct_long_lived"
          ? `已驗證${accountLabel}並套用 60 天用戶憑證（至 ${formatVancouverTime(res.expiresAt)}）`
          : `已換取${accountLabel} 60 天長效憑證（至 ${formatVancouverTime(res.expiresAt)}）`
      );
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "驗證或套用憑證失敗");
    } finally {
      setExchangingToken(false);
    }
  }

  async function handleAddChannel(e: React.FormEvent) {
    e.preventDefault();
    const name = newChannelName.trim();
    if (!name) return;
    setAddingChannel(true);
    try {
      await api.createChannel({ name, sort_order: channels.length + 1 });
      setNewChannelName("");
      notify("success", `已新增「${name}」`);
      await onRefresh();
      requestAnimationFrame(() => {
        const el = channelsListRef.current;
        if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      });
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "新增失敗");
    } finally {
      setAddingChannel(false);
    }
  }

  async function handleRenameChannel(id: string) {
    const name = editingChannelName.trim();
    if (!name) return;
    setBusyChannelId(id);
    try {
      await api.updateChannel(id, { name });
      setEditingChannelId(null);
      notify("success", `已更新為「${name}」`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新失敗");
    } finally {
      setBusyChannelId(null);
    }
  }

  async function handleDeleteChannel(ch: Channel) {
    if (!confirm(`確定刪除「${ch.name}」？`)) return;
    setBusyChannelId(ch.id);
    try {
      await api.deleteChannel(ch.id);
      notify("info", `已刪除「${ch.name}」`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除失敗");
    } finally {
      setBusyChannelId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
        {/* Left: Channels List */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3 lg:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="rounded-lg bg-emerald-50 p-1.5 text-emerald-700">
                <Layers className="h-4 w-4" />
              </div>
              <h2 className="text-sm font-semibold text-slate-900">分台管理 ({channels.length})</h2>
            </div>

            <form onSubmit={handleAddChannel} className="flex items-center gap-1.5 w-full sm:w-auto">
              <input
                type="text"
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value)}
                placeholder="新增分台..."
                className="min-w-0 flex-1 sm:w-36 rounded-lg border border-slate-300 px-2.5 py-1.5 text-base sm:text-xs focus:border-slate-900 focus:outline-none"
              />
              <button
                type="submit"
                disabled={addingChannel || !newChannelName.trim()}
                title="新增分台"
                aria-label="新增分台"
                className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {addingChannel ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
              </button>
            </form>
          </div>

          <div
            ref={channelsListRef}
            className="max-h-72 lg:max-h-[28rem] divide-y divide-slate-100 overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-slate-200"
          >
            {channels.map((ch) => {
              const isEditing = editingChannelId === ch.id;
              const isBusy = busyChannelId === ch.id;
              return (
                <div
                  key={ch.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50/70"
                >
                  {isEditing ? (
                    <div className="flex flex-1 items-center gap-1.5">
                      <input
                        type="text"
                        autoFocus
                        value={editingChannelName}
                        onChange={(e) => setEditingChannelName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleRenameChannel(ch.id);
                          } else if (e.key === "Escape") {
                            setEditingChannelId(null);
                          }
                        }}
                        className="min-w-0 flex-1 rounded-lg border border-slate-400 px-2 py-1 text-base sm:text-xs focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRenameChannel(ch.id)}
                        title="儲存"
                        className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingChannelId(null)}
                        title="取消"
                        className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-md border border-slate-300 text-slate-600"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <span className="font-medium text-slate-900">{ch.name}</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setEditingChannelId(ch.id);
                            setEditingChannelName(ch.name);
                          }}
                          title="編輯名稱"
                          aria-label="編輯名稱"
                          className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeleteChannel(ch)}
                          title="刪除分台"
                          aria-label="刪除分台"
                          className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Right: Gemini API, Threads API, and Database & Schedule */}
        <div className="space-y-4 lg:col-span-7">
          {/* Card 1: Gemini API */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="rounded-lg bg-indigo-50 p-1.5 text-indigo-600">
                  <KeyRound className="h-4 w-4" />
                </div>
                <h2 className="text-sm font-semibold text-slate-900">Gemini API</h2>
                <SecretBadge ok={status.secrets.geminiConfigured} />
              </div>
              <button
                type="button"
                disabled={testingSvc !== null}
                onClick={() => void handleTestService("gemini")}
                title="測試 Gemini 連線"
                aria-label="測試 Gemini 連線"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
              >
                {testingSvc === "gemini" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Zap className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">模型</label>
                <select
                  value={geminiModel}
                  onChange={(e) => handleSelectGeminiModel(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
                >
                  {GEMINI_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">思考深度</label>
                <select
                  value={geminiThinkingLevel}
                  onChange={(e) => {
                    const next = e.target.value as ThinkingLevel;
                    setGeminiThinkingLevel(next);
                    void autoSavePatch({ geminiThinkingLevel: next });
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
                >
                  {currentModelMeta.supportedThinkingLevels.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {THINKING_LEVEL_LABELS[lvl]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">字數上限</label>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="字數上限"
                  value={defaultMaxLengthInput}
                  onChange={(e) => setDefaultMaxLengthInput(e.target.value.replace(/\D/g, ""))}
                  onBlur={commitMaxLength}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="450"
                  className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-base sm:text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>
          </section>

          {/* Card 2: Meta Threads API */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="rounded-lg bg-slate-900 px-2 py-1 text-xs font-black text-white">
                  @
                </div>
                <h2 className="text-sm font-semibold text-slate-900">Threads API</h2>
                <SecretBadge
                  ok={
                    status.secrets.threadsTokenConfigured &&
                    status.secrets.threadsAppSecretConfigured
                  }
                />
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={testingSvc !== null}
                  onClick={() => void handleTestService("threads")}
                  title="測試 Threads 連線"
                  aria-label="測試 Threads 連線"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  {testingSvc === "threads" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Zap className="h-3.5 w-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  disabled={refreshingToken}
                  onClick={() => void handleRefreshThreadsToken()}
                  title="立即續期 60 天憑證"
                  aria-label="立即續期 60 天憑證"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshingToken ? "animate-spin" : ""}`} />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRefreshToken}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setAutoRefreshToken(next);
                    void autoSavePatch({ autoRefreshThreadsToken: next });
                  }}
                  className="rounded border-slate-300"
                />
                自動續期 60 天憑證
              </label>
              {status.threadsToken.expiresAt && (
                <span className="font-medium text-emerald-700">
                  尚餘 {status.threadsToken.daysRemaining ?? "?"} 天
                </span>
              )}
            </div>

            <div className="flex gap-1.5">
              <input
                type="password"
                value={shortTokenInput}
                onChange={(e) => setShortTokenInput(e.target.value)}
                placeholder="貼上用戶憑證（60 天）或短期 Token..."
                className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-base sm:text-xs focus:border-slate-900 focus:outline-none"
              />
              <button
                type="button"
                disabled={exchangingToken || !shortTokenInput.trim()}
                onClick={() => void handleExchangeShortToken()}
                title="驗證並套用 60 天憑證（自動支援用戶憑證／短期 Token）"
                aria-label="驗證並套用 60 天憑證"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {exchangingToken ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            {exchangedLongToken && (
              <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[10px]">
                <code className="flex-1 truncate font-mono text-emerald-900">
                  {exchangedLongToken}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(exchangedLongToken);
                    notify("info", "已複製長效 Token");
                  }}
                  title="複製"
                  className="text-emerald-700 hover:text-emerald-900"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </section>

          {/* Card 3: Database & Schedule */}
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="rounded-lg bg-sky-50 p-1.5 text-sky-700">
                  <Database className="h-4 w-4" />
                </div>
                <h2 className="text-sm font-semibold text-slate-900">資料庫與排程</h2>
              </div>
              <button
                type="button"
                disabled={pruningFeed}
                onClick={() => void handlePruneFeedNow()}
                title="立即清理過期資訊"
                aria-label="立即清理過期資訊"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-50"
              >
                <Eraser className={`h-3.5 w-3.5 ${pruningFeed ? "animate-pulse" : ""}`} />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  系統日誌保留天數
                </label>
                <select
                  value={logRetentionDays}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setLogRetentionDays(next);
                    void autoSavePatch({ logRetentionDays: next });
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  {LOG_RETENTION_OPTIONS.map((d) => (
                    <option key={d} value={d}>
                      {d} 天
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  單次排程抓取上限
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="單次排程抓取上限"
                  value={maxSourcesPerCronInput}
                  onChange={(e) => setMaxSourcesPerCronInput(e.target.value.replace(/\D/g, ""))}
                  onBlur={commitMaxSourcesPerCron}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="6"
                  className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-base sm:text-xs focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Cloudflare 免費額度檢查 */}
      <QuotaCheckCard quota={status.quota} />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Sub-tab 2: 資訊設定（資訊帖文風格清單 + 資訊源管理）                              */
/* -------------------------------------------------------------------------- */

function FeedSettingsPanel({
  sources,
  crawlerEnabled,
  initialRetentionPastDays,
  initialFilterKeywords,
  onRefreshSources,
  markAutoSave,
  notify,
}: {
  sources: DataSource[];
  crawlerEnabled: boolean;
  initialRetentionPastDays: number;
  initialFilterKeywords: string[];
  onRefreshSources: () => Promise<void>;
  markAutoSave: (state: "idle" | "saving" | "saved") => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}) {
  const [retentionPastDays, setRetentionPastDays] = useState<number>(initialRetentionPastDays);
  const [retentionPastDaysInput, setRetentionPastDaysInput] = useState<string>(
    String(initialRetentionPastDays)
  );
  const [savingRetention, setSavingRetention] = useState(false);
  const retentionDebounceRef = useRef<number | null>(null);
  const [filterKeywords, setFilterKeywords] = useState<string[]>(initialFilterKeywords);
  const [filterInput, setFilterInput] = useState("");
  const [savingFilter, setSavingFilter] = useState(false);

  useEffect(() => {
    setRetentionPastDays(initialRetentionPastDays);
    setRetentionPastDaysInput(String(initialRetentionPastDays));
  }, [initialRetentionPastDays]);

  useEffect(() => {
    return () => {
      if (retentionDebounceRef.current) {
        window.clearTimeout(retentionDebounceRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setFilterKeywords(initialFilterKeywords);
  }, [initialFilterKeywords]);

  async function saveRetentionPastDays(nextDays: number) {
    const normalized = Math.max(
      0,
      Math.min(FEED_RETENTION_PAST_DAYS_MAX, Math.floor(Number.isFinite(nextDays) ? nextDays : 0))
    );
    const prev = retentionPastDays;
    setRetentionPastDays(normalized);
    setRetentionPastDaysInput(String(normalized));
    if (normalized === prev) return;
    setSavingRetention(true);
    markAutoSave("saving");
    try {
      await api.updateSettings({ feedRetentionPastDays: normalized });
      await onRefreshSources();
      markAutoSave("saved");
      notify(
        "success",
        normalized === 0
          ? "已更新為僅保留當日資訊（每天清除昨日資訊）"
          : `已更新為保留當日及過去 ${normalized} 天資訊`
      );
    } catch (err) {
      setRetentionPastDays(prev);
      setRetentionPastDaysInput(String(prev));
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "更新刪除過去項目天數失敗");
    } finally {
      setSavingRetention(false);
    }
  }

  function handleRetentionInputChange(raw: string) {
    const digitsOnly = raw.replace(/[^0-9]/g, "").slice(0, 2);
    setRetentionPastDaysInput(digitsOnly);
    if (retentionDebounceRef.current) {
      window.clearTimeout(retentionDebounceRef.current);
      retentionDebounceRef.current = null;
    }
    if (digitsOnly === "") return;
    const parsed = Math.max(0, Math.min(FEED_RETENTION_PAST_DAYS_MAX, Number(digitsOnly)));
    retentionDebounceRef.current = window.setTimeout(() => {
      retentionDebounceRef.current = null;
      void saveRetentionPastDays(parsed);
    }, 550);
  }

  function commitRetentionInput(raw: string) {
    if (retentionDebounceRef.current) {
      window.clearTimeout(retentionDebounceRef.current);
      retentionDebounceRef.current = null;
    }
    const trimmed = raw.trim();
    const parsed =
      trimmed === ""
        ? 0
        : Math.max(0, Math.min(FEED_RETENTION_PAST_DAYS_MAX, Math.floor(Number(trimmed) || 0)));
    setRetentionPastDaysInput(String(parsed));
    if (parsed !== retentionPastDays) {
      void saveRetentionPastDays(parsed);
    }
  }

  async function persistFilterKeywords(nextList: string[]) {
    const prev = filterKeywords;
    setFilterKeywords(nextList);
    setSavingFilter(true);
    markAutoSave("saving");
    try {
      await api.updateSettings({ feedFilterKeywords: nextList });
      await onRefreshSources();
      markAutoSave("saved");
    } catch (err) {
      setFilterKeywords(prev);
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "自動儲存過濾清單失敗");
    } finally {
      setSavingFilter(false);
    }
  }

  function handleAddFilterKeyword() {
    const rawParts = filterInput
      .split(/[,，、\n]+/)
      .map((part) => part.trim().slice(0, 120))
      .filter(Boolean);
    if (rawParts.length === 0) return;

    const existingLower = new Set(filterKeywords.map((k) => k.toLowerCase()));
    const next = [...filterKeywords];
    let added = 0;
    for (const part of rawParts) {
      const lower = part.toLowerCase();
      if (existingLower.has(lower)) continue;
      if (next.length >= 100) break;
      existingLower.add(lower);
      next.push(part);
      added++;
    }
    setFilterInput("");
    if (added === 0) {
      notify("info", "該關鍵字已在過濾清單中");
      return;
    }
    void persistFilterKeywords(next);
  }

  function handleRemoveFilterKeyword(keyword: string) {
    const next = filterKeywords.filter((k) => k !== keyword);
    void persistFilterKeywords(next);
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
        {/* Left column: Retention Past Days */}
        <section className="rounded-2xl border border-slate-200 bg-white shadow-xs lg:col-span-5">
          <div className="flex items-center justify-between gap-3 px-4 py-3.5">
            <div className="flex items-center gap-2 min-w-0">
              <div className="rounded-lg bg-amber-50 p-1.5 text-amber-600 shrink-0">
                <CalendarDays className="h-4 w-4" />
              </div>
              <h3
                className="text-sm font-semibold text-slate-900 truncate"
                title="0 天 = 每天清除昨天及更早的資訊（僅保留當日）；N 天 = 保留當日及過去 N 天"
              >
                刪除過去項目天數
              </h3>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                title="0 = 僅保留當日（清除昨日資訊）；上限 30 天"
                aria-label="刪除過去項目天數"
                disabled={savingRetention}
                value={retentionPastDaysInput}
                onChange={(e) => handleRetentionInputChange(e.target.value)}
                onBlur={() => commitRetentionInput(retentionPastDaysInput)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitRetentionInput(retentionPastDaysInput);
                  }
                }}
                className="w-16 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-center font-mono text-base sm:text-xs font-semibold text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
              />
              <span className="text-xs text-slate-500">天</span>
            </div>
          </div>
        </section>

        {/* Right column: Filter Keywords */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3 lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="rounded-lg bg-rose-50 p-1.5 text-rose-600 shrink-0">
                <Filter className="h-4 w-4" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900">
                過濾清單 ({filterKeywords.length})
              </h3>
            </div>
            {filterKeywords.length > 0 && (
              <button
                type="button"
                disabled={savingFilter}
                onClick={() => void persistFilterKeywords([])}
                title="清空所有過濾關鍵字"
                className="rounded-lg px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40"
              >
                清空
              </button>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleAddFilterKeyword();
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={filterInput}
              onChange={(e) => setFilterInput(e.target.value)}
              placeholder="輸入過濾字詞（可用逗號分隔）..."
              className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingFilter || !filterInput.trim()}
              title="新增過濾字詞"
              aria-label="新增過濾字詞"
              className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 active:scale-95 transition disabled:opacity-40"
            >
              {savingFilter ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
            </button>
          </form>

          {filterKeywords.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-3 py-2.5 text-center text-xs text-slate-400">
              尚未設定過濾字詞
            </p>
          ) : (
            <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto overscroll-contain">
              {filterKeywords.map((kw) => (
                <span
                  key={kw}
                  className="inline-flex max-w-full items-center gap-1 rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-1 text-xs font-medium text-rose-800"
                >
                  <span className="truncate">{kw}</span>
                  <button
                    type="button"
                    disabled={savingFilter}
                    onClick={() => handleRemoveFilterKeyword(kw)}
                    title={`移除「${kw}」`}
                    aria-label={`移除「${kw}」`}
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-rose-500 hover:bg-rose-200/70 hover:text-rose-800 disabled:opacity-40"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center gap-2 px-1">
          <Rss className="h-4 w-4 shrink-0 text-indigo-600" />
          <h3 className="text-sm font-semibold text-slate-900">
            資訊源管理 ({sources.length})
          </h3>
        </div>
        <Suspense
          fallback={
            <div className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white py-10 text-xs text-slate-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 載入資訊源設定中...
            </div>
          }
        >
          <SourcesTab
            sources={sources}
            crawlerEnabled={crawlerEnabled}
            onRefresh={onRefreshSources}
            notify={notify}
          />
        </Suspense>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Sub-tab 3: Amazon 設定                                                      */
/* -------------------------------------------------------------------------- */

function AmazonSettingsPanel({
  status,
  onRefresh,
  markAutoSave,
  notify,
}: {
  status: SystemStatus;
  onRefresh: () => Promise<void>;
  markAutoSave: (state: "idle" | "saving" | "saved") => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}) {
  const [creatorsState, setCreatorsState] = useState<AmazonCreatorsRuntimeState>(
    status.amazonCreators
  );
  const [searchDefaultCategory, setSearchDefaultCategory] = useState<AmazonCaSearchIndex>(
    status.amazonSearchDefaultCategory
  );
  const [savingDefaultCategory, setSavingDefaultCategory] = useState(false);
  const [searchDefaultMinDiscount, setSearchDefaultMinDiscount] = useState<number>(
    status.amazonSearchDefaultMinDiscount
  );
  const [searchDefaultDiscountInput, setSearchDefaultDiscountInput] = useState<string>(
    String(status.amazonSearchDefaultMinDiscount)
  );
  const [savingDefaultDiscount, setSavingDefaultDiscount] = useState(false);
  const [historyRetentionDays, setHistoryRetentionDays] = useState<number>(
    status.amazonHistoryRetentionDays
  );
  const [historyRetentionInput, setHistoryRetentionInput] = useState<string>(
    String(status.amazonHistoryRetentionDays)
  );
  const [savingHistoryRetention, setSavingHistoryRetention] = useState(false);
  const [curatedRetentionDays, setCuratedRetentionDays] = useState<number>(
    status.amazonCuratedRetentionDays
  );
  const [curatedRetentionInput, setCuratedRetentionInput] = useState<string>(
    String(status.amazonCuratedRetentionDays)
  );
  const [savingCuratedRetention, setSavingCuratedRetention] = useState(false);
  const [autoGenerateOnOpen, setAutoGenerateOnOpen] = useState<boolean>(() =>
    readAmazonAutoGeneratePref()
  );
  const [camelTestUrl, setCamelTestUrl] = useState(
    "https://ca.camelcamelcamel.com/top_drops/feed?t=recent&"
  );
  const [camelTesting, setCamelTesting] = useState(false);
  const [camelResult, setCamelResult] = useState<Awaited<
    ReturnType<typeof api.testCamelRss>
  > | null>(null);

  const defaultDiscountDebounceRef = useRef<number | null>(null);
  const historyRetentionDebounceRef = useRef<number | null>(null);
  const curatedRetentionDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    setCreatorsState(status.amazonCreators);
    setSearchDefaultCategory(status.amazonSearchDefaultCategory);
    setSearchDefaultMinDiscount(status.amazonSearchDefaultMinDiscount);
    setSearchDefaultDiscountInput(String(status.amazonSearchDefaultMinDiscount));
    setHistoryRetentionDays(status.amazonHistoryRetentionDays);
    setHistoryRetentionInput(String(status.amazonHistoryRetentionDays));
    setCuratedRetentionDays(status.amazonCuratedRetentionDays);
    setCuratedRetentionInput(String(status.amazonCuratedRetentionDays));
  }, [status]);

  useEffect(() => {
    return () => {
      if (defaultDiscountDebounceRef.current) {
        window.clearTimeout(defaultDiscountDebounceRef.current);
      }
      if (historyRetentionDebounceRef.current) {
        window.clearTimeout(historyRetentionDebounceRef.current);
      }
      if (curatedRetentionDebounceRef.current) {
        window.clearTimeout(curatedRetentionDebounceRef.current);
      }
    };
  }, []);

  async function handleToggleCreatorsEnabled(next: boolean) {
    const prev = creatorsState;
    setCreatorsState((curr) => ({
      ...curr,
      enabled: next,
      status: next ? (curr.configured ? "active" : "unconfigured") : "disabled",
      cooldownUntil: next ? null : curr.cooldownUntil,
      cooldownReason: next ? null : curr.cooldownReason,
      lastError: next ? null : curr.lastError,
    }));
    markAutoSave("saving");
    try {
      await api.updateSettings({ amazonCreatorsEnabled: next });
      await onRefresh();
      markAutoSave("saved");
      notify("success", next ? "已啟用 Amazon Creators API" : "已停用 Amazon Creators API");
    } catch (err) {
      setCreatorsState(prev);
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "更新 Amazon Creators API 設定失敗");
    }
  }

  async function handleChangeSearchDefaultCategory(next: AmazonCaSearchIndex) {
    const prev = searchDefaultCategory;
    setSearchDefaultCategory(next);
    setSavingDefaultCategory(true);
    markAutoSave("saving");
    try {
      await api.updateSettings({ amazonSearchDefaultCategory: next });
      await onRefresh();
      markAutoSave("saved");
      const label =
        AMAZON_CREATORS_SEARCH_CATEGORIES.find((c) => c.value === next)?.label ?? "全部分類";
      notify("success", `已將產品搜尋預設分頁設為「${label}」`);
    } catch (err) {
      setSearchDefaultCategory(prev);
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "更新預設分頁失敗");
    } finally {
      setSavingDefaultCategory(false);
    }
  }

  async function handleChangeSearchDefaultMinDiscount(nextRaw: number) {
    const next = Math.max(0, Math.min(AMAZON_SEARCH_MIN_DISCOUNT_MAX, Math.round(nextRaw)));
    if (next === searchDefaultMinDiscount) {
      setSearchDefaultDiscountInput(String(next));
      return;
    }
    const prev = searchDefaultMinDiscount;
    setSearchDefaultMinDiscount(next);
    setSearchDefaultDiscountInput(String(next));
    setSavingDefaultDiscount(true);
    markAutoSave("saving");
    try {
      await api.updateSettings({ amazonSearchDefaultMinDiscount: next });
      await onRefresh();
      markAutoSave("saved");
      const label = next === 0 ? "不限折扣" : `${next}% 以上`;
      notify("success", `已將產品搜尋預設折扣設為「${label}」`);
    } catch (err) {
      setSearchDefaultMinDiscount(prev);
      setSearchDefaultDiscountInput(String(prev));
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "更新預設折扣失敗");
    } finally {
      setSavingDefaultDiscount(false);
    }
  }

  function handleSearchDefaultDiscountInputChange(rawValue: string) {
    const cleaned = rawValue.replace(/[^0-9]/g, "").slice(0, 2);
    setSearchDefaultDiscountInput(cleaned);
    if (defaultDiscountDebounceRef.current) {
      window.clearTimeout(defaultDiscountDebounceRef.current);
      defaultDiscountDebounceRef.current = null;
    }
    if (cleaned === "") return;
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed)) return;
    defaultDiscountDebounceRef.current = window.setTimeout(() => {
      defaultDiscountDebounceRef.current = null;
      void handleChangeSearchDefaultMinDiscount(parsed);
    }, 550);
  }

  function commitSearchDefaultDiscountInput(rawValue: string) {
    if (defaultDiscountDebounceRef.current) {
      window.clearTimeout(defaultDiscountDebounceRef.current);
      defaultDiscountDebounceRef.current = null;
    }
    const trimmed = rawValue.trim();
    if (trimmed === "") {
      setSearchDefaultDiscountInput(String(searchDefaultMinDiscount));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setSearchDefaultDiscountInput(String(searchDefaultMinDiscount));
      return;
    }
    void handleChangeSearchDefaultMinDiscount(parsed);
  }

  async function handleChangeHistoryRetentionDays(nextRaw: number) {
    const next = Math.max(0, Math.min(AMAZON_HISTORY_RETENTION_MAX_DAYS, Math.round(nextRaw)));
    if (next === historyRetentionDays) {
      setHistoryRetentionInput(String(next));
      return;
    }
    const prev = historyRetentionDays;
    setHistoryRetentionDays(next);
    setHistoryRetentionInput(String(next));
    setSavingHistoryRetention(true);
    markAutoSave("saving");
    try {
      await api.updateSettings({ amazonHistoryRetentionDays: next });
      await onRefresh();
      markAutoSave("saved");
      const label = next === 0 ? "永久保留" : `${next} 天`;
      notify("success", `已將發佈記錄保存期限設為「${label}」`);
    } catch (err) {
      setHistoryRetentionDays(prev);
      setHistoryRetentionInput(String(prev));
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "更新發佈記錄保存期限失敗");
    } finally {
      setSavingHistoryRetention(false);
    }
  }

  function handleHistoryRetentionInputChange(rawValue: string) {
    const cleaned = rawValue.replace(/[^0-9]/g, "").slice(0, 4);
    setHistoryRetentionInput(cleaned);
    if (historyRetentionDebounceRef.current) {
      window.clearTimeout(historyRetentionDebounceRef.current);
      historyRetentionDebounceRef.current = null;
    }
    if (cleaned === "") return;
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed)) return;
    historyRetentionDebounceRef.current = window.setTimeout(() => {
      historyRetentionDebounceRef.current = null;
      void handleChangeHistoryRetentionDays(parsed);
    }, 550);
  }

  function commitHistoryRetentionInput(rawValue: string) {
    if (historyRetentionDebounceRef.current) {
      window.clearTimeout(historyRetentionDebounceRef.current);
      historyRetentionDebounceRef.current = null;
    }
    const trimmed = rawValue.trim();
    if (trimmed === "") {
      setHistoryRetentionInput(String(historyRetentionDays));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setHistoryRetentionInput(String(historyRetentionDays));
      return;
    }
    void handleChangeHistoryRetentionDays(parsed);
  }

  async function handleChangeCuratedRetentionDays(nextRaw: number) {
    const next = Math.max(0, Math.min(AMAZON_CURATED_RETENTION_MAX_DAYS, Math.round(nextRaw)));
    if (next === curatedRetentionDays) {
      setCuratedRetentionInput(String(next));
      return;
    }
    const prev = curatedRetentionDays;
    setCuratedRetentionDays(next);
    setCuratedRetentionInput(String(next));
    setSavingCuratedRetention(true);
    markAutoSave("saving");
    try {
      await api.updateSettings({ amazonCuratedRetentionDays: next });
      await onRefresh();
      markAutoSave("saved");
      const label = next === 0 ? "不限（全部顯示）" : `${next} 天`;
      notify("success", `已將精選情報項目保存期設為「${label}」`);
    } catch (err) {
      setCuratedRetentionDays(prev);
      setCuratedRetentionInput(String(prev));
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "更新精選情報項目保存期失敗");
    } finally {
      setSavingCuratedRetention(false);
    }
  }

  function handleCuratedRetentionInputChange(rawValue: string) {
    const cleaned = rawValue.replace(/[^0-9]/g, "").slice(0, 2);
    setCuratedRetentionInput(cleaned);
    if (curatedRetentionDebounceRef.current) {
      window.clearTimeout(curatedRetentionDebounceRef.current);
      curatedRetentionDebounceRef.current = null;
    }
    if (cleaned === "") return;
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed)) return;
    curatedRetentionDebounceRef.current = window.setTimeout(() => {
      curatedRetentionDebounceRef.current = null;
      void handleChangeCuratedRetentionDays(parsed);
    }, 550);
  }

  function commitCuratedRetentionInput(rawValue: string) {
    if (curatedRetentionDebounceRef.current) {
      window.clearTimeout(curatedRetentionDebounceRef.current);
      curatedRetentionDebounceRef.current = null;
    }
    const trimmed = rawValue.trim();
    if (trimmed === "") {
      setCuratedRetentionInput(String(curatedRetentionDays));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setCuratedRetentionInput(String(curatedRetentionDays));
      return;
    }
    void handleChangeCuratedRetentionDays(parsed);
  }

  async function handleTestCamelRss(overrideUrl?: string) {
    const targetUrl = (overrideUrl ?? camelTestUrl).trim();
    if (overrideUrl) setCamelTestUrl(overrideUrl);
    setCamelTesting(true);
    try {
      const res = await api.testCamelRss(targetUrl);
      setCamelResult(res);
      if (res.ok) {
        notify("success", `Worker 實測成功：HTTP ${res.httpStatus}（${res.itemCount} 筆 · ${res.latencyMs}ms）`);
      } else {
        notify("error", `Worker 實測失敗：${res.error ?? `HTTP ${res.httpStatus ?? "error"}`}`);
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "測試請求失敗");
    } finally {
      setCamelTesting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
        {/* Left column: Amazon Creators API + Worker CamelCamelCamel RSS Probe */}
        <div className="space-y-4 lg:col-span-6">
          <AmazonCreatorsCard
            secrets={status.secrets}
            creatorsState={creatorsState}
            onToggleEnabled={(enabled) => {
              void handleToggleCreatorsEnabled(enabled);
            }}
            onRefresh={onRefresh}
            notify={notify}
          />

          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="rounded-lg bg-amber-50 p-1.5 text-amber-600 shrink-0">
                  <Rss className="h-4 w-4" />
                </div>
                <h3 className="text-sm font-semibold text-slate-900 truncate">
                  CamelCamelCamel RSS 實測（Worker 端）
                </h3>
              </div>
              <button
                type="button"
                disabled={camelTesting || !camelTestUrl.trim()}
                onClick={() => void handleTestCamelRss()}
                title="由 Cloudflare Worker 實測抓取"
                aria-label="由 Cloudflare Worker 實測抓取"
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {camelTesting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Zap className="h-3.5 w-3.5" />
                )}
                測試
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                {
                  label: "即時降價",
                  url: "https://ca.camelcamelcamel.com/top_drops/feed?t=recent&",
                },
                {
                  label: "每日降價",
                  url: "https://ca.camelcamelcamel.com/top_drops/feed?t=daily",
                },
                {
                  label: "熱門商品",
                  url: "https://ca.camelcamelcamel.com/popular.xml?deal=0",
                },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={camelTesting}
                  onClick={() => void handleTestCamelRss(preset.url)}
                  className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                    camelTestUrl === preset.url
                      ? "border-amber-300 bg-amber-50 text-amber-800"
                      : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <input
              type="url"
              value={camelTestUrl}
              onChange={(e) => setCamelTestUrl(e.target.value)}
              aria-label="CamelCamelCamel RSS 測試網址"
              className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
            />

            {camelResult && (
              <div
                className={`rounded-xl border p-3 text-xs space-y-2 ${
                  camelResult.ok
                    ? "border-emerald-200 bg-emerald-50/60 text-emerald-900"
                    : "border-rose-200 bg-rose-50/70 text-rose-900"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  {camelResult.ok ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  ) : (
                    <XCircle className="h-4 w-4 text-rose-600 shrink-0" />
                  )}
                  <span className="font-mono">
                    HTTP {camelResult.httpStatus ?? "ERR"}
                  </span>
                  <span className="text-[11px] opacity-80">{camelResult.latencyMs}ms</span>
                  {camelResult.ok && (
                    <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[11px] text-emerald-800">
                      RSS {camelResult.itemCount} 筆
                    </span>
                  )}
                  {camelResult.cfRay && (
                    <span className="font-mono text-[10px] opacity-70">
                      cf-ray: {camelResult.cfRay}
                    </span>
                  )}
                </div>

                {camelResult.contentType && (
                  <div className="font-mono text-[11px] opacity-75">
                    {camelResult.contentType}
                    {camelResult.server ? ` · ${camelResult.server}` : ""}
                  </div>
                )}

                {camelResult.ok && camelResult.sampleItems.length > 0 && (
                  <ul className="space-y-1 border-t border-emerald-200/70 pt-2 text-[11px]">
                    {camelResult.sampleItems.slice(0, 3).map((it, idx) => (
                      <li key={idx} className="truncate">
                        • {it.title}
                        {it.pubDate ? (
                          <span className="ml-1.5 opacity-70">({it.pubDate})</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}

                {!camelResult.ok && (
                  <div className="space-y-1 border-t border-rose-200/70 pt-2 text-[11px]">
                    {camelResult.error && <div className="font-medium">{camelResult.error}</div>}
                    {camelResult.snippet && (
                      <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-white/80 p-2 font-mono text-[10px] text-rose-800">
                        {camelResult.snippet}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Right column: Grouped Search, Retention & Auto-Generate Preferences */}
        <section className="rounded-2xl border border-slate-200 bg-white shadow-xs divide-y divide-slate-100 lg:col-span-6">
          {/* Product Search Defaults */}
          <div className="px-4 py-3.5 space-y-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <div className="rounded-lg bg-indigo-50 p-1.5 text-indigo-600 shrink-0">
                <Search className="h-4 w-4" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900">產品搜尋預設設定</h3>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="flex items-center justify-between gap-2 text-xs text-slate-600">
                <span className="shrink-0">預設分頁</span>
                <select
                  aria-label="產品搜尋預設分頁"
                  disabled={savingDefaultCategory}
                  value={searchDefaultCategory}
                  onChange={(e) =>
                    void handleChangeSearchDefaultCategory(e.target.value as AmazonCaSearchIndex)
                  }
                  className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
                >
                  {AMAZON_CREATORS_SEARCH_CATEGORIES.map((cat) => (
                    <option key={cat.value} value={cat.value}>
                      {cat.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex items-center justify-between sm:justify-end gap-2 text-xs text-slate-600">
                <span className="shrink-0">預設折扣</span>
                <div className="inline-flex items-center gap-1.5">
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    title="0 = 不限"
                    aria-label="產品搜尋預設最低折扣百分比"
                    disabled={savingDefaultDiscount}
                    value={searchDefaultDiscountInput}
                    onChange={(e) => handleSearchDefaultDiscountInputChange(e.target.value)}
                    onBlur={() => commitSearchDefaultDiscountInput(searchDefaultDiscountInput)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitSearchDefaultDiscountInput(searchDefaultDiscountInput);
                      }
                    }}
                    placeholder="0"
                    className="w-16 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-base sm:text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
                  />
                  <span className="font-medium text-slate-600">%</span>
                </div>
              </div>
            </div>
          </div>

          {/* Curated Deals Retention (applies only to 精選情報 items) */}
          <div className="flex items-center justify-between gap-3 px-4 py-3.5">
            <div className="flex items-center gap-2 min-w-0">
              <div className="rounded-lg bg-amber-50 p-1.5 text-amber-600 shrink-0">
                <Flame className="h-4 w-4" />
              </div>
              <h3
                title="僅套用於 Amazon「精選情報」清單項目（0 = 不限）"
                className="text-sm font-semibold text-slate-900 truncate"
              >
                精選情報項目保存期
              </h3>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                title="僅套用於精選情報（0 = 不限，上限 90 天）"
                aria-label="精選情報項目保存天數"
                disabled={savingCuratedRetention}
                value={curatedRetentionInput}
                onChange={(e) => handleCuratedRetentionInputChange(e.target.value)}
                onBlur={() => commitCuratedRetentionInput(curatedRetentionInput)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitCuratedRetentionInput(curatedRetentionInput);
                  }
                }}
                placeholder="7"
                className="w-20 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-base sm:text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
              />
              <span className="text-xs font-medium text-slate-600">天</span>
            </div>
          </div>

          {/* Publish History Retention */}
          <div className="flex items-center justify-between gap-3 px-4 py-3.5">
            <div className="flex items-center gap-2 min-w-0">
              <div className="rounded-lg bg-emerald-50 p-1.5 text-emerald-600 shrink-0">
                <ClipboardList className="h-4 w-4" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900 truncate">發佈記錄保存期限</h3>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                title="0 = 永久"
                aria-label="發佈記錄保存天數"
                disabled={savingHistoryRetention}
                value={historyRetentionInput}
                onChange={(e) => handleHistoryRetentionInputChange(e.target.value)}
                onBlur={() => commitHistoryRetentionInput(historyRetentionInput)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitHistoryRetentionInput(historyRetentionInput);
                  }
                }}
                placeholder="90"
                className="w-20 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-base sm:text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
              />
              <span className="text-xs font-medium text-slate-600">天</span>
            </div>
          </div>

          {/* Auto-Generate Post When Opening Amazon Editor */}
          <div className="flex items-center justify-between gap-3 px-4 py-3.5">
            <div className="flex items-center gap-2 min-w-0">
              <div className="rounded-lg bg-violet-50 p-1.5 text-violet-600 shrink-0">
                <Sparkles className="h-4 w-4" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900 truncate">
                開啟編輯器時自動生成帖文
              </h3>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={autoGenerateOnOpen}
              aria-label="切換開啟 Amazon 編輯器時自動生成帖文"
              onClick={() => {
                const next = !autoGenerateOnOpen;
                setAutoGenerateOnOpen(next);
                writeAmazonAutoGeneratePref(next);
                notify("success", next ? "已開啟自動生成帖文" : "已關閉自動生成帖文");
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors focus:outline-none ${
                autoGenerateOnOpen ? "bg-indigo-600" : "bg-slate-300"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                  autoGenerateOnOpen ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

function WalmartSettingsPanel({
  status,
  onRefresh,
  markAutoSave,
  notify,
}: {
  status: SystemStatus;
  onRefresh: () => Promise<void>;
  markAutoSave: (state: "idle" | "saving" | "saved") => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}) {
  const [minDiscountInput, setMinDiscountInput] = useState<string>(
    String(status.walmartDefaultMinDiscount)
  );
  const [savingDiscount, setSavingDiscount] = useState(false);
  const [historyRetentionInput, setHistoryRetentionInput] = useState<string>(
    String(status.walmartHistoryRetentionDays)
  );
  const [savingHistoryRetention, setSavingHistoryRetention] = useState(false);

  useEffect(() => {
    setMinDiscountInput(String(status.walmartDefaultMinDiscount));
  }, [status.walmartDefaultMinDiscount]);

  useEffect(() => {
    setHistoryRetentionInput(String(status.walmartHistoryRetentionDays));
  }, [status.walmartHistoryRetentionDays]);

  function handleDiscountChange(raw: string) {
    const digits = raw.replace(/[^0-9]/g, "").slice(0, 2);
    setMinDiscountInput(digits);
  }

  async function commitMinDiscount(raw: string) {
    const parsed = raw.trim() === "" ? 0 : Math.round(Number(raw));
    const normalized = Number.isFinite(parsed)
      ? Math.max(0, Math.min(WALMART_MIN_DISCOUNT_MAX, parsed))
      : status.walmartDefaultMinDiscount;
    setMinDiscountInput(String(normalized));
    if (normalized === status.walmartDefaultMinDiscount) return;

    setSavingDiscount(true);
    markAutoSave("saving");
    try {
      await api.updateSettings({ walmartDefaultMinDiscount: normalized });
      await onRefresh();
      markAutoSave("saved");
      notify(
        "success",
        normalized > 0
          ? `已更新 Walmart 預設高折扣門檻為 ≥ ${normalized}%`
          : "已更新 Walmart 預設折扣篩選為不限"
      );
    } catch (err) {
      setMinDiscountInput(String(status.walmartDefaultMinDiscount));
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "儲存 Walmart 折扣設定失敗");
    } finally {
      setSavingDiscount(false);
    }
  }

  function handleHistoryRetentionChange(raw: string) {
    const digits = raw.replace(/[^0-9]/g, "").slice(0, 4);
    setHistoryRetentionInput(digits);
  }

  async function commitHistoryRetention(raw: string) {
    const parsed = raw.trim() === "" ? 0 : Math.round(Number(raw));
    const normalized = Number.isFinite(parsed)
      ? Math.max(0, Math.min(WALMART_HISTORY_RETENTION_MAX_DAYS, parsed))
      : status.walmartHistoryRetentionDays;
    setHistoryRetentionInput(String(normalized));
    if (normalized === status.walmartHistoryRetentionDays) return;

    setSavingHistoryRetention(true);
    markAutoSave("saving");
    try {
      await api.updateSettings({ walmartHistoryRetentionDays: normalized });
      await onRefresh();
      markAutoSave("saved");
      notify(
        "success",
        normalized === 0
          ? "已更新 Walmart 發佈記錄保存期限為永久保存"
          : `已更新 Walmart 發佈記錄保存期限為 ${normalized} 天`
      );
    } catch (err) {
      setHistoryRetentionInput(String(status.walmartHistoryRetentionDays));
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "儲存保存期限失敗");
    } finally {
      setSavingHistoryRetention(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white shadow-xs divide-y divide-slate-100">
        <div className="flex items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="rounded-lg bg-sky-50 p-1.5 text-sky-600 shrink-0">
              <Store className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900 truncate">
              清倉預設高折扣門檻
            </h3>
          </div>

          <div className="flex items-center gap-1.5 text-xs shrink-0">
            <span className="text-slate-500">≥</span>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              title="0 = 不限折扣，1–99 = 最低折扣百分比"
              aria-label="Walmart 預設最低折扣百分比"
              disabled={savingDiscount}
              value={minDiscountInput}
              onChange={(e) => handleDiscountChange(e.target.value)}
              onBlur={() => void commitMinDiscount(minDiscountInput)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitMinDiscount(minDiscountInput);
                }
              }}
              placeholder="30"
              className="w-16 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-base sm:text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
            />
            <span className="font-medium text-slate-600">%</span>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="rounded-lg bg-emerald-50 p-1.5 text-emerald-600 shrink-0">
              <ClipboardList className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900 truncate">發佈記錄保存期限</h3>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              title="0 = 永久"
              aria-label="Walmart 發佈記錄保存天數"
              disabled={savingHistoryRetention}
              value={historyRetentionInput}
              onChange={(e) => handleHistoryRetentionChange(e.target.value)}
              onBlur={() => void commitHistoryRetention(historyRetentionInput)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitHistoryRetention(historyRetentionInput);
                }
              }}
              placeholder="90"
              className="w-20 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-base sm:text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
            />
            <span className="text-xs font-medium text-slate-600">天</span>
          </div>
        </div>
      </section>
    </div>
  );
}

function EventSettingsPanel({
  eventClusterEnabled,
  onRefresh,
  markAutoSave,
  notify,
}: {
  eventClusterEnabled: boolean;
  onRefresh: () => Promise<void>;
  markAutoSave: (state: "idle" | "saving" | "saved") => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}) {
  const [clusterEnabled, setClusterEnabled] = useState<boolean>(eventClusterEnabled);
  const [savingCluster, setSavingCluster] = useState(false);

  useEffect(() => {
    setClusterEnabled(eventClusterEnabled);
  }, [eventClusterEnabled]);

  async function handleToggleCluster(next: boolean) {
    setClusterEnabled(next);
    setSavingCluster(true);
    markAutoSave("saving");
    try {
      await api.updateSettings({ eventClusterEnabled: next });
      await onRefresh();
      markAutoSave("saved");
      notify(
        "success",
        next ? "已開啟相同活動跨來源整合" : "已關閉相同活動跨來源整合"
      );
    } catch (err) {
      setClusterEnabled(!next);
      markAutoSave("idle");
      notify("error", err instanceof Error ? err.message : "更新跨來源活動整合設定失敗");
    } finally {
      setSavingCluster(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="rounded-lg bg-indigo-50 p-1.5 text-indigo-600 shrink-0">
              <Layers className="h-4 w-4" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900 truncate">
              相同活動跨來源整合
            </h3>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={clusterEnabled}
            aria-label="切換相同活動跨來源整合"
            disabled={savingCluster}
            onClick={() => void handleToggleCluster(!clusterEnabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${
              clusterEnabled ? "bg-indigo-600" : "bg-slate-300"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                clusterEnabled ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>
      </section>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Quota & Secret Badges                                                       */
/* -------------------------------------------------------------------------- */

function QuotaCheckCard({ quota }: { quota: SystemStatus["quota"] }) {
  const cardTone =
    quota.status === "safe"
      ? "border-emerald-200 bg-emerald-50/70"
      : quota.status === "warning"
        ? "border-amber-200 bg-amber-50/70"
        : "border-rose-200 bg-rose-50/70";

  return (
    <section className={`rounded-2xl border p-4 ${cardTone}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {quota.status === "safe" ? (
            <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0" />
          ) : (
            <AlertTriangle
              className={`h-4 w-4 shrink-0 ${
                quota.status === "warning" ? "text-amber-700" : "text-rose-700"
              }`}
            />
          )}
          <h2 className="text-sm font-semibold text-slate-900">Cloudflare 免費額度檢查</h2>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
              quota.status === "safe"
                ? "bg-emerald-200/80 text-emerald-900"
                : quota.status === "warning"
                  ? "bg-amber-200/80 text-amber-900"
                  : "bg-rose-200/80 text-rose-900"
            }`}
          >
            {quota.status === "safe" ? "正常" : quota.status === "warning" ? "注意" : "超額風險"}
          </span>
        </div>
        <span className="inline-flex items-center gap-1 font-mono text-xs text-slate-600">
          <Gauge className="h-3.5 w-3.5" />
          Cron {quota.cronTriggerCount}/{quota.cronTriggerLimit}
        </span>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <QuotaBar
          label="每日請求"
          value={`${quota.dailyWorkerRequestsEst.toLocaleString()} / 100,000`}
          pct={quota.workerRequestPct}
        />
        <QuotaBar
          label="單次子請求"
          value={`${quota.peakSubrequestsPerCron} / ${quota.subrequestLimitPerInvocation}`}
          pct={quota.subrequestPct}
        />
        <QuotaBar
          label="D1 寫入 / 日"
          value={`${quota.dailyD1WritesEst.toLocaleString()} / 100,000`}
          pct={quota.d1WritesPct}
        />
        <QuotaBar
          label="D1 讀取 / 日"
          value={`${quota.dailyD1ReadsEst.toLocaleString()} / 5,000,000`}
          pct={quota.d1ReadsPct}
        />
      </div>

      {quota.warnings.length > 0 && (
        <div className="mt-2.5 space-y-1 text-xs">
          {quota.warnings.map((w, idx) => (
            <p key={idx} className="font-medium text-rose-800">
              ⚠️ {w}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}

function QuotaBar({ label, value, pct }: { label: string; value: string; pct: number }) {
  const safePct = Math.min(100, Math.max(2, pct));
  const barColor =
    pct >= 80 ? "bg-rose-500" : pct >= 45 ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div className="rounded-xl border border-white/70 bg-white/85 p-2.5">
      <div className="flex items-center justify-between text-[11px] text-slate-500">
        <span>{label}</span>
        <span className="font-mono font-semibold text-slate-700">{pct}%</span>
      </div>
      <div className="mt-1 font-mono text-[11px] sm:text-xs font-semibold text-slate-900 break-words">
        {value}
      </div>
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${safePct}%` }} />
      </div>
    </div>
  );
}

function SecretBadge({ ok }: { ok: boolean }) {
  return ok ? (
    <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
      <CheckCircle2 className="h-3 w-3" /> 已設定
    </span>
  ) : (
    <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
      <XCircle className="h-3 w-3" /> 未設定
    </span>
  );
}
