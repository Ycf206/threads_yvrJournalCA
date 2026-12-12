import { CheckCircle2, AlertCircle, Info, X } from "lucide-react";

export interface ToastMessage {
  id: string;
  type: "success" | "error" | "info";
  text: string;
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
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-md w-[calc(100vw-2rem)]">
      {toasts.map((toast) => {
        const style =
          toast.type === "success"
            ? "bg-emerald-950 text-emerald-50 border-emerald-800"
            : toast.type === "error"
              ? "bg-rose-950 text-rose-50 border-rose-800"
              : "bg-slate-900 text-slate-50 border-slate-700";

        return (
          <div
            key={toast.id}
            className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm shadow-lg ${style}`}
          >
            {toast.type === "success" && (
              <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-emerald-400" />
            )}
            {toast.type === "error" && (
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-rose-400" />
            )}
            {toast.type === "info" && (
              <Info className="h-4 w-4 mt-0.5 shrink-0 text-sky-400" />
            )}
            <span className="flex-1 leading-relaxed">{toast.text}</span>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              className="text-white/60 hover:text-white transition"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
