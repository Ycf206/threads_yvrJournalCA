import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Eraser,
  ExternalLink,
  ImagePlus,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShoppingBag,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import {
  DEFAULT_TOPIC_TAG,
  type AmazonCreatorsItemSummary,
  type AmazonCreatorsRuntimeState,
  type AmazonDeal,
  type AmazonDealOptions,
  type AmazonPublishSourceType,
  type AmazonStructuredFields,
  type Channel,
} from "../../shared/types";
import {
  computeAmazonDealMetrics,
  formatNumericPriceInput,
  parsePositivePrice,
  reconcileCuratedPromoOptions,
  roundCurrency,
} from "../../shared/amazonPromo";
import { api } from "../api";
import {
  buildPreviewContent,
  extractFirstHttpUrl,
  formatVancouverTime,
  readAmazonAutoGeneratePref,
} from "../utils";
import { CharCapacityBar } from "./composer/CharCapacityBar";
import { ComposerMediaManager } from "./composer/ComposerMediaManager";
import { ThreadsPreviewCard, type PreviewReplyItem } from "./composer/ThreadsPreviewCard";
import {
  cleanupTempUploadKeys,
  useComposerMedia,
  useContentHistory,
  useIsDesktop,
} from "./composer/useComposerMedia";
import { useLinkPreview } from "./composer/useLinkPreview";

interface AmazonEditorModalProps {
  deal: AmazonDeal | null;
  channels: Channel[];
  initialStyleReference: string;
  username: string | null;
  r2UploadsConfigured: boolean;
  amazonCreatorsState: AmazonCreatorsRuntimeState;
  onClose: () => void;
  onPublished: () => void;
  notify: (type: "success" | "error" | "info", text: string) => void;
}

const EMPTY_STRUCTURED_FIELDS: Required<AmazonStructuredFields> = {
  brand: "",
  currentPrice: "",
  originalPrice: "",
  savingsAmount: "",
  discountPercent: "",
  lowestPriceDays: "",
  dealBadge: "",
  dealPercentClaimed: "",
  dealStartTime: "",
  dealEndTime: "",
  extraPromo: "",
};

const EMPTY_DEAL_OPTIONS: Required<AmazonDealOptions> = {
  useCoupon: false,
  couponDiscountAmount: "",
  couponFinalPrice: "",
  usePromoCode: false,
  promoCode: "",
  promoDiscountAmount: "",
  promoFinalPrice: "",
  useOtherPromo: false,
  otherPromoText: "",
};

function buildInitialDealOptionsFromDeal(
  deal: AmazonDeal | null
): Required<AmazonDealOptions> {
  const init = deal?.initial_deal_options;
  const meta = deal?.curated_meta;
  if (meta && (meta.hasCoupon || meta.hasPromoCode || init?.useOtherPromo)) {
    const livePrice =
      deal?.creators_item?.priceAmount ??
      parsePositivePrice(deal?.creators_item?.priceDisplay) ??
      (!meta.hasPromoCode ? parsePositivePrice(deal?.current_price) : null);
    return reconcileCuratedPromoOptions({
      livePriceNum: livePrice,
      hasCoupon: Boolean(meta.hasCoupon),
      couponAmount: meta.couponAmount,
      couponPercentOff: meta.couponPercentOff,
      hasPromoCode: Boolean(meta.hasPromoCode),
      promoCode: meta.promoCode ?? init?.promoCode,
      targetFinalPrice: meta.targetFinalPrice,
      otherPromoText: init?.otherPromoText,
    });
  }
  if (!init) return { ...EMPTY_DEAL_OPTIONS };
  return {
    useCoupon: Boolean(init.useCoupon),
    couponDiscountAmount: init.couponDiscountAmount?.trim() ?? "",
    couponFinalPrice: init.couponFinalPrice?.trim() ?? "",
    usePromoCode: Boolean(init.usePromoCode),
    promoCode: init.promoCode?.trim() ?? "",
    promoDiscountAmount: init.promoDiscountAmount?.trim() ?? "",
    promoFinalPrice: init.promoFinalPrice?.trim() ?? "",
    useOtherPromo: Boolean(init.useOtherPromo),
    otherPromoText: init.otherPromoText?.trim() ?? "",
  };
}

function findShoppingChannel(channels: Channel[]): Channel | null {
  return (
    channels.find(
      (c) =>
        c.slug.toLowerCase() === "shopping" ||
        c.slug.toLowerCase().includes("deal") ||
        c.name.includes("購物") ||
        c.name.includes("優惠")
    ) ??
    channels[0] ??
    null
  );
}

function parsePriceNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function formatDealIsoToInput(raw: string | null | undefined): string {
  if (!raw?.trim()) return "";
  const d = new Date(raw.trim());
  if (Number.isNaN(d.getTime())) return raw.trim();
  return formatVancouverTime(d.toISOString());
}

function extractFeaturesOnlyFromDeal(deal: AmazonDeal | null): string {
  if (!deal?.features_json) return "";
  try {
    const parsed = JSON.parse(deal.features_json);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed
        .slice(0, 5)
        .map((feat) => String(feat).trim())
        .filter(Boolean)
        .map((text) => `- ${text}`)
        .join("\n");
    }
  } catch {
    // ignore malformed features_json
  }
  return "";
}

function extractFeaturesOnlyFromItem(item: AmazonCreatorsItemSummary | null): string {
  if (!item?.features || item.features.length === 0) return "";
  return item.features
    .slice(0, 5)
    .map((f) => f.trim())
    .filter(Boolean)
    .map((f) => `- ${f}`)
    .join("\n");
}

function buildInitialStructuredFieldsFromDeal(
  deal: AmazonDeal | null
): Required<AmazonStructuredFields> {
  if (!deal) return { ...EMPTY_STRUCTURED_FIELDS };

  const curNum = parsePriceNumber(deal.current_price);
  const origNum = parsePriceNumber(deal.original_price);
  let savingsAmount = "";
  const savedMatch = deal.price_summary?.match(/省\s*(\$[\d,.]+)/);
  if (savedMatch?.[1]) {
    savingsAmount = savedMatch[1];
  } else if (curNum && origNum && origNum > curNum) {
    savingsAmount = `$${(origNum - curNum).toFixed(2)}`;
  }

  const discountPercent =
    typeof deal.discount_pct === "number" && deal.discount_pct > 0
      ? `${Math.round(deal.discount_pct)}% OFF`
      : "";

  return {
    brand: deal.brand?.trim() ?? "",
    currentPrice: deal.current_price?.trim() ?? "",
    originalPrice: deal.original_price?.trim() ?? "",
    savingsAmount,
    discountPercent,
    lowestPriceDays: "",
    dealBadge: deal.deal_badge?.trim() ?? "",
    dealPercentClaimed: "",
    dealStartTime: "",
    dealEndTime: "",
    extraPromo: "",
  };
}

function buildStructuredFieldsFromCreatorsItem(
  item: AmazonCreatorsItemSummary,
  prevLowestPriceDays = ""
): Required<AmazonStructuredFields> {
  const curNum = item.priceAmount ?? parsePriceNumber(item.priceDisplay);
  const origNum = parsePriceNumber(item.savingBasisDisplay);
  let savingsAmount = item.savingsAmountDisplay?.trim() ?? "";
  if (!savingsAmount && curNum && origNum && origNum > curNum) {
    savingsAmount = `$${(origNum - curNum).toFixed(2)}`;
  }

  const discountPercent =
    typeof item.savingsPercent === "number" && item.savingsPercent > 0
      ? `${Math.round(item.savingsPercent)}% OFF`
      : "";

  const claimedPct =
    typeof item.dealPercentClaimed === "number" && Number.isFinite(item.dealPercentClaimed)
      ? `${Math.round(item.dealPercentClaimed)}%`
      : "";

  return {
    brand: item.brand?.trim() ?? "",
    currentPrice: item.priceDisplay?.trim() ?? "",
    originalPrice: item.savingBasisDisplay?.trim() ?? "",
    savingsAmount,
    discountPercent,
    lowestPriceDays: prevLowestPriceDays,
    dealBadge: item.dealBadge?.trim() ?? "",
    dealPercentClaimed: claimedPct,
    dealStartTime: formatDealIsoToInput(item.dealStartTime),
    dealEndTime: formatDealIsoToInput(item.dealEndTime),
    extraPromo: "",
  };
}

type LivePriceStatus = "matched" | "increased" | "decreased" | "loaded";

interface LiveVerifyState {
  status: "idle" | "loading" | "verified" | "degraded" | "error";
  item: AmazonCreatorsItemSummary | null;
  featuresText: string;
  isOutOfStock: boolean;
  priceStatus: LivePriceStatus;
  message: string | null;
}

const AMAZON_LINK_IN_FIRST_REPLY_STORAGE_KEY = "yvr_amazon_editor_link_in_first_reply_v1";

function readAmazonLinkInFirstReplyPref(): boolean {
  try {
    return window.localStorage.getItem(AMAZON_LINK_IN_FIRST_REPLY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function AmazonEditorModal({
  deal,
  channels,
  initialStyleReference,
  username,
  r2UploadsConfigured,
  amazonCreatorsState,
  onClose,
  onPublished,
  notify,
}: AmazonEditorModalProps) {
  const styleReference = initialStyleReference;

  const [creatorsState, setCreatorsState] =
    useState<AmazonCreatorsRuntimeState>(amazonCreatorsState);
  const [paidLink, setPaidLink] = useState(() => deal?.affiliate_url ?? "");
  const [linkInFirstReply, setLinkInFirstReply] = useState<boolean>(() =>
    readAmazonLinkInFirstReplyPref()
  );
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        AMAZON_LINK_IN_FIRST_REPLY_STORAGE_KEY,
        linkInFirstReply ? "1" : "0"
      );
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }, [linkInFirstReply]);

  const [productTitle, setProductTitle] = useState(() => deal?.title ?? "");
  const [structuredFields, setStructuredFields] = useState<Required<AmazonStructuredFields>>(() =>
    deal?.creators_item
      ? buildStructuredFieldsFromCreatorsItem(deal.creators_item)
      : buildInitialStructuredFieldsFromDeal(deal)
  );
  // 產品內容 only contains product highlights (商品重點)
  const [productInfo, setProductInfo] = useState(() =>
    deal?.creators_item
      ? extractFeaturesOnlyFromItem(deal.creators_item)
      : extractFeaturesOnlyFromDeal(deal)
  );

  // 額外優惠選項（勾選：頁面優惠券、結帳輸入優惠碼、其他優惠）
  const [dealOptions, setDealOptions] = useState<Required<AmazonDealOptions>>(() =>
    buildInitialDealOptionsFromDeal(deal)
  );
  const dealMetrics = useMemo(
    () => computeAmazonDealMetrics(structuredFields, dealOptions),
    [structuredFields, dealOptions]
  );

  // Manual URL/ASIN quick lookup + live Creators API verification
  const [manualLookupInput, setManualLookupInput] = useState("");
  const [manualLookupBusy, setManualLookupBusy] = useState(false);
  const [liveVerify, setLiveVerify] = useState<LiveVerifyState>(() => ({
    status: deal?.creators_item ? "verified" : "idle",
    item: deal?.creators_item ?? null,
    featuresText: deal?.creators_item
      ? extractFeaturesOnlyFromItem(deal.creators_item)
      : extractFeaturesOnlyFromDeal(deal),
    isOutOfStock: deal?.is_out_of_stock === 1,
    priceStatus: "loaded",
    message: null,
  }));

  const paidLinkDirtyRef = useRef(false);
  const productTitleDirtyRef = useRef(false);
  const structuredDirtyRef = useRef(false);
  const productInfoDirtyRef = useRef(false);
  const dealOptionsDirtyRef = useRef(false);

  const [content, setContent] = useState("");
  const [generating, setGenerating] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [mobilePane, setMobilePane] = useState<"edit" | "preview">("edit");

  const isDesktop = useIsDesktop();
  const selectedChannel = useMemo(() => findShoppingChannel(channels), [channels]);
  const history = useContentHistory("", 5);
  const media = useComposerMedia({ r2UploadsConfigured, notify });

  const updateStructuredField = useCallback(
    (key: keyof AmazonStructuredFields, value: string) => {
      structuredDirtyRef.current = true;
      setStructuredFields((prev) => ({ ...prev, [key]: value }));
    },
    []
  );

  // Mutual-sync promo input handlers: typing either 折扣金額 ($) or 折後價格 ($) automatically
  // computes its counterpart (and keeps stacked promo code in sync with page coupon).
  const handleCouponDiscountChange = useCallback(
    (val: string) => {
      dealOptionsDirtyRef.current = true;
      setDealOptions((prev) => {
        const next: Required<AmazonDealOptions> = { ...prev, couponDiscountAmount: val };
        const base =
          parsePositivePrice(structuredFields.currentPrice) ??
          parsePositivePrice(structuredFields.originalPrice);
        const disc = parsePositivePrice(val);
        if (base !== null && disc !== null && disc < base) {
          const couponFinal = roundCurrency(base - disc);
          next.couponFinalPrice = formatNumericPriceInput(couponFinal);
          if (next.usePromoCode) {
            const pFinal = parsePositivePrice(next.promoFinalPrice);
            const pDisc = parsePositivePrice(next.promoDiscountAmount);
            if (pFinal !== null && pFinal < couponFinal) {
              next.promoDiscountAmount = formatNumericPriceInput(couponFinal - pFinal);
            } else if (pDisc !== null && pDisc < couponFinal) {
              next.promoFinalPrice = formatNumericPriceInput(couponFinal - pDisc);
            }
          }
        } else if (!val.trim()) {
          next.couponFinalPrice = "";
        }
        return next;
      });
    },
    [structuredFields.currentPrice, structuredFields.originalPrice]
  );

  const handleCouponFinalPriceChange = useCallback(
    (val: string) => {
      dealOptionsDirtyRef.current = true;
      setDealOptions((prev) => {
        const next: Required<AmazonDealOptions> = { ...prev, couponFinalPrice: val };
        const base =
          parsePositivePrice(structuredFields.currentPrice) ??
          parsePositivePrice(structuredFields.originalPrice);
        const cFinal = parsePositivePrice(val);
        if (base !== null && cFinal !== null && cFinal < base) {
          next.couponDiscountAmount = formatNumericPriceInput(base - cFinal);
          if (next.usePromoCode) {
            const pFinal = parsePositivePrice(next.promoFinalPrice);
            const pDisc = parsePositivePrice(next.promoDiscountAmount);
            if (pFinal !== null && pFinal < cFinal) {
              next.promoDiscountAmount = formatNumericPriceInput(cFinal - pFinal);
            } else if (pDisc !== null && pDisc < cFinal) {
              next.promoFinalPrice = formatNumericPriceInput(cFinal - pDisc);
            }
          }
        } else if (!val.trim()) {
          next.couponDiscountAmount = "";
        }
        return next;
      });
    },
    [structuredFields.currentPrice, structuredFields.originalPrice]
  );

  const handlePromoDiscountChange = useCallback(
    (val: string) => {
      dealOptionsDirtyRef.current = true;
      setDealOptions((prev) => {
        const next: Required<AmazonDealOptions> = { ...prev, promoDiscountAmount: val };
        const base =
          parsePositivePrice(structuredFields.currentPrice) ??
          parsePositivePrice(structuredFields.originalPrice);
        const couponFinal = prev.useCoupon ? parsePositivePrice(prev.couponFinalPrice) : null;
        const promoBase = couponFinal ?? base;
        const pDisc = parsePositivePrice(val);
        if (promoBase !== null && pDisc !== null && pDisc < promoBase) {
          next.promoFinalPrice = formatNumericPriceInput(promoBase - pDisc);
        } else if (!val.trim()) {
          next.promoFinalPrice = "";
        }
        return next;
      });
    },
    [structuredFields.currentPrice, structuredFields.originalPrice]
  );

  const handlePromoFinalPriceChange = useCallback(
    (val: string) => {
      dealOptionsDirtyRef.current = true;
      setDealOptions((prev) => {
        const next: Required<AmazonDealOptions> = { ...prev, promoFinalPrice: val };
        const base =
          parsePositivePrice(structuredFields.currentPrice) ??
          parsePositivePrice(structuredFields.originalPrice);
        const couponFinal = prev.useCoupon ? parsePositivePrice(prev.couponFinalPrice) : null;
        const promoBase = couponFinal ?? base;
        const pFinal = parsePositivePrice(val);
        if (promoBase !== null && pFinal !== null && pFinal < promoBase) {
          next.promoDiscountAmount = formatNumericPriceInput(promoBase - pFinal);
        } else if (!val.trim()) {
          next.promoDiscountAmount = "";
        }
        return next;
      });
    },
    [structuredFields.currentPrice, structuredFields.originalPrice]
  );

  const applyCreatorsItemToFields = useCallback(
    (item: AmazonCreatorsItemSummary, forceApply: boolean) => {
      // 3.1: Always populate full official product title from Creators API unless user edited it
      if (
        item.title &&
        item.title.toUpperCase() !== item.asin.toUpperCase() &&
        (forceApply || !productTitleDirtyRef.current)
      ) {
        setProductTitle(item.title);
      }

      if (item.detailPageUrl && (forceApply || !paidLinkDirtyRef.current)) {
        setPaidLink(item.detailPageUrl);
      }

      if (forceApply || !structuredDirtyRef.current) {
        setStructuredFields((prev) =>
          buildStructuredFieldsFromCreatorsItem(item, prev.lowestPriceDays)
        );
      }

      // Auto-reconcile curated coupon & promo-code discountAmount / finalPrice once live Items price arrives
      const meta = deal?.curated_meta;
      if (meta && (meta.hasCoupon || meta.hasPromoCode) && (forceApply || !dealOptionsDirtyRef.current)) {
        const livePrice = item.priceAmount ?? parsePriceNumber(item.priceDisplay);
        setDealOptions(
          reconcileCuratedPromoOptions({
            livePriceNum: livePrice,
            hasCoupon: Boolean(meta.hasCoupon),
            couponAmount: meta.couponAmount,
            couponPercentOff: meta.couponPercentOff,
            hasPromoCode: Boolean(meta.hasPromoCode),
            promoCode: meta.promoCode ?? deal?.initial_deal_options?.promoCode,
            targetFinalPrice: meta.targetFinalPrice,
            otherPromoText: deal?.initial_deal_options?.otherPromoText,
          })
        );
      }

      const nextFeatures = extractFeaturesOnlyFromItem(item);
      if (nextFeatures && (forceApply || !productInfoDirtyRef.current)) {
        setProductInfo(nextFeatures);
      }
    },
    [deal?.curated_meta, deal?.initial_deal_options]
  );

  const runLiveVerifyForAsin = useCallback(
    async (asinOrUrl: string, options?: { silent?: boolean; forceApply?: boolean }) => {
      setLiveVerify((prev) => ({ ...prev, status: "loading", message: null }));
      try {
        const res = await api.lookupAmazonCreators({
          query: asinOrUrl,
          fallbackPriceSummary: deal?.price_summary || undefined,
        });
        setCreatorsState(res.creatorsState);

        if (res.degraded || !res.ok || !res.item) {
          setLiveVerify({
            status: res.degraded ? "degraded" : "error",
            item: null,
            featuresText: "",
            isOutOfStock: deal?.is_out_of_stock === 1,
            priceStatus: "loaded",
            message: res.fallbackReason || res.error || "目前使用基礎資料編輯",
          });
          if (!options?.silent && res.error && !res.degraded) {
            notify("info", res.error);
          }
          return;
        }

        const item = res.item;
        const recordedPrice = parsePriceNumber(deal?.current_price);
        const livePrice = item.priceAmount ?? parsePriceNumber(item.priceDisplay);
        const isStackedOrPromoCurated = Boolean(
          deal?.curated_meta?.hasPromoCode ||
            (deal?.curated_meta?.hasCoupon && !deal?.initial_deal_options?.couponFinalPrice)
        );
        let priceStatus: LivePriceStatus = "loaded";
        if (!isStackedOrPromoCurated && recordedPrice !== null && livePrice !== null) {
          if (Math.abs(livePrice - recordedPrice) < 0.01) {
            priceStatus = "matched";
          } else if (livePrice > recordedPrice) {
            priceStatus = "increased";
          } else {
            priceStatus = "decreased";
          }
        }

        applyCreatorsItemToFields(item, Boolean(options?.forceApply));

        setLiveVerify({
          status: "verified",
          item,
          featuresText: extractFeaturesOnlyFromItem(item),
          isOutOfStock: res.isOutOfStock,
          priceStatus,
          message: null,
        });
      } catch (err) {
        setLiveVerify({
          status: "degraded",
          item: null,
          featuresText: "",
          isOutOfStock: deal?.is_out_of_stock === 1,
          priceStatus: "loaded",
          message: err instanceof Error ? err.message : "無法連線 Amazon API，已自動使用基礎資料",
        });
      }
    },
    [
      deal?.price_summary,
      deal?.current_price,
      deal?.is_out_of_stock,
      deal?.curated_meta,
      deal?.initial_deal_options?.couponFinalPrice,
      applyCreatorsItemToFields,
      notify,
    ]
  );

  // Auto-verify live price, full title & deal details once when opening a deal with an ASIN
  useEffect(() => {
    if (!deal?.asin) return;
    if (!deal.id && deal.api_enriched_at) return;
    if (amazonCreatorsState.status !== "active") {
      setLiveVerify({
        status: "degraded",
        item: null,
        featuresText: extractFeaturesOnlyFromDeal(deal),
        isOutOfStock: deal.is_out_of_stock === 1,
        priceStatus: "loaded",
        message: "目前使用既有商品資料（不影響生成與發佈）",
      });
      return;
    }
    void runLiveVerifyForAsin(deal.asin, { silent: true });
  }, [
    deal?.asin,
    deal?.id,
    deal?.api_enriched_at,
    deal?.is_out_of_stock,
    deal,
    amazonCreatorsState.status,
    runLiveVerifyForAsin,
  ]);

  async function handleManualLookup(e: React.FormEvent) {
    e.preventDefault();
    const q = manualLookupInput.trim();
    if (!q) return;
    setManualLookupBusy(true);
    try {
      const res = await api.lookupAmazonCreators({ query: q });
      setCreatorsState(res.creatorsState);
      if (!res.ok || !res.item) {
        notify("error", res.fallbackReason || res.error || "查詢失敗");
        return;
      }
      const item = res.item;
      productTitleDirtyRef.current = false;
      paidLinkDirtyRef.current = false;
      structuredDirtyRef.current = false;
      productInfoDirtyRef.current = false;
      applyCreatorsItemToFields(item, true);

      setLiveVerify({
        status: "verified",
        item,
        featuresText: extractFeaturesOnlyFromItem(item),
        isOutOfStock: res.isOutOfStock,
        priceStatus: "loaded",
        message: null,
      });
      notify(
        res.isOutOfStock ? "info" : "success",
        res.isOutOfStock
          ? `已載入 ${item.asin}，但目前顯示缺貨／無價`
          : `已載入 ${item.asin} 官方商品資訊與聯盟連結`
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "查詢失敗");
    } finally {
      setManualLookupBusy(false);
    }
  }

  const cleanPaidLink = paidLink.trim().replace(/^Paid\s+link\s*:\s*/i, "").trim();
  const effectiveLinkInFirstReply = Boolean(cleanPaidLink && linkInFirstReply);
  const appendPaidLinkToBody = Boolean(cleanPaidLink && !linkInFirstReply);

  const finalPreviewText = useMemo(() => {
    if (!content.trim() && !appendPaidLinkToBody) return "";
    return buildPreviewContent({
      body: content,
      channelName: selectedChannel?.name ?? null,
      includeSourceUrl: appendPaidLinkToBody,
      sourceUrl: cleanPaidLink || null,
      sourceUrlPrefix: "Paid link: ",
    });
  }, [content, selectedChannel?.name, cleanPaidLink, appendPaidLinkToBody]);

  const deferredPreviewText = useDeferredValue(finalPreviewText);
  const charCount = finalPreviewText.length;
  const isOverLimit = charCount > 500;

  const effectiveMediaType: "TEXT" | "IMAGE" = media.images.length > 0 ? "IMAGE" : "TEXT";
  const firstUrlInText = useMemo(
    () => extractFirstHttpUrl(deferredPreviewText),
    [deferredPreviewText]
  );

  const resolvedCreatorsItem = liveVerify.item ?? deal?.creators_item ?? null;
  const resolvedImageUrl = (resolvedCreatorsItem?.imageUrl ?? deal?.image_url ?? "").trim();
  const [thumbFailed, setThumbFailed] = useState(false);

  useEffect(() => {
    setThumbFailed(false);
  }, [resolvedImageUrl]);

  const isMainImageAttached = useMemo(
    () => Boolean(resolvedImageUrl && media.images.some((img) => img.url === resolvedImageUrl)),
    [resolvedImageUrl, media.images]
  );

  const handleAttachMainImage = useCallback(() => {
    if (!/^https?:\/\//i.test(resolvedImageUrl)) return;
    if (isMainImageAttached) {
      notify("info", "商品主圖已加入帖文圖片中");
      return;
    }
    const asinTag = resolvedCreatorsItem?.asin || deal?.asin || "item";
    media.setImages((prev) => [
      {
        id: `amazon-${asinTag}-${Date.now()}`,
        url: resolvedImageUrl,
        r2Key: null,
        sizeKb: null,
      },
      ...prev.filter((img) => img.url !== resolvedImageUrl),
    ]);
    notify("success", "已將商品高解析主圖加入帖文");
  }, [resolvedImageUrl, isMainImageAttached, resolvedCreatorsItem?.asin, deal?.asin, media, notify]);

  const linkPreview = useLinkPreview({
    detectedUrl: firstUrlInText,
    enabled: effectiveMediaType === "TEXT",
    fallbackTitle: productTitle.trim() || undefined,
    fallbackImageUrl: resolvedImageUrl || null,
  });

  const previewReplyItems = useMemo<PreviewReplyItem[]>(
    () =>
      effectiveLinkInFirstReply
        ? [
            {
              key: "first-reply-paid-link",
              label: "首則留言連結",
              text: `Paid link: ${cleanPaidLink}`,
              isLinkReply: true,
            },
          ]
        : [],
    [effectiveLinkInFirstReply, cleanPaidLink]
  );

  const hasAnyStructuredData = useMemo(
    () => Object.values(structuredFields).some((v) => v.trim().length > 0),
    [structuredFields]
  );

  function handleResetForm() {
    media.handleClearAllImages();
    paidLinkDirtyRef.current = false;
    productTitleDirtyRef.current = false;
    structuredDirtyRef.current = false;
    productInfoDirtyRef.current = false;
    dealOptionsDirtyRef.current = false;
    setPaidLink(liveVerify.item?.detailPageUrl ?? deal?.affiliate_url ?? "");
    setProductTitle(liveVerify.item?.title ?? deal?.title ?? "");
    setStructuredFields(
      liveVerify.item
        ? buildStructuredFieldsFromCreatorsItem(liveVerify.item)
        : buildInitialStructuredFieldsFromDeal(deal)
    );
    if (deal?.curated_meta && liveVerify.item) {
      const livePrice =
        liveVerify.item.priceAmount ?? parsePriceNumber(liveVerify.item.priceDisplay);
      setDealOptions(
        reconcileCuratedPromoOptions({
          livePriceNum: livePrice,
          hasCoupon: Boolean(deal.curated_meta.hasCoupon),
          couponAmount: deal.curated_meta.couponAmount,
          couponPercentOff: deal.curated_meta.couponPercentOff,
          hasPromoCode: Boolean(deal.curated_meta.hasPromoCode),
          promoCode: deal.curated_meta.promoCode ?? deal.initial_deal_options?.promoCode,
          targetFinalPrice: deal.curated_meta.targetFinalPrice,
          otherPromoText: deal.initial_deal_options?.otherPromoText,
        })
      );
    } else {
      setDealOptions(buildInitialDealOptionsFromDeal(deal));
    }
    setProductInfo(liveVerify.featuresText || extractFeaturesOnlyFromDeal(deal));
    setContent("");
    history.resetHistory("");
    linkPreview.resetDismissed();
  }

  const autoGeneratedOnceRef = useRef(false);
  const handleGenerateRef = useRef<() => Promise<void>>(async () => {});

  async function handleGenerate() {
    if (!productTitle.trim() && !productInfo.trim() && !hasAnyStructuredData) {
      notify("error", "請先輸入 Amazon 產品標題、價格資訊或商品重點");
      return;
    }

    setGenerating(true);
    try {
      const res = await api.generateAmazonPost({
        styleReference,
        productTitle: productTitle.trim(),
        productInfo: productInfo.trim(),
        paidLink: cleanPaidLink,
        channelId: selectedChannel?.id ?? null,
        structuredFields,
        dealOptions,
      });
      history.recordVersion(content, res.content);
      setContent(res.content);
      notify("success", `已透過 ${res.model} 生成 Amazon 帖文`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Gemini 生成失敗");
    } finally {
      setGenerating(false);
    }
  }
  handleGenerateRef.current = handleGenerate;

  // Optional auto-generate on open (configured in Amazon Settings): waits for initial live price verification if needed
  useEffect(() => {
    if (autoGeneratedOnceRef.current) return;
    if (!deal || !readAmazonAutoGeneratePref()) return;
    if (content.trim() || generating) return;

    const needsLiveVerify =
      Boolean(deal.asin) &&
      !( !deal.id && deal.api_enriched_at ) &&
      amazonCreatorsState.status === "active";
    if (needsLiveVerify && (liveVerify.status === "idle" || liveVerify.status === "loading")) {
      return;
    }
    if (!productTitle.trim() && !productInfo.trim() && !hasAnyStructuredData) {
      return;
    }

    autoGeneratedOnceRef.current = true;
    void handleGenerateRef.current();
  }, [
    deal,
    amazonCreatorsState.status,
    liveVerify.status,
    productTitle,
    productInfo,
    hasAnyStructuredData,
    content,
    generating,
  ]);

  const handlePublish = useCallback(async () => {
    if (publishing || media.uploadingImage) return;
    if (!content.trim()) {
      notify("error", "請先生成或輸入帖文內容");
      return;
    }
    if (isOverLimit) {
      notify("error", `最終帖文長度 ${charCount} 字元，不可超過 500 字元`);
      return;
    }

    setPublishing(true);
    try {
      const finalMediaType = media.images.length > 0 ? "IMAGE" : "TEXT";
      const finalUrls = finalMediaType === "IMAGE" ? media.images.map((img) => img.url) : [];
      const amazonSourceType: AmazonPublishSourceType = deal ? "search" : "manual";
      const resolvedAsin =
        liveVerify.item?.asin?.trim() || deal?.asin?.trim() || null;
      const resolvedProductTitle =
        productTitle.trim() ||
        deal?.title?.trim() ||
        liveVerify.item?.title?.trim() ||
        content
          .split("\n")
          .map((l) => l.trim())
          .find(Boolean)
          ?.slice(0, 120) ||
        "Amazon 商品";
      const resolvedProductUrl =
        cleanPaidLink ||
        deal?.affiliate_url ||
        liveVerify.item?.detailPageUrl ||
        deal?.amazon_url ||
        (resolvedAsin ? `https://www.amazon.ca/dp/${resolvedAsin}` : null);

      const res = await api.publishDirectPost({
        content,
        channel_id: selectedChannel?.id ?? null,
        feed_item_id: null,
        amazon_publish: {
          source_type: amazonSourceType,
          product_title: resolvedProductTitle,
          product_url: resolvedProductUrl,
          asin: resolvedAsin,
        },
        media_type: finalMediaType,
        image_url: finalUrls[0] ?? null,
        image_urls: finalUrls,
        link_attachment: finalMediaType === "TEXT" ? linkPreview.activeLinkAttachment : null,
        topic_tag: DEFAULT_TOPIC_TAG,
        source_url: cleanPaidLink || null,
        include_source_url: appendPaidLinkToBody,
        link_in_first_reply: effectiveLinkInFirstReply,
        source_url_prefix: cleanPaidLink ? "Paid link: " : null,
      });

      media.markCommitted();
      if (finalMediaType !== "IMAGE") {
        cleanupTempUploadKeys(media.images.map((img) => img.r2Key));
      }
      media.setImages([]);

      const replyErrors = res.replyErrors ?? [];
      if (replyErrors.length > 0) {
        notify("error", `主帖已發佈，但首則留言連結發佈失敗：${replyErrors[0]}`);
      } else if (res.linkReplyPublished) {
        notify("success", "已發佈 Amazon 帖文至 Threads，並於首則留言附上 Paid link！");
      } else {
        notify(
          "success",
          finalUrls.length >= 2
            ? `已發佈 Amazon 多圖輪播帖文（${finalUrls.length} 張）至 Threads！`
            : "已發佈 Amazon 帖文至 Threads！"
        );
      }
      onPublished();
      onClose();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "發佈至 Threads 失敗");
    } finally {
      setPublishing(false);
    }
  }, [
    publishing,
    media,
    content,
    isOverLimit,
    charCount,
    selectedChannel?.id,
    deal,
    liveVerify.item,
    productTitle,
    linkPreview.activeLinkAttachment,
    cleanPaidLink,
    appendPaidLinkToBody,
    effectiveLinkInFirstReply,
    notify,
    onPublished,
    onClose,
  ]);

  const hasUnsavedChanges = Boolean(content.trim()) || media.images.length > 0;

  const forceCloseModal = useCallback(() => {
    cleanupTempUploadKeys(media.imagesRef.current.map((img) => img.r2Key));
    onClose();
  }, [media, onClose]);

  const requestCloseModal = useCallback(() => {
    if (publishing || generating || media.uploadingImage) return;
    if (hasUnsavedChanges && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    forceCloseModal();
  }, [
    publishing,
    generating,
    media.uploadingImage,
    hasUnsavedChanges,
    confirmDiscard,
    forceCloseModal,
  ]);

  useEffect(() => {
    if (confirmDiscard) setConfirmDiscard(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, media.images]);

  // Keyboard shortcuts: Esc to safely close, Cmd/Ctrl+Enter to publish
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !publishing && !generating && !media.uploadingImage) {
        e.preventDefault();
        requestCloseModal();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !generating) {
        e.preventDefault();
        void handlePublish();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [publishing, generating, media.uploadingImage, requestCloseModal, handlePublish]);

  const shouldRenderPreview = isDesktop || mobilePane === "preview";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4"
      onPaste={(e) => {
        media.handlePasteImages(e);
      }}
    >
      <div className="animate-yvr-modal flex max-h-[95dvh] sm:max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-3xl sm:rounded-2xl bg-white shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
              <ShoppingBag className="h-4 w-4" />
            </div>
            <h2 className="truncate text-sm sm:text-base font-bold text-slate-900">
              {deal ? "Amazon 優惠帖文生成" : "新增 Amazon 帖文"}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div className="inline-flex lg:hidden rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setMobilePane("edit")}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  mobilePane === "edit"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                編輯
              </button>
              <button
                type="button"
                onClick={() => setMobilePane("preview")}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                  mobilePane === "preview"
                    ? "bg-white text-slate-900 shadow-2xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                預覽
              </button>
            </div>
            <button
              type="button"
              onClick={handleResetForm}
              title="重設商品與帖文欄位"
              aria-label="重設商品與帖文欄位"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={publishing || generating}
              onClick={requestCloseModal}
              title="關閉"
              aria-label="關閉"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 sm:p-5">
          <div className="grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12">
            {/* Left Column: Inputs & Content */}
            <div
              className={`min-w-0 space-y-3.5 lg:col-span-7 ${
                mobilePane === "preview" ? "hidden lg:block" : ""
              }`}
            >
              {/* Manual Mode URL / ASIN Quick Lookup (icon-only search button) */}
              {!deal && creatorsState.status === "active" && (
                <form
                  onSubmit={(e) => void handleManualLookup(e)}
                  className="flex items-center gap-1.5 rounded-xl border border-indigo-200/80 bg-indigo-50/50 p-2"
                >
                  <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-indigo-400" />
                    <input
                      type="text"
                      value={manualLookupInput}
                      onChange={(e) => setManualLookupInput(e.target.value)}
                      placeholder="貼上 Amazon.ca 網址或 ASIN 匯入商品與價格資訊..."
                      className="w-full rounded-lg border border-indigo-200 bg-white pl-8 pr-2.5 py-1.5 text-base sm:text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={manualLookupBusy || !manualLookupInput.trim()}
                    title="載入商品資料"
                    aria-label="載入商品資料"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {manualLookupBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Search className="h-4 w-4" />
                    )}
                  </button>
                </form>
              )}

              {/* Quick Deal Reference Strip (upgraded to match Walmart blue strip) */}
              {(deal || resolvedCreatorsItem) && (() => {
                const refAsin = resolvedCreatorsItem?.asin || deal?.asin || null;
                const refPct = resolvedCreatorsItem?.savingsPercent ?? deal?.discount_pct ?? null;
                const refCurPrice =
                  structuredFields.currentPrice.trim() ||
                  resolvedCreatorsItem?.priceDisplay ||
                  deal?.current_price ||
                  null;
                const refOrigPrice =
                  structuredFields.originalPrice.trim() ||
                  resolvedCreatorsItem?.savingBasisDisplay ||
                  deal?.original_price ||
                  null;
                const refSavings =
                  structuredFields.savingsAmount.trim() ||
                  resolvedCreatorsItem?.savingsAmountDisplay ||
                  null;
                const refClaimed = resolvedCreatorsItem?.dealPercentClaimed ?? null;
                const refRating = resolvedCreatorsItem?.starRating ?? null;
                const refReviews = resolvedCreatorsItem?.reviewCount ?? null;
                const hasRow2 =
                  (typeof refClaimed === "number" && refClaimed > 0) ||
                  (typeof refRating === "number" && refRating > 0);
                const refExternalUrl =
                  resolvedCreatorsItem?.detailPageUrl ||
                  deal?.affiliate_url ||
                  deal?.amazon_url ||
                  null;

                return (
                  <div className="flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-2.5">
                    {resolvedImageUrl && !thumbFailed && (
                      <a
                        href={resolvedImageUrl}
                        target="_blank"
                        rel="noreferrer"
                        title="開啟高解析主圖"
                        className="shrink-0"
                      >
                        <img
                          src={resolvedImageUrl}
                          alt={productTitle || deal?.title || "Amazon 商品"}
                          onError={() => setThumbFailed(true)}
                          className="h-14 w-14 rounded-lg border border-amber-200/80 bg-white object-contain p-1"
                        />
                      </a>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        {liveVerify.status !== "idle" &&
                          (() => {
                            const isPriceChangedOrOos =
                              liveVerify.status === "verified" &&
                              Boolean(liveVerify.item) &&
                              (liveVerify.isOutOfStock ||
                                liveVerify.priceStatus === "increased" ||
                                liveVerify.priceStatus === "decreased");
                            const tooltipText =
                              liveVerify.status === "loading"
                                ? "正在核對最新價格與商品資料..."
                                : liveVerify.status === "verified" && liveVerify.item
                                  ? liveVerify.isOutOfStock
                                    ? "缺貨／暫無售價，建議確認後再發佈"
                                    : liveVerify.priceStatus === "increased"
                                      ? `價格有變動（較清單上漲：${deal?.current_price ?? "—"} → ${liveVerify.item.priceDisplay ?? "—"}）`
                                      : liveVerify.priceStatus === "decreased"
                                        ? `價格有變動（較清單更低：${deal?.current_price ?? "—"} → ${liveVerify.item.priceDisplay ?? "—"}）`
                                        : liveVerify.priceStatus === "matched"
                                          ? `最新價格相符（${liveVerify.item.priceDisplay ?? "已驗證"}）`
                                          : `已核對最新價格（${liveVerify.item.priceDisplay ?? "已驗證"}）`
                                  : liveVerify.message || "無法核對即時價格，目前使用基礎資料";

                            return (
                              <span
                                tabIndex={0}
                                aria-label={tooltipText}
                                className="group relative inline-flex shrink-0 items-center cursor-default outline-none"
                              >
                                {liveVerify.status === "loading" ? (
                                  <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                                ) : liveVerify.status === "verified" && liveVerify.item ? (
                                  isPriceChangedOrOos ? (
                                    <AlertCircle
                                      className={`h-4 w-4 ${
                                        liveVerify.isOutOfStock ? "text-rose-600" : "text-amber-600"
                                      }`}
                                    />
                                  ) : (
                                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                                  )
                                ) : (
                                  <AlertCircle className="h-4 w-4 text-slate-400" />
                                )}
                                <span
                                  role="tooltip"
                                  className="pointer-events-none invisible opacity-0 group-hover:visible group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100 transition-opacity absolute left-0 top-full z-30 mt-1.5 w-max max-w-[260px] whitespace-normal rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium leading-snug text-white shadow-lg"
                                >
                                  {tooltipText}
                                </span>
                              </span>
                            );
                          })()}
                        {typeof refPct === "number" && refPct > 0 && (
                          <span className="inline-flex items-center rounded-md bg-rose-600 px-1.5 py-0.5 font-mono text-[11px] font-bold text-white">
                            -{Math.round(refPct)}%
                          </span>
                        )}
                        {refCurPrice && (
                          <span className="font-mono font-bold text-emerald-700">
                            {refCurPrice}
                          </span>
                        )}
                        {refOrigPrice && (
                          <span className="font-mono text-slate-400 line-through">
                            {refOrigPrice}
                          </span>
                        )}
                        {refSavings && (
                          <span className="font-mono text-[11px] font-medium text-rose-600">
                            省 {refSavings}
                          </span>
                        )}
                        {refAsin && (
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(refAsin);
                              notify("success", `已複製 ASIN：${refAsin}`);
                            }}
                            title="點擊複製 ASIN"
                            aria-label={`複製 ASIN ${refAsin}`}
                            className="rounded px-1 py-0.5 font-mono text-[10px] text-slate-500 transition hover:bg-amber-200/60 hover:text-slate-900 active:scale-95"
                          >
                            {refAsin}
                          </button>
                        )}
                      </div>

                      {hasRow2 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                          {typeof refClaimed === "number" && refClaimed > 0 && (
                            <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
                              已搶購 {Math.round(refClaimed)}%
                            </span>
                          )}
                          {typeof refRating === "number" && refRating > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-amber-700">
                              <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                              {refRating.toFixed(1)}
                              {typeof refReviews === "number" && refReviews > 0 && (
                                <span className="font-normal text-slate-400">
                                  ({refReviews.toLocaleString()})
                                </span>
                              )}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {resolvedImageUrl && (
                        <button
                          type="button"
                          onClick={handleAttachMainImage}
                          title={isMainImageAttached ? "商品主圖已加入帖文" : "將高解析主圖加入帖文"}
                          aria-label="將高解析主圖加入帖文"
                          className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                            isMainImageAttached
                              ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                              : "border-amber-300 bg-white text-amber-800 hover:bg-amber-100/70"
                          }`}
                        >
                          <ImagePlus className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {refAsin && creatorsState.status === "active" && (
                        <button
                          type="button"
                          disabled={liveVerify.status === "loading"}
                          onClick={() =>
                            void runLiveVerifyForAsin(refAsin, {
                              silent: false,
                              forceApply: true,
                            })
                          }
                          title="透過 Amazon API 重新核對即時價錢與標題"
                          aria-label="重新核對即時價錢與標題"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-amber-300 bg-white text-amber-800 hover:bg-amber-100/70 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${
                              liveVerify.status === "loading" ? "animate-spin" : ""
                            }`}
                          />
                        </button>
                      )}
                      {refExternalUrl && (
                        <a
                          href={refExternalUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="開啟 Amazon.ca 商品頁"
                          aria-label="開啟 Amazon.ca 商品頁"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Paid Link */}
              <div>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                    <Link2 className="h-3.5 w-3.5 text-slate-500" />
                    付款連結
                  </label>
                  <div className="flex items-center gap-1.5">
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                      <button
                        type="button"
                        disabled={!cleanPaidLink}
                        onClick={() => setLinkInFirstReply(false)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-40 ${
                          !linkInFirstReply
                            ? "bg-slate-900 text-white shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        附於文末
                      </button>
                      <button
                        type="button"
                        disabled={!cleanPaidLink}
                        onClick={() => setLinkInFirstReply(true)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-40 ${
                          linkInFirstReply
                            ? "bg-indigo-600 text-white shadow-2xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        首則留言
                      </button>
                    </div>
                    {/^https?:\/\//i.test(cleanPaidLink) && (
                      <a
                        href={cleanPaidLink}
                        target="_blank"
                        rel="noreferrer"
                        title="開啟付款連結"
                        aria-label="開啟付款連結"
                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-indigo-600 hover:bg-indigo-50 hover:text-indigo-800"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                </div>
                <div className="relative flex items-center">
                  <input
                    type="url"
                    value={paidLink}
                    onChange={(e) => {
                      paidLinkDirtyRef.current = true;
                      setPaidLink(e.target.value);
                    }}
                    placeholder="https://amzn.to/... 或 https://www.amazon.ca/..."
                    className="w-full rounded-xl border border-slate-300 bg-white pl-3.5 pr-9 py-2.5 sm:py-2 font-mono text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                  {paidLink && (
                    <button
                      type="button"
                      onClick={() => {
                        paidLinkDirtyRef.current = true;
                        setPaidLink("");
                      }}
                      title="清除付款連結"
                      aria-label="清除付款連結"
                      className="absolute right-1.5 inline-flex h-7 w-7 sm:h-5 sm:w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Product Title */}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">產品標題</label>
                <div className="relative flex items-center">
                  <input
                    type="text"
                    value={productTitle}
                    onChange={(e) => {
                      productTitleDirtyRef.current = true;
                      setProductTitle(e.target.value);
                    }}
                    placeholder="貼上或輸入 Amazon 完整商品標題..."
                    className="w-full rounded-xl border border-slate-300 bg-white pl-3.5 pr-9 py-2.5 sm:py-2 text-base sm:text-sm text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                  {productTitle && (
                    <button
                      type="button"
                      onClick={() => {
                        productTitleDirtyRef.current = true;
                        setProductTitle("");
                      }}
                      title="清除產品標題"
                      aria-label="清除產品標題"
                      className="absolute right-1.5 inline-flex h-7 w-7 sm:h-5 sm:w-5 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Structured Price, Lowest-Price Record & Promo Input Grid */}
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">商品價格與促銷資料</span>
                  {hasAnyStructuredData && (
                    <button
                      type="button"
                      onClick={() => {
                        structuredDirtyRef.current = true;
                        setStructuredFields({ ...EMPTY_STRUCTURED_FIELDS });
                      }}
                      title="清除所有價格與促銷欄位"
                      aria-label="清除價格與促銷欄位"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                    >
                      <Eraser className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <StructuredFieldInput
                    label="品牌"
                    value={structuredFields.brand}
                    onChange={(v) => updateStructuredField("brand", v)}
                    placeholder="例：Sony"
                  />
                  <StructuredFieldInput
                    label="現價"
                    value={structuredFields.currentPrice}
                    onChange={(v) => updateStructuredField("currentPrice", v)}
                    placeholder="例：$188.16"
                    mono
                  />
                  <StructuredFieldInput
                    label="原價"
                    value={structuredFields.originalPrice}
                    onChange={(v) => updateStructuredField("originalPrice", v)}
                    placeholder="例：$299.99"
                    mono
                  />
                  <StructuredFieldInput
                    label="節省差額"
                    value={structuredFields.savingsAmount}
                    onChange={(v) => updateStructuredField("savingsAmount", v)}
                    placeholder="例：$111.83"
                    mono
                  />
                  <StructuredFieldInput
                    label="折扣百分比"
                    value={structuredFields.discountPercent}
                    onChange={(v) => updateStructuredField("discountPercent", v)}
                    placeholder="例：37% OFF"
                    mono
                  />
                  <StructuredFieldInput
                    label="多少天最低價"
                    value={structuredFields.lowestPriceDays}
                    onChange={(v) => updateStructuredField("lowestPriceDays", v)}
                    placeholder="例：30 或 歷史最低"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <StructuredFieldInput
                    label="促銷活動徽章"
                    value={structuredFields.dealBadge}
                    onChange={(v) => updateStructuredField("dealBadge", v)}
                    placeholder="例：Limited time deal"
                  />
                  <StructuredFieldInput
                    label="活動已被搶購 %"
                    value={structuredFields.dealPercentClaimed}
                    onChange={(v) => updateStructuredField("dealPercentClaimed", v)}
                    placeholder="例：38%"
                    mono
                  />
                  <StructuredFieldInput
                    label="促銷開始時間"
                    value={structuredFields.dealStartTime}
                    onChange={(v) => updateStructuredField("dealStartTime", v)}
                    placeholder="例：12/25 09:00"
                  />
                  <StructuredFieldInput
                    label="促銷結束時間"
                    value={structuredFields.dealEndTime}
                    onChange={(v) => updateStructuredField("dealEndTime", v)}
                    placeholder="例：12/26 23:59"
                  />
                </div>

                {/* Extra Promo Options Checkboxes (Coupon, Promo Code, Other) */}
                <div className="space-y-2 border-t border-slate-200/80 pt-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-600">額外優惠選項</span>
                    {(dealOptions.useCoupon ||
                      dealOptions.usePromoCode ||
                      dealOptions.useOtherPromo) && (
                      <button
                        type="button"
                        onClick={() => {
                          dealOptionsDirtyRef.current = true;
                          setDealOptions({ ...EMPTY_DEAL_OPTIONS });
                        }}
                        title="清除額外優惠選項"
                        aria-label="清除額外優惠選項"
                        className="inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                      >
                        <Eraser className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  {/* 1. 頁面優惠券 */}
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-800">
                      <input
                        type="checkbox"
                        checked={dealOptions.useCoupon}
                        onChange={(e) => {
                          dealOptionsDirtyRef.current = true;
                          setDealOptions((prev) => ({ ...prev, useCoupon: e.target.checked }));
                        }}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                      />
                      頁面優惠券
                    </label>
                    {dealOptions.useCoupon && (
                      <div className="mt-2 space-y-1.5">
                        <div className="grid grid-cols-2 gap-2">
                          <StructuredFieldInput
                            label="折扣金額 ($)"
                            value={dealOptions.couponDiscountAmount}
                            onChange={handleCouponDiscountChange}
                            mono
                            inputMode="decimal"
                          />
                          <StructuredFieldInput
                            label="折後價格 ($)"
                            value={dealOptions.couponFinalPrice}
                            onChange={handleCouponFinalPriceChange}
                            mono
                            inputMode="decimal"
                          />
                        </div>
                        {(dealMetrics.coupon.extraOffDisplay || dealMetrics.coupon.finalPriceDisplay) &&
                          !dealMetrics.coupon.invalidNotLowerThanCurrent && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-emerald-700">
                              {dealMetrics.coupon.extraOffDisplay && (
                                <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 font-mono">
                                  額外 {dealMetrics.coupon.extraOffDisplay}
                                  {dealMetrics.coupon.extraPctOffDisplay
                                    ? ` (${dealMetrics.coupon.extraPctOffDisplay})`
                                    : ""}
                                </span>
                              )}
                              {dealMetrics.coupon.finalPriceDisplay && (
                                <span className="text-slate-500">
                                  券後 {dealMetrics.coupon.finalPriceDisplay}
                                </span>
                              )}
                            </div>
                          )}
                        {dealMetrics.coupon.invalidNotLowerThanCurrent && (
                          <p className="text-[11px] text-amber-600">
                            折後價格與折扣金額需低於產品現價，才能計算額外優惠
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 2. 結帳輸入優惠碼 */}
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-800">
                      <input
                        type="checkbox"
                        checked={dealOptions.usePromoCode}
                        onChange={(e) => {
                          dealOptionsDirtyRef.current = true;
                          setDealOptions((prev) => ({ ...prev, usePromoCode: e.target.checked }));
                        }}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                      />
                      結帳輸入優惠碼
                    </label>
                    {dealOptions.usePromoCode && (
                      <div className="mt-2 space-y-1.5">
                        <StructuredFieldInput
                          label="優惠碼"
                          value={dealOptions.promoCode}
                          onChange={(v) => {
                            dealOptionsDirtyRef.current = true;
                            setDealOptions((prev) => ({ ...prev, promoCode: v }));
                          }}
                          mono
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <StructuredFieldInput
                            label="折扣金額 ($)"
                            value={dealOptions.promoDiscountAmount}
                            onChange={handlePromoDiscountChange}
                            mono
                            inputMode="decimal"
                          />
                          <StructuredFieldInput
                            label="折後價格 ($)"
                            value={dealOptions.promoFinalPrice}
                            onChange={handlePromoFinalPriceChange}
                            mono
                            inputMode="decimal"
                          />
                        </div>
                        {(dealMetrics.promoCode.extraPctOffDisplay ||
                          dealMetrics.promoCode.discountAmountDisplay ||
                          dealMetrics.promoCode.afterPromoPriceDisplay) &&
                          !dealMetrics.promoCode.invalidNotLowerThanBase && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-emerald-700">
                              {dealMetrics.promoCode.extraPctOffDisplay && (
                                <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 font-mono">
                                  額外 {dealMetrics.promoCode.extraPctOffDisplay}
                                  {dealMetrics.promoCode.discountAmountDisplay
                                    ? ` (-${dealMetrics.promoCode.discountAmountDisplay})`
                                    : ""}
                                </span>
                              )}
                              {dealMetrics.promoCode.afterPromoPriceDisplay && (
                                <span className="text-slate-500">
                                  折後 {dealMetrics.promoCode.afterPromoPriceDisplay}
                                </span>
                              )}
                            </div>
                          )}
                        {dealMetrics.promoCode.invalidNotLowerThanBase && (
                          <p className="text-[11px] text-amber-600">
                            折扣金額與折後價格需低於{dealOptions.useCoupon ? "券後價格" : "商品現價"}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Combined Stacked Promo Summary (when both Page Coupon + Promo Code are active) */}
                  {dealMetrics.combined.isStacked &&
                    dealMetrics.combined.finalPriceDisplay &&
                    dealMetrics.combined.totalExtraSavingsDisplay && (
                      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] font-medium text-emerald-800">
                        <span>
                          雙重疊加合共省{" "}
                          <strong className="font-mono">
                            {dealMetrics.combined.totalExtraSavingsDisplay}
                          </strong>
                          {dealMetrics.combined.totalDiscountPctDisplay
                            ? `（${dealMetrics.combined.totalDiscountPctDisplay}）`
                            : ""}
                        </span>
                        <span className="font-mono font-bold text-emerald-900">
                          最終 {dealMetrics.combined.finalPriceDisplay}
                        </span>
                      </div>
                    )}

                  {/* 3. 其他優惠 */}
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-800">
                      <input
                        type="checkbox"
                        checked={dealOptions.useOtherPromo}
                        onChange={(e) => {
                          dealOptionsDirtyRef.current = true;
                          setDealOptions((prev) => ({ ...prev, useOtherPromo: e.target.checked }));
                        }}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                      />
                      其他優惠
                    </label>
                    {dealOptions.useOtherPromo && (
                      <div className="mt-2">
                        <StructuredFieldInput
                          label="其他優惠說明"
                          value={dealOptions.otherPromoText}
                          onChange={(v) => {
                            dealOptionsDirtyRef.current = true;
                            setDealOptions((prev) => ({ ...prev, otherPromoText: v }));
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Product Info (商品重點 ONLY) */}
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-700">產品內容（商品重點）</label>
                  {productInfo && (
                    <button
                      type="button"
                      onClick={() => {
                        productInfoDirtyRef.current = true;
                        setProductInfo("");
                      }}
                      title="清除商品重點"
                      aria-label="清除商品重點"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <Eraser className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <textarea
                  rows={4}
                  value={productInfo}
                  onChange={(e) => {
                    productInfoDirtyRef.current = true;
                    setProductInfo(e.target.value);
                  }}
                  placeholder="僅放商品特色重點或規格介紹（自動從 Creators API 匯入 Features）..."
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base sm:text-sm leading-relaxed text-slate-800 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {/* Post Content + Capacity Bar + Copy Text + Version History + Direct Gemini Generate Button */}
              <div className="space-y-1.5">
                <CharCapacityBar
                  label="帖文正文"
                  charCount={charCount}
                  versionCount={history.versionCount}
                  versionIndex={history.versionIndex}
                  canStepPrev={history.canStepPrev}
                  canStepNext={history.canStepNext}
                  onStepPrev={() => {
                    const prev = history.stepPrev();
                    if (prev !== null) setContent(prev);
                  }}
                  onStepNext={() => {
                    const next = history.stepNext();
                    if (next !== null) setContent(next);
                  }}
                  copyText={finalPreviewText.trim() || content.trim()}
                  onCopied={() => notify("success", "已複製帖文內容")}
                  rightSlot={
                    <button
                      type="button"
                      disabled={
                        generating ||
                        (!productTitle.trim() && !productInfo.trim() && !hasAnyStructuredData)
                      }
                      onClick={() => void handleGenerate()}
                      title={content.trim() ? "重新生成 Amazon 帖文" : "生成 Amazon 帖文"}
                      aria-label={content.trim() ? "重新生成 Amazon 帖文" : "生成 Amazon 帖文"}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-sky-600 to-indigo-600 text-white shadow-xs transition hover:from-sky-700 hover:to-indigo-700 active:scale-95 disabled:opacity-50"
                    >
                      {generating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                    </button>
                  }
                />
                <textarea
                  rows={6}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="點擊右上 ✨ 生成或自行輸入正文（文末會自動加入 Paid link: 網址）..."
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-base sm:text-sm leading-relaxed focus:outline-none ${
                    isOverLimit
                      ? "border-rose-400 focus:border-rose-600"
                      : "border-slate-300 focus:border-slate-900"
                  }`}
                />
              </div>

              {/* Compact attached-image strip */}
              <ComposerMediaManager
                variant="compactStrip"
                images={media.images}
                uploadingImage={media.uploadingImage}
                uploadingCount={media.uploadingCount}
                r2UploadsConfigured={r2UploadsConfigured}
                suggestedImageUrl={resolvedImageUrl || null}
                onAddSuggestedImage={handleAttachMainImage}
                onSelectFiles={media.handleImageFilesSelected}
                onRemoveImage={media.handleRemoveImage}
                onMoveImage={media.handleMoveImage}
                onClearAllImages={media.handleClearAllImages}
              />
            </div>

            {/* Right Column: Live Threads Preview (skipped on mobile edit pane) */}
            {shouldRenderPreview && (
              <div className="min-w-0 lg:col-span-5">
                <ThreadsPreviewCard
                  username={username}
                  topicTag={DEFAULT_TOPIC_TAG}
                  previewText={deferredPreviewText}
                  emptyPlaceholder="輸入產品內容與付款連結後，帖文預覽將即時顯示於此..."
                  effectiveMediaType={effectiveMediaType}
                  images={media.images}
                  failedImageIds={media.failedImageIds}
                  imgDimensions={media.imgDimensions}
                  onImageLoaded={media.setImgDimensions}
                  onImageError={(id) => {
                    media.markImageFailed(id);
                    media.setImgDimensions(null);
                  }}
                  firstUrlInText={firstUrlInText}
                  activeLinkAttachment={linkPreview.activeLinkAttachment}
                  activeLinkPreview={linkPreview.activeLinkPreview}
                  loadingLinkPreview={linkPreview.loadingLinkPreview}
                  isLinkDismissed={linkPreview.isLinkDismissed}
                  linkPreviewImgFailed={linkPreview.linkPreviewImgFailed}
                  linkPreviewFaviconFailed={linkPreview.linkPreviewFaviconFailed}
                  onLinkPreviewImgError={() => linkPreview.setLinkPreviewImgFailed(true)}
                  onLinkPreviewFaviconError={() => linkPreview.setLinkPreviewFaviconFailed(true)}
                  onDismissLinkPreview={linkPreview.dismissLinkPreview}
                  onRestoreLinkPreview={linkPreview.restoreLinkPreview}
                  onSwitchToLinkCard={media.handleClearAllImages}
                  switchToLinkCardTooltip="移除圖片並改用連結卡片"
                  onRestoreImage={
                    resolvedImageUrl && !isMainImageAttached ? handleAttachMainImage : undefined
                  }
                  restoreImageLabel="加入商品主圖"
                  replyItems={previewReplyItems}
                />
              </div>
            )}
          </div>
        </div>

        {/* Modal Sticky Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5 sm:py-3">
          {confirmDiscard ? (
            <div className="flex w-full items-center justify-between gap-2 text-xs">
              <span className="font-medium text-amber-800">
                尚有未發佈的修改，確定要放棄離開嗎？
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  繼續編輯
                </button>
                <button
                  type="button"
                  onClick={forceCloseModal}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                >
                  放棄關閉
                </button>
              </div>
            </div>
          ) : (
            <>
              <span className="hidden sm:inline text-[11px] text-slate-400">
                Cmd/Ctrl+Enter 快速發佈 · 可直接貼上商品截圖
              </span>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={publishing || generating}
                  onClick={requestCloseModal}
                  title="取消"
                  aria-label="取消"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 transition hover:bg-slate-100 active:scale-95 disabled:opacity-50"
                >
                  <X className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={
                    publishing || media.uploadingImage || isOverLimit || !content.trim()
                  }
                  onClick={() => void handlePublish()}
                  title={
                    publishing
                      ? "發佈中..."
                      : effectiveLinkInFirstReply
                        ? "發佈至 Threads（首則留言附連結）"
                        : "發佈至 Threads"
                  }
                  aria-label={
                    effectiveLinkInFirstReply ? "發佈至 Threads（首則留言附連結）" : "發佈至 Threads"
                  }
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white shadow-xs transition hover:bg-slate-800 active:scale-95 disabled:opacity-50"
                >
                  {publishing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function StructuredFieldInput({
  label,
  value,
  onChange,
  placeholder,
  mono = false,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  mono?: boolean;
  inputMode?: "text" | "decimal" | "numeric";
}) {
  return (
    <div className="min-w-0">
      <label className="mb-0.5 block truncate text-[11px] font-medium text-slate-600">
        {label}
      </label>
      <div className="relative flex items-center">
        <input
          type="text"
          inputMode={inputMode}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={`w-full rounded-lg border border-slate-300 bg-white pl-2.5 pr-7 py-1.5 text-base sm:text-xs text-slate-800 focus:border-slate-900 focus:outline-none ${
            mono ? "font-mono" : ""
          }`}
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange("")}
            title={`清除${label}`}
            aria-label={`清除${label}`}
            className="absolute right-1 inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
}
