import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  CalendarDays,
  ClipboardList,
  FileText,
  Loader2,
  Lock,
  LogOut,
  Newspaper,
  Palette,
  Plane,
  Plus,
  RefreshCw,
  Rss,
  ScrollText,
  Search,
  Settings,
  ShoppingBag,
  Store,
  Tag,
} from "lucide-react";
import type {
  AmazonDeal,
  Channel,
  DataSource,
  FlightPostDraftItem,
  FlippFlyer,
  GlobalPostStyleConfig,
  Post,
  PostComposeDraft,
  PostStyleProfile,
  SystemStatus,
  WalmartClearanceItem,
} from "../shared/types";
import { api, ApiError, type FeedResponse } from "./api";
import { BackToTopButton } from "./components/BackToTopButton";
import { CommandPalette, type CommandPaletteItem } from "./components/CommandPalette";
import { ToastContainer, type ToastMessage } from "./components/Toast";
import { FeedTab } from "./tabs/FeedTab";
import type { SettingsSubTab } from "./tabs/SettingsTab";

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
const WalmartEditorModal = lazy(() =>
  import("./components/WalmartEditorModal").then((m) => ({ default: m.WalmartEditorModal }))
);
const FlightEditorModal = lazy(() =>
  import("./components/FlightEditorModal").then((m) => ({ default: m.FlightEditorModal }))
);
const EventsTab = lazy(() =>
  import("./tabs/EventsTab").then((m) => ({ default: m.EventsTab }))
);
const AmazonTab = lazy(() =>
  import("./tabs/AmazonTab").then((m) => ({ default: m.AmazonTab }))
);
const WalmartTab = lazy(() =>
  import("./tabs/WalmartTab").then((m) => ({ default: m.WalmartTab }))
);
const FlightsTab = lazy(() =>
  import("./tabs/FlightsTab").then((m) => ({ default: m.FlightsTab }))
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
const PublishHistoryTab = lazy(() =>
  import("./tabs/PublishHistoryTab").then((m) => ({ default: m.PublishHistoryTab }))
);
const LogsTab = lazy(() =>
  import("./tabs/LogsTab").then((m) => ({ default: m.LogsTab }))
);

type TabId =
  | "feed"
  | "events"
  | "amazon"
  | "walmart"
  | "flights"
  | "flyer"
  | "posts"
  | "analytics"
  | "settings"
  | "publish_history"
  | "logs";

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("feed");
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>("system");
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
  const [activeWalmartItemForEditor, setActiveWalmartItemForEditor] =
    useState<WalmartClearanceItem | null>(null);
  const [activeFlightItemForEditor, setActiveFlightItemForEditor] =
    useState<FlightPostDraftItem | null>(null);

  // Toasts
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const notify = useCallback(
    (
      type: ToastMessage["type"],
      text: string,
      options?: { action?: ToastMessage["action"]; durationMs?: number }
    ) => {
      const id = crypto.randomUUID();
      setToasts((prev) => [...prev.slice(-3), { id, type, text, action: options?.action }]);
      const ttl = options?.durationMs ?? (options?.action ? 5500 : 4500);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ttl);
    },
    []
  );

  const lastBootstrapAtRef = useRef(0);
  const prevChannelsJsonRef = useRef("");
  const prevSourcesJsonRef = useRef("");
  const [visitedTabs, setVisitedTabs] = useState<Set<TabId>>(() => new Set<TabId>(["feed"]));

  const markTabVisited = useCallback((tabId: TabId) => {
    setVisitedTabs((prev) => {
      if (prev.has(tabId)) return prev;
      const next = new Set(prev);
      next.add(tabId);
      return next;
    });
  }, []);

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
        const channelsJson = JSON.stringify(res.channels);
        if (channelsJson !== prevChannelsJsonRef.current) {
          prevChannelsJsonRef.current = channelsJson;
          setChannels(res.channels);
        }
        const sourcesJson = JSON.stringify(res.sources);
        if (sourcesJson !== prevSourcesJsonRef.current) {
          prevSourcesJsonRef.current = sourcesJson;
          setSources(res.sources);
        }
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

  // Keep shared sources & system status fresh when returning to the browser tab or window (throttled to 60s)
  useEffect(() => {
    if (!authenticated) return;
    const refreshBootstrapIfVisible = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - lastBootstrapAtRef.current >= 60_000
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
        tabId === "events" ||
        tabId === "amazon" ||
        tabId === "walmart" ||
        tabId === "flights" ||
        tabId === "flyer" ||
        tabId === "posts" ||
        tabId === "publish_history"
      ) {
        setRefreshSignal((s) => s + 1);
      } else if (tabId === "settings") {
        void loadBootstrap({ silent: true });
      }
      return;
    }
    if (tabId === "settings") {
      setSettingsSubTab("system");
      if (Date.now() - lastBootstrapAtRef.current >= 15_000) {
        void loadBootstrap({ silent: true });
      }
    }
    markTabVisited(tabId);
    setActiveTab(tabId);
  }

  const openSettingsSubTab = useCallback(
    (subTab: SettingsSubTab = "system") => {
      setSettingsSubTab(subTab);
      markTabVisited("settings");
      setActiveTab("settings");
      if (Date.now() - lastBootstrapAtRef.current >= 15_000) {
        void loadBootstrap({ silent: true });
      }
    },
    [loadBootstrap, markTabVisited]
  );

  const openFeedSettings = useCallback(() => openSettingsSubTab("feed"), [openSettingsSubTab]);
  const handleEventClusterChange = useCallback((enabled: boolean) => {
    setStatus((prev) => (prev ? { ...prev, eventClusterEnabled: enabled } : prev));
  }, []);
  const openAmazonSettings = useCallback(() => openSettingsSubTab("amazon"), [openSettingsSubTab]);
  const openWalmartSettings = useCallback(() => openSettingsSubTab("walmart"), [openSettingsSubTab]);
  const openFlightSettings = useCallback(() => openSettingsSubTab("flights"), [openSettingsSubTab]);
  const openPostStyleSettings = useCallback(() => openSettingsSubTab("styles"), [openSettingsSubTab]);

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

  // Preload frequently used editor & tab chunks silently after auth so switching/opening feels instantaneous
  useEffect(() => {
    if (!authenticated) return;
    const timer = window.setTimeout(() => {
      void import("./components/PostEditorModal");
      void import("./components/AmazonEditorModal");
      void import("./tabs/PostsTab");
      void import("./tabs/AmazonTab");
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [authenticated]);

  const openPostComposer = useCallback((draft: PostComposeDraft | null) => {
    setEditorDraft(draft);
    setEditorOpen(true);
  }, []);

  const handleOpenComposerForPosts = useCallback(
    (draft?: PostComposeDraft | null) => {
      openPostComposer(draft ?? null);
    },
    [openPostComposer]
  );

  const handleOpenAmazonEditor = useCallback((deal: AmazonDeal | null) => {
    setAmazonEditorState({ open: true, deal });
  }, []);

  const handleOpenWalmartEditor = useCallback((item: WalmartClearanceItem) => {
    setActiveWalmartItemForEditor(item);
  }, []);

  const handleOpenFlightEditor = useCallback((item: FlightPostDraftItem) => {
    setActiveFlightItemForEditor(item);
  }, []);

  const handleOpenFlyerEditor = useCallback((flyer: FlippFlyer) => {
    setActiveFlyerForEditor(flyer);
  }, []);

  const handlePostUpdated = useCallback(() => {
    void loadBootstrap({ silent: true });
  }, [loadBootstrap]);

  const handleSettingsRefresh = useCallback(async () => {
    await loadBootstrap({ silent: true });
  }, [loadBootstrap]);

  const handleDataMutated = useCallback(() => {
    void loadBootstrap({ silent: true });
    setRefreshSignal((s) => s + 1);
  }, [loadBootstrap]);

  const handlePostStylesSaved = useCallback(
    (nextGlobal: GlobalPostStyleConfig, nextProfiles: PostStyleProfile[]) => {
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              globalPostStyle: nextGlobal,
              postStyleProfiles: nextProfiles,
            }
          : prev
      );
    },
    []
  );

  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const mobileTabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

  useEffect(() => {
    const activeBtn = mobileTabRefs.current[activeTab];
    if (activeBtn && typeof activeBtn.scrollIntoView === "function") {
      activeBtn.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
    }
  }, [activeTab]);

  // Global Cmd/Ctrl+K shortcut for quick tab switching & commands
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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

  const primaryDesktopTabs: Array<{
    id: TabId;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeTone?: "indigo" | "sky";
  }> = [
    { id: "feed", label: "資訊", icon: <Newspaper className="h-4 w-4" /> },
    { id: "events", label: "活動", icon: <CalendarDays className="h-4 w-4" /> },
    { id: "amazon", label: "Amazon", icon: <ShoppingBag className="h-4 w-4" /> },
    { id: "walmart", label: "Walmart", icon: <Store className="h-4 w-4" /> },
    { id: "flights", label: "航班", icon: <Plane className="h-4 w-4" /> },
    { id: "flyer", label: "Flyer", icon: <Tag className="h-4 w-4" /> },
    { id: "posts", label: "帖文", icon: <FileText className="h-4 w-4" /> },
    { id: "analytics", label: "數據分析", icon: <BarChart3 className="h-4 w-4" /> },
  ];

  const adminTabs: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
    { id: "settings", label: "設定", icon: <Settings className="h-4 w-4" /> },
    { id: "publish_history", label: "發佈記錄", icon: <ClipboardList className="h-4 w-4" /> },
    { id: "logs", label: "系統日誌", icon: <ScrollText className="h-4 w-4" /> },
  ];

  const mobileBottomScrollTabs: Array<{
    id: TabId;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeTone?: "indigo" | "sky";
  }> = [
    { id: "feed", label: "資訊", icon: <Newspaper className="h-5 w-5" /> },
    { id: "events", label: "活動", icon: <CalendarDays className="h-5 w-5" /> },
    { id: "amazon", label: "Amazon", icon: <ShoppingBag className="h-5 w-5" /> },
    { id: "walmart", label: "Walmart", icon: <Store className="h-5 w-5" /> },
    { id: "flights", label: "航班", icon: <Plane className="h-5 w-5" /> },
    { id: "flyer", label: "Flyer", icon: <Tag className="h-5 w-5" /> },
    { id: "posts", label: "帖文", icon: <FileText className="h-5 w-5" /> },
    { id: "analytics", label: "數據", icon: <BarChart3 className="h-5 w-5" /> },
    { id: "settings", label: "設定", icon: <Settings className="h-5 w-5" /> },
    { id: "publish_history", label: "記錄", icon: <ClipboardList className="h-5 w-5" /> },
    { id: "logs", label: "日誌", icon: <ScrollText className="h-5 w-5" /> },
  ];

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
      hint: "今日最新新聞與生成",
      keywords: "feed news 資訊 新聞",
      icon: <Newspaper className="h-4 w-4" />,
      onSelect: () => handleSelectTab("feed"),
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
      hint: "即時降價、精選情報與產品搜尋",
      keywords: "amazon search deals 即時 精選 產品搜尋",
      icon: <ShoppingBag className="h-4 w-4" />,
      onSelect: () => handleSelectTab("amazon"),
    },
    {
      id: "tab-walmart",
      group: "前往分頁",
      label: "Walmart 清倉專區",
      hint: "有現貨、Sold by Walmart 高折扣清倉商品",
      keywords: "walmart clearance deals 優惠 清倉",
      icon: <Store className="h-4 w-4" />,
      onSelect: () => handleSelectTab("walmart"),
    },
    {
      id: "tab-flights",
      group: "前往分頁",
      label: "航班機票專區",
      hint: "溫哥華出發全域探索、低價月曆與即時票價",
      keywords: "flight flights yvr 機票 航班 旅遊 serpapi",
      icon: <Plane className="h-4 w-4" />,
      onSelect: () => handleSelectTab("flights"),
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
      label: "已發佈帖文",
      hint: "管理已發佈帖文、同步數據與匯出",
      keywords: "posts threads 帖文 歷史",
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
      id: "tab-settings",
      group: "前往分頁",
      label: "系統設定",
      hint: "分台、Gemini 模型、Threads Token 與額度",
      keywords: "settings system gemini threads token 設定 系統",
      icon: <Settings className="h-4 w-4" />,
      onSelect: () => openSettingsSubTab("system"),
    },
    {
      id: "tab-settings-styles",
      group: "前往分頁",
      label: "設定：帖文風格",
      hint: "整體風格清單與各類型帖文格式、樣本及規則清單",
      keywords: "styles format template 帖文 風格 格式 樣本",
      icon: <Palette className="h-4 w-4" />,
      onSelect: () => openSettingsSubTab("styles"),
    },
    {
      id: "tab-settings-feed",
      group: "前往分頁",
      label: "設定：資訊與資訊源",
      hint: "管理刪除過去天數、過濾清單、爬蟲來源與頻率",
      keywords: "sources rss crawler 資料來源 資訊源 爬蟲 資訊設定",
      icon: <Rss className="h-4 w-4" />,
      onSelect: () => openSettingsSubTab("feed"),
    },
    {
      id: "tab-settings-amazon",
      group: "前往分頁",
      label: "設定：Amazon",
      hint: "Creators API 與產品搜尋預設篩選",
      keywords: "amazon settings creators 設定",
      icon: <ShoppingBag className="h-4 w-4" />,
      onSelect: () => openSettingsSubTab("amazon"),
    },
    {
      id: "tab-settings-walmart",
      group: "前往分頁",
      label: "設定：Walmart",
      hint: "Walmart 清倉預設高折扣門檻",
      keywords: "walmart settings clearance discount 設定 清倉",
      icon: <Store className="h-4 w-4" />,
      onSelect: () => openSettingsSubTab("walmart"),
    },
    {
      id: "tab-publish-history",
      group: "前往分頁",
      label: "發佈記錄",
      hint: "Amazon 與 Walmart 產品發佈歷史記錄",
      keywords: "history publish amazon walmart 發佈記錄 歷史",
      icon: <ClipboardList className="h-4 w-4" />,
      onSelect: () => handleSelectTab("publish_history"),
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
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white">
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
                  onClick={() => openSettingsSubTab("feed")}
                  title="排程爬蟲已暫停，點擊開啟設定 → 資訊"
                  aria-label="排程爬蟲已暫停，點擊開啟設定 → 資訊"
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] sm:text-[11px] font-medium text-amber-800 hover:bg-amber-100 transition active:scale-95"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
                  <span className="sm:hidden">暫停</span>
                  <span className="hidden sm:inline">爬蟲已暫停</span>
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
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200/90 bg-slate-50/90 text-slate-500 transition hover:border-slate-300 hover:bg-white hover:text-slate-800 active:scale-95"
                >
                  <Search className="h-4 w-4" />
                </button>
              )}
              {status && (
                <button
                  type="button"
                  onClick={() => openPostComposer(null)}
                  title="快速手動撰寫新帖文"
                  aria-label="快速手動撰寫新帖文"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white shadow-2xs transition hover:bg-slate-800 active:scale-95"
                >
                  <Plus className="h-4 w-4" />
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

          {/* Desktop / Tablet Primary Nav + Hover-Expand Admin Icon Tabs (Mobile uses Horizontally Scrollable Bottom Bar) */}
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
                  className={`relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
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

            {/* Direct Admin Icon Tabs: 設定 / 系統日誌 (icon by default, expands label on hover or active) */}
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
                    className={`group inline-flex shrink-0 items-center whitespace-nowrap border-b-2 px-2.5 py-2.5 text-sm font-medium transition-colors ${
                      active
                        ? "border-slate-900 text-slate-950 font-semibold"
                        : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
                    }`}
                  >
                    <span className="shrink-0">{item.icon}</span>
                    <span
                      className={`overflow-hidden whitespace-nowrap transition-[max-width,opacity,margin] duration-150 ease-out ${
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
          status && (
            <>
              {/* Keep visited primary tabs mounted across tab switches for instant 0ms switching */}
              <div className={activeTab === "feed" ? undefined : "hidden"}>
                <FeedTab
                  isActive={activeTab === "feed"}
                  initialFeed={initialFeed}
                  onInitialFeedConsumed={handleInitialFeedConsumed}
                  channels={channels}
                  sources={sources}
                  refreshSignal={refreshSignal}
                  removedFeedNotice={removedFeedNotice}
                  onOpenPostComposer={openPostComposer}
                  onOpenSettings={openFeedSettings}
                  onDataMutated={handleDataMutated}
                  notify={notify}
                />
              </div>

              {visitedTabs.has("events") && (
                <div className={activeTab === "events" ? undefined : "hidden"}>
                  <Suspense fallback={<TabSkeleton />}>
                    <EventsTab
                      channels={channels}
                      sources={sources}
                      clusterEnabled={status.eventClusterEnabled}
                      onClusterEnabledChange={handleEventClusterChange}
                      refreshSignal={refreshSignal}
                      removedFeedNotice={removedFeedNotice}
                      onOpenPostComposer={openPostComposer}
                      onDataMutated={handleDataMutated}
                      notify={notify}
                    />
                  </Suspense>
                </div>
              )}

              {visitedTabs.has("amazon") && (
                <div className={activeTab === "amazon" ? undefined : "hidden"}>
                  <Suspense fallback={<TabSkeleton />}>
                    <AmazonTab
                      isActive={activeTab === "amazon"}
                      initialSearchDefaultCategory={status.amazonSearchDefaultCategory}
                      initialSearchDefaultMinDiscount={status.amazonSearchDefaultMinDiscount}
                      initialCreatorsState={status.amazonCreators}
                      refreshSignal={refreshSignal}
                      onOpenAmazonEditor={handleOpenAmazonEditor}
                      onOpenPostComposer={openPostComposer}
                      onOpenSettings={openAmazonSettings}
                      notify={notify}
                    />
                  </Suspense>
                </div>
              )}

              {visitedTabs.has("walmart") && (
                <div className={activeTab === "walmart" ? undefined : "hidden"}>
                  <Suspense fallback={<TabSkeleton />}>
                    <WalmartTab
                      isActive={activeTab === "walmart"}
                      defaultMinDiscount={status.walmartDefaultMinDiscount}
                      refreshSignal={refreshSignal}
                      onOpenWalmartEditor={handleOpenWalmartEditor}
                      onOpenPostComposer={openPostComposer}
                      onOpenSettings={openWalmartSettings}
                      notify={notify}
                    />
                  </Suspense>
                </div>
              )}

              {visitedTabs.has("flights") && (
                <div className={activeTab === "flights" ? undefined : "hidden"}>
                  <Suspense fallback={<TabSkeleton />}>
                    <FlightsTab
                      isActive={activeTab === "flights"}
                      defaultOrigin={status.flightDefaultOrigin}
                      refreshSignal={refreshSignal}
                      onOpenFlightEditor={handleOpenFlightEditor}
                      onOpenPostComposer={openPostComposer}
                      onOpenSettings={openFlightSettings}
                      notify={notify}
                    />
                  </Suspense>
                </div>
              )}

              {visitedTabs.has("flyer") && (
                <div className={activeTab === "flyer" ? undefined : "hidden"}>
                  <Suspense fallback={<TabSkeleton />}>
                    <FlyerTab
                      refreshSignal={refreshSignal}
                      removedFlyerNotice={removedFlyerNotice}
                      onOpenFlyerEditor={handleOpenFlyerEditor}
                      onOpenSettings={openPostStyleSettings}
                      notify={notify}
                    />
                  </Suspense>
                </div>
              )}

              {visitedTabs.has("posts") && (
                <div className={activeTab === "posts" ? undefined : "hidden"}>
                  <Suspense fallback={<TabSkeleton />}>
                    <PostsTab
                      channels={channels}
                      defaultSyncLimit={status.threadsSyncLimit}
                      refreshSignal={refreshSignal}
                      onOpenComposer={handleOpenComposerForPosts}
                      onPostUpdated={handlePostUpdated}
                      onRestoreSourceForPost={handleRestoreSourceForPost}
                      notify={notify}
                    />
                  </Suspense>
                </div>
              )}

              {visitedTabs.has("settings") && (
                <div className={activeTab === "settings" ? undefined : "hidden"}>
                  <Suspense fallback={<TabSkeleton />}>
                    <SettingsTab
                      channels={channels}
                      sources={sources}
                      status={status}
                      activeSubTab={settingsSubTab}
                      onSubTabChange={setSettingsSubTab}
                      onRefresh={handleSettingsRefresh}
                      onDataMutated={handleDataMutated}
                      onPostStylesSaved={handlePostStylesSaved}
                      notify={notify}
                    />
                  </Suspense>
                </div>
              )}

              {activeTab === "publish_history" && (
                <Suspense fallback={<TabSkeleton />}>
                  <PublishHistoryTab
                    retentionDays={status.productHistoryRetentionDays}
                    refreshSignal={refreshSignal}
                    onHistoryChanged={() => setRefreshSignal((s) => s + 1)}
                    notify={notify}
                  />
                </Suspense>
              )}

              {activeTab === "analytics" && (
                <Suspense fallback={<TabSkeleton />}>
                  <AnalyticsTab notify={notify} />
                </Suspense>
              )}

              {activeTab === "logs" && (
                <Suspense fallback={<TabSkeleton />}>
                  <LogsTab notify={notify} />
                </Suspense>
              )}
            </>
          )
        )}
      </main>

      {/* Mobile Fixed Horizontally Scrollable Bottom Navigation Bar (< md) */}
      <nav
        aria-label="手機底部導覽列"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200/90 bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_20px_-8px_rgba(15,23,42,0.08)] md:hidden"
      >
        <div className="flex h-14 items-stretch overflow-x-auto overscroll-x-contain scroll-smooth px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {mobileBottomScrollTabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  mobileTabRefs.current[tab.id] = el;
                }}
                type="button"
                onClick={() => handleSelectTab(tab.id)}
                className={`relative flex min-w-[66px] shrink-0 flex-col items-center justify-center gap-0.5 px-2 text-[10px] font-medium transition-colors active:scale-95 ${
                  active ? "text-slate-950 font-semibold" : "text-slate-500"
                }`}
              >
                <span className="relative">
                  {tab.icon}
                  {Boolean(tab.badge && tab.badge > 0) && (
                    <span
                      className={`absolute -right-2.5 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[9px] font-bold leading-none tabular-nums text-white shadow-xs ${
                        tab.badgeTone === "sky" ? "bg-sky-600" : "bg-indigo-600"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </span>
                <span className="whitespace-nowrap">{tab.label}</span>
                {active && (
                  <span className="absolute top-0 inset-x-2.5 h-0.5 rounded-full bg-slate-900" />
                )}
              </button>
            );
          })}
        </div>
      </nav>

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
            key={editorDraft?.feed_item_id ?? "manual"}
            draft={editorDraft}
            channels={channels}
            postStyleProfiles={status.postStyleProfiles}
            username={status.threadsToken.username ?? "yvr_journal.ca"}
            r2UploadsConfigured={status.secrets.r2UploadsConfigured}
            onClose={() => setEditorOpen(false)}
            onPublished={(info) => {
              const ids = info?.publishedFeedItemIds ?? [];
              if (ids.length > 0) {
                setRemovedFeedNotice((prev) => ({ seq: prev.seq + 1, ids }));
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
            r2UploadsConfigured={status.secrets.r2UploadsConfigured}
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
            key={amazonEditorState.deal?.id || amazonEditorState.deal?.asin || "amazon-manual"}
            deal={amazonEditorState.deal}
            channels={channels}
            username={status.threadsToken.username ?? "yvr_journal.ca"}
            r2UploadsConfigured={status.secrets.r2UploadsConfigured}
            amazonCreatorsState={status.amazonCreators}
            onClose={() => setAmazonEditorState({ open: false, deal: null })}
            onPublished={() => {
              void loadBootstrap({ silent: true });
              setRefreshSignal((s) => s + 1);
            }}
            notify={notify}
          />
        </Suspense>
      )}

      {activeWalmartItemForEditor && status && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/45">
              <div className="inline-flex items-center gap-2 rounded-2xl bg-white px-4 py-3 text-xs font-medium text-slate-700 shadow-xl">
                <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                載入 Walmart 編輯器中...
              </div>
            </div>
          }
        >
          <WalmartEditorModal
            key={`${activeWalmartItemForEditor.feedKind ?? "clearance"}-${activeWalmartItemForEditor.usItemId}`}
            item={activeWalmartItemForEditor}
            channels={channels}
            username={status.threadsToken.username ?? "yvr_journal.ca"}
            r2UploadsConfigured={status.secrets.r2UploadsConfigured}
            onClose={() => setActiveWalmartItemForEditor(null)}
            onPublished={() => {
              void loadBootstrap({ silent: true });
              setRefreshSignal((s) => s + 1);
            }}
            notify={notify}
          />
        </Suspense>
      )}

      {activeFlightItemForEditor && status && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/45">
              <div className="inline-flex items-center gap-2 rounded-2xl bg-white px-4 py-3 text-xs font-medium text-slate-700 shadow-xl">
                <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
                載入航班帖文編輯器中...
              </div>
            </div>
          }
        >
          <FlightEditorModal
            key={activeFlightItemForEditor.id}
            item={activeFlightItemForEditor}
            channels={channels}
            username={status.threadsToken.username ?? "yvr_journal.ca"}
            r2UploadsConfigured={status.secrets.r2UploadsConfigured}
            onClose={() => setActiveFlightItemForEditor(null)}
            onPublished={() => {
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
