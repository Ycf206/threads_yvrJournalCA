import type { AmazonDealOptions, AmazonStructuredFields } from "./types";

export function parsePositivePrice(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const normalized = raw.replace(/,/g, "").trim();
  const match = normalized.match(/\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number.parseFloat(match[0]);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Formats a positive numeric string suitable for clean form inputs
 * without a "$" prefix and without trailing ".00" (e.g. 95 -> "95", 134.89 -> "134.89").
 */
export function formatNumericPriceInput(value: number): string {
  const rounded = roundCurrency(value);
  if (!Number.isFinite(rounded) || rounded <= 0) return "";
  if (Math.abs(rounded - Math.round(rounded)) < 1e-9) {
    return String(Math.round(rounded));
  }
  return rounded.toFixed(2);
}

/**
 * Formats a positive dollar figure cleanly without trailing ".00" for whole numbers
 * (e.g. 10 -> "$10", 10.5 -> "$10.50", 55.1 -> "$55.10").
 */
export function formatDollarAmount(value: number): string {
  const rounded = roundCurrency(value);
  if (Math.abs(rounded - Math.round(rounded)) < 1e-9) {
    return `$${Math.round(rounded)}`;
  }
  return `$${rounded.toFixed(2)}`;
}

/**
 * Formats a percentage off value (e.g. 50 -> "50% OFF", 0.5 -> "0.5% OFF").
 */
export function formatPercentOff(pct: number): string {
  if (pct >= 1) {
    return `${Math.round(pct)}% OFF`;
  }
  const oneDecimal = Math.round(pct * 10) / 10;
  return `${oneDecimal > 0 ? oneDecimal : 0.1}% OFF`;
}

export interface ComputedAmazonDealMetrics {
  currentPriceNum: number | null;
  originalPriceNum: number | null;
  basePriceNum: number | null;
  hasExistingSiteDiscount: boolean;
  coupon: {
    finalPriceNum: number | null;
    finalPriceDisplay: string | null;
    extraSavingsNum: number | null;
    /** e.g. "$55.10 OFF" */
    extraOffDisplay: string | null;
    /** True when product already has a site discount before coupon */
    isExtra: boolean;
    /** e.g. "$55.10 OFF" or "額外 $5.23 OFF" */
    displayLabel: string | null;
    invalidNotLowerThanCurrent: boolean;
  };
  promoCode: {
    discountAmountNum: number | null;
    discountAmountDisplay: string | null;
    extraDiscountPct: number | null;
    /** e.g. "50% OFF" */
    extraPctOffDisplay: string | null;
    /** True when product already has a site discount OR page coupon is also checked */
    isExtra: boolean;
    /** e.g. "額外 50% OFF" (if stacked) or "50% OFF" (if sole discount) */
    displayLabel: string | null;
    invalidNotLowerThanBase: boolean;
  };
}

/**
 * Computes Amazon extra promotion display labels matching Amazon.ca Checkout:
 * - Page coupon (1 input: 折後金額): "$X OFF" = currentPrice - couponFinalPrice
 * - Promo code (2 inputs: 優惠碼 + 折扣金額): "額外(如有) X% OFF" = promoDiscountAmount / basePrice * 100
 *   (where basePrice is the pre-coupon / pre-code Amazon Items price, e.g. $189.99 -> $95 / $189.99 = 50% OFF).
 */
export function computeAmazonDealMetrics(
  structuredFields?: AmazonStructuredFields,
  dealOptions?: AmazonDealOptions
): ComputedAmazonDealMetrics {
  const currentPriceNum = parsePositivePrice(structuredFields?.currentPrice);
  const originalPriceNum = parsePositivePrice(structuredFields?.originalPrice);
  const basePriceNum = currentPriceNum ?? originalPriceNum;

  const hasExistingSiteDiscount = Boolean(
    (originalPriceNum !== null && currentPriceNum !== null && originalPriceNum > currentPriceNum) ||
      parsePositivePrice(structuredFields?.discountPercent) !== null
  );

  // 1. Page coupon: user enters final price after coupon; compute "$X OFF" = basePrice - couponFinalPrice
  const couponFinalPriceNum = dealOptions?.useCoupon
    ? parsePositivePrice(dealOptions.couponFinalPrice)
    : null;
  const couponFinalPriceDisplay =
    couponFinalPriceNum !== null ? formatDollarAmount(couponFinalPriceNum) : null;

  let couponExtraSavingsNum: number | null = null;
  let couponExtraOffDisplay: string | null = null;
  let couponInvalidNotLower = false;

  if (couponFinalPriceNum !== null && basePriceNum !== null) {
    const diff = roundCurrency(basePriceNum - couponFinalPriceNum);
    if (diff > 0) {
      couponExtraSavingsNum = diff;
      couponExtraOffDisplay = `${formatDollarAmount(diff)} OFF`;
    } else {
      couponInvalidNotLower = true;
    }
  }

  const couponIsExtra = hasExistingSiteDiscount;
  const couponDisplayLabel = couponExtraOffDisplay
    ? `${couponIsExtra ? "額外 " : ""}${couponExtraOffDisplay}`
    : null;

  // 2. Checkout promo code: user enters discount dollar amount; compute "X% OFF" = discountAmount / basePrice * 100
  const promoDiscountNum = dealOptions?.usePromoCode
    ? parsePositivePrice(dealOptions.promoDiscountAmount)
    : null;
  const promoDiscountDisplay =
    promoDiscountNum !== null ? formatDollarAmount(promoDiscountNum) : null;

  let promoExtraPct: number | null = null;
  let promoExtraPctOffDisplay: string | null = null;
  let promoInvalidNotLower = false;

  if (promoDiscountNum !== null && basePriceNum !== null) {
    if (promoDiscountNum < basePriceNum) {
      promoExtraPct = (promoDiscountNum / basePriceNum) * 100;
      promoExtraPctOffDisplay = formatPercentOff(promoExtraPct);
    } else {
      promoInvalidNotLower = true;
    }
  }

  const promoIsExtra = hasExistingSiteDiscount || Boolean(dealOptions?.useCoupon);
  const promoDisplayLabel = promoExtraPctOffDisplay
    ? `${promoIsExtra ? "額外 " : ""}${promoExtraPctOffDisplay}`
    : null;

  return {
    currentPriceNum,
    originalPriceNum,
    basePriceNum,
    hasExistingSiteDiscount,
    coupon: {
      finalPriceNum: couponFinalPriceNum,
      finalPriceDisplay: couponFinalPriceDisplay,
      extraSavingsNum: couponExtraSavingsNum,
      extraOffDisplay: couponExtraOffDisplay,
      isExtra: couponIsExtra,
      displayLabel: couponDisplayLabel,
      invalidNotLowerThanCurrent: couponInvalidNotLower,
    },
    promoCode: {
      discountAmountNum: promoDiscountNum,
      discountAmountDisplay: promoDiscountDisplay,
      extraDiscountPct: promoExtraPct,
      extraPctOffDisplay: promoExtraPctOffDisplay,
      isExtra: promoIsExtra,
      displayLabel: promoDisplayLabel,
      invalidNotLowerThanBase: promoInvalidNotLower,
    },
  };
}

/**
 * Auto-populates the exact 1 coupon field (couponFinalPrice) and 2 promo code fields (promoCode, promoDiscountAmount)
 * from SoFarSoCheap deal metadata + live Amazon Items price:
 *   e.g. Monster Headphones: livePrice $189.99, coupon $55.10, promoCode 01F1GQPM, targetFinal $39.89
 *   -> useCoupon: true, couponFinalPrice: "134.89" (yields $55.10 OFF)
 *   -> usePromoCode: true, promoCode: "01F1GQPM", promoDiscountAmount: "95" (yields 額外 50% OFF)
 */
export function reconcileCuratedPromoOptions(params: {
  livePriceNum: number | null;
  hasCoupon: boolean;
  couponAmount?: number | null;
  couponPercentOff?: number | null;
  hasPromoCode: boolean;
  promoCode?: string | null;
  targetFinalPrice?: number | null;
  otherPromoText?: string | null;
}): Required<AmazonDealOptions> {
  const {
    livePriceNum,
    hasCoupon,
    couponAmount,
    couponPercentOff,
    hasPromoCode,
    promoCode,
    targetFinalPrice,
    otherPromoText,
  } = params;

  let resolvedCouponDiscount: number | null =
    typeof couponAmount === "number" && Number.isFinite(couponAmount) && couponAmount > 0
      ? roundCurrency(couponAmount)
      : null;

  if (
    hasCoupon &&
    resolvedCouponDiscount === null &&
    typeof couponPercentOff === "number" &&
    couponPercentOff > 0 &&
    couponPercentOff < 100 &&
    livePriceNum !== null
  ) {
    resolvedCouponDiscount = roundCurrency((livePriceNum * couponPercentOff) / 100);
  }

  let resolvedCouponFinal: number | null = null;
  if (hasCoupon) {
    if (livePriceNum !== null && resolvedCouponDiscount !== null && resolvedCouponDiscount < livePriceNum) {
      resolvedCouponFinal = roundCurrency(livePriceNum - resolvedCouponDiscount);
    } else if (!hasPromoCode && typeof targetFinalPrice === "number" && targetFinalPrice > 0) {
      resolvedCouponFinal = roundCurrency(targetFinalPrice);
    }
  }

  let resolvedPromoDiscount: number | null = null;
  if (hasPromoCode && typeof targetFinalPrice === "number" && Number.isFinite(targetFinalPrice) && targetFinalPrice > 0) {
    const promoBase =
      hasCoupon && resolvedCouponFinal !== null ? resolvedCouponFinal : livePriceNum;
    if (promoBase !== null && targetFinalPrice < promoBase) {
      resolvedPromoDiscount = roundCurrency(promoBase - targetFinalPrice);
    }
  }

  const cleanOther = otherPromoText?.trim() ?? "";

  return {
    useCoupon: hasCoupon,
    couponFinalPrice:
      resolvedCouponFinal !== null ? formatNumericPriceInput(resolvedCouponFinal) : "",
    usePromoCode: hasPromoCode,
    promoCode: hasPromoCode ? (promoCode?.trim().toUpperCase() ?? "") : "",
    promoDiscountAmount:
      resolvedPromoDiscount !== null ? formatNumericPriceInput(resolvedPromoDiscount) : "",
    useOtherPromo: Boolean(cleanOther),
    otherPromoText: cleanOther,
  };
}
