import { useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  Edit3,
  Info,
  KeyRound,
  Layers,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  GEMINI_MODELS,
  THINKING_LEVEL_LABELS,
  type Channel,
  type EmojiLevel,
  type PostStyle,
  type SystemStatus,
  type ThinkingLevel,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";

interface SettingsTabProps {
  channels: Channel[];
  styles: PostStyle[];
  status: SystemStatus;
  onRefresh: () => Promise<void>;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function SettingsTab({
  channels,
  styles,
  status,
  onRefresh,
  notify,
}: SettingsTabProps) {
  // General API & Model Settings
  const [geminiModel, setGeminiModel] = useState(status.geminiModel);
  const [geminiThinkingLevel, setGeminiThinkingLevel] = useState<ThinkingLevel>(
    status.geminiThinkingLevel || "low"
  );
  const [amazonMarketplace, setAmazonMarketplace] = useState(status.amazonMarketplace);
  const [amazonVersion, setAmazonVersion] = useState(status.amazonCredentialVersion);
  const [amazonPartnerTag, setAmazonPartnerTag] = useState(status.amazonPartnerTag);
  const [autoRefreshToken, setAutoRefreshToken] = useState(status.autoRefreshThreadsToken);
  const [maxSourcesPerCron, setMaxSourcesPerCron] = useState(status.maxSourcesPerCron);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    setGeminiModel(status.geminiModel);
    setGeminiThinkingLevel(status.geminiThinkingLevel || "low");
    setAmazonPartnerTag(status.amazonPartnerTag);
  }, [status.geminiModel, status.geminiThinkingLevel, status.amazonPartnerTag]);

  const currentModelMeta =
    GEMINI_MODELS.find((m) => m.id === geminiModel) ?? GEMINI_MODELS[0];

  function handleSelectGeminiModel(nextModelId: string) {
    setGeminiModel(nextModelId);
    const meta = GEMINI_MODELS.find((m) => m.id === nextModelId);
    if (meta && !meta.supportedThinkingLevels.includes(geminiThinkingLevel)) {
      setGeminiThinkingLevel(meta.defaultThinkingLevel);
    }
  }

  // Connection Testing & Token Refresh
  const [testingSvc, setTestingSvc] = useState<string | null>(null);
  const [refreshingToken, setRefreshingToken] = useState(false);
  const [shortTokenInput, setShortTokenInput] = useState("");
  const [exchangingToken, setExchangingToken] = useState(false);
  const [exchangedLongToken, setExchangedLongToken] = useState<string | null>(null);

  // Simple Channel List CRUD (新增 / 編輯名稱 / 刪除)
  const [newChannelName, setNewChannelName] = useState("");
  const [addingChannel, setAddingChannel] = useState(false);
  const [editingChannelId, setEditingChannelId] = useState<string | null>(null);
  const [editingChannelName, setEditingChannelName] = useState("");
  const [busyChannelId, setBusyChannelId] = useState<string | null>(null);

  // Style Modal
  const [styleModalOpen, setStyleModalOpen] = useState(false);
  const [editingStyle, setEditingStyle] = useState<PostStyle | null>(null);
  const [stName, setStName] = useState("");
  const [stDesc, setStDesc] = useState("");
  const [stPrompt, setStPrompt] = useState("");
  const [stTone, setStTone] = useState("friendly");
  const [stMaxLen, setStMaxLen] = useState(450);
  const [stEmoji, setStEmoji] = useState<EmojiLevel>("moderate");
  const [stIncludeLink, setStIncludeLink] = useState(true);
  const [stIncludeTags, setStIncludeTags] = useState(true);
  const [stDefault, setStDefault] = useState(false);
  const [savingStyle, setSavingStyle] = useState(false);

  async function handleSaveGeneralSettings() {
    setSavingSettings(true);
    try {
      await api.updateSettings({
        geminiModel: geminiModel.trim(),
        geminiThinkingLevel,
        amazonMarketplace: amazonMarketplace.trim(),
        amazonCredentialVersion: amazonVersion,
        amazonPartnerTag: amazonPartnerTag.trim(),
        autoRefreshThreadsToken: autoRefreshToken,
        maxSourcesPerCron,
      });
      notify("success", `已儲存系統設定（${geminiModel} · 思考深度 ${geminiThinkingLevel}）`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "儲存設定失敗");
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleTestService(svc: "gemini" | "threads" | "amazon") {
    setTestingSvc(svc);
    try {
      // Save pending Gemini model/thinking selection first so the test uses what's selected
      if (
        svc === "gemini" &&
        (geminiModel !== status.geminiModel || geminiThinkingLevel !== status.geminiThinkingLevel)
      ) {
        await api.updateSettings({ geminiModel, geminiThinkingLevel });
      }
      const res = await api.testConnection(svc);
      if (svc === "threads" && res.profile) {
        const profile = res.profile as { username?: string; id?: string };
        notify("success", `Threads 連線成功：@${profile.username} (ID: ${profile.id})`);
      } else if (svc === "gemini") {
        notify(
          "success",
          `Gemini API (${String(res.model ?? geminiModel)} · thinking: ${String(res.thinkingLevel ?? geminiThinkingLevel)}) 連線正常！`
        );
      } else {
        notify("success", "Amazon Creators API OAuth2 認證正常！");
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
      notify("success", res.reason || "已成功更新 Threads Token");
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刷新 Threads Token 失敗");
    } finally {
      setRefreshingToken(false);
    }
  }

  async function handleExchangeShortToken() {
    if (!shortTokenInput.trim()) {
      notify("error", "請貼上短期 Token");
      return;
    }
    setExchangingToken(true);
    try {
      const res = await api.exchangeShortThreadsToken(shortTokenInput.trim());
      setExchangedLongToken(res.accessToken);
      setShortTokenInput("");
      notify(
        "success",
        `已成功換取 60 天長效憑證並加密儲存於 D1（到期：${formatVancouverTime(res.expiresAt)}），系統將自動續期！`
      );
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "換取長效憑證失敗");
    } finally {
      setExchangingToken(false);
    }
  }

  // Channel Simple List CRUD
  async function handleAddChannel(e: React.FormEvent) {
    e.preventDefault();
    const name = newChannelName.trim();
    if (!name) return;
    setAddingChannel(true);
    try {
      await api.createChannel({ name, sort_order: channels.length + 1 });
      setNewChannelName("");
      notify("success", `已新增分台「${name}」`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "新增分台失敗");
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
      notify("success", `已將分台名稱更新為「${name}」`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "更新分台失敗");
    } finally {
      setBusyChannelId(null);
    }
  }

  async function handleDeleteChannel(ch: Channel) {
    if (!confirm(`確定要刪除「${ch.name}」嗎？（既有資料與帖文會保留但改為未分類）`)) {
      return;
    }
    setBusyChannelId(ch.id);
    try {
      await api.deleteChannel(ch.id);
      notify("info", `已刪除分台「${ch.name}」`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除分台失敗");
    } finally {
      setBusyChannelId(null);
    }
  }

  // Style CRUD handlers
  function openStyleModal(style: PostStyle | null) {
    setEditingStyle(style);
    setStName(style?.name ?? "");
    setStDesc(style?.description ?? "");
    setStPrompt(style?.system_prompt ?? "");
    setStTone(style?.tone ?? "friendly");
    setStMaxLen(style?.max_length ?? 450);
    setStEmoji((style?.emoji_level as EmojiLevel) ?? "moderate");
    setStIncludeLink(style ? Boolean(style.include_link) : true);
    setStIncludeTags(style ? Boolean(style.include_hashtags) : true);
    setStDefault(style ? Boolean(style.is_default) : false);
    setStyleModalOpen(true);
  }

  async function handleSaveStyle() {
    setSavingStyle(true);
    try {
      const payload = {
        name: stName.trim(),
        description: stDesc.trim(),
        system_prompt: stPrompt.trim(),
        tone: stTone,
        max_length: stMaxLen,
        emoji_level: stEmoji,
        include_link: stIncludeLink ? 1 : 0,
        include_hashtags: stIncludeTags ? 1 : 0,
        is_default: stDefault ? 1 : 0,
      };
      if (editingStyle) {
        await api.updateStyle(editingStyle.id, payload);
        notify("success", `已更新帖文風格「${payload.name}」`);
      } else {
        await api.createStyle(payload);
        notify("success", `已新增帖文風格「${payload.name}」`);
      }
      setStyleModalOpen(false);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "儲存風格失敗");
    } finally {
      setSavingStyle(false);
    }
  }

  async function handleDeleteStyle(style: PostStyle) {
    if (!confirm(`確定要刪除風格「${style.name}」嗎？`)) return;
    try {
      await api.deleteStyle(style.id);
      notify("info", `已刪除風格「${style.name}」`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除風格失敗");
    }
  }

  return (
    <div className="space-y-6">
      {/* Section 1: Simplified Channel List (分台管理：簡潔列表清單) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-emerald-50 p-2 text-emerald-700">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">分台管理</h2>
              <p className="text-xs text-slate-500">
                以簡潔列表管理分台名稱（共 {channels.length} 個分台：新增、編輯名稱、刪除）
              </p>
            </div>
          </div>

          <form onSubmit={handleAddChannel} className="flex items-center gap-2 w-full sm:w-auto">
            <input
              type="text"
              value={newChannelName}
              onChange={(e) => setNewChannelName(e.target.value)}
              placeholder="輸入新分台名稱（例：旅遊台）"
              className="flex-1 sm:w-56 rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-slate-900 focus:outline-none"
            />
            <button
              type="submit"
              disabled={addingChannel || !newChannelName.trim()}
              className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {addingChannel ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              新增
            </button>
          </form>
        </div>

        <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
          {channels.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              尚未建立任何分台，請於右上角輸入名稱新增。
            </div>
          ) : (
            channels.map((ch) => {
              const isEditing = editingChannelId === ch.id;
              const isBusy = busyChannelId === ch.id;

              return (
                <div
                  key={ch.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-slate-50/70 transition"
                >
                  {isEditing ? (
                    <div className="flex flex-1 items-center gap-2">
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
                        className="flex-1 max-w-xs rounded-lg border border-slate-400 bg-white px-2.5 py-1 text-sm focus:border-slate-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={isBusy || !editingChannelName.trim()}
                        onClick={() => void handleRenameChannel(ch.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" /> 儲存
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingChannelId(null)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <>
                      <span className="font-medium text-slate-900">{ch.name}</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setEditingChannelId(ch.id);
                            setEditingChannelName(ch.name);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        >
                          <Edit3 className="h-3.5 w-3.5" /> 編輯
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeleteChannel(ch)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> 刪除
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Section 2: Custom Post Styles (自定帖文風格) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-violet-50 p-2 text-violet-700">
              <Palette className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">自定 Gemini 帖文風格</h2>
              <p className="text-xs text-slate-500">
                設定不同語氣、字數上限、表情符號與系統提示詞，於「資訊」頁一鍵套用生成
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openStyleModal(null)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
            新增風格
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
          {styles.map((st) => (
            <div
              key={st.id}
              className="rounded-xl border border-slate-200 p-4 hover:border-slate-300 transition flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">{st.name}</h3>
                      {Boolean(st.is_default) && (
                        <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                          預設風格
                        </span>
                      )}
                    </div>
                    {st.description && (
                      <p className="mt-0.5 text-xs text-slate-500">{st.description}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openStyleModal(st)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteStyle(st)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="mt-2.5 line-clamp-3 rounded-lg bg-slate-50 p-2.5 text-xs leading-relaxed text-slate-600 border border-slate-100">
                  {st.system_prompt}
                </p>
              </div>
              <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-500">
                <span className="rounded bg-slate-100 px-2 py-0.5">上限 {st.max_length} 字</span>
                <span className="rounded bg-slate-100 px-2 py-0.5">Emoji: {st.emoji_level}</span>
                <span className="rounded bg-slate-100 px-2 py-0.5">
                  {st.include_link ? "附連結" : "不附連結"}
                </span>
                <span className="rounded bg-slate-100 px-2 py-0.5">
                  {st.include_hashtags ? "含標籤" : "無標籤"}
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Section 3: API Connections, Gemini Model + Thinking Level, Threads Auto-Refresh */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-5">
        <div className="flex items-center gap-2.5">
          <div className="rounded-xl bg-sky-50 p-2 text-sky-700">
            <KeyRound className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              API 連線狀態、Gemini 模型與 Threads 憑證自動更新
            </h2>
            <p className="text-xs text-slate-500">
              機密金鑰均透過 Cloudflare Workers Secrets / GitHub Secrets 注入；在 GitHub 新增或修改 Secret 後需執行一次 Deploy Workflow 才會同步生效
            </p>
          </div>
        </div>

        {/* Secrets Checklist & Connection Tests */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {/* Gemini Card */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900">Gemini API</span>
                <SecretBadge ok={status.secrets.geminiConfigured} />
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Secret: <code className="font-mono">GEMINI_API_KEY</code>
              </p>
              <p className="mt-1 text-xs text-slate-700">
                模型：<code className="font-mono font-semibold">{geminiModel}</code>
              </p>
              <p className="mt-0.5 text-xs text-slate-600">
                思考深度：<code className="font-mono">{geminiThinkingLevel}</code>
              </p>
            </div>
            <button
              type="button"
              disabled={testingSvc !== null}
              onClick={() => handleTestService("gemini")}
              className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              {testingSvc === "gemini" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
              )}
              測試 Gemini 連線
            </button>
          </div>

          {/* Threads Card */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900">Meta Threads API</span>
                <SecretBadge
                  ok={
                    status.secrets.threadsTokenConfigured &&
                    status.secrets.threadsAppSecretConfigured
                  }
                />
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                帳號：{status.threadsToken.username ? `@${status.threadsToken.username}` : "尚未驗證"}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                憑證來源：
                {status.threadsToken.source === "d1_refreshed"
                  ? "D1 加密自動續期"
                  : status.threadsToken.source === "env_seed"
                    ? "環境變數 Secret"
                    : "未設定"}
              </p>
              {status.threadsToken.expiresAt && (
                <p className="mt-0.5 text-[11px] text-emerald-700 font-medium">
                  尚餘約 {status.threadsToken.daysRemaining ?? "?"} 天（至{" "}
                  {formatVancouverTime(status.threadsToken.expiresAt)}）
                </p>
              )}
            </div>
            <div className="mt-3 flex gap-1.5">
              <button
                type="button"
                disabled={testingSvc !== null}
                onClick={() => handleTestService("threads")}
                className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                {testingSvc === "threads" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                測試連線
              </button>
              <button
                type="button"
                disabled={refreshingToken}
                onClick={handleRefreshThreadsToken}
                className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshingToken ? "animate-spin" : ""}`} />
                立即刷新 Token
              </button>
            </div>
            <div className="mt-3 border-t border-slate-200 pt-2.5 space-y-2">
              <label className="block text-[11px] font-medium text-slate-600">
                短期 Token 一鍵換取 60 天長效憑證（並自動續期）
              </label>
              <div className="flex gap-1.5">
                <input
                  type="password"
                  value={shortTokenInput}
                  onChange={(e) => setShortTokenInput(e.target.value)}
                  placeholder="貼上 1 小時短期 Token..."
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs focus:border-slate-900 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={exchangingToken || !shortTokenInput.trim()}
                  onClick={handleExchangeShortToken}
                  className="shrink-0 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {exchangingToken ? "換取中..." : "換取 60 天"}
                </button>
              </div>
              {exchangedLongToken && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2 text-[11px] text-emerald-900 space-y-1">
                  <p className="font-semibold">已自動儲存於 D1！如需備份至 GitHub Secret：</p>
                  <div className="flex items-center gap-1.5">
                    <code className="flex-1 truncate rounded bg-white px-1.5 py-0.5 font-mono text-[10px]">
                      {exchangedLongToken}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(exchangedLongToken);
                        notify("info", "已複製 60 天長效 Token");
                      }}
                      className="rounded bg-emerald-700 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-800"
                    >
                      複製
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Amazon Creators API Card */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900">Amazon Creators API</span>
                <SecretBadge ok={status.secrets.amazonConfigured} />
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                OAuth 2.0 Credential ID + Secret（Version {status.amazonCredentialVersion}）
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Partner Tag：
                {status.secrets.amazonPartnerTagConfigured ? (
                  <span className="text-emerald-700 font-medium">
                    已設定{status.amazonPartnerTag ? ` (${status.amazonPartnerTag})` : ""}
                  </span>
                ) : (
                  <span className="text-amber-600">未設定（請填寫或重跑 Deploy 同步 Secret）</span>
                )}
              </p>
            </div>
            <button
              type="button"
              disabled={testingSvc !== null}
              onClick={() => handleTestService("amazon")}
              className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              {testingSvc === "amazon" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              測試 OAuth2 認證
            </button>
          </div>
        </div>

        {/* Editable Runtime Settings */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 pt-3 border-t border-slate-100">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              Gemini 模型選擇
            </label>
            <select
              value={geminiModel}
              onChange={(e) => handleSelectGeminiModel(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
            >
              {GEMINI_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              Gemini 思考深度 (Thinking Level)
            </label>
            <select
              value={geminiThinkingLevel}
              onChange={(e) => setGeminiThinkingLevel(e.target.value as ThinkingLevel)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
            >
              {currentModelMeta.supportedThinkingLevels.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {THINKING_LEVEL_LABELS[lvl]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              Amazon Associate Partner Tag
            </label>
            <input
              type="text"
              value={amazonPartnerTag}
              onChange={(e) => setAmazonPartnerTag(e.target.value)}
              placeholder="例：yvrjournal-20"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              Amazon 預設站點 (Marketplace)
            </label>
            <select
              value={amazonMarketplace}
              onChange={(e) => setAmazonMarketplace(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="www.amazon.ca">www.amazon.ca (加拿大)</option>
              <option value="www.amazon.com">www.amazon.com (美國)</option>
              <option value="www.amazon.co.uk">www.amazon.co.uk (英國)</option>
              <option value="www.amazon.co.jp">www.amazon.co.jp (日本)</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              Amazon Credential Version (區域)
            </label>
            <select
              value={amazonVersion}
              onChange={(e) => setAmazonVersion(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="3.1">Version 3.1 — North America (CA / US)</option>
              <option value="3.2">Version 3.2 — Europe (UK / DE / FR)</option>
              <option value="3.3">Version 3.3 — Far East (JP / SG / AU)</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              每次 Cron 最多抓取來源數（免費額度保護）
            </label>
            <input
              type="number"
              min={1}
              max={10}
              value={maxSourcesPerCron}
              onChange={(e) => setMaxSourcesPerCron(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <label className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={autoRefreshToken}
              onChange={(e) => setAutoRefreshToken(e.target.checked)}
              className="rounded border-slate-300"
            />
            每日自動檢查並於到期前續期 Threads 60 天長效憑證
          </label>

          <button
            type="button"
            disabled={savingSettings}
            onClick={handleSaveGeneralSettings}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {savingSettings ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            儲存系統參數
          </button>
        </div>

        <div className="flex items-start gap-2 rounded-xl border border-sky-100 bg-sky-50/60 p-3 text-xs text-sky-900">
          <Info className="h-4 w-4 mt-0.5 shrink-0 text-sky-600" />
          <p className="leading-relaxed">
            <strong>免費額度提醒：</strong>
            Google AI Studio 的免費方案已包含 <code className="font-mono">gemini-4-hydrogen</code> 與{" "}
            <code className="font-mono">gemini-3.5-flash-lite</code>（在 RPM/RPD 限額內 $0 免費使用）。Google AI Pro 訂閱與開發者 API 計費分開，建議維持上述免費模型搭配{" "}
            <code className="font-mono">low</code>／<code className="font-mono">minimal</code> 思考深度。
          </p>
        </div>
      </section>

      {/* Style Editor Modal */}
      {styleModalOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4">
          <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingStyle ? "編輯帖文風格" : "新增自定帖文風格"}
              </h3>
              <button
                type="button"
                onClick={() => setStyleModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-4 overflow-y-auto p-5 text-sm">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">風格名稱 *</label>
                  <input
                    type="text"
                    value={stName}
                    onChange={(e) => setStName(e.target.value)}
                    placeholder="例：溫哥華美食探店風"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    字數上限（≤ 490）
                  </label>
                  <input
                    type="number"
                    min={120}
                    max={490}
                    value={stMaxLen}
                    onChange={(e) => setStMaxLen(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">簡介說明</label>
                <input
                  type="text"
                  value={stDesc}
                  onChange={(e) => setStDesc(e.target.value)}
                  placeholder="簡短說明此風格適合哪類內容"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  Gemini System Prompt（風格規則與口吻）*
                </label>
                <textarea
                  rows={5}
                  value={stPrompt}
                  onChange={(e) => setStPrompt(e.target.value)}
                  placeholder="告訴 Gemini 應該用什麼語言、語氣、結構撰寫 Threads 帖文..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm leading-relaxed"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">Emoji 程度</label>
                  <select
                    value={stEmoji}
                    onChange={(e) => setStEmoji(e.target.value as EmojiLevel)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="none">不使用 (none)</option>
                    <option value="light">少量點綴 (light)</option>
                    <option value="moderate">適度使用 (moderate)</option>
                    <option value="high">豐富活潑 (high)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">語氣標記</label>
                  <input
                    type="text"
                    value={stTone}
                    onChange={(e) => setStTone(e.target.value)}
                    placeholder="friendly / energetic / concise"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-4 text-xs text-slate-700">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stIncludeLink}
                    onChange={(e) => setStIncludeLink(e.target.checked)}
                  />
                  附上來源 / Amazon 聯盟連結
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stIncludeTags}
                    onChange={(e) => setStIncludeTags(e.target.checked)}
                  />
                  允許加入精簡標籤
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stDefault}
                    onChange={(e) => setStDefault(e.target.checked)}
                  />
                  設為預設風格
                </label>
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setStyleModalOpen(false)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingStyle || !stName.trim() || !stPrompt.trim()}
                onClick={handleSaveStyle}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingStyle ? "儲存中..." : "儲存風格"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SecretBadge({ ok }: { ok: boolean }) {
  return ok ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
      <CheckCircle2 className="h-3 w-3" /> 已設定
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
      <XCircle className="h-3 w-3" /> 未設定
    </span>
  );
}
