import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Eraser,
  ExternalLink,
  ImagePlus,
  Link2,
  Loader2,
  Plane,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  type Channel,
  type FlightPostDraftItem,
  type FlightTripType,
} from "../../shared/types";
import { api } from "../api";
import { buildPreviewContent, extractFirstHttpUrl } from "../utils";
import { CharCapacityBar } from "./composer/CharCapacityBar";
import { ComposerMediaManager } from "./composer/ComposerMediaManager";
import { ThreadsPreviewCard, type PreviewReplyItem } from "./composer/ThreadsPreviewCard";
import {
  cleanupTempUploadKeys,
  useComposerMedia,
  useContentHistory,
  useIsDesktop,
} from "./composer/useComposerMedia";
import { useLinkPreview } from "./composer/useLinkPreview";

interface FlightEditorModalProps {
  item: FlightPostDraftItem;
  channels: Channel[];
  username: string | null;
  r2UploadsConfigured: boolean;
  onClose: () => void;
  onPublished: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

const FLIGHT_LINK_IN_FIRST_REPLY_STORAGE_KEY = "yvr_flight_editor_link_in_first_reply_v1";

function readFlightLinkInFirstReplyPref(): boolean {
  try {
    return window.localStorage.getItem(FLIGHT_LINK_IN_FIRST_REPLY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function findTravelChannel(channels: Channel[]): Channel | null {
  return (
    channels.find(
      (c) =>
        c.slug.toLowerCase() === "travel" ||
        c.slug.toLowerCase().includes("flight") ||
        c.name.includes("旅遊") ||
        c.name.includes("機票")
    ) ??
    channels[0] ??
    null
  );
}

function formatDurationZh(minutes: number | null | undefined): string {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h <= 0) return `${m} 分鐘`;
  if (m <= 0) return `${h} 小時`;
  return `${h} 小時 ${m} 分`;
}

export function FlightEditorModal({
  item,
  channels,
  username,
  r2UploadsConfigured,
  onClose,
  onPublished,
  notify,
}: FlightEditorModalProps) {
  const [bookingUrl, setBookingUrl] = useState(() => item.googleFlightsUrl ?? "");
  const [originCode, setOriginCode] = useState(() => item.originCode || "YVR");
  const [destinationLabel, setDestinationLabel] = useState(() => item.destinationLabel || "");
  const [tripType, setTripType] = useState<FlightTripType>(() => item.tripType);
  const [priceText, setPriceText] = useState(() => String(item.price || ""));
  const [airline, setAirline] = useState(() => item.airline ?? "");
  const [outboundDate, setOutboundDate] = useState(() => item.outboundDate ?? "");
  const [returnDate, setReturnDate] = useState(() => item.returnDate ?? "");
  const [stopsText, setStopsText] = useState(() =>
    item.stops === null || item.stops === undefined
      ? ""
      : item.stops === 0
        ? "直飛"
        : `轉機 ${item.stops} 次`
  );
  const [extraNotes, setExtraNotes] = useState(() => item.extraDetails ?? "");
  const [linkInFirstReply, setLinkInFirstReply] = useState<boolean>(() =>
    readFlightLinkInFirstReplyPref()
  );
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const [content, setContent] = useState("");
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [mobilePane, setMobilePane] = useState<"edit" | "preview">("edit");
  const [thumbFailed, setThumbFailed] = useState(false);

  const isDesktop = useIsDesktop();
  const defaultChannel = useMemo(() => findTravelChannel(channels), [channels]);
  const [selectedChannelId, setSelectedChannelId] = useState<string>(
    () => defaultChannel?.id ?? ""
  );
  const selectedChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) ?? defaultChannel,
    [channels, selectedChannelId, defaultChannel]
  );

  const history = useContentHistory("", 5);
  const media = useComposerMedia({ r2UploadsConfigured, notify });
  const cleanThumbUrl = item.thumbnail?.trim() ?? "";

  useEffect(() => {
    try {
      window.localStorage.setItem(
        FLIGHT_LINK_IN_FIRST_REPLY_STORAGE_KEY,
        linkInFirstReply ? "1" : "0"
      );
    } catch {
      // ignore storage errors
    }
  }, [linkInFirstReply]);

  const cleanBookingUrl = bookingUrl.trim();
  const effectiveLinkInFirstReply = Boolean(cleanBookingUrl && linkInFirstReply);
  const appendLinkToBody = Boolean(cleanBookingUrl && !linkInFirstReply);

  const finalPreviewText = useMemo(() => {
    if (!content.trim() && !appendLinkToBody) return "";
    return buildPreviewContent({
      body: content,
      channelName: selectedChannel?.name ?? null,
      includeSourceUrl: appendLinkToBody,
      sourceUrl: cleanBookingUrl || null,
    });
  }, [content, selectedChannel?.name, cleanBookingUrl, appendLinkToBody]);

  const deferredPreviewText = useDeferredValue(finalPreviewText);
  const charCount = finalPreviewText.length;
  const isOverLimit = charCount > 500;

  const effectiveMediaType: "TEXT" | "IMAGE" = media.images.length > 0 ? "IMAGE" : "TEXT";
  const firstUrlInText = useMemo(
    () => extractFirstHttpUrl(deferredPreviewText),
    [deferredPreviewText]
  );

  const linkPreview = useLinkPreview({
    detectedUrl: firstUrlInText,
    enabled: effectiveMediaType === "TEXT",
    fallbackTitle: `${originCode} → ${destinationLabel} ${tripType === "one_way" ? "單程" : "來回"} $${priceText} ${item.currency}`,
    fallbackImageUrl: cleanThumbUrl || null,
  });

  const previewReplyItems = useMemo<PreviewReplyItem[]>(
    () =>
      effectiveLinkInFirstReply
        ? [
            {
              key: "first-reply-flight-link",
              label: "首則留言連結",
              text: cleanBookingUrl,
              isLinkReply: true,
            },
          ]
        : [],
    [effectiveLinkInFirstReply, cleanBookingUrl]
  );

  const isThumbAttached = useMemo(
    () => Boolean(cleanThumbUrl && media.images.some((img) => img.url === cleanThumbUrl)),
    [cleanThumbUrl, media.images]
  );

  const handleAttachCoverImage = useCallback(() => {
    if (!/^https?:\/\//i.test(cleanThumbUrl)) return;
    if (isThumbAttached) {
      notify("info", "目的地封面圖已加入帖文圖片中");
      return;
    }
    media.setImages((prev) => [
      {
        id: `flight-${item.id}-${Date.now()}`,
        url: cleanThumbUrl,
        r2Key: null,
        sizeKb: null,
      },
      ...prev.filter((img) => img.url !== cleanThumbUrl),
    ]);
    notify("success", "已將目的地封面圖加入帖文");
  }, [cleanThumbUrl, isThumbAttached, item.id, media, notify]);

  function handleResetForm() {
    media.handleClearAllImages();
    setBookingUrl(item.googleFlightsUrl ?? "");
    setOriginCode(item.originCode || "YVR");
    setDestinationLabel(item.destinationLabel || "");
    setTripType(item.tripType);
    setPriceText(String(item.price || ""));
    setAirline(item.airline ?? "");
    setOutboundDate(item.outboundDate ?? "");
    setReturnDate(item.returnDate ?? "");
    setStopsText(
      item.stops === null || item.stops === undefined
        ? ""
        : item.stops === 0
          ? "直飛"
          : `轉機 ${item.stops} 次`
    );
    setExtraNotes(item.extraDetails ?? "");
    setContent("");
    setThumbFailed(false);
    history.resetHistory("");
    linkPreview.resetDismissed();
  }

  const handleGenerate = useCallback(async () => {
    const parsedPrice = Number(priceText.replace(/[^0-9.]/g, ""));
    if (!destinationLabel.trim() || !Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      notify("error", "請輸入有效的目的地與參考票價");
      return;
    }

    const stopsParsed = (() => {
      const s = stopsText.trim();
      if (!s) return item.stops;
      if (/直飛|nonstop|0/i.test(s)) return 0;
      const m = s.match(/(\d+)/);
      return m ? Number(m[1]) : item.stops;
    })();

    setGenerating(true);
    try {
      const res = await api.generateFlightPost({
        item: {
          ...item,
          originCode: originCode.trim().toUpperCase() || "YVR",
          destinationLabel: destinationLabel.trim(),
          tripType,
          price: Math.round(parsedPrice),
          airline: airline.trim() || null,
          outboundDate: outboundDate.trim() || null,
          returnDate: tripType === "round_trip" ? returnDate.trim() || null : null,
          stops: stopsParsed,
          googleFlightsUrl: cleanBookingUrl || item.googleFlightsUrl,
          extraDetails: extraNotes.trim() || null,
        },
        channelId: selectedChannel?.id ?? null,
        customInstruction: extraNotes.trim() || undefined,
      });
      const generatedBody = res.content ?? res.draft?.content ?? "";
      history.recordVersion(content, generatedBody);
      setContent(generatedBody);
      notify("success", `已透過 ${res.model} 生成優惠機票帖文`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setGenerating(false);
    }
  }, [
    priceText,
    destinationLabel,
    stopsText,
    item,
    originCode,
    tripType,
    airline,
    outboundDate,
    returnDate,
    cleanBookingUrl,
    extraNotes,
    selectedChannel?.id,
    history,
    content,
    notify,
  ]);

  const handlePublish = useCallback(async () => {
    if (publishing || media.uploadingImage) return;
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
      const finalMediaType = media.images.length > 0 ? "IMAGE" : "TEXT";
      const finalUrls = finalMediaType === "IMAGE" ? media.images.map((img) => img.url) : [];

      const res = await api.publishDirectPost({
        content,
        channel_id: selectedChannel?.id ?? null,
        feed_item_id: null,
        media_type: finalMediaType,
        image_url: finalUrls[0] ?? null,
        image_urls: finalUrls,
        link_attachment: finalMediaType === "TEXT" ? linkPreview.activeLinkAttachment : null,
        topic_tag: selectedChannel?.default_topic_tag || DEFAULT_TOPIC_TAG,
        source_url: cleanBookingUrl || null,
        include_source_url: appendLinkToBody,
        link_in_first_reply: effectiveLinkInFirstReply,
      });

      media.markCommitted();
      if (finalMediaType !== "IMAGE") {
        cleanupTempUploadKeys(media.images.map((img) => img.r2Key));
      }
      media.setImages([]);

      const replyErrors = res.replyErrors ?? [];
      if (replyErrors.length > 0) {
        notify("error", `主帖已發佈，但首則留言連結發佈失敗：${replyErrors[0]}`);
      } else if (res.linkReplyPublished) {
        notify("success", "已發佈機票優惠帖文至 Threads，並於首則留言附上查詢連結！");
      } else {
        notify(
          "success",
          finalUrls.length >= 2
            ? `已發佈機票多圖輪播帖文（${finalUrls.length} 張）至 Threads！`
            : "已發佈機票優惠帖文至 Threads！"
        );
      }
      onPublished();
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "發佈至 Threads 失敗");
    } finally {
      setPublishing(false);
    }
  }, [
    publishing,
    media,
    content,
    isOverLimit,
    charCount,
    selectedChannel?.id,
    selectedChannel?.default_topic_tag,
    linkPreview.activeLinkAttachment,
    cleanBookingUrl,
    appendLinkToBody,
    effectiveLinkInFirstReply,
    notify,
    onPublished,
    onClose,
  ]);

  const hasUnsavedChanges = Boolean(content.trim()) || media.images.length > 0;
  const forceCloseModal = useCallback(() => {
    cleanupTempUploadKeys(media.imagesRef.current.map((img) => img.r2Key));
    onClose();
  }, [media, onClose]);

  const requestCloseModal = useCallback(() => {
    if (publishing || generating || media.uploadingImage) return;
    if (hasUnsavedChanges && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    forceCloseModal();
  }, [
    publishing,
    generating,
    media.uploadingImage,
    hasUnsavedChanges,
    confirmDiscard,
    forceCloseModal,
  ]);

  useEffect(() => {
    if (confirmDiscard) setConfirmDiscard(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, media.images]);

  const handlePublishRef = useRef(handlePublish);
  handlePublishRef.current = handlePublish;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !publishing && !generating && !media.uploadingImage) {
        e.preventDefault();
        requestCloseModal();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !generating) {
        e.preventDefault();
        void handlePublishRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [publishing, generating, media.uploadingImage, requestCloseModal]);

  const shouldRenderPreview = isDesktop || mobilePane === "preview";
  const durLabel = formatDurationZh(item.durationMinutes);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4"
      onPaste={(e) => {
        media.handlePasteImages(e);
      }}
    >
      <div className="animate-yvr-modal flex max-h-[95dvh] sm:max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-3xl sm:rounded-2xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
              <Plane className="h-4 w-4" />
            </div>
            <h2 className="truncate text-sm sm:text-base font-bold text-slate-900">
              優惠機票帖文生成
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
              onClick={handleResetForm}
              title="重設航班與帖文欄位"
              aria-label="重設航班與帖文欄位"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={publishing || generating}
              onClick={requestCloseModal}
              title="關閉"
              aria-label="關閉"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 sm:p-5">
          <div className="grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12">
            {/* Left: Imported Flight Summary + Editable Form + Editor */}
            <div
              className={`min-w-0 space-y-3.5 lg:col-span-7 ${
                mobilePane === "preview" ? "hidden lg:block" : ""
              }`}
            >
              {/* Quick Flight Reference Strip */}
              <div className="flex items-center gap-3 rounded-xl border border-sky-200 bg-sky-50/70 p-2.5">
                {cleanThumbUrl && !thumbFailed && (
                  <img
                    src={cleanThumbUrl}
                    alt={destinationLabel}
                    onError={() => setThumbFailed(true)}
                    className="h-14 w-14 shrink-0 rounded-lg border border-sky-200/80 bg-white object-cover"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="inline-flex items-center rounded-md bg-sky-600 px-1.5 py-0.5 text-[11px] font-bold text-white">
                      {tripType === "one_way" ? "單程" : "來回"}
                    </span>
                    <span className="font-bold text-slate-900">
                      {originCode} → {destinationLabel}
                    </span>
                    <span className="font-mono font-bold text-emerald-700">
                      {item.currency} ${Number(priceText || item.price).toLocaleString("en-CA")}
                    </span>
                    {item.priceInsights?.priceLevel === "low" && (
                      <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                        低於平常價
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                    {airline && <span>{airline}</span>}
                    {stopsText && <span>· {stopsText}</span>}
                    {durLabel && <span>· {durLabel}</span>}
                    {item.priceInsights?.typicalPriceRange && (
                      <span className="text-slate-500">
                        · 均價 ${item.priceInsights.typicalPriceRange[0]}–$
                        {item.priceInsights.typicalPriceRange[1]}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {cleanThumbUrl && (
                    <button
                      type="button"
                      onClick={handleAttachCoverImage}
                      title={isThumbAttached ? "封面圖已加入帖文" : "將目的地封面圖加入帖文"}
                      aria-label="將目的地封面圖加入帖文"
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                        isThumbAttached
                          ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                          : "border-sky-300 bg-white text-sky-700 hover:bg-sky-100"
                      }`}
                    >
                      <ImagePlus className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {cleanBookingUrl && (
                    <a
                      href={cleanBookingUrl}
                      target="_blank"
                      rel="noreferrer"
                      title="開啟 Google Flights 核實票價"
                      aria-label="開啟 Google Flights 核實票價"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>

              {/* Channel + Link Placement */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">發佈分台</label>
                  <select
                    value={selectedChannel?.id ?? ""}
                    onChange={(e) => setSelectedChannelId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base sm:text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none"
                  >
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.icon} {ch.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label className="flex items-center gap-1 text-xs font-medium text-slate-700">
                      <Link2 className="h-3.5 w-3.5 text-slate-500" />
                      查詢連結位置
                    </label>
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                      <button
                        type="button"
                        disabled={!cleanBookingUrl}
                        onClick={() => setLinkInFirstReply(false)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-40 ${
                          !linkInFirstReply
                            ? "bg-slate-900 text-white shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        附於文末
                      </button>
                      <button
                        type="button"
                        disabled={!cleanBookingUrl}
                        onClick={() => setLinkInFirstReply(true)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-40 ${
                          linkInFirstReply
                            ? "bg-sky-600 text-white shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        首則留言
                      </button>
                    </div>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      type="url"
                      value={bookingUrl}
                      onChange={(e) => setBookingUrl(e.target.value)}
                      placeholder="https://www.google.com/travel/flights..."
                      className="w-full rounded-xl border border-slate-300 bg-white pl-3 pr-8 py-2 font-mono text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                    {bookingUrl && (
                      <button
                        type="button"
                        onClick={() => setBookingUrl("")}
                        title="清除連結"
                        className="absolute right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Structured Flight Fields */}
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">即時航班結構化資料</span>
                  <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                    <button
                      type="button"
                      onClick={() => setTripType("round_trip")}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
                        tripType === "round_trip"
                          ? "bg-sky-600 text-white"
                          : "text-slate-500 hover:text-slate-900"
                      }`}
                    >
                      來回
                    </button>
                    <button
                      type="button"
                      onClick={() => setTripType("one_way")}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
                        tripType === "one_way"
                          ? "bg-sky-600 text-white"
                          : "text-slate-500 hover:text-slate-900"
                      }`}
                    >
                      單程
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-500">
                      出發機場
                    </label>
                    <input
                      type="text"
                      value={originCode}
                      onChange={(e) => setOriginCode(e.target.value.toUpperCase())}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-500">
                      目的地
                    </label>
                    <input
                      type="text"
                      value={destinationLabel}
                      onChange={(e) => setDestinationLabel(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-500">
                      票價 ({item.currency})
                    </label>
                    <input
                      type="text"
                      value={priceText}
                      onChange={(e) => setPriceText(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-500">
                      出發日期
                    </label>
                    <input
                      type="text"
                      value={outboundDate}
                      onChange={(e) => setOutboundDate(e.target.value)}
                      placeholder="YYYY-MM-DD"
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  {tripType === "round_trip" && (
                    <div>
                      <label className="mb-0.5 block text-[11px] font-medium text-slate-500">
                        回程日期
                      </label>
                      <input
                        type="text"
                        value={returnDate}
                        onChange={(e) => setReturnDate(e.target.value)}
                        placeholder="YYYY-MM-DD"
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                  )}
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-500">
                      航空 / 轉機
                    </label>
                    <input
                      type="text"
                      value={[airline, stopsText].filter(Boolean).join(" · ")}
                      onChange={(e) => {
                        const parts = e.target.value.split("·").map((p) => p.trim());
                        setAirline(parts[0] ?? "");
                        if (parts.length > 1) setStopsText(parts.slice(1).join(" · "));
                      }}
                      placeholder="例：Air Canada · 直飛"
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Extra AI Instruction */}
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-700">
                    補充說明／生成指示（選填）
                  </label>
                  {extraNotes && (
                    <button
                      type="button"
                      onClick={() => setExtraNotes("")}
                      className="text-[11px] text-slate-400 hover:text-slate-700"
                    >
                      清除
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={extraNotes}
                  onChange={(e) => setExtraNotes(e.target.value)}
                  placeholder="例：強調賞櫻季直飛、提醒 Basic 票價不含託運行李..."
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {/* Post Content + Capacity Bar + Unified Generate Button */}
              <div className="space-y-1.5">
                <CharCapacityBar
                  label="帖文正文"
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
                  rightSlot={
                    <div className="flex items-center gap-1">
                      {content && (
                        <button
                          type="button"
                          onClick={() => {
                            history.recordVersion(content, "");
                            setContent("");
                          }}
                          title="清空內文"
                          aria-label="清空內文"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-400 hover:bg-slate-50 hover:text-slate-700"
                        >
                          <Eraser className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={generating || !destinationLabel.trim()}
                        onClick={() => void handleGenerate()}
                        title={content.trim() ? "重新生成機票帖文" : "AI 生成機票帖文"}
                        aria-label={content.trim() ? "重新生成機票帖文" : "AI 生成機票帖文"}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-sky-600 to-indigo-600 text-white shadow-xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95 disabled:opacity-50"
                      >
                        {generating ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  }
                />
                <textarea
                  rows={6}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="點擊右上 ✨ 生成或自行輸入機票優惠正文..."
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm leading-relaxed focus:outline-none ${
                    isOverLimit
                      ? "border-rose-400 focus:border-rose-600"
                      : "border-slate-300 focus:border-slate-900"
                  }`}
                />
              </div>

              {/* Compact attached-image strip (default empty; user can attach cover or upload screenshots) */}
              <ComposerMediaManager
                variant="compactStrip"
                images={media.images}
                uploadingImage={media.uploadingImage}
                uploadingCount={media.uploadingCount}
                r2UploadsConfigured={r2UploadsConfigured}
                suggestedImageUrl={cleanThumbUrl || null}
                onAddSuggestedImage={handleAttachCoverImage}
                onSelectFiles={media.handleImageFilesSelected}
                onRemoveImage={media.handleRemoveImage}
                onMoveImage={media.handleMoveImage}
                onClearAllImages={media.handleClearAllImages}
              />
            </div>

            {/* Right: Live Threads Preview */}
            {shouldRenderPreview && (
              <div className="min-w-0 lg:col-span-5">
                <ThreadsPreviewCard
                  username={username}
                  topicTag={selectedChannel?.default_topic_tag || DEFAULT_TOPIC_TAG}
                  previewText={deferredPreviewText}
                  emptyPlaceholder="已匯入即時航班資料，點擊 ✨ 生成或輸入內容即可即時預覽..."
                  effectiveMediaType={effectiveMediaType}
                  images={media.images}
                  failedImageIds={media.failedImageIds}
                  imgDimensions={media.imgDimensions}
                  onImageLoaded={media.setImgDimensions}
                  onImageError={(id) => {
                    media.markImageFailed(id);
                    media.setImgDimensions(null);
                  }}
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
                  onSwitchToLinkCard={media.handleClearAllImages}
                  switchToLinkCardTooltip="移除圖片並改用連結卡片"
                  onRestoreImage={
                    cleanThumbUrl && !isThumbAttached ? handleAttachCoverImage : undefined
                  }
                  restoreImageLabel="加入目的地封面圖"
                  replyItems={previewReplyItems}
                />
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5 sm:py-3">
          {confirmDiscard ? (
            <div className="flex w-full items-center justify-between gap-2 text-xs">
              <span className="font-medium text-amber-800">
                尚有未發佈的修改，確定要放棄離開嗎？
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  繼續編輯
                </button>
                <button
                  type="button"
                  onClick={forceCloseModal}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                >
                  放棄關閉
                </button>
              </div>
            </div>
          ) : (
            <>
              <span className="hidden sm:inline text-[11px] text-slate-400">
                Cmd/Ctrl+Enter 快速發佈 · 可直接貼上 Google Flights 票價截圖
              </span>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={publishing || generating}
                  onClick={requestCloseModal}
                  title="取消"
                  aria-label="取消"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 transition hover:bg-slate-100 active:scale-95 disabled:opacity-50"
                >
                  <X className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={
                    publishing || media.uploadingImage || isOverLimit || !content.trim()
                  }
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
            </>
          )}
        </div>
      </div>
    </div>
  );
}
