import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { getVisiblePageNumbers } from "../utils";

export interface PaginationBarProps {
  page: number;
  totalPages: number;
  loading?: boolean;
  summaryText?: string;
  pageSize?: number;
  pageSizeOptions?: readonly number[];
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (nextSize: number) => void;
  showFirstLast?: boolean;
  className?: string;
}

/**
 * Reusable mobile-friendly pagination bar shared across Feed, Posts, and Amazon lists.
 */
export function PaginationBar({
  page,
  totalPages,
  loading = false,
  summaryText,
  pageSize,
  pageSizeOptions,
  onPageChange,
  onPageSizeChange,
  showFirstLast = true,
  className = "",
}: PaginationBarProps) {
  const safeTotalPages = Math.max(1, totalPages);
  const visiblePages = getVisiblePageNumbers(page, safeTotalPages);

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs shadow-xs ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2 text-slate-500">
        {summaryText && <span>{summaryText}</span>}
        {pageSize !== undefined &&
          pageSizeOptions &&
          pageSizeOptions.length > 0 &&
          onPageSizeChange && (
            <label className="inline-flex items-center gap-1 text-[11px] text-slate-500">
              <span>每頁</span>
              <select
                value={pageSize}
                disabled={loading}
                onChange={(e) => onPageSizeChange(Number(e.target.value))}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 focus:border-slate-900 focus:outline-none"
              >
                {pageSizeOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
              <span>項</span>
            </label>
          )}
      </div>

      {safeTotalPages > 1 && (
        <div className="flex items-center gap-1 tabular-nums">
          {showFirstLast && (
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => onPageChange(1)}
              title="首頁"
              aria-label="首頁"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-50 active:scale-95 disabled:opacity-40"
            >
              <ChevronsLeft className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => onPageChange(Math.max(1, page - 1))}
            title="上一頁"
            aria-label="上一頁"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-50 active:scale-95 disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>

          <div className="flex items-center gap-1">
            {visiblePages.map((p, idx) =>
              p === "..." ? (
                <span key={`ellipsis-${idx}`} className="px-1 text-slate-400">
                  …
                </span>
              ) : (
                <button
                  key={p}
                  type="button"
                  disabled={loading}
                  onClick={() => onPageChange(p)}
                  className={`inline-flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 text-xs font-medium transition active:scale-95 ${
                    p === page
                      ? "border-slate-900 bg-slate-900 text-white shadow-2xs"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {p}
                </button>
              )
            )}
          </div>

          <button
            type="button"
            disabled={page >= safeTotalPages || loading}
            onClick={() => onPageChange(Math.min(safeTotalPages, page + 1))}
            title="下一頁"
            aria-label="下一頁"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-50 active:scale-95 disabled:opacity-40"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          {showFirstLast && (
            <button
              type="button"
              disabled={page >= safeTotalPages || loading}
              onClick={() => onPageChange(safeTotalPages)}
              title="尾頁"
              aria-label="尾頁"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-50 active:scale-95 disabled:opacity-40"
            >
              <ChevronsRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
