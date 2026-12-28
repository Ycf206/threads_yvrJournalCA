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
    finalPriceNum: number | null;
    finalPriceDisplay: string | null;
    extraSavingsNum: number | null;
    extraOffDisplay: string | null;
    invalidNotLowerThanCurrent: boolean;
  };
  promoCode: {
    discountAmountNum: number | null;
    discountAmountDisplay: string | null;
    extraDiscountPct: number | null;
    extraPctOffDisplay: string | null;
    afterPromoPriceNum: number | null;
    afterPromoPriceDisplay: string | null;
    invalidNotLowerThanBase: boolean;
  };
}

export function computeAmazonDealMetrics(
  structuredFields?: AmazonStructuredFields,
  dealOptions?: AmazonDealOptions
): ComputedAmazonDealMetrics {
  const currentPriceNum = parsePositivePrice(structuredFields?.currentPrice);
  const originalPriceNum = parsePositivePrice(structuredFields?.originalPrice);
  const basePriceNum = currentPriceNum ?? originalPriceNum;

  // 1. Page coupon: user enters final price after coupon; compute extra "$xx OFF" = currentPrice - couponFinalPrice
  const couponFinalPriceNum = dealOptions?.useCoupon
    ? parsePositivePrice(dealOptions.couponFinalPrice)
    : null;
  const couponFinalPriceDisplay =
    couponFinalPriceNum !== null ? formatDollarAmount(couponFinalPriceNum) : null;

  let couponExtraSavingsNum: number | null = null;
  let couponExtraOffDisplay: string | null = null;
  let couponInvalidNotLower = false;

  if (couponFinalPriceNum !== null && currentPriceNum !== null) {
    const diff = roundCurrency(currentPriceNum - couponFinalPriceNum);
    if (diff > 0) {
      couponExtraSavingsNum = diff;
      couponExtraOffDisplay = `${formatDollarAmount(diff)} OFF`;
    } else {
      couponInvalidNotLower = true;
    }
  }

  // 2. Checkout promo code: user enters discount dollar amount; compute extra "% OFF" = (discountAmount / basePrice) * 100
  const promoDiscountNum = dealOptions?.usePromoCode
    ? parsePositivePrice(dealOptions.promoDiscountAmount)
    : null;
  const promoDiscountDisplay =
    promoDiscountNum !== null ? formatDollarAmount(promoDiscountNum) : null;

  let promoExtraPct: number | null = null;
  let promoExtraPctOffDisplay: string | null = null;
  let afterPromoPriceNum: number | null = null;
  let afterPromoPriceDisplay: string | null = null;
  let promoInvalidNotLower = false;

  if (promoDiscountNum !== null && basePriceNum !== null) {
    if (promoDiscountNum < basePriceNum) {
      promoExtraPct = (promoDiscountNum / basePriceNum) * 100;
      promoExtraPctOffDisplay = formatPercentOff(promoExtraPct);
      afterPromoPriceNum = roundCurrency(basePriceNum - promoDiscountNum);
      afterPromoPriceDisplay = formatDollarAmount(afterPromoPriceNum);
    } else {
      promoInvalidNotLower = true;
    }
  }

  return {
    currentPriceNum,
    originalPriceNum,
    basePriceNum,
    coupon: {
      finalPriceNum: couponFinalPriceNum,
      finalPriceDisplay: couponFinalPriceDisplay,
      extraSavingsNum: couponExtraSavingsNum,
      extraOffDisplay: couponExtraOffDisplay,
      invalidNotLowerThanCurrent: couponInvalidNotLower,
    },
    promoCode: {
      discountAmountNum: promoDiscountNum,
      discountAmountDisplay: promoDiscountDisplay,
      extraDiscountPct: promoExtraPct,
      extraPctOffDisplay: promoExtraPctOffDisplay,
      afterPromoPriceNum,
      afterPromoPriceDisplay,
      invalidNotLowerThanBase: promoInvalidNotLower,
    },
  };
}
