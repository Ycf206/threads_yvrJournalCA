import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  CalendarDays,
  ChevronDown,
  ClipboardCheck,
  FileText,
  Lock,
  LogOut,
  MoreHorizontal,
  Newspaper,
  Plus,
  Rss,
  ScrollText,
  Settings,
  ShoppingBag,
  Tag,
  Wrench,
  X,
  Loader2,
} from "lucide-react";
import type {
  AmazonDeal,
  ApprovalAutomationSettings,
  ApprovalItem,
  Channel,
  DataSource,
  FlippFlyer,
  Post,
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

  const [adminMenuOpen, setAdminMenuOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const adminMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!adminMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (adminMenuRef.current && !adminMenuRef.current.contains(e.target as Node)) {
        setAdminMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAdminMenuOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKey);
    };
  }, [adminMenuOpen]);

  const handleRestoreSourceForPost = useCallback(
    async (post: Post) => {
      try {
        const res = await api.restorePostSource(post.id);
        setRefreshSignal((s) => s + 1);
        if ((res.kind === "feed" || res.kind === "event") && res.item) {
          const gen = await api.generatePostFromFeed(res.item.id, {
            channelId: post.channel_id ?? res.item.channel_id ?? null,
            includeSourceUrl: res.kind === "event" || Boolean(res.item.affiliate_url),
          });
          notify(
            "success",
            `已還原${res.kind === "event" ? "活動" : "資訊"}來源並以 Gemini 重新生成帖文！`
          );
          openPostComposer(gen.draft);
          return;
        }
        if (res.kind === "amazon" && res.deal) {
          notify("success", "已還原 Amazon 優惠項目並開啟編輯器");
          setAmazonEditorState({ open: true, deal: res.deal });
          return;
        }
        if (res.kind === "flyer" && res.flyer) {
          notify("success", "已還原 Flipp 傳單並開啟編輯器");
          setActiveFlyerForEditor(res.flyer);
          return;
        }
        notify("info", "已還原原始來源至清單");
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "無法還原此帖文的原始來源");
      }
    },
    [notify, openPostComposer]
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

  const primaryDesktopTabs: Array<{ id: TabId; label: string; icon: React.ReactNode; badge?: number }> = [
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
    { id: "posts", label: "帖文", icon: <FileText className="h-4 w-4" /> },
    { id: "analytics", label: "數據分析", icon: <BarChart3 className="h-4 w-4" /> },
  ];

  const adminTabs: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
    { id: "sources", label: "資料來源", icon: <Rss className="h-4 w-4" /> },
    { id: "settings", label: "設定", icon: <Settings className="h-4 w-4" /> },
    { id: "logs", label: "系統日誌", icon: <ScrollText className="h-4 w-4" /> },
  ];

  const mobileBottomPrimaryTabs: Array<{
    id: TabId;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    { id: "feed", label: "資訊", icon: <Newspaper className="h-5 w-5" /> },
    {
      id: "approval",
      label: "審批",
      icon: <ClipboardCheck className="h-5 w-5" />,
      badge: status?.pendingApprovalsCount ?? 0,
    },
    { id: "events", label: "活動", icon: <CalendarDays className="h-5 w-5" /> },
    { id: "amazon", label: "Amazon", icon: <ShoppingBag className="h-5 w-5" /> },
  ];

  const mobileMoreTabs: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
    { id: "flyer", label: "Flyer 傳單", icon: <Tag className="h-4 w-4" /> },
    { id: "posts", label: "已發佈帖文", icon: <FileText className="h-4 w-4" /> },
    { id: "analytics", label: "數據分析", icon: <BarChart3 className="h-4 w-4" /> },
    { id: "sources", label: "資料來源", icon: <Rss className="h-4 w-4" /> },
    { id: "settings", label: "系統設定", icon: <Settings className="h-4 w-4" /> },
    { id: "logs", label: "系統日誌", icon: <ScrollText className="h-4 w-4" /> },
  ];

  const allTabLabelMap: Record<TabId, string> = {
    feed: "資訊",
    approval: "審批",
    events: "活動",
    amazon: "Amazon",
    flyer: "Flyer",
    posts: "帖文",
    analytics: "數據分析",
    sources: "資料來源",
    settings: "設定",
    logs: "系統日誌",
  };

  const activeAdminTab = adminTabs.find((t) => t.id === activeTab) ?? null;
  const isMobileMoreActive = mobileMoreTabs.some((t) => t.id === activeTab);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto max-w-7xl px-3 sm:px-6">
          <div className="flex h-13 sm:h-14 items-center justify-between gap-2">
            {/* Top-left: Threads logo (returns to Feed) + @yvr_journal.ca + mobile active tab pill */}
            <div className="flex items-center gap-2 min-w-0">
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
              <span className="md:hidden shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                {allTabLabelMap[activeTab]}
              </span>
            </div>

            {/* Top-right: Global Quick Compose (+ 發文) + Logout */}
            <div className="flex items-center gap-1.5 shrink-0">
              {status && (
                <button
                  type="button"
                  onClick={() => openPostComposer(null)}
                  title="快速手動撰寫新帖文"
                  aria-label="快速手動撰寫新帖文"
                  className="inline-flex h-8 items-center gap-1 rounded-xl bg-slate-900 px-2.5 sm:px-3 text-xs font-semibold text-white shadow-2xs transition hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>發文</span>
                </button>
              )}
              {authProtected && (
                <button
                  type="button"
                  onClick={handleLogout}
                  title="登出"
                  aria-label="登出"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* Desktop / Tablet Primary Nav + Grouped 管理 Dropdown (Mobile uses Bottom Tab Bar) */}
          <nav
            className="hidden md:flex -mb-px items-center justify-start gap-1"
            aria-label="主導覽分頁"
          >
            {primaryDesktopTabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setAdminMenuOpen(false);
                    handleSelectTab(tab.id);
                  }}
                  className={`relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition ${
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

            {/* Grouped Admin Dropdown: 資料來源 / 設定 / 系統日誌 */}
            <div ref={adminMenuRef} className="relative ml-auto">
              <button
                type="button"
                aria-expanded={adminMenuOpen}
                aria-haspopup="menu"
                onClick={() => setAdminMenuOpen((v) => !v)}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition ${
                  activeAdminTab
                    ? "border-slate-900 text-slate-900"
                    : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
                }`}
              >
                {activeAdminTab ? activeAdminTab.icon : <Wrench className="h-4 w-4" />}
                <span>{activeAdminTab ? activeAdminTab.label : "管理"}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${adminMenuOpen ? "rotate-180" : ""}`}
                />
              </button>

              {adminMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-40 mt-1 w-44 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
                >
                  {adminTabs.map((item) => {
                    const active = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setAdminMenuOpen(false);
                          handleSelectTab(item.id);
                        }}
                        className={`flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs font-medium transition ${
                          active
                            ? "bg-slate-100 font-semibold text-slate-900"
                            : "text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        {item.icon}
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-3 pt-3.5 pb-24 sm:px-6 sm:pt-5 md:pb-8">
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
                    isComposerOpen={editorOpen}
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
                    onRestoreSourceForPost={handleRestoreSourceForPost}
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

      {/* Mobile Fixed Bottom Navigation Bar (< md) */}
      <nav
        aria-label="手機底部導覽列"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <div className="grid grid-cols-5 h-14">
          {mobileBottomPrimaryTabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setMobileMoreOpen(false);
                  handleSelectTab(tab.id);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition ${
                  active ? "text-slate-950 font-semibold" : "text-slate-500"
                }`}
              >
                <span className="relative">
                  {tab.icon}
                  {Boolean(tab.badge && tab.badge > 0) && (
                    <span className="absolute -right-2.5 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-indigo-600 px-1 font-mono text-[9px] font-bold leading-none text-white">
                      {tab.badge}
                    </span>
                  )}
                </span>
                <span>{tab.label}</span>
                {active && (
                  <span className="absolute top-0 inset-x-4 h-0.5 rounded-full bg-slate-900" />
                )}
              </button>
            );
          })}

          <button
            type="button"
            aria-expanded={mobileMoreOpen}
            onClick={() => setMobileMoreOpen((v) => !v)}
            className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition ${
              isMobileMoreActive || mobileMoreOpen ? "text-slate-950 font-semibold" : "text-slate-500"
            }`}
          >
            <MoreHorizontal className="h-5 w-5" />
            <span>更多</span>
            {isMobileMoreActive && (
              <span className="absolute top-0 inset-x-4 h-0.5 rounded-full bg-slate-900" />
            )}
          </button>
        </div>
      </nav>

      {/* Mobile "更多" Bottom Sheet */}
      {mobileMoreOpen && (
        <div
          className="fixed inset-0 z-40 flex items-end bg-slate-950/40 md:hidden"
          onClick={() => setMobileMoreOpen(false)}
        >
          <div
            className="w-full rounded-t-2xl border-t border-slate-200 bg-white px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600">更多功能與管理</span>
              <button
                type="button"
                onClick={() => setMobileMoreOpen(false)}
                aria-label="關閉選單"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {mobileMoreTabs.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setMobileMoreOpen(false);
                      handleSelectTab(item.id);
                    }}
                    className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition ${
                      active
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-slate-50/70 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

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
