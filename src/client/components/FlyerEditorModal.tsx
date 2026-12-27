import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  Award,
  Calendar,
  CalendarClock,
  Check,
  ChevronDown,
  DollarSign,
  Eraser,
  ListChecks,
  Loader2,
  Percent,
  RefreshCw,
  Search,
  Send,
  Shuffle,
  Sparkles,
  Store,
  Wand2,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  type Channel,
  type FlippFlyer,
  type FlippFlyerItem,
} from "../../shared/types";
import { api } from "../api";
import {
  buildPreviewContent,
  extractFirstHttpUrl,
  formatVancouverTime,
  toDateTimeLocalValue,
} from "../utils";
import { CharCapacityBar } from "./composer/CharCapacityBar";
import { ComposerLinkBar } from "./composer/ComposerLinkBar";
import { ThreadsPreviewCard, type PreviewReplyItem } from "./composer/ThreadsPreviewCard";
import { TopicTagCombobox } from "./composer/TopicTagCombobox";
import { useContentHistory, useIsDesktop } from "./composer/useComposerMedia";
import { useLinkPreview } from "./composer/useLinkPreview";

type QuickPickMode = "cover" | "discount" | "lowest_price" | "random";
type ProductSortKey =
  | "cover"
  | "discount_desc"
  | "price_asc"
  | "price_desc"
  | "selected_first"
  | "name_asc";

const DEFAULT_QUICK_PICK_COUNT = 5;
const MIN_QUICK_PICK_COUNT = 1;
const MAX_QUICK_PICK_COUNT = 20;
const INITIAL_VISIBLE_ITEMS = 40;
const VISIBLE_ITEMS_STEP = 40;
const QUICK_PICK_STORAGE_KEY = "yvr_flyer_quick_pick_count";
const ITEM_SORT_STORAGE_KEY = "yvr_flyer_items_sort";
const VALID_ITEM_SORT_KEYS: readonly ProductSortKey[] = [
  "cover",
  "discount_desc",
  "price_asc",
  "price_desc",
  "selected_first",
  "name_asc",
];

const FLYER_PER_POUND_NOTE = "（部份產品以每磅計算）";

const QUICK_PICK_SORT_MAP: Record<QuickPickMode, ProductSortKey> = {
  cover: "cover",
  discount: "discount_desc",
  lowest_price: "price_asc",
  random: "selected_first",
};

function readStoredItemSort(): ProductSortKey {
  try {
    const raw = window.localStorage.getItem(ITEM_SORT_STORAGE_KEY);
    if (raw && VALID_ITEM_SORT_KEYS.includes(raw as ProductSortKey)) {
      return raw as ProductSortKey;
    }
  } catch {
    // Ignore storage access errors
  }
  return "cover";
}

function clampQuickPickCount(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_QUICK_PICK_COUNT;
  return Math.max(MIN_QUICK_PICK_COUNT, Math.min(MAX_QUICK_PICK_COUNT, Math.floor(n)));
}

function readStoredQuickPickCount(): string {
  try {
    const raw = window.localStorage.getItem(QUICK_PICK_STORAGE_KEY);
    if (raw) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed)) {
        return String(clampQuickPickCount(parsed));
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return String(DEFAULT_QUICK_PICK_COUNT);
}

function resolveQuickPickCount(rawInput: string): number {
  const parsed = Number.parseInt(rawInput.trim(), 10);
  return Number.isFinite(parsed) ? clampQuickPickCount(parsed) : DEFAULT_QUICK_PICK_COUNT;
}

function resolveShoppingChannel(channels: Channel[]): Channel | null {
  return (
    channels.find(
      (c) =>
        c.slug.toLowerCase() === "shopping" ||
        c.slug.toLowerCase().includes("deal") ||
        c.name.includes("購物") ||
        c.name.includes("優惠")
    ) ??
    channels[0] ??
    null
  );
}

function toIsoDateInput(raw: string | null | undefined): string {
  const s = (raw ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

function formatDateRangePeriod(startDate: string, endDate: string): string {
  const s = startDate.trim();
  const e = endDate.trim();
  if (s && e) return `${s} 至 ${e}`;
  if (s) return `${s} 至 ${s}`;
  if (e) return `${e} 至 ${e}`;
  return "";
}

function compareCoverPriority(a: FlippFlyerItem, b: FlippFlyerItem): number {
  const hasPriceA = a.priceDisplay ? 1 : 0;
  const hasPriceB = b.priceDisplay ? 1 : 0;
  if (hasPriceA !== hasPriceB) return hasPriceB - hasPriceA;
  const la = a.pageLeft ?? Number.MAX_SAFE_INTEGER;
  const lb = b.pageLeft ?? Number.MAX_SAFE_INTEGER;
  const pageDiff = Math.floor(la / 600) - Math.floor(lb / 600);
  if (pageDiff !== 0) return pageDiff;
  const areaDiff = (b.area ?? 0) - (a.area ?? 0);
  if (areaDiff !== 0) return areaDiff;
  return la - lb;
}

function compareDiscountDesc(a: FlippFlyerItem, b: FlippFlyerItem): number {
  const da = typeof a.discountPct === "number" && a.discountPct > 0 ? a.discountPct : -1;
  const db = typeof b.discountPct === "number" && b.discountPct > 0 ? b.discountPct : -1;
  if (da !== db) return db - da;
  return (b.area ?? 0) - (a.area ?? 0);
}

function getPriceAscBucket(priceNum: number | null | undefined): number {
  if (typeof priceNum === "number" && priceNum >= 0.25) return 0;
  if (typeof priceNum === "number" && priceNum > 0) return 1;
  return 2;
}

function comparePriceAsc(a: FlippFlyerItem, b: FlippFlyerItem): number {
  const bucketDiff = getPriceAscBucket(a.priceNum) - getPriceAscBucket(b.priceNum);
  if (bucketDiff !== 0) return bucketDiff;
  const pa =
    typeof a.priceNum === "number" && a.priceNum > 0 ? a.priceNum : Number.POSITIVE_INFINITY;
  const pb =
    typeof b.priceNum === "number" && b.priceNum > 0 ? b.priceNum : Number.POSITIVE_INFINITY;
  if (pa !== pb) return pa - pb;
  return (a.pageLeft ?? Number.MAX_SAFE_INTEGER) - (b.pageLeft ?? Number.MAX_SAFE_INTEGER);
}

function pickQuickFlyerItems(
  items: FlippFlyerItem[],
  mode: QuickPickMode,
  count = DEFAULT_QUICK_PICK_COUNT
): FlippFlyerItem[] {
  const candidates = items.filter((i) => i.priceDisplay);
  const pool = candidates.length > 0 ? candidates : items;
  if (pool.length === 0) return [];

  if (mode === "discount") {
    return items
      .filter((i) => typeof i.discountPct === "number" && i.discountPct > 0)
      .sort(compareDiscountDesc)
      .slice(0, count);
  }

  if (mode === "lowest_price") {
    return items
      .filter((i) => typeof i.priceNum === "number" && i.priceNum > 0)
      .sort(comparePriceAsc)
      .slice(0, count);
  }

  if (mode === "random") {
    const copy = [...pool];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy.slice(0, count);
  }

  return [...pool].sort(compareCoverPriority).slice(0, count);
}

interface FlyerEditorModalProps {
  flyer: FlippFlyer;
  channels: Channel[];
  username: string | null;
  onClose: () => void;
  onPublished: (info: { publishedFlyerIds: string[] }) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function FlyerEditorModal({
  flyer,
  channels,
  username,
  onClose,
  onPublished,
  notify,
}: FlyerEditorModalProps) {
  const shoppingChannel = useMemo(() => resolveShoppingChannel(channels), [channels]);
  const isDesktop = useIsDesktop();
  const history = useContentHistory("", 5);

  const [merchant, setMerchant] = useState(flyer.merchant);
  const [startDate, setStartDate] = useState(() => toIsoDateInput(flyer.valid_from));
  const [endDate, setEndDate] = useState(() =>
    toIsoDateInput(flyer.valid_to || flyer.valid_from)
  );
  const [includePerPoundNote, setIncludePerPoundNote] = useState(false);
  const [items, setItems] = useState<FlippFlyerItem[]>([]);
  const [loadingItems, setLoadingItems] = useState(true);
  const [itemSearch, setItemSearch] = useState("");
  const deferredSearch = useDeferredValue(itemSearch);
  const [itemSort, setItemSort] = useState<ProductSortKey>(() => readStoredItemSort());
  const [showSelectedOnly, setShowSelectedOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_ITEMS);
  const [quickPickOpen, setQuickPickOpen] = useState(false);
  const [quickPickCountInput, setQuickPickCountInput] = useState<string>(() =>
    readStoredQuickPickCount()
  );

  const [content, setContent] = useState("");
  const [sourceUrl, setSourceUrl] = useState(flyer.flyer_url);
  const [includeSourceUrl, setIncludeSourceUrl] = useState(true);
  const [linkInFirstReply, setLinkInFirstReply] = useState(false);
  const [topicTag, setTopicTag] = useState(DEFAULT_TOPIC_TAG);

  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [schedulePickerOpen, setSchedulePickerOpen] = useState(false);
  const [scheduleDateTime, setScheduleDateTime] = useState(() => toDateTimeLocalValue(undefined, 30));
  const [mobilePane, setMobilePane] = useState<"edit" | "preview">("edit");

  const quickPickMenuRef = useRef<HTMLDivElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);

  async function loadFlyerItems(refresh = false) {
    setLoadingItems(true);
    try {
      const res = await api.getFlyerItems(flyer.id, { refresh });
      setItems(res.items);
      setVisibleCount(INITIAL_VISIBLE_ITEMS);
      if (refresh) {
        notify("success", `已重新載入 ${res.items.length} 項產品`);
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "載入產品清單失敗");
    } finally {
      setLoadingItems(false);
    }
  }

  useEffect(() => {
    void loadFlyerItems(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flyer.id]);

  // Reset progressive list window when search/sort/filter changes
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_ITEMS);
  }, [deferredSearch, itemSort, showSelectedOnly]);

  // Close quick-pick popover on outside click
  useEffect(() => {
    if (!quickPickOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        quickPickMenuRef.current &&
        !quickPickMenuRef.current.contains(e.target as Node)
      ) {
        setQuickPickOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [quickPickOpen]);

  const trimmedSourceUrl = sourceUrl.trim();
  const effectiveLinkInFirstReply = Boolean(
    includeSourceUrl && linkInFirstReply && trimmedSourceUrl
  );
  const appendLinkToMainBody = Boolean(
    includeSourceUrl && !linkInFirstReply && trimmedSourceUrl
  );

  const finalPreviewText = useMemo(
    () =>
      buildPreviewContent({
        body: content,
        channelName: shoppingChannel?.name ?? null,
        includeSourceUrl: appendLinkToMainBody,
        sourceUrl: trimmedSourceUrl || null,
      }),
    [content, shoppingChannel?.name, appendLinkToMainBody, trimmedSourceUrl]
  );

  const deferredPreviewText = useDeferredValue(finalPreviewText);
  const charCount = finalPreviewText.length;
  const isOverLimit = charCount > 500;

  const firstUrlInText = useMemo(
    () => extractFirstHttpUrl(deferredPreviewText),
    [deferredPreviewText]
  );

  const linkPreview = useLinkPreview({
    detectedUrl: firstUrlInText,
    enabled: true,
    fallbackTitle: `${merchant.trim() || flyer.merchant} · ${flyer.name}`,
    fallbackImageUrl: flyer.thumbnail_url,
  });

  const previewReplyItems = useMemo<PreviewReplyItem[]>(
    () =>
      effectiveLinkInFirstReply
        ? [
            {
              key: "first-reply-flyer-link",
              label: "首則留言連結",
              text: `🔗 ${trimmedSourceUrl}`,
              isLinkReply: true,
            },
          ]
        : [],
    [effectiveLinkInFirstReply, trimmedSourceUrl]
  );

  const discountItemCount = useMemo(
    () => items.filter((i) => typeof i.discountPct === "number" && i.discountPct > 0).length,
    [items]
  );
  const pricedItemCount = useMemo(
    () => items.filter((i) => typeof i.priceNum === "number" && i.priceNum > 0).length,
    [items]
  );

  function handleItemSortChange(next: ProductSortKey) {
    setItemSort(next);
    try {
      window.localStorage.setItem(ITEM_SORT_STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors
    }
  }

  const sortedItems = useMemo(() => {
    const copy = [...items];
    copy.sort((a, b) => {
      if (itemSort === "cover") return compareCoverPriority(a, b);
      if (itemSort === "discount_desc") return compareDiscountDesc(a, b);
      if (itemSort === "price_asc") return comparePriceAsc(a, b);
      if (itemSort === "price_desc") {
        const pa = typeof a.priceNum === "number" && a.priceNum > 0 ? a.priceNum : -1;
        const pb = typeof b.priceNum === "number" && b.priceNum > 0 ? b.priceNum : -1;
        if (pa !== pb) return pb - pa;
        return (a.pageLeft ?? Number.MAX_SAFE_INTEGER) - (b.pageLeft ?? Number.MAX_SAFE_INTEGER);
      }
      if (itemSort === "selected_first") {
        const sa = selectedIds.has(a.id) ? 1 : 0;
        const sb = selectedIds.has(b.id) ? 1 : 0;
        if (sa !== sb) return sb - sa;
        return compareCoverPriority(a, b);
      }
      return a.name.localeCompare(b.name, "zh-Hant");
    });
    return copy;
  }, [items, itemSort, selectedIds]);

  const filteredItems = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return sortedItems.filter((item) => {
      if (showSelectedOnly && !selectedIds.has(item.id)) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.priceDisplay.toLowerCase().includes(q) ||
        (item.brand ?? "").toLowerCase().includes(q) ||
        (item.saleStory ?? "").toLowerCase().includes(q)
      );
    });
  }, [sortedItems, deferredSearch, showSelectedOnly, selectedIds]);

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleCount),
    [filteredItems, visibleCount]
  );
  const remainingHiddenCount = Math.max(0, filteredItems.length - visibleItems.length);

  const selectedItemsList = useMemo(
    () => sortedItems.filter((item) => selectedIds.has(item.id)),
    [sortedItems, selectedIds]
  );

  function handleChecklistScroll(e: React.UIEvent<HTMLDivElement>) {
    if (remainingHiddenCount === 0) return;
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 120) {
      setVisibleCount((c) => Math.min(filteredItems.length, c + VISIBLE_ITEMS_STEP));
    }
  }

  function toggleItem(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  const effectiveQuickPickCount = resolveQuickPickCount(quickPickCountInput);

  function commitQuickPickCount(): number {
    const clamped = resolveQuickPickCount(quickPickCountInput);
    setQuickPickCountInput(String(clamped));
    try {
      window.localStorage.setItem(QUICK_PICK_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage access errors
    }
    return clamped;
  }

  function handleQuickPick(mode: QuickPickMode) {
    const targetCount = commitQuickPickCount();
    setQuickPickOpen(false);
    const picked = pickQuickFlyerItems(items, mode, targetCount);
    if (picked.length === 0) {
      notify(
        "info",
        mode === "discount"
          ? "此傳單沒有標示折扣百分比（% OFF）的商品，請改選「封面主打」或「超值低價」"
          : "此傳單沒有符合條件的價格商品"
      );
      return;
    }

    setSelectedIds(new Set(picked.map((i) => i.id)));
    setItemSearch("");
    setShowSelectedOnly(false);
    handleItemSortChange(QUICK_PICK_SORT_MAP[mode]);
    listScrollRef.current?.scrollTo({ top: 0 });

    if (mode === "discount") {
      const maxPct = Math.max(...picked.map((i) => i.discountPct ?? 0));
      notify("success", `已勾選優惠比率最高 ${picked.length} 項（最高 ${maxPct}% OFF）`);
    } else if (mode === "lowest_price") {
      const minPrice = picked[0]?.priceDisplay || "";
      notify("success", `已勾選超值低價 ${picked.length} 項（最低 ${minPrice} 起）`);
    } else if (mode === "random") {
      notify("success", `已隨機挑選 ${picked.length} 項特價產品`);
    } else {
      notify("success", `已勾選封面主打 ${picked.length} 項產品`);
    }
  }

  function handleClearSelected() {
    setSelectedIds(new Set());
    setShowSelectedOnly(false);
  }

  function handleTogglePerPoundNote(checked: boolean) {
    setIncludePerPoundNote(checked);
    setContent((prev) => {
      if (!prev.trim()) return prev;
      if (checked) {
        if (prev.includes(FLYER_PER_POUND_NOTE)) return prev;
        const lines = prev.split("\n");
        lines[0] = `${lines[0].trimEnd()}${FLYER_PER_POUND_NOTE}`;
        return lines.join("\n");
      }
      return prev.replaceAll(FLYER_PER_POUND_NOTE, "");
    });
  }

  async function handleGenerate() {
    if (!merchant.trim()) {
      notify("error", "請輸入商店名稱");
      return;
    }
    const formattedPeriod =
      formatDateRangePeriod(startDate, endDate) ||
      formatDateRangePeriod(flyer.valid_from, flyer.valid_to);

    setGenerating(true);
    try {
      const res = await api.generatePostFromFlyer(flyer.id, {
        merchant: merchant.trim(),
        period: formattedPeriod,
        includePerPoundNote,
        selectedItems: selectedItemsList.map((item) => ({
          name: item.name,
          priceDisplay: item.priceDisplay,
          saleStory: item.saleStory ?? null,
        })),
        includeSourceUrl: appendLinkToMainBody,
        sourceUrl: trimmedSourceUrl,
      });
      history.recordVersion(content, res.content);
      setContent(res.content);
      notify(
        "success",
        selectedItemsList.length > 0
          ? `已生成傳單帖文（包含已勾選的 ${selectedItemsList.length} 項商品）`
          : "已生成傳單簡介帖文"
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成傳單帖文失敗");
    } finally {
      setGenerating(false);
    }
  }

  const handlePublish = useCallback(async () => {
    if (publishing || generating) return;
    if (!content.trim()) {
      notify("error", "請先生成或輸入帖文內容");
      return;
    }
    if (isOverLimit) {
      notify("error", `最終帖文長度 ${charCount} 字元，不可超過 500 字元`);
      return;
    }

    setPublishing(true);
    try {
      const publishRes = await api.publishDirectPost({
        content,
        channel_id: shoppingChannel?.id ?? null,
        feed_item_id: null,
        flipp_flyer_id: flyer.id,
        media_type: "TEXT",
        image_url: null,
        image_urls: [],
        link_attachment: linkPreview.activeLinkAttachment,
        topic_tag: topicTag.trim() || DEFAULT_TOPIC_TAG,
        source_url: trimmedSourceUrl || null,
        include_source_url: appendLinkToMainBody,
        link_in_first_reply: effectiveLinkInFirstReply,
      });
      const replyErrors = publishRes.replyErrors ?? [];
      if (replyErrors.length > 0) {
        notify("error", `主帖已發佈，但首則留言連結發佈失敗：${replyErrors[0]}`);
      } else if (publishRes.linkReplyPublished) {
        notify("success", "已發佈 Flyer 帖文至 Threads，並於首則留言附上連結！");
      } else {
        notify("success", "已發佈 Flyer 帖文至 Threads！");
      }
      const publishedFlyerIds = [
        ...new Set([flyer.id, ...(publishRes.publishedFlyerIds ?? [])]),
      ];
      onPublished({ publishedFlyerIds });
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "發佈至 Threads 失敗");
    } finally {
      setPublishing(false);
    }
  }, [
    publishing,
    generating,
    content,
    isOverLimit,
    charCount,
    shoppingChannel?.id,
    flyer.id,
    linkPreview.activeLinkAttachment,
    topicTag,
    trimmedSourceUrl,
    appendLinkToMainBody,
    effectiveLinkInFirstReply,
    notify,
    onPublished,
    onClose,
  ]);

  const handleSchedulePublish = useCallback(async () => {
    if (scheduling || publishing || generating) return;
    if (!content.trim()) {
      notify("error", "請先生成或輸入帖文內容");
      return;
    }
    if (isOverLimit) {
      notify("error", `最終帖文長度 ${charCount} 字元，不可超過 500 字元`);
      return;
    }
    const parsedMs = Date.parse(scheduleDateTime);
    if (!Number.isFinite(parsedMs)) {
      notify("error", "請選擇有效的排程發佈時間");
      return;
    }
    setScheduling(true);
    try {
      const scheduledForIso = new Date(parsedMs).toISOString();
      await api.createScheduledPost({
        scheduled_for: scheduledForIso,
        content,
        channel_id: shoppingChannel?.id ?? null,
        feed_item_id: null,
        flipp_flyer_id: flyer.id,
        media_type: "TEXT",
        image_url: null,
        image_urls: [],
        link_attachment: linkPreview.activeLinkAttachment,
        topic_tag: topicTag.trim() || DEFAULT_TOPIC_TAG,
        source_url: trimmedSourceUrl || null,
        include_source_url: appendLinkToMainBody,
        link_in_first_reply: effectiveLinkInFirstReply,
      });
      notify(
        "success",
        `已將 Flyer 帖文加入排程佇列（預計 ${formatVancouverTime(scheduledForIso)} 溫哥華時間）`
      );
      onPublished({ publishedFlyerIds: [] });
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "加入排程發佈失敗");
    } finally {
      setScheduling(false);
    }
  }, [
    scheduling,
    publishing,
    generating,
    content,
    isOverLimit,
    charCount,
    scheduleDateTime,
    shoppingChannel?.id,
    flyer.id,
    linkPreview.activeLinkAttachment,
    topicTag,
    trimmedSourceUrl,
    appendLinkToMainBody,
    effectiveLinkInFirstReply,
    notify,
    onPublished,
    onClose,
  ]);

  // Keyboard shortcuts: Esc to close, Cmd/Ctrl+Enter to publish
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (quickPickOpen) {
          setQuickPickOpen(false);
          return;
        }
        if (!publishing && !scheduling && !generating) {
          onClose();
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !generating) {
        e.preventDefault();
        void handlePublish();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [quickPickOpen, publishing, scheduling, generating, onClose, handlePublish]);

  const shouldRenderPreview = isDesktop || mobilePane === "preview";

  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-[2px] p-0 sm:p-6">
      <div className="animate-yvr-modal flex max-h-[95dvh] sm:max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-3xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 sm:px-5 py-3">
          <div className="flex items-center gap-2 min-w-0">
            {flyer.merchant_logo && (
              <img
                src={flyer.merchant_logo}
                alt=""
                className="h-5 w-5 shrink-0 rounded-xs object-contain"
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
            )}
            <h2 className="truncate text-sm sm:text-base font-semibold text-slate-900">
              編輯並發佈 Flyer 帖文
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="inline-flex lg:hidden rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setMobilePane("edit")}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  mobilePane === "edit"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                編輯
              </button>
              <button
                type="button"
                onClick={() => setMobilePane("preview")}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  mobilePane === "preview"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                預覽
              </button>
            </div>
            <button
              type="button"
              disabled={publishing || generating}
              onClick={onClose}
              title="關閉"
              aria-label="關閉"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="grid flex-1 grid-cols-1 gap-4 sm:gap-5 overflow-y-auto overscroll-contain p-3.5 sm:p-5 lg:grid-cols-12">
          {/* Left: Flyer-specific Controls & Post Editor */}
          <div
            className={`min-w-0 space-y-3.5 lg:col-span-7 ${
              mobilePane === "preview" ? "hidden lg:block" : ""
            }`}
          >
            {/* Store & Date Range Period */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-5">
                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-600">
                  <Store className="h-3.5 w-3.5" /> 商店
                </label>
                <input
                  type="text"
                  value={merchant}
                  onChange={(e) => setMerchant(e.target.value)}
                  placeholder="例如 T&T Supermarket"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 sm:py-2 text-base sm:text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-7">
                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-600">
                  <Calendar className="h-3.5 w-3.5" /> 優惠期
                </label>
                <div className="grid grid-cols-1 gap-1.5 min-[360px]:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] min-[360px]:items-center">
                  <input
                    type="date"
                    aria-label="優惠開始日期"
                    value={startDate}
                    onChange={(e) => {
                      const next = e.target.value;
                      setStartDate(next);
                      if (endDate && next && next > endDate) {
                        setEndDate(next);
                      }
                    }}
                    className="w-full min-w-0 rounded-xl border border-slate-300 bg-white px-2 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                  <span className="hidden min-[360px]:inline shrink-0 text-center text-xs text-slate-400">
                    至
                  </span>
                  <input
                    type="date"
                    aria-label="優惠結束日期"
                    value={endDate}
                    min={startDate || undefined}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="w-full min-w-0 rounded-xl border border-slate-300 bg-white px-2 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Product Checklist (always expanded; chunked rendering for smooth 100-200+ item scrolling) */}
            <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-slate-800">產品清單</span>
                  <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">
                    已勾選 {selectedIds.size}
                    {items.length > 0 ? ` / ${items.length}` : ""} 項
                  </span>
                </div>

                <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
                  {selectedIds.size > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setShowSelectedOnly((v) => !v)}
                        title={showSelectedOnly ? "顯示全部產品" : "只看已勾選"}
                        aria-label={showSelectedOnly ? "顯示全部產品" : "只看已勾選"}
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                          showSelectedOnly
                            ? "border-indigo-500 bg-indigo-600 text-white"
                            : "border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50"
                        }`}
                      >
                        <ListChecks className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={handleClearSelected}
                        title="清除已勾選"
                        aria-label="清除已勾選"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Eraser className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => handleTogglePerPoundNote(!includePerPoundNote)}
                    aria-pressed={includePerPoundNote}
                    title={
                      includePerPoundNote
                        ? "已啟用：加入「（部份產品以每磅計算）」註明"
                        : "加入「（部份產品以每磅計算）」註明"
                    }
                    aria-label="加入「（部份產品以每磅計算）」註明"
                    className={`inline-flex h-7 items-center justify-center rounded-lg border px-2 font-mono text-[11px] font-semibold transition ${
                      includePerPoundNote
                        ? "border-indigo-600 bg-indigo-600 text-white"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                    }`}
                  >
                    lb
                  </button>

                  {items.length > 0 && (
                    <div ref={quickPickMenuRef} className="relative">
                      <button
                        type="button"
                        onClick={() => setQuickPickOpen((o) => !o)}
                        title="快速勾選（封面主打／優惠比率最高／超值低價／隨機挑選）"
                        aria-label="快速勾選"
                        className="inline-flex h-7 items-center gap-0.5 rounded-lg border border-indigo-200 bg-white px-1.5 text-indigo-700 hover:bg-indigo-50"
                      >
                        <Wand2 className="h-3.5 w-3.5" />
                        <ChevronDown
                          className={`h-3 w-3 transition-transform ${quickPickOpen ? "rotate-180" : ""}`}
                        />
                      </button>

                      {quickPickOpen && (
                        <div className="absolute right-0 z-20 mt-1 w-56 max-w-[calc(100vw-3rem)] overflow-hidden rounded-xl border border-slate-200 bg-white pb-1 shadow-lg">
                          <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-3 py-2">
                            <span className="text-[11px] font-medium text-slate-600">勾選數量</span>
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                inputMode="numeric"
                                aria-label="快速勾選數量"
                                value={quickPickCountInput}
                                onChange={(e) =>
                                  setQuickPickCountInput(
                                    e.target.value.replace(/\D/g, "").slice(0, 2)
                                  )
                                }
                                onBlur={commitQuickPickCount}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.currentTarget.blur();
                                  }
                                }}
                                placeholder={String(DEFAULT_QUICK_PICK_COUNT)}
                                className="w-12 rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-center font-mono text-xs font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none"
                              />
                              <span className="text-[11px] text-slate-500">項</span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleQuickPick("cover")}
                            className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs text-slate-700 hover:bg-indigo-50/70"
                          >
                            <Award className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900">封面主打</p>
                              <p className="text-[10px] text-slate-500">
                                傳單頭版大圖主打前 {effectiveQuickPickCount} 項
                              </p>
                            </div>
                          </button>

                          <button
                            type="button"
                            disabled={discountItemCount === 0}
                            onClick={() => handleQuickPick("discount")}
                            className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs text-slate-700 hover:bg-indigo-50/70 disabled:opacity-45 disabled:hover:bg-white"
                          >
                            <Percent className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900">
                                優惠比率最高
                                {discountItemCount > 0 && (
                                  <span className="ml-1 font-normal text-emerald-700">
                                    ({discountItemCount})
                                  </span>
                                )}
                              </p>
                              <p className="text-[10px] text-slate-500">
                                {discountItemCount > 0
                                  ? `折扣 % 最高前 ${Math.min(effectiveQuickPickCount, discountItemCount)} 項`
                                  : "此傳單未標示折扣 %"}
                              </p>
                            </div>
                          </button>

                          <button
                            type="button"
                            disabled={pricedItemCount === 0}
                            onClick={() => handleQuickPick("lowest_price")}
                            className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs text-slate-700 hover:bg-indigo-50/70 disabled:opacity-45 disabled:hover:bg-white"
                          >
                            <DollarSign className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-600" />
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900">超值低價</p>
                              <p className="text-[10px] text-slate-500">
                                特價金額最低前 {effectiveQuickPickCount} 項
                              </p>
                            </div>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleQuickPick("random")}
                            className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs text-slate-700 hover:bg-indigo-50/70"
                          >
                            <Shuffle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-600" />
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900">隨機挑選</p>
                              <p className="text-[10px] text-slate-500">
                                隨機抽取 {effectiveQuickPickCount} 項特價產品
                              </p>
                            </div>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={loadingItems}
                    onClick={() => void loadFlyerItems(true)}
                    title="重新載入產品清單"
                    aria-label="重新載入產品清單"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-800 disabled:opacity-40"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingItems ? "animate-spin" : ""}`} />
                  </button>

                  <button
                    type="button"
                    disabled={generating || loadingItems || !merchant.trim()}
                    onClick={() => void handleGenerate()}
                    title={
                      content.trim()
                        ? `重新生成${selectedIds.size > 0 ? `（${selectedIds.size} 項）` : ""}`
                        : `生成帖文${selectedIds.size > 0 ? `（${selectedIds.size} 項）` : ""}`
                    }
                    aria-label={content.trim() ? "重新生成" : "生成帖文"}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-xs transition hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50"
                  >
                    {generating ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {/* Product Search & Sort */}
              {items.length > 1 && (
                <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
                  <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={itemSearch}
                      onChange={(e) => setItemSearch(e.target.value)}
                      placeholder="搜尋產品名稱、品牌或價格..."
                      className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-7 py-1.5 text-base sm:text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
                    />
                    {itemSearch && (
                      <button
                        type="button"
                        onClick={() => setItemSearch("")}
                        aria-label="清除搜尋"
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="inline-flex w-full sm:w-auto shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5">
                    <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <select
                      aria-label="產品排序方式"
                      value={itemSort}
                      onChange={(e) => handleItemSortChange(e.target.value as ProductSortKey)}
                      className="min-w-0 flex-1 sm:flex-none bg-transparent text-xs font-medium text-slate-700 focus:outline-none"
                    >
                      <option value="cover">封面優先</option>
                      <option value="discount_desc">優惠比率高至低</option>
                      <option value="price_asc">價格低至高</option>
                      <option value="price_desc">價格高至低</option>
                      <option value="selected_first">已勾選優先</option>
                      <option value="name_asc">名稱 A–Z</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Chunked Checklist Box */}
              <div
                ref={listScrollRef}
                onScroll={handleChecklistScroll}
                className="max-h-56 overflow-y-auto rounded-xl border border-slate-200/90 bg-white divide-y divide-slate-100"
              >
                {loadingItems ? (
                  <div className="flex items-center justify-center py-8 text-xs text-slate-500">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-600" />
                    載入傳單特價商品清單中...
                  </div>
                ) : items.length === 0 ? (
                  <div className="px-3 py-6 text-center text-xs text-slate-400">
                    此傳單未提供個別商品清單，仍可直接點擊右上方 ✨ 生成傳單簡介帖文。
                  </div>
                ) : filteredItems.length === 0 ? (
                  <div className="px-3 py-6 text-center text-xs text-slate-400">
                    找不到符合條件的商品
                  </div>
                ) : (
                  <>
                    {visibleItems.map((item) => {
                      const checked = selectedIds.has(item.id);
                      const hasDiscountOnly =
                        Boolean(item.discountPct) &&
                        (item.priceNum === null || item.priceNum === undefined);
                      return (
                        <label
                          key={item.id}
                          className={`flex items-center gap-2 sm:gap-2.5 px-2.5 py-2 cursor-pointer select-none transition ${
                            checked ? "bg-indigo-50/70" : "hover:bg-slate-50"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleItem(item.id)}
                            className="h-4 w-4 shrink-0 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          {item.imageUrl && (
                            <img
                              src={item.imageUrl}
                              alt=""
                              loading="lazy"
                              className="h-8 w-8 shrink-0 rounded border border-slate-100 bg-white object-contain"
                              onError={(e) => {
                                e.currentTarget.style.display = "none";
                              }}
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-medium text-slate-800 leading-snug break-words [overflow-wrap:anywhere]">
                              {item.name}
                            </p>
                            {item.saleStory && (
                              <p className="text-[10px] text-slate-500 truncate">
                                {item.saleStory}
                              </p>
                            )}
                          </div>
                          {item.priceDisplay && (
                            <span
                              className={`max-w-[44%] sm:max-w-none truncate shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] sm:text-[11px] font-semibold ${
                                hasDiscountOnly
                                  ? "bg-emerald-50 border-emerald-200/80 text-emerald-800"
                                  : "bg-amber-50 border-amber-200/70 text-amber-900"
                              }`}
                              title={item.priceDisplay}
                            >
                              {item.priceDisplay}
                            </span>
                          )}
                        </label>
                      );
                    })}
                    {remainingHiddenCount > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setVisibleCount((c) =>
                            Math.min(filteredItems.length, c + VISIBLE_ITEMS_STEP)
                          )
                        }
                        className="w-full py-2 text-center text-[11px] font-medium text-indigo-700 hover:bg-indigo-50/70"
                      >
                        載入更多商品（尚餘 {remainingHiddenCount} 項）
                      </button>
                    )}
                  </>
                )}
              </div>

              {selectedIds.size > 8 && (
                <p className="pt-0.5 text-[11px] font-medium text-amber-700">
                  已勾選 {selectedIds.size} 項（建議 3–8 項，避免精簡過度）
                </p>
              )}
            </div>

            {/* Post Body Textarea + Capacity Bar + Version History */}
            <div className="space-y-1.5">
              <CharCapacityBar
                label="帖文內容"
                charCount={charCount}
                versionCount={history.versionCount}
                versionIndex={history.versionIndex}
                canStepPrev={history.canStepPrev}
                canStepNext={history.canStepNext}
                onStepPrev={() => {
                  const prev = history.stepPrev();
                  if (prev !== null) setContent(prev);
                }}
                onStepNext={() => {
                  const next = history.stepNext();
                  if (next !== null) setContent(next);
                }}
                copyText={finalPreviewText.trim() || content.trim()}
                onCopied={() => notify("success", "已複製帖文內容")}
              />
              <textarea
                rows={7}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="勾選上方產品並點擊 ✨ 生成帖文，或直接在此編輯內容..."
                className={`w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm leading-relaxed focus:outline-none ${
                  isOverLimit
                    ? "border-rose-400 focus:border-rose-600"
                    : "border-slate-300 focus:border-slate-900"
                }`}
              />
            </div>

            {/* Shared Link Placement Bar */}
            <ComposerLinkBar
              url={sourceUrl}
              onUrlChange={setSourceUrl}
              includeUrl={includeSourceUrl}
              onIncludeUrlChange={setIncludeSourceUrl}
              linkInFirstReply={linkInFirstReply}
              onLinkInFirstReplyChange={setLinkInFirstReply}
              placeholder="https://flipp.com/..."
              notify={notify}
            />

            {/* Shared Topic Tag Combobox */}
            <TopicTagCombobox value={topicTag} onChange={setTopicTag} />
          </div>

          {/* Right: Live Threads Preview (skipped on mobile edit pane) */}
          {shouldRenderPreview && (
            <div className="min-w-0 lg:col-span-5">
              <ThreadsPreviewCard
                username={username}
                topicTag={topicTag}
                previewText={content.trim() ? deferredPreviewText : ""}
                emptyPlaceholder="勾選產品並點擊「生成帖文」後，內容將即時顯示於此..."
                effectiveMediaType="TEXT"
                firstUrlInText={firstUrlInText}
                activeLinkAttachment={linkPreview.activeLinkAttachment}
                activeLinkPreview={linkPreview.activeLinkPreview}
                loadingLinkPreview={linkPreview.loadingLinkPreview}
                isLinkDismissed={linkPreview.isLinkDismissed}
                linkPreviewImgFailed={linkPreview.linkPreviewImgFailed}
                linkPreviewFaviconFailed={linkPreview.linkPreviewFaviconFailed}
                onLinkPreviewImgError={() => linkPreview.setLinkPreviewImgFailed(true)}
                onLinkPreviewFaviconError={() => linkPreview.setLinkPreviewFaviconFailed(true)}
                onDismissLinkPreview={linkPreview.dismissLinkPreview}
                onRestoreLinkPreview={linkPreview.restoreLinkPreview}
                replyItems={previewReplyItems}
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 sm:px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:py-3">
          <span className="hidden sm:inline text-[11px] text-slate-400">
            Cmd/Ctrl+Enter 快速發佈
          </span>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {schedulePickerOpen && (
              <div className="flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 px-2 py-1.5">
                <CalendarClock className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                <input
                  type="datetime-local"
                  value={scheduleDateTime}
                  onChange={(e) => setScheduleDateTime(e.target.value)}
                  className="min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                />
                <button
                  type="button"
                  disabled={scheduling || publishing || generating || isOverLimit || !content.trim()}
                  onClick={() => void handleSchedulePublish()}
                  title={scheduling ? "排程中..." : "確認排程"}
                  aria-label={scheduling ? "排程中..." : "確認排程"}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white transition hover:bg-indigo-700 active:scale-95 disabled:opacity-50"
                >
                  {scheduling ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Check className="h-4 w-4" />
                  )}
                </button>
              </div>
            )}
            <button
              type="button"
              disabled={publishing || scheduling}
              onClick={onClose}
              title="取消"
              aria-label="取消"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 transition hover:bg-slate-100 active:scale-95 disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={publishing || scheduling || generating || isOverLimit || !content.trim()}
              onClick={() => {
                if (!schedulePickerOpen) {
                  setScheduleDateTime(toDateTimeLocalValue(undefined, 30));
                }
                setSchedulePickerOpen((v) => !v);
              }}
              title="排程發佈"
              aria-label="排程發佈"
              aria-expanded={schedulePickerOpen}
              className={`inline-flex h-9 w-9 items-center justify-center rounded-xl border transition active:scale-95 disabled:opacity-50 ${
                schedulePickerOpen
                  ? "border-indigo-500 bg-indigo-600 text-white"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
              }`}
            >
              <CalendarClock className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={publishing || scheduling || generating || isOverLimit || !content.trim()}
              onClick={() => void handlePublish()}
              title={
                publishing
                  ? "發佈中..."
                  : effectiveLinkInFirstReply
                    ? "發佈至 Threads（首則留言附連結）"
                    : "發佈至 Threads"
              }
              aria-label={
                effectiveLinkInFirstReply ? "發佈至 Threads（首則留言附連結）" : "發佈至 Threads"
              }
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white shadow-xs transition hover:bg-slate-800 active:scale-95 disabled:opacity-50"
            >
              {publishing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
