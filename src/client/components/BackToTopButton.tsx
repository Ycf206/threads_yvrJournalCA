import { memo, useEffect, useState } from "react";
import { ArrowUp } from "lucide-react";

export const BackToTopButton = memo(function BackToTopButton() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let rafId = 0;
    const update = () => {
      rafId = 0;
      const next = window.scrollY > 420;
      setVisible((prev) => (prev === next ? prev : next));
    };
    const onScroll = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, []);

  if (!visible) return null;

  return (
    <button
      type="button"
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
      title="回到頂部"
      aria-label="回到頂部"
      className="animate-yvr-fade fixed right-3.5 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-20 inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-200/90 bg-white text-slate-700 shadow-md transition-colors hover:bg-slate-900 hover:text-white hover:border-slate-900 active:scale-95 md:bottom-6 md:right-6"
    >
      <ArrowUp className="h-4 w-4" />
    </button>
  );
});
