import { useEffect, useState } from "react";
import { ArrowUp } from "lucide-react";

export function BackToTopButton() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setVisible(window.scrollY > 420);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  if (!visible) return null;

  return (
    <button
      type="button"
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
      title="回到頂部"
      aria-label="回到頂部"
      className="animate-yvr-fade fixed right-3.5 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-20 inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-200/90 bg-white/95 text-slate-700 shadow-md backdrop-blur-xs transition hover:-translate-y-0.5 hover:bg-slate-900 hover:text-white hover:border-slate-900 active:scale-95 md:bottom-6 md:right-6"
    >
      <ArrowUp className="h-4 w-4" />
    </button>
  );
}
