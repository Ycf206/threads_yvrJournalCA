import { useCallback, useEffect, useState } from "react";
import {
  BarChart3,
  FileText,
  Lock,
  LogOut,
  Newspaper,
  Rss,
  ScrollText,
  Settings,
  ShieldCheck,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import type { Channel, DataSource, PostComposeDraft, SystemStatus } from "../shared/types";
import { api, ApiError } from "./api";
import { PostEditorModal } from "./components/PostEditorModal";
import { ToastContainer, type ToastMessage } from "./components/Toast";
import { FeedTab } from "./tabs/FeedTab";
import { SourcesTab } from "./tabs/SourcesTab";
import { PostsTab } from "./tabs/PostsTab";
import { AnalyticsTab } from "./tabs/AnalyticsTab";
import { SettingsTab } from "./tabs/SettingsTab";
import { LogsTab } from "./tabs/LogsTab";

type TabId = "feed" | "sources" | "posts" | "analytics" | "settings" | "logs";

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("feed");
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [authProtected, setAuthProtected] = useState(false);
  const [accessDeniedError, setAccessDeniedError] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);

  // Core shared app state
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [sources, setSources] = useState<DataSource[]>([]);
  const [loadingBootstrap, setLoadingBootstrap] = useState(true);
  const [refreshSignal, setRefreshSignal] = useState(0);

  // Post Composer modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorDraft, setEditorDraft] = useState<PostComposeDraft | null>(null);

  // Toasts
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const notify = useCallback((type: ToastMessage["type"], text: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev.slice(-3), { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const loadBootstrap = useCallback(async () => {
    setLoadingBootstrap(true);
    try {
      const [statusRes, chRes, srcRes] = await Promise.all([
        api.getStatus(),
        api.getChannels(),
        api.getSources(),
      ]);
      setStatus(statusRes);
      setChannels(chRes.channels);
      setSources(srcRes.sources);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthenticated(false);
        return;
      }
      notify("error", err instanceof Error ? err.message : "無法載入系統狀態");
    } finally {
      setLoadingBootstrap(false);
    }
  }, [notify]);

  useEffect(() => {
    void (async () => {
      try {
        const auth = await api.getAuthStatus();
        setAuthProtected(auth.protected);
        setAuthenticated(auth.authenticated);
        if (auth.authenticated) {
          await loadBootstrap();
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 403 && err.code === "ACCESS_DENIED") {
          setAccessDeniedError(err.message);
        } else {
          notify("error", err instanceof Error ? err.message : "無法連線至 Worker API");
        }
      } finally {
        setAuthChecked(true);
      }
    })();
  }, [loadBootstrap, notify]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginBusy(true);
    try {
      await api.login(passwordInput);
      setAuthenticated(true);
      setPasswordInput("");
      await loadBootstrap();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "密碼錯誤");
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleLogout() {
    await api.logout();
    setAuthenticated(false);
  }

  function openPostComposer(draft: PostComposeDraft | null) {
    setEditorDraft(draft);
    setEditorOpen(true);
  }

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> 啟動系統中...
      </div>
    );
  }

  if (accessDeniedError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
        <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-6 shadow-xl space-y-4 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-600">
            <Lock className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-base font-bold text-slate-900">需要 Cloudflare Access 驗證</h1>
            <p className="text-xs leading-relaxed text-slate-600">{accessDeniedError}</p>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="w-full rounded-xl bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
          >
            重新整理並登入
          </button>
        </div>
      </div>
    );
  }

  if (authProtected && !authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
        <form
          onSubmit={handleLogin}
          className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900">@yvr_journal.ca</h1>
              <p className="text-xs text-slate-500">Threads 管理系統登入</p>
            </div>
          </div>
          <input
            type="password"
            required
            autoFocus
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            placeholder="輸入管理密碼"
            className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-slate-900 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loginBusy}
            className="w-full rounded-xl bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {loginBusy ? "驗證中..." : "登入"}
          </button>
        </form>
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))}
        />
      </div>
    );
  }

  const navItems: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
    { id: "feed", label: "資訊", icon: <Newspaper className="h-4 w-4" /> },
    { id: "sources", label: "資料來源", icon: <Rss className="h-4 w-4" /> },
    { id: "posts", label: "帖文", icon: <FileText className="h-4 w-4" /> },
    { id: "analytics", label: "數據分析", icon: <BarChart3 className="h-4 w-4" /> },
    { id: "settings", label: "設定", icon: <Settings className="h-4 w-4" /> },
    { id: "logs", label: "系統日誌", icon: <ScrollText className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-3 sm:px-6">
          <div className="flex h-13 sm:h-14 items-center justify-between gap-2">
            {/* Top-left: Threads logo (returns to Feed) + @yvr_journal.ca (opens Threads profile) */}
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setActiveTab("feed")}
                title="返回資訊頁"
                aria-label="返回資訊頁"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-950 text-sm font-black text-white transition hover:bg-slate-800"
              >
                @
              </button>
              <a
                href="https://www.threads.com/@yvr_journal.ca"
                target="_blank"
                rel="noreferrer"
                title="開啟 Threads 帳號 @yvr_journal.ca"
                className="truncate text-sm sm:text-base font-bold tracking-tight text-slate-900 hover:text-indigo-600 transition"
              >
                @yvr_journal.ca
              </a>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {status && (
                <>
                  <button
                    type="button"
                    onClick={() => setActiveTab("settings")}
                    title="Cloudflare 免費額度檢查"
                    className={`hidden md:inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                      status.quota.status === "safe"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : status.quota.status === "warning"
                          ? "border-amber-200 bg-amber-50 text-amber-800"
                          : "border-rose-200 bg-rose-50 text-rose-800"
                    }`}
                  >
                    {status.quota.status === "safe" ? (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    )}
                    {status.quota.status === "safe"
                      ? "免費額度安全"
                      : status.quota.status === "warning"
                        ? "額度注意"
                        : "額度警戒"}
                  </button>

                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[11px] font-medium ${
                      status.crawlerEnabled
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-amber-50 text-amber-700"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        status.crawlerEnabled ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
                      }`}
                    />
                    <span className="hidden sm:inline">
                      {status.crawlerEnabled ? "自動更新中" : "已暫停"}
                    </span>
                  </span>
                </>
              )}

              {authProtected && (
                <button
                  type="button"
                  onClick={handleLogout}
                  title="登出"
                  aria-label="登出"
                  className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          <nav
            className="-mb-px flex items-center justify-between sm:justify-start gap-0.5 sm:gap-1 overflow-x-auto"
            aria-label="主導覽分頁"
          >
            {navItems.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-2.5 sm:px-3.5 py-2.5 text-xs sm:text-sm font-medium transition ${
                    active
                      ? "border-slate-900 text-slate-900"
                      : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-5">
        {loadingBootstrap && !status ? (
          <div className="flex items-center justify-center py-24 text-sm text-slate-500">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" /> 載入中...
          </div>
        ) : (
          <>
            {activeTab === "feed" && status && (
              <FeedTab
                channels={channels}
                sources={sources}
                defaultTone={status.geminiDefaultTone}
                refreshSignal={refreshSignal}
                onOpenPostComposer={(draft) => openPostComposer(draft)}
                onDataMutated={() => {
                  void loadBootstrap();
                  setRefreshSignal((s) => s + 1);
                }}
                notify={notify}
              />
            )}

            {activeTab === "sources" && status && (
              <SourcesTab
                sources={sources}
                crawlerEnabled={status.crawlerEnabled}
                onRefresh={loadBootstrap}
                notify={notify}
              />
            )}

            {activeTab === "posts" && status && (
              <PostsTab
                channels={channels}
                defaultSyncLimit={status.threadsSyncLimit}
                refreshSignal={refreshSignal}
                onOpenComposer={() => openPostComposer(null)}
                notify={notify}
              />
            )}

            {activeTab === "analytics" && status && (
              <AnalyticsTab notify={notify} />
            )}

            {activeTab === "settings" && status && (
              <SettingsTab
                channels={channels}
                status={status}
                onRefresh={loadBootstrap}
                notify={notify}
              />
            )}

            {activeTab === "logs" && status && (
              <LogsTab
                retentionDays={status.logRetentionDays}
                onRetentionUpdated={loadBootstrap}
                notify={notify}
              />
            )}
          </>
        )}
      </main>

      {editorOpen && status && (
        <PostEditorModal
          draft={editorDraft}
          channels={channels}
          defaultTone={status.geminiDefaultTone}
          username={status.threadsToken.username ?? "yvr_journal.ca"}
          r2UploadsConfigured={status.secrets.r2UploadsConfigured}
          onClose={() => setEditorOpen(false)}
          onPublished={() => {
            void loadBootstrap();
            setRefreshSignal((s) => s + 1);
          }}
          notify={notify}
        />
      )}

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))}
      />
    </div>
  );
}
