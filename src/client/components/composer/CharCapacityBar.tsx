import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Copy } from "lucide-react";

interface CharCapacityBarProps {
  label?: string;
  charCount: number;
  maxChars?: number;
  /** Optional version history controls for AI regenerations */
  versionCount?: number;
  versionIndex?: number;
  canStepPrev?: boolean;
  canStepNext?: boolean;
  onStepPrev?: () => void;
  onStepNext?: () => void;
  /** Optional text to copy via one-click copy icon button */
  copyText?: string;
  onCopied?: () => void;
  /** Optional right-side extra slot (e.g. direct Gemini generate icon button) */
  rightSlot?: React.ReactNode;
}

export function CharCapacityBar({
  label = "帖文內容",
  charCount,
  maxChars = 500,
  versionCount = 0,
  versionIndex = -1,
  canStepPrev = false,
  canStepNext = false,
  onStepPrev,
  onStepNext,
  copyText,
  onCopied,
  rightSlot,
}: CharCapacityBarProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isOverLimit = charCount > maxChars;
  const isNearLimit = !isOverLimit && charCount > Math.round(maxChars * 0.9);
  const pct = Math.min(100, Math.round((charCount / maxChars) * 100));
  const cleanCopyText = (copyText ?? "").trim();

  async function handleCopy() {
    if (!cleanCopyText) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cleanCopyText);
      } else {
        const ta = document.createElement("textarea");
        ta.value = cleanCopyText;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
      onCopied?.();
    } catch {
      // Ignore clipboard failures silently
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <label className="text-xs font-medium text-slate-600 shrink-0">{label}</label>
          {versionCount > 1 && onStepPrev && onStepNext && (
            <div
              className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 px-0.5 py-0.5 text-[10px] font-mono text-slate-600"
              title="切換 AI 生成版本記錄"
            >
              <button
                type="button"
                disabled={!canStepPrev}
                onClick={onStepPrev}
                title="上一版"
                aria-label="切換至上一版草稿"
                className="inline-flex h-5 w-5 items-center justify-center rounded-md text-slate-600 hover:bg-white hover:text-slate-900 disabled:opacity-30"
              >
                <ChevronLeft className="h-3 w-3" />
              </button>
              <span className="px-1 select-none">
                {versionIndex + 1}/{versionCount}
              </span>
              <button
                type="button"
                disabled={!canStepNext}
                onClick={onStepNext}
                title="下一版"
                aria-label="切換至下一版草稿"
                className="inline-flex h-5 w-5 items-center justify-center rounded-md text-slate-600 hover:bg-white hover:text-slate-900 disabled:opacity-30"
              >
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`text-xs font-mono ${
              isOverLimit
                ? "font-semibold text-rose-600"
                : isNearLimit
                  ? "font-medium text-amber-600"
                  : "text-slate-400"
            }`}
          >
            {charCount} / {maxChars}
            {isOverLimit && ` (+${charCount - maxChars})`}
          </span>
          {copyText !== undefined && (
            <button
              type="button"
              disabled={!cleanCopyText}
              onClick={() => void handleCopy()}
              title={copied ? "已複製帖文內容" : "複製帖文內容"}
              aria-label="複製帖文內容"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 hover:bg-slate-100 hover:text-indigo-600 disabled:opacity-35"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          {rightSlot}
        </div>
      </div>

      {/* Slim visual 500-char capacity meter */}
      <div className="h-1 w-full overflow-hidden rounded-full bg-slate-100">
        <div
          className={`h-full rounded-full transition-all duration-150 ${
            isOverLimit
              ? "bg-rose-500"
              : isNearLimit
                ? "bg-amber-500"
                : charCount > 0
                  ? "bg-indigo-500/80"
                  : "bg-transparent"
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
