import { useState } from "react";
import { CheckCircle2, Loader2, RefreshCw, XCircle, Zap } from "lucide-react";
import type { GeminiFileSearchLiveCheck, GeminiFileSearchStatus } from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";

interface FileSearchStatusCardProps {
  status: GeminiFileSearchStatus;
  geminiConfigured?: boolean;
  onStatusUpdated?: (next: GeminiFileSearchStatus) => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function FileSearchStatusCard({
  status,
  geminiConfigured = true,
  onStatusUpdated,
  notify,
}: FileSearchStatusCardProps) {
  const [checking, setChecking] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [liveCheck, setLiveCheck] = useState<GeminiFileSearchLiveCheck | null>(null);

  const effectiveStoreName = liveCheck ? liveCheck.storeName : status.storeName;
  const effectiveIndexed = liveCheck ? liveCheck.indexedPostCount : status.indexedPostCount;
  const effectiveSyncedAt = liveCheck ? liveCheck.syncedAt : status.syncedAt;
  const effectiveLastUsedAt = liveCheck ? liveCheck.lastUsedAt : status.lastUsedAt;
  const effectiveLastChunks = liveCheck ? liveCheck.lastChunks : status.lastChunks;
  const effectiveError = liveCheck ? liveCheck.lastError : status.lastError;

  const badge = (() => {
    if (!geminiConfigured) {
      return {
        label: "未設定 API Key",
        cls: "bg-slate-200 text-slate-600",
        dot: "bg-slate-400",
        ok: false,
      };
    }
    if (liveCheck) {
      if (liveCheck.state === "connected") {
        return {
          label: "已連線 · 已驗證",
          cls: "bg-emerald-100 text-emerald-800",
          dot: "bg-emerald-500",
          ok: true,
        };
      }
      if (liveCheck.state === "indexing") {
        return {
          label: "索引處理中",
          cls: "bg-amber-100 text-amber-800",
          dot: "bg-amber-500",
          ok: false,
        };
      }
      if (liveCheck.state === "not_initialized") {
        return {
          label: "尚未建立",
          cls: "bg-slate-200 text-slate-700",
          dot: "bg-slate-400",
          ok: false,
        };
      }
      return {
        label: "連線異常",
        cls: "bg-rose-100 text-rose-800",
        dot: "bg-rose-500",
        ok: false,
      };
    }
    if (effectiveError) {
      return {
        label: "上次異常",
        cls: "bg-rose-100 text-rose-800",
        dot: "bg-rose-500",
        ok: false,
      };
    }
    if (effectiveStoreName && effectiveIndexed > 0) {
      return {
        label: "已連線",
        cls: "bg-emerald-100 text-emerald-800",
        dot: "bg-emerald-500",
        ok: true,
      };
    }
    return {
      label: "尚未建立",
      cls: "bg-slate-200 text-slate-700",
      dot: "bg-slate-400",
      ok: false,
    };
  })();

  async function handleCheckConnection() {
    setChecking(true);
    try {
      const res = await api.checkGeminiFileSearchStatus();
      setLiveCheck(res);
      onStatusUpdated?.({
        storeName: res.storeName,
        syncedAt: res.syncedAt,
        indexedPostCount: res.indexedPostCount,
        lastUsedAt: res.lastUsedAt,
        lastChunks: res.lastChunks,
        lastError: res.lastError,
      });
      notify(res.connected ? "success" : "info", res.message);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "檢查 File Search 連線失敗");
    } finally {
      setChecking(false);
    }
  }

  async function handleSyncCorpus() {
    setSyncing(true);
    try {
      const res = await api.syncGeminiFileSearch();
      if (res.skippedReason === "empty") {
        notify("info", "尚無可索引的已發佈帖文，請先同步 Threads 歷史帖文");
      } else {
        setLiveCheck(null);
        onStatusUpdated?.({
          storeName: res.storeName,
          syncedAt: res.syncedAt,
          indexedPostCount: res.postCount,
          lastUsedAt: status.lastUsedAt,
          lastChunks: status.lastChunks,
          lastError: null,
        });
        notify(
          "success",
          `已同步 ${res.postCount} 篇過往帖文至 Gemini File Search 語料庫${
            res.indexingPending ? "（背景索引中）" : ""
          }`
        );
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "同步 Gemini File Search 語料庫失敗");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/90 px-3 py-2.5 text-xs space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="font-semibold text-slate-800">File Search 過往帖文語料庫</span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
            {badge.label}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={checking || syncing || !geminiConfigured}
            onClick={() => void handleCheckConnection()}
            title="即時向 Google 驗證遠端語料庫連線與索引狀態"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            {checking ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Zap className="h-3 w-3 text-indigo-600" />
            )}
            檢查連線
          </button>
          <button
            type="button"
            disabled={syncing || checking || !geminiConfigured}
            onClick={() => void handleSyncCorpus()}
            title="立即將 D1 全部已發佈帖文同步至 Gemini 語料庫"
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${syncing ? "animate-spin" : ""}`} />
            {syncing ? "同步中..." : "立即同步"}
          </button>
        </div>
      </div>

      <div className="space-y-0.5 text-[11px] text-slate-600">
        <div>
          {effectiveIndexed > 0 ? (
            <>
              已索引 <span className="font-semibold text-slate-800">{effectiveIndexed}</span> 篇歷史帖文
              {effectiveSyncedAt ? ` · 同步於 ${formatVancouverTime(effectiveSyncedAt)}` : ""}
              {liveCheck?.connected && liveCheck.sizeBytes > 0
                ? ` · 遠端 ${liveCheck.activeDocumentsCount} 份啟用文件 (${Math.max(1, Math.round(liveCheck.sizeBytes / 1024))} KB)`
                : ""}
            </>
          ) : (
            "尚未同步（按「立即同步」或首次生成資訊帖文時會自動建立）"
          )}
        </div>

        {effectiveLastUsedAt && (
          <div className="flex items-center gap-1 text-emerald-700">
            <CheckCircle2 className="h-3 w-3 shrink-0" />
            <span>
              上次生成已連上語料庫
              {effectiveLastChunks > 0 ? `（檢索 ${effectiveLastChunks} 段過往帖文）` : ""}
              {` · ${formatVancouverTime(effectiveLastUsedAt)}`}
            </span>
          </div>
        )}

        {liveCheck && !liveCheck.connected && liveCheck.message && (
          <div className="flex items-center gap-1 text-amber-700">
            <XCircle className="h-3 w-3 shrink-0" />
            <span>{liveCheck.message}</span>
          </div>
        )}

        {effectiveError && (
          <div className="flex items-start gap-1 text-rose-600 break-all">
            <XCircle className="h-3 w-3 mt-0.5 shrink-0" />
            <span>最近異常：{effectiveError}</span>
          </div>
        )}
      </div>
    </div>
  );
}
