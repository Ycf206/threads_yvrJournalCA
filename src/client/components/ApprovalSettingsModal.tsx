import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  Loader2,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  EVENT_SOURCE_IDS,
  PRESET_TOPIC_TAGS,
  type ApprovalAutomationSettings,
  type DataSource,
} from "../../shared/types";
import { api } from "../api";

interface ApprovalSettingsModalProps {
  open: boolean;
  sources: DataSource[];
  geminiModel?: string;
  settings: ApprovalAutomationSettings;
  todayGeneratedCount: number;
  onClose: () => void;
  onSaved: (next: ApprovalAutomationSettings) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function ApprovalSettingsModal({
  open,
  sources,
  settings,
  todayGeneratedCount,
  onClose,
  onSaved,
  notify,
}: ApprovalSettingsModalProps) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>(settings.sourceIds);
  const [dailyLimitInput, setDailyLimitInput] = useState(String(settings.dailyLimit));
  const [includeSourceUrl, setIncludeSourceUrl] = useState(settings.includeSourceUrl);
  const [linkInFirstReply, setLinkInFirstReply] = useState(Boolean(settings.linkInFirstReply));
  const [topicTag, setTopicTag] = useState(settings.topicTag || DEFAULT_TOPIC_TAG);
  const [topicMenuOpen, setTopicMenuOpen] = useState(false);
  const [customInstruction, setCustomInstruction] = useState(settings.customInstruction);
  const [autoSaveState, setAutoSaveState] = useState<"idle" | "saving" | "saved">("idle");

  const debounceTimerRef = useRef<number | null>(null);
  const savedHideTimerRef = useRef<number | null>(null);
  const saveSeqRef = useRef(0);

  const feedSources = useMemo(
    () =>
      sources.filter((src) => !(EVENT_SOURCE_IDS as readonly string[]).includes(src.id)),
    [sources]
  );

  useEffect(() => {
    if (!open) return;
    setEnabled(settings.enabled);
    setSelectedSourceIds(settings.sourceIds);
    setDailyLimitInput(String(settings.dailyLimit));
    setIncludeSourceUrl(settings.includeSourceUrl);
    setLinkInFirstReply(Boolean(settings.linkInFirstReply));
    setTopicTag(settings.topicTag || DEFAULT_TOPIC_TAG);
    setCustomInstruction(settings.customInstruction);
    setTopicMenuOpen(false);
    setAutoSaveState("idle");
  }, [open, settings]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
      if (savedHideTimerRef.current) window.clearTimeout(savedHideTimerRef.current);
    };
  }, []);

  const persistSnapshot = useCallback(
    async (draft: {
      enabled: boolean;
      sourceIds: string[];
      dailyLimitRaw: string;
      includeSourceUrl: boolean;
      linkInFirstReply: boolean;
      topicTag: string;
      customInstruction: string;
    }) => {
      const parsedLimit = Number.parseInt(draft.dailyLimitRaw.trim(), 10);
      const dailyLimit = Number.isFinite(parsedLimit)
        ? Math.max(1, Math.min(50, parsedLimit))
        : settings.dailyLimit;
      const validIds = feedSources.map((s) => s.id);
      const cleanedSourceIds = draft.sourceIds.filter((id) => validIds.includes(id));
      const cleanedTopicTag = draft.topicTag.trim().slice(0, 80) || DEFAULT_TOPIC_TAG;
      const cleanedInstruction = draft.customInstruction.trim().slice(0, 1000);
      const effectiveFirstReply = draft.includeSourceUrl && draft.linkInFirstReply;

      const seq = ++saveSeqRef.current;
      setAutoSaveState("saving");
      try {
        await api.updateSettings({
          approvalAutoEnabled: draft.enabled,
          approvalSourceIds: cleanedSourceIds,
          approvalDailyLimit: dailyLimit,
          approvalIncludeSourceUrl: draft.includeSourceUrl,
          approvalLinkInFirstReply: effectiveFirstReply,
          approvalTopicTag: cleanedTopicTag,
          approvalCustomInstruction: cleanedInstruction,
        });

        const next: ApprovalAutomationSettings = {
          enabled: draft.enabled,
          sourceIds: cleanedSourceIds,
          dailyLimit,
          includeSourceUrl: draft.includeSourceUrl,
          linkInFirstReply: effectiveFirstReply,
          topicTag: cleanedTopicTag,
          customInstruction: cleanedInstruction,
        };
        onSaved(next);
        if (seq === saveSeqRef.current) {
          setAutoSaveState("saved");
          if (savedHideTimerRef.current) window.clearTimeout(savedHideTimerRef.current);
          savedHideTimerRef.current = window.setTimeout(() => setAutoSaveState("idle"), 1600);
        }
      } catch (err) {
        if (seq === saveSeqRef.current) {
          setAutoSaveState("idle");
        }
        notify("error", err instanceof Error ? err.message : "自動儲存審批設定失敗");
      }
    },
    [feedSources, notify, onSaved, settings.dailyLimit]
  );

  const schedulePersist = useCallback(
    (
      draft: {
        enabled: boolean;
        sourceIds: string[];
        dailyLimitRaw: string;
        includeSourceUrl: boolean;
        linkInFirstReply: boolean;
        topicTag: string;
        customInstruction: string;
      },
      immediate: boolean
    ) => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (immediate) {
        void persistSnapshot(draft);
        return;
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void persistSnapshot(draft);
      }, 500);
    },
    [persistSnapshot]
  );

  if (!open) return null;

  const currentDraft = (
    overrides?: Partial<{
      enabled: boolean;
      sourceIds: string[];
      dailyLimitRaw: string;
      includeSourceUrl: boolean;
      linkInFirstReply: boolean;
      topicTag: string;
      customInstruction: string;
    }>
  ) => ({
    enabled,
    sourceIds: selectedSourceIds,
    dailyLimitRaw: dailyLimitInput,
    includeSourceUrl,
    linkInFirstReply,
    topicTag,
    customInstruction,
    ...overrides,
  });

  function handleClose() {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
      void persistSnapshot(currentDraft());
    }
    onClose();
  }

  const selectedSet = new Set(selectedSourceIds);
  const availableSources = feedSources.filter((s) => !selectedSet.has(s.id));
  const whitelistedSources = feedSources.filter((s) => selectedSet.has(s.id));

  function updateSourceIds(nextIds: string[]) {
    setSelectedSourceIds(nextIds);
    schedulePersist(currentDraft({ sourceIds: nextIds }), true);
  }

  function addSourceToWhitelist(id: string) {
    if (selectedSourceIds.includes(id)) return;
    updateSourceIds([...selectedSourceIds, id]);
  }

  function removeSourceFromWhitelist(id: string) {
    updateSourceIds(selectedSourceIds.filter((x) => x !== id));
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4">
      <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <Bot className="h-4 w-4 shrink-0 text-indigo-600" />
            <h3 className="truncate text-sm sm:text-base font-bold text-slate-900">
              審批自動生成設定
            </h3>
            {autoSaveState !== "idle" && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                {autoSaveState === "saving" ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" /> 儲存中
                  </>
                ) : (
                  <>
                    <Check className="h-3 w-3 text-emerald-600" /> 已自動儲存
                  </>
                )}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={handleClose}
            title="關閉"
            aria-label="關閉"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">
          {/* Row 1: Auto Toggle (left) + Daily Limit (right) */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={enabled}
                aria-label="啟用自動生成"
                onChange={(e) => {
                  const next = e.target.checked;
                  setEnabled(next);
                  schedulePersist(currentDraft({ enabled: next }), true);
                }}
                className="sr-only peer"
              />
              <span className="relative h-5 w-9 shrink-0 rounded-full bg-slate-300 transition-colors peer-checked:bg-emerald-500 after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-checked:after:translate-x-4" />
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  enabled
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-slate-200 text-slate-600"
                }`}
              >
                {enabled ? "已啟用" : "未啟用"}
              </span>
            </label>

            <div className="flex items-center gap-2">
              <span className="font-medium text-slate-700 whitespace-nowrap">
                每日上限{" "}
                <span className="font-mono text-[11px] text-slate-500">
                  ({todayGeneratedCount}/{dailyLimitInput || settings.dailyLimit})
                </span>
              </span>
              <input
                type="text"
                inputMode="numeric"
                aria-label="每日自動生成上限"
                value={dailyLimitInput}
                onChange={(e) => {
                  const next = e.target.value.replace(/\D/g, "");
                  setDailyLimitInput(next);
                  schedulePersist(currentDraft({ dailyLimitRaw: next }), false);
                }}
                onBlur={() => {
                  const parsed = Number.parseInt(dailyLimitInput.trim(), 10);
                  const clamped = Number.isFinite(parsed)
                    ? Math.max(1, Math.min(50, parsed))
                    : settings.dailyLimit;
                  const normalized = String(clamped);
                  setDailyLimitInput(normalized);
                  schedulePersist(currentDraft({ dailyLimitRaw: normalized }), true);
                }}
                placeholder="50"
                className="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1 text-center font-mono text-base sm:text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Row 2: Dual-List Source Whitelist Transfer (Left: All Available -> Right: Whitelisted) */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-800">來源白名單</label>

            <div className="grid grid-cols-2 gap-2 sm:gap-3">
              {/* Left List: Available Sources */}
              <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
                <div className="flex items-center justify-between gap-1 border-b border-slate-100 bg-slate-50/80 px-2.5 py-1.5">
                  <span className="truncate text-[11px] font-semibold text-slate-700">
                    所有來源 ({availableSources.length})
                  </span>
                  <button
                    type="button"
                    disabled={availableSources.length === 0}
                    onClick={() => updateSourceIds(feedSources.map((s) => s.id))}
                    title="全部加入白名單"
                    aria-label="全部加入白名單"
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-35"
                  >
                    <ChevronsRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="h-52 overflow-y-auto overflow-x-hidden overscroll-contain divide-y divide-slate-100">
                  {availableSources.length === 0 ? (
                    <div className="py-8 text-center text-[11px] text-slate-400">
                      已全部加入白名單
                    </div>
                  ) : (
                    availableSources.map((src) => (
                      <div
                        key={src.id}
                        className="flex items-center justify-between gap-1.5 px-2 py-1.5 text-[11px] sm:text-xs hover:bg-slate-50"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-slate-800" title={src.name}>
                            {src.name}
                          </div>
                          {src.category && (
                            <span className="text-[10px] text-slate-400">{src.category}</span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => addSourceToWhitelist(src.id)}
                          title={`加入「${src.name}」至白名單`}
                          aria-label={`加入 ${src.name} 至白名單`}
                          className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                        >
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Right List: Whitelisted Sources */}
              <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-indigo-200/90 bg-indigo-50/20">
                <div className="flex items-center justify-between gap-1 border-b border-indigo-100 bg-indigo-50/70 px-2.5 py-1.5">
                  <button
                    type="button"
                    disabled={whitelistedSources.length === 0}
                    onClick={() => updateSourceIds([])}
                    title="全部移出白名單"
                    aria-label="全部移出白名單"
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-indigo-200 bg-white text-indigo-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-35"
                  >
                    <ChevronsLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="truncate text-[11px] font-semibold text-indigo-900">
                    白名單 ({whitelistedSources.length})
                  </span>
                </div>

                <div className="h-52 overflow-y-auto overflow-x-hidden overscroll-contain divide-y divide-indigo-100/80 bg-white">
                  {whitelistedSources.length === 0 ? (
                    <div className="py-8 px-2 text-center text-[11px] text-slate-400">
                      點左側箭頭加入白名單
                    </div>
                  ) : (
                    whitelistedSources.map((src) => (
                      <div
                        key={src.id}
                        className="flex items-center justify-between gap-1.5 px-2 py-1.5 text-[11px] sm:text-xs hover:bg-indigo-50/40"
                      >
                        <button
                          type="button"
                          onClick={() => removeSourceFromWhitelist(src.id)}
                          title={`從白名單移出「${src.name}」`}
                          aria-label={`從白名單移出 ${src.name}`}
                          className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-lg border border-indigo-200 bg-white text-indigo-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-slate-900" title={src.name}>
                            {src.name}
                          </div>
                          {src.category && (
                            <span className="text-[10px] text-indigo-500">{src.category}</span>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Row 3: Default Topic Tag */}
          <div className="relative">
            <label className="mb-1 block text-xs font-medium text-slate-700">預設主題標籤</label>
            <div className="relative flex items-center">
              <input
                type="text"
                role="combobox"
                aria-expanded={topicMenuOpen}
                value={topicTag}
                onFocus={() => setTopicMenuOpen(true)}
                onBlur={() => {
                  setTimeout(() => setTopicMenuOpen(false), 120);
                  schedulePersist(currentDraft(), true);
                }}
                onChange={(e) => {
                  const next = e.target.value;
                  setTopicTag(next);
                  schedulePersist(currentDraft({ topicTag: next }), false);
                }}
                placeholder={DEFAULT_TOPIC_TAG}
                className="w-full rounded-xl border border-slate-300 bg-white pl-2.5 pr-7 py-2 text-base sm:text-xs focus:border-slate-900 focus:outline-none"
              />
              <button
                type="button"
                tabIndex={-1}
                aria-label="展開預設主題標籤"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setTopicMenuOpen((o) => !o);
                }}
                className="absolute right-1 inline-flex h-6 w-6 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${topicMenuOpen ? "rotate-180" : ""}`}
                />
              </button>
            </div>
            {topicMenuOpen && (
              <div className="absolute left-0 right-0 z-20 mt-1 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
                {PRESET_TOPIC_TAGS.map((tag) => {
                  const active = topicTag.trim() === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setTopicTag(tag);
                        setTopicMenuOpen(false);
                        schedulePersist(currentDraft({ topicTag: tag }), true);
                      }}
                      className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-xs ${
                        active
                          ? "bg-slate-100 font-semibold text-slate-900"
                          : "text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <span>{tag}</span>
                      {active && <Check className="h-3.5 w-3.5 text-slate-900" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs">
            <span className="font-medium text-slate-700">原文連結預設位置</span>
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px]">
              {(
                [
                  { id: "none", label: "不附連結" },
                  { id: "body", label: "附於文末" },
                  { id: "first_reply", label: "首則留言" },
                ] as const
              ).map((opt) => {
                const current = !includeSourceUrl
                  ? "none"
                  : linkInFirstReply
                    ? "first_reply"
                    : "body";
                const active = current === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      const nextInclude = opt.id !== "none";
                      const nextFirstReply = opt.id === "first_reply";
                      setIncludeSourceUrl(nextInclude);
                      setLinkInFirstReply(nextFirstReply);
                      schedulePersist(
                        currentDraft({
                          includeSourceUrl: nextInclude,
                          linkInFirstReply: nextFirstReply,
                        }),
                        true
                      );
                    }}
                    className={`rounded-md px-2.5 py-1 font-medium transition ${
                      active
                        ? "bg-slate-900 text-white"
                        : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Row 4: Optional Custom Generation Requirement */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-800">
              自定義生成要求（選填）
            </label>
            <textarea
              rows={3}
              value={customInstruction}
              onChange={(e) => {
                const next = e.target.value;
                setCustomInstruction(next);
                schedulePersist(currentDraft({ customInstruction: next }), false);
              }}
              onBlur={() => schedulePersist(currentDraft(), true)}
              placeholder="輸入自動生成時的額外要求（將搭配資訊風格清單與過往帖文一起執行，例：優先整理重點條列與確切價格／日期）..."
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base sm:text-xs leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
