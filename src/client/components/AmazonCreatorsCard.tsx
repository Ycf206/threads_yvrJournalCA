import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  ExternalLink,
  Loader2,
  RotateCcw,
  Search,
  ShoppingBag,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import type {
  AmazonCreatorsRuntimeState,
  AmazonCreatorsTestResult,
  SystemStatus,
} from "../../shared/types";
import { ApiError, api } from "../api";
import { formatVancouverTime } from "../utils";

interface AmazonCreatorsCardProps {
  secrets: SystemStatus["secrets"];
  creatorsState: AmazonCreatorsRuntimeState;
  onToggleEnabled: (enabled: boolean) => void;
  onRefresh: () => Promise<void>;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

export function AmazonCreatorsCard({
  secrets,
  creatorsState,
  onToggleEnabled,
  onRefresh,
  notify,
}: AmazonCreatorsCardProps) {
  const [queryInput, setQueryInput] = useState("");
  const [testing, setTesting] = useState(false);
  const [resettingCooldown, setResettingCooldown] = useState(false);
  const [result, setResult] = useState<AmazonCreatorsTestResult | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);

  async function handleResetCooldown() {
    setResettingCooldown(true);
    try {
      await api.resetAmazonCreatorsCooldown();
      notify("success", "已解除冷卻狀態並恢復 Amazon Creators API");
      await onRefresh();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "解除冷卻失敗");
    } finally {
      setResettingCooldown(false);
    }
  }

  async function handleRunTest(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setTesting(true);
    try {
      const res = await api.testAmazonCreators({
        query: queryInput.trim() || undefined,
        operation: "auto",
        itemCount: 3,
      });
      setResult(res);
      notify(
        "success",
        `Amazon Creators API 連線成功（${res.operation} · 回傳 ${res.itemCount} 筆 · ${res.latencyMs}ms）`
      );
      await onRefresh();
    } catch (err) {
      if (err instanceof ApiError && err.data && typeof err.data === "object") {
        const payload = err.data as Partial<AmazonCreatorsTestResult>;
        if ("operation" in payload && "marketplace" in payload) {
          setResult({
            ok: false,
            marketplace: payload.marketplace ?? "www.amazon.ca",
            partnerTag: payload.partnerTag ?? secrets.amazonPartnerTag,
            authVersion: payload.authVersion ?? null,
            operation: payload.operation ?? "searchItems",
            query: payload.query ?? (queryInput.trim() || "Sony headphones"),
            latencyMs: payload.latencyMs ?? 0,
            tokenExpiresIn: payload.tokenExpiresIn ?? null,
            httpStatus: payload.httpStatus ?? err.status,
            itemCount: payload.itemCount ?? 0,
            items: Array.isArray(payload.items) ? payload.items : [],
            errors: payload.errors,
            rawResponse: payload.rawResponse ?? null,
            error: payload.error || err.message,
          });
          notify("error", payload.error || err.message);
          return;
        }
      }
      const message = err instanceof Error ? err.message : "Amazon Creators API 連線測試失敗";
      setResult({
        ok: false,
        marketplace: "www.amazon.ca",
        partnerTag: secrets.amazonPartnerTag,
        authVersion: null,
        operation: "searchItems",
        query: queryInput.trim() || "Sony headphones",
        latencyMs: 0,
        tokenExpiresIn: null,
        httpStatus: null,
        itemCount: 0,
        items: [],
        rawResponse: null,
        error: message,
      });
      notify("error", message);
    } finally {
      setTesting(false);
    }
  }

  function handleCopyRawJson() {
    if (!result?.rawResponse) return;
    void navigator.clipboard.writeText(JSON.stringify(result.rawResponse, null, 2));
    notify("info", "已複製原始 JSON 回傳資料");
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="rounded-lg bg-amber-50 p-1.5 text-amber-700">
            <ShoppingBag className="h-4 w-4" />
          </div>
          <h2 className="text-sm font-semibold text-slate-900">Amazon Creators API</h2>
          {secrets.amazonCreatorsConfigured ? (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
              <CheckCircle2 className="h-3 w-3" /> 已設定
            </span>
          ) : (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
              <XCircle className="h-3 w-3" /> 未設定
            </span>
          )}
          {creatorsState.status === "cooldown" && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
              <AlertTriangle className="h-3 w-3" /> 自動降級中
            </span>
          )}
          {creatorsState.status === "disabled" && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
              已手動停用
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleRunTest()}
            title="測試 Amazon Creators API 連線"
            aria-label="測試 Amazon Creators API 連線"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-amber-700 hover:bg-amber-50 disabled:opacity-50"
          >
            {testing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Zap className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={creatorsState.enabled}
            aria-label="切換 Amazon Creators API 開關"
            onClick={() => onToggleEnabled(!creatorsState.enabled)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors focus:outline-none ${
              creatorsState.enabled ? "bg-emerald-600" : "bg-slate-300"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                creatorsState.enabled ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>
      </div>

      {/* Integration description & last success */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <p>開啟後啟用官方 Amazon.ca 搜尋與 ASIN 即時補價（異常或無資格時自動進入冷卻降級）。</p>
        {creatorsState.lastSuccessAt && (
          <span className="shrink-0 text-slate-400">
            上次成功：{formatVancouverTime(creatorsState.lastSuccessAt)}
          </span>
        )}
      </div>

      {creatorsState.status === "cooldown" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
          <div className="space-y-0.5 min-w-0 flex-1">
            <p className="font-semibold">
              已自動降級為 CamelCamelCamel 基礎模式
              {creatorsState.cooldownUntil
                ? `（預計至 ${formatVancouverTime(creatorsState.cooldownUntil)}）`
                : ""}
            </p>
            {creatorsState.lastError && (
              <p className="text-[10px] text-amber-800/90 break-all">{creatorsState.lastError}</p>
            )}
          </div>
          <button
            type="button"
            disabled={resettingCooldown}
            onClick={() => void handleResetCooldown()}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
          >
            <RotateCcw className={`h-3 w-3 ${resettingCooldown ? "animate-spin" : ""}`} />
            解除冷卻
          </button>
        </div>
      )}

      {/* Secrets checklist */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <SecretItemPill label="Credential ID" ok={secrets.amazonCredentialIdConfigured} />
        <SecretItemPill label="Credential Secret" ok={secrets.amazonCredentialSecretConfigured} />
        <SecretItemPill
          label={
            secrets.amazonPartnerTag
              ? `Partner Tag (${secrets.amazonPartnerTag})`
              : "Partner Tag"
          }
          ok={secrets.amazonPartnerTagConfigured}
        />
        <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-slate-600">
          www.amazon.ca
        </span>
      </div>

      {/* Test input */}
      <form onSubmit={(e) => void handleRunTest(e)} className="flex gap-1.5">
        <input
          type="text"
          value={queryInput}
          onChange={(e) => setQueryInput(e.target.value)}
          placeholder="輸入 ASIN、Amazon.ca 網址或關鍵字（留空預設測試搜尋）"
          className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-base sm:text-xs focus:border-slate-900 focus:outline-none"
        />
        <button
          type="submit"
          disabled={testing}
          title="測試查詢"
          aria-label="測試查詢"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {testing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Search className="h-3.5 w-3.5" />
          )}
        </button>
      </form>

      {/* Result preview */}
      {result && (
        <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {result.ok ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" /> 連線成功
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-semibold text-rose-700">
                    <XCircle className="h-3.5 w-3.5" /> 連線失敗
                  </span>
                )}
                {result.authVersion && (
                  <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-600 border border-slate-200">
                    v{result.authVersion}
                  </span>
                )}
                <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-600 border border-slate-200">
                  {result.operation}
                </span>
                {result.latencyMs > 0 && (
                  <span className="font-mono text-[10px] text-slate-500">
                    {result.latencyMs}ms
                  </span>
                )}
                {result.ok && (
                  <span className="text-[11px] text-slate-600">
                    回傳 {result.itemCount} 筆
                    {typeof result.totalResultCount === "number"
                      ? `（總結果 ${result.totalResultCount.toLocaleString()}）`
                      : ""}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-500 break-all">
                查詢：<span className="font-mono text-slate-700">{result.query}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setResult(null)}
              title="關閉測試結果"
              aria-label="關閉測試結果"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {result.error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs text-rose-800 break-words">
              {result.error}
            </div>
          )}

          {result.errors && result.errors.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
              API 附帶警告／錯誤：{JSON.stringify(result.errors)}
            </div>
          )}

          {/* Parsed product cards */}
          {result.items.length > 0 && (
            <div className="space-y-2">
              {result.items.map((item) => (
                <div
                  key={item.asin}
                  className="flex gap-2.5 rounded-xl border border-slate-200 bg-white p-2.5"
                >
                  {item.imageUrl ? (
                    <img
                      src={item.imageUrl}
                      alt={item.title}
                      className="h-14 w-14 shrink-0 rounded-lg border border-slate-100 bg-white object-contain p-0.5"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-slate-100 bg-slate-50 text-[10px] text-slate-400">
                      無圖
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      {item.detailPageUrl ? (
                        <a
                          href={item.detailPageUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="line-clamp-2 text-xs font-medium text-slate-900 hover:text-indigo-700 hover:underline"
                        >
                          {item.title}
                          <ExternalLink className="ml-1 inline h-3 w-3 text-slate-400" />
                        </a>
                      ) : (
                        <p className="line-clamp-2 text-xs font-medium text-slate-900">
                          {item.title}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                        {item.asin}
                      </span>
                      {item.brand && (
                        <span className="text-slate-500 truncate max-w-[140px]">
                          {item.brand}
                        </span>
                      )}
                      {item.priceDisplay && (
                        <span className="font-semibold text-emerald-700">
                          {item.priceDisplay}
                        </span>
                      )}
                      {item.savingBasisDisplay && (
                        <span className="text-slate-400 line-through">
                          {item.savingBasisDisplay}
                        </span>
                      )}
                      {typeof item.savingsPercent === "number" && item.savingsPercent > 0 && (
                        <span className="rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                          -{item.savingsPercent}%
                        </span>
                      )}
                      {item.dealBadge && (
                        <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          {item.dealBadge}
                        </span>
                      )}
                    </div>

                    {(item.availability || item.merchantName) && (
                      <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                        {item.availability && <span>{item.availability}</span>}
                        {item.merchantName && <span>賣家：{item.merchantName}</span>}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Raw JSON viewer */}
          {result.rawResponse !== null && result.rawResponse !== undefined && (
            <div className="pt-0.5">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowRawJson((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900"
                >
                  <Code2 className="h-3.5 w-3.5" />
                  原始 JSON 回傳資料
                  {showRawJson ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
                {showRawJson && (
                  <button
                    type="button"
                    onClick={handleCopyRawJson}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100"
                  >
                    <Copy className="h-3 w-3" /> 複製 JSON
                  </button>
                )}
              </div>
              {showRawJson && (
                <pre className="mt-1.5 max-h-72 overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-2.5 font-mono text-[10px] leading-relaxed text-slate-100">
                  {JSON.stringify(result.rawResponse, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function SecretItemPill({ label, ok }: { label: string; ok: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${
        ok
          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
          : "border-rose-200 bg-rose-50 text-rose-700"
      }`}
    >
      {ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
      {label}
    </span>
  );
}
