import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  Flame,
  Info,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  Tag,
  X,
} from "lucide-react";
import type {
  AmazonCreatorsDetailsResponse,
  AmazonCreatorsItemSummary,
  AmazonCreatorsRuntimeState,
  AmazonCreatorsVariationSummary,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";

// Session-scoped cache so re-tapping Info for the same ASIN opens instantaneously without extra API calls
const detailsCache = new Map<
  string,
  {
    item: AmazonCreatorsItemSummary | null;
    variationSummary: AmazonCreatorsVariationSummary | null;
    variationError: string | null;
  }
>();

interface AmazonProductDetailsPopupProps {
  open: boolean;
  asin: string | null;
  knownItem?: AmazonCreatorsItemSummary | null;
  fallbackTitle?: string | null;
  onStateChange?: (nextState: AmazonCreatorsRuntimeState) => void;
  onClose: () => void;
}

const ACCESS_TYPE_LABELS: Record<string, string> = {
  ALL: "所有買家適用",
  PRIME_EARLY_ACCESS: "Prime 會員搶先",
  PRIME_EXCLUSIVE: "Prime 會員專屬",
};

const LISTING_TYPE_LABELS: Record<string, string> = {
  LIGHTNINGDEAL: "閃購優惠 (Lightning Deal)",
  LIGHTNING_DEAL: "閃購優惠 (Lightning Deal)",
  SUBSCRIBE_AND_SAVE: "定期購優惠 (Subscribe & Save)",
};

function formatDealIsoTime(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  const d = new Date(raw.trim());
  if (Number.isNaN(d.getTime())) return raw.trim();
  return formatVancouverTime(d.toISOString());
}

export function AmazonProductDetailsPopup({
  open,
  asin,
  knownItem,
  fallbackTitle,
  onStateChange,
  onClose,
}: AmazonProductDetailsPopupProps) {
  const cleanAsin = (asin ?? knownItem?.asin ?? "").trim().toUpperCase();
  const [loading, setLoading] = useState(false);
  const [item, setItem] = useState<AmazonCreatorsItemSummary | null>(knownItem ?? null);
  const [variationSummary, setVariationSummary] =
    useState<AmazonCreatorsVariationSummary | null>(null);
  const [variationError, setVariationError] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function loadDetails(force = false) {
    if (!cleanAsin) return;
    if (!force && detailsCache.has(cleanAsin)) {
      const cached = detailsCache.get(cleanAsin)!;
      setItem(cached.item ?? knownItem ?? null);
      setVariationSummary(cached.variationSummary);
      setVariationError(cached.variationError);
      setErrorMsg(null);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setVariationError(null);
    try {
      const res: AmazonCreatorsDetailsResponse = await api.getAmazonCreatorsDetails({
        asin: cleanAsin,
        knownItem: force ? null : knownItem ?? null,
      });
      if (res.creatorsState) {
        onStateChange?.(res.creatorsState);
      }
      if (res.item) {
        setItem(res.item);
      }
      setVariationSummary(res.variationSummary ?? null);
      setVariationError(res.variationError ?? null);
      if (!res.ok) {
        setErrorMsg(res.fallbackReason || res.error || "無法取得 Creators API 商品詳情");
      } else {
        detailsCache.set(cleanAsin, {
          item: res.item,
          variationSummary: res.variationSummary ?? null,
          variationError: res.variationError ?? null,
        });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "無法載入 Creators API 商品詳情");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open || !cleanAsin) return;
    setItem(knownItem ?? detailsCache.get(cleanAsin)?.item ?? null);
    void loadDetails(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cleanAsin]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !cleanAsin) return null;

  const displayTitle = item?.title || fallbackTitle || cleanAsin;
  const startLabel = formatDealIsoTime(item?.dealStartTime);
  const endLabel = formatDealIsoTime(item?.dealEndTime);
  const claimedPct =
    typeof item?.dealPercentClaimed === "number" && Number.isFinite(item.dealPercentClaimed)
      ? Math.max(0, Math.min(100, Math.round(item.dealPercentClaimed)))
      : null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-950/55 p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <Info className="h-4 w-4 shrink-0 text-indigo-600" />
            <h3 className="truncate text-sm sm:text-base font-bold text-slate-900">
              Creators API 商品詳情
            </h3>
            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
              {cleanAsin}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadDetails(true)}
              title="重新向 Creators API 查詢最新詳情與變體價格"
              aria-label="重新查詢商品詳情"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="關閉"
              aria-label="關閉"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">
          {errorMsg && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <span className="leading-relaxed">{errorMsg}</span>
            </div>
          )}

          {/* Header Product Summary */}
          <div className="flex items-start gap-3">
            {item?.imageUrl && (
              <img
                src={item.imageUrl}
                alt={displayTitle}
                className="h-16 w-16 shrink-0 rounded-xl border border-slate-200 bg-white object-contain p-1"
              />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs sm:text-sm font-semibold leading-snug text-slate-900 break-words">
                {displayTitle}
              </p>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {item?.priceDisplay && (
                  <span className="font-mono text-sm font-bold text-emerald-700">
                    {item.priceDisplay}
                  </span>
                )}
                {item?.savingBasisDisplay && (
                  <span className="font-mono text-xs text-slate-400 line-through">
                    {item.savingBasisDisplay}
                  </span>
                )}
                {typeof item?.savingsPercent === "number" && item.savingsPercent > 0 && (
                  <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                    -{Math.round(item.savingsPercent)}%
                  </span>
                )}
                {item?.dealBadge && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                    <Flame className="h-3 w-3" />
                    {item.dealBadge}
                  </span>
                )}
                {(item?.detailPageUrl || cleanAsin) && (
                  <a
                    href={item?.detailPageUrl || `https://www.amazon.ca/dp/${cleanAsin}`}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-auto inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50"
                  >
                    開啟商品頁 <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          </div>

          {/* Variation Summary Card (variationSummary.price.lowestPrice & highestPrice) */}
          <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-950">
                <Layers className="h-3.5 w-3.5 text-indigo-600" />
                子變體價格區間（Variation Summary）
              </span>
              {item?.parentAsin && (
                <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-indigo-700 border border-indigo-100">
                  Parent: {item.parentAsin}
                </span>
              )}
            </div>

            {loading ? (
              <div className="flex items-center gap-1.5 py-1 text-xs text-indigo-700">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                查詢所有子變體最低／最高價格中...
              </div>
            ) : variationSummary ? (
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg border border-indigo-100 bg-white px-3 py-2">
                    <div className="text-[10px] text-slate-500">所有子變體最低價格</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-emerald-700">
                      {variationSummary.lowestPriceDisplay ||
                        (variationSummary.lowestPriceAmount !== null
                          ? `$${variationSummary.lowestPriceAmount}`
                          : "—")}
                    </div>
                  </div>
                  <div className="rounded-lg border border-indigo-100 bg-white px-3 py-2">
                    <div className="text-[10px] text-slate-500">所有子變體最高價格</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-slate-900">
                      {variationSummary.highestPriceDisplay ||
                        (variationSummary.highestPriceAmount !== null
                          ? `$${variationSummary.highestPriceAmount}`
                          : "—")}
                    </div>
                  </div>
                </div>
                {(variationSummary.variationDimensions.length > 0 ||
                  variationSummary.variationCount !== null) && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-indigo-900/80">
                    {variationSummary.variationCount !== null && (
                      <span>變體數量：{variationSummary.variationCount} 款</span>
                    )}
                    {variationSummary.variationDimensions.length > 0 && (
                      <span>變體規格：{variationSummary.variationDimensions.join(" / ")}</span>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                {variationError
                  ? `暫無法讀取變體價格：${variationError}`
                  : "此商品無多規格子變體（單一規格商品）。"}
              </p>
            )}
          </div>

          {/* Promo & Deal Details Grid */}
          {item && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <Tag className="h-3.5 w-3.5 text-amber-600" />
                價格與促銷詳情（OffersV2）
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                <DetailRow label="品牌" value={item.brand} />
                <DetailRow
                  label="節省差額"
                  value={
                    item.savingsAmountDisplay
                      ? `${item.savingsAmountDisplay}${
                          typeof item.savingsPercent === "number"
                            ? ` (${Math.round(item.savingsPercent)}% OFF)`
                            : ""
                        }`
                      : typeof item.savingsPercent === "number"
                        ? `${Math.round(item.savingsPercent)}% OFF`
                        : null
                  }
                />
                <DetailRow label="原價基準類型" value={item.savingBasisType} />
                <DetailRow
                  label="優惠類型"
                  value={
                    item.listingType
                      ? LISTING_TYPE_LABELS[item.listingType.toUpperCase()] ?? item.listingType
                      : null
                  }
                />
                <DetailRow label="促銷徽章" value={item.dealBadge} />
                <DetailRow
                  label="促銷資格"
                  value={
                    item.dealAccessType
                      ? ACCESS_TYPE_LABELS[item.dealAccessType.toUpperCase()] ?? item.dealAccessType
                      : null
                  }
                />
                <DetailRow label="促銷開始時間" value={startLabel} />
                <DetailRow label="促銷結束時間" value={endLabel} />
              </dl>

              {claimedPct !== null && (
                <div className="space-y-1 pt-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-slate-600">活動已被搶購進度</span>
                    <span className="font-mono font-bold text-rose-700">{claimedPct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className="h-full rounded-full bg-rose-500"
                      style={{ width: `${claimedPct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Inventory, Merchant & Categories */}
          {item && (
            <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <Package className="h-3.5 w-3.5 text-slate-600" />
                庫存、賣家與分類資訊
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                <DetailRow label="庫存狀態" value={item.availability} />
                <DetailRow label="庫存類型" value={item.availabilityType} />
                <DetailRow label="賣家名稱" value={item.merchantName} />
                <DetailRow
                  label="Buy Box 得主"
                  value={
                    item.isBuyBoxWinner === true
                      ? "是"
                      : item.isBuyBoxWinner === false
                        ? "否"
                        : null
                  }
                />
                <DetailRow label="商品狀況" value={item.condition} />
                <DetailRow
                  label="單筆訂購數量"
                  value={
                    item.minOrderQuantity !== null || item.maxOrderQuantity !== null
                      ? `${item.minOrderQuantity ?? 1} – ${item.maxOrderQuantity ?? "不限"}`
                      : null
                  }
                />
              </dl>

              {item.browseNodes && item.browseNodes.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-1">
                  {item.browseNodes.map((node) => (
                    <span
                      key={node}
                      className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600"
                    >
                      {node}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Product Highlights (Features) */}
          {item && item.features.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-1.5">
              <div className="text-xs font-semibold text-slate-800">商品重點（Features）</div>
              <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-700">
                {item.features.map((feat, i) => (
                  <li key={i} className="break-words">
                    {feat}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] text-slate-400">{label}</dt>
      <dd className="truncate font-medium text-slate-800" title={value || undefined}>
        {value || "—"}
      </dd>
    </div>
  );
}
