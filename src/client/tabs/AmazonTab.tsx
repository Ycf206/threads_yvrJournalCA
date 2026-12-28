import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Edit3,
  Flame,
  History,
  Loader2,
  PauseCircle,
  Plus,
  RefreshCw,
  Rss,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  TrendingDown,
  X,
  Zap,
} from "lucide-react";
import {
  AMAZON_CREATORS_SEARCH_CATEGORIES,
  AMAZON_HISTORY_RETENTION_MAX_DAYS,
  AMAZON_SEARCH_MIN_DISCOUNT_MAX,
  type AmazonCaSearchIndex,
  type AmazonCreatorsRuntimeState,
  type AmazonDeal,
  type AmazonDealFeedKey,
  type PostComposeDraft,
  type SystemStatus,
} from "../../shared/types";
import { api } from "../api";
import { AmazonCreatorsCard } from "../components/AmazonCreatorsCard";
import { AmazonOfficialSearchPanel } from "../components/AmazonOfficialSearchPanel";
import { AmazonPublishHistoryPanel } from "../components/AmazonPublishHistoryPanel";
import { RestoreArchivedModal } from "../components/RestoreArchivedModal";
import {
  formatVancouverTime,
  getVisiblePageNumbers,
  readAmazonAutoGeneratePref,
  scrollToListTop,
  writeAmazonAutoGeneratePref,
} from "../utils";

type AmazonSortKey =
  | "newest"
  | "oldest"
  | "discount_desc"
  | "price_asc"
  | "price_desc"
  | "name_asc"
  | "name_desc";

const PAGE_SIZE_OPTIONS = [10, 20] as const;
const HIDE_OOS_STORAGE_KEY = "yvr_amazon_hide_out_of_stock_v1";

function readPersistedHideOutOfStock(): boolean {
  try {
    return window.localStorage.getItem(HIDE_OOS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function parseDealPriceNum(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function sortAmazonDeals(items: AmazonDeal[], sortBy: AmazonSortKey): AmazonDeal[] {
  const copy = [...items];
  copy.sort((a, b) => {
    const timeDesc = Date.parse(b.pub_date) - Date.parse(a.pub_date);
    switch (sortBy) {
      case "oldest":
        return -timeDesc || a.title.localeCompare(b.title);
      case "discount_desc": {
        const da = typeof a.discount_pct === "number" && a.discount_pct > 0 ? a.discount_pct : -1;
        const db = typeof b.discount_pct === "number" && b.discount_pct > 0 ? b.discount_pct : -1;
        if (db !== da) return db - da;
        return timeDesc;
      }
      case "price_asc": {
        const pa = parseDealPriceNum(a.current_price) ?? Number.POSITIVE_INFINITY;
        const pb = parseDealPriceNum(b.current_price) ?? Number.POSITIVE_INFINITY;
        if (pa !== pb) return pa - pb;
        return timeDesc;
      }
      case "price_desc": {
        const pa = parseDealPriceNum(a.current_price) ?? -1;
        const pb = parseDealPriceNum(b.current_price) ?? -1;
        if (pb !== pa) return pb - pa;
        return timeDesc;
      }
      case "name_asc":
        return a.title.localeCompare(b.title, "en", { numeric: true, sensitivity: "base" });
      case "name_desc":
        return b.title.localeCompare(a.title, "en", { numeric: true, sensitivity: "base" });
      case "newest":
      default:
        return timeDesc;
    }
  });
  return copy;
}

const FEED_META: Record<
  AmazonDealFeedKey,
  {
    label: string;
    shortLabel: string;
    cadenceHint: string;
    badgeClass: string;
    headerBg: string;
  }
> = {
  popular: {
    label: "熱門商品",
    shortLabel: "熱門",
    cadenceHint: "每 1 小時自動更新",
    badgeClass: "bg-amber-100 text-amber-800",
    headerBg: "bg-amber-50/70 border-amber-200/80 text-amber-950",
  },
  recent: {
    label: "即時降價",
    shortLabel: "即時降價",
    cadenceHint: "每 10 分鐘自動更新",
    badgeClass: "bg-rose-100 text-rose-800",
    headerBg: "bg-rose-50/70 border-rose-200/80 text-rose-950",
  },
  daily: {
    label: "每日降價",
    shortLabel: "每日降價",
    cadenceHint: "每 6 小時自動更新",
    badgeClass: "bg-indigo-100 text-indigo-800",
    headerBg: "bg-indigo-50/70 border-indigo-200/80 text-indigo-950",
  },
};

const VANCOUVER_CLOCK_FMT = new Intl.DateTimeFormat("zh-Hant-CA", {
  timeZone: "America/Vancouver",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatDealTime(iso: string, todayDate: string, pubDateVancouver: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (pubDateVancouver === todayDate) {
    return VANCOUVER_CLOCK_FMT.format(d);
  }
  return formatVancouverTime(iso);
}

interface AmazonTabProps {
  initialStyleReference: string;
  initialWritingRules: string[];
  initialCamelEnabled: boolean;
  initialSearchDefaultCategory: AmazonCaSearchIndex;
  initialSearchDefaultMinDiscount: number;
  initialHistoryRetentionDays: number;
  initialCreatorsState: AmazonCreatorsRuntimeState;
  secrets: SystemStatus["secrets"];
  refreshSignal: number;
  removedDealNotice?: { seq: number; ids: string[] };
  onOpenAmazonEditor: (deal: AmazonDeal | null) => void;
  onOpenPostComposer?: (draft: PostComposeDraft | null) => void;
  onStyleSettingsSaved: (nextStyle: string, nextRules: string[]) => void;
  onRefreshStatus: () => Promise<void>;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const AmazonTab = memo(function AmazonTab({
  initialStyleReference,
  initialWritingRules,
  initialCamelEnabled,
  initialSearchDefaultCategory,
  initialSearchDefaultMinDiscount,
  initialHistoryRetentionDays,
  initialCreatorsState,
  secrets,
  refreshSignal,
  removedDealNotice,
  onOpenAmazonEditor,
  onOpenPostComposer,
  onStyleSettingsSaved,
  onRefreshStatus,
  notify,
}: AmazonTabProps) {
  const [dealsByFeed, setDealsByFeed] = useState<Record<AmazonDealFeedKey, AmazonDeal[]>>({
    popular: [],
    recent: [],
    daily: [],
  });
  const [camelEnabled, setCamelEnabled] = useState<boolean>(initialCamelEnabled);
  const [savingCamelToggle, setSavingCamelToggle] = useState(false);
  const [searchDefaultCategory, setSearchDefaultCategory] = useState<AmazonCaSearchIndex>(
    initialSearchDefaultCategory
  );
  const [savingDefaultCategory, setSavingDefaultCategory] = useState(false);
  const [searchDefaultMinDiscount, setSearchDefaultMinDiscount] = useState<number>(
    initialSearchDefaultMinDiscount
  );
  const [searchDefaultDiscountInput, setSearchDefaultDiscountInput] = useState<string>(
    String(initialSearchDefaultMinDiscount)
  );
  const [savingDefaultDiscount, setSavingDefaultDiscount] = useState(false);
  const [historyRetentionDays, setHistoryRetentionDays] = useState<number>(
    initialHistoryRetentionDays
  );
  const [historyRetentionInput, setHistoryRetentionInput] = useState<string>(
    String(initialHistoryRetentionDays)
  );
  const [savingHistoryRetention, setSavingHistoryRetention] = useState(false);
  const [creatorsState, setCreatorsState] =
    useState<AmazonCreatorsRuntimeState>(initialCreatorsState);
  const [viewMode, setViewMode] = useState<"deals" | "search" | "history">(() =>
    !initialCamelEnabled && initialCreatorsState.status === "active" ? "search" : "deals"
  );
  const [hideOutOfStock, setHideOutOfStock] = useState<boolean>(() => readPersistedHideOutOfStock());
  const [autoGenerateOnOpen, setAutoGenerateOnOpen] = useState<boolean>(() =>
    readAmazonAutoGeneratePref()
  );
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});

  useEffect(() => {
    try {
      window.localStorage.setItem(HIDE_OOS_STORAGE_KEY, hideOutOfStock ? "1" : "0");
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [hideOutOfStock]);
  const [todayDate, setTodayDate] = useState("");
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);

  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<AmazonSortKey>("newest");
  const [mobileDropTab, setMobileDropTab] = useState<"recent" | "daily">("recent");
  const [showPopular, setShowPopular] = useState(false);

  // Unified page size & per-list page state (default 10 items/page for crisp height & fast scroll)
  const [pageSize, setPageSize] = useState<number>(10);
  const [pages, setPages] = useState<Record<AmazonDealFeedKey, number>>({
    popular: 1,
    recent: 1,
    daily: 1,
  });
  const feedColumnRefs = useRef<Partial<Record<AmazonDealFeedKey, HTMLElement | null>>>({});

  function handleFeedPageChange(feedKey: AmazonDealFeedKey, nextPage: number) {
    setPages((p) => ({ ...p, [feedKey]: nextPage }));
    scrollToListTop(feedColumnRefs.current[feedKey]);
  }

  // Dedicated Amazon Tab Settings Modal (CamelCamelCamel, Amazon Creators API, Search Defaults, Style Reference & Writing Rules)
  const [styleModalOpen, setStyleModalOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [archivedDeals, setArchivedDeals] = useState<AmazonDeal[]>([]);
  const [loadingArchived, setLoadingArchived] = useState(false);
  const [archivedSearch, setArchivedSearch] = useState("");
  const [styleDraft, setStyleDraft] = useState(initialStyleReference);
  const [rulesDraft, setRulesDraft] = useState<string[]>(initialWritingRules);
  const [newRuleText, setNewRuleText] = useState("");
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [editingRuleText, setEditingRuleText] = useState("");
  const [savingStyle, setSavingStyle] = useState(false);

  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});

  const fetchSeqRef = useRef(0);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const prevRemovedSeqRef = useRef<number>(removedDealNotice?.seq ?? 0);
  const rulesListRef = useRef<HTMLDivElement | null>(null);
  const styleDebounceRef = useRef<number | null>(null);
  const defaultDiscountDebounceRef = useRef<number | null>(null);
  const historyRetentionDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (styleDebounceRef.current) window.clearTimeout(styleDebounceRef.current);
      if (defaultDiscountDebounceRef.current) {
        window.clearTimeout(defaultDiscountDebounceRef.current);
      }
      if (historyRetentionDebounceRef.current) {
        window.clearTimeout(historyRetentionDebounceRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setStyleDraft(initialStyleReference);
  }, [initialStyleReference]);

  useEffect(() => {
    setRulesDraft(initialWritingRules);
  }, [initialWritingRules]);

  useEffect(() => {
    setCamelEnabled(initialCamelEnabled);
  }, [initialCamelEnabled]);

  useEffect(() => {
    setSearchDefaultCategory(initialSearchDefaultCategory);
  }, [initialSearchDefaultCategory]);

  useEffect(() => {
    setSearchDefaultMinDiscount(initialSearchDefaultMinDiscount);
    setSearchDefaultDiscountInput(String(initialSearchDefaultMinDiscount));
  }, [initialSearchDefaultMinDiscount]);

  useEffect(() => {
    setHistoryRetentionDays(initialHistoryRetentionDays);
    setHistoryRetentionInput(String(initialHistoryRetentionDays));
  }, [initialHistoryRetentionDays]);

  useEffect(() => {
    setCreatorsState(initialCreatorsState);
  }, [initialCreatorsState]);

  const loadDeals = useCallback(
    async (options?: { silent?: boolean }) => {
      const seq = ++fetchSeqRef.current;
      if (!options?.silent) {
        setLoading(true);
      }
      try {
        const res = await api.getAmazonDeals({
          search: search.trim() || undefined,
        });
        if (seq !== fetchSeqRef.current) return;
        const filterVisible = (list: AmazonDeal[]) =>
          list.filter((d) => !hiddenIdsRef.current.has(d.id));
        setDealsByFeed({
          popular: filterVisible(res.popular),
          recent: filterVisible(res.recent),
          daily: filterVisible(res.daily),
        });
        setTodayDate(res.todayDate);
        setLastSyncedAt(res.lastSyncedAt);
        if (typeof res.camelEnabled === "boolean") {
          setCamelEnabled(res.camelEnabled);
        }
        if (res.creatorsState) {
          setCreatorsState(res.creatorsState);
        }
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        if (!options?.silent) {
          notify("error", err instanceof Error ? err.message : "載入 Amazon 優惠清單失敗");
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [search, notify]
  );

  useEffect(() => {
    const delayMs = search.trim() ? 180 : 0;
    if (delayMs === 0) {
      void loadDeals();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadDeals();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [loadDeals, refreshSignal, search]);

  // Reset pagination to page 1 when search, sort, stock filter, or pageSize changes
  useEffect(() => {
    setPages({ popular: 1, recent: 1, daily: 1 });
  }, [search, sortBy, pageSize, hideOutOfStock]);

  const outOfStockCount = useMemo(() => {
    const countList = (list: AmazonDeal[]) => list.filter((d) => d.is_out_of_stock === 1).length;
    return (
      countList(dealsByFeed.popular) +
      countList(dealsByFeed.recent) +
      countList(dealsByFeed.daily)
    );
  }, [dealsByFeed]);

  const sortedDealsByFeed = useMemo(() => {
    const applyFilter = (list: AmazonDeal[]) =>
      hideOutOfStock ? list.filter((d) => d.is_out_of_stock !== 1) : list;
    return {
      popular: sortAmazonDeals(applyFilter(dealsByFeed.popular), sortBy),
      recent: sortAmazonDeals(applyFilter(dealsByFeed.recent), sortBy),
      daily: sortAmazonDeals(applyFilter(dealsByFeed.daily), sortBy),
    };
  }, [dealsByFeed, sortBy, hideOutOfStock]);

  // Auto-refresh every 10 minutes while visible
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadDeals({ silent: true });
      }
    }, 10 * 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [loadDeals]);

  // Immediately hide published deals at 0 ms
  useEffect(() => {
    if (!removedDealNotice || removedDealNotice.seq === prevRemovedSeqRef.current) return;
    prevRemovedSeqRef.current = removedDealNotice.seq;
    if (removedDealNotice.ids.length === 0) return;

    const idSet = new Set(removedDealNotice.ids);
    for (const id of idSet) {
      hiddenIdsRef.current.add(id);
    }
    setDealsByFeed((prev) => ({
      popular: prev.popular.filter((d) => !idSet.has(d.id)),
      recent: prev.recent.filter((d) => !idSet.has(d.id)),
      daily: prev.daily.filter((d) => !idSet.has(d.id)),
    }));
  }, [removedDealNotice]);

  async function handleManualSync() {
    setSyncing(true);
    try {
      const res = await api.syncAmazonDeals();
      if (res.creatorsState) {
        setCreatorsState(res.creatorsState);
      }
      const totalInserted =
        res.feeds.popular.inserted + res.feeds.recent.inserted + res.feeds.daily.inserted;
      const apiNote =
        typeof res.enrichedCount === "number" && res.enrichedCount > 0
          ? ` · API 補齊 ${res.enrichedCount} 筆`
          : "";
      notify(
        "success",
        `已同步 Amazon Deals（新增 ${totalInserted} 項 · 熱門 ${res.feeds.popular.fetched}、即時 ${res.feeds.recent.fetched}、每日 ${res.feeds.daily.fetched}${apiNote}）`
      );
      await loadDeals();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "手動同步 Amazon Deals 失敗");
    } finally {
      setSyncing(false);
    }
  }

  useEffect(() => {
    if (!restoreOpen) return;
    let cancelled = false;
    setLoadingArchived(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.getArchivedAmazonDeals({
          search: archivedSearch.trim() || undefined,
          limit: 40,
        });
        if (!cancelled) setArchivedDeals(res.deals);
      } catch (err) {
        if (!cancelled) {
          notify("error", err instanceof Error ? err.message : "載入可還原 Amazon 優惠失敗");
        }
      } finally {
        if (!cancelled) setLoadingArchived(false);
      }
    }, archivedSearch.trim() ? 180 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [restoreOpen, archivedSearch, notify]);

  async function handleRestoreDeal(id: string, regenerateAfter: boolean) {
    try {
      const res = await api.restoreAmazonDeal(id);
      for (const rid of res.restoredIds) {
        hiddenIdsRef.current.delete(rid);
      }
      setArchivedDeals((prev) => prev.filter((d) => !res.restoredIds.includes(d.id)));
      void loadDeals({ silent: true });
      if (regenerateAfter) {
        setRestoreOpen(false);
        onOpenAmazonEditor(res.deal);
      } else {
        notify("success", "已還原該 Amazon 優惠至清單");
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "還原 Amazon 優惠失敗");
    }
  }

  function openStyleModal() {
    setStyleDraft(initialStyleReference);
    setRulesDraft(initialWritingRules);
    setNewRuleText("");
    setEditingRuleIdx(null);
    setEditingRuleText("");
    setStyleModalOpen(true);
  }

  async function handleToggleCamelEnabled(next: boolean) {
    setCamelEnabled(next);
    setSavingCamelToggle(true);
    try {
      await api.updateSettings({ amazonCamelEnabled: next });
      await onRefreshStatus();
      notify(
        "success",
        next ? "已開啟 CamelCamelCamel 排程同步" : "已暫停 CamelCamelCamel 排程同步"
      );
      if (next) {
        void loadDeals({ silent: true });
      }
    } catch (err) {
      setCamelEnabled(!next);
      notify("error", err instanceof Error ? err.message : "更新 CamelCamelCamel 設定失敗");
    } finally {
      setSavingCamelToggle(false);
    }
  }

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
    try {
      await api.updateSettings({ amazonCreatorsEnabled: next });
      await onRefreshStatus();
      notify("success", next ? "已啟用 Amazon Creators API" : "已停用 Amazon Creators API");
    } catch (err) {
      setCreatorsState(prev);
      notify("error", err instanceof Error ? err.message : "更新 Amazon Creators API 設定失敗");
    }
  }

  const handleCreatorsCardRefresh = useCallback(async () => {
    await onRefreshStatus();
    await loadDeals({ silent: true });
  }, [onRefreshStatus, loadDeals]);

  async function handleChangeSearchDefaultCategory(next: AmazonCaSearchIndex) {
    const prev = searchDefaultCategory;
    setSearchDefaultCategory(next);
    setSavingDefaultCategory(true);
    try {
      await api.updateSettings({ amazonSearchDefaultCategory: next });
      await onRefreshStatus();
      const label =
        AMAZON_CREATORS_SEARCH_CATEGORIES.find((c) => c.value === next)?.label ?? "全部分類";
      notify("success", `已將產品搜尋預設分頁設為「${label}」`);
    } catch (err) {
      setSearchDefaultCategory(prev);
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
    try {
      await api.updateSettings({ amazonSearchDefaultMinDiscount: next });
      await onRefreshStatus();
      const label = next === 0 ? "不限折扣" : `${next}% 以上`;
      notify("success", `已將產品搜尋預設折扣設為「${label}」`);
    } catch (err) {
      setSearchDefaultMinDiscount(prev);
      setSearchDefaultDiscountInput(String(prev));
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
    try {
      await api.updateSettings({ amazonHistoryRetentionDays: next });
      await onRefreshStatus();
      const label = next === 0 ? "永久保留" : `${next} 天`;
      notify("success", `已將發佈記錄保存期限設為「${label}」`);
    } catch (err) {
      setHistoryRetentionDays(prev);
      setHistoryRetentionInput(String(prev));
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

  async function persistAmazonStyleSettings(nextStyle: string, nextRules: string[]) {
    const cleaned = nextRules.map((r) => r.trim()).filter(Boolean).slice(0, 30);
    setSavingStyle(true);
    try {
      await api.updateSettings({
        amazonStyleReference: nextStyle,
        amazonWritingRules: cleaned,
      });
      onStyleSettingsSaved(nextStyle, cleaned);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "自動儲存 Amazon 風格設定失敗");
    } finally {
      setSavingStyle(false);
    }
  }

  function scheduleAmazonStyleSave(nextStyle: string, nextRules: string[], immediate = false) {
    if (styleDebounceRef.current) {
      window.clearTimeout(styleDebounceRef.current);
      styleDebounceRef.current = null;
    }
    if (immediate) {
      void persistAmazonStyleSettings(nextStyle, nextRules);
      return;
    }
    styleDebounceRef.current = window.setTimeout(() => {
      styleDebounceRef.current = null;
      void persistAmazonStyleSettings(nextStyle, nextRules);
    }, 550);
  }

  function closeStyleModal() {
    if (styleDebounceRef.current) {
      window.clearTimeout(styleDebounceRef.current);
      styleDebounceRef.current = null;
      void persistAmazonStyleSettings(styleDraft, rulesDraft);
    }
    if (defaultDiscountDebounceRef.current) {
      commitSearchDefaultDiscountInput(searchDefaultDiscountInput);
    }
    if (historyRetentionDebounceRef.current) {
      commitHistoryRetentionInput(historyRetentionInput);
    }
    setStyleModalOpen(false);
  }

  function handleAddAmazonRule(e: React.FormEvent) {
    e.preventDefault();
    const text = newRuleText.trim();
    if (!text) return;
    const nextRules = [...rulesDraft, text].slice(0, 30);
    setRulesDraft(nextRules);
    setNewRuleText("");
    scheduleAmazonStyleSave(styleDraft, nextRules, true);
    requestAnimationFrame(() => {
      const el = rulesListRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    });
  }

  function handleSaveEditedAmazonRule(index: number) {
    const text = editingRuleText.trim();
    const nextRules = !text
      ? rulesDraft.filter((_, i) => i !== index)
      : rulesDraft.map((r, i) => (i === index ? text : r));
    setRulesDraft(nextRules);
    setEditingRuleIdx(null);
    scheduleAmazonStyleSave(styleDraft, nextRules, true);
  }

  function handleDeleteAmazonRule(index: number) {
    const nextRules = rulesDraft.filter((_, i) => i !== index);
    setRulesDraft(nextRules);
    if (editingRuleIdx === index) {
      setEditingRuleIdx(null);
    } else if (editingRuleIdx !== null && editingRuleIdx > index) {
      setEditingRuleIdx(editingRuleIdx - 1);
    }
    scheduleAmazonStyleSave(styleDraft, nextRules, true);
  }

  async function handleDeleteDeal(deal: AmazonDeal) {
    setDeletingIds((prev) => ({ ...prev, [deal.id]: true }));
    fetchSeqRef.current++;
    hiddenIdsRef.current.add(deal.id);
    try {
      const res = await api.deleteAmazonDeal(deal.id);
      const removedIds = new Set<string>([deal.id, ...(res.deletedIds ?? [])]);
      for (const id of removedIds) {
        hiddenIdsRef.current.add(id);
      }
      setDealsByFeed((prev) => ({
        popular: prev.popular.filter((d) => !removedIds.has(d.id)),
        recent: prev.recent.filter((d) => !removedIds.has(d.id)),
        daily: prev.daily.filter((d) => !removedIds.has(d.id)),
      }));
    } catch (err) {
      hiddenIdsRef.current.delete(deal.id);
      notify("error", err instanceof Error ? err.message : "刪除優惠項目失敗");
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[deal.id];
        return next;
      });
    }
  }

  function renderFeedIcon(key: AmazonDealFeedKey) {
    if (key === "popular") return <Flame className="h-4 w-4 text-amber-600 shrink-0" />;
    if (key === "recent") return <Zap className="h-4 w-4 text-rose-600 shrink-0" />;
    return <CalendarClock className="h-4 w-4 text-indigo-600 shrink-0" />;
  }

  function renderDealListBody(feedKey: AmazonDealFeedKey) {
    const allItems = sortedDealsByFeed[feedKey];
    const total = allItems.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const currentPage = Math.min(pages[feedKey], totalPages);
    const startIdx = (currentPage - 1) * pageSize;
    const pageItems = allItems.slice(startIdx, startIdx + pageSize);
    const pageNumbers = getVisiblePageNumbers(currentPage, totalPages);

    if (loading) {
      return (
        <div className="flex items-center justify-center py-10 text-xs text-slate-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          載入中...
        </div>
      );
    }

    if (total === 0) {
      return (
        <div className="px-4 py-8 text-center text-xs text-slate-400">
          {search.trim() ? "找不到符合搜尋條件的商品" : "今日暫無符合條件的優惠商品"}
        </div>
      );
    }

    return (
      <>
        <div className="min-w-0 divide-y divide-slate-100">
          {pageItems.map((deal) => {
            const isDeleting = Boolean(deletingIds[deal.id]);
            const targetLink = deal.affiliate_url || deal.amazon_url || deal.camel_url;
            const timeText = formatDealTime(deal.pub_date, todayDate, deal.pub_date_vancouver);
            const showThumb = Boolean(deal.image_url) && !brokenThumbs[deal.id];
            const isOutOfStock = deal.is_out_of_stock === 1;

            return (
              <article
                key={deal.id}
                className={`min-w-0 px-3 py-2.5 hover:bg-slate-50/70 ${
                  isOutOfStock ? "opacity-75" : ""
                }`}
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  {showThumb && (
                    <a
                      href={targetLink}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 pt-0.5"
                    >
                      <img
                        src={deal.image_url!}
                        alt={deal.title}
                        loading="lazy"
                        onError={() =>
                          setBrokenThumbs((prev) => ({ ...prev, [deal.id]: true }))
                        }
                        className="h-14 w-14 rounded-xl border border-slate-100 bg-white object-contain p-0.5"
                      />
                    </a>
                  )}

                  <div className="min-w-0 flex-1 space-y-1.5">
                    {/* Price, Discount, Stock & Time Row */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {deal.discount_pct !== null && deal.discount_pct >= 1 && (
                        <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                          -{Math.round(deal.discount_pct)}%
                        </span>
                      )}
                      {deal.deal_badge && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-800">
                          {deal.deal_badge}
                        </span>
                      )}
                      {isOutOfStock && (
                        <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-rose-700">
                          缺貨
                        </span>
                      )}
                      {deal.current_price && (
                        <span className="font-mono text-xs font-bold text-emerald-700">
                          {deal.current_price}
                        </span>
                      )}
                      {deal.original_price && (
                        <span className="font-mono text-[11px] text-slate-400 line-through">
                          {deal.original_price}
                        </span>
                      )}
                      {deal.brand && (
                        <span className="truncate max-w-[110px] text-[10px] text-slate-400">
                          {deal.brand}
                        </span>
                      )}
                      <span
                        className="ml-auto shrink-0 whitespace-nowrap font-mono text-[10px] text-slate-400"
                        title={`發佈時間：${formatVancouverTime(deal.pub_date)}`}
                      >
                        {timeText}
                      </span>
                    </div>

                    {/* Title (Full multi-line wrap) & Action Icon Buttons */}
                    <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <h3 className="min-w-0 w-full sm:flex-1 text-[13px] font-medium leading-snug text-slate-900">
                        <a
                          href={targetLink}
                          target="_blank"
                          rel="noreferrer"
                          className="block w-full whitespace-normal break-words [overflow-wrap:anywhere] hover:text-indigo-700 hover:underline"
                        >
                          {deal.title}
                        </a>
                      </h3>

                      <div className="flex shrink-0 items-center justify-end gap-1.5 sm:gap-1 sm:pt-0.5">
                        <a
                          href={deal.camel_url}
                          target="_blank"
                          rel="noreferrer"
                          title="查看 CamelCamelCamel 歷史價格走勢"
                          aria-label="查看 CamelCamelCamel 價格走勢"
                          className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-700"
                        >
                          <TrendingDown className="h-3.5 w-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={() => onOpenAmazonEditor(deal)}
                          title="以此商品生成 Amazon 帖文"
                          aria-label="以此商品生成 Amazon 帖文"
                          className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => void handleDeleteDeal(deal)}
                          title="刪除此優惠"
                          aria-label="刪除此優惠"
                          className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                        >
                          {isDeleting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        {/* Per-List Pagination Footer (Page size controlled uniformly in top toolbar) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <span>
            共 {total} 項{totalPages > 1 ? ` · 第 ${currentPage}/${totalPages} 頁` : ""}
          </span>

          {totalPages > 1 && (
            <div className="flex max-w-full items-center gap-1 overflow-x-auto">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => handleFeedPageChange(feedKey, Math.max(1, currentPage - 1))}
                title="上一頁"
                aria-label="上一頁"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              {pageNumbers.map((num, idx) =>
                num === "..." ? (
                  <span key={`e-${idx}`} className="px-1 text-slate-400">
                    …
                  </span>
                ) : (
                  <button
                    key={num}
                    type="button"
                    onClick={() => handleFeedPageChange(feedKey, num)}
                    className={`h-7 min-w-7 rounded-lg px-2 text-xs font-medium ${
                      num === currentPage
                        ? "bg-slate-900 text-white"
                        : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {num}
                  </button>
                )
              )}
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => handleFeedPageChange(feedKey, Math.min(totalPages, currentPage + 1))}
                title="下一頁"
                aria-label="下一頁"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </>
    );
  }

  function renderFeedColumn(feedKey: AmazonDealFeedKey, visibleClassName = "flex") {
    const meta = FEED_META[feedKey];
    return (
      <section
        key={feedKey}
        ref={(el) => {
          feedColumnRefs.current[feedKey] = el;
        }}
        className={`min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs ${visibleClassName}`}
      >
        <div
          className={`flex items-center justify-between gap-2 border-b px-3.5 py-2.5 ${meta.headerBg}`}
          title={meta.cadenceHint}
        >
          <div className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold">
            {renderFeedIcon(feedKey)}
            <span>{meta.label}</span>
          </div>
          <span
            className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${meta.badgeClass}`}
          >
            {sortedDealsByFeed[feedKey].length}
          </span>
        </div>

        {renderDealListBody(feedKey)}
      </section>
    );
  }

  return (
    <div className="space-y-3.5">
      {/* Top Mode Bar: Deals List vs Official Amazon.ca Search + Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-xs">
          <button
            type="button"
            onClick={() => setViewMode("deals")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "deals"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <span>優惠清單</span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                camelEnabled ? "bg-emerald-400" : "bg-slate-300"
              }`}
            />
          </button>
          <button
            type="button"
            onClick={() => setViewMode("search")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "search"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            <span>產品搜尋</span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                creatorsState.status === "active"
                  ? "bg-emerald-400"
                  : creatorsState.status === "cooldown"
                    ? "bg-amber-400"
                    : "bg-slate-300"
              }`}
            />
          </button>
          <button
            type="button"
            onClick={() => setViewMode("history")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "history"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <ClipboardList className="h-3.5 w-3.5" />
            <span>發佈記錄</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {viewMode === "deals" && (
            <button
              type="button"
              disabled={syncing || !camelEnabled}
              onClick={() => void handleManualSync()}
              title={
                !camelEnabled
                  ? "CamelCamelCamel 同步已暫停，請先於 Amazon 設定開啟"
                  : lastSyncedAt
                    ? `立即同步全部 3 個 RSS（即時 10 分鐘／熱門 1 小時／每日 6 小時 · 上次：${formatVancouverTime(lastSyncedAt)}）`
                    : "立即同步全部 3 個 CamelCamelCamel RSS"
              }
              aria-label="立即同步 Amazon Deals"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setArchivedSearch("");
              setRestoreOpen(true);
            }}
            title="還原已發佈或已刪除的 Amazon 優惠（重新生成帖文）"
            aria-label="還原已發佈或已刪除的 Amazon 優惠"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50/80 text-amber-700 hover:bg-amber-100"
          >
            <History className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={openStyleModal}
            title="Amazon 分頁設定（資料來源開關、Creators API 與帖文風格）"
            aria-label="Amazon 分頁設定"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => onOpenAmazonEditor(null)}
            title="新增 Amazon 帖文"
            aria-label="新增 Amazon 帖文"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Non-intrusive notice when CamelCamelCamel schedule is paused */}
      {viewMode === "deals" && !camelEnabled && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-700">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <PauseCircle className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            <p className="leading-relaxed">
              <strong>CamelCamelCamel 排程已暫停</strong>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={openStyleModal}
              title="開啟 Amazon 設定"
              aria-label="開啟 Amazon 設定"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 transition hover:bg-slate-100 active:scale-95"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
            {creatorsState.status === "active" && (
              <button
                type="button"
                onClick={() => setViewMode("search")}
                title="前往產品搜尋"
                aria-label="前往產品搜尋"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white transition hover:bg-slate-800 active:scale-95"
              >
                <Search className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Non-intrusive fallback notice when Creators API auto-degraded into cooldown */}
      {viewMode === "deals" && creatorsState.status === "cooldown" && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-900">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700 mt-0.5" />
          <p className="leading-relaxed">
            Amazon Creators API 目前暫停使用（
            {creatorsState.cooldownReason === "ineligible"
              ? "未符使用資格或權限驗證失敗"
              : creatorsState.cooldownReason === "rate_limit"
                ? "觸發速率上限"
                : "連線暫時異常"}
            ）
            {creatorsState.cooldownUntil
              ? `，將於 ${formatVancouverTime(creatorsState.cooldownUntil)} 後自動重試（可於右上角 Amazon 設定手動恢復）`
              : ""}
            。
          </p>
        </div>
      )}

      {viewMode === "search" ? (
        <AmazonOfficialSearchPanel
          creatorsState={creatorsState}
          defaultCategory={searchDefaultCategory}
          defaultMinDiscount={searchDefaultMinDiscount}
          historyRefreshKey={refreshSignal + historyVersion}
          onSelectItemForEditor={(syntheticDeal) => onOpenAmazonEditor(syntheticDeal)}
          onOpenRoundupComposer={onOpenPostComposer}
          onStateChange={setCreatorsState}
          onSwitchToDeals={() => setViewMode("deals")}
          onOpenSettings={openStyleModal}
          notify={notify}
        />
      ) : viewMode === "history" ? (
        <AmazonPublishHistoryPanel
          retentionDays={historyRetentionDays}
          refreshSignal={refreshSignal}
          onHistoryChanged={() => setHistoryVersion((v) => v + 1)}
          notify={notify}
        />
      ) : (
        <>
          {/* Deals Filter Toolbar */}
          <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2 lg:space-y-0 lg:flex lg:items-center lg:gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="篩選今日清單商品名稱、價格或 ASIN..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(outOfStockCount > 0 || hideOutOfStock) && (
                <button
                  type="button"
                  onClick={() => setHideOutOfStock((prev) => !prev)}
                  className={`shrink-0 rounded-xl border px-2.5 py-2 text-xs font-medium transition ${
                    hideOutOfStock
                      ? "border-rose-300 bg-rose-50 text-rose-700"
                      : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {hideOutOfStock ? `已隱藏缺貨 (${outOfStockCount})` : `隱藏缺貨 (${outOfStockCount})`}
                </button>
              )}

              {/* Unified Page Size Selector */}
              <select
                aria-label="每頁顯示數量"
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
              >
                {PAGE_SIZE_OPTIONS.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz} 項 / 頁
                  </option>
                ))}
              </select>

              {/* Sort Selector */}
              <div className="flex min-w-0 flex-1 lg:flex-none items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1.5">
                <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <select
                  aria-label="Amazon 優惠排序方式"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as AmazonSortKey)}
                  className="min-w-0 flex-1 lg:flex-none bg-transparent text-xs text-slate-700 focus:outline-none"
                >
                  <option value="newest">時間：由新至舊</option>
                  <option value="oldest">時間：由舊至新</option>
                  <option value="discount_desc">優惠比率：高至低</option>
                  <option value="price_asc">價格：低至高</option>
                  <option value="price_desc">價格：高至低</option>
                  <option value="name_asc">名稱：A → Z</option>
                  <option value="name_desc">名稱：Z → A</option>
                </select>
              </div>
            </div>
          </div>

          {/* Top Collapsible Section: 熱門商品 (collapsed by default) */}
          <section className="min-w-0 overflow-hidden rounded-2xl border border-amber-200/80 bg-white shadow-xs">
            <button
              type="button"
              onClick={() => setShowPopular((prev) => !prev)}
              title={FEED_META.popular.cadenceHint}
              className="flex w-full items-center justify-between gap-2 bg-amber-50/70 px-3.5 py-2.5 text-left hover:bg-amber-50"
            >
              <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-amber-950">
                <Flame className="h-4 w-4 text-amber-600 shrink-0" />
                <span>熱門商品</span>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-800">
                  {sortedDealsByFeed.popular.length}
                </span>
              </span>
              {showPopular ? (
                <ChevronDown className="h-4 w-4 text-amber-600" />
              ) : (
                <ChevronRight className="h-4 w-4 text-amber-600" />
              )}
            </button>

            {showPopular && (
              <div className="border-t border-amber-100">{renderDealListBody("popular")}</div>
            )}
          </section>

          {/* Mobile 2-Tab Switcher for Recent Drops vs Daily Drops */}
          <div className="grid grid-cols-2 gap-1 rounded-2xl border border-slate-200 bg-white p-1 shadow-xs lg:hidden">
            {(["recent", "daily"] as const).map((key) => {
              const active = mobileDropTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMobileDropTab(key)}
                  className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-xs font-semibold ${
                    active ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  <span>{FEED_META[key].label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                      active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {sortedDealsByFeed[key].length}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Bottom 2-Column Split (Left: 即時降價, Right: 每日降價) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
            {renderFeedColumn("recent", mobileDropTab === "recent" ? "flex" : "hidden lg:flex")}
            {renderFeedColumn("daily", mobileDropTab === "daily" ? "flex" : "hidden lg:flex")}
          </div>
        </>
      )}

      {/* Dedicated Amazon Tab Settings Modal (CamelCamelCamel, Amazon Creators API, Post Style & Rules) */}
      {styleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4">
          <div className="flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 shrink-0 text-amber-600" />
                <h3 className="truncate text-sm sm:text-base font-bold text-slate-900">
                  Amazon 分頁設定
                </h3>
                {savingStyle && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                    <Loader2 className="h-3 w-3 animate-spin" /> 儲存中
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={closeStyleModal}
                title="關閉"
                aria-label="關閉"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain bg-slate-50/50 p-4 sm:p-5 space-y-4">
              {/* Section 1: CamelCamelCamel RSS Schedule Toggle */}
              <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <div className="rounded-lg bg-orange-50 p-1.5 text-orange-600">
                      <Rss className="h-4 w-4" />
                    </div>
                    <h4 className="text-sm font-semibold text-slate-900">
                      CamelCamelCamel 優惠清單（RSS 排程）
                    </h4>
                    {camelEnabled ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                        排程運行中
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                        <PauseCircle className="h-3 w-3" /> 已暫停排程
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={camelEnabled}
                    aria-label="切換 CamelCamelCamel 排程同步"
                    disabled={savingCamelToggle}
                    onClick={() => void handleToggleCamelEnabled(!camelEnabled)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${
                      camelEnabled ? "bg-emerald-600" : "bg-slate-300"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                        camelEnabled ? "translate-x-6" : "translate-x-1"
                      }`}
                    />
                  </button>
                </div>

                {lastSyncedAt && (
                  <div className="flex items-center justify-end text-[11px] text-slate-400">
                    <span>上次同步：{formatVancouverTime(lastSyncedAt)}</span>
                  </div>
                )}
              </section>

              {/* Section 2: Amazon Creators API (moved from global SettingsTab) */}
              <AmazonCreatorsCard
                secrets={secrets}
                creatorsState={creatorsState}
                onToggleEnabled={(enabled) => {
                  void handleToggleCreatorsEnabled(enabled);
                }}
                onRefresh={handleCreatorsCardRefresh}
                notify={notify}
              />

              {/* Section 2.5: Official Search Defaults (Category + Discount) */}
              <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="rounded-lg bg-indigo-50 p-1.5 text-indigo-600">
                      <Search className="h-4 w-4" />
                    </div>
                    <h4 className="text-sm font-semibold text-slate-900">
                      產品搜尋預設設定
                    </h4>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                      <span>預設分頁</span>
                      <select
                        aria-label="產品搜尋預設分頁"
                        disabled={savingDefaultCategory}
                        value={searchDefaultCategory}
                        onChange={(e) =>
                          void handleChangeSearchDefaultCategory(
                            e.target.value as AmazonCaSearchIndex
                          )
                        }
                        className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
                      >
                        {AMAZON_CREATORS_SEARCH_CATEGORIES.map((cat) => (
                          <option key={cat.value} value={cat.value}>
                            {cat.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                      <span>預設折扣</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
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
                        className="w-16 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-right text-base sm:text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
                      />
                      <span className="font-medium text-slate-600">%</span>
                      <span className="text-[11px] text-slate-400">（0 = 不限）</span>
                    </div>
                  </div>
                </div>
              </section>

              {/* Section 2.75: Publish History Retention */}
              <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="rounded-lg bg-emerald-50 p-1.5 text-emerald-600">
                      <ClipboardList className="h-4 w-4" />
                    </div>
                    <h4 className="text-sm font-semibold text-slate-900">
                      發佈記錄保存期限
                    </h4>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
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
                      className="w-20 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-right text-base sm:text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
                    />
                    <span className="text-xs font-medium text-slate-600">天</span>
                    <span className="text-[11px] text-slate-400">（0 = 永久）</span>
                  </div>
                </div>
              </section>

              {/* Section 2.85: Auto-Generate Post When Opening Amazon Editor */}
              <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="rounded-lg bg-violet-50 p-1.5 text-violet-600">
                      <Sparkles className="h-4 w-4" />
                    </div>
                    <h4 className="text-sm font-semibold text-slate-900">
                      開啟編輯器時自動生成帖文
                    </h4>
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
                      notify(
                        "success",
                        next
                          ? "已開啟：從商品清單進入編輯器時會自動生成帖文"
                          : "已關閉：進入編輯器後需手動點擊 ✨ 生成帖文"
                      );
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

              {/* Section 3: Amazon Post Style Reference & Writing Rules */}
              <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
                <h4 className="text-sm font-semibold text-slate-900">Amazon 帖文風格設定</h4>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                  {/* Left: Amazon Style Reference Textarea */}
                  <div className="min-w-0 space-y-2 lg:col-span-6">
                    <label className="block text-xs font-semibold text-slate-800">
                      帖文風格參考
                    </label>
                    <textarea
                      rows={9}
                      value={styleDraft}
                      onChange={(e) => {
                        const next = e.target.value;
                        setStyleDraft(next);
                        scheduleAmazonStyleSave(next, rulesDraft, false);
                      }}
                      onBlur={() => scheduleAmazonStyleSave(styleDraft, rulesDraft, true)}
                      placeholder="貼上希望 Gemini 模仿的 Amazon 帖文範例、排版格式或語氣要求..."
                      className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base sm:text-sm leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                  </div>

                  {/* Right: Dedicated Amazon Writing Rules List */}
                  <div className="min-w-0 space-y-2 lg:col-span-6">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-semibold text-slate-800">
                        Amazon 帖文生成風格清單 ({rulesDraft.length})
                      </label>
                    </div>

                    <form onSubmit={handleAddAmazonRule} className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={newRuleText}
                        onChange={(e) => setNewRuleText(e.target.value)}
                        placeholder="新增 Amazon 風格規則（例：標題保留品牌英文）..."
                        className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={!newRuleText.trim()}
                        title="新增規則"
                        aria-label="新增規則"
                        className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </form>

                    <div
                      ref={rulesListRef}
                      className="max-h-60 divide-y divide-slate-100 overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-slate-200 bg-white"
                    >
                      {rulesDraft.length === 0 ? (
                        <div className="py-6 text-center text-[11px] text-slate-400">
                          尚未加入 Amazon 專屬風格規則
                        </div>
                      ) : (
                        rulesDraft.map((rule, idx) => {
                          const isEditing = editingRuleIdx === idx;
                          return (
                            <div
                              key={idx}
                              className="flex items-start justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50/70"
                            >
                              {isEditing ? (
                                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                  <input
                                    type="text"
                                    autoFocus
                                    value={editingRuleText}
                                    onChange={(e) => setEditingRuleText(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        handleSaveEditedAmazonRule(idx);
                                      } else if (e.key === "Escape") {
                                        setEditingRuleIdx(null);
                                      }
                                    }}
                                    className="min-w-0 flex-1 rounded-lg border border-slate-400 px-2 py-1 text-base sm:text-xs focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleSaveEditedAmazonRule(idx)}
                                    title="確定"
                                    aria-label="確定"
                                    className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white"
                                  >
                                    <Check className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingRuleIdx(null)}
                                    title="取消"
                                    aria-label="取消"
                                    className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-md border border-slate-300 text-slate-600"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <span className="min-w-0 flex-1 leading-relaxed text-slate-800 break-words [overflow-wrap:anywhere]">
                                    {rule}
                                  </span>
                                  <div className="flex shrink-0 items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingRuleIdx(idx);
                                        setEditingRuleText(rule);
                                      }}
                                      title="編輯規則"
                                      aria-label="編輯規則"
                                      className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                                    >
                                      <Edit3 className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteAmazonRule(idx)}
                                      title="刪除規則"
                                      aria-label="刪除規則"
                                      className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600"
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
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      <RestoreArchivedModal
        open={restoreOpen}
        title="還原今日 Amazon 優惠（已發佈／已刪除）"
        emptyText="今日沒有已發佈或已刪除的 Amazon 優惠"
        loading={loadingArchived}
        search={archivedSearch}
        onSearchChange={setArchivedSearch}
        onClose={() => setRestoreOpen(false)}
        items={archivedDeals.map((d) => ({
          id: d.id,
          title: d.title,
          subtitle: [d.current_price, d.original_price ? `原價 ${d.original_price}` : null, d.asin]
            .filter(Boolean)
            .join(" · "),
          sourceLabel: FEED_META[d.feed_key]?.label ?? "Amazon",
          status: d.status === "published" ? "published" : "deleted",
          timestamp: d.deleted_at || d.pub_date,
          url: d.amazon_url || d.camel_url,
        }))}
        onRestoreOnly={(id) => handleRestoreDeal(id, false)}
        onRestoreAndRegenerate={(id) => handleRestoreDeal(id, true)}
      />
    </div>
  );
});
