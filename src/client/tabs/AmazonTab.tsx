import { memo, useEffect, useState } from "react";
import { ClipboardList, Flame, Plus, Search, Settings } from "lucide-react";
import type {
  AmazonCaSearchIndex,
  AmazonCreatorsRuntimeState,
  AmazonDeal,
  PostComposeDraft,
} from "../../shared/types";
import { AmazonDealsOverviewPanel } from "../components/AmazonDealsOverviewPanel";
import { AmazonOfficialSearchPanel } from "../components/AmazonOfficialSearchPanel";
import { AmazonPublishHistoryPanel } from "../components/AmazonPublishHistoryPanel";

interface AmazonTabProps {
  isActive: boolean;
  initialSearchDefaultCategory: AmazonCaSearchIndex;
  initialSearchDefaultMinDiscount: number;
  initialHistoryRetentionDays: number;
  initialCreatorsState: AmazonCreatorsRuntimeState;
  refreshSignal: number;
  onOpenAmazonEditor: (deal: AmazonDeal | null) => void;
  onOpenPostComposer?: (draft: PostComposeDraft | null) => void;
  onOpenSettings: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export const AmazonTab = memo(function AmazonTab({
  isActive,
  initialSearchDefaultCategory,
  initialSearchDefaultMinDiscount,
  initialHistoryRetentionDays,
  initialCreatorsState,
  refreshSignal,
  onOpenAmazonEditor,
  onOpenPostComposer,
  onOpenSettings,
  notify,
}: AmazonTabProps) {
  const [creatorsState, setCreatorsState] =
    useState<AmazonCreatorsRuntimeState>(initialCreatorsState);
  const [viewMode, setViewMode] = useState<"deals" | "search" | "history">("deals");
  const [historyVersion, setHistoryVersion] = useState(0);

  useEffect(() => {
    setCreatorsState(initialCreatorsState);
  }, [initialCreatorsState]);

  useEffect(() => {
    if (isActive) {
      setViewMode("deals");
    }
  }, [isActive]);

  return (
    <div className="space-y-3.5">
      {/* Top Mode Bar: Instant & Curated Deals | Product Search | Publish History + Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex max-w-full overflow-x-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xs [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <button
            type="button"
            onClick={() => setViewMode("deals")}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "deals"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <Flame className="h-3.5 w-3.5" />
            <span>即時・精選</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode("search")}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "search"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            <span>產品搜尋</span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                creatorsState.status === "active"
                  ? "bg-emerald-400"
                  : creatorsState.status === "cooldown"
                    ? "bg-amber-400"
                    : "bg-slate-300"
              }`}
            />
          </button>
          <button
            type="button"
            onClick={() => setViewMode("history")}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "history"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <ClipboardList className="h-3.5 w-3.5" />
            <span>發佈記錄</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenSettings}
            title="Amazon 分頁設定（Creators API 與預設篩選）"
            aria-label="Amazon 分頁設定"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Settings className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => onOpenAmazonEditor(null)}
            title="新增 Amazon 帖文"
            aria-label="新增 Amazon 帖文"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      {viewMode === "deals" ? (
        <AmazonDealsOverviewPanel
          historyRefreshKey={refreshSignal + historyVersion}
          onSelectItemForEditor={(syntheticDeal) => onOpenAmazonEditor(syntheticDeal)}
          onOpenRoundupComposer={onOpenPostComposer}
          notify={notify}
        />
      ) : viewMode === "search" ? (
        <AmazonOfficialSearchPanel
          creatorsState={creatorsState}
          defaultCategory={initialSearchDefaultCategory}
          defaultMinDiscount={initialSearchDefaultMinDiscount}
          historyRefreshKey={refreshSignal + historyVersion}
          onSelectItemForEditor={(syntheticDeal) => onOpenAmazonEditor(syntheticDeal)}
          onOpenRoundupComposer={onOpenPostComposer}
          onStateChange={setCreatorsState}
          onOpenSettings={onOpenSettings}
          notify={notify}
        />
      ) : (
        <AmazonPublishHistoryPanel
          retentionDays={initialHistoryRetentionDays}
          refreshSignal={refreshSignal}
          onHistoryChanged={() => setHistoryVersion((v) => v + 1)}
          notify={notify}
        />
      )}
    </div>
  );
});
