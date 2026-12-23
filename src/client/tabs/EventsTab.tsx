import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  CalendarCheck,
  CalendarDays,
  CalendarRange,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  Globe,
  History,
  Info,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  EVENT_SOURCE_IDS,
  type Channel,
  type DataSource,
  type FeedItem,
  type PostComposeDraft,
} from "../../shared/types";
import { api } from "../api";
import { RestoreArchivedModal } from "../components/RestoreArchivedModal";
import { formatVancouverTime } from "../utils";

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"] as const;
const MAX_VISIBLE_BAR_LANES = 4;
const EVENT_PAGE_SIZE_OPTIONS = [10, 20] as const;

type EventSortKey = "date_asc" | "date_desc" | "end_asc" | "name_asc" | "name_desc" | "source";

function getVisiblePageNumbers(current: number, total: number): Array<number | "..."> {
  if (total <= 5) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: Array<number | "..."> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("...");
  for (let i = start; i <= end; i++) pages.push(i);
  if (end < total - 1) pages.push("...");
  pages.push(total);
  return pages;
}

interface SourceBadgeStyle {
  bar: string;
  badge: string;
  dot: string;
}

const SOURCE_STYLE_MAP: Record<string, SourceBadgeStyle> = {
  src_destination_vancouver: {
    bar: "bg-indigo-100 text-indigo-900 border-indigo-200/80 hover:bg-indigo-200/80",
    badge: "bg-indigo-50 text-indigo-700 border-indigo-200/70",
    dot: "bg-indigo-500",
  },
  src_604now_events: {
    bar: "bg-violet-100 text-violet-900 border-violet-200/80 hover:bg-violet-200/80",
    badge: "bg-violet-50 text-violet-700 border-violet-200/70",
    dot: "bg-violet-500",
  },
  src_vancity_events: {
    bar: "bg-emerald-100 text-emerald-900 border-emerald-200/80 hover:bg-emerald-200/80",
    badge: "bg-emerald-50 text-emerald-700 border-emerald-200/70",
    dot: "bg-emerald-500",
  },
  src_active_vancouver_events: {
    bar: "bg-amber-100 text-amber-900 border-amber-200/80 hover:bg-amber-200/80",
    badge: "bg-amber-50 text-amber-700 border-amber-200/70",
    dot: "bg-amber-500",
  },
};

const DEFAULT_SOURCE_STYLE: SourceBadgeStyle = {
  bar: "bg-slate-100 text-slate-800 border-slate-200 hover:bg-slate-200/80",
  badge: "bg-slate-100 text-slate-700 border-slate-200",
  dot: "bg-slate-400",
};

function getSourceStyle(sourceId: string): SourceBadgeStyle {
  return SOURCE_STYLE_MAP[sourceId] ?? DEFAULT_SOURCE_STYLE;
}

function getVancouverTodayDateStr(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Vancouver",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function shiftMonthStr(monthStr: string, delta: number): string {
  const [y, m] = monthStr.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1, 12, 0, 0));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatMonthHeading(monthStr: string): string {
  const [y, m] = monthStr.split("-").map(Number);
  return `${y} 年 ${m} 月`;
}

function formatSelectedDateHeading(dateStr: string): string {
  const [, m, d] = dateStr.split("-").map(Number);
  const [y] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const weekday = WEEKDAY_LABELS[dt.getUTCDay()];
  return `${m} 月 ${d} 日（${weekday}）`;
}

function formatOrangeDateLabel(item: FeedItem): string | null {
  if (item.price_text) {
    const cleaned = item.price_text
      .replace(/📅\s*/g, "")
      .replace(/^免費(?:\s*·\s*)?/, "")
      .trim();
    if (cleaned) return cleaned;
  }
  const s = (item.event_start_date ?? "").slice(0, 10);
  const e = (item.event_end_date ?? s).slice(0, 10);
  if (!s) return null;
  if (!e || e === s) return s;
  return `${s} 至 ${e}`;
}

interface ParsedEventDetailData {
  dateText: string | null;
  timeText: string | null;
  locationText: string | null;
  extraText: string;
  officialWebsite: string | null;
  detailsEnriched: boolean;
}

function buildEventDetailData(item: FeedItem): ParsedEventDetailData {
  let meta: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(item.metadata_json || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      meta = parsed as Record<string, unknown>;
    }
  } catch {
    meta = {};
  }

  let officialWebsite: string | null = null;
  if (typeof meta.officialWebsite === "string" && /^https?:\/\//i.test(meta.officialWebsite)) {
    officialWebsite = meta.officialWebsite.trim();
  }

  const lines = (item.summary ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let dateFromSummary: string | null = null;
  let timeFromSummary: string | null = null;
  let locationFromSummary: string | null = null;
  const extraLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith("活動日期：")) {
      const rawVal = line.slice("活動日期：".length).trim();
      const inlineTimeMatch = rawVal.match(/[（(]([^）)]*(?:am|pm|\d{1,2}:\d{2}|全天)[^）)]*)[）)]/i);
      if (inlineTimeMatch?.[1] && !timeFromSummary) {
        timeFromSummary = inlineTimeMatch[1].trim();
      }
      const cleanDate = rawVal
        .replace(/\s*[（(][^）)]*(?:am|pm|\d{1,2}:\d{2}|全天)[^）)]*[）)]\s*/gi, "")
        .trim();
      if (cleanDate && !dateFromSummary) {
        dateFromSummary = cleanDate;
      }
      continue;
    }
    if (line.startsWith("時間：")) {
      const val = line.slice("時間：".length).trim();
      if (val && !timeFromSummary) timeFromSummary = val;
      continue;
    }
    if (line.startsWith("地點：")) {
      const val = line.slice("地點：".length).trim();
      if (val && !locationFromSummary) locationFromSummary = val;
      continue;
    }
    if (/^來源：Vancity\.me/i.test(line)) {
      continue;
    }
    extraLines.push(line);
  }

  const start = (item.event_start_date ?? "").slice(0, 10);
  const end = (item.event_end_date ?? start).slice(0, 10);
  const dateFromFields = start ? (end && end !== start ? `${start} 至 ${end}` : start) : null;
  const dateText = dateFromFields || dateFromSummary || formatOrangeDateLabel(item);

  const metaTime = typeof meta.timeText === "string" ? meta.timeText.trim() : "";
  const timeText = timeFromSummary || metaTime || null;

  const metaVenue = typeof meta.venue === "string" ? meta.venue.trim() : "";
  const metaAddress = typeof meta.address === "string" ? meta.address.trim() : "";
  const metaCity = typeof meta.city === "string" ? meta.city.trim() : "";
  let metaLoc = "";
  if (metaVenue) {
    const sub = metaAddress || metaCity;
    metaLoc =
      sub && !metaVenue.toLowerCase().includes(sub.toLowerCase())
        ? `${metaVenue}（${sub}）`
        : metaVenue;
  } else {
    metaLoc = metaAddress || metaCity;
  }
  const locationText = locationFromSummary || metaLoc || null;

  const isVancityEvent =
    item.source_id === "src_vancity_events" ||
    /^https?:\/\/(?:www\.)?vancity\.me\/events\//i.test(item.url);

  return {
    dateText,
    timeText,
    locationText,
    extraText: extraLines.join("\n"),
    officialWebsite,
    detailsEnriched: isVancityEvent
      ? Boolean(meta.vancityApiEnriched)
      : Boolean(meta.detailsEnriched),
  };
}

interface CalendarCell {
  dateStr: string;
  dayNum: number;
  inCurrentMonth: boolean;
}

function buildMonthWeeks(monthStr: string): CalendarCell[][] {
  const [year, month] = monthStr.split("-").map(Number);
  const firstDayOfWeek = new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month, 0, 12, 0, 0)).getUTCDate();
  const daysInPrevMonth = new Date(Date.UTC(year, month - 1, 0, 12, 0, 0)).getUTCDate();

  const prevMonthStr = shiftMonthStr(monthStr, -1);
  const nextMonthStr = shiftMonthStr(monthStr, 1);

  const cells: CalendarCell[] = [];

  for (let i = firstDayOfWeek - 1; i >= 0; i--) {
    const dayNum = daysInPrevMonth - i;
    cells.push({
      dateStr: `${prevMonthStr}-${String(dayNum).padStart(2, "0")}`,
      dayNum,
      inCurrentMonth: false,
    });
  }

  for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
    cells.push({
      dateStr: `${monthStr}-${String(dayNum).padStart(2, "0")}`,
      dayNum,
      inCurrentMonth: true,
    });
  }

  const totalCells = cells.length <= 35 ? 35 : 42;
  let nextDay = 1;
  while (cells.length < totalCells) {
    cells.push({
      dateStr: `${nextMonthStr}-${String(nextDay).padStart(2, "0")}`,
      dayNum: nextDay,
      inCurrentMonth: false,
    });
    nextDay++;
  }

  const weeks: CalendarCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }
  return weeks;
}

interface WeekBarSegment {
  event: FeedItem;
  startCol: number; // 0..6
  span: number; // 1..7
  lane: number; // 0..N
  continuesLeft: boolean;
  continuesRight: boolean;
  selectDateStr: string;
}

interface WeekLayout {
  week: CalendarCell[];
  visibleBars: WeekBarSegment[];
  laneCount: number;
  overflowByCol: number[];
}

function buildWeekLayouts(
  weeks: CalendarCell[][],
  activeEvents: FeedItem[],
  todayDate: string
): WeekLayout[] {
  return weeks.map((week) => {
    const weekStart = week[0].dateStr;
    const weekEnd = week[6].dateStr;

    // Collect events active on today or future overlapping this week row
    const rawSegments: Array<{
      event: FeedItem;
      startCol: number;
      endCol: number;
      span: number;
      continuesLeft: boolean;
      continuesRight: boolean;
      selectDateStr: string;
    }> = [];

    for (const ev of activeEvents) {
      const evStart = (ev.event_start_date || "").slice(0, 10);
      const evEnd = (ev.event_end_date || evStart).slice(0, 10);
      if (!evStart || !evEnd || evEnd < todayDate) continue;

      // Never draw bars on past days (< todayDate); ongoing events start visibly from todayDate
      const visStart = evStart < todayDate ? todayDate : evStart;
      const visEnd = evEnd;
      if (visStart > weekEnd || visEnd < weekStart) continue;

      const segStart = visStart > weekStart ? visStart : weekStart;
      const segEnd = visEnd < weekEnd ? visEnd : weekEnd;

      const startCol = week.findIndex((c) => c.dateStr === segStart);
      const endCol = week.findIndex((c) => c.dateStr === segEnd);
      if (startCol < 0 || endCol < startCol) continue;

      // Skip if every column in this segment lies outside the current month
      const hasCurrentMonthDay = week.slice(startCol, endCol + 1).some((c) => c.inCurrentMonth);
      if (!hasCurrentMonthDay) continue;

      rawSegments.push({
        event: ev,
        startCol,
        endCol,
        span: endCol - startCol + 1,
        continuesLeft: visStart < weekStart,
        continuesRight: visEnd > weekEnd,
        selectDateStr: week[startCol].inCurrentMonth
          ? week[startCol].dateStr
          : (week.slice(startCol, endCol + 1).find((c) => c.inCurrentMonth)?.dateStr ??
            week[startCol].dateStr),
      });
    }

    // Multi-day spanning events pack cleanly into the top horizontal lanes first
    rawSegments.sort(
      (a, b) =>
        b.span - a.span ||
        a.startCol - b.startCol ||
        a.event.title.localeCompare(b.event.title)
    );

    const laneMasks: number[] = [];
    const overflowByCol = [0, 0, 0, 0, 0, 0, 0];
    const visibleBars: WeekBarSegment[] = [];

    for (const seg of rawSegments) {
      let segMask = 0;
      for (let c = seg.startCol; c <= seg.endCol; c++) {
        segMask |= 1 << c;
      }

      let assignedLane = -1;
      for (let l = 0; l < laneMasks.length; l++) {
        if ((laneMasks[l] & segMask) === 0) {
          assignedLane = l;
          laneMasks[l] |= segMask;
          break;
        }
      }
      if (assignedLane === -1) {
        assignedLane = laneMasks.length;
        laneMasks.push(segMask);
      }

      if (assignedLane < MAX_VISIBLE_BAR_LANES) {
        visibleBars.push({
          event: seg.event,
          startCol: seg.startCol,
          span: seg.span,
          lane: assignedLane,
          continuesLeft: seg.continuesLeft,
          continuesRight: seg.continuesRight,
          selectDateStr: seg.selectDateStr,
        });
      } else {
        for (let c = seg.startCol; c <= seg.endCol; c++) {
          overflowByCol[c]++;
        }
      }
    }

    const laneCount = Math.min(MAX_VISIBLE_BAR_LANES, laneMasks.length);
    return { week, visibleBars, laneCount, overflowByCol };
  });
}

function findEventChannelId(channels: Channel[]): string | null {
  if (channels.length === 0) return null;
  const matched = channels.find((c) => /活動|生活|event|lifestyle/i.test(`${c.name} ${c.slug}`));
  return matched?.id ?? channels[0]?.id ?? null;
}

interface EventsTabProps {
  channels: Channel[];
  sources: DataSource[];
  initialStyleReference: string;
  initialWritingRules: string[];
  refreshSignal: number;
  removedFeedNotice?: { seq: number; ids: string[] };
  onOpenPostComposer: (draft: PostComposeDraft | null) => void;
  onStyleSettingsSaved: (nextStyle: string, nextRules: string[]) => void;
  onDataMutated: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const EventsTab = memo(function EventsTab({
  channels,
  sources,
  initialStyleReference,
  initialWritingRules,
  refreshSignal,
  removedFeedNotice,
  onOpenPostComposer,
  onStyleSettingsSaved,
  onDataMutated,
  notify,
}: EventsTabProps) {
  const initialToday = useMemo(() => getVancouverTodayDateStr(), []);
  const initialTomorrow = useMemo(() => shiftDateStr(initialToday, 1), [initialToday]);
  const [todayDate, setTodayDate] = useState(initialToday);
  const [currentMonth, setCurrentMonth] = useState(() => initialTomorrow.slice(0, 7));
  const [selectedDate, setSelectedDate] = useState(initialTomorrow);
  const [listScope, setListScope] = useState<"day" | "month">("day");
  const [sortBy, setSortBy] = useState<EventSortKey>("date_asc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [showOngoing, setShowOngoing] = useState(false);
  const [highlightedEventId, setHighlightedEventId] = useState<string | null>(null);
  const [expandedSummaryIds, setExpandedSummaryIds] = useState<Record<string, boolean>>({});

  const [events, setEvents] = useState<FeedItem[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const [sourceId, setSourceId] = useState("");
  const [search, setSearch] = useState("");
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const [enrichingIds, setEnrichingIds] = useState<Record<string, boolean>>({});

  // Dedicated Event Style Reference & Writing Rules Settings Modal
  const [styleModalOpen, setStyleModalOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [archivedEvents, setArchivedEvents] = useState<FeedItem[]>([]);
  const [loadingArchived, setLoadingArchived] = useState(false);
  const [archivedSearch, setArchivedSearch] = useState("");
  const [styleDraft, setStyleDraft] = useState(initialStyleReference);
  const [rulesDraft, setRulesDraft] = useState<string[]>(initialWritingRules);
  const [newRuleText, setNewRuleText] = useState("");
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [editingRuleText, setEditingRuleText] = useState("");
  const [savingStyle, setSavingStyle] = useState(false);

  const fetchSeqRef = useRef(0);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const enrichAttemptedRef = useRef<Set<string>>(new Set());
  const prevRemovedSeqRef = useRef<number>(removedFeedNotice?.seq ?? 0);
  const userSelectedDateRef = useRef(false);
  const rulesListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setStyleDraft(initialStyleReference);
  }, [initialStyleReference]);

  useEffect(() => {
    setRulesDraft(initialWritingRules);
  }, [initialWritingRules]);

  const tomorrowDate = useMemo(() => shiftDateStr(todayDate, 1), [todayDate]);

  const eventSources = useMemo(
    () => sources.filter((src) => (EVENT_SOURCE_IDS as readonly string[]).includes(src.id)),
    [sources]
  );

  const loadEvents = useCallback(
    async (options?: { silent?: boolean }) => {
      const seq = ++fetchSeqRef.current;
      if (!options?.silent) {
        setLoading(true);
      }
      try {
        const res = await api.getEvents({
          month: currentMonth,
          sourceId: sourceId || undefined,
          search: search.trim() || undefined,
        });
        if (seq !== fetchSeqRef.current) return;
        setTodayDate(res.todayDate);
        if (!userSelectedDateRef.current) {
          const serverTomorrow = shiftDateStr(res.todayDate, 1);
          setSelectedDate((prev) => (prev === serverTomorrow ? prev : serverTomorrow));
          const serverTomorrowMonth = serverTomorrow.slice(0, 7);
          setCurrentMonth((prev) => (prev === serverTomorrowMonth ? prev : serverTomorrowMonth));
        }
        setLastSyncedAt(res.lastSyncedAt);
        setEvents(res.events.filter((ev) => !hiddenIdsRef.current.has(ev.id)));
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        notify("error", err instanceof Error ? err.message : "載入活動資料失敗");
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [currentMonth, sourceId, search, notify]
  );

  useEffect(() => {
    const delayMs = search.trim() ? 180 : 0;
    if (delayMs === 0) {
      void loadEvents();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadEvents();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [loadEvents, refreshSignal, search]);

  // Immediately hide events after successful publish at 0 ms
  useEffect(() => {
    if (!removedFeedNotice || removedFeedNotice.seq === prevRemovedSeqRef.current) return;
    prevRemovedSeqRef.current = removedFeedNotice.seq;
    if (removedFeedNotice.ids.length === 0) return;

    const idSet = new Set(removedFeedNotice.ids);
    for (const id of idSet) {
      hiddenIdsRef.current.add(id);
    }
    setEvents((prev) =>
      prev.filter(
        (ev) => !idSet.has(ev.id) && !(ev.merged_ids?.some((mid) => idSet.has(mid)))
      )
    );
  }, [removedFeedNotice]);

  // Strictly retain only today, ongoing, and future events (never display ended events)
  const activeEvents = useMemo(
    () =>
      events.filter((ev) => {
        const start = (ev.event_start_date || "").slice(0, 10);
        const end = (ev.event_end_date || start).slice(0, 10);
        return Boolean(end && end >= todayDate);
      }),
    [events, todayDate]
  );

  const weeks = useMemo(() => buildMonthWeeks(currentMonth), [currentMonth]);
  const weekLayouts = useMemo(
    () => buildWeekLayouts(weeks, activeEvents, todayDate),
    [weeks, activeEvents, todayDate]
  );

  const selectedDayEvents = useMemo(() => {
    if (selectedDate < todayDate) return [];
    return activeEvents.filter((ev) => {
      const start = (ev.event_start_date || "").slice(0, 10);
      const end = (ev.event_end_date || start).slice(0, 10);
      return Boolean(start && end && start <= selectedDate && selectedDate <= end);
    });
  }, [activeEvents, selectedDate, todayDate]);

  const displayedEvents = useMemo(() => {
    const base = [...(listScope === "month" ? activeEvents : selectedDayEvents)];
    base.sort((a, b) => {
      if (highlightedEventId && listScope === "day") {
        if (a.id === highlightedEventId) return -1;
        if (b.id === highlightedEventId) return 1;
      }
      const aStart = (a.event_start_date || "").slice(0, 10);
      const aEnd = (a.event_end_date || aStart).slice(0, 10);
      const bStart = (b.event_start_date || "").slice(0, 10);
      const bEnd = (b.event_end_date || bStart).slice(0, 10);

      switch (sortBy) {
        case "date_desc": {
          const cmp = bStart.localeCompare(aStart);
          if (cmp !== 0) return cmp;
          return bEnd.localeCompare(aEnd) || a.title.localeCompare(b.title);
        }
        case "end_asc": {
          const cmp = aEnd.localeCompare(bEnd);
          if (cmp !== 0) return cmp;
          return aStart.localeCompare(bStart) || a.title.localeCompare(b.title);
        }
        case "name_asc":
          return a.title.localeCompare(b.title, "zh-Hant", { numeric: true, sensitivity: "base" });
        case "name_desc":
          return b.title.localeCompare(a.title, "zh-Hant", { numeric: true, sensitivity: "base" });
        case "source": {
          const srcCmp = (a.source_name ?? "").localeCompare(b.source_name ?? "");
          if (srcCmp !== 0) return srcCmp;
          return aStart.localeCompare(bStart) || a.title.localeCompare(b.title);
        }
        case "date_asc":
        default: {
          if (listScope === "day") {
            const aBucket = aStart === aEnd ? 0 : aStart === selectedDate ? 1 : 2;
            const bBucket = bStart === bEnd ? 0 : bStart === selectedDate ? 1 : 2;
            if (aBucket !== bBucket) return aBucket - bBucket;
          }
          const cmp = aStart.localeCompare(bStart);
          if (cmp !== 0) return cmp;
          return aEnd.localeCompare(bEnd) || a.title.localeCompare(b.title);
        }
      }
    });
    return base;
  }, [listScope, activeEvents, selectedDayEvents, sortBy, selectedDate, highlightedEventId]);

  // Separate already-started ongoing events into a collapsible drawer, keeping today's / selected-day events in the main list
  const { ongoingEvents, primaryEvents } = useMemo(() => {
    const refDate = listScope === "day" ? selectedDate : todayDate;
    const ongoing: FeedItem[] = [];
    const primary: FeedItem[] = [];

    for (const ev of displayedEvents) {
      const start = (ev.event_start_date || "").slice(0, 10);
      const end = (ev.event_end_date || start).slice(0, 10);
      const isOngoing = Boolean(start && end && start < refDate && end >= refDate);
      if (isOngoing) {
        ongoing.push(ev);
      } else {
        primary.push(ev);
      }
    }

    return { ongoingEvents: ongoing, primaryEvents: primary };
  }, [displayedEvents, listScope, selectedDate, todayDate]);

  useEffect(() => {
    setPage(1);
  }, [selectedDate, listScope, sortBy, pageSize, currentMonth, sourceId, search]);

  const totalPages = Math.max(1, Math.ceil(primaryEvents.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedPrimaryEvents = useMemo(
    () => primaryEvents.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [primaryEvents, currentPage, pageSize]
  );
  const pageNumbers = useMemo(
    () => getVisiblePageNumbers(currentPage, totalPages),
    [currentPage, totalPages]
  );

  const primarySectionTitle =
    listScope === "day"
      ? selectedDate === todayDate
        ? "今日"
        : selectedDate === tomorrowDate
          ? "明日"
          : formatSelectedDateHeading(selectedDate)
      : "今日及未來";

  function handleStepDay(delta: number) {
    const nextDate = shiftDateStr(selectedDate, delta);
    if (nextDate < todayDate) return;
    userSelectedDateRef.current = true;
    setSelectedDate(nextDate);
    const nextMonth = nextDate.slice(0, 7);
    if (nextMonth !== currentMonth) {
      setCurrentMonth(nextMonth);
    }
    setHighlightedEventId(null);
    setListScope("day");
  }

  function handleChangeMonth(delta: number) {
    userSelectedDateRef.current = true;
    const nextMonth = shiftMonthStr(currentMonth, delta);
    setCurrentMonth(nextMonth);
    setHighlightedEventId(null);
    if (nextMonth === tomorrowDate.slice(0, 7)) {
      setSelectedDate(tomorrowDate);
    } else if (nextMonth === todayDate.slice(0, 7)) {
      setSelectedDate(todayDate);
    } else {
      setSelectedDate(`${nextMonth}-01`);
    }
  }

  function handleJumpTomorrow() {
    userSelectedDateRef.current = true;
    setCurrentMonth(tomorrowDate.slice(0, 7));
    setSelectedDate(tomorrowDate);
    setHighlightedEventId(null);
    setListScope("day");
  }

  function handleSelectCell(cell: CalendarCell) {
    if (cell.dateStr < todayDate) return;
    userSelectedDateRef.current = true;
    if (!cell.inCurrentMonth) {
      setCurrentMonth(cell.dateStr.slice(0, 7));
    }
    setSelectedDate(cell.dateStr);
    setHighlightedEventId(null);
    setListScope("day");
  }

  function handleClickSpanBar(seg: WeekBarSegment) {
    userSelectedDateRef.current = true;
    const evStart = (seg.event.event_start_date || "").slice(0, 10);
    const evEnd = (seg.event.event_end_date || evStart).slice(0, 10);
    if (evStart && evEnd && evStart < seg.selectDateStr && evEnd >= seg.selectDateStr) {
      setShowOngoing(true);
    }
    setSelectedDate(seg.selectDateStr);
    setHighlightedEventId(seg.event.id);
    setListScope("day");
  }

  function openStyleModal() {
    setStyleDraft(initialStyleReference);
    setRulesDraft(initialWritingRules);
    setNewRuleText("");
    setEditingRuleIdx(null);
    setEditingRuleText("");
    setStyleModalOpen(true);
  }

  function handleAddEventRule(e: React.FormEvent) {
    e.preventDefault();
    const text = newRuleText.trim();
    if (!text) return;
    setRulesDraft((prev) => [...prev, text]);
    setNewRuleText("");
    requestAnimationFrame(() => {
      const el = rulesListRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    });
  }

  function handleSaveEditedEventRule(index: number) {
    const text = editingRuleText.trim();
    if (!text) {
      setRulesDraft((prev) => prev.filter((_, i) => i !== index));
    } else {
      setRulesDraft((prev) => prev.map((r, i) => (i === index ? text : r)));
    }
    setEditingRuleIdx(null);
  }

  function handleDeleteEventRule(index: number) {
    setRulesDraft((prev) => prev.filter((_, i) => i !== index));
    if (editingRuleIdx === index) {
      setEditingRuleIdx(null);
    } else if (editingRuleIdx !== null && editingRuleIdx > index) {
      setEditingRuleIdx(editingRuleIdx - 1);
    }
  }

  async function handleSaveStyleSettings() {
    let finalRules = [...rulesDraft];
    if (editingRuleIdx !== null && editingRuleIdx < finalRules.length) {
      const edited = editingRuleText.trim();
      if (edited) {
        finalRules[editingRuleIdx] = edited;
      } else {
        finalRules = finalRules.filter((_, i) => i !== editingRuleIdx);
      }
    }
    const pendingNew = newRuleText.trim();
    if (pendingNew) {
      finalRules.push(pendingNew);
    }
    finalRules = finalRules.map((r) => r.trim()).filter(Boolean).slice(0, 30);

    setSavingStyle(true);
    try {
      await api.updateSettings({
        eventStyleReference: styleDraft,
        eventWritingRules: finalRules,
      });
      setRulesDraft(finalRules);
      setNewRuleText("");
      setEditingRuleIdx(null);
      onStyleSettingsSaved(styleDraft, finalRules);
      notify("success", "已儲存活動帖文風格與生成風格清單");
      setStyleModalOpen(false);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "儲存活動風格設定失敗");
    } finally {
      setSavingStyle(false);
    }
  }

  async function handleToggleEventDetail(item: FeedItem, detail: ParsedEventDetailData) {
    const willExpand = !expandedSummaryIds[item.id];
    setExpandedSummaryIds((prev) => ({
      ...prev,
      [item.id]: willExpand,
    }));

    if (
      !willExpand ||
      detail.detailsEnriched ||
      (detail.timeText && detail.locationText) ||
      enrichAttemptedRef.current.has(item.id)
    ) {
      return;
    }

    enrichAttemptedRef.current.add(item.id);
    setEnrichingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const res = await api.enrichEventDetails(item.id);
      if (res.item) {
        setEvents((prev) =>
          prev.map((ev) =>
            ev.id === item.id
              ? {
                  ...ev,
                  title: res.item.title || ev.title,
                  summary: res.item.summary,
                  metadata_json: res.item.metadata_json,
                  image_url: res.item.image_url || ev.image_url,
                }
              : ev
          )
        );
      }
    } catch {
      // Non-fatal: keep currently displayed details
    } finally {
      setEnrichingIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  }

  async function handleSyncEvents() {
    setSyncing(true);
    try {
      const res = await api.syncEvents();
      notify(
        "success",
        `已同步 ${res.crawledCount} 個活動來源，新增 ${res.totalNewItems} 項活動`
      );
      await loadEvents();
      onDataMutated();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "手動同步活動來源失敗");
    } finally {
      setSyncing(false);
    }
  }

  async function handleGenerate(item: FeedItem) {
    setGeneratingId(item.id);
    try {
      const targetChannelId = item.channel_id || findEventChannelId(channels);
      const res = await api.generatePostFromFeed(item.id, {
        channelId: targetChannelId,
        includeSourceUrl: true,
      });
      if (res.draft.source_url && res.draft.source_url !== item.url) {
        const discoveredUrl = res.draft.source_url;
        setEvents((prev) =>
          prev.map((ev) => {
            if (ev.id !== item.id) return ev;
            try {
              const meta = JSON.parse(ev.metadata_json || "{}") as Record<string, unknown>;
              if (meta.officialWebsite === discoveredUrl) return ev;
              return {
                ...ev,
                metadata_json: JSON.stringify({ ...meta, officialWebsite: discoveredUrl }),
              };
            } catch {
              return ev;
            }
          })
        );
      }
      const metaBits: string[] = [];
      if (res.articleEnriched) metaBits.push("已讀取原文");
      metaBits.push("已套用活動風格設定");
      notify("success", `已由 Gemini 生成活動帖文（${metaBits.join(" · ")}）`);
      onOpenPostComposer(res.draft);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setGeneratingId(null);
    }
  }

  async function handleDeleteEvent(item: FeedItem) {
    setDeletingIds((prev) => ({ ...prev, [item.id]: true }));
    fetchSeqRef.current++;
    const optimisticIds = [item.id, ...(item.merged_ids ?? [])];
    for (const id of optimisticIds) {
      hiddenIdsRef.current.add(id);
    }
    try {
      const res = await api.deleteFeedItem(item.id);
      const removedIds = new Set<string>([...optimisticIds, ...(res.deletedIds ?? [])]);
      for (const id of removedIds) {
        hiddenIdsRef.current.add(id);
      }
      setEvents((prev) =>
        prev.filter(
          (ev) => !removedIds.has(ev.id) && !(ev.merged_ids?.some((mid) => removedIds.has(mid)))
        )
      );
    } catch (err) {
      for (const id of optimisticIds) {
        hiddenIdsRef.current.delete(id);
      }
      notify("error", err instanceof Error ? err.message : "刪除活動失敗");
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  }

  useEffect(() => {
    if (!restoreOpen) return;
    let cancelled = false;
    setLoadingArchived(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.getArchivedFeed({
          scope: "events",
          search: archivedSearch.trim() || undefined,
          limit: 40,
        });
        if (!cancelled) setArchivedEvents(res.items);
      } catch (err) {
        if (!cancelled) {
          notify("error", err instanceof Error ? err.message : "載入可還原活動失敗");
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

  async function handleRestoreEvent(id: string, regenerateAfter: boolean) {
    try {
      const res = await api.restoreFeedItem(id);
      for (const rid of res.restoredIds) {
        hiddenIdsRef.current.delete(rid);
      }
      setArchivedEvents((prev) => prev.filter((ev) => !res.restoredIds.includes(ev.id)));
      void loadEvents();
      if (regenerateAfter) {
        setRestoreOpen(false);
        await handleGenerate(res.item);
      } else {
        notify("success", "已還原該活動至行事曆清單");
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "還原活動失敗");
    }
  }

  function renderEventRow(item: FeedItem, inOngoingSection: boolean) {
    const isGenerating = generatingId === item.id;
    const isDeleting = Boolean(deletingIds[item.id]);
    const isEnriching = Boolean(enrichingIds[item.id]);
    const srcStyle = getSourceStyle(item.source_id);
    const orangeDateLabel = formatOrangeDateLabel(item);
    const isExpanded = Boolean(expandedSummaryIds[item.id]);
    const isHighlighted = highlightedEventId === item.id;
    const detail = buildEventDetailData(item);
    const officialWebsite = detail.officialWebsite;
    const showOngoingBadge =
      !inOngoingSection &&
      Boolean(item.event_start_date && item.event_end_date) &&
      item.event_start_date !== item.event_end_date &&
      (item.event_start_date ?? "") < todayDate &&
      (item.event_end_date ?? "") >= todayDate;

    return (
      <article
        key={item.id}
        className={`min-w-0 px-3 py-2.5 space-y-1.5 ${
          isHighlighted ? "bg-indigo-50/50" : "hover:bg-slate-50/70"
        }`}
      >
        <div className="flex min-w-0 items-start gap-2.5">
          {item.image_url && (
            <div className="h-12 w-14 sm:w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
              <img
                src={item.image_url}
                alt=""
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
                onError={(e) => {
                  (e.currentTarget.parentElement as HTMLElement).style.display = "none";
                }}
              />
            </div>
          )}

          <div className="min-w-0 flex-1 space-y-1">
            {/* Badges Row: Source + Single Orange Date Badge + Touch Info Button + Official Site */}
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              <span
                className={`max-w-full truncate rounded border px-1.5 py-0.5 font-medium leading-none ${srcStyle.badge}`}
              >
                {item.source_name ?? "活動來源"}
              </span>
              {item.merged_sources && item.merged_sources.length > 0 && (
                <span
                  className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-slate-600"
                  title={`已自動合併重複來源：${item.merged_sources.join("、")}`}
                >
                  +{item.merged_sources.length}
                </span>
              )}
              {showOngoingBadge && (
                <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium leading-none text-emerald-700">
                  進行中
                </span>
              )}
              {orangeDateLabel && (
                <span className="max-w-full truncate rounded bg-orange-50 px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-orange-700">
                  {orangeDateLabel}
                </span>
              )}
              <button
                type="button"
                onClick={() => void handleToggleEventDetail(item, detail)}
                title={isExpanded ? "隱藏活動詳情" : "查看活動詳情（日期、時間、地點）"}
                aria-label={isExpanded ? "隱藏活動詳情" : "查看活動詳情（日期、時間、地點）"}
                aria-expanded={isExpanded}
                className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                  isExpanded
                    ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                    : "border-slate-200 bg-white text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                }`}
              >
                <Info className="h-3 w-3" />
              </button>
              {officialWebsite && (
                <a
                  href={officialWebsite}
                  target="_blank"
                  rel="noreferrer"
                  title={`開啟活動官方網站：${officialWebsite}`}
                  aria-label="開啟活動官方網站"
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                >
                  <Globe className="h-3 w-3" />
                </a>
              )}
            </div>

            {/* Title & Action Icon Buttons */}
            <div className="flex min-w-0 flex-col gap-1.5 min-[400px]:flex-row min-[400px]:items-start min-[400px]:justify-between">
              <h3 className="min-w-0 flex-1 text-[13px] font-semibold leading-snug text-slate-900">
                <a
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block whitespace-normal break-words [overflow-wrap:anywhere] hover:text-indigo-700 hover:underline"
                >
                  {item.title}
                </a>
              </h3>

              <div className="flex shrink-0 items-center justify-end gap-1.5 min-[400px]:gap-1 min-[400px]:pt-0.5">
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => void handleGenerate(item)}
                  title="生成活動帖文"
                  aria-label="生成活動帖文"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50"
                >
                  {isGenerating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => void handleDeleteEvent(item)}
                  title="刪除活動"
                  aria-label="刪除活動"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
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

        {/* Expandable Touch Detail Box: Structured Date / Time / Location + Extra Description */}
        {isExpanded && (
          <div className="rounded-xl border border-slate-200/80 bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600 space-y-1.5 break-words">
            <div className="space-y-1">
              <div className="flex items-start gap-1.5">
                <CalendarDays className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500" />
                <span className="shrink-0 font-semibold text-slate-700">日期：</span>
                <span className="min-w-0 flex-1 text-slate-800">
                  {detail.dateText || "未註明"}
                </span>
              </div>
              <div className="flex items-start gap-1.5">
                <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span className="shrink-0 font-semibold text-slate-700">時間：</span>
                <span className="min-w-0 flex-1">
                  {detail.timeText ? (
                    <span className="text-slate-800">{detail.timeText}</span>
                  ) : isEnriching ? (
                    <span className="inline-flex items-center gap-1 text-slate-400">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      讀取中...
                    </span>
                  ) : (
                    <span className="text-slate-400">未註明</span>
                  )}
                </span>
              </div>
              <div className="flex items-start gap-1.5">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
                <span className="shrink-0 font-semibold text-slate-700">地點：</span>
                <span className="min-w-0 flex-1">
                  {detail.locationText ? (
                    <span className="text-slate-800">{detail.locationText}</span>
                  ) : isEnriching ? (
                    <span className="inline-flex items-center gap-1 text-slate-400">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      讀取中...
                    </span>
                  ) : (
                    <span className="text-slate-400">未註明</span>
                  )}
                </span>
              </div>
            </div>

            {detail.extraText && (
              <div className="border-t border-slate-200/70 pt-1.5 text-[11px] leading-relaxed text-slate-600 whitespace-pre-line">
                {detail.extraText}
              </div>
            )}
          </div>
        )}
      </article>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toolbar: Search, Event Source Filter & Sync Icon Button */}
      <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2 sm:space-y-0 sm:flex sm:items-center sm:gap-2">
        <div className="flex items-center gap-2 sm:flex-1">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜尋活動名稱、地點或關鍵字..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 sm:py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncEvents()}
            title={
              lastSyncedAt
                ? `手動同步 ${eventSources.length || EVENT_SOURCE_IDS.length} 個活動來源（上次更新：${formatVancouverTime(lastSyncedAt)}）`
                : `手動同步 ${eventSources.length || EVENT_SOURCE_IDS.length} 個活動來源`
            }
            aria-label="手動同步活動來源"
            className="inline-flex sm:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => {
              setArchivedSearch("");
              setRestoreOpen(true);
            }}
            title="還原已發佈或已刪除的活動（重新生成帖文）"
            aria-label="還原已發佈或已刪除的活動"
            className="inline-flex sm:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50/80 text-amber-700 hover:bg-amber-100"
          >
            <History className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={openStyleModal}
            title="設定活動帖文風格與生成風格清單"
            aria-label="設定活動帖文風格與生成風格清單"
            className="inline-flex sm:hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="篩選活動來源"
            value={sourceId}
            onChange={(e) => setSourceId(e.target.value)}
            className="min-w-0 flex-1 sm:flex-none sm:max-w-[220px] truncate rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            <option value="">全部活動來源 ({eventSources.length})</option>
            {eventSources.map((src) => (
              <option key={src.id} value={src.id}>
                {src.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncEvents()}
            title={
              lastSyncedAt
                ? `手動同步 ${eventSources.length || EVENT_SOURCE_IDS.length} 個活動來源（上次更新：${formatVancouverTime(lastSyncedAt)}）`
                : `手動同步 ${eventSources.length || EVENT_SOURCE_IDS.length} 個活動來源`
            }
            aria-label="手動同步活動來源"
            className="hidden sm:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => {
              setArchivedSearch("");
              setRestoreOpen(true);
            }}
            title="還原已發佈或已刪除的活動（重新生成帖文）"
            aria-label="還原已發佈或已刪除的活動"
            className="hidden sm:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50/80 text-amber-700 hover:bg-amber-100"
          >
            <History className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={openStyleModal}
            title="設定活動帖文風格與生成風格清單"
            aria-label="設定活動帖文風格與生成風格清單"
            className="hidden sm:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Side-by-Side Desktop Layout: Left = Calendar, Right = Selected Day Events */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
        {/* Left: Month Calendar with Continuous Multi-Day Spanning Bars */}
        <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs lg:col-span-7 xl:col-span-8">
          {/* Calendar Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3.5 py-2.5 sm:px-4">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => handleChangeMonth(-1)}
                title="上個月"
                aria-label="上個月"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <h2 className="min-w-[100px] text-center text-sm sm:text-base font-bold text-slate-900">
                {formatMonthHeading(currentMonth)}
              </h2>
              <button
                type="button"
                onClick={() => handleChangeMonth(1)}
                title="下個月"
                aria-label="下個月"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs">
              {lastSyncedAt && (
                <span className="hidden xl:inline font-mono text-[11px] text-slate-400">
                  更新於 {formatVancouverTime(lastSyncedAt)}
                </span>
              )}
              <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-700">
                本月 {activeEvents.length} 項
              </span>
              <button
                type="button"
                onClick={handleJumpTomorrow}
                title="回到明天"
                aria-label="回到明天"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
              >
                <CalendarCheck className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Weekday Headers */}
          <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50/80 text-center text-[11px] font-semibold">
            {WEEKDAY_LABELS.map((label, idx) => (
              <div
                key={label}
                className={`py-2 ${idx === 0 || idx === 6 ? "text-rose-500" : "text-slate-500"}`}
              >
                {label}
              </div>
            ))}
          </div>

          {/* Week Rows */}
          {loading ? (
            <div className="flex items-center justify-center py-16 text-xs text-slate-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-slate-400" />
              載入活動月曆中...
            </div>
          ) : (
            <div className="divide-y divide-slate-200/80 border-b border-slate-100">
              {weekLayouts.map((layout, weekIdx) => {
                const hasOverflow = layout.overflowByCol.some((n) => n > 0);
                // Dynamically size each week row cleanly for the number of visible event lanes
                const desktopMinHeightPx = Math.max(
                  74,
                  32 + layout.laneCount * 22 + (hasOverflow ? 16 : 6)
                );

                return (
                  <div key={weekIdx} className="relative">
                    {/* Underlying 7-Column Clickable Day Grid */}
                    <div
                      className="grid grid-cols-7 divide-x divide-slate-100"
                      style={{ minHeight: `${desktopMinHeightPx}px` }}
                    >
                      {layout.week.map((cell, colIdx) => {
                        const isToday = cell.dateStr === todayDate;
                        const isPast = cell.dateStr < todayDate;
                        const isSelected =
                          !isPast && cell.dateStr === selectedDate && listScope === "day";
                        const overflowCount = layout.overflowByCol[colIdx];

                        return (
                          <button
                            key={cell.dateStr}
                            type="button"
                            disabled={isPast}
                            onClick={() => handleSelectCell(cell)}
                            className={`flex flex-col items-center sm:items-start justify-between p-1 sm:p-1.5 text-left focus:outline-none ${
                              !cell.inCurrentMonth
                                ? "bg-slate-50/70 text-slate-300"
                                : isPast
                                  ? "bg-slate-50/50 text-slate-300 cursor-default"
                                  : isSelected
                                    ? "bg-indigo-50/70 ring-2 ring-inset ring-indigo-500"
                                    : "bg-white hover:bg-slate-50/80"
                            }`}
                          >
                            <span
                              className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
                                isToday
                                  ? "bg-slate-900 text-white"
                                  : isSelected
                                    ? "text-indigo-700"
                                    : !cell.inCurrentMonth || isPast
                                      ? "text-slate-300"
                                      : "text-slate-700"
                              }`}
                            >
                              {cell.dayNum}
                            </span>

                            {overflowCount > 0 && !isPast && cell.inCurrentMonth && (
                              <span className="mt-auto text-[10px] font-mono font-medium text-slate-400">
                                +{overflowCount}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {/* Spanning Multi-Day Event Bars Overlay */}
                    {layout.visibleBars.length > 0 && (
                      <div className="pointer-events-none absolute inset-x-0 top-8 px-0.5 space-y-0.5">
                        {Array.from({ length: layout.laneCount }, (_, laneIdx) => {
                          const laneBars = layout.visibleBars.filter((b) => b.lane === laneIdx);
                          return (
                            <div
                              key={laneIdx}
                              className="grid grid-cols-7 gap-x-0.5 h-[14px] sm:h-[20px]"
                            >
                              {laneBars.map((seg) => {
                                const st = getSourceStyle(seg.event.source_id);
                                const isActiveHighlight = highlightedEventId === seg.event.id;
                                const roundCls = `${seg.continuesLeft ? "rounded-l-none border-l-0" : "rounded-l"} ${
                                  seg.continuesRight ? "rounded-r-none border-r-0" : "rounded-r"
                                }`;

                                return (
                                  <button
                                    key={`${seg.event.id}-${weekIdx}-${seg.startCol}`}
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleClickSpanBar(seg);
                                    }}
                                    title={`${seg.event.title}（${formatOrangeDateLabel(seg.event) ?? ""}）`}
                                    style={{
                                      gridColumn: `${seg.startCol + 1} / span ${seg.span}`,
                                    }}
                                    className={`pointer-events-auto flex h-full min-w-0 items-center overflow-hidden border px-1 text-left text-[9px] sm:text-[10px] font-medium leading-none ${roundCls} ${
                                      st.bar
                                    } ${isActiveHighlight ? "ring-1 ring-slate-900" : ""}`}
                                  >
                                    <span className="truncate">{seg.event.title}</span>
                                  </button>
                                );
                              })}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Source Color Legend */}
          {eventSources.length > 0 && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 bg-slate-50/70 px-3.5 py-2 text-[11px] text-slate-600">
              {eventSources.map((src) => {
                const st = getSourceStyle(src.id);
                const active = sourceId === src.id;
                return (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => setSourceId((curr) => (curr === src.id ? "" : src.id))}
                    className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-1.5 py-0.5 ${
                      active ? "bg-slate-900 text-white" : "hover:bg-slate-200/70"
                    }`}
                  >
                    <span className={`h-2 w-2 shrink-0 rounded-full ${active ? "bg-white" : st.dot}`} />
                    <span className="truncate max-w-[160px]">{src.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Selected Day / Full Month Event List Panel */}
        <section className="min-w-0 flex flex-col overflow-x-clip lg:overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs lg:col-span-5 xl:col-span-4 lg:sticky lg:top-24 lg:max-h-[calc(100vh-7.5rem)]">
          <div className="shrink-0 border-b border-slate-200 bg-slate-50/70 px-3.5 py-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1 text-xs sm:text-sm font-semibold text-slate-900">
                <button
                  type="button"
                  disabled={listScope === "day" && selectedDate <= todayDate}
                  onClick={() =>
                    listScope === "day" ? handleStepDay(-1) : handleChangeMonth(-1)
                  }
                  title={listScope === "day" ? "上一日" : "上個月"}
                  aria-label={listScope === "day" ? "上一日" : "上個月"}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-35"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="truncate px-0.5">
                  {listScope === "day"
                    ? formatSelectedDateHeading(selectedDate)
                    : formatMonthHeading(currentMonth)}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    listScope === "day" ? handleStepDay(1) : handleChangeMonth(1)
                  }
                  title={listScope === "day" ? "下一日" : "下個月"}
                  aria-label={listScope === "day" ? "下一日" : "下個月"}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <span className="ml-0.5 shrink-0 rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                  {displayedEvents.length}
                </span>
              </div>

              <div className="inline-flex shrink-0 rounded-xl border border-slate-200 bg-white p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setListScope("day")}
                  className={`rounded-lg px-2 py-1 font-medium ${
                    listScope === "day"
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  當日 ({selectedDayEvents.length})
                </button>
                <button
                  type="button"
                  onClick={() => setListScope("month")}
                  className={`rounded-lg px-2 py-1 font-medium ${
                    listScope === "month"
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  本月 ({activeEvents.length})
                </button>
              </div>
            </div>

            {/* Sort & Page Size Controls */}
            <div className="flex items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1 rounded-xl border border-slate-200 bg-white px-2 py-1">
                <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <select
                  aria-label="活動排序方式"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as EventSortKey)}
                  className="min-w-0 flex-1 bg-transparent text-xs text-slate-700 focus:outline-none"
                >
                  <option value="date_asc">日期：最近優先</option>
                  <option value="date_desc">日期：最遠優先</option>
                  <option value="end_asc">結束日：最快結束</option>
                  <option value="name_asc">名稱：A → Z</option>
                  <option value="name_desc">名稱：Z → A</option>
                  <option value="source">依資料來源</option>
                </select>
              </div>

              <select
                aria-label="每頁顯示活動數量"
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="shrink-0 rounded-xl border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 focus:outline-none"
              >
                {EVENT_PAGE_SIZE_OPTIONS.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz} 項 / 頁
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="lg:flex-1 lg:overflow-y-auto lg:overscroll-contain">
            {loading ? (
              <div className="flex items-center justify-center py-10 text-xs text-slate-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-slate-400" />
                載入中...
              </div>
            ) : displayedEvents.length === 0 ? (
              <div className="px-5 py-10 text-center space-y-2.5">
                <p className="text-xs sm:text-sm font-medium text-slate-600">
                  {listScope === "day"
                    ? `${formatSelectedDateHeading(selectedDate)} 目前沒有活動資料`
                    : `${formatMonthHeading(currentMonth)} 目前沒有活動資料`}
                </p>
                {listScope === "day" && activeEvents.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setListScope("month")}
                    title={`檢視本月全部 ${activeEvents.length} 項活動`}
                    aria-label={`檢視本月全部 ${activeEvents.length} 項活動`}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                  >
                    <CalendarRange className="h-4 w-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={() => void handleSyncEvents()}
                    title="立即同步活動資料來源"
                    aria-label="立即同步活動資料來源"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
                  </button>
                )}
              </div>
            ) : (
              <div>
                {/* Collapsible Section: 進行中活動 */}
                {ongoingEvents.length > 0 && (
                  <div className="border-b border-emerald-200/80 bg-white">
                    <button
                      type="button"
                      onClick={() => setShowOngoing((prev) => !prev)}
                      aria-expanded={showOngoing}
                      className="flex w-full items-center justify-between gap-2 bg-emerald-50/70 px-3.5 py-2.5 text-left hover:bg-emerald-50"
                    >
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-950">
                        <Clock className="h-3.5 w-3.5 text-emerald-600" />
                        進行中
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                          {ongoingEvents.length}
                        </span>
                      </span>
                      {showOngoing ? (
                        <ChevronDown className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-emerald-600" />
                      )}
                    </button>
                    {showOngoing && (
                      <div className="divide-y divide-slate-100 border-t border-emerald-100">
                        {ongoingEvents.map((item) => renderEventRow(item, true))}
                      </div>
                    )}
                  </div>
                )}

                {/* Main List Section Header (when ongoing drawer is present) */}
                {ongoingEvents.length > 0 && (
                  <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/60 px-3.5 py-1.5 text-[11px] font-semibold text-slate-600">
                    <span>{primarySectionTitle}</span>
                    <span className="rounded-full bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                      {primaryEvents.length}
                    </span>
                  </div>
                )}

                {/* Primary Event List (Today / Selected Day / Month Upcoming) */}
                {primaryEvents.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-slate-400">
                    {listScope === "day"
                      ? selectedDate === todayDate
                        ? "今日暫無新開始項目，可展開上方「進行中」查看"
                        : selectedDate === tomorrowDate
                          ? "明日暫無新開始項目，可展開上方「進行中」查看"
                          : `${formatSelectedDateHeading(selectedDate)} 暫無當日新開始項目，可展開上方「進行中」查看`
                      : "本月暫無今日及未來新開始項目，可展開上方「進行中」查看"}
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {pagedPrimaryEvents.map((item) => renderEventRow(item, false))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Panel Pagination Footer */}
          {!loading && primaryEvents.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <span>
                共 {primaryEvents.length} 項
                {totalPages > 1 ? ` · 第 ${currentPage}/${totalPages} 頁` : ""}
              </span>
              {totalPages > 1 && (
                <div className="flex max-w-full items-center gap-1 overflow-x-auto">
                  <button
                    type="button"
                    disabled={currentPage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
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
                        onClick={() => setPage(num)}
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
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    title="下一頁"
                    aria-label="下一頁"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
      {/* Dedicated Event Style Reference & Writing Rules Settings Modal */}
      {styleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4">
          <div className="flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 shrink-0 text-indigo-600" />
                <h3 className="truncate text-sm sm:text-base font-bold text-slate-900">
                  活動帖文風格設定
                </h3>
              </div>
              <button
                type="button"
                disabled={savingStyle}
                onClick={() => setStyleModalOpen(false)}
                title="關閉"
                aria-label="關閉"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Left: Event Style Reference Textarea */}
                <div className="min-w-0 space-y-2 lg:col-span-6">
                  <label className="block text-xs font-semibold text-slate-800">
                    帖文風格參考
                  </label>
                  <textarea
                    rows={10}
                    value={styleDraft}
                    onChange={(e) => setStyleDraft(e.target.value)}
                    placeholder="貼上希望 Gemini 統一模仿的活動帖文範例、排版格式或語氣要求..."
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base sm:text-sm leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                {/* Right: Dedicated Event Writing Rules List */}
                <div className="min-w-0 space-y-2 lg:col-span-6">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-slate-800">
                      活動帖文生成風格清單 ({rulesDraft.length})
                    </label>
                  </div>

                  <form onSubmit={handleAddEventRule} className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newRuleText}
                      onChange={(e) => setNewRuleText(e.target.value)}
                      placeholder="新增活動風格規則（例：日期時間地點以條列呈現）..."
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
                    className="max-h-64 divide-y divide-slate-100 overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-slate-200 bg-white"
                  >
                    {rulesDraft.length === 0 ? (
                      <div className="py-6 text-center text-[11px] text-slate-400">
                        尚未加入活動專屬風格規則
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
                                      handleSaveEditedEventRule(idx);
                                    } else if (e.key === "Escape") {
                                      setEditingRuleIdx(null);
                                    }
                                  }}
                                  className="min-w-0 flex-1 rounded-lg border border-slate-400 px-2 py-1 text-base sm:text-xs focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleSaveEditedEventRule(idx)}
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
                                    onClick={() => handleDeleteEventRule(idx)}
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
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-5">
              <button
                type="button"
                disabled={savingStyle}
                onClick={() => setStyleModalOpen(false)}
                title="取消"
                aria-label="取消"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={savingStyle}
                onClick={() => void handleSaveStyleSettings()}
                title="儲存活動風格設定"
                aria-label="儲存活動風格設定"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingStyle ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <RestoreArchivedModal
        open={restoreOpen}
        title="還原今日活動（已發佈／已刪除）"
        emptyText="今日沒有可還原的已發佈或已刪除活動"
        loading={loadingArchived}
        search={archivedSearch}
        onSearchChange={setArchivedSearch}
        onClose={() => setRestoreOpen(false)}
        items={archivedEvents.map((ev) => ({
          id: ev.id,
          title: ev.title,
          subtitle: formatOrangeDateLabel(ev),
          sourceLabel: ev.source_name ?? null,
          status: ev.status === "published" ? "published" : "deleted",
          timestamp: ev.deleted_at || ev.fetched_at,
          url: ev.url,
        }))}
        onRestoreOnly={(id) => handleRestoreEvent(id, false)}
        onRestoreAndRegenerate={(id) => handleRestoreEvent(id, true)}
      />
    </div>
  );
});
