import type { FrequencyMinutes, QuotaEstimate, SourceType } from "./types";

/**
 * Cloudflare Workers + D1 Free Tier Limits (verified for 2026)
 * - Workers requests: 100,000 / day
 * - Workers subrequests: 50 / invocation
 * - Workers CPU time: 10 ms / invocation
 * - Workers Cron Triggers: 3 / Worker
 * - D1 rows read: 5,000,000 / day
 * - D1 rows written: 100,000 / day
 * - D1 queries per Worker invocation: 50
 */
export const FREE_TIER_LIMITS = {
  WORKER_REQUESTS_PER_DAY: 100_000,
  SUBREQUESTS_PER_INVOCATION: 50,
  CPU_MS_PER_INVOCATION: 10,
  CRON_TRIGGERS_PER_WORKER: 3,
  D1_ROWS_READ_PER_DAY: 5_000_000,
  D1_ROWS_WRITTEN_PER_DAY: 100_000,
  D1_QUERIES_PER_INVOCATION: 50,
  THREADS_DELETES_PER_DAY: 100,
  THREADS_POST_MAX_CHARS: 500,
} as const;

export interface SourceQuotaInput {
  id?: string;
  name?: string;
  type: SourceType;
  frequency_minutes: FrequencyMinutes;
  enabled: number | boolean;
  maxItems?: number;
}

export function estimateFreeTierQuota(
  sources: SourceQuotaInput[],
  options?: {
    crawlerEnabled?: boolean;
    maxSourcesPerCron?: number;
    estimatedDashboardApiRequestsPerDay?: number;
  }
): QuotaEstimate {
  const crawlerEnabled = options?.crawlerEnabled ?? true;
  const maxSourcesPerCron = options?.maxSourcesPerCron ?? 6;
  const dashboardRequests = options?.estimatedDashboardApiRequestsPerDay ?? 400;

  const enabledSources = sources.filter((s) => Boolean(s.enabled));
  const tenMinSources = enabledSources.filter((s) => s.frequency_minutes === 10);

  // Two cron triggers: */10 * * * * (144/day) + 0 9 * * * (1/day)
  const dailyCronInvocations = 144 + 1;
  const dailyWorkerRequestsEst = dailyCronInvocations + dashboardRequests;

  // Subrequests per source:
  // RSS/HTML/API: typically 1 primary fetch (fallback only on failure)
  // Amazon Creators API: 1 OAuth token fetch (cached 1h) + 1 SearchItems call = ~2 subrequests
  const avgSubrequestsPerSource = (type: SourceType): number =>
    type === "amazon" ? 2 : 1.5;

  // Compute peak simultaneous sources due on the same 10-minute boundary (capped by batch guard)
  const rawPeakSources = enabledSources.length;
  const effectiveBatchSize = Math.min(rawPeakSources, maxSourcesPerCron);
  const peakSubrequestsPerCron = crawlerEnabled
    ? effectiveBatchSize * 2 + 2 // +2 headroom for redirects/fallback
    : 0;

  // Total daily source crawl executions across all enabled sources
  let totalDailyFetches = 0;
  let dailyD1WritesEst = 50; // Base daily maintenance + settings/insights writes
  let dailyD1ReadsEst = 500; // Base dashboard reads + cron due checks

  if (crawlerEnabled) {
    for (const src of enabledSources) {
      const runsPerDay = 1440 / src.frequency_minutes;
      const itemsPerRun = Math.min(src.maxItems ?? 15, 30);
      totalDailyFetches += runsPerDay;

      // D1 writes per crawl: ~20% new items written + 1 source status update + 1 log row
      const avgNewItemsPerRun = Math.max(1, Math.ceil(itemsPerRun * 0.25));
      dailyD1WritesEst += Math.ceil(runsPerDay * (avgNewItemsPerRun + 2));

      // D1 reads per crawl: dedupe lookup (<= itemsPerRun * 2) + source metadata
      dailyD1ReadsEst += Math.ceil(runsPerDay * (itemsPerRun * 2 + 5));
    }
    // Every 10-min cron queries enabled sources list
    dailyD1ReadsEst += 144 * Math.max(enabledSources.length, 5);
  }

  // Average subrequests if user had no batching guard (for informative warnings)
  const unguardedPeakSubrequests = enabledSources.reduce(
    (sum, s) => sum + avgSubrequestsPerSource(s.type),
    0
  );

  const workerRequestPct = Number(
    ((dailyWorkerRequestsEst / FREE_TIER_LIMITS.WORKER_REQUESTS_PER_DAY) * 100).toFixed(2)
  );
  const subrequestPct = Number(
    ((peakSubrequestsPerCron / FREE_TIER_LIMITS.SUBREQUESTS_PER_INVOCATION) * 100).toFixed(1)
  );
  const d1WritesPct = Number(
    ((dailyD1WritesEst / FREE_TIER_LIMITS.D1_ROWS_WRITTEN_PER_DAY) * 100).toFixed(2)
  );
  const d1ReadsPct = Number(
    ((dailyD1ReadsEst / FREE_TIER_LIMITS.D1_ROWS_READ_PER_DAY) * 100).toFixed(2)
  );

  const warnings: string[] = [];
  const recommendations: string[] = [];

  // Check hard free-tier risks
  let status: QuotaEstimate["status"] = "safe";

  if (tenMinSources.length > maxSourcesPerCron) {
    status = "exceeded";
    warnings.push(
      `目前有 ${tenMinSources.length} 個來源設為「10 分鐘」更新，超過單次 Cron 安全批次上限（${maxSourcesPerCron} 個來源/次），會導致部份來源無法每 10 分鐘完成並逼近 10ms CPU / 50 子請求限制。`
    );
    recommendations.push(
      `建議將非突發型來源（如市政府新聞、購物優惠、Amazon）調整為「1 小時」或「6 小時」，10 分鐘來源維持在 ${maxSourcesPerCron} 個以內。`
    );
  } else if (tenMinSources.length >= 4) {
    status = "warning";
    warnings.push(
      `有 ${tenMinSources.length} 個來源設定為「10 分鐘」高頻更新（每日約 ${Math.round(totalDailyFetches)} 次抓取），請留意目標網站的 Rate Limit 與 Worker 10ms CPU 限制。`
    );
    recommendations.push("建議僅針對即時交通或快訊保留 10 分鐘頻率，其餘使用 1 小時或 6 小時。");
  }

  const amazonTenMin = tenMinSources.filter((s) => s.type === "amazon");
  if (amazonTenMin.length > 0) {
    status = status === "exceeded" ? "exceeded" : "warning";
    warnings.push(
      "Amazon Creators API 來源設為 10 分鐘過於頻繁，可能觸發 Amazon API 限流（429 Too Many Requests）。"
    );
    recommendations.push("Amazon 優惠建議設為「6 小時」或「12 小時」。");
  }

  if (unguardedPeakSubrequests > 40) {
    if (status === "safe") status = "warning";
    warnings.push(
      `若所有 ${enabledSources.length} 個啟用來源同時到期，總子請求數將達 ${unguardedPeakSubrequests}/50；系統已自動啟用分批佇列（每次 Cron 最多抓取 ${maxSourcesPerCron} 個來源）以確保維持免費額度。`
    );
  }

  if (d1WritesPct > 70) {
    status = "exceeded";
    warnings.push(
      `預估每日 D1 寫入量達 ${dailyD1WritesEst.toLocaleString()} 列（${d1WritesPct}%），接近每日 100,000 列免費上限！`
    );
  } else if (d1WritesPct > 35 && status === "safe") {
    status = "warning";
    warnings.push(
      `預估每日 D1 寫入量為 ${dailyD1WritesEst.toLocaleString()} 列（${d1WritesPct}%）。`
    );
  }

  if (peakSubrequestsPerCron > 42) {
    status = "exceeded";
    warnings.push(
      `單次 Cron 子請求峰值預估為 ${peakSubrequestsPerCron}/50，存在超出 Cloudflare Workers 免費方案上限風險！`
    );
  }

  if (warnings.length === 0) {
    recommendations.push(
      `目前設定完全符合 Cloudflare Workers + D1 免費額度（預估僅消耗每日請求 ${workerRequestPct}%、D1 寫入 ${d1WritesPct}%、Cron 觸發器 2/3）。`
    );
  }

  return {
    status,
    dailyCronInvocations,
    dailyWorkerRequestsEst,
    workerRequestLimit: FREE_TIER_LIMITS.WORKER_REQUESTS_PER_DAY,
    workerRequestPct,
    peakSubrequestsPerCron,
    subrequestLimitPerInvocation: FREE_TIER_LIMITS.SUBREQUESTS_PER_INVOCATION,
    subrequestPct,
    dailyD1WritesEst,
    d1WritesLimit: FREE_TIER_LIMITS.D1_ROWS_WRITTEN_PER_DAY,
    d1WritesPct,
    dailyD1ReadsEst,
    d1ReadsLimit: FREE_TIER_LIMITS.D1_ROWS_READ_PER_DAY,
    d1ReadsPct,
    enabledSourcesCount: enabledSources.length,
    tenMinSourcesCount: tenMinSources.length,
    cronTriggerCount: 2,
    cronTriggerLimit: FREE_TIER_LIMITS.CRON_TRIGGERS_PER_WORKER,
    warnings,
    recommendations,
  };
}
