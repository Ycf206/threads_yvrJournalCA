import { useState } from "react";
import { Check, ChevronDown, Tag } from "lucide-react";
import { DEFAULT_TOPIC_TAG, PRESET_TOPIC_TAGS } from "../../../shared/types";

interface TopicTagComboboxProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  compact?: boolean;
}

export function TopicTagCombobox({
  value,
  onChange,
  label = "Threads 主題標籤",
  compact = false,
}: TopicTagComboboxProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative min-w-0">
      {label && (
        <label className="mb-1 flex items-center gap-1 truncate text-xs font-medium text-slate-600">
          <Tag className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{label}</span>
        </label>
      )}
      <div className="relative flex items-center">
        <input
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          value={value}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setOpen(false);
            }
          }}
          placeholder={DEFAULT_TOPIC_TAG}
          className={`w-full rounded-xl border border-slate-300 bg-white pl-2.5 pr-7 text-base sm:text-xs focus:border-slate-900 focus:outline-none ${
            compact ? "h-8" : "h-9 sm:h-[34px]"
          }`}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label="展開預設主題標籤"
          onMouseDown={(e) => {
            e.preventDefault();
            setOpen((v) => !v);
          }}
          className="absolute right-1 inline-flex h-6 w-6 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`}
          />
        </button>
      </div>
      {open && (
        <div className="absolute left-0 right-0 z-20 mt-1 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
          {PRESET_TOPIC_TAGS.map((tag) => {
            const active = value.trim() === tag;
            return (
              <button
                key={tag}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(tag);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-xs transition ${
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
  );
}
