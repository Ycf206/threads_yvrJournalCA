import { useEffect, useRef, useState } from "react";
import { Check, Copy, CornerDownRight, ExternalLink, Link2, X } from "lucide-react";

interface ComposerLinkBarProps {
  url: string;
  onUrlChange: (url: string) => void;
  includeUrl: boolean;
  onIncludeUrlChange: (include: boolean) => void;
  linkInFirstReply: boolean;
  onLinkInFirstReplyChange: (inFirstReply: boolean) => void;
  placeholder?: string;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function ComposerLinkBar({
  url,
  onUrlChange,
  includeUrl,
  onIncludeUrlChange,
  linkInFirstReply,
  onLinkInFirstReplyChange,
  placeholder = "貼上或自訂網址（https://...），可放文末或首則留言",
  notify,
}: ComposerLinkBarProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const trimmed = url.trim();
  const effectiveFirstReply = Boolean(includeUrl && linkInFirstReply && trimmed);

  async function handleCopy() {
    if (!trimmed) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(trimmed);
      } else {
        const ta = document.createElement("textarea");
        ta.value = trimmed;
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
      notify("success", "已複製連結");
    } catch {
      notify("error", "複製連結失敗，請手動複製");
    }
  }

  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
          <Link2 className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <span>連結位置</span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
            {(
              [
                { id: "none", label: "不附連結" },
                { id: "body", label: "附於文末" },
                { id: "first_reply", label: "首則留言" },
              ] as const
            ).map((opt) => {
              const active =
                opt.id === "none"
                  ? !includeUrl || !trimmed
                  : opt.id === "body"
                    ? includeUrl && !linkInFirstReply && Boolean(trimmed)
                    : includeUrl && linkInFirstReply && Boolean(trimmed);
              const disabled = opt.id !== "none" && !trimmed;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    if (opt.id === "none") {
                      onIncludeUrlChange(false);
                      onLinkInFirstReplyChange(false);
                    } else if (opt.id === "body") {
                      onIncludeUrlChange(true);
                      onLinkInFirstReplyChange(false);
                    } else {
                      onIncludeUrlChange(true);
                      onLinkInFirstReplyChange(true);
                    }
                  }}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium transition disabled:opacity-40 ${
                    active
                      ? opt.id === "first_reply"
                        ? "bg-indigo-600 text-white shadow-2xs"
                        : "bg-slate-900 text-white shadow-2xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {trimmed && (
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => void handleCopy()}
                title={copied ? "已複製連結" : "複製連結"}
                aria-label="複製連結"
                className="rounded-md p-1 text-slate-400 hover:bg-slate-200/70 hover:text-indigo-600"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
              {/^https?:\/\//i.test(trimmed) && (
                <a
                  href={trimmed}
                  target="_blank"
                  rel="noreferrer"
                  title="開啟連結"
                  aria-label="開啟連結"
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-200/70 hover:text-indigo-600"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="relative flex items-center">
        <input
          type="url"
          value={url}
          onChange={(e) => {
            const nextVal = e.target.value;
            onUrlChange(nextVal);
            const nextTrimmed = nextVal.trim();
            if (!nextTrimmed) {
              onIncludeUrlChange(false);
            } else if (/^https?:\/\//i.test(nextTrimmed)) {
              onIncludeUrlChange(true);
            }
          }}
          placeholder={placeholder}
          className="w-full rounded-lg border border-slate-300 bg-white pl-3 pr-8 py-1.5 font-mono text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
        />
        {url && (
          <button
            type="button"
            onClick={() => {
              onUrlChange("");
              onIncludeUrlChange(false);
              onLinkInFirstReplyChange(false);
            }}
            title="清除網址"
            aria-label="清除網址"
            className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {effectiveFirstReply && (
        <p className="flex items-center gap-1 text-[11px] text-indigo-700">
          <CornerDownRight className="h-3 w-3 shrink-0" />
          主帖不放外部連結（保留 500 字空間與觸及率），發佈後自動於回覆貼上連結
        </p>
      )}
    </div>
  );
}
