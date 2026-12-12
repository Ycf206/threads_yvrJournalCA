import { useState } from "react";
import {
  CheckCircle2,
  Edit3,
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
import type { Channel, EmojiLevel, PostStyle, SystemStatus } from "../../shared/types";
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
  const [amazonMarketplace, setAmazonMarketplace] = useState(status.amazonMarketplace);
  const [amazonVersion, setAmazonVersion] = useState(status.amazonCredentialVersion);
  const [amazonPartnerTag, setAmazonPartnerTag] = useState(status.amazonPartnerTag);
  const [autoRefreshToken, setAutoRefreshToken] = useState(status.autoRefreshThreadsToken);
  const [maxSourcesPerCron, setMaxSourcesPerCron] = useState(status.maxSourcesPerCron);
  const [savingSettings, setSavingSettings] = useState(false);

  // Connection Testing & Token Refresh
  const [testingSvc, setTestingSvc] = useState<string | null>(null);
  const [refreshingToken, setRefreshingToken] = useState(false);
  const [shortTokenInput, setShortTokenInput] = useState("");
  const [exchangingToken, setExchangingToken] = useState(false);
  const [exchangedLongToken, setExchangedLongToken] = useState<string | null>(null);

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

  // Channel Modal
  const [channelModalOpen, setChannelModalOpen] = useState(false);
  const [editingChannel, setEditingChannel] = useState<Channel | null>(null);
  const [chName, setChName] = useState("");
  const [chSlug, setChSlug] = useState("");
  const [chIcon, setChIcon] = useState("📰");
  const [chColor, setChColor] = useState("#6366f1");
  const [chDesc, setChDesc] = useState("");
  const [chTopicTag, setChTopicTag] = useState("");
  const [chStyleId, setChStyleId] = useState("");
  const [chHint, setChHint] = useState("");
  const [chSort, setChSort] = useState(10);
  const [savingChannel, setSavingChannel] = useState(false);

  async function handleSaveGeneralSettings() {
    setSavingSettings(true);
    try {
      await api.updateSettings({
        geminiModel: geminiModel.trim(),
        amazonMarketplace: amazonMarketplace.trim(),
        amazonCredentialVersion: amazonVersion,
        amazonPartnerTag: amazonPartnerTag.trim(),
        autoRefreshThreadsToken: autoRefreshToken,
        maxSourcesPerCron,
      });
      notify("success", "已儲存 API 與系統設定");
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
      const res = await api.testConnection(svc);
      if (svc === "threads" && res.profile) {
        const profile = res.profile as { username?: string; id?: string };
        notify("success", `Threads 連線成功：@${profile.username} (ID: ${profile.id})`);
      } else if (svc === "gemini") {
        notify("success", `Gemini API (${String(res.model ?? geminiModel)}) 連線正常！`);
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

  // Channel CRUD handlers
  function openChannelModal(ch: Channel | null) {
    setEditingChannel(ch);
    setChName(ch?.name ?? "");
    setChSlug(ch?.slug ?? "");
    setChIcon(ch?.icon ?? "📌");
    setChColor(ch?.color ?? "#6366f1");
    setChDesc(ch?.description ?? "");
    setChTopicTag(ch?.default_topic_tag ?? "");
    setChStyleId(ch?.default_style_id ?? "");
    setChHint(ch?.prompt_hint ?? "");
    setChSort(ch?.sort_order ?? channels.length + 1);
    setChannelModalOpen(true);
  }

  async function handleSaveChannel() {
    setSavingChannel(true);
    try {
      const payload = {
        name: chName.trim(),
        slug: chSlug.trim(),
        icon: chIcon.trim() || "📌",
        color: chColor,
        description: chDesc.trim(),
        default_topic_tag: chTopicTag.trim(),
        default_style_id: chStyleId || null,
        prompt_hint: chHint.trim(),
        sort_order: chSort,
      };
      if (editingChannel) {
        await api.updateChannel(editingChannel.id, payload);
        notify("success", `已更新分台「${payload.name}」`);
      } else {
        await api.createChannel(payload);
        notify("success", `已新增分台「${payload.name}」`);
      }
      setChannelModalOpen(false);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "儲存分台失敗");
    } finally {
      setSavingChannel(false);
    }
  }

  async function handleDeleteChannel(ch: Channel) {
    if (!confirm(`確定要刪除分台「${ch.name}」嗎？（已建立的資料與帖文會保留但改為未分類）`)) {
      return;
    }
    try {
      await api.deleteChannel(ch.id);
      notify("info", `已刪除分台「${ch.name}」`);
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "刪除分台失敗");
    }
  }

  return (
    <div className="space-y-6">
      {/* Section 1: Channel Management (分台管理) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-emerald-50 p-2 text-emerald-700">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">分台管理</h2>
              <p className="text-xs text-slate-500">
                管理帳號內容分台（如購物台、飲食台、生活台、遊戲台、影視台、財經台）與對應預設風格
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openChannelModal(null)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
            新增分台
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {channels.map((ch) => {
            const linkedStyle = styles.find((s) => s.id === ch.default_style_id);
            return (
              <div
                key={ch.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 p-4 hover:border-slate-300 transition"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-base text-white"
                        style={{ backgroundColor: ch.color }}
                      >
                        {ch.icon}
                      </span>
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">{ch.name}</h3>
                        <span className="font-mono text-[10px] text-slate-400">/{ch.slug}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openChannelModal(ch)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteChannel(ch)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {ch.description && (
                    <p className="mt-2 text-xs text-slate-600 leading-relaxed">{ch.description}</p>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5 text-[11px] text-slate-500">
                  {ch.default_topic_tag && (
                    <span className="rounded bg-indigo-50 px-2 py-0.5 text-indigo-700">
                      #{ch.default_topic_tag}
                    </span>
                  )}
                  {linkedStyle && (
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-600">
                      預設：{linkedStyle.name}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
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

      {/* Section 3: API Connections, Threads Auto-Refresh & Worker Config */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-5">
        <div className="flex items-center gap-2.5">
          <div className="rounded-xl bg-sky-50 p-2 text-sky-700">
            <KeyRound className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              API 連線狀態、Threads 憑證自動更新與參數設定
            </h2>
            <p className="text-xs text-slate-500">
              所有機密金鑰均透過 Cloudflare Workers Secrets / GitHub Secrets 注入，絕不存於前端或程式碼中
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
              <p className="mt-1 text-xs text-slate-600">目前模型：{status.geminiModel}</p>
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
                    ? "初始環境 Secret"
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
                  <span className="text-emerald-700 font-medium">已設定</span>
                ) : (
                  <span className="text-amber-600">請於下方填寫</span>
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
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 pt-2 border-t border-slate-100">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Gemini 模型名稱</label>
            <input
              type="text"
              value={geminiModel}
              onChange={(e) => setGeminiModel(e.target.value)}
              placeholder="gemini-2.5-flash"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono focus:border-slate-900 focus:outline-none"
            />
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
          <div className="flex items-end">
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-medium text-slate-700 cursor-pointer w-full">
              <input
                type="checkbox"
                checked={autoRefreshToken}
                onChange={(e) => setAutoRefreshToken(e.target.checked)}
                className="rounded border-slate-300"
              />
              每日自動檢查並續期 Threads 憑證 (60 天)
            </label>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={savingSettings}
            onClick={handleSaveGeneralSettings}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {savingSettings ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            儲存系統參數
          </button>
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

      {/* Channel Editor Modal */}
      {channelModalOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4">
          <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingChannel ? "編輯分台" : "新增分台"}
              </h3>
              <button
                type="button"
                onClick={() => setChannelModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-3.5 overflow-y-auto p-5 text-sm">
              <div className="grid grid-cols-12 gap-3">
                <div className="col-span-6">
                  <label className="mb-1 block text-xs font-medium text-slate-600">分台名稱 *</label>
                  <input
                    type="text"
                    value={chName}
                    onChange={(e) => setChName(e.target.value)}
                    placeholder="例：旅遊台"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="col-span-3">
                  <label className="mb-1 block text-xs font-medium text-slate-600">圖示 Emoji</label>
                  <input
                    type="text"
                    value={chIcon}
                    onChange={(e) => setChIcon(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-center text-sm"
                  />
                </div>
                <div className="col-span-3">
                  <label className="mb-1 block text-xs font-medium text-slate-600">代表色</label>
                  <input
                    type="color"
                    value={chColor}
                    onChange={(e) => setChColor(e.target.value)}
                    className="h-[38px] w-full rounded-xl border border-slate-300 p-1"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">代碼 (Slug)</label>
                  <input
                    type="text"
                    value={chSlug}
                    onChange={(e) => setChSlug(e.target.value)}
                    placeholder="travel"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">
                    預設 Threads 主題標籤
                  </label>
                  <input
                    type="text"
                    value={chTopicTag}
                    onChange={(e) => setChTopicTag(e.target.value)}
                    placeholder="例：溫哥華好去處"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="mb-1 block text-xs font-medium text-slate-600">預設帖文風格</label>
                  <select
                    value={chStyleId}
                    onChange={(e) => setChStyleId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">跟隨全域預設</option>
                    {styles.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">排序</label>
                  <input
                    type="number"
                    value={chSort}
                    onChange={(e) => setChSort(Number(e.target.value))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">分台簡介</label>
                <input
                  type="text"
                  value={chDesc}
                  onChange={(e) => setChDesc(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  Gemini 分台補充提示 (Prompt Hint)
                </label>
                <textarea
                  rows={3}
                  value={chHint}
                  onChange={(e) => setChHint(e.target.value)}
                  placeholder="告訴 AI 這個分台的讀者最關心什麼重點..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setChannelModalOpen(false)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingChannel || !chName.trim()}
                onClick={handleSaveChannel}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingChannel ? "儲存中..." : "儲存分台"}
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
