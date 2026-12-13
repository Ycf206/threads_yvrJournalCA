import { useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Database,
  Edit3,
  Eraser,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  Trash2,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import {
  EMOJI_LEVEL_LABELS,
  FEED_RETENTION_OPTIONS,
  GEMINI_MODELS,
  PAST_POSTS_LIMIT_OPTIONS,
  POST_TONE_OPTIONS,
  THINKING_LEVEL_LABELS,
  type Channel,
  type EmojiLevel,
  type PostTone,
  type SystemStatus,
  type ThinkingLevel,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";

const LOG_RETENTION_OPTIONS = [3, 7, 14, 30, 90];

interface SettingsTabProps {
  channels: Channel[];
  status: SystemStatus;
  onRefresh: () => Promise<void>;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function SettingsTab({ channels, status, onRefresh, notify }: SettingsTabProps) {
  // Gemini style & writing rules list
  const [usePastPosts, setUsePastPosts] = useState(status.geminiUsePastPosts);
  const [pastPostsLimit, setPastPostsLimit] = useState(status.geminiPastPostsLimit);
  const [defaultTone, setDefaultTone] = useState<PostTone>(status.geminiDefaultTone);
  const [defaultEmoji, setDefaultEmoji] = useState<EmojiLevel>(status.geminiDefaultEmoji);
  const [defaultMaxLength, setDefaultMaxLength] = useState(status.geminiDefaultMaxLength);
  const [writingRules, setWritingRules] = useState<string[]>(status.geminiWritingRules);
  const [newRuleText, setNewRuleText] = useState("");
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [editingRuleText, setEditingRuleText] = useState("");

  // API, Model, Amazon & Database Settings
  const [geminiModel, setGeminiModel] = useState(status.geminiModel);
  const [geminiThinkingLevel, setGeminiThinkingLevel] = useState<ThinkingLevel>(
    status.geminiThinkingLevel || "low"
  );
  const [amazonMarketplace, setAmazonMarketplace] = useState(status.amazonMarketplace);
  const [amazonVersion, setAmazonVersion] = useState(status.amazonCredentialVersion);
  const [amazonPartnerTag, setAmazonPartnerTag] = useState(status.amazonPartnerTag);
  const [autoRefreshToken, setAutoRefreshToken] = useState(status.autoRefreshThreadsToken);
  const [maxSourcesPerCron, setMaxSourcesPerCron] = useState(status.maxSourcesPerCron);
  const [feedRetentionDays, setFeedRetentionDays] = useState(status.feedRetentionDays);
  const [logRetentionDays, setLogRetentionDays] = useState(status.logRetentionDays);

  // Subtle auto-save indicator
  const [autoSaveState, setAutoSaveState] = useState<"idle" | "saving" | "saved">("idle");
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

  useEffect(() => {
    setGeminiModel(status.geminiModel);
    setGeminiThinkingLevel(status.geminiThinkingLevel || "low");
    setAmazonMarketplace(status.amazonMarketplace);
    setAmazonVersion(status.amazonCredentialVersion);
    setAmazonPartnerTag(status.amazonPartnerTag);
    setAutoRefreshToken(status.autoRefreshThreadsToken);
    setMaxSourcesPerCron(status.maxSourcesPerCron);
    setFeedRetentionDays(status.feedRetentionDays);
    setLogRetentionDays(status.logRetentionDays);
    setUsePastPosts(status.geminiUsePastPosts);
    setPastPostsLimit(status.geminiPastPostsLimit);
    setDefaultTone(status.geminiDefaultTone);
    setDefaultEmoji(status.geminiDefaultEmoji);
    setDefaultMaxLength(status.geminiDefaultMaxLength);
    setWritingRules(status.geminiWritingRules);
  }, [status]);

  const currentModelMeta =
    GEMINI_MODELS.find((m) => m.id === geminiModel) ?? GEMINI_MODELS[0];

  async function autoSavePatch(patch: Record<string, unknown>) {
    setAutoSaveState("saving");
    try {
      await api.updateSettings(patch);
      setAutoSaveState("saved");
      await onRefresh();
      setTimeout(() => {
        setAutoSaveState((cur) => (cur === "saved" ? "idle" : cur));
      }, 1800);
    } catch (err) {
      setAutoSaveState("idle");
      notify("error", err instanceof Error ? err.message : "自動儲存失敗");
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

  // Writing rules list CRUD (auto-saves immediately)
  function handleAddWritingRule(e: React.FormEvent) {
    e.preventDefault();
    const text = newRuleText.trim();
    if (!text) return;
    const next = [...writingRules, text];
    setWritingRules(next);
    setNewRuleText("");
    void autoSavePatch({ geminiWritingRules: next });
  }

  function handleSaveEditedRule(idx: number) {
    const text = editingRuleText.trim();
    if (!text) return;
    const next = writingRules.map((r, i) => (i === idx ? text : r));
    setWritingRules(next);
    setEditingRuleIdx(null);
    void autoSavePatch({ geminiWritingRules: next });
  }

  function handleDeleteWritingRule(idx: number) {
    const next = writingRules.filter((_, i) => i !== idx);
    setWritingRules(next);
    void autoSavePatch({ geminiWritingRules: next });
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

  async function handleTestService(svc: "gemini" | "threads" | "amazon") {
    setTestingSvc(svc);
    try {
      const res = await api.testConnection(svc);
      if (svc === "threads" && res.profile) {
        const profile = res.profile as { username?: string };
        notify("success", `Threads 連線成功：@${profile.username}`);
      } else if (svc === "gemini") {
        notify("success", `Gemini (${String(res.model ?? geminiModel)}) 連線正常`);
      } else {
        notify("success", "Amazon OAuth2 認證正常");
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
      notify("success", `已換取 60 天長效憑證（至 ${formatVancouverTime(res.expiresAt)}）`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "換取失敗");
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
      {/* Subtle floating auto-save status bar when saving/saved */}
      {autoSaveState !== "idle" && (
        <div className="flex justify-end">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-medium text-emerald-700">
            {autoSaveState === "saving" ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" /> 自動儲存中...
              </>
            ) : (
              <>
                <Check className="h-3 w-3" /> 已自動儲存
              </>
            )}
          </span>
        </div>
      )}

      {/* Top 2-Column Compact Grid: Channels + Gemini Writing Style */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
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
                className="min-w-0 flex-1 sm:w-36 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
              />
              <button
                type="submit"
                disabled={addingChannel || !newChannelName.trim()}
                title="新增分台"
                aria-label="新增分台"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {addingChannel ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
              </button>
            </form>
          </div>

          <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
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
                        className="min-w-0 flex-1 rounded-lg border border-slate-400 px-2 py-1 text-xs focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRenameChannel(ch.id)}
                        title="儲存"
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingChannelId(null)}
                        title="取消"
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-300 text-slate-600"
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
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeleteChannel(ch)}
                          title="刪除分台"
                          aria-label="刪除分台"
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600"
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

        {/* Right: Gemini Style (Auto-Save, Past Posts >= 10, Structured Writing Rules List) */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3 lg:col-span-7">
          <div className="flex items-center gap-2">
            <div className="rounded-lg bg-violet-50 p-1.5 text-violet-700">
              <Sparkles className="h-4 w-4" />
            </div>
            <h2 className="text-sm font-semibold text-slate-900">Gemini 帖文風格</h2>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
            <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={usePastPosts}
                onChange={(e) => {
                  const next = e.target.checked;
                  setUsePastPosts(next);
                  void autoSavePatch({ geminiUsePastPosts: next });
                }}
                className="rounded border-slate-300"
              />
              自動打包 Threads 過往帖文給 Gemini 參考風格
            </label>
            <div className="flex items-center gap-1.5">
              <span className="text-slate-500">參考篇數</span>
              <select
                aria-label="參考篇數"
                disabled={!usePastPosts}
                value={pastPostsLimit}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setPastPostsLimit(next);
                  void autoSavePatch({ geminiPastPostsLimit: next });
                }}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 disabled:opacity-50"
              >
                {PAST_POSTS_LIMIT_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n} 篇
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">預設語氣</label>
              <select
                value={defaultTone}
                onChange={(e) => {
                  const next = e.target.value as PostTone;
                  setDefaultTone(next);
                  void autoSavePatch({ geminiDefaultTone: next });
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
              >
                {POST_TONE_OPTIONS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">Emoji 程度</label>
              <select
                value={defaultEmoji}
                onChange={(e) => {
                  const next = e.target.value as EmojiLevel;
                  setDefaultEmoji(next);
                  void autoSavePatch({ geminiDefaultEmoji: next });
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
              >
                {(Object.keys(EMOJI_LEVEL_LABELS) as EmojiLevel[]).map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {EMOJI_LEVEL_LABELS[lvl]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">字數上限</label>
              <input
                type="number"
                min={120}
                max={490}
                value={defaultMaxLength}
                onChange={(e) => setDefaultMaxLength(Number(e.target.value))}
                onBlur={() =>
                  void autoSavePatch({
                    geminiDefaultMaxLength: Math.max(120, Math.min(490, defaultMaxLength || 450)),
                  })
                }
                className="w-full rounded-xl border border-slate-300 px-2.5 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Long-term Writing Rules List (Add / Edit / Delete, auto-saved) */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[11px] font-medium text-slate-600">
                長期寫作指令清單 ({writingRules.length})
              </label>
            </div>

            <form onSubmit={handleAddWritingRule} className="flex gap-1.5">
              <input
                type="text"
                value={newRuleText}
                onChange={(e) => setNewRuleText(e.target.value)}
                placeholder="新增寫作規則（例：金額統一標示 CAD、避免誇張標題）..."
                className="min-w-0 flex-1 rounded-xl border border-slate-300 px-2.5 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!newRuleText.trim()}
                title="新增規則"
                aria-label="新增規則"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </form>

            <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
              {writingRules.length === 0 ? (
                <div className="py-4 text-center text-[11px] text-slate-400">
                  尚未加入額外寫作規則
                </div>
              ) : (
                writingRules.map((rule, idx) => {
                  const isEditing = editingRuleIdx === idx;
                  return (
                    <div
                      key={idx}
                      className="flex items-start justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50/70"
                    >
                      {isEditing ? (
                        <div className="flex flex-1 items-center gap-1.5">
                          <input
                            type="text"
                            autoFocus
                            value={editingRuleText}
                            onChange={(e) => setEditingRuleText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                handleSaveEditedRule(idx);
                              } else if (e.key === "Escape") {
                                setEditingRuleIdx(null);
                              }
                            }}
                            className="min-w-0 flex-1 rounded-lg border border-slate-400 px-2 py-1 text-xs focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => handleSaveEditedRule(idx)}
                            title="確定"
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingRuleIdx(null)}
                            title="取消"
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-300 text-slate-600"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <span className="flex-1 leading-relaxed text-slate-800 break-words">
                            {rule}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingRuleIdx(idx);
                                setEditingRuleText(rule);
                              }}
                              title="編輯規則"
                              aria-label="編輯規則"
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteWritingRule(idx)}
                              title="刪除規則"
                              aria-label="刪除規則"
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Bottom 2x2 Independent Cards: Gemini API, Threads API, Amazon API, Database & Schedule */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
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

          <div className="grid grid-cols-2 gap-2.5">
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
              placeholder="貼上短期 Token 換取 60 天..."
              className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
            />
            <button
              type="button"
              disabled={exchangingToken || !shortTokenInput.trim()}
              onClick={() => void handleExchangeShortToken()}
              className="shrink-0 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {exchangingToken ? "..." : "換取"}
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

        {/* Card 3: Independent Amazon Creators API Card */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="rounded-lg bg-amber-50 p-1.5 text-amber-700">
                <ShoppingBag className="h-4 w-4" />
              </div>
              <h2 className="text-sm font-semibold text-slate-900">Amazon Creators API</h2>
              <SecretBadge ok={status.secrets.amazonConfigured} />
            </div>
            <button
              type="button"
              disabled={testingSvc !== null}
              onClick={() => void handleTestService("amazon")}
              title="測試 Amazon OAuth2"
              aria-label="測試 Amazon OAuth2"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              {testingSvc === "amazon" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">
                Partner Tag
              </label>
              <input
                type="text"
                value={amazonPartnerTag}
                onChange={(e) => setAmazonPartnerTag(e.target.value)}
                onBlur={() => void autoSavePatch({ amazonPartnerTag: amazonPartnerTag.trim() })}
                placeholder="yourtag-20"
                className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">站點</label>
              <select
                value={amazonMarketplace}
                onChange={(e) => {
                  const next = e.target.value;
                  setAmazonMarketplace(next);
                  void autoSavePatch({ amazonMarketplace: next });
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="www.amazon.ca">amazon.ca</option>
                <option value="www.amazon.com">amazon.com</option>
                <option value="www.amazon.co.uk">amazon.co.uk</option>
                <option value="www.amazon.co.jp">amazon.co.jp</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">區域版本</label>
              <select
                value={amazonVersion}
                onChange={(e) => {
                  const next = e.target.value;
                  setAmazonVersion(next);
                  void autoSavePatch({ amazonCredentialVersion: next });
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="3.1">v3.1 北美</option>
                <option value="3.2">v3.2 歐洲</option>
                <option value="3.3">v3.3 亞太</option>
              </select>
            </div>
          </div>
        </section>

        {/* Card 4: Independent Database & Schedule Card */}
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

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-600">
                資訊分頁保留天數
              </label>
              <select
                value={feedRetentionDays}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setFeedRetentionDays(next);
                  void autoSavePatch({ feedRetentionDays: next });
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                {FEED_RETENTION_OPTIONS.map((opt) => (
                  <option key={opt.days} value={opt.days}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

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
                type="number"
                min={1}
                max={10}
                value={maxSourcesPerCron}
                onChange={(e) => setMaxSourcesPerCron(Number(e.target.value))}
                onBlur={() =>
                  void autoSavePatch({
                    maxSourcesPerCron: Math.max(1, Math.min(10, maxSourcesPerCron || 6)),
                  })
                }
                className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-xs">
            <span className="font-medium text-slate-700">Cloudflare R2 圖片上傳</span>
            <SecretBadge ok={status.secrets.r2UploadsConfigured} />
          </div>
        </section>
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
