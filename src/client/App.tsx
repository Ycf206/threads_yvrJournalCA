import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  CalendarClock,
  CalendarDays,
  ClipboardCheck,
  FileText,
  LayoutGrid,
  Loader2,
  Lock,
  LogOut,
  Newspaper,
  Plus,
  RefreshCw,
  Rss,
  ScrollText,
  Search,
  Settings,
  ShoppingBag,
  Tag,
  X,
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
import { BackToTopButton } from "./components/BackToTopButton";
import { CommandPalette, type CommandPaletteItem } from "./components/CommandPalette";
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

  const handleFeedStyleSaved = useCallback((next: { writingRules: string[] }) => {
    setStatus((prev) =>
      prev
        ? {
            ...prev,
            geminiWritingRules: next.writingRules,
          }
        : prev
    );
  }, []);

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

  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  // Global Cmd/Ctrl+K shortcut for quick tab switching & commands
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
      } else if (e.key === "Escape" && mobileMoreOpen) {
        setMobileMoreOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileMoreOpen]);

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
      <div className="flex min-h-screen items-center justify-center p-4">
        <form
          onSubmit={handleLogin}
          className="animate-yvr-modal w-full max-w-sm rounded-3xl border border-slate-200/90 bg-white p-7 shadow-xl space-y-5"
        >
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-950 text-white shadow-sm">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-950">@yvr_journal.ca</h1>
              <p className="text-xs text-slate-500">Threads 智能管理系統登入</p>
            </div>
          </div>
          <div className="space-y-3">
            <input
              type="password"
              required
              autoFocus
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder="輸入管理密碼"
              className="w-full rounded-xl border border-slate-300 bg-slate-50/70 px-3.5 py-2.5 text-base sm:text-sm transition focus:border-slate-900 focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={loginBusy}
              className="w-full rounded-xl bg-slate-900 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-slate-800 active:scale-[0.99] disabled:opacity-50"
            >
              {loginBusy ? "驗證中..." : "登入系統"}
            </button>
          </div>
        </form>

        <ToastContainer
          toasts={toasts}
          onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))}
        />
      </div>
    );
  }

  const pendingApprovals = status?.pendingApprovalsCount ?? 0;
  const pendingScheduled = status?.pendingScheduledPostsCount ?? 0;

  const primaryDesktopTabs: Array<{
    id: TabId;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeTone?: "indigo" | "sky";
  }> = [
    { id: "feed", label: "資訊", icon: <Newspaper className="h-4 w-4" /> },
    {
      id: "approval",
      label: "審批",
      icon: <ClipboardCheck className="h-4 w-4" />,
      badge: pendingApprovals,
      badgeTone: "indigo",
    },
    { id: "events", label: "活動", icon: <CalendarDays className="h-4 w-4" /> },
    { id: "amazon", label: "Amazon", icon: <ShoppingBag className="h-4 w-4" /> },
    { id: "flyer", label: "Flyer", icon: <Tag className="h-4 w-4" /> },
    {
      id: "posts",
      label: "帖文",
      icon: <FileText className="h-4 w-4" />,
      badge: pendingScheduled,
      badgeTone: "sky",
    },
    { id: "analytics", label: "數據分析", icon: <BarChart3 className="h-4 w-4" /> },
  ];

  const adminTabs: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
    { id: "sources", label: "資料來源", icon: <Rss className="h-4 w-4" /> },
    { id: "settings", label: "設定", icon: <Settings className="h-4 w-4" /> },
    { id: "logs", label: "系統日誌", icon: <ScrollText className="h-4 w-4" /> },
  ];

  const mobilePrimaryTabs: Array<{
    id: TabId;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeTone?: "indigo" | "sky";
  }> = [
    { id: "feed", label: "資訊", icon: <Newspaper className="h-5 w-5" /> },
    {
      id: "approval",
      label: "審批",
      icon: <ClipboardCheck className="h-5 w-5" />,
      badge: pendingApprovals,
      badgeTone: "indigo",
    },
    { id: "amazon", label: "Amazon", icon: <ShoppingBag className="h-5 w-5" /> },
    {
      id: "posts",
      label: "帖文",
      icon: <FileText className="h-5 w-5" />,
      badge: pendingScheduled,
      badgeTone: "sky",
    },
  ];

  const mobileSecondaryTabs: Array<{
    id: TabId;
    label: string;
    shortLabel: string;
    desc: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "events",
      label: "活動月曆",
      shortLabel: "活動",
      desc: "溫哥華本地活動排程",
      icon: <CalendarDays className="h-4 w-4" />,
    },
    {
      id: "flyer",
      label: "超市 Flyer",
      shortLabel: "Flyer",
      desc: "Flipp 每週特價傳單",
      icon: <Tag className="h-4 w-4" />,
    },
    {
      id: "analytics",
      label: "數據分析",
      shortLabel: "數據",
      desc: "分台與最佳發文時段",
      icon: <BarChart3 className="h-4 w-4" />,
    },
    {
      id: "sources",
      label: "資料來源",
      shortLabel: "來源",
      desc: "RSS 與爬蟲頻率管理",
      icon: <Rss className="h-4 w-4" />,
    },
    {
      id: "settings",
      label: "系統設定",
      shortLabel: "設定",
      desc: "Gemini、分台與授權",
      icon: <Settings className="h-4 w-4" />,
    },
    {
      id: "logs",
      label: "系統日誌",
      shortLabel: "日誌",
      desc: "爬蟲與發佈執行紀錄",
      icon: <ScrollText className="h-4 w-4" />,
    },
  ];

  const activeSecondaryMobileTab = mobileSecondaryTabs.find((t) => t.id === activeTab) ?? null;
  const isSecondaryMobileTabActive = Boolean(activeSecondaryMobileTab);

  const commandItems: CommandPaletteItem[] = [
    {
      id: "act-compose",
      group: "快速操作",
      label: "撰寫新 Threads 帖文",
      hint: "手動或貼上連結／截圖生成",
      keywords: "new compose post write 新增 撰寫 發佈",
      icon: <Plus className="h-4 w-4" />,
      onSelect: () => openPostComposer(null),
    },
    {
      id: "act-amazon",
      group: "快速操作",
      label: "新增 Amazon 優惠帖文",
      hint: "支援 ASIN 與 Creators API",
      keywords: "amazon deal product 優惠",
      icon: <ShoppingBag className="h-4 w-4" />,
      onSelect: () => handleOpenAmazonEditor(null),
    },
    {
      id: "act-refresh",
      group: "快速操作",
      label: "重新整理系統資料",
      hint: "同步最新狀態與清單",
      keywords: "refresh reload sync 重新整理 同步",
      icon: <RefreshCw className="h-4 w-4" />,
      onSelect: () => {
        void loadBootstrap({ silent: true });
        setRefreshSignal((s) => s + 1);
        notify("info", "已觸發系統資料同步");
      },
    },
    {
      id: "tab-feed",
      group: "前往分頁",
      label: "資訊",
      hint: "今日最新新聞、跨來源合併與生成",
      keywords: "feed news 資訊 新聞",
      icon: <Newspaper className="h-4 w-4" />,
      onSelect: () => handleSelectTab("feed"),
    },
    {
      id: "tab-approval",
      group: "前往分頁",
      label: "審批清單",
      hint: "快速審批、批次錯峰排程",
      keywords: "approval queue 審批 自動生成",
      badge: pendingApprovals,
      icon: <ClipboardCheck className="h-4 w-4" />,
      onSelect: () => handleSelectTab("approval"),
    },
    {
      id: "tab-events",
      group: "前往分頁",
      label: "活動月曆",
      hint: "溫哥華活動與節慶",
      keywords: "events calendar 活動",
      icon: <CalendarDays className="h-4 w-4" />,
      onSelect: () => handleSelectTab("events"),
    },
    {
      id: "tab-amazon",
      group: "前往分頁",
      label: "Amazon 專區",
      hint: "產品搜尋、特價合輯與發佈記錄",
      keywords: "amazon search deals history 產品搜尋 記錄",
      icon: <ShoppingBag className="h-4 w-4" />,
      onSelect: () => handleSelectTab("amazon"),
    },
    {
      id: "tab-flyer",
      group: "前往分頁",
      label: "Flyer 傳單",
      hint: "Flipp 溫哥華超市特價",
      keywords: "flyer flipp 超市 傳單",
      icon: <Tag className="h-4 w-4" />,
      onSelect: () => handleSelectTab("flyer"),
    },
    {
      id: "tab-posts",
      group: "前往分頁",
      label: "帖文與排程佇列",
      hint: "管理已發佈帖文與未來排程",
      keywords: "posts schedule queue 帖文 排程",
      badge: pendingScheduled,
      icon: <FileText className="h-4 w-4" />,
      onSelect: () => handleSelectTab("posts"),
    },
    {
      id: "tab-analytics",
      group: "前往分頁",
      label: "數據分析",
      hint: "追蹤人數、分台表現與最佳時段",
      keywords: "analytics stats hours 數據 分析 時段",
      icon: <BarChart3 className="h-4 w-4" />,
      onSelect: () => handleSelectTab("analytics"),
    },
    {
      id: "tab-sources",
      group: "前往分頁",
      label: "資料來源管理",
      hint: "管理爬蟲來源、頻率與異常降頻",
      keywords: "sources rss crawler 資料來源 爬蟲",
      icon: <Rss className="h-4 w-4" />,
      onSelect: () => handleSelectTab("sources"),
    },
    {
      id: "tab-settings",
      group: "前往分頁",
      label: "系統設定",
      hint: "Gemini 模型、分台設定與 Token",
      keywords: "settings gemini threads token 設定",
      icon: <Settings className="h-4 w-4" />,
      onSelect: () => handleSelectTab("settings"),
    },
    {
      id: "tab-logs",
      group: "前往分頁",
      label: "系統日誌",
      hint: "檢視爬蟲、AI 與發佈紀錄",
      keywords: "logs system 日誌 錯誤",
      icon: <ScrollText className="h-4 w-4" />,
      onSelect: () => handleSelectTab("logs"),
    },
  ];

  return (
    <div className="min-h-screen text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-3 sm:px-6">
          <div className="flex h-13 sm:h-14 items-center justify-between gap-2">
            {/* Top-left: Threads logo (returns to Feed) + @yvr_journal.ca + subtle live pills */}
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => handleSelectTab("feed")}
                title="返回資訊頁"
                aria-label="返回資訊頁"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-950 text-sm font-black text-white shadow-2xs transition hover:bg-slate-800 active:scale-95"
              >
                @
              </button>
              <a
                href="https://www.threads.com/@yvr_journal.ca"
                target="_blank"
                rel="noreferrer"
                title="開啟 Threads 帳號 @yvr_journal.ca"
                className="truncate text-sm sm:text-base font-bold tracking-tight text-slate-950 hover:text-indigo-600 transition"
              >
                @yvr_journal.ca
              </a>

              {status && !status.crawlerEnabled && (
                <button
                  type="button"
                  onClick={() => handleSelectTab("sources")}
                  title="排程爬蟲已暫停，點擊前往資料來源設定"
                  className="hidden lg:inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100 transition"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                  爬蟲已暫停
                </button>
              )}

              {pendingScheduled > 0 && (
                <button
                  type="button"
                  onClick={() => handleSelectTab("posts")}
                  title="查看排程發佈佇列"
                  className="hidden lg:inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-[11px] font-medium text-sky-800 hover:bg-sky-100 transition tabular-nums"
                >
                  <CalendarClock className="h-3 w-3 text-sky-600" />
                  待排程 {pendingScheduled}
                </button>
              )}
            </div>

            {/* Top-right: Command Palette (Cmd+K) + Quick Compose (+) + Logout */}
            <div className="flex items-center gap-1.5 shrink-0">
              {status && (
                <button
                  type="button"
                  onClick={() => setCommandPaletteOpen(true)}
                  title="快速切換分頁與指令（⌘K / Ctrl+K）"
                  aria-label="開啟快速指令面板"
                  className="inline-flex h-8 items-center gap-2 rounded-xl border border-slate-200/90 bg-slate-50/90 px-2.5 text-xs text-slate-500 transition hover:border-slate-300 hover:bg-white hover:text-slate-800 active:scale-95"
                >
                  <Search className="h-3.5 w-3.5 shrink-0" />
                  <span className="hidden sm:inline">快速切換</span>
                  <kbd className="hidden sm:inline rounded border border-slate-200 bg-white px-1 py-0.5 font-mono text-[10px] leading-none text-slate-400">
                    ⌘K
                  </kbd>
                </button>
              )}
              {status && (
                <button
                  type="button"
                  onClick={() => openPostComposer(null)}
                  title="快速手動撰寫新帖文"
                  aria-label="快速手動撰寫新帖文"
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-2.5 sm:px-3 text-xs font-semibold text-white shadow-2xs transition hover:bg-slate-800 active:scale-95"
                >
                  <Plus className="h-4 w-4" />
                  <span className="hidden sm:inline">新帖文</span>
                </button>
              )}
              {authProtected && (
                <button
                  type="button"
                  onClick={handleLogout}
                  title="登出"
                  aria-label="登出"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 active:scale-95"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* Desktop / Tablet Primary Nav + Hover-Expand Admin Icon Tabs (Mobile uses 5-Slot Bottom Bar + More Sheet) */}
          <nav
            className="hidden md:flex -mb-px items-center justify-start gap-0.5"
            aria-label="主導覽分頁"
          >
            {primaryDesktopTabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleSelectTab(tab.id)}
                  className={`relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition ${
                    active
                      ? "border-slate-900 text-slate-950 font-semibold"
                      : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {Boolean(tab.badge && tab.badge > 0) && (
                    <span
                      className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px] font-bold leading-none tabular-nums ${
                        tab.badgeTone === "sky"
                          ? active
                            ? "bg-sky-600 text-white"
                            : "bg-sky-100 text-sky-700"
                          : active
                            ? "bg-indigo-600 text-white"
                            : "bg-indigo-100 text-indigo-700"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}

            {/* Direct Admin Icon Tabs: 資料來源 / 設定 / 系統日誌 (icon by default, expands label on hover or active) */}
            <div className="ml-auto flex items-center gap-0.5">
              {adminTabs.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectTab(item.id)}
                    title={item.label}
                    aria-label={item.label}
                    className={`group inline-flex shrink-0 items-center whitespace-nowrap border-b-2 px-2.5 py-2.5 text-sm font-medium transition-all ${
                      active
                        ? "border-slate-900 text-slate-950 font-semibold"
                        : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
                    }`}
                  >
                    <span className="shrink-0">{item.icon}</span>
                    <span
                      className={`overflow-hidden whitespace-nowrap transition-all duration-200 ease-out ${
                        active
                          ? "ml-1.5 max-w-[5rem] opacity-100"
                          : "ml-0 max-w-0 opacity-0 group-hover:ml-1.5 group-hover:max-w-[5rem] group-hover:opacity-100 group-focus-visible:ml-1.5 group-focus-visible:max-w-[5rem] group-focus-visible:opacity-100"
                      }`}
                    >
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-3 pt-3.5 pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:px-6 sm:pt-5 md:pb-10">
        {loadingBootstrap && !status ? (
          <TabSkeleton />
        ) : (
          <>
            {/* Keep FeedTab mounted across tab switches while always syncing live D1 data with zero caching */}
            {status && (
              <div className={activeTab === "feed" ? "animate-yvr-fade" : "hidden"}>
                <FeedTab
                  isActive={activeTab === "feed"}
                  initialFeed={initialFeed}
                  onInitialFeedConsumed={handleInitialFeedConsumed}
                  channels={channels}
                  sources={sources}
                  geminiModel={status.geminiModel}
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
              <div key={activeTab} className="animate-yvr-fade">
                <Suspense fallback={<TabSkeleton />}>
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
                    initialCamelEnabled={status.amazonCamelEnabled}
                    initialSearchDefaultCategory={status.amazonSearchDefaultCategory}
                    initialSearchDefaultMinDiscount={status.amazonSearchDefaultMinDiscount}
                    initialHistoryRetentionDays={status.amazonHistoryRetentionDays}
                    initialCreatorsState={status.amazonCreators}
                    secrets={status.secrets}
                    refreshSignal={refreshSignal}
                    removedDealNotice={removedAmazonDealNotice}
                    onOpenAmazonEditor={handleOpenAmazonEditor}
                    onOpenPostComposer={openPostComposer}
                    onStyleSettingsSaved={handleAmazonStyleSaved}
                    onRefreshStatus={async () => {
                      await loadBootstrap({ silent: true });
                    }}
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
              </div>
            )}
          </>
        )}
      </main>

      {/* Mobile Fixed 5-Slot Bottom Navigation Bar (< md) */}
      <nav
        aria-label="手機底部導覽列"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200/90 bg-white/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_20px_-8px_rgba(15,23,42,0.1)] md:hidden"
      >
        <div className="grid h-15 grid-cols-5 items-stretch px-1">
          {mobilePrimaryTabs.map((tab) => {
            const active = activeTab === tab.id && !mobileMoreOpen;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setMobileMoreOpen(false);
                  handleSelectTab(tab.id);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition active:scale-95 ${
                  active ? "text-slate-950 font-semibold" : "text-slate-500"
                }`}
              >
                <span
                  className={`relative inline-flex h-7 w-11 items-center justify-center rounded-full transition ${
                    active ? "bg-slate-900/8 text-slate-950" : ""
                  }`}
                >
                  {tab.icon}
                  {Boolean(tab.badge && tab.badge > 0) && (
                    <span
                      className={`absolute right-1 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[9px] font-bold leading-none tabular-nums text-white shadow-xs ${
                        tab.badgeTone === "sky" ? "bg-sky-600" : "bg-indigo-600"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </span>
                <span className="whitespace-nowrap leading-none">{tab.label}</span>
              </button>
            );
          })}

          {/* 5th Slot: More Bottom Sheet Trigger */}
          <button
            type="button"
            onClick={() => setMobileMoreOpen((v) => !v)}
            aria-expanded={mobileMoreOpen}
            aria-label="展開更多功能分頁"
            className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition active:scale-95 ${
              mobileMoreOpen || isSecondaryMobileTabActive
                ? "text-slate-950 font-semibold"
                : "text-slate-500"
            }`}
          >
            <span
              className={`relative inline-flex h-7 w-11 items-center justify-center rounded-full transition ${
                mobileMoreOpen || isSecondaryMobileTabActive
                  ? "bg-slate-900/8 text-slate-950"
                  : ""
              }`}
            >
              <LayoutGrid className="h-5 w-5" />
              {isSecondaryMobileTabActive && !mobileMoreOpen && (
                <span className="absolute right-2 top-0.5 h-2 w-2 rounded-full bg-indigo-600 ring-2 ring-white" />
              )}
            </span>
            <span className="max-w-full truncate px-1 leading-none">
              {activeSecondaryMobileTab ? activeSecondaryMobileTab.shortLabel : "更多"}
            </span>
          </button>
        </div>
      </nav>

      {/* Mobile "More" Navigation Bottom Sheet (< md) */}
      {mobileMoreOpen && (
        <div
          className="fixed inset-0 z-40 flex items-end bg-slate-950/45 backdrop-blur-[2px] md:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMoreOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="更多功能分頁"
            className="animate-yvr-sheet w-full rounded-t-3xl border-t border-slate-200 bg-white px-4 pt-2.5 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-[0_-10px_36px_-8px_rgba(15,23,42,0.2)] space-y-3.5"
          >
            <div className="mx-auto h-1 w-10 rounded-full bg-slate-200" />
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-slate-900">更多功能與管理</span>
              <button
                type="button"
                onClick={() => setMobileMoreOpen(false)}
                aria-label="關閉選單"
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {mobileSecondaryTabs.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      handleSelectTab(item.id);
                      setMobileMoreOpen(false);
                    }}
                    className={`flex items-center gap-2.5 rounded-2xl border p-3 text-left transition active:scale-[0.98] ${
                      active
                        ? "border-slate-900 bg-slate-900 text-white shadow-sm"
                        : "border-slate-200/90 bg-slate-50/70 text-slate-800 hover:bg-slate-100"
                    }`}
                  >
                    <span
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        active
                          ? "bg-white/15 text-white"
                          : "bg-white text-slate-700 shadow-2xs border border-slate-200/70"
                      }`}
                    >
                      {item.icon}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold">{item.label}</div>
                      <div
                        className={`truncate text-[10px] ${
                          active ? "text-slate-300" : "text-slate-500"
                        }`}
                      >
                        {item.desc}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {status && (
              <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    openPostComposer(null);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 py-2.5 text-xs font-semibold text-white active:scale-[0.98]"
                >
                  <Plus className="h-4 w-4" />
                  新增 Threads 帖文
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    handleOpenAmazonEditor(null);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white py-2.5 text-xs font-semibold text-slate-800 active:scale-[0.98]"
                >
                  <ShoppingBag className="h-4 w-4 text-amber-600" />
                  新增 Amazon 帖文
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {editorOpen && status && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/45 backdrop-blur-[2px]">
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
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/45 backdrop-blur-[2px]">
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
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/45 backdrop-blur-[2px]">
              <div className="inline-flex items-center gap-2 rounded-2xl bg-white px-4 py-3 text-xs font-medium text-slate-700 shadow-xl">
                <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
                載入 Amazon 編輯器中...
              </div>
            </div>
          }
        >
          <AmazonEditorModal
            key={amazonEditorState.deal?.id || amazonEditorState.deal?.asin || "amazon-manual"}
            deal={amazonEditorState.deal}
            channels={channels}
            initialStyleReference={status.amazonStyleReference}
            username={status.threadsToken.username ?? "yvr_journal.ca"}
            r2UploadsConfigured={status.secrets.r2UploadsConfigured}
            amazonCreatorsState={status.amazonCreators}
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

      <CommandPalette
        open={commandPaletteOpen}
        items={commandItems}
        onClose={() => setCommandPaletteOpen(false)}
      />

      <BackToTopButton />

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))}
      />
    </div>
  );
}

function TabSkeleton() {
  return (
    <div className="space-y-3 animate-pulse" aria-label="載入分頁中">
      <div className="h-14 rounded-2xl border border-slate-200/80 bg-white/90 p-3 flex items-center gap-2">
        <div className="h-8 flex-1 rounded-xl bg-slate-100" />
        <div className="h-8 w-24 rounded-xl bg-slate-100 hidden sm:block" />
        <div className="h-8 w-8 rounded-xl bg-slate-100" />
      </div>
      <div className="rounded-2xl border border-slate-200/80 bg-white/90 divide-y divide-slate-100 overflow-hidden">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="p-4 space-y-2">
            <div className="flex items-center gap-2">
              <div className="h-4 w-20 rounded-md bg-slate-100" />
              <div className="h-4 w-14 rounded-md bg-slate-100" />
              <div className="ml-auto h-3.5 w-16 rounded-md bg-slate-100" />
            </div>
            <div className="h-4 w-5/6 rounded-md bg-slate-100" />
            <div className="h-3.5 w-3/5 rounded-md bg-slate-100" />
          </div>
        ))}
      </div>
    </div>
  );
}
