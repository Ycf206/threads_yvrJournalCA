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
 * without a "$" prefix and without trailing ".00" (e.g. 95 -> "95", 55.1 -> "55.10").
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
 * (e.g. 10 -> "$10", 10.5 -> "$10.50", 148.16 -> "$148.16").
 */
export function formatDollarAmount(value: number): string {
  const rounded = roundCurrency(value);
  if (Math.abs(rounded - Math.round(rounded)) < 1e-9) {
    return `$${Math.round(rounded)}`;
  }
  return `$${rounded.toFixed(2)}`;
}

/**
 * Formats a percentage off value (e.g. 25 -> "25% OFF", 0.5 -> "0.5% OFF").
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
  coupon: {
    discountAmountNum: number | null;
    discountAmountDisplay: string | null;
    extraSavingsNum: number | null;
    extraOffDisplay: string | null;
    extraDiscountPct: number | null;
    extraPctOffDisplay: string | null;
    finalPriceNum: number | null;
    finalPriceDisplay: string | null;
    invalidNotLowerThanCurrent: boolean;
  };
  promoCode: {
    /** Baseline before applying promo code (= coupon.finalPriceNum when stacked, else basePriceNum) */
    promoBaseNum: number | null;
    discountAmountNum: number | null;
    discountAmountDisplay: string | null;
    extraDiscountPct: number | null;
    extraPctOffDisplay: string | null;
    afterPromoPriceNum: number | null;
    afterPromoPriceDisplay: string | null;
    invalidNotLowerThanBase: boolean;
  };
  combined: {
    isStacked: boolean;
    finalPriceNum: number | null;
    finalPriceDisplay: string | null;
    totalExtraSavingsNum: number | null;
    totalExtraSavingsDisplay: string | null;
    totalDiscountPct: number | null;
    totalDiscountPctDisplay: string | null;
  };
}

/**
 * Computes Amazon extra promotion math faithfully matching Amazon.ca Checkout:
 *   Items (basePriceNum, e.g. $189.99)
 *   - Your Coupon Savings (coupon.discountAmountNum, e.g. -$55.10)  => coupon.finalPriceNum ($134.89)
 *   - Promotion applied   (promoCode.discountAmountNum, e.g. -$95)  => promoCode.afterPromoPriceNum ($39.89)
 * Note: Amazon calculates promotion percentage against the pre-coupon Items price ($95 / $189.99 = 50% OFF).
 */
export function computeAmazonDealMetrics(
  structuredFields?: AmazonStructuredFields,
  dealOptions?: AmazonDealOptions
): ComputedAmazonDealMetrics {
  const currentPriceNum = parsePositivePrice(structuredFields?.currentPrice);
  const originalPriceNum = parsePositivePrice(structuredFields?.originalPrice);
  const basePriceNum = currentPriceNum ?? originalPriceNum;

  // 1. Page coupon (頁面優惠券): supports either or both discountAmount ($) and finalPrice ($)
  const rawCouponDiscount = dealOptions?.useCoupon
    ? parsePositivePrice(dealOptions.couponDiscountAmount)
    : null;
  const rawCouponFinal = dealOptions?.useCoupon
    ? parsePositivePrice(dealOptions.couponFinalPrice)
    : null;

  let couponDiscountNum: number | null = rawCouponDiscount;
  let couponFinalNum: number | null = rawCouponFinal;
  let couponInvalid = false;

  if (dealOptions?.useCoupon && basePriceNum !== null) {
    if (rawCouponDiscount !== null && rawCouponFinal === null) {
      if (rawCouponDiscount < basePriceNum) {
        couponFinalNum = roundCurrency(basePriceNum - rawCouponDiscount);
      } else {
        couponInvalid = true;
      }
    } else if (rawCouponFinal !== null && rawCouponDiscount === null) {
      if (rawCouponFinal < basePriceNum) {
        couponDiscountNum = roundCurrency(basePriceNum - rawCouponFinal);
      } else {
        couponInvalid = true;
      }
    } else if (rawCouponDiscount !== null && rawCouponFinal !== null) {
      if (rawCouponFinal >= basePriceNum || rawCouponDiscount >= basePriceNum) {
        couponInvalid = true;
      }
    }
  }

  const couponDiscountDisplay =
    couponDiscountNum !== null ? formatDollarAmount(couponDiscountNum) : null;
  const couponExtraOffDisplay =
    !couponInvalid && couponDiscountNum !== null
      ? `${formatDollarAmount(couponDiscountNum)} OFF`
      : null;
  const couponFinalDisplay =
    couponFinalNum !== null ? formatDollarAmount(couponFinalNum) : null;
  const couponExtraPct =
    !couponInvalid && couponDiscountNum !== null && basePriceNum !== null && basePriceNum > 0
      ? (couponDiscountNum / basePriceNum) * 100
      : null;
  const couponExtraPctDisplay =
    couponExtraPct !== null && couponExtraPct > 0 ? formatPercentOff(couponExtraPct) : null;

  // 2. Checkout promo code (結帳輸入優惠碼): stacks after page coupon if present
  const promoBaseNum =
    dealOptions?.useCoupon && !couponInvalid && couponFinalNum !== null
      ? couponFinalNum
      : basePriceNum;

  const rawPromoDiscount = dealOptions?.usePromoCode
    ? parsePositivePrice(dealOptions.promoDiscountAmount)
    : null;
  const rawPromoFinal = dealOptions?.usePromoCode
    ? parsePositivePrice(dealOptions.promoFinalPrice)
    : null;

  let promoDiscountNum: number | null = rawPromoDiscount;
  let promoFinalNum: number | null = rawPromoFinal;
  let promoInvalid = false;

  if (dealOptions?.usePromoCode && promoBaseNum !== null) {
    if (rawPromoDiscount !== null && rawPromoFinal === null) {
      if (rawPromoDiscount < promoBaseNum) {
        promoFinalNum = roundCurrency(promoBaseNum - rawPromoDiscount);
      } else {
        promoInvalid = true;
      }
    } else if (rawPromoFinal !== null && rawPromoDiscount === null) {
      if (rawPromoFinal < promoBaseNum) {
        promoDiscountNum = roundCurrency(promoBaseNum - rawPromoFinal);
      } else {
        promoInvalid = true;
      }
    } else if (rawPromoDiscount !== null && rawPromoFinal !== null) {
      if (rawPromoFinal >= promoBaseNum || rawPromoDiscount >= promoBaseNum) {
        promoInvalid = true;
      }
    }
  }

  const promoDiscountDisplay =
    promoDiscountNum !== null ? formatDollarAmount(promoDiscountNum) : null;
  const promoFinalDisplay =
    promoFinalNum !== null ? formatDollarAmount(promoFinalNum) : null;
  // Amazon checkout promotion percentage is evaluated against the pre-coupon Items price
  const promoPctDenominator = basePriceNum ?? promoBaseNum;
  const promoExtraPct =
    !promoInvalid &&
    promoDiscountNum !== null &&
    promoPctDenominator !== null &&
    promoPctDenominator > 0
      ? (promoDiscountNum / promoPctDenominator) * 100
      : null;
  const promoExtraPctDisplay =
    promoExtraPct !== null && promoExtraPct > 0 ? formatPercentOff(promoExtraPct) : null;

  // 3. Combined stacked summary
  const isStacked = Boolean(dealOptions?.useCoupon && dealOptions?.usePromoCode);
  const combinedFinalNum =
    dealOptions?.usePromoCode && !promoInvalid && promoFinalNum !== null
      ? promoFinalNum
      : dealOptions?.useCoupon && !couponInvalid && couponFinalNum !== null
        ? couponFinalNum
        : null;
  const combinedFinalDisplay =
    combinedFinalNum !== null ? formatDollarAmount(combinedFinalNum) : null;

  const totalExtraSavingsRaw =
    (dealOptions?.useCoupon && !couponInvalid ? (couponDiscountNum ?? 0) : 0) +
    (dealOptions?.usePromoCode && !promoInvalid ? (promoDiscountNum ?? 0) : 0);
  const totalExtraSavingsNum = totalExtraSavingsRaw > 0 ? roundCurrency(totalExtraSavingsRaw) : null;
  const totalExtraSavingsDisplay =
    totalExtraSavingsNum !== null ? formatDollarAmount(totalExtraSavingsNum) : null;

  const referenceOrig =
    originalPriceNum !== null && basePriceNum !== null && originalPriceNum > basePriceNum
      ? originalPriceNum
      : basePriceNum;
  const totalDiscountPct =
    referenceOrig !== null &&
    combinedFinalNum !== null &&
    combinedFinalNum < referenceOrig &&
    referenceOrig > 0
      ? ((referenceOrig - combinedFinalNum) / referenceOrig) * 100
      : null;
  const totalDiscountPctDisplay =
    totalDiscountPct !== null && totalDiscountPct > 0 ? formatPercentOff(totalDiscountPct) : null;

  return {
    currentPriceNum,
    originalPriceNum,
    basePriceNum,
    coupon: {
      discountAmountNum: couponDiscountNum,
      discountAmountDisplay: couponDiscountDisplay,
      extraSavingsNum: couponInvalid ? null : couponDiscountNum,
      extraOffDisplay: couponExtraOffDisplay,
      extraDiscountPct: couponExtraPct,
      extraPctOffDisplay: couponExtraPctDisplay,
      finalPriceNum: couponFinalNum,
      finalPriceDisplay: couponFinalDisplay,
      invalidNotLowerThanCurrent: couponInvalid,
    },
    promoCode: {
      promoBaseNum,
      discountAmountNum: promoDiscountNum,
      discountAmountDisplay: promoDiscountDisplay,
      extraDiscountPct: promoExtraPct,
      extraPctOffDisplay: promoExtraPctDisplay,
      afterPromoPriceNum: promoFinalNum,
      afterPromoPriceDisplay: promoFinalDisplay,
      invalidNotLowerThanBase: promoInvalid,
    },
    combined: {
      isStacked,
      finalPriceNum: combinedFinalNum,
      finalPriceDisplay: combinedFinalDisplay,
      totalExtraSavingsNum,
      totalExtraSavingsDisplay,
      totalDiscountPct,
      totalDiscountPctDisplay,
    },
  };
}

/**
 * Auto-populates exact coupon & promo-code discountAmount / finalPrice pairs once the live Amazon
 * Items price is known (e.g. Monster Headphones: livePrice $189.99, coupon $55.10 -> couponFinal $134.89,
 * promoCode 01F1GQPM, targetFinal $39.89 -> promoDiscount $95).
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
      if (resolvedCouponDiscount === null && livePriceNum !== null && resolvedCouponFinal < livePriceNum) {
        resolvedCouponDiscount = roundCurrency(livePriceNum - resolvedCouponFinal);
      }
    }
  }

  let resolvedPromoFinal: number | null = null;
  let resolvedPromoDiscount: number | null = null;
  if (hasPromoCode) {
    if (typeof targetFinalPrice === "number" && Number.isFinite(targetFinalPrice) && targetFinalPrice > 0) {
      resolvedPromoFinal = roundCurrency(targetFinalPrice);
    }
    const promoBase =
      hasCoupon && resolvedCouponFinal !== null ? resolvedCouponFinal : livePriceNum;
    if (promoBase !== null && resolvedPromoFinal !== null && resolvedPromoFinal < promoBase) {
      resolvedPromoDiscount = roundCurrency(promoBase - resolvedPromoFinal);
    }
  }

  const cleanOther = otherPromoText?.trim() ?? "";

  return {
    useCoupon: hasCoupon,
    couponDiscountAmount:
      resolvedCouponDiscount !== null ? formatNumericPriceInput(resolvedCouponDiscount) : "",
    couponFinalPrice:
      resolvedCouponFinal !== null ? formatNumericPriceInput(resolvedCouponFinal) : "",
    usePromoCode: hasPromoCode,
    promoCode: hasPromoCode ? (promoCode?.trim().toUpperCase() ?? "") : "",
    promoDiscountAmount:
      resolvedPromoDiscount !== null ? formatNumericPriceInput(resolvedPromoDiscount) : "",
    promoFinalPrice:
      resolvedPromoFinal !== null ? formatNumericPriceInput(resolvedPromoFinal) : "",
    useOtherPromo: Boolean(cleanOther),
    otherPromoText: cleanOther,
  };
}
