import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  CalendarDays,
  ClipboardCheck,
  FileText,
  Lock,
  LogOut,
  Newspaper,
  Rss,
  ScrollText,
  Settings,
  ShoppingBag,
  Tag,
  Loader2,
} from "lucide-react";
import type {
  AmazonDeal,
  ApprovalAutomationSettings,
  ApprovalItem,
  Channel,
  DataSource,
  FlippFlyer,
  PostComposeDraft,
  SystemStatus,
} from "../shared/types";
import { api, ApiError, type FeedResponse } from "./api";
import { ToastContainer, type ToastMessage } from "./components/Toast";
import { FeedTab } from "./tabs/FeedTab";

// Lazy-load secondary tabs & editor modals so Tab 1 (資訊) boots with a minimal initial JS bundle
const PostEditorModal = lazy(() =>
  import("./components/PostEditorModal").then((m) => ({ default: m.PostEditorModal }))
);
const FlyerEditorModal = lazy(() =>
  import("./components/FlyerEditorModal").then((m) => ({ default: m.FlyerEditorModal }))
);
const AmazonEditorModal = lazy(() =>
  import("./components/AmazonEditorModal").then((m) => ({ default: m.AmazonEditorModal }))
);
const EventsTab = lazy(() =>
  import("./tabs/EventsTab").then((m) => ({ default: m.EventsTab }))
);
const ApprovalTab = lazy(() =>
  import("./tabs/ApprovalTab").then((m) => ({ default: m.ApprovalTab }))
);
const SourcesTab = lazy(() =>
  import("./tabs/SourcesTab").then((m) => ({ default: m.SourcesTab }))
);
const AmazonTab = lazy(() =>
  import("./tabs/AmazonTab").then((m) => ({ default: m.AmazonTab }))
);
const FlyerTab = lazy(() =>
  import("./tabs/FlyerTab").then((m) => ({ default: m.FlyerTab }))
);
const PostsTab = lazy(() =>
  import("./tabs/PostsTab").then((m) => ({ default: m.PostsTab }))
);
const AnalyticsTab = lazy(() =>
  import("./tabs/AnalyticsTab").then((m) => ({ default: m.AnalyticsTab }))
);
const SettingsTab = lazy(() =>
  import("./tabs/SettingsTab").then((m) => ({ default: m.SettingsTab }))
);
const LogsTab = lazy(() =>
  import("./tabs/LogsTab").then((m) => ({ default: m.LogsTab }))
);

type TabId =
  | "feed"
  | "approval"
  | "events"
  | "sources"
  | "amazon"
  | "flyer"
  | "posts"
  | "analytics"
  | "settings"
  | "logs";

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
  const [initialFeed, setInitialFeed] = useState<FeedResponse | null>(null);
  const [loadingBootstrap, setLoadingBootstrap] = useState(true);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [removedFeedNotice, setRemovedFeedNotice] = useState<{ seq: number; ids: string[] }>({
    seq: 0,
    ids: [],
  });
  const [removedFlyerNotice, setRemovedFlyerNotice] = useState<{ seq: number; ids: string[] }>({
    seq: 0,
    ids: [],
  });
  const [removedAmazonDealNotice, setRemovedAmazonDealNotice] = useState<{
    seq: number;
    ids: string[];
  }>({
    seq: 0,
    ids: [],
  });
  const [removedApprovalNotice, setRemovedApprovalNotice] = useState<{
    seq: number;
    ids: string[];
  }>({
    seq: 0,
    ids: [],
  });
  const [updatedApprovalNotice, setUpdatedApprovalNotice] = useState<{
    seq: number;
    item: ApprovalItem | null;
  }>({
    seq: 0,
    item: null,
  });

  const handleInitialFeedConsumed = useCallback(() => {
    setInitialFeed(null);
  }, []);

  // Post Composer modal, dedicated Flyer Composer modal, & dedicated Amazon Composer modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorDraft, setEditorDraft] = useState<PostComposeDraft | null>(null);
  const [activeFlyerForEditor, setActiveFlyerForEditor] = useState<FlippFlyer | null>(null);
  const [amazonEditorState, setAmazonEditorState] = useState<{
    open: boolean;
    deal: AmazonDeal | null;
  }>({ open: false, deal: null });

  // Toasts
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const notify = useCallback((type: ToastMessage["type"], text: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev.slice(-3), { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const lastBootstrapAtRef = useRef(0);

  const loadBootstrap = useCallback(
    async (options?: { silent?: boolean; includeFeed?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (!silent) {
        setLoadingBootstrap(true);
      }
      try {
        const res = await api.getBootstrap({ includeFeed: options?.includeFeed });
        lastBootstrapAtRef.current = Date.now();
        setAuthProtected(res.protected);
        setAuthenticated(res.authenticated);
        setStatus(res.status);
        setChannels(res.channels);
        setSources(res.sources);
        if (res.initialFeed) {
          setInitialFeed(res.initialFeed);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setAuthProtected(true);
          setAuthenticated(false);
          return;
        }
        if (err instanceof ApiError && err.status === 403 && err.code === "ACCESS_DENIED") {
          setAccessDeniedError(err.message);
          return;
        }
        if (!silent) {
          notify("error", err instanceof Error ? err.message : "無法載入系統狀態");
        }
      } finally {
        if (!silent) {
          setLoadingBootstrap(false);
        }
      }
    },
    [notify]
  );

  // Single-request startup: /api/bootstrap?includeFeed=1 checks auth and returns status/channels/sources + Page 1 feed at once
  useEffect(() => {
    void (async () => {
      try {
        await loadBootstrap({ includeFeed: true });
      } finally {
        setAuthChecked(true);
      }
    })();
  }, [loadBootstrap]);

  // Keep shared sources & system status fresh when returning to the browser tab or window
  useEffect(() => {
    if (!authenticated) return;
    const refreshBootstrapIfVisible = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - lastBootstrapAtRef.current >= 15_000
      ) {
        void loadBootstrap({ silent: true });
      }
    };
    document.addEventListener("visibilitychange", refreshBootstrapIfVisible);
    window.addEventListener("focus", refreshBootstrapIfVisible);
    return () => {
      document.removeEventListener("visibilitychange", refreshBootstrapIfVisible);
      window.removeEventListener("focus", refreshBootstrapIfVisible);
    };
  }, [authenticated, loadBootstrap]);

  function handleSelectTab(tabId: TabId) {
    if (tabId === activeTab) {
      if (
        tabId === "feed" ||
        tabId === "approval" ||
        tabId === "events" ||
        tabId === "amazon" ||
        tabId === "flyer" ||
        tabId === "posts"
      ) {
        setRefreshSignal((s) => s + 1);
      } else if (tabId === "sources" || tabId === "settings") {
        void loadBootstrap({ silent: true });
      }
      return;
    }
    setActiveTab(tabId);
    if (tabId === "sources" || tabId === "settings") {
      void loadBootstrap({ silent: true });
    }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginBusy(true);
    try {
      await api.login(passwordInput);
      setAuthenticated(true);
      setPasswordInput("");
      await loadBootstrap({ includeFeed: true });
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "密碼錯誤");
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleLogout() {
    await api.logout();
    setAuthenticated(false);
    setStatus(null);
    setInitialFeed(null);
  }

  // Preload editor modal chunks silently after auth so clicking Generate / Add opens instantaneously
  useEffect(() => {
    if (!authenticated) return;
    const timer = window.setTimeout(() => {
      void import("./components/PostEditorModal");
      void import("./components/AmazonEditorModal");
    }, 800);
    return () => window.clearTimeout(timer);
  }, [authenticated]);

  const openPostComposer = useCallback((draft: PostComposeDraft | null) => {
    setEditorDraft(draft);
    setEditorOpen(true);
  }, []);

  const handleOpenAmazonEditor = useCallback((deal: AmazonDeal | null) => {
    setAmazonEditorState({ open: true, deal });
  }, []);

  const handleDataMutated = useCallback(() => {
    void loadBootstrap({ silent: true });
    setRefreshSignal((s) => s + 1);
  }, [loadBootstrap]);

  const handleFeedStyleSaved = useCallback(
    (next: { usePastPosts: boolean; pastPostsLimit: number; writingRules: string[] }) => {
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              geminiUsePastPosts: next.usePastPosts,
              geminiPastPostsLimit: next.pastPostsLimit,
              geminiWritingRules: next.writingRules,
            }
          : prev
      );
    },
    []
  );

  const handleAmazonStyleSaved = useCallback((nextStyle: string, nextRules: string[]) => {
    setStatus((prev) =>
      prev
        ? { ...prev, amazonStyleReference: nextStyle, amazonWritingRules: nextRules }
        : prev
    );
  }, []);

  const handleEventStyleSaved = useCallback((nextStyle: string, nextRules: string[]) => {
    setStatus((prev) =>
      prev
        ? { ...prev, eventStyleReference: nextStyle, eventWritingRules: nextRules }
        : prev
    );
  }, []);

  const handleFlyerStyleSaved = useCallback((nextStyle: string, nextRules: string[]) => {
    setStatus((prev) =>
      prev
        ? { ...prev, flyerStyleReference: nextStyle, flyerWritingRules: nextRules }
        : prev
    );
  }, []);

  const handleApprovalSettingsSaved = useCallback((next: ApprovalAutomationSettings) => {
    setStatus((prev) => (prev ? { ...prev, approvalSettings: next } : prev));
  }, []);

  const handleApprovalCountsChanged = useCallback(
    ({ pendingCount, todayGeneratedCount }: { pendingCount: number; todayGeneratedCount: number }) => {
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              pendingApprovalsCount: pendingCount,
              todayApprovalGeneratedCount: todayGeneratedCount,
            }
          : prev
      );
    },
    []
  );

  const handlePublishedFromApproval = useCallback(
    (info: { publishedFeedItemIds: string[]; publishedApprovalIds: string[] }) => {
      if (info.publishedFeedItemIds.length > 0) {
        setRemovedFeedNotice((prev) => ({ seq: prev.seq + 1, ids: info.publishedFeedItemIds }));
      }
      if (info.publishedApprovalIds.length > 0) {
        setRemovedApprovalNotice((prev) => ({
          seq: prev.seq + 1,
          ids: info.publishedApprovalIds,
        }));
      }
      void loadBootstrap({ silent: true });
      setRefreshSignal((s) => s + 1);
    },
    [loadBootstrap]
  );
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
            className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-base sm:text-sm focus:border-slate-900 focus:outline-none"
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

  const navItems: Array<{ id: TabId; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: "feed", label: "資訊", icon: <Newspaper className="h-4 w-4" /> },
    {
      id: "approval",
      label: "審批",
      icon: <ClipboardCheck className="h-4 w-4" />,
      badge: status?.pendingApprovalsCount ?? 0,
    },
    { id: "events", label: "活動", icon: <CalendarDays className="h-4 w-4" /> },
    { id: "amazon", label: "Amazon", icon: <ShoppingBag className="h-4 w-4" /> },
    { id: "flyer", label: "Flyer", icon: <Tag className="h-4 w-4" /> },
    { id: "sources", label: "資料來源", icon: <Rss className="h-4 w-4" /> },
    { id: "posts", label: "帖文", icon: <FileText className="h-4 w-4" /> },
    { id: "analytics", label: "數據分析", icon: <BarChart3 className="h-4 w-4" /> },
    { id: "settings", label: "設定", icon: <Settings className="h-4 w-4" /> },
    { id: "logs", label: "系統日誌", icon: <ScrollText className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-7xl px-3 sm:px-6">
          <div className="flex h-13 sm:h-14 items-center justify-between gap-2">
            {/* Top-left: Threads logo (returns to Feed) + @yvr_journal.ca (opens Threads profile) */}
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => handleSelectTab("feed")}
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

            {authProtected && (
              <div className="flex items-center shrink-0">
                <button
                  type="button"
                  onClick={handleLogout}
                  title="登出"
                  aria-label="登出"
                  className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>

          <nav
            className="no-scrollbar -mb-px flex items-center justify-start gap-0.5 sm:gap-1 overflow-x-auto"
            aria-label="主導覽分頁"
          >
            {navItems.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleSelectTab(tab.id)}
                  className={`relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-2.5 sm:px-3.5 py-2.5 text-xs sm:text-sm font-medium transition ${
                    active
                      ? "border-slate-900 text-slate-900"
                      : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {Boolean(tab.badge && tab.badge > 0) && (
                    <span
                      className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px] font-bold leading-none ${
                        active ? "bg-indigo-600 text-white" : "bg-indigo-100 text-indigo-700"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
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
            {/* Keep FeedTab mounted across tab switches while always syncing live D1 data with zero caching */}
            {status && (
              <div className={activeTab === "feed" ? undefined : "hidden"}>
                <FeedTab
                  isActive={activeTab === "feed"}
                  initialFeed={initialFeed}
                  onInitialFeedConsumed={handleInitialFeedConsumed}
                  channels={channels}
                  sources={sources}
                  defaultTone={status.geminiDefaultTone}
                  geminiModel={status.geminiModel}
                  initialUsePastPosts={status.geminiUsePastPosts}
                  initialPastPostsLimit={status.geminiPastPostsLimit}
                  initialWritingRules={status.geminiWritingRules}
                  approvalSettings={status.approvalSettings}
                  todayApprovalGeneratedCount={status.todayApprovalGeneratedCount}
                  refreshSignal={refreshSignal}
                  removedFeedNotice={removedFeedNotice}
                  onOpenPostComposer={openPostComposer}
                  onStyleSettingsSaved={handleFeedStyleSaved}
                  onApprovalSettingsSaved={handleApprovalSettingsSaved}
                  onDataMutated={handleDataMutated}
                  notify={notify}
                />
              </div>
            )}

            {activeTab !== "feed" && status && (
              <Suspense
                fallback={
                  <div className="flex items-center justify-center py-20 text-xs text-slate-500">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 載入分頁中...
                  </div>
                }
              >
                {activeTab === "approval" && (
                  <ApprovalTab
                    channels={channels}
                    sources={sources}
                    geminiModel={status.geminiModel}
                    approvalSettings={status.approvalSettings}
                    todayApprovalGeneratedCount={status.todayApprovalGeneratedCount}
                    refreshSignal={refreshSignal}
                    removedApprovalNotice={removedApprovalNotice}
                    updatedApprovalNotice={updatedApprovalNotice}
                    onOpenPostComposer={openPostComposer}
                    onApprovalSettingsSaved={handleApprovalSettingsSaved}
                    onCountsChanged={handleApprovalCountsChanged}
                    onPublishedFromApproval={handlePublishedFromApproval}
                    notify={notify}
                  />
                )}

                {activeTab === "events" && (
                  <EventsTab
                    channels={channels}
                    sources={sources}
                    defaultTone={status.geminiDefaultTone}
                    initialStyleReference={status.eventStyleReference}
                    initialWritingRules={status.eventWritingRules}
                    refreshSignal={refreshSignal}
                    removedFeedNotice={removedFeedNotice}
                    onOpenPostComposer={openPostComposer}
                    onStyleSettingsSaved={handleEventStyleSaved}
                    onDataMutated={handleDataMutated}
                    notify={notify}
                  />
                )}

                {activeTab === "sources" && (
                  <SourcesTab
                    sources={sources}
                    crawlerEnabled={status.crawlerEnabled}
                    onRefresh={async () => {
                      await loadBootstrap({ silent: true });
                      setRefreshSignal((s) => s + 1);
                    }}
                    notify={notify}
                  />
                )}

                {activeTab === "amazon" && (
                  <AmazonTab
                    initialStyleReference={status.amazonStyleReference}
                    initialWritingRules={status.amazonWritingRules}
                    refreshSignal={refreshSignal}
                    removedDealNotice={removedAmazonDealNotice}
                    onOpenAmazonEditor={handleOpenAmazonEditor}
                    onStyleSettingsSaved={handleAmazonStyleSaved}
                    notify={notify}
                  />
                )}

                {activeTab === "flyer" && (
                  <FlyerTab
                    initialStyleReference={status.flyerStyleReference}
                    initialWritingRules={status.flyerWritingRules}
                    refreshSignal={refreshSignal}
                    removedFlyerNotice={removedFlyerNotice}
                    onOpenFlyerEditor={(flyer) => setActiveFlyerForEditor(flyer)}
                    onStyleSettingsSaved={handleFlyerStyleSaved}
                    notify={notify}
                  />
                )}

                {activeTab === "posts" && (
                  <PostsTab
                    channels={channels}
                    defaultSyncLimit={status.threadsSyncLimit}
                    refreshSignal={refreshSignal}
                    onOpenComposer={() => openPostComposer(null)}
                    onPostUpdated={() => {
                      void loadBootstrap({ silent: true });
                    }}
                    notify={notify}
                  />
                )}

                {activeTab === "analytics" && <AnalyticsTab notify={notify} />}

                {activeTab === "settings" && (
                  <SettingsTab
                    channels={channels}
                    status={status}
                    onRefresh={loadBootstrap}
                    notify={notify}
                  />
                )}

                {activeTab === "logs" && <LogsTab notify={notify} />}
              </Suspense>
            )}
          </>
        )}
      </main>

      {editorOpen && status && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/45">
              <div className="inline-flex items-center gap-2 rounded-2xl bg-white px-4 py-3 text-xs font-medium text-slate-700 shadow-xl">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                載入編輯器中...
              </div>
            </div>
          }
        >
          <PostEditorModal
            key={editorDraft?.approval_id ?? editorDraft?.feed_item_id ?? "manual"}
            draft={editorDraft}
            channels={channels}
            defaultTone={status.geminiDefaultTone}
            defaultEmoji={status.geminiDefaultEmoji}
            username={status.threadsToken.username ?? "yvr_journal.ca"}
            r2UploadsConfigured={status.secrets.r2UploadsConfigured}
            onClose={() => setEditorOpen(false)}
            onApprovalUpdated={(item) => {
              setUpdatedApprovalNotice((prev) => ({ seq: prev.seq + 1, item }));
            }}
            onPublished={(info) => {
              const ids = info?.publishedFeedItemIds ?? [];
              if (ids.length > 0) {
                setRemovedFeedNotice((prev) => ({ seq: prev.seq + 1, ids }));
              }
              const aprIds = info?.publishedApprovalIds ?? [];
              if (aprIds.length > 0) {
                setRemovedApprovalNotice((prev) => ({ seq: prev.seq + 1, ids: aprIds }));
              }
              void loadBootstrap({ silent: true });
              setRefreshSignal((s) => s + 1);
            }}
            notify={notify}
          />
        </Suspense>
      )}

      {activeFlyerForEditor && status && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/45">
              <div className="inline-flex items-center gap-2 rounded-2xl bg-white px-4 py-3 text-xs font-medium text-slate-700 shadow-xl">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                載入 Flyer 編輯器中...
              </div>
            </div>
          }
        >
          <FlyerEditorModal
            key={activeFlyerForEditor.id}
            flyer={activeFlyerForEditor}
            channels={channels}
            username={status.threadsToken.username ?? "yvr_journal.ca"}
            onClose={() => setActiveFlyerForEditor(null)}
            onPublished={({ publishedFlyerIds }) => {
              if (publishedFlyerIds.length > 0) {
                setRemovedFlyerNotice((prev) => ({ seq: prev.seq + 1, ids: publishedFlyerIds }));
              }
              void loadBootstrap({ silent: true });
              setRefreshSignal((s) => s + 1);
            }}
            notify={notify}
          />
        </Suspense>
      )}

      {amazonEditorState.open && status && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/45">
              <div className="inline-flex items-center gap-2 rounded-2xl bg-white px-4 py-3 text-xs font-medium text-slate-700 shadow-xl">
                <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
                載入 Amazon 編輯器中...
              </div>
            </div>
          }
        >
          <AmazonEditorModal
            key={amazonEditorState.deal?.id ?? "amazon-manual"}
            deal={amazonEditorState.deal}
            channels={channels}
            initialStyleReference={status.amazonStyleReference}
            username={status.threadsToken.username ?? "yvr_journal.ca"}
            r2UploadsConfigured={status.secrets.r2UploadsConfigured}
            onClose={() => setAmazonEditorState({ open: false, deal: null })}
            onPublished={({ publishedAmazonDealIds }) => {
              if (publishedAmazonDealIds.length > 0) {
                setRemovedAmazonDealNotice((prev) => ({
                  seq: prev.seq + 1,
                  ids: publishedAmazonDealIds,
                }));
              }
              void loadBootstrap({ silent: true });
              setRefreshSignal((s) => s + 1);
            }}
            notify={notify}
          />
        </Suspense>
      )}

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))}
      />
    </div>
  );
}
