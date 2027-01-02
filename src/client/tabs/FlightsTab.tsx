import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CalendarDays,
  Check,
  Clock,
  Compass,
  ExternalLink,
  Flame,
  Gauge,
  KeyRound,
  Layers,
  Loader2,
  Plane,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  TrendingDown,
  X,
} from "lucide-react";
import {
  FLIGHT_EXPLORE_REGION_PRESETS,
  FLIGHT_ORIGIN_PRESETS,
  FLIGHT_POPULAR_DESTINATIONS,
  type FlightCachedExploreBundle,
  type FlightCalendarEntry,
  type FlightExploreDestination,
  type FlightExploreDuration,
  type FlightOffer,
  type FlightOriginAirport,
  type FlightPostDraftItem,
  type FlightPriceInsights,
  type FlightQuotaStatus,
  type FlightSearchMode,
  type FlightStopsFilter,
  type FlightTravelClass,
  type FlightTripType,
  type PostComposeDraft,
} from "../../shared/types";
import { api } from "../api";

interface FlightsTabProps {
  isActive: boolean;
  defaultOrigin: FlightOriginAirport;
  refreshSignal: number;
  onOpenFlightEditor: (item: FlightPostDraftItem) => void;
  onOpenPostComposer: (draft: PostComposeDraft | null) => void;
  onOpenSettings: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

function addDaysIso(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDurationCompact(minutes: number | null | undefined): string | null {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h <= 0) return `${m}m`;
  if (m <= 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function formatAgeLabel(iso: string | null): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "剛剛更新";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分鐘前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小時前`;
  return `${Math.floor(hrs / 24)} 天前`;
}

function destinationCityName(code: string): string {
  const found = FLIGHT_POPULAR_DESTINATIONS.find((d) => d.code === code.toUpperCase());
  return found ? `${found.city} (${found.code})` : code.toUpperCase();
}

const TRAVEL_CLASS_LABELS: Record<FlightTravelClass, string> = {
  1: "經濟艙",
  2: "豪華經濟艙",
  3: "商務艙",
  4: "頭等艙",
};

const STOPS_LABELS: Record<FlightStopsFilter, string> = {
  0: "不限轉機",
  1: "僅看直飛",
  2: "最多 1 轉",
  3: "最多 2 轉",
};

const DURATION_LABELS: Record<FlightExploreDuration, string> = {
  1: "週末",
  2: "約 1 週",
  3: "約 2 週",
};

const WARMUP_LABELS: Record<string, string> = {
  off: "手動（0次/日）",
  round_trip: "每日來回（1次/日）",
  both: "來回＋單程（2次/日）",
};

export const FlightsTab = memo(function FlightsTab({
  isActive,
  defaultOrigin,
  refreshSignal,
  onOpenFlightEditor,
  onOpenPostComposer,
  onOpenSettings,
  notify,
}: FlightsTabProps) {
  const [mode, setMode] = useState<FlightSearchMode>("explore");
  const [origin, setOrigin] = useState<string>(defaultOrigin || "YVR");
  const [destination, setDestination] = useState<string>("TYO");

  // Explore params
  const [exploreTripType, setExploreTripType] = useState<FlightTripType>("round_trip");
  const [exploreRegion, setExploreRegion] = useState<string>("global");
  const [exploreMonth, setExploreMonth] = useState<number>(0);
  const [exploreDuration, setExploreDuration] = useState<FlightExploreDuration>(2);

  // Calendar params (指定時段間來回 / 單程)
  const [calendarTripType, setCalendarTripType] = useState<FlightTripType>("round_trip");
  const [dateRangeStart, setDateRangeStart] = useState<string>(() => addDaysIso(14));
  const [dateRangeEnd, setDateRangeEnd] = useState<string>(() => addDaysIso(74));
  const [roundTripDays, setRoundTripDays] = useState<number>(7);

  // Exact date params (指定日期單程 / 來回)
  const [outboundDate, setOutboundDate] = useState<string>(() => addDaysIso(21));
  const [returnDate, setReturnDate] = useState<string>(() => addDaysIso(28));

  // Shared filters
  const [stops, setStops] = useState<FlightStopsFilter>(0);
  const [travelClass, setTravelClass] = useState<FlightTravelClass>(1);
  const [maxPriceInput, setMaxPriceInput] = useState<string>("");

  // Client-side result filters (0 API calls)
  const [keywordFilter, setKeywordFilter] = useState<string>("");
  const [onlyNonstopLocal, setOnlyNonstopLocal] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<"price_asc" | "duration_asc" | "date_asc">("price_asc");

  // Data state
  const [quota, setQuota] = useState<FlightQuotaStatus | null>(null);
  const [quotaRefreshing, setQuotaRefreshing] = useState<boolean>(false);
  const [initialLoading, setInitialLoading] = useState<boolean>(true);
  const [searching, setSearching] = useState<boolean>(false);

  const [cachedBundle, setCachedBundle] = useState<FlightCachedExploreBundle | null>(null);
  const [exploreItems, setExploreItems] = useState<FlightExploreDestination[]>([]);
  const [offers, setOffers] = useState<FlightOffer[]>([]);
  const [calendarEntries, setCalendarEntries] = useState<FlightCalendarEntry[]>([]);
  const [priceInsights, setPriceInsights] = useState<FlightPriceInsights | null>(null);
  const [resultMeta, setResultMeta] = useState<{
    provider: string | null;
    cached: boolean;
    stale?: boolean;
    fetchedAt: string | null;
    googleFlightsUrl: string | null;
    warning?: string | null;
    error?: string | null;
  } | null>(null);

  // Multi-select roundup state
  const [selectedRoundupMap, setSelectedRoundupMap] = useState<
    Record<string, FlightPostDraftItem>
  >({});
  const [generatingRoundup, setGeneratingRoundup] = useState<boolean>(false);

  const mountedRef = useRef(false);

  useEffect(() => {
    setOrigin(defaultOrigin || "YVR");
  }, [defaultOrigin]);

  const loadCachedAndQuota = useCallback(
    async (originCode: string) => {
      try {
        const bundle = await api.getFlightCachedExplore(originCode);
        setCachedBundle(bundle);
        setQuota(bundle.quota);
        const preferred =
          exploreTripType === "one_way" ? bundle.oneWay : bundle.roundTrip;
        if (preferred.items.length > 0) {
          setExploreItems(preferred.items);
          setResultMeta({
            provider: "serpapi",
            cached: true,
            stale: preferred.stale,
            fetchedAt: preferred.fetchedAt,
            googleFlightsUrl: preferred.googleFlightsUrl,
          });
        }
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "載入航班快取與額度失敗");
      } finally {
        setInitialLoading(false);
      }
    },
    [exploreTripType, notify]
  );

  useEffect(() => {
    if (!isActive) return;
    if (!mountedRef.current || refreshSignal > 0) {
      mountedRef.current = true;
      void loadCachedAndQuota(origin);
    }
  }, [isActive, refreshSignal, origin, loadCachedAndQuota]);

  // When switching round_trip / one_way inside default Global Explore, show cached list instantaneously (0 API calls)
  useEffect(() => {
    if (mode !== "explore" || !cachedBundle) return;
    if (exploreRegion !== "global" || exploreMonth !== 0 || exploreDuration !== 2 || stops !== 0 || travelClass !== 1 || maxPriceInput.trim()) {
      return;
    }
    const target = exploreTripType === "one_way" ? cachedBundle.oneWay : cachedBundle.roundTrip;
    if (target.items.length > 0) {
      setExploreItems(target.items);
      setResultMeta({
        provider: "serpapi",
        cached: true,
        stale: target.stale,
        fetchedAt: target.fetchedAt,
        googleFlightsUrl: target.googleFlightsUrl,
      });
    }
  }, [
    mode,
    cachedBundle,
    exploreTripType,
    exploreRegion,
    exploreMonth,
    exploreDuration,
    stops,
    travelClass,
    maxPriceInput,
  ]);

  const handleRefreshQuota = useCallback(async () => {
    setQuotaRefreshing(true);
    try {
      const res = await api.getFlightQuota({ force: true });
      setQuota(res.quota);
      notify("success", "已同步最新 SerpApi 免費額度（不消耗查詢次數）");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "額度同步失敗");
    } finally {
      setQuotaRefreshing(false);
    }
  }, [notify]);

  const executeSearch = useCallback(
    async (options?: {
      force?: boolean;
      overrideMode?: FlightSearchMode;
      overrideOrigin?: string;
      overrideDest?: string;
      overrideOutbound?: string;
      overrideReturn?: string;
    }) => {
      const targetMode = options?.overrideMode ?? mode;
      const targetOrigin = (options?.overrideOrigin ?? origin).trim().toUpperCase() || "YVR";
      const targetDest = (options?.overrideDest ?? destination).trim().toUpperCase();
      const targetOut = options?.overrideOutbound ?? outboundDate;
      const targetRet = options?.overrideReturn ?? returnDate;
      const parsedMaxPrice = Number(maxPriceInput.replace(/[^0-9]/g, ""));
      const regionObj = FLIGHT_EXPLORE_REGION_PRESETS.find((r) => r.id === exploreRegion);

      setSearching(true);
      try {
        const res = await api.searchFlights({
          mode: targetMode,
          origin: targetOrigin,
          destination: targetMode === "explore" ? undefined : targetDest,
          tripType:
            targetMode === "explore"
              ? exploreTripType
              : targetMode === "calendar"
                ? calendarTripType
                : targetMode === "one_way"
                  ? "one_way"
                  : "round_trip",
          outboundDate:
            targetMode === "one_way" || targetMode === "round_trip" ? targetOut : undefined,
          returnDate: targetMode === "round_trip" ? targetRet : undefined,
          dateRangeStart: targetMode === "calendar" ? dateRangeStart : undefined,
          dateRangeEnd: targetMode === "calendar" ? dateRangeEnd : undefined,
          roundTripDays: targetMode === "calendar" ? roundTripDays : undefined,
          month: targetMode === "explore" ? exploreMonth : undefined,
          travelDuration: targetMode === "explore" ? exploreDuration : undefined,
          arrivalAreaId: targetMode === "explore" ? regionObj?.kgmid ?? null : null,
          stops,
          travelClass,
          maxPrice: Number.isFinite(parsedMaxPrice) && parsedMaxPrice > 0 ? parsedMaxPrice : null,
          force: Boolean(options?.force),
        });

        setQuota(res.quota);
        setResultMeta({
          provider: res.provider,
          cached: res.cached,
          stale: res.stale,
          fetchedAt: res.fetchedAt,
          googleFlightsUrl: res.googleFlightsUrl,
          warning: res.warning,
          error: res.error,
        });

        if (!res.ok) {
          notify("error", res.error || "查詢航班失敗");
          return;
        }

        if (targetMode === "explore") {
          setExploreItems(res.exploreItems ?? []);
          setPriceInsights(null);
        } else if (targetMode === "calendar") {
          setCalendarEntries(res.calendarEntries ?? []);
          setPriceInsights(null);
        } else {
          setOffers(res.offers ?? []);
          setPriceInsights(res.priceInsights ?? null);
        }

        if (res.warning) {
          notify("info", res.warning);
        } else if (res.cached) {
          notify("info", "已從快取載入結果（0 次額度消耗）");
        } else {
          const count =
            targetMode === "explore"
              ? res.exploreItems?.length ?? 0
              : targetMode === "calendar"
                ? res.calendarEntries?.length ?? 0
                : res.offers?.length ?? 0;
          notify("success", `即時查詢完成，共取得 ${count} 筆航班價格`);
        }
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "航班查詢逾時或失敗");
      } finally {
        setSearching(false);
      }
    },
    [
      mode,
      origin,
      destination,
      outboundDate,
      returnDate,
      maxPriceInput,
      exploreRegion,
      exploreTripType,
      calendarTripType,
      dateRangeStart,
      dateRangeEnd,
      roundTripDays,
      exploreMonth,
      exploreDuration,
      stops,
      travelClass,
      notify,
    ]
  );

  // Convert any card into unified FlightPostDraftItem
  const toDraftFromExplore = useCallback((d: FlightExploreDestination): FlightPostDraftItem => {
    return {
      id: d.id,
      mode: "explore",
      originCode: d.originCode,
      destinationCode: d.destinationCode,
      destinationLabel: d.destinationCode
        ? `${d.cityName} (${d.destinationCode})`
        : d.cityName,
      country: d.country,
      tripType: d.tripType,
      outboundDate: d.startDate,
      returnDate: d.endDate,
      price: d.price,
      currency: d.currency,
      airline: d.airline,
      stops: d.stops,
      durationMinutes: d.flightDurationMinutes,
      travelClass: TRAVEL_CLASS_LABELS[travelClass],
      priceInsights: null,
      thumbnail: d.thumbnail,
      googleFlightsUrl: d.googleFlightsUrl,
    };
  }, [travelClass]);

  const toDraftFromOffer = useCallback(
    (o: FlightOffer): FlightPostDraftItem => ({
      id: o.id,
      mode: o.tripType === "one_way" ? "one_way" : "round_trip",
      originCode: o.originCode,
      destinationCode: o.destinationCode,
      destinationLabel: destinationCityName(o.destinationCode),
      country: null,
      tripType: o.tripType,
      outboundDate: o.outboundDate,
      returnDate: o.returnDate,
      price: o.price,
      currency: o.currency,
      airline: o.airlines.join(" / ") || null,
      stops: o.stops,
      durationMinutes: o.totalDurationMinutes,
      travelClass: o.travelClass || TRAVEL_CLASS_LABELS[travelClass],
      priceInsights,
      thumbnail: null,
      googleFlightsUrl: o.googleFlightsUrl,
      extraDetails: o.extensions.length > 0 ? o.extensions.slice(0, 3).join(" · ") : null,
    }),
    [priceInsights, travelClass]
  );

  const toDraftFromCalendar = useCallback(
    (c: FlightCalendarEntry): FlightPostDraftItem => ({
      id: c.id,
      mode: "calendar",
      originCode: c.originCode,
      destinationCode: c.destinationCode,
      destinationLabel: destinationCityName(c.destinationCode),
      country: null,
      tripType: c.tripType,
      outboundDate: c.outboundDate,
      returnDate: c.returnDate,
      price: c.price,
      currency: c.currency,
      airline: null,
      stops: stops === 1 ? 0 : null,
      durationMinutes: null,
      travelClass: TRAVEL_CLASS_LABELS[travelClass],
      priceInsights: null,
      thumbnail: null,
      googleFlightsUrl: c.googleFlightsUrl,
      extraDetails: c.isLowPrice ? "Google Flights 月曆標註為該區間最低價時段" : null,
    }),
    [stops, travelClass]
  );

  const toggleRoundupItem = useCallback((draftItem: FlightPostDraftItem) => {
    setSelectedRoundupMap((prev) => {
      const next = { ...prev };
      if (next[draftItem.id]) {
        delete next[draftItem.id];
      } else {
        if (Object.keys(next).length >= 8) {
          return prev;
        }
        next[draftItem.id] = draftItem;
      }
      return next;
    });
  }, []);

  const selectedRoundupList = useMemo(
    () => Object.values(selectedRoundupMap),
    [selectedRoundupMap]
  );

  const handleGenerateRoundup = useCallback(async () => {
    if (selectedRoundupList.length < 2) {
      notify("info", "請先勾選至少 2 筆優惠航線");
      return;
    }
    setGeneratingRoundup(true);
    try {
      const res = await api.generateFlightRoundup({ items: selectedRoundupList });
      onOpenPostComposer(res.draft);
      setSelectedRoundupMap({});
      notify("success", `已透過 ${res.model} 生成 ${selectedRoundupList.length} 條航線合輯草稿`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "生成機票合輯失敗");
    } finally {
      setGeneratingRoundup(false);
    }
  }, [selectedRoundupList, notify, onOpenPostComposer]);

  const handleInspectCalendarDate = useCallback(
    (entry: FlightCalendarEntry) => {
      const nextMode: FlightSearchMode =
        entry.tripType === "one_way" ? "one_way" : "round_trip";
      setMode(nextMode);
      setOrigin(entry.originCode);
      setDestination(entry.destinationCode);
      setOutboundDate(entry.outboundDate);
      if (entry.returnDate) setReturnDate(entry.returnDate);
      void executeSearch({
        overrideMode: nextMode,
        overrideOrigin: entry.originCode,
        overrideDest: entry.destinationCode,
        overrideOutbound: entry.outboundDate,
        overrideReturn: entry.returnDate ?? undefined,
      });
    },
    [executeSearch]
  );

  // Filtered & sorted views (pure client-side, 0 API calls)
  const filteredExplore = useMemo(() => {
    const q = keywordFilter.trim().toLowerCase();
    const list = exploreItems.filter((it) => {
      if (onlyNonstopLocal && it.stops !== 0) return false;
      if (q) {
        const hay = [it.cityName, it.country ?? "", it.destinationCode ?? "", it.airline ?? ""]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === "duration_asc") {
        return (a.flightDurationMinutes ?? 99999) - (b.flightDurationMinutes ?? 99999);
      }
      if (sortBy === "date_asc") {
        return (a.startDate ?? "9999").localeCompare(b.startDate ?? "9999");
      }
      return a.price - b.price;
    });
  }, [exploreItems, keywordFilter, onlyNonstopLocal, sortBy]);

  const filteredOffers = useMemo(() => {
    const q = keywordFilter.trim().toLowerCase();
    const list = offers.filter((o) => {
      if (onlyNonstopLocal && o.stops !== 0) return false;
      if (q) {
        const hay = [
          o.originCode,
          o.destinationCode,
          o.airlines.join(" "),
          o.extensions.join(" "),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === "duration_asc") {
        return (a.totalDurationMinutes ?? 99999) - (b.totalDurationMinutes ?? 99999);
      }
      return a.price - b.price;
    });
  }, [offers, keywordFilter, onlyNonstopLocal, sortBy]);

  const filteredCalendar = useMemo(() => {
    const list = [...calendarEntries];
    if (sortBy === "price_asc") {
      list.sort((a, b) => a.price - b.price);
    } else {
      list.sort((a, b) => a.outboundDate.localeCompare(b.outboundDate));
    }
    return list;
  }, [calendarEntries, sortBy]);

  const serp = quota?.serpapi;
  const hd = quota?.hasdata;
  const serpPctRemaining =
    serp && serp.monthlyLimit > 0
      ? Math.max(0, Math.min(100, Math.round((serp.remainingThisMonth / serp.monthlyLimit) * 100)))
      : 0;
  const serpBarTone =
    !serp?.configured
      ? "bg-slate-300"
      : serpPctRemaining > 40
        ? "bg-emerald-500"
        : serpPctRemaining > 15
          ? "bg-amber-500"
          : "bg-rose-500";

  return (
    <div className="space-y-4">
      {/* 1. Quota Dashboard Card (額度儀表板) */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
              <Gauge className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-slate-900">
                  航班即時查詢額度儀表板
                </h2>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    serp?.configured
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-amber-50 text-amber-700"
                  }`}
                >
                  {serp?.configured
                    ? `SerpApi ${serp.planName || "Free Plan"} 已連線`
                    : "尚未設定 SerpApi 金鑰"}
                </span>
                {hd?.configured && (
                  <span className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                    HasData 備援 +{hd.remainingSearchesEstimated} 次
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                免費方案每月 {serp?.monthlyLimit ?? 250} 次（均攤最多{" "}
                <strong className="text-slate-700">{serp?.dailyMaxAverage ?? 8} 次/日</strong>
                ）· 相同條件 D1 快取 {quota?.combined.cacheTtlMinutes ?? 120} 分鐘內 0 消耗
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={quotaRefreshing || !serp?.configured}
              onClick={() => void handleRefreshQuota()}
              title="免費同步 SerpApi 帳戶最新剩餘次數（不扣搜尋額度）"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 active:scale-95 disabled:opacity-45"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${quotaRefreshing ? "animate-spin" : ""}`} />
              <span>同步額度</span>
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              title="開啟航班與 API 金鑰設定"
              aria-label="開啟航班與 API 金鑰設定"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 active:scale-95"
            >
              <Settings className="h-4 w-4" />
            </button>
          </div>
        </div>

        {serp?.configured ? (
          <div className="mt-3.5 space-y-3">
            {/* Progress bar */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700">
                  SerpApi 本月剩餘{" "}
                  <span className="font-mono text-sm font-bold text-slate-950">
                    {serp.remainingThisMonth}
                  </span>{" "}
                  / {serp.monthlyLimit} 次
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  剩餘 {serpPctRemaining}%
                  {serp.renewalDate ? ` · ${serp.renewalDate} 重置` : ""}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${serpBarTone}`}
                  style={{ width: `${serpPctRemaining}%` }}
                />
              </div>
            </div>

            {/* 4 compact KPI tiles */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2">
                <div className="text-[11px] text-slate-500">今日已查詢</div>
                <div className="mt-0.5 font-mono text-base font-bold text-slate-900">
                  {serp.usedToday}{" "}
                  <span className="text-[11px] font-normal text-slate-400">次</span>
                </div>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2">
                <div className="text-[11px] text-slate-500">
                  剩餘 {serp.daysLeftInCycle} 天安全配額
                </div>
                <div className="mt-0.5 font-mono text-base font-bold text-sky-700">
                  {serp.dailySafeRemaining}{" "}
                  <span className="text-[11px] font-normal text-slate-500">次 / 日</span>
                </div>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2">
                <div className="text-[11px] text-slate-500">扣除預熱每日可手動</div>
                <div className="mt-0.5 font-mono text-base font-bold text-emerald-700">
                  {quota?.combined.manualDailySafeBudget ?? 0}{" "}
                  <span className="text-[11px] font-normal text-slate-500">次 / 日</span>
                </div>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50/80 px-3 py-2">
                <div className="text-[11px] text-slate-500">每日預熱 / 有效快取</div>
                <div className="mt-0.5 truncate text-xs font-semibold text-slate-800">
                  {WARMUP_LABELS[quota?.combined.warmupMode ?? "round_trip"]} ·{" "}
                  <span className="font-mono text-slate-600">
                    {quota?.combined.activeCacheCount ?? 0} 筆快取
                  </span>
                </div>
              </div>
            </div>

            {serp.accountError && (
              <div className="flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>同步 SerpApi 帳戶狀態失敗（先顯示本地紀錄）：{serp.accountError}</span>
              </div>
            )}
          </div>
        ) : (
          !initialLoading && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/80 p-3">
              <div className="flex items-start gap-2.5 text-xs text-amber-900">
                <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <div className="space-y-0.5">
                  <div className="font-semibold">
                    請先設定免費 SerpApi API Key 即可啟用 Google Flights 即時查價
                  </div>
                  <div className="text-amber-800/90">
                    前往 serpapi.com 免費註冊（免信用卡，每月 250 次免費查詢），再點擊右側前往「設定 → 航班」貼上金鑰即可自動加密保存並驗證。
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-slate-800"
              >
                <Settings className="h-3.5 w-3.5" />
                <span>前往設定金鑰</span>
              </button>
            </div>
          )
        )}
      </section>

      {/* 2. Search Mode Selector & Control Panel */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs space-y-3.5">
        {/* 4 Mode Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="航班搜尋模式"
            className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1"
          >
            {(
              [
                {
                  id: "explore",
                  label: "全域探索（不限日期）",
                  icon: <Compass className="h-3.5 w-3.5" />,
                },
                {
                  id: "calendar",
                  label: "指定時段低價月曆",
                  icon: <CalendarDays className="h-3.5 w-3.5" />,
                },
                {
                  id: "one_way",
                  label: "指定日期單程",
                  icon: <Plane className="h-3.5 w-3.5" />,
                },
                {
                  id: "round_trip",
                  label: "指定日期來回",
                  icon: <ArrowLeftRight className="h-3.5 w-3.5" />,
                },
              ] as const
            ).map((tab) => {
              const active = mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setMode(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "bg-slate-900 text-white shadow-2xs"
                      : "text-slate-600 hover:bg-white hover:text-slate-900"
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Search trigger buttons */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={searching}
              onClick={() => void executeSearch({ force: false })}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-[0.98] disabled:opacity-50"
            >
              {searching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5" />
              )}
              <span>{searching ? "即時查詢中..." : "即時查詢"}</span>
            </button>
            <button
              type="button"
              disabled={searching}
              onClick={() => void executeSearch({ force: true })}
              title="略過 D1 快取強制重新向 Google Flights 取得最新票價（消耗 1 次額度）"
              aria-label="強制即時重抓"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 active:scale-95 disabled:opacity-45"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${searching ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Mode-Specific Form Controls */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
          {/* Origin */}
          <div className="lg:col-span-2">
            <label className="mb-1 block text-[11px] font-semibold text-slate-600">出發機場</label>
            <select
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs font-semibold text-slate-800 focus:border-slate-900 focus:outline-none"
            >
              {FLIGHT_ORIGIN_PRESETS.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          {mode === "explore" ? (
            <>
              <div className="lg:col-span-2">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">行程類型</label>
                <div className="grid grid-cols-2 rounded-xl border border-slate-300 bg-slate-50 p-0.5">
                  <button
                    type="button"
                    onClick={() => setExploreTripType("round_trip")}
                    className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                      exploreTripType === "round_trip"
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    來回
                  </button>
                  <button
                    type="button"
                    onClick={() => setExploreTripType("one_way")}
                    className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                      exploreTripType === "one_way"
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    單程
                  </button>
                </div>
              </div>

              <div className="lg:col-span-2">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">探索地區</label>
                <select
                  value={exploreRegion}
                  onChange={(e) => setExploreRegion(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                >
                  {FLIGHT_EXPLORE_REGION_PRESETS.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-2">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">出發月份</label>
                <select
                  value={exploreMonth}
                  onChange={(e) => setExploreMonth(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                >
                  <option value={0}>不限（未來 6 個月）</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => (
                    <option key={m} value={m}>
                      {m} 月
                    </option>
                  ))}
                </select>
              </div>

              {exploreTripType === "round_trip" && (
                <div className="lg:col-span-2">
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">停留長度</label>
                  <select
                    value={exploreDuration}
                    onChange={(e) =>
                      setExploreDuration(Number(e.target.value) as FlightExploreDuration)
                    }
                    className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  >
                    {([1, 2, 3] as const).map((d) => (
                      <option key={d} value={d}>
                        {DURATION_LABELS[d]}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </>
          ) : (
            <>
              {/* Destination Airport Input */}
              <div className="lg:col-span-2">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  目的地代碼 (IATA)
                </label>
                <input
                  type="text"
                  value={destination}
                  onChange={(e) => setDestination(e.target.value.toUpperCase())}
                  placeholder="例：TYO, TPE, HKG"
                  maxLength={12}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs font-semibold uppercase text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {mode === "calendar" ? (
                <>
                  <div className="lg:col-span-2">
                    <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                      區間開始日
                    </label>
                    <input
                      type="date"
                      value={dateRangeStart}
                      onChange={(e) => setDateRangeStart(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div className="lg:col-span-2">
                    <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                      區間結束日
                    </label>
                    <input
                      type="date"
                      value={dateRangeEnd}
                      onChange={(e) => setDateRangeEnd(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div className="lg:col-span-2">
                    <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                      類型 / 停留天數
                    </label>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={calendarTripType}
                        onChange={(e) => setCalendarTripType(e.target.value as FlightTripType)}
                        className="w-20 rounded-xl border border-slate-300 bg-white px-2 py-2 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                      >
                        <option value="round_trip">來回</option>
                        <option value="one_way">單程</option>
                      </select>
                      {calendarTripType === "round_trip" && (
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={roundTripDays}
                          onChange={(e) =>
                            setRoundTripDays(Math.max(1, Math.min(30, Number(e.target.value) || 7)))
                          }
                          title="來回停留天數"
                          className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                        />
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="lg:col-span-2">
                    <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                      出發日期
                    </label>
                    <input
                      type="date"
                      value={outboundDate}
                      onChange={(e) => setOutboundDate(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  {mode === "round_trip" && (
                    <div className="lg:col-span-2">
                      <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                        回程日期
                      </label>
                      <input
                        type="date"
                        value={returnDate}
                        onChange={(e) => setReturnDate(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {/* Stops + Class + Max Price */}
          <div className="lg:col-span-2">
            <label className="mb-1 block text-[11px] font-semibold text-slate-600">
              轉機 / 艙等
            </label>
            <div className="flex items-center gap-1.5">
              <select
                value={stops}
                onChange={(e) => setStops(Number(e.target.value) as FlightStopsFilter)}
                className="w-1/2 rounded-xl border border-slate-300 bg-white px-2 py-2 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
              >
                {([0, 1, 2, 3] as const).map((s) => (
                  <option key={s} value={s}>
                    {STOPS_LABELS[s]}
                  </option>
                ))}
              </select>
              <select
                value={travelClass}
                onChange={(e) => setTravelClass(Number(e.target.value) as FlightTravelClass)}
                className="w-1/2 rounded-xl border border-slate-300 bg-white px-2 py-2 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
              >
                {([1, 2, 3, 4] as const).map((c) => (
                  <option key={c} value={c}>
                    {TRAVEL_CLASS_LABELS[c]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {mode !== "calendar" && (
            <div className="lg:col-span-2">
              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                預算上限 (CAD)
              </label>
              <input
                type="number"
                min={50}
                step={50}
                value={maxPriceInput}
                onChange={(e) => setMaxPriceInput(e.target.value)}
                placeholder="不限"
                className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
              />
            </div>
          )}
        </div>

        {/* Popular YVR destination quick chips (shown for calendar / one_way / round_trip) */}
        {mode !== "explore" && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-[11px] font-medium text-slate-400">熱門航點：</span>
            {FLIGHT_POPULAR_DESTINATIONS.map((d) => {
              const selected = destination.toUpperCase() === d.code;
              return (
                <button
                  key={d.code}
                  type="button"
                  onClick={() => setDestination(d.code)}
                  className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium transition ${
                    selected
                      ? "border-sky-600 bg-sky-600 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 hover:bg-white hover:text-slate-900"
                  }`}
                >
                  {d.city} {d.code}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Result Toolbar + Price Insights + Multi-Select Roundup Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200/90 bg-white px-3.5 py-2.5 shadow-xs">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {mode !== "calendar" && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={keywordFilter}
                onChange={(e) => setKeywordFilter(e.target.value)}
                placeholder="篩選城市、機場或航空..."
                className="w-44 sm:w-52 rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-7 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:bg-white focus:outline-none"
              />
              {keywordFilter && (
                <button
                  type="button"
                  onClick={() => setKeywordFilter("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          {mode !== "calendar" && (
            <button
              type="button"
              onClick={() => setOnlyNonstopLocal((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                onlyNonstopLocal
                  ? "border-sky-600 bg-sky-50 text-sky-700"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              <Plane className="h-3.5 w-3.5" />
              <span>只看直飛</span>
            </button>
          )}

          <select
            value={sortBy}
            onChange={(e) =>
              setSortBy(e.target.value as "price_asc" | "duration_asc" | "date_asc")
            }
            className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-slate-900 focus:outline-none"
          >
            <option value="price_asc">價格：低至高</option>
            {mode !== "calendar" && <option value="duration_asc">飛行時間：短至長</option>}
            {(mode === "explore" || mode === "calendar") && (
              <option value="date_asc">出發日期：近至遠</option>
            )}
          </select>

          {resultMeta?.fetchedAt && (
            <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-[11px] text-slate-600">
              <Clock className="h-3 w-3" />
              {resultMeta.cached ? "快取" : "即時"} · {formatAgeLabel(resultMeta.fetchedAt)}
              {resultMeta.provider === "hasdata" ? " (HasData)" : ""}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {selectedRoundupList.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => setSelectedRoundupMap({})}
                className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                清除 ({selectedRoundupList.length})
              </button>
              <button
                type="button"
                disabled={selectedRoundupList.length < 2 || generatingRoundup}
                onClick={() => void handleGenerateRoundup()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:from-sky-700 hover:to-indigo-700 disabled:opacity-50"
              >
                {generatingRoundup ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Layers className="h-3.5 w-3.5" />
                )}
                <span>生成 {selectedRoundupList.length} 筆合輯</span>
              </button>
            </>
          )}
          {resultMeta?.googleFlightsUrl && (
            <a
              href={resultMeta.googleFlightsUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <span>Google Flights</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      </div>

      {/* Price Insights Banner (for one_way & round_trip) */}
      {priceInsights && (mode === "one_way" || mode === "round_trip") && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-2.5 text-xs ${
            priceInsights.priceLevel === "low"
              ? "border-emerald-200 bg-emerald-50/80 text-emerald-900"
              : priceInsights.priceLevel === "high"
                ? "border-rose-200 bg-rose-50/80 text-rose-900"
                : "border-sky-200 bg-sky-50/80 text-sky-900"
          }`}
        >
          <div className="flex items-center gap-2 font-semibold">
            <TrendingDown className="h-4 w-4 shrink-0" />
            <span>
              Google Flights 價格分析：
              {priceInsights.priceLevel === "low"
                ? "目前屬於低於平常價格（推薦入手！）"
                : priceInsights.priceLevel === "high"
                  ? "目前高於平常價格"
                  : "目前接近平常價格區間"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
            {priceInsights.lowestPrice !== null && (
              <span>
                當日最低 <strong>CAD ${priceInsights.lowestPrice.toLocaleString("en-CA")}</strong>
              </span>
            )}
            {priceInsights.typicalPriceRange && (
              <span>
                平常均價 CAD ${priceInsights.typicalPriceRange[0].toLocaleString("en-CA")} – $
                {priceInsights.typicalPriceRange[1].toLocaleString("en-CA")}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 4. Results Grid / List */}
      {searching ? (
        <div className="flex flex-col items-center justify-center gap-2.5 rounded-2xl border border-slate-200 bg-white py-14 text-slate-500">
          <Loader2 className="h-7 w-7 animate-spin text-sky-600" />
          <div className="text-sm font-semibold text-slate-700">
            正在向 Google Flights 取得即時含稅票價...
          </div>
          <div className="text-xs text-slate-400">
            深度掃描所有航空公司與廉航報價約需 3–10 秒
          </div>
        </div>
      ) : mode === "explore" ? (
        filteredExplore.length === 0 ? (
          <EmptyFlightState
            title={
              exploreItems.length > 0
                ? "沒有符合篩選條件的目的地"
                : "尚無全域探索快取資料"
            }
            description={
              exploreItems.length > 0
                ? "請調整關鍵字或取消「只看直飛」條件。"
                : "點擊右上「即時查詢」即可掃描溫哥華出發未來 6 個月全球最低價（消耗 1 次 SerpApi 額度並自動快取）。"
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filteredExplore.map((dest) => {
              const draft = toDraftFromExplore(dest);
              const checked = Boolean(selectedRoundupMap[dest.id]);
              const dur = formatDurationCompact(dest.flightDurationMinutes);
              return (
                <div
                  key={dest.id}
                  className={`group flex flex-col overflow-hidden rounded-2xl border bg-white shadow-2xs transition hover:shadow-sm ${
                    checked ? "border-sky-500 ring-1 ring-sky-200" : "border-slate-200/90"
                  }`}
                >
                  <div className="flex gap-3 p-3">
                    {dest.thumbnail ? (
                      <img
                        src={dest.thumbnail}
                        alt={dest.cityName}
                        loading="lazy"
                        className="h-20 w-20 shrink-0 rounded-xl object-cover bg-slate-100"
                      />
                    ) : (
                      <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-500">
                        <Plane className="h-6 w-6" />
                      </div>
                    )}

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-bold text-slate-900">
                            {dest.cityName}
                            {dest.destinationCode && (
                              <span className="ml-1 font-mono text-xs font-semibold text-sky-600">
                                {dest.destinationCode}
                              </span>
                            )}
                          </div>
                          {dest.country && (
                            <div className="truncate text-[11px] text-slate-500">
                              {dest.originCode} → {dest.country}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => toggleRoundupItem(draft)}
                          title={checked ? "取消加入合輯" : "勾選加入優惠機票合輯"}
                          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border transition ${
                            checked
                              ? "border-sky-600 bg-sky-600 text-white"
                              : "border-slate-200 bg-white text-transparent hover:border-slate-400"
                          }`}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-baseline gap-1.5">
                        <span className="font-mono text-base font-extrabold text-emerald-700">
                          CAD ${dest.price.toLocaleString("en-CA")}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                          {dest.tripType === "one_way" ? "單程" : "來回"}
                        </span>
                        {dest.stops === 0 && (
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                            直飛
                          </span>
                        )}
                        {dest.stops !== null && dest.stops > 0 && (
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                            {dest.stops} 轉
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                        {dest.startDate && (
                          <span className="font-mono">
                            {dest.startDate}
                            {dest.endDate ? ` ~ ${dest.endDate}` : ""}
                          </span>
                        )}
                        {dest.airline && <span className="truncate">· {dest.airline}</span>}
                        {dur && <span>· {dur}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="mt-auto flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-3 py-2">
                    <a
                      href={dest.googleFlightsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900"
                    >
                      <span>核實票價</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                    <div className="flex items-center gap-1.5">
                      {dest.destinationCode && (
                        <button
                          type="button"
                          onClick={() => {
                            setMode("calendar");
                            setDestination(dest.destinationCode!);
                            setCalendarTripType(dest.tripType);
                            notify(
                              "info",
                              `已切換至 ${dest.destinationCode} 低價月曆，點擊「即時查詢」即可查看每日票價`
                            );
                          }}
                          className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
                        >
                          看月曆
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenFlightEditor(draft)}
                        className="inline-flex items-center gap-1 rounded-lg bg-gradient-to-r from-sky-600 to-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white shadow-2xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95"
                      >
                        <Sparkles className="h-3 w-3" />
                        <span>生成</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : mode === "calendar" ? (
        filteredCalendar.length === 0 ? (
          <EmptyFlightState
            title="尚無低價月曆結果"
            description="選擇目的地與日期區間後點擊「即時查詢」（僅耗 1 次 SerpApi 額度，即可列出整個區間內每一天的即時最低價）。"
          />
        ) : (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            {filteredCalendar.map((entry) => {
              const draft = toDraftFromCalendar(entry);
              const checked = Boolean(selectedRoundupMap[entry.id]);
              return (
                <div
                  key={entry.id}
                  className={`flex flex-col justify-between rounded-2xl border p-3 transition ${
                    entry.isLowPrice
                      ? "border-emerald-300 bg-emerald-50/40"
                      : "border-slate-200 bg-white"
                  } ${checked ? "ring-2 ring-sky-400" : ""}`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="font-mono text-xs font-bold text-slate-900">
                        {entry.outboundDate}
                        {entry.returnDate && (
                          <div className="text-[11px] font-medium text-slate-500">
                            回程 {entry.returnDate}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleRoundupItem(draft)}
                        title="勾選加入合輯"
                        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                          checked
                            ? "border-sky-600 bg-sky-600 text-white"
                            : "border-slate-200 bg-white text-transparent hover:border-slate-400"
                        }`}
                      >
                        <Check className="h-3 w-3" />
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-base font-extrabold text-emerald-700">
                        CAD ${entry.price.toLocaleString("en-CA")}
                      </span>
                      {entry.isLowPrice && (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          <Flame className="h-2.5 w-2.5" />
                          低價
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-1.5 border-t border-slate-200/70 pt-2">
                    <button
                      type="button"
                      onClick={() => handleInspectCalendarDate(entry)}
                      title="呼叫即時航班 API 查看該日詳細航班與航空（耗 1 次額度）"
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      查詳情
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenFlightEditor(draft)}
                      className="inline-flex items-center gap-1 rounded-lg bg-gradient-to-r from-sky-600 to-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:from-sky-700 hover:to-indigo-700"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>生成</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : filteredOffers.length === 0 ? (
        <EmptyFlightState
          title={
            offers.length > 0 ? "沒有符合篩選條件的航班" : "尚無即時航班查詢結果"
          }
          description={
            offers.length > 0
              ? "請調整關鍵字或取消「只看直飛」條件。"
              : `設定出發機場（${origin}）、目的地與日期後點擊「即時查詢」，即可取得 Google Flights 即時報價與歷史均價對比。`
          }
        />
      ) : (
        <div className="space-y-2.5">
          {filteredOffers.map((offer) => {
            const draft = toDraftFromOffer(offer);
            const checked = Boolean(selectedRoundupMap[offer.id]);
            const dur = formatDurationCompact(offer.totalDurationMinutes);
            return (
              <div
                key={offer.id}
                className={`flex flex-col gap-3 rounded-2xl border bg-white p-3.5 shadow-2xs transition sm:flex-row sm:items-center sm:justify-between ${
                  checked ? "border-sky-500 ring-1 ring-sky-200" : "border-slate-200/90"
                }`}
              >
                <div className="flex min-w-0 items-start gap-3">
                  <button
                    type="button"
                    onClick={() => toggleRoundupItem(draft)}
                    title="勾選加入優惠機票合輯"
                    className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                      checked
                        ? "border-sky-600 bg-sky-600 text-white"
                        : "border-slate-300 bg-white text-transparent hover:border-slate-500"
                    }`}
                  >
                    <Check className="h-3 w-3" />
                  </button>

                  {offer.airlineLogo && (
                    <img
                      src={offer.airlineLogo}
                      alt={offer.airlines[0] || "Airline"}
                      className="h-8 w-8 shrink-0 rounded-lg border border-slate-100 bg-white object-contain p-0.5"
                    />
                  )}

                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-sm font-bold text-slate-900">
                        {offer.originCode} → {offer.destinationCode}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                        {offer.tripType === "one_way" ? "單程" : "來回"}
                      </span>
                      {offer.isBestFlight && (
                        <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                          Google 最佳推薦
                        </span>
                      )}
                      {offer.stops === 0 ? (
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                          直飛
                        </span>
                      ) : (
                        <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                          轉機 {offer.stops} 次
                          {offer.layovers.length > 0
                            ? ` (${offer.layovers.map((l) => l.id).filter(Boolean).join("/")})`
                            : ""}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-600">
                      <span className="font-medium text-slate-800">
                        {offer.airlines.join(" · ") || "多間航空"}
                      </span>
                      <span className="font-mono text-[11px]">
                        {offer.outboundDate}
                        {offer.returnDate ? ` ~ ${offer.returnDate}` : ""}
                      </span>
                      {dur && <span className="text-[11px] text-slate-500">飛行 {dur}</span>}
                      {offer.departureTime && offer.arrivalTime && (
                        <span className="font-mono text-[11px] text-slate-400">
                          {offer.departureTime.slice(-5)} → {offer.arrivalTime.slice(-5)}
                        </span>
                      )}
                    </div>

                    {offer.extensions.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {offer.extensions.slice(0, 3).map((ext, i) => (
                          <span
                            key={i}
                            className="rounded-md bg-slate-50 px-1.5 py-0.5 text-[10px] text-slate-500"
                          >
                            {ext}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-100 pt-2.5 sm:border-t-0 sm:pt-0">
                  <div className="text-left sm:text-right">
                    <div className="font-mono text-lg font-extrabold text-emerald-700">
                      CAD ${offer.price.toLocaleString("en-CA")}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {offer.travelClass || TRAVEL_CLASS_LABELS[travelClass]}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <a
                      href={offer.googleFlightsUrl}
                      target="_blank"
                      rel="noreferrer"
                      title="開啟 Google Flights 查看訂票選項"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => onOpenFlightEditor(draft)}
                      className="inline-flex items-center gap-1 rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>生成</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

function EmptyFlightState({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-300 bg-white/80 px-4 py-12 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-50 text-sky-600">
        <Plane className="h-5 w-5" />
      </div>
      <div className="text-sm font-bold text-slate-800">{title}</div>
      <p className="max-w-md text-xs leading-relaxed text-slate-500">{description}</p>
    </div>
  );
}
