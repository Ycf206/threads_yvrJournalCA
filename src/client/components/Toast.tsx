import { CheckCircle2, AlertCircle, Info, X } from "lucide-react";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastMessage {
  id: string;
  type: "success" | "error" | "info";
  text: string;
  action?: ToastAction;
}

export function ToastContainer({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-50 mx-auto flex max-w-md flex-col gap-2 md:inset-x-auto md:bottom-5 md:right-5 md:mx-0 md:w-[24rem]"
    >
      {toasts.map((toast) => {
        const style =
          toast.type === "success"
            ? "bg-slate-950/95 text-emerald-50 border-emerald-500/30 ring-1 ring-white/10"
            : toast.type === "error"
              ? "bg-rose-950/95 text-rose-50 border-rose-500/35 ring-1 ring-white/10"
              : "bg-slate-900/95 text-slate-50 border-slate-700/80 ring-1 ring-white/10";

        return (
          <div
            key={toast.id}
            className={`pointer-events-auto animate-yvr-toast flex items-center gap-2.5 rounded-2xl border px-3.5 py-3 text-xs sm:text-sm shadow-xl backdrop-blur-md ${style}`}
          >
            {toast.type === "success" && (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            )}
            {toast.type === "error" && (
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            )}
            {toast.type === "info" && (
              <Info className="h-4 w-4 shrink-0 text-sky-400" />
            )}
            <span className="flex-1 leading-relaxed break-words">{toast.text}</span>
            {toast.action && (
              <button
                type="button"
                onClick={() => {
                  toast.action?.onClick();
                  onDismiss(toast.id);
                }}
                className="shrink-0 rounded-lg bg-white/15 px-2.5 py-1 text-xs font-semibold text-white hover:bg-white/25 active:scale-95 transition"
              >
                {toast.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="關閉通知"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-white/60 hover:bg-white/10 hover:text-white transition"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
