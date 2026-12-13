import type { FrequencyMinutes, QuotaEstimate, SourceType } from "./types";

/**
 * Cloudflare Workers + D1 Free Tier Limits (verified against developers.cloudflare.com)
 * - Workers requests: 100,000 / day
 * - Workers subrequests: 50 / invocation
 * - Workers CPU time: 10 ms / invocation
 * - Workers Cron Triggers: 5 / account
 * - D1 rows read: 5,000,000 / day
 * - D1 rows written: 100,000 / day
 * - D1 queries per Worker invocation: 50
 */
export const FREE_TIER_LIMITS = {
  WORKER_REQUESTS_PER_DAY: 100_000,
  SUBREQUESTS_PER_INVOCATION: 50,
  CPU_MS_PER_INVOCATION: 10,
  CRON_TRIGGERS_PER_WORKER: 5,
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
      `10 分鐘來源共 ${tenMinSources.length} 個，超出單次上限（${maxSourcesPerCron}）`
    );
    recommendations.push(`請將一般來源改為 1 小時以上，10 分鐘來源控制在 ${maxSourcesPerCron} 個內`);
  } else if (tenMinSources.length >= 4) {
    status = "warning";
    warnings.push(`10 分鐘來源達 ${tenMinSources.length} 個（日均 ${Math.round(totalDailyFetches)} 次抓取）`);
    recommendations.push("建議僅即時交通保留 10 分鐘");
  }

  const amazonTenMin = tenMinSources.filter((s) => s.type === "amazon");
  if (amazonTenMin.length > 0) {
    status = status === "exceeded" ? "exceeded" : "warning";
    warnings.push("Amazon 設為 10 分鐘易觸發 API 限流");
    recommendations.push("Amazon 建議改為 6 或 12 小時");
  }

  if (unguardedPeakSubrequests > 40) {
    if (status === "safe") status = "warning";
    warnings.push(`已啟用分批佇列（每次最多 ${maxSourcesPerCron} 個來源）以維持 50 子請求上限內`);
  }

  if (d1WritesPct > 70) {
    status = "exceeded";
    warnings.push(`預估 D1 日寫入 ${dailyD1WritesEst.toLocaleString()} 列（${d1WritesPct}%），逼近上限`);
  } else if (d1WritesPct > 35 && status === "safe") {
    status = "warning";
    warnings.push(`預估 D1 日寫入 ${dailyD1WritesEst.toLocaleString()} 列（${d1WritesPct}%）`);
  }

  if (peakSubrequestsPerCron > 42) {
    status = "exceeded";
    warnings.push(`單次子請求峰值 ${peakSubrequestsPerCron}/50，接近上限`);
  }

  if (warnings.length === 0) {
    recommendations.push("目前均在免費額度內");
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
