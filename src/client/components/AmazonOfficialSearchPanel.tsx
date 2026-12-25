import { useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Info,
  Loader2,
  Search,
  Sparkles,
} from "lucide-react";
import {
  AMAZON_CREATORS_SEARCH_CATEGORIES,
  type AmazonCreatorsItemSummary,
  type AmazonCreatorsRuntimeState,
  type AmazonCreatorsSortBy,
  type AmazonDeal,
} from "../../shared/types";
import { api } from "../api";
import { formatVancouverTime } from "../utils";
import { AmazonProductDetailsPopup } from "./AmazonProductDetailsPopup";

interface AmazonOfficialSearchPanelProps {
  creatorsState: AmazonCreatorsRuntimeState;
  onSelectItemForEditor: (syntheticDeal: AmazonDeal) => void;
  onStateChange: (nextState: AmazonCreatorsRuntimeState) => void;
  onSwitchToDeals: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

const MIN_DISCOUNT_OPTIONS = [
  { value: 0, label: "不限折扣" },
  { value: 15, label: "15% 以上" },
  { value: 25, label: "25% 以上" },
  { value: 40, label: "40% 以上" },
  { value: 50, label: "50% 以上" },
] as const;

const SORT_OPTIONS: ReadonlyArray<{ value: AmazonCreatorsSortBy; label: string }> = [
  { value: "", label: "相關度" },
  { value: "Price:LowToHigh", label: "價格：低至高" },
  { value: "Price:HighToLow", label: "價格：高至低" },
  { value: "Featured", label: "官方精選" },
  { value: "AvgCustomerReviews", label: "評分優先" },
  { value: "NewestArrivals", label: "最新上架" },
];

function buildPriceSummaryFromSummaryItem(item: AmazonCreatorsItemSummary): string {
  const parts: string[] = [];
  if (item.priceDisplay) parts.push(`現價 ${item.priceDisplay}`);
  if (item.savingBasisDisplay) parts.push(`原價 ${item.savingBasisDisplay}`);
  if (typeof item.savingsPercent === "number" && item.savingsPercent > 0) {
    const saved = item.savingsAmountDisplay ? ` / 省 ${item.savingsAmountDisplay}` : "";
    parts.push(`減 ${Math.round(item.savingsPercent)}%${saved}`);
  }
  if (item.dealBadge) parts.push(item.dealBadge);
  return parts.join("｜");
}

function isOutOfStockSummary(item: AmazonCreatorsItemSummary): boolean {
  const avail = (item.availability ?? "").trim();
  if (/out\s*of\s*stock|unavailable|temporarily\s*out/i.test(avail)) return true;
  if (item.priceAmount === null && !/in\s*stock|usually\s*ships/i.test(avail)) return true;
  return false;
}

function toSyntheticDeal(item: AmazonCreatorsItemSummary): AmazonDeal {
  const nowIso = new Date().toISOString();
  const todayStr = nowIso.slice(0, 10);
  return {
    id: "",
    feed_key: "popular",
    guid: item.asin,
    asin: item.asin,
    title: item.title,
    price_summary: buildPriceSummaryFromSummaryItem(item),
    discount_pct:
      typeof item.savingsPercent === "number" && item.savingsPercent > 0
        ? item.savingsPercent
        : null,
    current_price: item.priceDisplay,
    original_price: item.savingBasisDisplay,
    deal_badge: item.dealBadge,
    camel_url: `https://ca.camelcamelcamel.com/product/${item.asin}`,
    amazon_url: `https://www.amazon.ca/dp/${item.asin}`,
    pub_date: nowIso,
    pub_date_vancouver: todayStr,
    fetched_date: todayStr,
    fetched_at: nowIso,
    status: "new",
    is_deleted: 0,
    image_url: item.imageUrl,
    brand: item.brand,
    availability: item.availability,
    is_out_of_stock: isOutOfStockSummary(item) ? 1 : 0,
    merchant_name: item.merchantName,
    features_json: item.features.length > 0 ? JSON.stringify(item.features) : null,
    affiliate_url: item.detailPageUrl,
    api_enriched_at: nowIso,
    creators_item: item,
  };
}

export function AmazonOfficialSearchPanel({
  creatorsState,
  onSelectItemForEditor,
  onStateChange,
  onSwitchToDeals,
  notify,
}: AmazonOfficialSearchPanelProps) {
  const [keywords, setKeywords] = useState("");
  const [searchIndex, setSearchIndex] = useState("All");
  const [minDiscount, setMinDiscount] = useState<number>(0);
  const [sortBy, setSortBy] = useState<AmazonCreatorsSortBy>("");
  const [page, setPage] = useState(1);

  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [items, setItems] = useState<AmazonCreatorsItemSummary[]>([]);
  const [totalResultCount, setTotalResultCount] = useState<number | null>(null);
  const [usedFallbackKeyword, setUsedFallbackKeyword] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [detailsItem, setDetailsItem] = useState<AmazonCreatorsItemSummary | null>(null);

  const canSearch = Boolean(
    keywords.trim() || searchIndex !== "All" || minDiscount > 0 || sortBy !== ""
  );

  async function runSearch(targetPage: number) {
    const q = keywords.trim();
    if (!q && searchIndex === "All" && minDiscount === 0 && !sortBy) {
      notify("info", "請輸入關鍵字，或選擇分類／折扣／排序條件進行搜尋");
      return;
    }
    setSearching(true);
    setErrorMsg(null);
    setUsedFallbackKeyword(null);
    try {
      const res = await api.searchAmazonCreators({
        keywords: q || undefined,
        searchIndex,
        minSavingPercent: minDiscount > 0 ? minDiscount : undefined,
        sortBy,
        itemCount: 10,
        itemPage: targetPage,
      });
      onStateChange(res.creatorsState);
      setHasSearched(true);
      setPage(res.itemPage);
      setUsedFallbackKeyword(res.usedFallbackKeyword ?? null);
      if (!res.ok) {
        setItems([]);
        setTotalResultCount(null);
        setErrorMsg(res.fallbackReason || res.error || "搜尋失敗");
        return;
      }
      setItems(res.items);
      setTotalResultCount(res.totalResultCount);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "官方搜尋失敗";
      setErrorMsg(msg);
      notify("error", msg);
    } finally {
      setSearching(false);
    }
  }

  if (creatorsState.status !== "active") {
    return (
      <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 space-y-2.5">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs text-amber-950">
            <p className="font-semibold">
              {creatorsState.status === "unconfigured"
                ? "尚未設定 Amazon Creators API 金鑰"
                : creatorsState.status === "disabled"
                  ? "Amazon Creators API 目前已手動停用"
                  : creatorsState.cooldownReason === "ineligible"
                    ? "Amazon Creators API 目前未符資格或權限驗證失敗（已自動降級）"
                    : "Amazon Creators API 暫時進入冷卻狀態（已自動降級）"}
            </p>
            <p className="text-amber-800/90 leading-relaxed">
              系統已自動切換為 <strong>CamelCamelCamel 基礎模式</strong>，不影響「優惠清單」與手動建立帖文。
              {creatorsState.cooldownUntil && (
                <> 預計於 {formatVancouverTime(creatorsState.cooldownUntil)} 後自動重試，或隨時至「設定」頁重新檢測恢復。</>
              )}
            </p>
            {creatorsState.lastError && (
              <p className="font-mono text-[11px] text-amber-900/80 break-all">
                最近原因：{creatorsState.lastError}
              </p>
            )}
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onSwitchToDeals}
            className="rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            返回優惠清單
          </button>
        </div>
      </section>
    );
  }

  const maxPages = totalResultCount ? Math.min(10, Math.max(1, Math.ceil(totalResultCount / 10))) : 10;

  return (
    <section className="space-y-3">
      {/* Search Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch(1);
        }}
        className="rounded-2xl border border-slate-200 bg-white p-3 shadow-xs space-y-2"
      >
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              placeholder="輸入關鍵字（選填，亦可直接透過下方篩選搜尋）..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 py-2 text-base sm:text-xs focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={searching || !canSearch}
            title="搜尋 Amazon.ca 商品"
            aria-label="搜尋 Amazon.ca 商品"
            className="inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {searching ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap sm:items-center sm:gap-2">
          <select
            aria-label="商品分類"
            value={searchIndex}
            onChange={(e) => setSearchIndex(e.target.value)}
            className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            {AMAZON_CREATORS_SEARCH_CATEGORIES.map((cat) => (
              <option key={cat.value} value={cat.value}>
                {cat.label}
              </option>
            ))}
          </select>

          <select
            aria-label="最低折扣篩選"
            value={minDiscount}
            onChange={(e) => setMinDiscount(Number(e.target.value))}
            className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            {MIN_DISCOUNT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            aria-label="排序方式"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as AmazonCreatorsSortBy)}
            className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </form>

      {usedFallbackKeyword && !errorMsg && (
        <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3 py-1.5 text-[11px] text-indigo-800">
          Amazon API 需提供至少一項主搜尋條件，已自動依所選分類以關鍵字「{usedFallbackKeyword}」搜尋。
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
          {errorMsg}
        </div>
      )}

      {/* Results List */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        {searching ? (
          <div className="flex items-center justify-center py-12 text-xs text-slate-400">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            正在向 Amazon.ca 官方 API 搜尋...
          </div>
        ) : !hasSearched ? (
          <div className="px-4 py-10 text-center text-xs text-slate-400">
            輸入關鍵字或直接選擇分類／折扣／排序條件，點擊搜尋圖示查詢 Amazon.ca 官方商品。
          </div>
        ) : items.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-slate-400">
            找不到符合條件的商品，建議放寬折扣篩選或更換關鍵字。
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-100">
              {items.map((item) => {
                const outOfStock = isOutOfStockSummary(item);
                const showImg = Boolean(item.imageUrl) && !brokenImages[item.asin];
                const href = item.detailPageUrl || `https://www.amazon.ca/dp/${item.asin}`;

                return (
                  <article
                    key={item.asin}
                    className="flex items-start gap-3 px-3.5 py-3 hover:bg-slate-50/70"
                  >
                    {showImg && (
                      <a
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0"
                      >
                        <img
                          src={item.imageUrl!}
                          alt={item.title}
                          loading="lazy"
                          onError={() =>
                            setBrokenImages((prev) => ({ ...prev, [item.asin]: true }))
                          }
                          className="h-16 w-16 rounded-xl border border-slate-100 bg-white object-contain p-1"
                        />
                      </a>
                    )}

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {typeof item.savingsPercent === "number" && item.savingsPercent >= 1 && (
                          <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                            -{Math.round(item.savingsPercent)}%
                          </span>
                        )}
                        {item.dealBadge && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-800">
                            {item.dealBadge}
                          </span>
                        )}
                        {outOfStock && (
                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-rose-700">
                            缺貨／無價
                          </span>
                        )}
                        {item.priceDisplay && (
                          <span className="font-mono text-xs font-bold text-emerald-700">
                            {item.priceDisplay}
                          </span>
                        )}
                        {item.savingBasisDisplay && (
                          <span className="font-mono text-[11px] text-slate-400 line-through">
                            {item.savingBasisDisplay}
                          </span>
                        )}
                        {item.brand && (
                          <span className="truncate max-w-[140px] text-[10px] text-slate-500">
                            {item.brand}
                          </span>
                        )}
                        <span className="ml-auto font-mono text-[10px] text-slate-400">
                          {item.asin}
                        </span>
                      </div>

                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0 flex-1 space-y-1">
                          <h3 className="text-[13px] font-medium leading-snug text-slate-900">
                            <a
                              href={href}
                              target="_blank"
                              rel="noreferrer"
                              className="block break-words hover:text-indigo-700 hover:underline"
                            >
                              {item.title}
                            </a>
                          </h3>
                          {(item.availability || item.merchantName) && (
                            <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                              {item.availability && <span>{item.availability}</span>}
                              {item.merchantName && <span>賣家：{item.merchantName}</span>}
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center justify-end gap-1.5 sm:pt-0.5">
                          <button
                            type="button"
                            onClick={() => setDetailsItem(item)}
                            title="查看 Creators API 商品詳情與變體價格"
                            aria-label="查看 Creators API 商品詳情"
                            className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                          >
                            <Info className="h-3.5 w-3.5" />
                          </button>
                          <a
                            href={href}
                            target="_blank"
                            rel="noreferrer"
                            title="開啟 Amazon.ca 商品頁"
                            aria-label="開啟 Amazon.ca 商品頁"
                            className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => onSelectItemForEditor(toSyntheticDeal(item))}
                            title="以此商品生成 Amazon 帖文"
                            aria-label="以此商品生成 Amazon 帖文"
                            className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 text-white hover:from-indigo-700 hover:to-violet-700"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Pagination footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
              <span>
                第 {page} 頁
                {typeof totalResultCount === "number"
                  ? ` · 約 ${totalResultCount.toLocaleString()} 項結果`
                  : ""}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={searching || page <= 1}
                  onClick={() => void runSearch(Math.max(1, page - 1))}
                  className="inline-flex h-7 items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> 上一頁
                </button>
                <button
                  type="button"
                  disabled={searching || page >= maxPages || items.length < 10}
                  onClick={() => void runSearch(Math.min(maxPages, page + 1))}
                  className="inline-flex h-7 items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                >
                  下一頁 <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      <AmazonProductDetailsPopup
        open={Boolean(detailsItem)}
        asin={detailsItem?.asin ?? null}
        knownItem={detailsItem}
        fallbackTitle={detailsItem?.title ?? null}
        onStateChange={onStateChange}
        onClose={() => setDetailsItem(null)}
      />
    </section>
  );
}
