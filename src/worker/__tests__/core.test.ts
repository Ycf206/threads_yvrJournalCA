import { describe, expect, it, vi } from "vitest";
import { estimateFreeTierQuota } from "../../shared/quota";
import {
  AMAZON_CA_VALID_SEARCH_INDICES,
  AMAZON_CREATORS_SEARCH_CATEGORIES,
  AMAZON_PREWARM_CATEGORIES,
  DEFAULT_AMAZON_WRITING_RULES,
  DEFAULT_EVENT_WRITING_RULES,
  DEFAULT_FLYER_WRITING_RULES,
  EVENT_SOURCE_IDS,
  type AmazonDeal,
  type FeedItem,
} from "../../shared/types";
import {
  normalizeAccessTeamDomain,
  parseAllowedEmails,
  verifyAccessJwtWithJwks,
  type JwkKey,
} from "../lib/access";
import {
  decryptSecret,
  encryptSecret,
  signSessionToken,
  timingSafeEqualString,
  verifySessionToken,
} from "../lib/crypto";
import {
  AMAZON_DEAL_FEEDS,
  deduplicateRecentAgainstDaily,
  extractAsinFromCamelUrl,
  getAmazonPublishCountsByAsin,
  getAmazonTombstoneCutoffDate,
  isAmazonFeedDue,
  parseCamelPubDate,
  parseCamelRssXml,
  pruneExpiredAmazonPublishHistory,
  syncAmazonDeals,
} from "../services/amazonDeals";
import {
  AMAZON_CA_MARKETPLACE,
  buildCreatorsCatalogRequest,
  buildCreatorsPriceSummary,
  buildCreatorsProductInfoText,
  CATEGORY_FALLBACK_KEYWORDS,
  classifyAmazonCreatorsFailure,
  clearAmazonCreatorsTokenCache,
  computeAmazonCreatorsRuntimeState,
  CREATORS_COGNITO_TOKEN_URL_NA,
  CREATORS_LWA_TOKEN_URL_NA,
  extractAmazonAsinFromInput,
  extractAmazonAsinsFromInput,
  isCreatorsItemOutOfStock,
  lookupAmazonCreatorsItem,
  normalizeAmazonCaSearchIndex,
  normalizeCreatorsItemSummary,
  prewarmAmazonCreatorsFavoriteCategories,
  searchAmazonCreatorsItems,
  testAmazonCreatorsConnection,
} from "../services/amazonCreators";
import {
  inferChannelForSourceCategory,
  regenerateApprovalItem,
  resolveApprovalBatchPlan,
} from "../services/approval";
import {
  build604NowEventsApiUrl,
  buildDestinationVancouverSanityUrl,
  buildVancityEventsApiUrl,
  computeAlignedNextFetchIso,
  decodeHtmlEntities,
  getVancouverDayStartUtcIso,
  getVancouverRetentionCutoffIso,
  parse604NowEventsJson,
  parseActiveVancouverEventsHtml,
  parseDestinationVancouverEvents,
  parseDriveBcEventsJson,
  parseEcccWeatherAlertsJson,
  parseHtmlListings,
  parseMonthDayRange,
  parseRssOrAtomXml,
  parseTranslinkAlertsJson,
  parseTranslinkBannerJson,
  parseVancityEventsJson,
  parseVancityEventsSitemapXml,
  parseWhatsOnNetflixHtml,
  pruneExpiredFeedItems,
  resolveUrl,
} from "../services/crawler";
import { app } from "../index";
import {
  computeDedupeKeys,
  extractStableExternalId,
  normalizeCanonicalUrl,
} from "../services/dedupe";
import {
  areEventsDuplicate,
  dedupeAndMergeEvents,
  findCrossSourceDuplicateEvents,
} from "../services/eventDedupe";
import {
  parseFlippFlyerItems,
  parseFlippFlyerItemsSummary,
  parseFlippVancouverFlyers,
  syncFlippFlyers,
} from "../services/flipp";
import {
  buildAmazonGeminiSystemInstruction,
  buildAmazonUserPrompt,
  buildFinalThreadsContent,
  buildFlyerGeminiSystemInstruction,
  buildFlyerHeaderLine,
  buildFlyerUserPrompt,
  buildGeminiSystemInstruction,
  buildThreadsUserPrompt,
  computeSafeBodyTargets,
  extractGeminiPostText,
  FLYER_PER_POUND_NOTE,
  formatFlyerPeriodIso,
  formatPeriodOmittingCurrentYear,
  resolveValidThinkingLevel,
  sanitizeFlyerBullets,
  trimContentToCompleteBoundary,
} from "../services/gemini";
import { buildPastPostsFileSearchCorpus } from "../services/geminiFileSearch";
import { getLogRetentionCutoffIso } from "../lib/logger";
import { parseSettingsRows } from "../lib/settings";
import {
  extractFirstHttpUrl,
  extractPageContentFromHtml,
  fetchPageContentForGemini,
  isSafePublicPreviewUrl,
  parseLinkPreviewHtml,
} from "../services/linkPreview";
import {
  detectAllowedImageType,
  extractManagedR2KeyFromUrl,
  isSafeManagedUploadKey,
  normalizeR2PublicBaseUrl,
} from "../services/media";
import {
  buildFirstReplyLinkText,
  buildSafeInsightsDateBounds,
  buildThreadReplyPayloads,
  detectChannelIdFromText,
  isTransientThreadsError,
  parsePostInsightsMetrics,
  pruneInsightsCache,
  selectDeletedLocalPostIds,
  splitInsightsDateChunks,
} from "../services/threads";
import {
  THREADS_SYNC_LIMIT_OPTIONS,
  type Channel,
  type Post,
} from "../../shared/types";
import { buildPostsPdfDocumentHtml } from "../../client/pdfExport";

describe("Free-tier quota estimator", () => {
  it("reports safe status for expanded Vancouver sources with 2 ten-min TransLink APIs", () => {
    const res = estimateFreeTierQuota([
      { type: "html", frequency_minutes: 10, enabled: 1 },
      { type: "html", frequency_minutes: 10, enabled: 1 },
      { type: "rss", frequency_minutes: 60, enabled: 1 },
      { type: "rss", frequency_minutes: 60, enabled: 1 },
      { type: "rss", frequency_minutes: 60, enabled: 1 },
      { type: "rss", frequency_minutes: 60, enabled: 1 },
      { type: "rss", frequency_minutes: 60, enabled: 1 },
      { type: "rss", frequency_minutes: 60, enabled: 1 },
      { type: "rss", frequency_minutes: 60, enabled: 1 },
      { type: "rss", frequency_minutes: 720, enabled: 1 },
      { type: "rss", frequency_minutes: 720, enabled: 1 },
      { type: "html", frequency_minutes: 1440, enabled: 1 },
      { type: "html", frequency_minutes: 1440, enabled: 1 },
      { type: "rss", frequency_minutes: 1440, enabled: 1 },
      { type: "html", frequency_minutes: 1440, enabled: 1 },
    ]);
    expect(res.status).toBe("safe");
    expect(res.cronTriggerCount).toBe(2);
    expect(res.cronTriggerLimit).toBe(5);
    expect(res.peakSubrequestsPerCron).toBeLessThanOrEqual(50);
    expect(res.workerRequestPct).toBeLessThan(5);
  });

  it("blocks excessive 10-minute sources to protect free tier", () => {
    const sevenTenMinSources = Array.from({ length: 7 }, (_, i) => ({
      name: `src-${i}`,
      type: "rss" as const,
      frequency_minutes: 10 as const,
      enabled: 1,
    }));
    const res = estimateFreeTierQuota(sevenTenMinSources, { maxSourcesPerCron: 6 });
    expect(res.status).toBe("exceeded");
    expect(res.warnings.length).toBeGreaterThan(0);
  });
});

describe("URL canonicalization & deduplication", () => {
  it("strips tracking query params and normalizes Amazon ASIN links", async () => {
    const a = normalizeCanonicalUrl(
      "https://604now.com/vancouver-festival/?utm_source=rss&utm_medium=feed#top"
    );
    const b = normalizeCanonicalUrl("https://604now.com/vancouver-festival");
    expect(a).toBe(b);

    const amz1 = normalizeCanonicalUrl(
      "https://www.amazon.ca/Sony-Headphones/dp/B09XS7JWHH/ref=sr_1_1?tag=test-20&qid=123"
    );
    const amz2 = normalizeCanonicalUrl("https://www.amazon.ca/dp/b09xs7jwhh");
    expect(amz1).toBe("https://www.amazon.ca/dp/B09XS7JWHH");
    expect(amz1).toBe(amz2);

    const k1 = await computeDedupeKeys(a, "Vancouver Festival 2026!");
    const k2 = await computeDedupeKeys(b, "vancouver festival 2026");
    expect(k1.dedupeHash).toBe(k2.dedupeHash);
    expect(k1.titleFingerprint).toBe(k2.titleFingerprint);

    // http vs https and www vs apex URLs share the same dedupeHash
    const k3 = await computeDedupeKeys("http://www.604now.com/vancouver-festival/", "Different Headline");
    expect(k3.dedupeHash).toBe(k1.dedupeHash);
  });
});

describe("RSS, HTML & Specialized API parsers", () => {
  it("parses RSS 2.0 feeds and prefers high-res media:content over tiny media:thumbnail", () => {
    const sampleRss = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
        <channel>
          <title>604 Now</title>
          <item>
            <title><![CDATA[Vancouver Cherry Blossom &amp; Food Fest 2026]]></title>
            <link>https://604now.com/cherry-blossom-2026/</link>
            <guid>604-123</guid>
            <pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate>
            <description><![CDATA[<p>Free outdoor festival in downtown Vancouver!</p>]]></description>
            <media:thumbnail url="https://604now.com/img/blossom-150x150.jpg" width="150" />
            <media:content url="https://604now.com/img/blossom-1200.jpg" width="1200" medium="image" />
          </item>
        </channel>
      </rss>`;
    const items = parseRssOrAtomXml(sampleRss, "https://604now.com/feed/");
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Vancouver Cherry Blossom & Food Fest 2026");
    expect(items[0].imageUrl).toBe("https://604now.com/img/blossom-1200.jpg");
    expect(items[0].summary).toContain("Free outdoor festival");
  });

  it("corrects CTV News Arc XP bogus -0400 suffix on UTC pubDate timestamps", () => {
    const ctvXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel><item>
        <title><![CDATA[B.C. nurse suspended for 6 weeks]]></title>
        <link>https://www.ctvnews.ca/vancouver/article/bc-nurse/</link>
        <guid>https://www.ctvnews.ca/vancouver/article/bc-nurse/</guid>
        <pubDate>Wed, 16 Dec 2026 00:28:27 -0400</pubDate>
      </item></channel></rss>`;
    const nowMs = Date.parse("2026-12-16T00:49:00Z");
    const items = parseRssOrAtomXml(
      ctvXml,
      "https://www.ctvnews.ca/arc/outboundfeeds/rss/category/vancouver/",
      10,
      nowMs
    );
    expect(items).toHaveLength(1);
    // Must be corrected from bogus 04:28:27Z back to real UTC 00:28:27Z (17:28 Vancouver UTC-7)
    expect(items[0].publishedAt).toBe("2026-12-16T00:28:27.000Z");
  });

  it("extracts RedFlagDeals HTML links", () => {
    const rfdHtml = `
      <ul>
        <li><a class="topictitle" href="/amazon-ca-airpods-pro-2-249-99-2712345/">[Amazon.ca] AirPods Pro 2 - $249.99 (Save 25%)</a></li>
        <li><a href="/login">Sign in</a></li>
      </ul>`;
    const rfdItems = parseHtmlListings(rfdHtml, "https://forums.redflagdeals.com/hot-deals-f9/", {});
    expect(rfdItems).toHaveLength(1);
    expect(rfdItems[0].url).toBe("https://forums.redflagdeals.com/amazon-ca-airpods-pro-2-249-99-2712345/");
  });

  it("parses TransLink alert & banner APIs while filtering stale/closed alerts", () => {
    const payload = JSON.stringify([
      {
        alertId: "old1",
        closed: false,
        routeLongName: "Expo Line",
        startTime: "2024-02-25T12:30:00Z",
        alertText: "Old single tracking",
      },
      {
        alertId: "closed1",
        closed: true,
        routeLongName: "Canada Line",
        startTime: "2026-12-13T16:00:00Z",
        alertText: "Resolved delay",
      },
      {
        alertId: "new1",
        closed: false,
        critical: true,
        routeLongName: "Millennium Line",
        startTime: "2026-12-13T17:00:00Z",
        alertText: "Service delay near Commercial-Broadway",
        header: "Expect 10 minute delays.",
        directions: ["Eastbound"],
      },
    ]);
    const items = parseTranslinkAlertsJson(payload, 10, "2026-12-13T08:00:00.000Z");
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("[Millennium Line] Service delay near Commercial-Broadway");
    expect(items[0].externalId).toBe("translink-alert:new1");

    expect(parseTranslinkBannerJson("[]")).toHaveLength(0);
    const banners = parseTranslinkBannerJson(
      JSON.stringify([{ id: "b1", title: "Snow storm transit advisory", description: "Allow extra time" }])
    );
    expect(banners).toHaveLength(1);
    expect(banners[0].title).toContain("Snow storm transit advisory");
  });

  it("parses Destination Vancouver Sanity API events", () => {
    const dvJson = JSON.stringify({
      result: [
        {
          _id: "0J1yBNdN9GTnE4zRJrDD",
          title: "VanDusen Festival of Lights",
          slug: "VanDusen-Festival-of-Lights-2611271500",
          startDate: "2026-11-27T23:00:00.000Z",
          nextDate: "2026-12-13T23:00:00.000Z",
          endDate: "2027-01-05T05:00:00.000Z",
          description: "Millions of sparkling holiday lights across VanDusen Botanical Garden.",
          venue: "VanDusen Botanical Garden",
          address: "5251 Oak St, Vancouver, BC",
          website: "https://merrybright.ca/",
          bookingLink: "https://merrybright.ca/tickets/",
          isFree: true,
          imageUrl:
            "https://cdn.sanity.io/images/flus6j8v/production/sample-1920x1080.webp",
        },
      ],
    });
    const dvItems = parseDestinationVancouverEvents(dvJson, 10);
    expect(dvItems).toHaveLength(1);
    expect(dvItems[0].title).toBe("VanDusen Festival of Lights");
    expect(dvItems[0].url).toBe(
      "https://www.destinationvancouver.com/events/listings/VanDusen-Festival-of-Lights-2611271500"
    );
    expect(dvItems[0].isEvent).toBe(true);
    expect(dvItems[0].eventStartDate).toBe("2026-11-27");
    expect(dvItems[0].priceText).not.toContain("免費");
    expect(dvItems[0].imageUrl).toContain("fm=jpg");
    expect(dvItems[0].imageUrl).toContain("w=1600");
    expect(dvItems[0].summary).toContain("VanDusen Botanical Garden");
    expect(dvItems[0].summary).toContain("活動日期：");
    expect(dvItems[0].metadata?.officialWebsite).toBe("https://merrybright.ca/");
    expect(dvItems[0].metadata?.bookingLink).toBe("https://merrybright.ca/tickets/");
  });

  it("computes exact Vancouver midnight retention cutoffs regardless of tzdata version", () => {
    const formatVancouverWallClock = (iso: string) => {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Vancouver",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).formatToParts(new Date(iso));
      const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
      const hour = map.hour === "24" ? "00" : map.hour;
      return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second}`;
    };

    // Historical PST (UTC-8) in December 2025 & PDT (UTC-7) in July 2026
    expect(getVancouverDayStartUtcIso("2025-12-13")).toBe("2025-12-13T08:00:00.000Z");
    expect(getVancouverDayStartUtcIso("2026-07-15")).toBe("2026-07-15T07:00:00.000Z");

    // Works across both legacy PST and updated permanent-PDT (2026+) tzdata on CI
    const dec2026Start = getVancouverDayStartUtcIso("2026-12-13");
    expect(formatVancouverWallClock(dec2026Start)).toBe("2026-12-13 00:00:00");

    // 1-day retention = today midnight Vancouver; 3-day retention = 2 calendar days earlier midnight
    const now = new Date("2026-12-13T18:00:00Z");
    expect(formatVancouverWallClock(getVancouverRetentionCutoffIso(1, now))).toBe(
      "2026-12-13 00:00:00"
    );
    expect(formatVancouverWallClock(getVancouverRetentionCutoffIso(3, now))).toBe(
      "2026-12-11 00:00:00"
    );

    // Log retention cutoff matches Vancouver calendar midnight (today-only for 1 day, 3 calendar days for 3 days)
    expect(formatVancouverWallClock(getLogRetentionCutoffIso(1, now))).toBe(
      "2026-12-13 00:00:00"
    );
    expect(formatVancouverWallClock(getLogRetentionCutoffIso(3, now))).toBe(
      "2026-12-11 00:00:00"
    );
  });

  it("decodes numeric and named HTML entities", () => {
    expect(decodeHtmlEntities("Save &#36;50 &amp; Get &#x27;Free&#x27; Shipping")).toBe(
      "Save $50 & Get 'Free' Shipping"
    );
  });
});

describe("Threads formatting, Gemini prompt builder & Web Crypto", () => {
  it("formats 【XX台】 prefix and optional trailing source URL cleanly without duplicates", () => {
    const formatted = buildFinalThreadsContent({
      body: "溫哥華本週末有全新聖誕市集登場。",
      channelName: "生活台",
      includeSourceUrl: true,
      sourceUrl: "https://dailyhive.com/vancouver/market",
    });
    expect(formatted).toBe(
      "【生活台】溫哥華本週末有全新聖誕市集登場。\n\nhttps://dailyhive.com/vancouver/market"
    );

    // Supports Paid link: prefix for Amazon posts without duplicating URL
    const amazonFormatted = buildFinalThreadsContent({
      body: "人氣無線耳機限時 7 折，續航力長達 30 小時。",
      channelName: "購物台",
      includeSourceUrl: true,
      sourceUrl: "https://amzn.to/abc123",
      sourceUrlPrefix: "Paid link: ",
    });
    expect(amazonFormatted).toBe(
      "【購物台】人氣無線耳機限時 7 折，續航力長達 30 小時。\n\nPaid link: https://amzn.to/abc123"
    );

    const noDupAmazon = buildFinalThreadsContent({
      body: "精選優惠\n\nPaid link: https://amzn.to/abc123",
      channelName: "購物台",
      includeSourceUrl: true,
      sourceUrl: "https://amzn.to/abc123",
      sourceUrlPrefix: "Paid link: ",
    });
    expect(noDupAmazon).toBe("【購物台】精選優惠\n\nPaid link: https://amzn.to/abc123");

    // Switching channel replaces previous 【...】 instead of duplicating
    const switched = buildFinalThreadsContent({
      body: "【生活台】最新市政公告。",
      channelName: "時事台",
      includeSourceUrl: false,
      sourceUrl: "https://news.gov.bc.ca/1",
    });
    expect(switched).toBe("【時事台】最新市政公告。");
  });

  it("detects channel from 【XX台】 prefix in synced Threads posts", () => {
    const channels = [
      { id: "ch_news", name: "時事台" },
      { id: "ch_food", name: "飲食台" },
    ] as Channel[];
    expect(detectChannelIdFromText("【時事台】BC 省最新公佈...", channels)).toBe("ch_news");
    expect(detectChannelIdFromText("沒有分台前綴的帖文", channels)).toBeNull();
  });

  it("identifies transient Meta Threads errors, clamps 90-day insights bounds, and prunes cache", () => {
    expect(
      isTransientThreadsError(
        500,
        '{"error":{"message":"An unexpected error has occurred","type":"OAuthException","is_transient":true,"code":2}}'
      )
    ).toBe(true);
    expect(isTransientThreadsError(429, '{"error":{"code":4}}')).toBe(true);
    expect(isTransientThreadsError(400, '{"error":{"message":"Invalid param","code":100}}')).toBe(
      false
    );

    // Date bounds clamp ranges > 90 days to protect Meta Insights API
    const bounds = buildSafeInsightsDateBounds(
      "2026-01-01",
      "2026-12-13",
      Date.parse("2026-12-14T00:00:00Z")
    );
    expect(bounds.safeTo).toBe("2026-12-13");
    expect(bounds.safeFrom).toBe("2026-09-15");
    expect(bounds.untilSec - bounds.sinceSec).toBeGreaterThanOrEqual(3600);

    // 1-year range splits cleanly into sequential non-overlapping <=90-day chunks
    const shortChunks = splitInsightsDateChunks("2026-11-20", "2026-12-19");
    expect(shortChunks).toEqual([{ from: "2026-11-20", to: "2026-12-19" }]);

    const yearChunks = splitInsightsDateChunks("2025-12-20", "2026-12-19");
    expect(yearChunks).toHaveLength(5);
    expect(yearChunks[0].from).toBe("2025-12-20");
    expect(yearChunks[yearChunks.length - 1].to).toBe("2026-12-19");
    for (let i = 1; i < yearChunks.length; i++) {
      expect(yearChunks[i].from > yearChunks[i - 1].to).toBe(true);
    }

    // Cache pruning keeps the most recently fetched ranges only
    const pruned = pruneInsightsCache(
      {
        "2026-11-01:2026-11-30": {
          fromDate: "2026-11-01",
          toDate: "2026-11-30",
          views: 100,
          likes: 5,
          replies: 1,
          reposts: 0,
          quotes: 0,
          dailyViews: {},
          fetchedAt: "2026-12-10T00:00:00.000Z",
        },
        "2026-12-01:2026-12-13": {
          fromDate: "2026-12-01",
          toDate: "2026-12-13",
          views: 250,
          likes: 12,
          replies: 2,
          reposts: 1,
          quotes: 0,
          dailyViews: {},
          fetchedAt: "2026-12-13T00:00:00.000Z",
        },
        "2026-12-07:2026-12-13": {
          fromDate: "2026-12-07",
          toDate: "2026-12-13",
          views: 150,
          likes: 8,
          replies: 1,
          reposts: 0,
          quotes: 0,
          dailyViews: {},
          fetchedAt: "2026-12-13T12:00:00.000Z",
        },
      },
      2
    );
    expect(Object.keys(pruned)).toEqual(["2026-12-07:2026-12-13", "2026-12-01:2026-12-13"]);
  });

  it("builds Gemini system prompt with File Search RAG guidance and Feed writing rules list", () => {
    const prompt = buildGeminiSystemInstruction({
      maxBodyLength: 400,
      channel: { id: "ch_news", name: "時事台" } as Channel,
      useFileSearch: true,
      writingRules: ["必須使用流暢自然的繁體中文書面語撰寫", "金額統一以加幣標示"],
    });
    expect(prompt).toContain("事實與數據準確性");
    expect(prompt).toContain("Gemini File Search 語料庫");
    expect(prompt).toContain("時事台");
    expect(prompt).toContain("【資訊帖文生成風格清單");
    expect(prompt).toContain("繁體中文書面語");
    expect(prompt).toContain("金額統一以加幣標示");
    expect(prompt).not.toContain("本次語氣");
    expect(prompt).not.toContain("【表情符號】");
    expect(prompt).not.toContain("過往帖文範例");
    expect(prompt).not.toContain('{"content"');
  });

  it("extracts plain text cleanly even when Gemini wraps output in malformed JSON or fences", () => {
    // Plain text passes straight through
    expect(extractGeminiPostText("溫哥華冬季市集登場！\n\n地點：蘭里")).toBe(
      "溫哥華冬季市集登場！\n\n地點：蘭里"
    );
    // Valid JSON wrapper unwrapped cleanly
    expect(extractGeminiPostText('```json\n{"content": "第一段\\n\\n第二段"}\n```')).toBe(
      "第一段\n\n第二段"
    );
    // Malformed JSON with unescaped literal newlines (exact bug seen on Flash Lite) unwrapped cleanly
    const brokenJson = `{\n  "content": "蘭里電影小鎮冬季活動！\n\n🎬 活動亮點：夢幻聖誕佈景"\n}`;
    expect(extractGeminiPostText(brokenJson)).toBe(
      "蘭里電影小鎮冬季活動！\n\n🎬 活動亮點：夢幻聖誕佈景"
    );
  });

  it("builds Amazon Gemini prompt strictly from Amazon style reference & rules without Feed rules or past Threads posts", () => {
    const prompt = buildAmazonGeminiSystemInstruction({
      styleReference: "🔥 今日必搶好物！先寫折後價，再列 3 個重點特色。",
      maxBodyLength: 380,
      channel: { id: "ch_shopping", name: "購物台" } as Channel,
      amazonWritingRules: ["標題保留英文品牌名稱"],
    });
    expect(prompt).toContain("帖文風格參考");
    expect(prompt).toContain("今日必搶好物");
    expect(prompt).toContain("Paid link:");
    expect(prompt).toContain("購物台");
    expect(prompt).not.toContain("【表情符號】");
    expect(prompt).toContain("繁體中文書面語");
    expect(prompt).toContain("標題保留英文品牌名稱");
    expect(prompt).not.toContain("帳號通用寫作規則");
    expect(prompt).not.toContain("資訊帖文生成風格清單");
    expect(prompt).not.toContain("過往帖文範例");
    expect(prompt).not.toContain('{"content"');
  });

  it("parses Threads per-post insights safely without zeroing omitted metrics or empty repost payloads", () => {
    const full = parsePostInsightsMetrics([
      { name: "views", period: "lifetime", values: [{ value: 1850 }] },
      { name: "likes", period: "lifetime", values: [{ value: 42 }] },
      { name: "replies", period: "lifetime", values: [{ value: 7 }] },
      { name: "reposts", period: "lifetime", values: [{ value: 5 }] },
      { name: "quotes", period: "lifetime", values: [{ value: 2 }] },
    ]);
    expect(full).toEqual({
      views: 1850,
      likes: 42,
      replies: 7,
      reposts: 5,
      quotes: 2,
      hasAny: true,
    });

    // Empty array (e.g. REPOST_FACADE) must report hasAny=false so existing metrics aren't wiped to 0
    expect(parsePostInsightsMetrics([]).hasAny).toBe(false);

    // Partial payload leaves omitted likes as null so SQL COALESCE preserves prior value
    const partial = parsePostInsightsMetrics([
      { name: "views", values: [{ value: 900 }] },
    ]);
    expect(partial.hasAny).toBe(true);
    expect(partial.views).toBe(900);
    expect(partial.likes).toBeNull();

    // Sync limit options exclude removed 30
    expect(THREADS_SYNC_LIMIT_OPTIONS).toEqual([20, 50, 100]);
  });

  it("encrypts and decrypts secrets with AES-GCM and verifies HMAC sessions", async () => {
    const cipher = await encryptSecret("THQWJ_LONG_LIVED_TOKEN_123", "app_secret_xyz");
    expect(cipher.startsWith("enc:")).toBe(true);
    const plain = await decryptSecret(cipher, "app_secret_xyz");
    expect(plain).toBe("THQWJ_LONG_LIVED_TOKEN_123");

    const wrong = await decryptSecret(cipher, "wrong_secret");
    expect(wrong).toBeNull();

    expect(await timingSafeEqualString("abc123", "abc123")).toBe(true);
    expect(await timingSafeEqualString("abc123", "abc124")).toBe(false);

    const token = await signSessionToken(Date.now() + 60_000, "admin_pw");
    expect(await verifySessionToken(token, "admin_pw")).toBe(true);
    expect(await verifySessionToken(token, "wrong_pw")).toBe(false);
  });

  it("validates Gemini Free-tier model thinking levels accurately", () => {
    expect(resolveValidThinkingLevel("gemini-4-hydrogen", "low")).toBe("low");
    expect(resolveValidThinkingLevel("gemini-4-hydrogen", "minimal")).toBe("low");
    expect(resolveValidThinkingLevel("gemini-3.5-flash-lite", "minimal")).toBe("minimal");
    expect(resolveValidThinkingLevel("gemini-3.5-flash-lite", "xhigh")).toBe("minimal");
    expect(resolveValidThinkingLevel("gemini-3.1-flash-lite", "minimal")).toBe("minimal");
    expect(resolveValidThinkingLevel("gemini-3.1-flash-lite", "xhigh")).toBe("minimal");
  });
});

describe("Cloudflare Access RS256 JWT verification", () => {
  const b64url = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

  async function signTestJwt(
    privateKey: CryptoKey,
    header: Record<string, unknown>,
    payload: Record<string, unknown>
  ): Promise<string> {
    const enc = new TextEncoder();
    const h = b64url(enc.encode(JSON.stringify(header)));
    const p = b64url(enc.encode(JSON.stringify(payload)));
    const sigBuf = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      privateKey,
      enc.encode(`${h}.${p}`)
    );
    return `${h}.${p}.${b64url(new Uint8Array(sigBuf))}`;
  }

  it("normalizes team domain & allowed email lists cleanly", () => {
    expect(normalizeAccessTeamDomain("myteam.cloudflareaccess.com/")).toBe(
      "https://myteam.cloudflareaccess.com"
    );
    expect(normalizeAccessTeamDomain("https://myteam.cloudflareaccess.com/")).toBe(
      "https://myteam.cloudflareaccess.com"
    );
    expect(parseAllowedEmails("Owner@Example.com, backup@test.ca")).toEqual([
      "owner@example.com",
      "backup@test.ca",
    ]);
  });

  it("verifies valid RS256 Access JWT and rejects wrong aud, email, issuer, expiry, or tampered signature", async () => {
    const keyPair = (await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"]
    )) as CryptoKeyPair;

    const pubJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JwkKey;
    pubJwk.kid = "cf-key-1";

    const nowSec = 1_800_000_000;
    const config = {
      teamDomain: "yvrteam.cloudflareaccess.com",
      audience: "aud-1234567890abcdef",
      allowedEmails: "owner@example.com",
    };

    const validJwt = await signTestJwt(
      keyPair.privateKey,
      { alg: "RS256", kid: "cf-key-1" },
      {
        iss: "https://yvrteam.cloudflareaccess.com",
        aud: ["aud-1234567890abcdef"],
        email: "Owner@Example.com",
        sub: "user-1",
        exp: nowSec + 3600,
      }
    );

    const okRes = await verifyAccessJwtWithJwks(validJwt, [pubJwk], config, nowSec);
    expect(okRes.ok).toBe(true);
    expect(okRes.email).toBe("Owner@Example.com");

    // Tampered signature rejected
    const tampered = `${validJwt.slice(0, -4)}AAAA`;
    expect((await verifyAccessJwtWithJwks(tampered, [pubJwk], config, nowSec)).ok).toBe(false);

    // Wrong email rejected
    const wrongEmailJwt = await signTestJwt(
      keyPair.privateKey,
      { alg: "RS256", kid: "cf-key-1" },
      {
        iss: "https://yvrteam.cloudflareaccess.com",
        aud: ["aud-1234567890abcdef"],
        email: "attacker@evil.com",
        exp: nowSec + 3600,
      }
    );
    expect((await verifyAccessJwtWithJwks(wrongEmailJwt, [pubJwk], config, nowSec)).ok).toBe(false);

    // Wrong AUD rejected
    const wrongAudJwt = await signTestJwt(
      keyPair.privateKey,
      { alg: "RS256", kid: "cf-key-1" },
      {
        iss: "https://yvrteam.cloudflareaccess.com",
        aud: ["other-aud"],
        email: "owner@example.com",
        exp: nowSec + 3600,
      }
    );
    expect((await verifyAccessJwtWithJwks(wrongAudJwt, [pubJwk], config, nowSec)).ok).toBe(false);

    // Expired JWT rejected
    const expiredJwt = await signTestJwt(
      keyPair.privateKey,
      { alg: "RS256", kid: "cf-key-1" },
      {
        iss: "https://yvrteam.cloudflareaccess.com",
        aud: ["aud-1234567890abcdef"],
        email: "owner@example.com",
        exp: nowSec - 600,
      }
    );
    expect((await verifyAccessJwtWithJwks(expiredJwt, [pubJwk], config, nowSec)).ok).toBe(false);
  });
});

describe("R2 temporary image upload helpers & Destination Vancouver API query", () => {
  it("validates JPEG/PNG magic bytes and rejects non-Threads formats", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

    expect(detectAllowedImageType(jpeg)).toEqual({ mime: "image/jpeg", ext: "jpg" });
    expect(detectAllowedImageType(png)).toEqual({ mime: "image/png", ext: "png" });
    expect(detectAllowedImageType(webp)).toBeNull();
  });

  it("normalizes R2_PUBLIC_BASE_URL and extracts only safe managed upload keys", () => {
    const base = normalizeR2PublicBaseUrl("https://pub-abc123.r2.dev///");
    expect(base).toBe("https://pub-abc123.r2.dev");
    expect(normalizeR2PublicBaseUrl("http://pub-abc123.r2.dev")).toBeNull();

    expect(
      extractManagedR2KeyFromUrl(
        "https://pub-abc123.r2.dev/threads-uploads/1734000000_uuid.jpg",
        "https://pub-abc123.r2.dev/"
      )
    ).toBe("threads-uploads/1734000000_uuid.jpg");

    // Different origin or non-managed path must never be treated as deletable temp upload
    expect(
      extractManagedR2KeyFromUrl(
        "https://cdn.example.com/threads-uploads/1734000000_uuid.jpg",
        "https://pub-abc123.r2.dev"
      )
    ).toBeNull();
    expect(
      extractManagedR2KeyFromUrl(
        "https://pub-abc123.r2.dev/other-folder/file.jpg",
        "https://pub-abc123.r2.dev"
      )
    ).toBeNull();
    expect(isSafeManagedUploadKey("threads-uploads/../secret.jpg")).toBe(false);
  });

  it("builds Destination Vancouver Sanity query filtering active public Vancouver events", () => {
    const apiUrl = buildDestinationVancouverSanityUrl(15);
    expect(apiUrl).toContain("flus6j8v.apicdn.sanity.io/v2024-02-13/data/query/production");
    const decoded = decodeURIComponent(apiUrl);
    expect(decoded).toContain('destination == "vancouver"');
    expect(decoded).toContain("endDate > now()");
    expect(decoded).toContain("website");
    expect(decoded).toContain("bookingLink");
    expect(decoded).toContain("[0...15]");
  });

  it("extracts URLs cleanly, enforces SSRF checks, and parses Open Graph preview metadata", () => {
    expect(extractFirstHttpUrl("詳情請見（https://merrybright.ca/）。")).toBe(
      "https://merrybright.ca/"
    );
    expect(extractFirstHttpUrl("查看 https://www.gingerbreadlane.ca/立即預約")).toBe(
      "https://www.gingerbreadlane.ca/"
    );
    expect(
      extractFirstHttpUrl("參考 (https://en.wikipedia.org/wiki/Vancouver_(BC)).")
    ).toBe("https://en.wikipedia.org/wiki/Vancouver_(BC)");
    expect(extractFirstHttpUrl("純文字帖文沒有任何連結")).toBeNull();

    expect(isSafePublicPreviewUrl("https://merrybright.ca/")).toBe(true);
    expect(isSafePublicPreviewUrl("http://localhost:8787/test")).toBe(false);
    expect(isSafePublicPreviewUrl("http://127.0.0.1/admin")).toBe(false);
    expect(isSafePublicPreviewUrl("http://192.168.1.10/")).toBe(false);
    expect(isSafePublicPreviewUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isSafePublicPreviewUrl("http://[::1]/")).toBe(false);
    expect(isSafePublicPreviewUrl("file:///etc/passwd")).toBe(false);

    const sampleHtml = `<!doctype html>
      <html>
        <head>
          <title>Fallback Title</title>
          <link rel="shortcut icon" href="/assets/icon.png" />
          <meta name="twitter:title" content="Twitter Title" />
          <meta content="Vancouver's 2026 Gingerbread Lane | Hyatt Regency" property="og:title" />
          <meta name="twitter:image" content="https://cdn.example.com/small-twitter.jpg" />
          <meta property="og:image" content="/images/hero-banner.jpg" />
          <meta property="og:site_name" content="Gingerbread Lane" />
        </head>
        <body></body>
      </html>`;
    const preview = parseLinkPreviewHtml(sampleHtml, "https://www.gingerbreadlane.ca/");
    expect(preview.domain).toBe("gingerbreadlane.ca");
    expect(preview.title).toBe("Vancouver's 2026 Gingerbread Lane | Hyatt Regency");
    expect(preview.imageUrl).toBe("https://www.gingerbreadlane.ca/images/hero-banner.jpg");
    expect(preview.faviconUrl).toBe("https://www.gingerbreadlane.ca/assets/icon.png");
    expect(preview.siteName).toBe("Gingerbread Lane");
  });

  it("extracts readable article & JSON-LD content from public HTML and rejects anti-bot pages", () => {
    const articleHtml = `<!doctype html>
      <html>
        <head>
          <title>New Bakery Opens in Richmond</title>
          <meta property="og:title" content="Famous Japanese Bakery Opens First BC Store in Richmond" />
          <meta property="og:site_name" content="Noms Magazine" />
          <meta property="article:published_time" content="2026-12-14T18:00:00Z" />
          <script type="application/ld+json">${JSON.stringify({
            "@type": "Event",
            name: "Grand Opening Weekend",
            startDate: "2026-12-19",
            location: { name: "Aberdeen Centre", address: { streetAddress: "4151 Hazelbridge Way", addressLocality: "Richmond" } },
          })}</script>
        </head>
        <body>
          <nav><a href="/">Home Menu Navigation Noise</a></nav>
          <article>
            <h1>Famous Japanese Bakery Opens First BC Store</h1>
            <p>A beloved Tokyo bakery is officially opening its first British Columbia storefront at Aberdeen Centre this Saturday.</p>
            <p>The first 100 guests in line will receive a complimentary melon pan starting at 11 a.m.</p>
          </article>
          <footer>Copyright footer noise</footer>
        </body>
      </html>`;
    const extracted = extractPageContentFromHtml(articleHtml, "https://nomsmagazine.com/richmond-bakery/");
    expect(extracted.title).toBe("Famous Japanese Bakery Opens First BC Store in Richmond");
    expect(extracted.siteName).toBe("Noms Magazine");
    expect(extracted.publishedAt).toBe("2026-12-14T18:00:00Z");
    expect(extracted.bodyText).toContain("Aberdeen Centre");
    expect(extracted.bodyText).toContain("complimentary melon pan");
    expect(extracted.bodyText).not.toContain("Home Menu Navigation Noise");

    const captchaHtml = `<html><head><title>Just a moment...</title></head><body>cf-challenge-running</body></html>`;
    expect(() => extractPageContentFromHtml(captchaHtml, "https://example.com/blocked")).toThrow(
      /防爬蟲|人機驗證/
    );
  });

  it("parses 604 Now Tribe Events API JSON with dates, venues, and official websites", () => {
    const apiUrl = build604NowEventsApiUrl(20, new Date("2026-12-13T20:00:00Z"));
    expect(apiUrl).toContain("604now.com/wp-json/tribe/events/v1/events");
    expect(apiUrl).toContain("per_page=20");
    expect(apiUrl).toContain("start_date=2026-12-13");

    const sampleJson = JSON.stringify({
      events: [
        {
          id: 225812,
          title: "Goh Ballet&#8217;s The Nutcracker",
          url: "https://604now.com/events/goh-ballets-the-nutcracker-vancouver/",
          website: "www.gohnutcracker.com",
          start_date: "2026-12-17 19:00:00",
          end_date: "2026-12-20 14:00:00",
          excerpt: "<p>Classic holiday ballet returns to Vancouver.</p>",
          venue: { venue: "Queen Elizabeth Theatre", address: "630 Hamilton St", city: "Vancouver" },
          image: { url: "https://604now.com/wp-content/uploads/2026/10/nutcracker.jpg" },
        },
        {
          id: 227584,
          title: "Dine Out Vancouver",
          url: "https://604now.com/events/dine-out-vancouver/",
          website: "",
          start_date: "2027-01-19 08:00:00",
          end_date: "2027-02-12 17:00:00",
          venue: [],
          image: false,
        },
      ],
    });
    const items = parse604NowEventsJson(sampleJson, 20);
    expect(items).toHaveLength(2);
    expect(items[0].title).toBe("Goh Ballet’s The Nutcracker");
    expect(items[0].isEvent).toBe(true);
    expect(items[0].eventStartDate).toBe("2026-12-17");
    expect(items[0].eventEndDate).toBe("2026-12-20");
    expect(items[0].metadata.officialWebsite).toBe("https://www.gohnutcracker.com/");
    expect(items[0].imageUrl).toBe("https://604now.com/wp-content/uploads/2026/10/nutcracker.jpg");
    expect(items[0].summary).toContain("Queen Elizabeth Theatre");
    // Empty website must resolve to null (never bare https://604now.com/)
    expect(items[1].metadata.officialWebsite).toBeNull();
    expect(items[1].imageUrl).toBeNull();
  });

  it("aligns next_fetch_at onto exact 10-minute Cron boundaries and staggers manual crawl-all slots", () => {
    // Finishing a 10-min crawl at 15:40:14 must schedule 15:50:00 (not 15:50:14)
    expect(computeAlignedNextFetchIso(10, new Date("2026-12-13T22:40:14.450Z"))).toBe(
      "2026-12-13T22:50:00.000Z"
    );
    // Manual crawl at 15:53:20 with 10-min frequency snaps to 16:00:00 and ignores stagger
    expect(computeAlignedNextFetchIso(10, new Date("2026-12-13T22:53:20.000Z"), 3)).toBe(
      "2026-12-13T23:00:00.000Z"
    );
    // Hourly crawl at 15:40:25 schedules 16:40:00 (and staggers +20m to 17:00:00 when staggerSlots=2)
    expect(computeAlignedNextFetchIso(60, new Date("2026-12-13T22:40:25.000Z"))).toBe(
      "2026-12-13T23:40:00.000Z"
    );
    expect(computeAlignedNextFetchIso(60, new Date("2026-12-13T22:40:25.000Z"), 2)).toBe(
      "2026-12-14T00:00:00.000Z"
    );
  });

  it("builds structured Markdown corpus for Gemini File Search and parses File Search settings cleanly", () => {
    const channelMap = new Map<string, string>([
      ["ch_news", "時事台"],
      ["ch_food", "飲食台"],
      ["ch_shop", "購物台"],
    ]);

    const rows = [
      {
        id: "p1",
        channel_id: "ch_news",
        content: "【時事台】BC 省政府今日宣布新增溫哥華架空列車班次，尖峰時段候車時間縮短。\n\nhttps://news.gov.bc.ca/1",
        published_at: "2026-12-20T18:00:00.000Z",
      },
      {
        id: "p1", // duplicate id
        channel_id: "ch_news",
        content: "【時事台】BC 省政府今日宣布新增溫哥華架空列車班次，尖峰時段候車時間縮短。",
        published_at: "2026-12-20T18:00:00.000Z",
      },
      {
        id: "p_short",
        channel_id: "ch_news",
        content: "【時事台】快看 https://example.com/tiny",
        published_at: "2026-12-19T18:00:00.000Z",
      },
      {
        id: "p2",
        channel_id: "ch_food",
        content: "【飲食台】列治文最新日式拉麵店本週開幕，招牌豚骨湯頭濃郁不膩口，推薦晚間提早排隊。",
        published_at: "2026-12-19T12:00:00.000Z",
      },
      {
        id: "p3",
        channel_id: null,
        content: "【氣象台】大溫哥華今晚起受太平洋鋒面影響，預期迎來豪雨及強風特報，外出請留意路況。",
        published_at: "2026-12-18T12:00:00.000Z",
      },
      {
        id: "p4",
        channel_id: "ch_news",
        content: "溫哥華國際機場宣布冬季假期安檢提速措施，旅客可提前於網上預約通關時段節省等候時間。",
        published_at: "2026-12-17T12:00:00.000Z",
      },
      {
        id: "p5",
        channel_id: "ch_news",
        content: "大溫運聯 TransLink 公布新年夜免費乘車安排，當日下午五時起全線巴士及天車免費搭乘。",
        published_at: "2026-12-16T12:00:00.000Z",
      },
      {
        id: "p_paid",
        channel_id: "ch_shop",
        content: "【購物台】Sony 無線耳機限時特價低至 7 折，續航力長達 30 小時！\n\nPaid link: https://amzn.to/abc",
        published_at: "2026-12-15T12:00:00.000Z",
      },
    ];

    const corpus = buildPastPostsFileSearchCorpus(rows, channelMap);
    // 5 non-affiliate editorial posts kept; Paid link excluded when >= 5 editorial posts exist
    expect(corpus.postCount).toBe(5);
    expect(corpus.byteSize).toBeGreaterThan(100);
    expect(corpus.markdown).toContain("## 分台：時事台｜日期：2026-12-20");
    expect(corpus.markdown).toContain("## 分台：飲食台｜日期：2026-12-19");
    expect(corpus.markdown).toContain("## 分台：氣象台｜日期：2026-12-18");
    expect(corpus.markdown).toContain("BC 省政府今日宣布新增溫哥華架空列車班次");
    expect(corpus.markdown).not.toContain("https://news.gov.bc.ca/1");
    expect(corpus.markdown).not.toContain("Paid link:");
    expect(corpus.markdown).not.toContain("Sony 無線耳機");

    // When fewer than 5 editorial posts exist, Paid link posts are retained cleanly without URLs
    const smallCorpus = buildPastPostsFileSearchCorpus([rows[0], rows[7]], channelMap);
    expect(smallCorpus.postCount).toBe(2);
    expect(smallCorpus.markdown).toContain("Sony 無線耳機限時特價低至 7 折");
    expect(smallCorpus.markdown).not.toContain("https://amzn.to/abc");

    // parseSettingsRows parses File Search metadata & retrieval telemetry cleanly
    const parsed = parseSettingsRows(
      [
        { key: "gemini_file_search_store_name", value: "fileSearchStores/yvr-posts-abc" },
        { key: "gemini_file_search_doc_name", value: "fileSearchStores/yvr-posts-abc/documents/doc1" },
        { key: "gemini_file_search_corpus_hash", value: "deadbeef" },
        { key: "gemini_file_search_synced_at", value: "2026-12-23T12:00:00.000Z" },
        { key: "gemini_file_search_post_count", value: "128" },
        { key: "gemini_file_search_last_used_at", value: "2026-12-23T12:30:00.000Z" },
        { key: "gemini_file_search_last_chunks", value: "4" },
        { key: "gemini_file_search_last_error", value: "" },
        { key: "max_sources_per_cron", value: "6" },
      ],
      {}
    );
    expect(parsed.gemini_file_search_store_name).toBe("fileSearchStores/yvr-posts-abc");
    expect(parsed.gemini_file_search_doc_name).toBe("fileSearchStores/yvr-posts-abc/documents/doc1");
    expect(parsed.gemini_file_search_corpus_hash).toBe("deadbeef");
    expect(parsed.gemini_file_search_synced_at).toBe("2026-12-23T12:00:00.000Z");
    expect(parsed.gemini_file_search_post_count).toBe(128);
    expect(parsed.gemini_file_search_last_used_at).toBe("2026-12-23T12:30:00.000Z");
    expect(parsed.gemini_file_search_last_chunks).toBe(4);
    expect(parsed.gemini_file_search_last_error).toBeNull();
    expect(parsed.max_sources_per_cron).toBe(6);
  });

  it("blocks SSRF redirect hops pointing to localhost or private IP ranges", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/internal-secret" },
      })
    );
    try {
      await expect(fetchPageContentForGemini("https://example.com/redirect")).rejects.toThrow(
        /內部|非公開/
      );
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("preserves synthetic alert/banner fragments, strips tracking params, and extracts stable IDs", async () => {
    // Synthetic item fragments must stay distinct so TransLink alerts & banners never collide
    const a1 = await computeDedupeKeys("https://www.translink.ca/alerts#alert-1001", "Expo Line delay");
    const a2 = await computeDedupeKeys("https://www.translink.ca/alerts#alert-1002", "Canada Line delay");
    expect(a1.canonicalUrl).toBe("https://www.translink.ca/alerts#alert-1001");
    expect(a1.dedupeHash).not.toBe(a2.dedupeHash);

    const b1 = await computeDedupeKeys("https://www.translink.ca/alerts#banner-2001", "Service Notice 1");
    const b2 = await computeDedupeKeys("https://www.translink.ca/alerts#banner-2002", "Service Notice 2");
    expect(b1.dedupeHash).not.toBe(b2.dedupeHash);

    // Ordinary page anchors & tracking params are stripped cleanly
    expect(
      normalizeCanonicalUrl("https://604now.com/winter-market?utm_source=rss&aff=partner#tickets")
    ).toBe("https://604now.com/winter-market");

    // Stable external IDs survive RedFlagDeals title/slug edits
    expect(
      extractStableExternalId("https://forums.redflagdeals.com/costco-old-title-2745123/", "old-guid")
    ).toBe("rfd-topic:2745123");
    expect(
      extractStableExternalId("https://forums.redflagdeals.com/costco-edited-new-title-2745123/", "new-guid")
    ).toBe("rfd-topic:2745123");
  });

  it("emits strict zero-cache HTTP & CDN headers on /api/* responses", async () => {
    const res = await app.fetch(new Request("https://example.workers.dev/api/health"), {} as never);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store, no-cache, must-revalidate, max-age=0");
    expect(res.headers.get("cdn-cache-control")).toBe("no-store");
    expect(res.headers.get("cloudflare-cdn-cache-control")).toBe("no-store");
    expect(res.headers.get("pragma")).toBe("no-cache");
    expect(res.headers.get("expires")).toBe("0");
    expect(res.headers.get("vary")).toBe("Cookie");
  });

  it("rewrites CFIA Drupal internal proxy hostnames back to the public feed origin", () => {
    const cfiaFeed = "https://recalls-rappels.canada.ca/en/feed/cfia-alerts-recalls";
    expect(
      resolveUrl(
        "http://rsams-drupal-nginx/en/alert-recall/president-s-choice-brand-gluten-free-chicken-strips-gluten-free-chicken-burgers-and",
        cfiaFeed
      )
    ).toBe(
      "https://recalls-rappels.canada.ca/en/alert-recall/president-s-choice-brand-gluten-free-chicken-strips-gluten-free-chicken-burgers-and"
    );

    expect(
      resolveUrl("http://recalls-rappels.canada.ca/en/alert-recall/sample", cfiaFeed)
    ).toBe("https://recalls-rappels.canada.ca/en/alert-recall/sample");

    // Legitimate external public links from other feeds remain untouched
    expect(resolveUrl("https://www.costco.ca/deal-123", "https://smartcanucks.ca/feed/")).toBe(
      "https://www.costco.ca/deal-123"
    );

    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <rss version="2.0"><channel><item>
        <title>Dal &amp; Chal brand Butter Chicken Curry recalled</title>
        <link>http://rsams-drupal-nginx/en/alert-recall/dal-chal-brand-butter-chicken-curry-recalled-due-undeclared-peanut-and-mustard</link>
        <guid isPermaLink="false">83125</guid>
      </item></channel></rss>`;
    const parsed = parseRssOrAtomXml(xml, cfiaFeed, 10);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].url).toBe(
      "https://recalls-rappels.canada.ca/en/alert-recall/dal-chal-brand-butter-chicken-curry-recalled-due-undeclared-peanut-and-mustard"
    );
  });

  it("includes promo code and coupon deal options alongside original price/discount in Amazon prompt", () => {
    const sysPrompt = buildAmazonGeminiSystemInstruction({
      styleReference: "簡潔分享好物與優惠重點",
      maxBodyLength: 380,
      channel: null,
    });
    expect(sysPrompt).toContain("原價");
    expect(sysPrompt).toContain("優惠百分比");
    expect(sysPrompt).toContain("額外優惠選項");

    const userPrompt = buildAmazonUserPrompt({
      productTitle: "Anker USB-C 行動電源",
      productInfo: "原價 $69.99，現特價 $49.99 (29% OFF)",
      paidLink: "https://amzn.to/example",
      dealOptions: {
        usePromoCode: true,
        promoCode: "SAVE20",
        promoDiscount: "20% OFF",
        useCoupon: true,
        couponSavings: "$10",
      },
    });
    expect(userPrompt).toContain("原價 $69.99，現特價 $49.99 (29% OFF)");
    expect(userPrompt).toContain("結帳輸入優惠碼");
    expect(userPrompt).toContain("SAVE20");
    expect(userPrompt).toContain("20% OFF");
    expect(userPrompt).toContain("優惠券（Coupon）");
    expect(userPrompt).toContain("$10");

    // Unchecked options must not leak into prompt
    const uncheckedPrompt = buildAmazonUserPrompt({
      productTitle: "Sony 耳機",
      productInfo: "原價 $199，現價 $149 (25% OFF)",
      paidLink: "",
      dealOptions: {
        usePromoCode: false,
        promoCode: "IGNORED",
        promoDiscount: "50% OFF",
        useCoupon: false,
        couponSavings: "$30",
      },
    });
    expect(uncheckedPrompt).not.toContain("IGNORED");
    expect(uncheckedPrompt).not.toContain("$30");
    expect(uncheckedPrompt).not.toContain("額外優惠選項");
  });

  it("supports draft-aware refinement and richer article extraction", () => {
    const sysPrompt = buildGeminiSystemInstruction({
      maxBodyLength: 420,
      channel: null,
      useFileSearch: true,
      hasCustomInstruction: true,
      hasCurrentDraft: true,
    });
    expect(sysPrompt).toContain("最高優先規則");
    expect(sysPrompt).toContain("目前編輯中的上一版草稿");

    const userPrompt = buildThreadsUserPrompt({
      item: {
        source_name: "604 Now",
        title: "Save Almost $1,200 On Roundtrip Flights From Vancouver To Italy",
        price_text: null,
        summary: "Tickets for this flight deal go for $934 to Naples on British Airways ($944 direct), vs $1,700 to $5,400 usual.",
        published_at: "2026-12-18T17:08:10.000Z",
      },
      currentContent: "溫哥華飛義大利機票特價省將近 $1,200！",
      customInstruction: "請加入機票價格數據與航空公司",
      articleEnriched: true,
    });
    expect(userPrompt).toContain("【原文完整內容與重點資訊】");
    expect(userPrompt).toContain("$934");
    expect(userPrompt).toContain("【目前編輯中的上一版草稿");
    expect(userPrompt).toContain("【本次最高優先修改／額外指令");

    // extractPageContentFromHtml filters RELATED/Photo noise while preserving pricing data
    const sampleHtml = `<html><head><title>Flight Deal</title></head><body><article>
      <p>RELATED: New Flight Deal Saves You $1,200 On Roundtrip Tickets To Bali</p>
      <p>Photo: ronnybas / Getty Images</p>
      <p>Tickets for this flight deal go for $934 to Naples in late-March to early-April 2027.</p>
      <p>You can also book directly through British Airways for $944 instead of $1,700 to $5,400.</p>
    </article></body></html>`;
    const extracted = extractPageContentFromHtml(sampleHtml, "https://604now.com/flight-deal-vancouver-italy/");
    expect(extracted.bodyText).toContain("$934");
    expect(extracted.bodyText).toContain("British Airways");
    expect(extracted.bodyText).not.toContain("RELATED:");
    expect(extracted.bodyText).not.toContain("Getty Images");
  });

  it("parses Flipp Vancouver flyers keeping only today's newly updated stores and summarizes flyer items", () => {
    const sampleFeed = JSON.stringify({
      flyers: [
        {
          id: 8285605,
          merchant: "T&T Supermarket",
          merchant_logo: "http://f.wishabi.net/merchants/tnt.png",
          name: "Weekly Specials",
          categories: ["All Flyers", "Groceries", "Asian", "Groceries"],
          valid_from: "2026-12-18T00:00:00-05:00",
          valid_to: "2026-12-24T23:59:59-05:00",
          premium_thumbnail_url: "http://f.wishabi.net/flyers/tnt-cover.jpg",
        },
        {
          // Duplicate id should be skipped
          id: 8285605,
          merchant: "T&T Supermarket",
          valid_from: "2026-12-18T00:00:00-05:00",
          valid_to: "2026-12-24T23:59:59-05:00",
        },
        {
          // Ongoing unchanged flyer started yesterday -> must be skipped & counted in skippedOngoing
          id: 8280001,
          merchant: "Walmart",
          name: "Weekly Flyer",
          categories: ["All Flyers", "Groceries"],
          valid_from: "2026-12-17T00:00:00-05:00",
          valid_to: "2026-12-23T23:59:59-05:00",
        },
        {
          // Future flyer starting tomorrow -> skipped, not counted as ongoing
          id: 8299999,
          merchant: "Shoppers Drug Mart",
          name: "Weekend Sale",
          categories: ["Pharmacy"],
          valid_from: "2026-12-19T00:00:00-05:00",
          valid_to: "2026-12-20T23:59:59-05:00",
        },
      ],
    });

    const parsed = parseFlippVancouverFlyers(sampleFeed, "2026-12-18");
    expect(parsed.totalInFeed).toBe(4);
    expect(parsed.skippedOngoing).toBe(1);
    expect(parsed.todayFlyers).toHaveLength(1);
    expect(parsed.upcomingFlyers).toHaveLength(1);
    expect(parsed.upcomingFlyers[0].flippId).toBe("8299999");
    expect(parsed.upcomingFlyers[0].merchant).toBe("Shoppers Drug Mart");
    expect(parsed.todayFlyers[0]).toEqual({
      flippId: "8285605",
      merchant: "T&T Supermarket",
      merchantLogo: "https://f.wishabi.net/merchants/tnt.png",
      name: "Weekly Specials",
      validFrom: "2026-12-18",
      validTo: "2026-12-24",
      thumbnailUrl: "https://f.wishabi.net/flyers/tnt-cover.jpg",
      flyerUrl: "https://flipp.com/en-ca/vancouver-bc/flyer/8285605",
    });

    // One-time initial backfill (includeOngoing: true) imports active ongoing flyers AND upcoming flyers
    const seeded = parseFlippVancouverFlyers(sampleFeed, "2026-12-18", { includeOngoing: true });
    expect(seeded.skippedOngoing).toBe(0);
    expect(seeded.todayFlyers.map((f) => f.flippId)).toEqual(["8285605", "8280001"]);
    expect(seeded.upcomingFlyers.map((f) => f.flippId)).toEqual(["8299999"]);

    const detailJson = JSON.stringify({
      items: [
        { id: 101, name: "T&T THAI JASMINE RICE", price: "35.98", post_price_text: "ea", left: 60, right: 360, top: -100, bottom: -400, brand: "T&T", cutout_image_url: "http://f.wishabi.net/items/rice.png" },
        { id: 102, name: "T&T THAI JASMINE RICE", price: "35.98", post_price_text: "ea" }, // duplicate
        { id: 103, name: "Fresh Atlantic Salmon", pre_price_text: "SAVE $4", price: "11.99", post_price_text: "/lb", left: 120, right: 320, top: -100, bottom: -300 },
        { id: 104, name: "Olay Gift Set", price: "20.0", sale_story: "Limit 2", left: 800, right: 1000, top: -100, bottom: -300 },
        { id: 107, name: "Quo Beauty Colour Kits", price: "", discount: 50, left: 1200, right: 1400, top: -100, bottom: -300 },
        { id: 105, name: "Selected Holiday Snacks", price: "" },
        { id: 106, name: "Hi", price: "1.99" }, // too short (<3 chars)
      ],
    });
    const structured = parseFlippFlyerItems(detailJson, 20);
    expect(structured).toHaveLength(5);
    expect(structured[0]).toEqual({
      id: "101",
      name: "T&T THAI JASMINE RICE",
      priceDisplay: "$35.98 ea",
      priceNum: 35.98,
      discountPct: null,
      pageLeft: 60,
      area: 90000,
      brand: "T&T",
      saleStory: null,
      imageUrl: "https://f.wishabi.net/items/rice.png",
    });
    // Single-decimal prices like 20.0 normalize to $20.00, and discount-only items extract discountPct
    expect(structured[2].priceDisplay).toBe("$20.00");
    expect(structured[2].priceNum).toBe(20);
    expect(structured[2].saleStory).toBe("Limit 2");
    expect(structured[3].priceDisplay).toBe("50% OFF");
    expect(structured[3].discountPct).toBe(50);

    const summary = parseFlippFlyerItemsSummary(detailJson, 2);
    expect(summary).toBe(
      "- T&T THAI JASMINE RICE：$35.98 ea\n- Fresh Atlantic Salmon：SAVE $4 $11.99 /lb"
    );
  });

  it("prevents mid-sentence ellipsis truncation with safe length budgets and complete boundary trimming", () => {
    const budget = computeSafeBodyTargets(490, 5, 48);
    expect(budget.hardMax).toBe(437);
    expect(budget.softTarget).toBeLessThan(budget.hardMax);

    // Bullet list drops trailing overflow bullet cleanly instead of cutting mid-price with "..."
    const bulletDraft = [
      "Shoppers Drug Mart 最新限時傳單優惠（12/19–12/22）：",
      "- Life Brand 沐浴露 $4.99",
      "- Lindt Lindor 朱古力禮盒 600g $19.99",
      "- Always 護墊 116's - 216's 或夜用衛生巾 36's $11.99",
    ].join("\n");
    const trimmedBullets = trimContentToCompleteBoundary(bulletDraft, 105);
    expect(trimmedBullets).toContain("Lindt Lindor 朱古力禮盒 600g $19.99");
    expect(trimmedBullets).not.toContain("Always");
    expect(trimmedBullets).not.toMatch(/\.{3}|…/);
    expect(trimmedBullets.length).toBeLessThanOrEqual(105);

    // Paragraph text trims at complete sentence punctuation (never mid-word ellipsis)
    const para =
      "溫哥華本週末將舉辦冬季夜市活動，現場設有超過三十個特色餐飲攤位。主辦單位建議市民搭乘天車前往以節省停車時間。活動全程免費入場，歡迎一家大小參與！";
    const trimmedPara = trimContentToCompleteBoundary(para, 65);
    expect(trimmedPara.endsWith("。")).toBe(true);
    expect(trimmedPara).not.toMatch(/\.{3}|…/);
    expect(trimmedPara.length).toBeLessThanOrEqual(65);

    // Fixed Flyer header line & optional per-pound note match exact yyyy-MM-dd 至 yyyy-MM-dd template
    expect(formatFlyerPeriodIso("2026-12-18 至 2026-12-24")).toBe("2026-12-18 至 2026-12-24");
    expect(formatFlyerPeriodIso("2026-12-18")).toBe("2026-12-18 至 2026-12-18");
    expect(formatFlyerPeriodIso("2026-12-29 - 2027-01-04")).toBe("2026-12-29 至 2027-01-04");
    expect(
      buildFlyerHeaderLine({
        merchant: "Michaels",
        period: "2026-12-18 至 2026-12-24",
        includePerPoundNote: false,
      })
    ).toBe("Michaels 2026-12-18 至 2026-12-24 優惠清單");
    expect(
      buildFlyerHeaderLine({
        merchant: "T&T Supermarket",
        period: "2026-12-18 至 2026-12-24",
        includePerPoundNote: true,
      })
    ).toBe(`T&T Supermarket 2026-12-18 至 2026-12-24 優惠清單${FLYER_PER_POUND_NOTE}`);

    // Sanitizer strips accidental 【購物台】 or duplicate header line from Gemini bullets
    expect(
      sanitizeFlyerBullets(
        "【購物台】Michaels 2026-12-18 至 2026-12-24 優惠清單\n\n🎁 Studio Decor 聖誕相框系列 50% OFF\n🍪 Makery 烘焙用品 50% OFF",
        "Michaels"
      )
    ).toBe("🎁 Studio Decor 聖誕相框系列 50% OFF\n🍪 Makery 烘焙用品 50% OFF");

    // Flyer prompt enforces fixed product-only lines, forbids greetings, fixes yyyy-MM-dd 至 yyyy-MM-dd period, and applies Flyer style settings
    const flyerSys = buildFlyerGeminiSystemInstruction({
      maxBodyLength: 360,
      channel: { id: "ch_shop", name: "購物台" } as Channel,
      selectedCount: 2,
      flyerStyleReference: "🍎 紅富士蘋果 $1.99/lb\n🥩 安格斯牛排 $8.88/lb",
      flyerWritingRules: ["品牌保留英文，品名翻譯為繁體中文"],
    });
    expect(flyerSys).toContain("嚴禁斷尾或使用省略號");
    expect(flyerSys).toContain("完整且只輸出");
    expect(flyerSys).toContain("禁止問候語");
    expect(flyerSys).toContain("yyyy-MM-dd 至 yyyy-MM-dd");
    expect(flyerSys).not.toContain("不要加上年份");
    expect(flyerSys).toContain("=== Flyer 帖文風格參考 ===");
    expect(flyerSys).toContain("🍎 紅富士蘋果 $1.99/lb");
    expect(flyerSys).toContain("【Flyer 帖文生成風格清單");
    expect(flyerSys).toContain("品牌保留英文，品名翻譯為繁體中文");

    // Feed prompt keeps current-year rule
    const feedSys = buildGeminiSystemInstruction({
      maxBodyLength: 400,
      channel: null,
      currentYear: 2026,
    });
    expect(feedSys).toContain("今年為 2026 年");
    expect(feedSys).toContain("不要加上年份");

    expect(formatPeriodOmittingCurrentYear("2026-12-19 至 2026-12-22", 2026)).toBe(
      "12 月 19 日至 12 月 22 日"
    );
    expect(formatPeriodOmittingCurrentYear("2026-12-29 至 2027-01-04", 2026)).toBe(
      "12 月 29 日至 2027 年 1 月 4 日"
    );

    const flyerUser = buildFlyerUserPrompt({
      merchant: "Shoppers Drug Mart",
      period: "2026-12-19 至 2026-12-22",
      selectedItems: [
        { name: "Lindt Lindor 600g", priceDisplay: "$19.99" },
        { name: "Life Brand Body Wash", priceDisplay: "$4.99" },
      ],
    });
    expect(flyerUser).toContain("Shoppers Drug Mart");
    expect(flyerUser).toContain("【優惠期】：2026-12-19 至 2026-12-22");
    expect(flyerUser).toContain("Lindt Lindor 600g：$19.99");
    expect(flyerUser).toContain("共 2 項");
  });

  it("parses CamelCamelCamel CA 3 RSS feeds with today-only filter, PST timezone, ASIN links, and newest-first sort", () => {
    expect(AMAZON_DEAL_FEEDS.map((f) => [f.key, f.url, f.syncIntervalMinutes])).toEqual([
      ["popular", "https://ca.camelcamelcamel.com/popular.xml?deal=0", 60],
      ["recent", "https://ca.camelcamelcamel.com/top_drops/feed?t=recent", 10],
      ["daily", "https://ca.camelcamelcamel.com/top_drops/feed?t=daily", 360],
    ]);

    const refNowMs = Date.parse("2026-12-20T20:00:00.000Z");
    expect(isAmazonFeedDue(null, 60, refNowMs)).toBe(true);
    expect(isAmazonFeedDue("2026-12-20T19:50:30.000Z", 10, refNowMs)).toBe(true); // within 60s grace
    expect(isAmazonFeedDue("2026-12-20T19:55:00.000Z", 10, refNowMs)).toBe(false);
    expect(isAmazonFeedDue("2026-12-20T19:30:00.000Z", 60, refNowMs)).toBe(false);
    expect(isAmazonFeedDue("2026-12-20T18:59:30.000Z", 60, refNowMs)).toBe(true);
    expect(isAmazonFeedDue("2026-12-20T15:00:00.000Z", 360, refNowMs)).toBe(false);
    expect(isAmazonFeedDue("2026-12-20T14:00:00.000Z", 360, refNowMs)).toBe(true);

    expect(extractAsinFromCamelUrl("https://ca.camelcamelcamel.com/product/B09XS7JWHH?utm_campaign=rss")).toBe(
      "B09XS7JWHH"
    );
    expect(parseCamelPubDate("Sun, 20 Dec 2026 09:30:00 PST")).toBe("2026-12-20T17:30:00.000Z");

    const popularXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <item>
          <title>Yesterday Old Deal</title>
          <link>https://ca.camelcamelcamel.com/product/B000000OLD</link>
          <guid>old-1</guid>
          <pubDate>Sat, 19 Dec 2026 10:00:00 PST</pubDate>
          <description><![CDATA[Current Price: $19.99 - Good Deal<br/>List Price: $39.99]]></description>
        </item>
        <item>
          <title>Sony WH-1000XM5 Wireless Headphones</title>
          <link>https://ca.camelcamelcamel.com/product/B09XS7JWHH</link>
          <guid>pop-1</guid>
          <pubDate>Sun, 20 Dec 2026 08:00:00 PST</pubDate>
          <description><![CDATA[Current Price: $298.00 - Best Price<br/>List Price: $499.99<br/>Avg. Price: $399.00]]></description>
        </item>
        <item>
          <title>Anker PowerCore 10000</title>
          <link>https://ca.camelcamelcamel.com/product/B07QXV6N1B</link>
          <guid>pop-2</guid>
          <pubDate>Sun, 20 Dec 2026 11:15:00 PST</pubDate>
          <description><![CDATA[Current Price: $25.99 - Good Deal<br/>List Price: $39.99]]></description>
        </item>
      </channel></rss>`;

    const popularDeals = parseCamelRssXml(popularXml, "popular", { todayDate: "2026-12-20" });
    expect(popularDeals).toHaveLength(2);
    // Strictly newest -> oldest
    expect(popularDeals[0].asin).toBe("B07QXV6N1B");
    expect(popularDeals[0].amazonUrl).toBe("https://www.amazon.ca/dp/B07QXV6N1B");
    expect(popularDeals[1].asin).toBe("B09XS7JWHH");
    expect(popularDeals[1].dealBadge).toBe("Best Price");
    expect(popularDeals[1].currentPrice).toBe("$298.00");
    expect(popularDeals[1].originalPrice).toBe("$499.99");
    expect(popularDeals[1].discountPct).toBeCloseTo(40.4, 1);

    const dropXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <item>
          <title>DeLonghi Espresso Machine - down 24.72% ($130.99) to $399.00 from $529.99</title>
          <link>https://ca.camelcamelcamel.com/product/B08666Y56F</link>
          <guid>drop-yesterday</guid>
          <pubDate>Sat, 19 Dec 2026 14:00:00 PST</pubDate>
          <description>Drop</description>
        </item>
        <item>
          <title>Instant Pot Duo 7-in-1 - down 35.00% ($45.50) to $84.49 from $129.99</title>
          <link>https://ca.camelcamelcamel.com/product/B00FLYWNYQ</link>
          <guid>drop-today</guid>
          <pubDate>Sun, 20 Dec 2026 10:00:00 PST</pubDate>
          <description>Drop</description>
        </item>
      </channel></rss>`;

    const recentDeals = parseCamelRssXml(dropXml, "recent", { todayDate: "2026-12-20" });
    expect(recentDeals).toHaveLength(1);
    expect(recentDeals[0].title).toBe("Instant Pot Duo 7-in-1");
    expect(recentDeals[0].discountPct).toBe(35);
    expect(recentDeals[0].currentPrice).toBe("$84.49");
    expect(recentDeals[0].originalPrice).toBe("$129.99");

    // Daily chart retains today's fetched top drops even when drop started yesterday
    const dailyDeals = parseCamelRssXml(dropXml, "daily", { todayDate: "2026-12-20" });
    expect(dailyDeals).toHaveLength(2);
    expect(dailyDeals[0].asin).toBe("B00FLYWNYQ");
    expect(dailyDeals[1].asin).toBe("B08666Y56F");
  });

  it("parses Vancity.me sitemap events and Active Vancouver SSR event cards accurately", () => {
    const now = new Date("2026-12-20T20:00:00Z"); // 2026-12-20 in Vancouver
    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>https://vancity.me/events/past-concert-2026-12-10</loc></url>
        <url><loc>https://vancity.me/events/new-years-eve-party-2026-12-31</loc></url>
        <url><loc>https://vancity.me/events/vancouver-winter-market-2026-12-20</loc></url>
        <url><loc>https://vancity.me/events/far-future-event-2027-08-15</loc></url>
      </urlset>`;
    const vancityItems = parseVancityEventsSitemapXml(sitemapXml, 20, now);
    expect(vancityItems).toHaveLength(2);
    expect(vancityItems[0].eventStartDate).toBe("2026-12-20");
    expect(vancityItems[0].title).toBe("Vancouver Winter Market");
    expect(vancityItems[0].isEvent).toBe(true);
    expect(vancityItems[1].eventStartDate).toBe("2026-12-31");

    const activeHtml = `
      <article class="provider-card event-card">
        <a href="/add-your-event"><h3 class="event-title">Add your event - free</h3></a>
      </article>
      <article class="provider-card event-card">
        <a href="/events/robson-square-ice-rink/">
          <img src="/media/rink.jpg" />
          <div class="event-date-text">Nov 28 - Feb 28</div>
          <div class="event-time-text">9:00 AM - 9:00 PM</div>
          <div class="tag-overlay"><h4>Robson Square</h4></div>
          <h3 class="event-title">Robson Square Ice Rink</h3>
          <div class="location-tag">Vancouver</div>
          <span class="event-price">Free</span>
          <span class="category-tag">Skating</span>
        </a>
      </article>`;
    const activeItems = parseActiveVancouverEventsHtml(
      activeHtml,
      "https://activevancouver.ca/events/",
      20,
      now
    );
    expect(activeItems).toHaveLength(1);
    expect(activeItems[0].title).toBe("Robson Square Ice Rink");
    expect(activeItems[0].url).toBe("https://activevancouver.ca/events/robson-square-ice-rink/");
    expect(activeItems[0].imageUrl).toBe("https://activevancouver.ca/media/rink.jpg");
    expect(activeItems[0].isEvent).toBe(true);
    expect(activeItems[0].eventStartDate).toBe("2026-11-28");
    expect(activeItems[0].eventEndDate).toBe("2027-02-28");
    expect(activeItems[0].priceText).not.toContain("📅");
    expect(activeItems[0].summary).toContain("Robson Square");

    // Verify month-day range date parsing (e.g. Active Vancouver event dates)
    expect(parseMonthDayRange("Holiday light display runs Dec. 19 - Dec. 28 in Vancouver", now)).toEqual({
      startDate: "2026-12-19",
      endDate: "2026-12-28",
    });
    expect(parseMonthDayRange("No dates mentioned in this weekend roundup", now)).toEqual({
      startDate: null,
      endDate: null,
    });

    // Verify Vancouver Is Awesome Events is removed from EVENT_SOURCE_IDS
    expect(EVENT_SOURCE_IDS as readonly string[]).not.toContain("src_via_events");
    expect(EVENT_SOURCE_IDS).toHaveLength(4);

    // Verify 604 Now events extract local event time alongside date and venue
    const six04Json = JSON.stringify({
      events: [
        {
          id: 901,
          title: "Winter Lantern Night",
          url: "https://604now.com/event/winter-lantern-night/",
          start_date: "2026-12-21 18:30:00",
          end_date: "2026-12-21 21:30:00",
          all_day: false,
          venue: { venue: "Granville Island", address: "1661 Duranleau St", city: "Vancouver" },
          excerpt: "Join the annual lantern walk.",
        },
      ],
    });
    const six04Items = parse604NowEventsJson(six04Json, 10, now);
    expect(six04Items).toHaveLength(1);
    expect(six04Items[0].summary).toContain("活動日期：2026-12-21");
    expect(six04Items[0].summary).toContain("時間：18:30 – 21:30");
    expect(six04Items[0].summary).toContain("地點：Granville Island");

    // Verify event Gemini system + user prompts enforce Date, Time, and Location
    const eventSys = buildGeminiSystemInstruction({
      maxBodyLength: 400,
      channel: null,
      isEvent: true,
      currentYear: 2026,
    });
    expect(eventSys).toContain("活動帖文必備基本資料");
    expect(eventSys).toContain("日期");
    expect(eventSys).toContain("時間");
    expect(eventSys).toContain("地點");

    const eventUser = buildThreadsUserPrompt({
      item: {
        source_name: "604 Now Events",
        title: "Winter Lantern Night",
        price_text: "2026-12-21",
        summary: "活動日期：2026-12-21\n時間：18:30 – 21:30\n地點：Granville Island",
        published_at: "2026-12-20T18:00:00.000Z",
        is_event: 1,
        event_start_date: "2026-12-21",
        event_end_date: "2026-12-21",
      },
      isEvent: true,
    });
    expect(eventUser).toContain("【活動日期】：2026-12-21");
    expect(eventUser).toContain("「日期」、「時間」與「地點」");

    // Verify channel detection strictly matches leading 【XX台】 prefix
    const sampleChannels = [
      { id: "ch_shop", name: "購物台" },
      { id: "ch_telecom", name: "電訊台" },
    ] as Channel[];
    expect(
      detectChannelIdFromText("【電訊台】Starlink 推出限時優惠，首 6 個月享有 50% OFF", sampleChannels)
    ).toBe("ch_telecom");
  });

  it("seeds default Amazon writing rules and injects both style reference and Amazon rules into Gemini prompt", () => {
    const defaults = parseSettingsRows([], {});
    expect(defaults.amazon_writing_rules).toEqual([...DEFAULT_AMAZON_WRITING_RULES]);
    expect(defaults.amazon_writing_rules).toHaveLength(3);

    // Explicit empty array is preserved (does not re-seed defaults)
    const cleared = parseSettingsRows([{ key: "amazon_writing_rules", value: "[]" }], {});
    expect(cleared.amazon_writing_rules).toEqual([]);

    const prompt = buildAmazonGeminiSystemInstruction({
      styleReference: "簡潔條列商品特色與原價／折後價對比",
      maxBodyLength: 380,
      channel: { id: "ch_shop", name: "購物台" } as Channel,
      amazonWritingRules: defaults.amazon_writing_rules,
    });
    expect(prompt).toContain("簡潔條列商品特色與原價／折後價對比");
    expect(prompt).toContain("【Amazon 帖文生成風格清單");
    expect(prompt).toContain("帖文【購物台】右方的標題除了品牌名稱保留英文，標題的產品要翻譯成中文");
    expect(prompt).toContain("如果價格小數點前多於4位數，不需要每3個數位加上\",\"");
    expect(prompt).toContain("標題不用加上折後的價格");
    expect(prompt).not.toContain("【帳號通用寫作規則");
    expect(prompt).not.toContain("【資訊帖文生成風格清單");

    // Flyer settings default & empty-override parsing + strict isolation from Feed writing rules
    expect(defaults.flyer_style_reference).toBe("");
    expect(defaults.flyer_writing_rules).toEqual([...DEFAULT_FLYER_WRITING_RULES]);
    const clearedFlyer = parseSettingsRows(
      [
        { key: "flyer_style_reference", value: "🛒 精選特價清單" },
        { key: "flyer_writing_rules", value: "[]" },
      ],
      {}
    );
    expect(clearedFlyer.flyer_style_reference).toBe("🛒 精選特價清單");
    expect(clearedFlyer.flyer_writing_rules).toEqual([]);

    const flyerPrompt = buildFlyerGeminiSystemInstruction({
      maxBodyLength: 360,
      channel: { id: "ch_shop", name: "購物台" } as Channel,
      selectedCount: 3,
      flyerStyleReference: clearedFlyer.flyer_style_reference,
      flyerWritingRules: defaults.flyer_writing_rules,
    });
    expect(flyerPrompt).toContain("=== Flyer 帖文風格參考 ===");
    expect(flyerPrompt).toContain("【Flyer 帖文生成風格清單");
    expect(flyerPrompt).toContain("yyyy-MM-dd 至 yyyy-MM-dd");
    expect(flyerPrompt).not.toContain("帳號長期寫作規則");
    expect(flyerPrompt).not.toContain("資訊帖文生成風格清單");
    expect(flyerPrompt).not.toContain("過往帖文範例");
  });

  it("deduplicates and merges cross-source events safely without false positives, and respects tombstones", () => {
    const mkEvent = (overrides: Partial<FeedItem>): FeedItem => ({
      id: "ev_1",
      source_id: "src_destination_vancouver",
      source_name: "Destination Vancouver Events",
      channel_id: null,
      external_id: null,
      dedupe_hash: "h1",
      title_fingerprint: "fp1",
      title: "VanDusen Festival of Lights",
      summary: "活動日期：2026-11-27 至 2027-01-05\n地點：VanDusen Botanical Garden",
      url: "https://www.destinationvancouver.com/events/listings/vandusen",
      affiliate_url: null,
      image_url: "https://cdn.sanity.io/vandusen.jpg",
      author: "Destination Vancouver",
      price_text: "2026-11-27 至 2027-01-05",
      metadata_json: JSON.stringify({
        officialWebsite: "https://merrybright.ca/",
        venue: "VanDusen Botanical Garden",
      }),
      published_at: "2026-12-20T10:00:00Z",
      fetched_at: "2026-12-20T10:00:00Z",
      status: "new",
      is_deleted: 0,
      is_event: 1,
      event_start_date: "2026-11-27",
      event_end_date: "2027-01-05",
      ...overrides,
    });

    // 1. Cross-source merge via officialWebsite & title variant + field enrichment (timeText adopted from sibling)
    const dvLights = mkEvent({ id: "ev_dv_lights" });
    const activeLights = mkEvent({
      id: "ev_av_lights",
      source_id: "src_active_vancouver_events",
      source_name: "Active Vancouver Events",
      title: "VanDusen Festival of Lights (Holiday Light Display)",
      summary: "活動日期：2026-11-27 至 2027-01-05（4:00 pm - 10:00 pm）\n地點：VanDusen Botanical Garden · Vancouver",
      url: "https://activevancouver.ca/events/vandusen-lights/",
      image_url: null,
      metadata_json: JSON.stringify({ timeText: "4:00 pm - 10:00 pm", venue: "VanDusen Botanical Garden" }),
    });

    // 2. Token containment merge ("Lights at Lafarge" inside "Lights at Lafarge (Holiday Light Festival)")
    const lafargeShort = mkEvent({
      id: "ev_604_lafarge",
      source_id: "src_604now_events",
      source_name: "604 Now Events",
      title: "Lights at Lafarge 2026",
      summary: "活動日期：2026-11-27 至 2027-02-15\n地點：Town Centre Park",
      metadata_json: JSON.stringify({ venue: "Town Centre Park" }),
      event_start_date: "2026-11-27",
      event_end_date: "2027-02-15",
    });
    const lafargeLong = mkEvent({
      id: "ev_av_lafarge",
      source_id: "src_active_vancouver_events",
      source_name: "Active Vancouver Events",
      title: "Lights at Lafarge Holiday Light Festival",
      summary: "活動日期：2026-11-27 至 2027-02-15\n時間：17:00 – 23:00\n地點：Lafarge Lake · Coquitlam",
      metadata_json: JSON.stringify({ timeText: "17:00 – 23:00" }),
      event_start_date: "2026-11-27",
      event_end_date: "2027-02-15",
    });

    // 3. Distinct events on same date MUST NOT merge
    const xmasMarket = mkEvent({
      id: "ev_xmas_market",
      title: "Vancouver Christmas Market",
      summary: "活動日期：2026-12-20 至 2026-12-24\n地點：Jack Poole Plaza",
      metadata_json: JSON.stringify({ venue: "Jack Poole Plaza" }),
      event_start_date: "2026-12-20",
      event_end_date: "2026-12-24",
    });
    const winterMarket = mkEvent({
      id: "ev_winter_market",
      source_id: "src_vancity_events",
      source_name: "Vancity.me Events",
      title: "Vancouver Winter Market",
      summary: "活動日期：2026-12-20\n地點：Robson Square",
      metadata_json: JSON.stringify({ venue: "Robson Square" }),
      event_start_date: "2026-12-20",
      event_end_date: "2026-12-20",
    });

    // 4. Recurring weekly event on non-overlapping dates MUST NOT merge
    const marketWeek1 = mkEvent({
      id: "ev_wk1",
      title: "Riley Park Farmers Market",
      metadata_json: "{}",
      event_start_date: "2026-12-20",
      event_end_date: "2026-12-20",
    });
    const marketWeek2 = mkEvent({
      id: "ev_wk2",
      title: "Riley Park Farmers Market",
      metadata_json: "{}",
      event_start_date: "2026-12-27",
      event_end_date: "2026-12-27",
    });

    expect(areEventsDuplicate(xmasMarket, winterMarket)).toBe(false);
    expect(areEventsDuplicate(marketWeek1, marketWeek2)).toBe(false);
    expect(areEventsDuplicate(dvLights, activeLights)).toBe(true);
    expect(areEventsDuplicate(lafargeShort, lafargeLong)).toBe(true);

    const merged = dedupeAndMergeEvents([
      activeLights,
      dvLights,
      lafargeShort,
      lafargeLong,
      xmasMarket,
      winterMarket,
      marketWeek1,
      marketWeek2,
    ]);
    expect(merged).toHaveLength(6);

    const mergedLights = merged.find((e) => e.id === "ev_dv_lights");
    expect(mergedLights).toBeDefined();
    expect(mergedLights?.merged_ids).toEqual(["ev_dv_lights", "ev_av_lights"]);
    expect(mergedLights?.merged_sources).toEqual(["Active Vancouver Events"]);
    expect(mergedLights?.summary).toContain("時間：4:00 pm - 10:00 pm");

    // Cross-source tombstone hides active sibling from another source
    const afterTombstone = dedupeAndMergeEvents([activeLights, xmasMarket], [dvLights]);
    expect(afterTombstone.map((e) => e.id)).toEqual(["ev_xmas_market"]);

    // Coordinated delete/publish helper finds both siblings
    const siblings = findCrossSourceDuplicateEvents(dvLights, [
      dvLights,
      activeLights,
      xmasMarket,
    ]);
    expect(siblings.map((s) => s.id)).toEqual(["ev_dv_lights", "ev_av_lights"]);

    // Adopted time header is placed cleanly right after 活動日期： (before 地點：)
    const mergedLines = (mergedLights?.summary ?? "").split("\n");
    expect(mergedLines[0]).toContain("活動日期：");
    expect(mergedLines[1]).toBe("時間：4:00 pm - 10:00 pm");
    expect(mergedLines[2]).toContain("地點：");
  });

  it("isolates event Gemini prompts to Event Style Reference + Event Writing Rules and extracts event time/location from HTML", () => {
    const defaults = parseSettingsRows([], {});
    expect(defaults.event_style_reference).toBe("");
    expect(defaults.event_writing_rules).toEqual([...DEFAULT_EVENT_WRITING_RULES]);

    const custom = parseSettingsRows(
      [
        { key: "event_style_reference", value: "📅 日期：\n🕒 時間：\n📍 地點：\n\n精簡介紹活動亮點" },
        { key: "event_writing_rules", value: "[]" },
      ],
      {}
    );
    expect(custom.event_style_reference).toContain("📍 地點：");
    expect(custom.event_writing_rules).toEqual([]);

    const prompt = buildGeminiSystemInstruction({
      maxBodyLength: 400,
      channel: { id: "ch_event", name: "活動台" } as Channel,
      useFileSearch: true,
      writingRules: ["這條一般設定規則絕對不應該混入活動提示詞"],
      eventStyleReference: custom.event_style_reference,
      eventWritingRules: ["開頭先用一句亮點介紹，再用條列寫出日期、時間、地點"],
      isEvent: true,
      currentYear: 2026,
    });
    expect(prompt).toContain("=== 活動帖文風格參考 ===");
    expect(prompt).toContain("📍 地點：");
    expect(prompt).toContain("【活動帖文生成風格清單");
    expect(prompt).toContain("開頭先用一句亮點介紹，再用條列寫出日期、時間、地點");
    expect(prompt).toContain("完整保留年份");
    expect(prompt).not.toContain("不要加上年份");
    expect(prompt).not.toContain("今年日期不加年份");
    expect(prompt).not.toContain("File Search");
    expect(prompt).not.toContain("這條一般設定規則絕對不應該混入活動提示詞");
    expect(prompt).not.toContain("過往帖文範例");

    // Active Vancouver parser outputs separate 活動日期 / 時間 / 地點 header lines
    const activeHtml = `
      <article class="provider-card event-card">
        <a href="/events/winter-concert/">
          <div class="event-date-text">Dec 22</div>
          <div class="event-time-text">7:30 PM - 10:00 PM</div>
          <div class="tag-overlay"><h4>Orpheum Theatre</h4></div>
          <h3 class="event-title">Vancouver Winter Symphony</h3>
          <div class="location-tag">Vancouver</div>
        </a>
      </article>`;
    const parsedActive = parseActiveVancouverEventsHtml(
      activeHtml,
      "https://activevancouver.ca/events/",
      10,
      new Date("2026-12-20T20:00:00Z")
    );
    expect(parsedActive[0].summary).toContain("活動日期：2026-12-22\n時間：7:30 PM - 10:00 PM\n地點：Orpheum Theatre · Vancouver");

    // extractPageContentFromHtml preserves Pacific wall-clock time across old/new BC tzdata & converts UTC Z
    const eventPageHtml = `<!doctype html><html><head>
      <title>Winter Jazz Night</title>
      <script type="application/ld+json">${JSON.stringify({
        "@type": "Event",
        name: "Winter Jazz Night",
        startDate: "2026-12-22T19:30:00-08:00",
        endDate: "2026-12-22T22:00:00-07:00",
        location: {
          name: "Frankie's Jazz Club",
          address: { streetAddress: "755 Beatty St", addressLocality: "Vancouver" },
        },
      })}</script>
    </head><body><main><p>Live holiday jazz showcase in downtown Vancouver.</p></main></body></html>`;
    const extracted = extractPageContentFromHtml(eventPageHtml, "https://vancity.me/events/winter-jazz-night-2026-12-22");
    expect(extracted.eventStartDate).toBe("2026-12-22");
    expect(extracted.eventTimeText).toBe("19:30 – 22:00");
    expect(extracted.eventLocation).toBe("Frankie's Jazz Club（755 Beatty St, Vancouver）");

    // UTC Z timestamp on summer date (unambiguously UTC-7 across all tzdata versions) converts cleanly
    const utcEventHtml = `<!doctype html><html><head>
      <script type="application/ld+json">${JSON.stringify({
        "@type": "Event",
        name: "Summer Outdoor Movie",
        startDate: "2026-07-16T02:30:00Z",
        endDate: "2026-07-16T05:00:00Z",
      })}</script>
    </head><body><main><p>Free outdoor screening in Stanley Park.</p></main></body></html>`;
    const utcExtracted = extractPageContentFromHtml(utcEventHtml, "https://vancity.me/events/summer-movie-2026-07-15");
    expect(utcExtracted.eventTimeText).toBe("19:30 – 22:00");
  });

  it("extracts official event/ticket URLs from Active Vancouver, Vancity.me, and JSON-LD while ignoring calendar/map links", () => {
    // 1. Active Vancouver exact markup: Tickets button beats Google Calendar, Google Maps, and same-site links
    const activeVancouverPageHtml = `<!doctype html><html><head><title>Festive Village at Burnaby Village Museum</title></head><body>
      <header><a href="https://instagram.com/activevancouver">Instagram</a></header>
      <article class="event-article">
        <div class="address">
          <a href="https://www.google.com/maps/search/?api=1&amp;query=Burnaby+Village+Museum" class="address-link">Open in Google Maps</a>
        </div>
        <div class="button-group">
          <a href="https://www.burnabyvillagemuseum.ca/EN/main/what-s-on/festive-village.html"
             class="website-button"
             target="_blank"
             rel="noopener noreferrer"
             data-conversion-type="event-tickets"
             data-button-url="https://www.burnabyvillagemuseum.ca/EN/main/what-s-on/festive-village.html">
            <i class="fas fa-ticket-alt"></i> Tickets
          </a>
          <a href="https://calendar.google.com/calendar/render?action=TEMPLATE&amp;text=Festive"
             class="registration-button calendar-button">
            Add to your Google Calendar
          </a>
        </div>
        <div class="entry-content"><p>Step into a magical holiday wonderland at Burnaby Village Museum.</p></div>
      </article>
    </body></html>`;
    const avExtracted = extractPageContentFromHtml(
      activeVancouverPageHtml,
      "https://activevancouver.ca/events/festive-village-at-burnaby-village-museum/"
    );
    expect(avExtracted.eventOfficialUrl).toBe(
      "https://www.burnabyvillagemuseum.ca/EN/main/what-s-on/festive-village.html"
    );

    // 2. JSON-LD Event offers.url / url on Vancity.me page
    const vancityPageHtml = `<!doctype html><html><head>
      <title>New Year Gala</title>
      <script type="application/ld+json">${JSON.stringify({
        "@type": "Event",
        name: "New Year Gala",
        url: "https://vancity.me/events/new-year-gala-2026-12-31",
        offers: {
          "@type": "Offer",
          price: "45",
          priceCurrency: "CAD",
          url: "https://www.eventbrite.ca/e/vancouver-new-year-gala-tickets-123456",
        },
      })}</script>
    </head><body><main><p>Celebrate New Year's Eve in downtown Vancouver with live music.</p></main></body></html>`;
    const vancityExtracted = extractPageContentFromHtml(
      vancityPageHtml,
      "https://vancity.me/events/new-year-gala-2026-12-31"
    );
    expect(vancityExtracted.eventOfficialUrl).toBe(
      "https://www.eventbrite.ca/e/vancouver-new-year-gala-tickets-123456"
    );

    // 3. Page with only Google Calendar & Maps links must return null (fall back cleanly to source URL)
    const noOfficialHtml = `<!doctype html><html><body><main>
      <a href="https://calendar.google.com/calendar/render?action=TEMPLATE">Add to Calendar</a>
      <a href="https://www.google.com/maps/search/?api=1&amp;query=Vancouver">Google Maps</a>
      <p>Community meetup at Robson Square this weekend for everyone.</p>
    </main></body></html>`;
    const noneExtracted = extractPageContentFromHtml(
      noOfficialHtml,
      "https://activevancouver.ca/events/community-meetup/"
    );
    expect(noneExtracted.eventOfficialUrl).toBeNull();

    // 4. Vancity.me public events API parser extracts real title, time, venue/address, price, about, and official link
    const now = new Date("2026-12-20T20:00:00Z");
    const vancityApiUrl = buildVancityEventsApiUrl(40, now);
    expect(vancityApiUrl).toContain("supabase.co/rest/v1/events");
    expect(vancityApiUrl).toContain("date=gte.2026-12-20");

    const vancityApiJson = JSON.stringify([
      {
        id: "past-1",
        slug: "old-event-2026-12-10",
        event_name: "Past Event",
        date: "2026-12-10",
        start_time: "18:00",
        venue_name: "Old Venue",
      },
      {
        id: "ebdcc8d4-743f-43b2-9e40-ff666c6eeed6",
        slug: "family-movie-wicked-2026-12-22",
        event_name: "Family Movie: Wicked",
        date: "2026-12-22",
        start_time: "14:00",
        end_time: null,
        type_of_event: "Film Screening",
        venue_name: "Vancouver Public Library - Renfrew Branch",
        venue_address: "2969 East 22nd Avenue, Vancouver, BC V5M 2Y3",
        neighborhood_or_city: "Renfrew",
        price_min_cad: 0,
        price_max_cad: 0,
        ticket_link: "https://vpl.bibliocommons.com/events/6a613749f4e5db3d00c394f6",
        source_link_1: "https://vpl.bibliocommons.com/events/6a613749f4e5db3d00c394f6",
        about: "Elphaba and Glinda's unlikely friendship at Shiz University reshapes their futures in Oz.",
      },
    ]);
    const parsedVancity = parseVancityEventsJson(vancityApiJson, 40, now);
    expect(parsedVancity).toHaveLength(1);
    expect(parsedVancity[0].title).toBe("Family Movie: Wicked");
    expect(parsedVancity[0].url).toBe("https://vancity.me/events/family-movie-wicked-2026-12-22");
    expect(parsedVancity[0].eventStartDate).toBe("2026-12-22");
    expect(parsedVancity[0].summary).toContain("活動日期：2026-12-22");
    expect(parsedVancity[0].summary).toContain("時間：14:00");
    expect(parsedVancity[0].summary).toContain(
      "地點：Vancouver Public Library - Renfrew Branch（2969 East 22nd Avenue, Vancouver, BC V5M 2Y3）"
    );
    expect(parsedVancity[0].summary).toContain("票價：免費");
    expect(parsedVancity[0].metadata.officialWebsite).toBe(
      "https://vpl.bibliocommons.com/events/6a613749f4e5db3d00c394f6"
    );
    expect(parsedVancity[0].metadata.vancityApiEnriched).toBe(true);
  });

  it("deduplicates Amazon recent drops against daily drops by ASIN, keeping overlapping deals only in daily", () => {
    const mkDeal = (overrides: Partial<AmazonDeal>): AmazonDeal => ({
      id: "amz_recent_1",
      feed_key: "recent",
      guid: "g1",
      asin: "B09XS7JWHH",
      title: "Sony WH-1000XM5 Wireless Headphones",
      price_summary: "現價 $298.00",
      discount_pct: 40,
      current_price: "$298.00",
      original_price: "$499.99",
      deal_badge: null,
      camel_url: "https://ca.camelcamelcamel.com/product/B09XS7JWHH",
      amazon_url: "https://www.amazon.ca/dp/B09XS7JWHH",
      pub_date: "2026-12-21T16:00:00.000Z",
      pub_date_vancouver: "2026-12-21",
      fetched_date: "2026-12-21",
      fetched_at: "2026-12-21T16:05:00.000Z",
      status: "new",
      is_deleted: 0,
      ...overrides,
    });

    const dailyInput = [
      mkDeal({ id: "amz_daily_sony", feed_key: "daily", asin: "B09XS7JWHH" }),
      mkDeal({
        id: "amz_daily_url_asin",
        feed_key: "daily",
        asin: null,
        title: "Instant Pot Duo 7-in-1",
        camel_url: "https://ca.camelcamelcamel.com/product/B00FLYWNYQ",
        amazon_url: null,
      }),
      // Duplicate inside daily itself should collapse
      mkDeal({ id: "amz_daily_sony_dup", feed_key: "daily", asin: "b09xs7jwhh" }),
    ];

    const recentInput = [
      // Exact ASIN match with daily (different case) -> must be removed from recent
      mkDeal({ id: "amz_recent_sony", feed_key: "recent", asin: "b09xs7jwhh" }),
      // ASIN match against daily item whose ASIN came from camel_url -> must be removed from recent
      mkDeal({
        id: "amz_recent_pot",
        feed_key: "recent",
        asin: "B00FLYWNYQ",
        title: "Instant Pot Duo 7-in-1",
        camel_url: "https://ca.camelcamelcamel.com/product/B00FLYWNYQ",
        amazon_url: "https://www.amazon.ca/dp/B00FLYWNYQ",
      }),
      // Unique recent item -> must stay in recent
      mkDeal({
        id: "amz_recent_anker",
        feed_key: "recent",
        asin: "B07QXV6N1B",
        title: "Anker PowerCore 10000",
        camel_url: "https://ca.camelcamelcamel.com/product/B07QXV6N1B",
        amazon_url: "https://www.amazon.ca/dp/B07QXV6N1B",
      }),
    ];

    const { recent, daily } = deduplicateRecentAgainstDaily(recentInput, dailyInput);
    expect(daily.map((d) => d.id)).toEqual(["amz_daily_sony", "amz_daily_url_asin"]);
    expect(recent.map((d) => d.id)).toEqual(["amz_recent_anker"]);
  });

  it("parses approval automation settings, filters event sources out of Feed whitelist, and enforces daily/batch caps", () => {
    // 1. Defaults are safely disabled with daily limit 15
    const defaults = parseSettingsRows([], {});
    expect(defaults.approval_auto_enabled).toBe(false);
    expect(defaults.approval_source_ids).toEqual([]);
    expect(defaults.approval_daily_limit).toBe(50);
    expect(defaults.approval_include_source_url).toBe(false);

    // 2. Custom settings parse & clamp cleanly
    const custom = parseSettingsRows(
      [
        { key: "approval_auto_enabled", value: "true" },
        {
          key: "approval_source_ids",
          value: JSON.stringify(["src_cfia_recalls", "src_globalnews_bc", "src_cfia_recalls"]),
        },
        { key: "approval_daily_limit", value: "999" },
        { key: "approval_include_source_url", value: "true" },
        { key: "approval_topic_tag", value: "溫哥華溫哥華溫哥華" },
        { key: "approval_custom_instruction", value: "  優先寫重點數據  " },
      ],
      {}
    );
    expect(custom.approval_auto_enabled).toBe(true);
    expect(custom.approval_source_ids).toEqual(["src_cfia_recalls", "src_globalnews_bc"]);
    expect(custom.approval_daily_limit).toBe(50);
    expect(custom.approval_include_source_url).toBe(true);
    expect(custom.approval_topic_tag).toBe("溫哥華溫哥華溫哥華");
    expect(custom.approval_custom_instruction).toBe("優先寫重點數據");

    // 3. Batch planner strips EVENT_SOURCE_IDS and caps by remaining daily quota and per-run maxBatch
    const plan = resolveApprovalBatchPlan({
      sourceIds: [
        "src_cfia_recalls",
        "src_destination_vancouver",
        "src_vancity_events",
        "src_globalnews_bc",
      ],
      dailyLimit: 10,
      todayGeneratedCount: 9,
      maxBatch: 2,
    });
    expect(plan.eligibleSourceIds).toEqual(["src_cfia_recalls", "src_globalnews_bc"]);
    expect(plan.remainingDaily).toBe(1);
    expect(plan.batchSize).toBe(1);

    const exhausted = resolveApprovalBatchPlan({
      sourceIds: ["src_cfia_recalls"],
      dailyLimit: 10,
      todayGeneratedCount: 10,
      maxBatch: 2,
    });
    expect(exhausted.remainingDaily).toBe(0);
    expect(exhausted.batchSize).toBe(0);

    // 4. Channel inference matches source categories accurately
    const channels = [
      { id: "ch_life", name: "生活台", slug: "lifestyle" },
      { id: "ch_news", name: "時事台", slug: "news" },
      { id: "ch_food", name: "飲食台", slug: "food" },
      { id: "ch_shop", name: "購物台", slug: "shopping" },
      { id: "ch_weather", name: "氣象台", slug: "weather" },
      { id: "ch_travel", name: "旅遊台", slug: "travel" },
      { id: "ch_traffic", name: "交通台", slug: "traffic" },
    ] as Channel[];
    expect(inferChannelForSourceCategory("時事", channels)?.id).toBe("ch_news");
    expect(inferChannelForSourceCategory("餐飲", channels)?.id).toBe("ch_food");
    expect(inferChannelForSourceCategory("購物", channels)?.id).toBe("ch_shop");
    expect(inferChannelForSourceCategory("氣象", channels)?.id).toBe("ch_weather");
    expect(inferChannelForSourceCategory("旅遊", channels)?.id).toBe("ch_travel");
    expect(inferChannelForSourceCategory("交通", channels)?.id).toBe("ch_traffic");
  });

  it("parses Environment Canada GeoMet weather alerts, merges multi-zone Metro Vancouver alerts, and preserves #eccc- dedupe fragments", async () => {
    const now = new Date("2026-12-22T18:00:00Z"); // 2026-12-22 10:00 PST
    const geoJson = JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          id: "alert-central-1",
          properties: {
            alert_code: "WW",
            alert_type: "warning",
            alert_name_en: "Wind Warning",
            alert_short_name_en: "Wind Warning",
            status_en: "in effect",
            risk_colour_en: "Yellow",
            impact_en: "Moderate",
            feature_name_en: "Metro Vancouver - central including Vancouver and Burnaby",
            publication_datetime: "2026-12-22T16:00:00Z",
            expiration_datetime: "2026-12-23T06:00:00Z",
            event_end_datetime: "2026-12-23T04:00:00Z",
            alert_text_en: "Strong winds gusting up to 90 km/h are expected across Metro Vancouver.",
          },
        },
        {
          id: "alert-northshore-2",
          properties: {
            alert_code: "WW",
            alert_type: "warning",
            alert_name_en: "Wind Warning",
            alert_short_name_en: "Wind Warning",
            status_en: "in effect",
            risk_colour_en: "Yellow",
            impact_en: "Moderate",
            feature_name_en: "Metro Vancouver - North Shore including West Vancouver and North Vancouver",
            publication_datetime: "2026-12-22T16:00:00Z",
            expiration_datetime: "2026-12-23T06:00:00Z",
            event_end_datetime: "2026-12-23T04:00:00Z",
            alert_text_en: "Strong winds gusting up to 90 km/h are expected across Metro Vancouver.",
          },
        },
        {
          id: "alert-ongoing-yesterday",
          properties: {
            alert_code: "RF",
            alert_type: "warning",
            alert_name_en: "Rainfall Warning",
            alert_short_name_en: "Rainfall Warning",
            status_en: "in effect",
            risk_colour_en: "Orange",
            feature_name_en: "Metro Vancouver - northeast including Coquitlam and Maple Ridge",
            publication_datetime: "2026-12-22T05:00:00Z", // 21:00 PST previous day
            expiration_datetime: "2026-12-22T23:00:00Z", // still active!
            alert_text_en: "Heavy rain of 50 to 70 mm expected.",
          },
        },
        {
          id: "alert-ended",
          properties: {
            alert_code: "SN",
            alert_type: "warning",
            alert_name_en: "Snowfall Warning",
            status_en: "ended",
            feature_name_en: "Metro Vancouver",
            publication_datetime: "2026-12-22T12:00:00Z",
            expiration_datetime: "2026-12-23T00:00:00Z",
          },
        },
        {
          id: "alert-expired",
          properties: {
            alert_code: "SW",
            alert_type: "statement",
            alert_name_en: "Special Weather Statement",
            status_en: "in effect",
            feature_name_en: "Metro Vancouver",
            publication_datetime: "2026-12-21T12:00:00Z",
            expiration_datetime: "2026-12-22T10:00:00Z", // expired before now
          },
        },
      ],
    });

    const items = parseEcccWeatherAlertsJson(geoJson, 10, now);
    expect(items).toHaveLength(2);

    // Merged Wind Warning across 2 sub-zones
    expect(items[0].title).toBe("[Wind Warning] Metro Vancouver（2 個區域）");
    expect(items[0].priceText).toBe("黃色氣象警報");
    expect(items[0].summary).toContain("Metro Vancouver - central");
    expect(items[0].summary).toContain("Metro Vancouver - North Shore");
    expect(items[0].summary).toContain("90 km/h");
    expect(items[0].externalId).toBe("eccc:ww-20261222T160000000Z");

    // Ongoing Rainfall Warning published yesterday evening is clamped to now so it isn't dropped
    expect(items[1].title).toContain("[Rainfall Warning]");
    expect(items[1].priceText).toBe("橙色中高度警報");
    expect(items[1].publishedAt).toBe(now.toISOString());

    // Synthetic #eccc- fragments remain distinct in canonical URL & dedupe hashes
    const k1 = await computeDedupeKeys(items[0].url, items[0].title, items[0].externalId);
    const k2 = await computeDedupeKeys(items[1].url, items[1].title, items[1].externalId);
    expect(k1.canonicalUrl).toContain("#eccc-");
    expect(k2.canonicalUrl).toContain("#eccc-");
    expect(k1.dedupeHash).not.toBe(k2.dedupeHash);
  });

  it("stays safely within Cloudflare Workers + D1 Free Tier quota with all 22 active sources", () => {
    const sources22 = [
      // 2 × 10-min
      { type: "html" as const, frequency_minutes: 10 as const, enabled: 1 },
      { type: "html" as const, frequency_minutes: 10 as const, enabled: 1 },
      // 12 × 60-min (includes ECCC, Noms Magazine; CocoWest & iPhone in Canada removed)
      ...Array.from({ length: 12 }, () => ({
        type: "rss" as const,
        frequency_minutes: 60 as const,
        enabled: 1,
      })),
      // 3 × 360-min (includes Prince of Travel, Health Canada consumer recalls)
      ...Array.from({ length: 3 }, () => ({
        type: "rss" as const,
        frequency_minutes: 360 as const,
        enabled: 1,
      })),
      // 1 × 720-min
      { type: "rss" as const, frequency_minutes: 720 as const, enabled: 1 },
      // 4 × 1440-min (events)
      ...Array.from({ length: 4 }, () => ({
        type: "html" as const,
        frequency_minutes: 1440 as const,
        enabled: 1,
      })),
    ];
    const quota = estimateFreeTierQuota(sources22, { maxSourcesPerCron: 6 });
    expect(quota.status).toBe("safe");
    expect(quota.peakSubrequestsPerCron).toBeLessThanOrEqual(20);
    expect(quota.dailyD1WritesEst).toBeLessThan(10_000);
    expect(quota.dailyWorkerRequestsEst).toBeLessThan(1_000);
  });
});

describe("Thread chain & first-reply link helpers", () => {
  it("formats first-reply link text with default emoji or custom Amazon Paid link prefix", () => {
    expect(buildFirstReplyLinkText("https://dailyhive.com/vancouver/test")).toBe(
      "🔗 https://dailyhive.com/vancouver/test"
    );
    expect(
      buildFirstReplyLinkText("https://amzn.to/4abc123", "Paid link: ")
    ).toBe("Paid link: https://amzn.to/4abc123");
    expect(buildFirstReplyLinkText("   ")).toBe("");
  });

  it("builds sequential thread reply payloads with max-5 custom cap and optional link reply", () => {
    const onlyLink = buildThreadReplyPayloads({
      threadReplies: [],
      linkInFirstReply: true,
      sourceUrl: "https://vancouver.citynews.ca/2026/12/22/skytrain/",
    });
    expect(onlyLink).toHaveLength(1);
    expect(onlyLink[0]).toEqual({
      text: "🔗 https://vancouver.citynews.ca/2026/12/22/skytrain/",
      linkAttachment: "https://vancouver.citynews.ca/2026/12/22/skytrain/",
      isLinkReply: true,
    });

    const combined = buildThreadReplyPayloads({
      threadReplies: ["  續篇一  ", "", "續篇二 https://example.com/a", "3", "4", "5", "6-ignored"],
      linkInFirstReply: true,
      sourceUrl: "https://amzn.to/xyz",
      sourceUrlPrefix: "Paid link: ",
    });
    // 5 custom replies (capped from 6 non-empty) + 1 link reply at the end
    expect(combined).toHaveLength(6);
    expect(combined[0]).toEqual({
      text: "續篇一",
      linkAttachment: null,
      isLinkReply: false,
    });
    expect(combined[1]).toEqual({
      text: "續篇二 https://example.com/a",
      linkAttachment: "https://example.com/a",
      isLinkReply: false,
    });
    expect(combined[4]?.text).toBe("5");
    expect(combined[5]).toEqual({
      text: "Paid link: https://amzn.to/xyz",
      linkAttachment: "https://amzn.to/xyz",
      isLinkReply: true,
    });
  });

  it("parses approval_link_in_first_reply setting with safe false default", () => {
    const emptyEnv = {} as Parameters<typeof parseSettingsRows>[1];
    expect(parseSettingsRows([], emptyEnv).approval_link_in_first_reply).toBe(false);
    expect(
      parseSettingsRows([{ key: "approval_link_in_first_reply", value: "true" }], emptyEnv)
        .approval_link_in_first_reply
    ).toBe(true);
    expect(
      parseSettingsRows([{ key: "approval_link_in_first_reply", value: "false" }], emptyEnv)
        .approval_link_in_first_reply
    ).toBe(false);
  });

  it("builds print-ready Traditional Chinese PDF HTML with XSS escaping and optional fields", () => {
    const samplePost: Post = {
      id: "th_101",
      feed_item_id: null,
      channel_id: "ch_news",
      channel_name: "時事台",
      channel_color: "#2563eb",
      style_id: null,
      content: "【時事台】溫哥華測試 <script>alert(1)</script> 內容",
      media_type: "IMAGE",
      image_url: "https://example.com/photo.jpg",
      topic_tag: "溫哥華生活",
      source_url: null,
      status: "published",
      threads_container_id: null,
      threads_post_id: "101",
      threads_permalink: "https://www.threads.com/@yvr_journal.ca/post/ABC123",
      error_message: null,
      views: 1234,
      likes: 56,
      replies: 7,
      reposts: 3,
      quotes: 1,
      shares: 0,
      published_at: "2026-12-22T18:00:00.000Z",
      metrics_synced_at: null,
      created_at: "2026-12-22T18:00:00.000Z",
      updated_at: "2026-12-22T18:00:00.000Z",
    };

    const html = buildPostsPdfDocumentHtml({
      username: "yvr_journal.ca",
      posts: [samplePost],
      scope: "filtered",
      sort: "views",
      filterSummary: ["分台：時事台", "日期：2026-12-01 至 2026-12-22"],
      totalViews: 1234,
      totalLikes: 56,
      totalEngagement: 67,
      includeMetrics: true,
      includePermalink: true,
      includeImages: false,
    });

    expect(html).toContain("@yvr_journal.ca Threads 帖文彙整");
    expect(html).toContain("分台：時事台");
    expect(html).toContain("瀏覽量高至低");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("https://www.threads.com/@yvr_journal.ca/post/ABC123");
    expect(html).toContain("1,234");
    expect(html).not.toContain("https://example.com/photo.jpg");

    const htmlWithImg = buildPostsPdfDocumentHtml({
      username: "@yvr_journal.ca",
      posts: [samplePost],
      scope: "all",
      sort: "oldest",
      filterSummary: [],
      totalViews: 1234,
      totalLikes: 56,
      totalEngagement: 67,
      includeMetrics: false,
      includePermalink: false,
      includeImages: true,
    });
    expect(htmlWithImg).toContain("全部已發佈帖文");
    expect(htmlWithImg).toContain("最舊發佈（由舊到新）");
    expect(htmlWithImg).toContain("https://example.com/photo.jpg");
    expect(htmlWithImg).not.toContain("https://www.threads.com/@yvr_journal.ca/post/ABC123");
  });

  it("preserves deleted/published event tombstones until event end date passes while purging regular archived feed items after 1 day", async () => {
    const captured: Array<{ sql: string; binds: unknown[] }> = [];
    const fakeDb = {
      prepare(sql: string) {
        return {
          bind(...binds: unknown[]) {
            return { sql, binds };
          },
        };
      },
      async batch(stmts: Array<{ sql: string; binds: unknown[] }>) {
        captured.push(...stmts);
        return stmts.map(() => ({ meta: { changes: 0 } }));
      },
    } as unknown as D1Database;

    const now = new Date("2026-12-23T12:00:00.000Z");
    await pruneExpiredFeedItems(fakeDb, 1, now);

    const tombStmt = captured.find((s) => s.sql.includes("is_deleted = 1 OR status = 'published'"));
    expect(tombStmt).toBeDefined();
    expect(tombStmt!.sql).toContain("is_event = 0 AND COALESCE(deleted_at, fetched_at) < ?");
    expect(tombStmt!.sql).toContain("is_event = 1");
    expect(tombStmt!.sql).toContain("COALESCE(NULLIF(event_end_date, ''), event_start_date) < ?");
    const expectedCutoff = getVancouverRetentionCutoffIso(1, now);
    expect(tombStmt!.binds).toEqual([expectedCutoff, "2026-12-23", expectedCutoff]);
  });

  it("keeps published/deleted upcoming Flipp flyer tombstones until valid_to expires so they never reappear the next day", async () => {
    const deleteQueries: Array<{ sql: string; binds: unknown[] }> = [];
    const fakeDb = {
      prepare(sql: string) {
        return {
          bind(...binds: unknown[]) {
            return {
              sql,
              binds,
              async first() {
                return { value: "1" };
              },
              async all() {
                // Simulate upcoming flyer published yesterday still existing in D1
                return { results: [{ flipp_id: "990011" }] };
              },
              async run() {
                if (sql.includes("DELETE FROM flipp_flyers")) {
                  deleteQueries.push({ sql, binds });
                }
                return { meta: { changes: 0 } };
              },
            };
          },
        };
      },
      async batch(stmts: Array<{ sql: string; binds: unknown[] }>) {
        return stmts.map(() => ({ meta: { changes: 0 } }));
      },
    } as unknown as D1Database;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          flyers: [
            {
              id: 990011,
              merchant: "T&T Supermarket",
              name: "Weekly Specials",
              valid_from: "2026-12-23T00:00:00-08:00",
              valid_to: "2026-12-29T23:59:59-08:00",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    try {
      const res = await syncFlippFlyers(fakeDb, {
        now: new Date("2026-12-23T17:00:00.000Z"),
        manual: false,
      });
      // Previously published upcoming flyer (now valid_from === today) must be skipped, not re-inserted
      expect(res.insertedCount).toBe(0);
      expect(res.skippedExisting).toBe(1);
      // Cleanup DELETE must ONLY target valid_to < todayDate, never deleted_at < 1 day
      expect(deleteQueries).toHaveLength(1);
      expect(deleteQueries[0].sql).toContain("valid_to < ?");
      expect(deleteQueries[0].sql).not.toContain("deleted_at");
      expect(deleteQueries[0].binds).toEqual(["2026-12-23"]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("parses Amazon Creators API ASINs, URLs, keywords, and normalizes offersV2 items", () => {
    expect(extractAmazonAsinFromInput("b09b2sbhqk")).toBe("B09B2SBHQK");
    expect(
      extractAmazonAsinFromInput("https://www.amazon.ca/Sony-Headphones/dp/B09XS7JWHH?th=1")
    ).toBe("B09XS7JWHH");
    expect(
      extractAmazonAsinFromInput("https://ca.camelcamelcamel.com/product/B0C1234567")
    ).toBe("B0C1234567");
    expect(extractAmazonAsinsFromInput("B09B2SBHQK, B09XS7JWHH")).toEqual([
      "B09B2SBHQK",
      "B09XS7JWHH",
    ]);
    // 10-letter English word with no digits must NOT be treated as an ASIN
    expect(extractAmazonAsinFromInput("headphones")).toBeNull();

    const getReq = buildCreatorsCatalogRequest({
      partnerTag: "yvrjournal-20",
      query: "https://www.amazon.ca/dp/B09XS7JWHH",
    });
    expect(getReq.operation).toBe("getItems");
    expect(getReq.url).toBe("https://creatorsapi.amazon/catalog/v1/getItems");
    expect(getReq.body.itemIds).toEqual(["B09XS7JWHH"]);
    expect(getReq.body.marketplace).toBe(AMAZON_CA_MARKETPLACE);
    expect(getReq.body.partnerTag).toBe("yvrjournal-20");

    const searchReq = buildCreatorsCatalogRequest({
      partnerTag: "yvrjournal-20",
      query: "headphones",
      itemCount: 3,
    });
    expect(searchReq.operation).toBe("searchItems");
    expect(searchReq.url).toBe("https://creatorsapi.amazon/catalog/v1/searchItems");
    expect(searchReq.body.keywords).toBe("headphones");
    expect(searchReq.body.itemCount).toBe(3);

    const summary = normalizeCreatorsItemSummary({
      asin: "B09XS7JWHH",
      parentASIN: "B09PARENT1",
      detailPageURL: "https://www.amazon.ca/dp/B09XS7JWHH?tag=yvrjournal-20",
      images: {
        primary: {
          large: { url: "https://m.media-amazon.com/images/I/test.jpg" },
        },
      },
      itemInfo: {
        title: { displayValue: "Sony WH-1000XM5 Wireless Headphones" },
        byLineInfo: { brand: { displayValue: "Sony" } },
        features: { displayValues: ["30-hour battery", "Industry-leading ANC"] },
      },
      offersV2: {
        listings: [
          {
            isBuyBoxWinner: true,
            availability: { message: "In Stock", type: "IN_STOCK" },
            dealDetails: { badge: "Limited time deal" },
            merchantInfo: { name: "Amazon.ca" },
            price: {
              money: { amount: 348.0, currency: "CAD", displayAmount: "$348.00" },
              savingBasis: { money: { amount: 499.99, currency: "CAD", displayAmount: "$499.99" } },
              savings: {
                money: { amount: 151.99, currency: "CAD", displayAmount: "$151.99" },
                percentage: 30,
              },
            },
          },
        ],
      },
    });
    expect(summary).toMatchObject({
      asin: "B09XS7JWHH",
      parentAsin: "B09PARENT1",
      title: "Sony WH-1000XM5 Wireless Headphones",
      brand: "Sony",
      priceDisplay: "$348.00",
      priceAmount: 348,
      currency: "CAD",
      savingBasisDisplay: "$499.99",
      savingsPercent: 30,
      dealBadge: "Limited time deal",
      availability: "In Stock",
      merchantName: "Amazon.ca",
      isBuyBoxWinner: true,
    });
  });

  it("tests Amazon Creators API with v3.1 LwA auth and falls back to v2.1 Cognito on invalid_client", async () => {
    clearAmazonCreatorsTokenCache();

    // Missing secrets fails fast without calling fetch
    const missingRes = await testAmazonCreatorsConnection({} as unknown as Parameters<typeof testAmazonCreatorsConnection>[0]);
    expect(missingRes.ok).toBe(false);
    expect(missingRes.error).toContain("AMAZON_CREDENTIAL_ID");
    expect(missingRes.error).toContain("AMAZON_CREDENTIAL_SECRET");
    expect(missingRes.error).toContain("AMAZON_PARTNER_TAG");

    // v3.1 LwA happy path (GetItems)
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "lwa-token-123",
            token_type: "bearer",
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            itemsResult: {
              items: [
                {
                  asin: "B09XS7JWHH",
                  detailPageURL: "https://www.amazon.ca/dp/B09XS7JWHH?tag=yvr-20",
                  itemInfo: { title: { displayValue: "Sony WH-1000XM5" } },
                  offersV2: {
                    listings: [
                      {
                        isBuyBoxWinner: true,
                        price: { money: { amount: 348, currency: "CAD", displayAmount: "$348.00" } },
                      },
                    ],
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    try {
      const env = {
        AMAZON_CREDENTIAL_ID: "amzn1.application-oa2-client.test",
        AMAZON_CREDENTIAL_SECRET: "secret-value",
        AMAZON_PARTNER_TAG: "yvr-20",
      } as unknown as Parameters<typeof testAmazonCreatorsConnection>[0];

      const res = await testAmazonCreatorsConnection(env, { query: "B09XS7JWHH" });
      expect(res.ok).toBe(true);
      expect(res.authVersion).toBe("3.1");
      expect(res.operation).toBe("getItems");
      expect(res.itemCount).toBe(1);
      expect(res.items[0].priceDisplay).toBe("$348.00");

      expect(fetchSpy.mock.calls[0][0]).toBe(CREATORS_LWA_TOKEN_URL_NA);
      const catalogInit = fetchSpy.mock.calls[1][1] as RequestInit;
      const catalogHeaders = catalogInit.headers as Record<string, string>;
      expect(catalogHeaders.Authorization).toBe("Bearer lwa-token-123");
      expect(catalogHeaders["x-marketplace"]).toBe("www.amazon.ca");
    } finally {
      fetchSpy.mockRestore();
      clearAmazonCreatorsTokenCache();
    }

    // v2.1 Cognito fallback when v3.1 rejects client_id
    const fallbackSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "invalid_client" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "cognito-token-456",
            token_type: "Bearer",
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            searchResult: {
              totalResultCount: 42,
              items: [
                {
                  asin: "B08N5WRWNW",
                  itemInfo: { title: { displayValue: "Echo Dot" } },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    try {
      const env = {
        AMAZON_CREDENTIAL_ID: "legacy-cognito-id",
        AMAZON_CREDENTIAL_SECRET: "legacy-secret",
        AMAZON_PARTNER_TAG: "yvr-20",
      } as unknown as Parameters<typeof testAmazonCreatorsConnection>[0];

      const res = await testAmazonCreatorsConnection(env, { query: "Echo Dot" });
      expect(res.ok).toBe(true);
      expect(res.authVersion).toBe("2.1");
      expect(res.operation).toBe("searchItems");
      expect(res.totalResultCount).toBe(42);
      expect(res.itemCount).toBe(1);

      expect(fallbackSpy.mock.calls[1][0]).toBe(CREATORS_COGNITO_TOKEN_URL_NA);
      const catalogInit = fallbackSpy.mock.calls[2][1] as RequestInit;
      const catalogHeaders = catalogInit.headers as Record<string, string>;
      expect(catalogHeaders.Authorization).toBe("Bearer cognito-token-456, Version 2.1");
    } finally {
      fallbackSpy.mockRestore();
      clearAmazonCreatorsTokenCache();
    }
  });

  it("classifies Creators API failures, computes runtime states, and auto-degrades cleanly on AssociateNotEligible", async () => {
    clearAmazonCreatorsTokenCache();

    // Error classification & cooldown windows
    expect(classifyAmazonCreatorsFailure(403, "AssociateNotEligible")).toEqual({
      reason: "ineligible",
      cooldownMs: 24 * 60 * 60 * 1000,
    });
    expect(classifyAmazonCreatorsFailure(429, "TooManyRequests")).toEqual({
      reason: "rate_limit",
      cooldownMs: 15 * 60 * 1000,
    });
    expect(classifyAmazonCreatorsFailure(503, "ServiceUnavailable")).toEqual({
      reason: "error",
      cooldownMs: 5 * 60 * 1000,
    });

    // Runtime state transitions
    const fullEnv = {
      AMAZON_CREDENTIAL_ID: "cid",
      AMAZON_CREDENTIAL_SECRET: "csec",
      AMAZON_PARTNER_TAG: "yvr-20",
    };
    const nowMs = Date.parse("2026-12-23T15:00:00.000Z");
    expect(
      computeAmazonCreatorsRuntimeState(
        {},
        { enabled: true, cooldownUntil: null, cooldownReason: null, lastError: null, lastSuccessAt: null },
        nowMs
      ).status
    ).toBe("unconfigured");
    expect(
      computeAmazonCreatorsRuntimeState(
        fullEnv,
        { enabled: false, cooldownUntil: null, cooldownReason: null, lastError: null, lastSuccessAt: null },
        nowMs
      ).status
    ).toBe("disabled");
    expect(
      computeAmazonCreatorsRuntimeState(
        fullEnv,
        {
          enabled: true,
          cooldownUntil: "2026-12-24T15:00:00.000Z",
          cooldownReason: "ineligible",
          lastError: "HTTP 403 — AssociateNotEligible",
          lastSuccessAt: null,
        },
        nowMs
      ).status
    ).toBe("cooldown");
    expect(
      computeAmazonCreatorsRuntimeState(
        fullEnv,
        {
          enabled: true,
          cooldownUntil: "2026-12-23T14:00:00.000Z", // expired
          cooldownReason: "ineligible",
          lastError: "old",
          lastSuccessAt: null,
        },
        nowMs
      ).status
    ).toBe("active");

    // Stock & formatting helpers
    const sampleItem = {
      asin: "B09XS7JWHH",
      parentAsin: null,
      title: "Sony WH-1000XM5",
      brand: "Sony",
      detailPageUrl: "https://www.amazon.ca/dp/B09XS7JWHH?tag=yvr-20",
      imageUrl: "https://m.media-amazon.com/images/I/test.jpg",
      priceDisplay: "$348.00",
      priceAmount: 348,
      currency: "CAD",
      savingBasisDisplay: "$499.99",
      savingsAmountDisplay: "$151.99",
      savingsPercent: 30,
      availability: "In Stock",
      dealBadge: "Limited time deal",
      merchantName: "Amazon.ca",
      isBuyBoxWinner: true,
      features: ["30-hour battery", "Active Noise Cancelling"],
    };
    expect(isCreatorsItemOutOfStock(sampleItem)).toBe(false);
    expect(isCreatorsItemOutOfStock({ ...sampleItem, availability: "Currently unavailable" })).toBe(true);
    expect(buildCreatorsPriceSummary(sampleItem)).toContain("現價 $348.00");
    expect(buildCreatorsPriceSummary(sampleItem)).toContain("原價 $499.99");
    expect(buildCreatorsPriceSummary(sampleItem)).toContain("減 30%");
    const productInfo = buildCreatorsProductInfoText(sampleItem);
    expect(productInfo).toContain("品牌：Sony");
    expect(productInfo).toContain("- 30-hour battery");

    // End-to-end circuit breaker: 403 AssociateNotEligible puts system in 24h cooldown
    // and subsequent search/lookup immediately short-circuit without calling fetch again!
    const settingsStore = new Map<string, string>([["amazon_creators_enabled", "true"]]);
    const fakeDb = {
      prepare(sql: string) {
        return {
          bind(...binds: unknown[]) {
            return {
              sql,
              binds,
              async all() {
                if (sql.includes("FROM system_settings")) {
                  return {
                    results: Array.from(settingsStore.entries()).map(([key, value]) => ({
                      key,
                      value,
                    })),
                  };
                }
                return { results: [] };
              },
              async run() {
                if (sql.includes("INSERT INTO system_settings") && binds.length >= 2) {
                  settingsStore.set(String(binds[0]), String(binds[1]));
                }
                return { meta: { changes: 1 } };
              },
            };
          },
          async all() {
            if (sql.includes("FROM system_settings")) {
              return {
                results: Array.from(settingsStore.entries()).map(([key, value]) => ({
                  key,
                  value,
                })),
              };
            }
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ sql: string; binds?: unknown[] }>) {
        for (const s of stmts) {
          if (s.sql.includes("INSERT INTO system_settings") && s.binds && s.binds.length >= 2) {
            settingsStore.set(String(s.binds[0]), String(s.binds[1]));
          }
        }
        return stmts.map(() => ({ meta: { changes: 1 } }));
      },
    } as unknown as D1Database;

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "tok-1", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            errors: [
              {
                code: "AssociateNotEligible",
                message: "Your account does not meet the qualifying sales requirement.",
              },
            ],
          }),
          { status: 403, headers: { "Content-Type": "application/json" } }
        )
      );

    try {
      const env = fullEnv as unknown as Parameters<typeof lookupAmazonCreatorsItem>[0];
      const now = new Date("2026-12-23T15:00:00.000Z");

      // First call fails with 403 AssociateNotEligible -> degrades & sets 24h cooldown
      const first = await lookupAmazonCreatorsItem(env, fakeDb, "B09XS7JWHH", { now });
      expect(first.ok).toBe(false);
      expect(first.degraded).toBe(true);
      expect(first.creatorsState.status).toBe("cooldown");
      expect(first.creatorsState.cooldownReason).toBe("ineligible");
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      // Second call (searchItems) immediately returns degraded without making ANY network call
      const second = await searchAmazonCreatorsItems(env, fakeDb, {
        keywords: "headphones",
        now: new Date("2026-12-23T16:00:00.000Z"),
      });
      expect(second.ok).toBe(false);
      expect(second.degraded).toBe(true);
      expect(second.creatorsState.status).toBe("cooldown");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
      clearAmazonCreatorsTokenCache();
    }
  });

  it("parses DriveBC Open511 Lower Mainland events with active/cutoff filtering and structured summary", () => {
    const payload = JSON.stringify({
      events: [
        {
          id: "drivebc.ca/DBC-8001",
          status: "ACTIVE",
          event_type: "INCIDENT",
          severity: "MAJOR",
          updated: "2026-12-25T16:30:00-08:00",
          description: "Vehicle incident on Highway 1 eastbound near Brunette Ave. Left lane blocked.",
          roads: [
            {
              name: "Highway 1",
              from: "Brunette Ave",
              to: "Port Mann Bridge",
              direction: "E",
              state: "SOME_LANES_CLOSED",
            },
          ],
          areas: [{ name: "Lower Mainland District" }],
        },
        {
          id: "drivebc.ca/DBC-8002",
          status: "ARCHIVED",
          event_type: "CONSTRUCTION",
          severity: "MINOR",
          updated: "2026-12-25T17:00:00-08:00",
          description: "Cleared road work should be skipped.",
        },
        {
          id: "drivebc.ca/DBC-8003",
          status: "ACTIVE",
          event_type: "ROAD_CONDITION",
          severity: "MINOR",
          updated: "2026-12-23T10:00:00-08:00",
          description: "Stale event older than retention cutoff should be skipped.",
        },
      ],
    });

    const items = parseDriveBcEventsJson(payload, 10, "2026-12-25T08:00:00.000Z");
    expect(items).toHaveLength(1);
    expect(items[0].externalId).toBe("drivebc:DBC-8001");
    expect(items[0].title).toContain("[Highway 1]");
    expect(items[0].priceText).toBe("重大路況");
    expect(items[0].url).toBe("https://www.drivebc.ca/#drivebc-DBC-8001");
    expect(items[0].summary).toContain("交通事故");
    expect(items[0].summary).toContain("Highway 1");
    expect(items[0].metadata?.articleText).toContain("Left lane blocked");
  });

  it("selects locally deleted Threads posts cleanly for both full and partial scans", () => {
    const localPosts = [
      { id: "p1", threads_post_id: "t1", published_at: "2026-12-25T10:00:00.000Z", created_at: "2026-12-25T10:00:00.000Z" },
      { id: "p2", threads_post_id: "t2", published_at: "2026-12-24T10:00:00.000Z", created_at: "2026-12-24T10:00:00.000Z" },
      { id: "p3", threads_post_id: "t3", published_at: "2026-12-20T10:00:00.000Z", created_at: "2026-12-20T10:00:00.000Z" },
    ];
    const liveIds = new Set(["t1"]);

    // Full scan deletes every post absent from live Threads account
    expect(
      selectDeletedLocalPostIds({
        localPosts,
        liveIds,
        reachedEnd: true,
        oldestSyncedTimestampIso: "2026-12-23T00:00:00.000Z",
      })
    ).toEqual(["p2", "p3"]);

    // Partial scan deletes only posts inside scanned window [oldestSyncedTimestampIso, now]
    expect(
      selectDeletedLocalPostIds({
        localPosts,
        liveIds,
        reachedEnd: false,
        oldestSyncedTimestampIso: "2026-12-23T00:00:00.000Z",
      })
    ).toEqual(["p2"]);
  });

  it("retains Amazon deal tombstones for 7 days, extracts Creators deal metadata, and builds structured Amazon prompts with lowest-price days & promo checkboxes", async () => {
    expect(getAmazonTombstoneCutoffDate(new Date("2026-12-25T18:00:00.000Z"))).toBe("2026-12-18");

    const normalized = normalizeCreatorsItemSummary({
      asin: "B09XS7JWHH",
      parentASIN: "B09XS7PAR1",
      detailPageURL: "https://www.amazon.ca/dp/B09XS7JWHH?tag=yvrjournal-20",
      itemInfo: {
        title: { displayValue: "Sony WH-1000XM5 Wireless Noise Cancelling Headphones" },
        byLineInfo: { brand: { displayValue: "Sony" } },
        features: { displayValues: ["30-hour battery", "Multipoint connection"] },
      },
      offersV2: {
        listings: [
          {
            isBuyBoxWinner: true,
            availability: { message: "In Stock" },
            merchantInfo: { name: "Amazon.ca" },
            dealDetails: {
              badge: "Limited time deal",
              startTime: "2026-12-25T08:00:00Z",
              endTime: "2026-12-26T07:59:59Z",
              percentClaimed: 68,
            },
            price: {
              money: { displayAmount: "$348.00", amount: 348, currency: "CAD" },
              savingBasis: {
                money: { displayAmount: "$499.99", amount: 499.99, currency: "CAD" },
              },
              savings: {
                percentage: 30,
                money: { displayAmount: "$151.99", amount: 151.99, currency: "CAD" },
              },
            },
          },
        ],
      },
    });

    expect(normalized?.dealBadge).toBe("Limited time deal");
    expect(normalized?.dealStartTime).toBe("2026-12-25T08:00:00Z");
    expect(normalized?.dealEndTime).toBe("2026-12-26T07:59:59Z");
    expect(normalized?.dealPercentClaimed).toBe(68);

    const structuredPrompt = buildAmazonUserPrompt({
      productTitle: "Sony WH-1000XM5 Wireless Noise Cancelling Headphones",
      productInfo: "- 30-hour battery\n- Multipoint connection",
      paidLink: "https://www.amazon.ca/dp/B09XS7JWHH?tag=yvrjournal-20",
      structuredFields: {
        brand: "Sony",
        currentPrice: "$348.00",
        originalPrice: "$499.99",
        savingsAmount: "$151.99",
        discountPercent: "30%",
        lowestPriceDays: "90",
        dealBadge: "Limited time deal",
        dealPercentClaimed: "68%",
        dealStartTime: "2026-12-25T08:00:00Z",
        dealEndTime: "2026-12-26T07:59:59Z",
      },
      dealOptions: {
        useCoupon: true,
        couponSavings: "$20",
        usePromoCode: true,
        promoCode: "SONY10",
        promoDiscount: "10% OFF",
        useOtherPromo: true,
        otherPromoText: "Subscribe & Save 再減 5%",
      },
    });
    expect(structuredPrompt).toContain("品牌：Sony");
    expect(structuredPrompt).toContain("現價：$348.00");
    expect(structuredPrompt).toContain("原價：$499.99");
    expect(structuredPrompt).toContain("折扣百分比：30%");
    expect(structuredPrompt).toContain("目前價格紀錄：近 90 天最低價");
    expect(structuredPrompt).toContain("活動已被搶購百分比：68%");
    expect(structuredPrompt).toContain("頁面優惠券（Coupon）：勾選商品頁面優惠券可再節省 $20");
    expect(structuredPrompt).toContain("結帳輸入優惠碼：輸入優惠碼「SONY10」可享額外優惠 10% OFF");
    expect(structuredPrompt).toContain("其他額外優惠：Subscribe & Save 再減 5%");
    expect(structuredPrompt).toContain("【商品重點介紹】");

    const customLowestPrompt = buildAmazonUserPrompt({
      productTitle: "Sony WH-1000XM5",
      productInfo: "",
      paidLink: "",
      structuredFields: { lowestPriceDays: "歷史最低價" },
    });
    expect(customLowestPrompt).toContain("目前價格紀錄：歷史最低價");

    // Keyword-less Creators API filter search tries keyword-less first, falls back on 400 without cooldown
    clearAmazonCreatorsTokenCache();
    const settingsStore = new Map<string, string>([["amazon_creators_enabled", "true"]]);
    const fakeDb = {
      prepare(sql: string) {
        return {
          bind(...binds: unknown[]) {
            return {
              sql,
              binds,
              async all() {
                if (sql.includes("FROM system_settings")) {
                  return {
                    results: Array.from(settingsStore.entries()).map(([key, value]) => ({
                      key,
                      value,
                    })),
                  };
                }
                return { results: [] };
              },
              async run() {
                if (sql.includes("INSERT INTO system_settings") && binds.length >= 2) {
                  settingsStore.set(String(binds[0]), String(binds[1]));
                }
                return { meta: { changes: 1 } };
              },
            };
          },
          async all() {
            if (sql.includes("FROM system_settings")) {
              return {
                results: Array.from(settingsStore.entries()).map(([key, value]) => ({
                  key,
                  value,
                })),
              };
            }
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ sql: string; binds?: unknown[] }>) {
        for (const s of stmts) {
          if (s.sql.includes("INSERT INTO system_settings") && s.binds && s.binds.length >= 2) {
            settingsStore.set(String(s.binds[0]), String(s.binds[1]));
          }
        }
        return stmts.map(() => ({ meta: { changes: 1 } }));
      },
    } as unknown as D1Database;

    const fullEnv = {
      AMAZON_CREDENTIAL_ID: "cred-id-1",
      AMAZON_CREDENTIAL_SECRET: "cred-secret-1",
      AMAZON_PARTNER_TAG: "yvrjournal-20",
    } as unknown as Parameters<typeof searchAmazonCreatorsItems>[0];

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "tok-kwless", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            searchResult: {
              totalResultCount: 1,
              items: [
                {
                  asin: "B09XS7JWHH",
                  itemInfo: { title: { displayValue: "Sony Headphones" } },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    try {
      const searchRes = await searchAmazonCreatorsItems(fullEnv, fakeDb, {
        searchIndex: "Electronics",
        minSavingPercent: 30,
        sortBy: "Featured",
        now: new Date("2026-12-25T16:00:00.000Z"),
      });
      expect(searchRes.ok).toBe(true);
      expect(searchRes.usedFallbackKeyword).toBe("electronics");
      expect(searchRes.items).toHaveLength(1);
      expect(searchRes.creatorsState.status).toBe("active");
      expect(fetchSpy).toHaveBeenCalledTimes(2); // 1 token + 1 searchItems (no wasted 400 round-trip)
    } finally {
      fetchSpy.mockRestore();
      clearAmazonCreatorsTokenCache();
    }
  });

  it("parses What's on Netflix /whats-new/ HTML day groups with ratings, Global Top 10, Original badges, and Vancouver release dates", () => {
    const html = `<!doctype html><html><body>
      <main id="won-main">
        <div id="wn-results" class="wn-by-day wn-loaded">
          <div class="wn-day-group">
            <h2 class="wn-day-heading">New on Netflix for Wednesday, December 23, 2026</h2>
            <div class="wn-day-summary">2 New Releases: 1 Movie and 1 Documentary</div>
            <ul class="wn-title-list">
              <li class="wn-title-card">
                <div class="wn-title-card-inner">
                  <div class="wn-poster-wrap">
                    <div class="wn-original-banner">Original</div>
                    <img src="https://www.whats-on-netflix.com/wp-content/uploads/covers-2026/cliffbooth-83529081.jpeg" alt="Cliff Booth poster" class="wn-title-poster skip-lazy" />
                    <div class="wn-type-banner">Documentary</div>
                  </div>
                  <div class="wn-title-body">
                    <div class="wn-title-row"><h3 class="wn-title-name">Cliff Booth: In Conversation <span class="wn-title-season">(2026)</span></h3></div>
                    <div class="wn-title-meta"><span>TV-MA</span><span>25 mins</span><span>English</span></div>
                    <div class="wn-title-genre">Making-of, Documentary</div>
                    <div class="wn-title-desc-short">David Fincher, Quentin Tarantino and Brad Pitt sit down for an in-depth discussion about Cliff Booth&#039;s favorite film.</div>
                    <div class="wn-title-extra"><span class="wn-extra-label">Country of Origin:</span> United States</div>
                    <div class="wn-title-extra"><span class="wn-extra-label">Cast:</span> Brad Pitt, Quentin Tarantino, David Fincher</div>
                    <div class="wn-title-actions"><a href="https://www.netflix.com/title/83529081" target="_blank" rel="noopener" class="wn-btn-netflix">Watch on Netflix</a></div>
                  </div>
                </div>
              </li>
              <li class="wn-title-card">
                <div class="wn-title-card-inner">
                  <div class="wn-poster-wrap">
                    <div class="wn-poster-img-wrap">
                      <img data-lazy-src="https://www.whats-on-netflix.com/wp-content/uploads/covers-2026/hailmary-83192182.jpeg" src="data:image/svg+xml;base64,PHN2Zy8+" alt="Hail Mary poster" class="wn-title-poster" />
                      <div class="wn-global-today wn-global-today--movie" title="#10 movie · Globally Today"><span class="wn-global-today__rank">#10 movie</span></div>
                    </div>
                    <div class="wn-type-banner">Movie</div>
                    <div class="wn-poster-ratings">
                      <span class="wn-poster-rating" title="IMDb"><img src="/imdb.png" /><span>7.6</span></span>
                      <span class="wn-poster-rating" title="Letterboxd"><img src="/lb.png" /><span>3.4</span></span>
                    </div>
                  </div>
                  <div class="wn-title-body">
                    <div class="wn-title-row"><h3 class="wn-title-name">Hail Mary <span class="wn-title-season">(2026)</span></h3></div>
                    <div class="wn-title-meta"><span>TV-MA</span><span>149 min</span><span>Malayalam</span></div>
                    <div class="wn-title-genre">Thriller, Crime</div>
                    <div class="wn-title-desc-short">A school bus driver gets pulled into a reopened cold case.</div>
                    <div class="wn-title-extra"><span class="wn-extra-label">Writer:</span> Barunka O&amp;apos;Shaughnessy</div>
                    <div class="wn-title-actions"><a href="https://www.netflix.com/title/83192182" class="wn-btn-netflix">Watch on Netflix</a></div>
                  </div>
                </div>
              </li>
              <li class="wn-title-card">
                <div class="wn-title-body">
                  <h3 class="wn-title-name">Duplicate Hail Mary</h3>
                  <a href="https://www.netflix.com/title/83192182" class="wn-btn-netflix">Watch on Netflix</a>
                </div>
              </li>
            </ul>
          </div>
          <div class="wn-day-group">
            <h2 class="wn-day-heading">New on Netflix for Tuesday, December 22, 2026</h2>
            <ul class="wn-title-list">
              <li class="wn-title-card">
                <div class="wn-poster-wrap">
                  <img src="https://www.whats-on-netflix.com/wp-content/uploads/covers-2026/amandaland-81988252.jpeg" class="wn-title-poster" />
                  <div class="wn-type-banner">TV Series</div>
                </div>
                <div class="wn-title-body">
                  <h3 class="wn-title-name">Amandaland <span class="wn-title-season">(Season 1)</span></h3>
                  <div class="wn-title-desc-short">Post her divorce, Amanda moves to South Harlesden.</div>
                  <a href="https://www.netflix.com/title/81988252" class="wn-btn-netflix">Watch on Netflix</a>
                </div>
              </li>
            </ul>
          </div>
        </div>
      </main>
    </body></html>`;

    const now = new Date("2026-12-23T20:00:00.000Z"); // 2026-12-23 12:00 PST in Vancouver
    const items = parseWhatsOnNetflixHtml(
      html,
      "https://www.whats-on-netflix.com/whats-new/",
      25,
      now
    );

    expect(items).toHaveLength(3);

    // Item 0: today's Netflix Original documentary
    expect(items[0].title).toBe("Cliff Booth: In Conversation (2026)");
    expect(items[0].url).toBe("https://www.netflix.com/title/83529081");
    expect(items[0].externalId).toBe("won-netflix:83529081:2026-12-23");
    expect(items[0].priceText).toBe("Netflix 原創 · 紀錄片");
    expect(items[0].imageUrl).toBe(
      "https://www.whats-on-netflix.com/wp-content/uploads/covers-2026/cliffbooth-83529081.jpeg"
    );
    expect(items[0].publishedAt).toBe(now.toISOString());
    expect(items[0].summary).toContain("上架日期：2026-12-23");
    expect(items[0].summary).toContain("Cliff Booth's favorite film");
    expect(items[0].metadata.parser).toBe("whats_on_netflix");
    expect(items[0].metadata.isOriginal).toBe(true);
    expect(typeof items[0].metadata.articleText).toBe("string");

    // Item 1: today's movie with lazy poster, ratings, Top 10 badge, and double-encoded apostrophe
    expect(items[1].title).toBe("Hail Mary (2026)");
    expect(items[1].priceText).toBe("電影 · IMDb 7.6");
    expect(items[1].imageUrl).toBe(
      "https://www.whats-on-netflix.com/wp-content/uploads/covers-2026/hailmary-83192182.jpeg"
    );
    expect(items[1].summary).toContain("評分：IMDb 7.6 / Letterboxd 3.4");
    expect(items[1].summary).toContain("全球榜單：#10 movie · Globally Today");
    expect(items[1].summary).toContain("Barunka O'Shaughnessy");

    // Item 2: yesterday's release falls before today's Vancouver retention cutoff
    expect(items[2].title).toBe("Amandaland (Season 1)");
    expect(items[2].externalId).toBe("won-netflix:81988252:2026-12-22");
    expect(items[2].priceText).toBe("影集");
    const todayCutoffMs = Date.parse(getVancouverRetentionCutoffIso(1, now));
    expect(Date.parse(items[0].publishedAt!)).toBeGreaterThanOrEqual(todayCutoffMs);
    expect(Date.parse(items[2].publishedAt!)).toBeLessThan(todayCutoffMs);
  });

  it("regenerates a pending approval item in place without consuming extra daily quota and returns null if missing", async () => {
    const updateCalls: Array<{ sql: string; args: unknown[] }> = [];
    const pendingRow = {
      id: "apr_regen_1",
      feed_item_id: "item_regen_1",
      source_id: "src_dailyhive_news",
      source_name: "Daily Hive Vancouver News",
      feed_title: "New SkyTrain station upgrade announced in Burnaby",
      feed_url: "https://dailyhive.com/vancouver/skytrain-upgrade",
      channel_id: "ch_news",
      content: "舊版本待審批草稿內容",
      media_type: "TEXT",
      image_url: null,
      topic_tag: "溫哥華溫哥華溫哥華",
      source_url: "https://dailyhive.com/vancouver/skytrain-upgrade",
      include_source_url: 1,
      link_in_first_reply: 1,
      status: "pending",
      generated_date: "2026-12-25",
      model: "gemini-4-hydrogen",
      past_posts_used: 0,
      article_enriched: 1,
      created_at: "2026-12-25T18:00:00.000Z",
      updated_at: "2026-12-25T18:00:00.000Z",
      resolved_at: null,
    };
    const channels = [
      { id: "ch_news", name: "時事台", slug: "news" },
      { id: "ch_traffic", name: "交通台", slug: "traffic" },
    ];
    const cachedFullArticle =
      "TransLink announced a major SkyTrain station accessibility and platform expansion project in Burnaby starting in spring 2027, adding new escalators, wider concourses, and upgraded fare gates for daily commuters.";

    const makeFakeDb = (hasPending: boolean) =>
      ({
        prepare: (sql: string) => {
          const boundArgs: unknown[] = [];
          const stmt = {
            _sql: sql,
            _args: boundArgs,
            bind: (...args: unknown[]) => {
              boundArgs.push(...args);
              return stmt;
            },
            first: async () => {
              if (sql.includes("FROM feed_items f")) {
                return {
                  id: "item_regen_1",
                  source_id: "src_dailyhive_news",
                  source_name: "Daily Hive Vancouver News",
                  source_feed_url: "https://dailyhive.com/feed/vancouver/news",
                  source_category: "時事",
                  source_channel_id: "ch_news",
                  channel_id: "ch_news",
                  title: pendingRow.feed_title,
                  summary: "Short RSS teaser",
                  url: pendingRow.feed_url,
                  affiliate_url: null,
                  image_url: null,
                  metadata_json: JSON.stringify({ articleText: cachedFullArticle }),
                  published_at: "2026-12-25T17:30:00.000Z",
                  fetched_at: "2026-12-25T17:35:00.000Z",
                  status: "new",
                  is_deleted: 0,
                };
              }
              return null;
            },
            all: async () => ({ results: [] }),
            run: async () => ({ meta: { changes: 1 } }),
          };
          return stmt;
        },
        batch: async (stmts: Array<{ _sql: string; _args: unknown[] }>) =>
          stmts.map((s) => {
            if (s._sql.includes("FROM approval_queue WHERE id = ?")) {
              return { results: hasPending ? [pendingRow] : [] };
            }
            if (s._sql.includes("FROM channels")) {
              return { results: channels };
            }
            if (s._sql.includes("FROM system_settings")) {
              return {
                results: [
                  { key: "gemini_model", value: "gemini-4-hydrogen" },
                  { key: "gemini_thinking_level", value: "low" },
                ],
              };
            }
            if (s._sql.includes("UPDATE approval_queue")) {
              updateCalls.push({ sql: s._sql, args: s._args });
            }
            return { results: [], meta: { changes: 1 } };
          }),
      }) as unknown as D1Database;

    const env = { GEMINI_API_KEY: "test-key" } as unknown as Parameters<
      typeof regenerateApprovalItem
    >[1];

    // Missing/non-pending approval item returns null cleanly without calling Gemini
    const missing = await regenerateApprovalItem(makeFakeDb(false), env, "apr_missing");
    expect(missing).toBeNull();

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: "本拿比 SkyTrain 車站將於 2027 年春季展開擴建工程，新增扶手電梯與更寬敞的閘口大堂，改善通勤族日常轉乘體驗。",
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    try {
      const res = await regenerateApprovalItem(makeFakeDb(true), env, "apr_regen_1", {
        channelId: "ch_traffic",
        includeSourceUrl: true,
        linkInFirstReply: false,
      });

      expect(res).not.toBeNull();
      expect(res!.item.id).toBe("apr_regen_1");
      expect(res!.item.channel_id).toBe("ch_traffic");
      expect(res!.item.channel_name).toBe("交通台");
      expect(res!.item.include_source_url).toBe(1);
      expect(res!.item.link_in_first_reply).toBe(0);
      expect(res!.item.content).toContain("本拿比 SkyTrain 車站");
      expect(res!.articleEnriched).toBe(true);
      // Cached articleText was reused, so fetch was called ONLY once (for Gemini)
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(updateCalls).toHaveLength(1);
      expect(updateCalls[0].args[0]).toBe("ch_traffic");
      expect(updateCalls[0].args[8]).toBe("apr_regen_1");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("ensures every Amazon Creators search category is valid for www.amazon.ca and maps legacy US indices cleanly", () => {
    const validSet = new Set<string>(AMAZON_CA_VALID_SEARCH_INDICES);
    expect(AMAZON_CREATORS_SEARCH_CATEGORIES.length).toBeGreaterThanOrEqual(12);
    for (const cat of AMAZON_CREATORS_SEARCH_CATEGORIES) {
      expect(validSet.has(cat.value)).toBe(true);
      expect(CATEGORY_FALLBACK_KEYWORDS[cat.value]?.trim()).toBeTruthy();
    }

    // Legacy US-only indices must never be forwarded verbatim to www.amazon.ca
    expect(normalizeAmazonCaSearchIndex("Kitchen")).toBe("HomeAndKitchen");
    expect(normalizeAmazonCaSearchIndex("Computers")).toBe("Electronics");
    expect(normalizeAmazonCaSearchIndex("Fashion")).toBe("Apparel");
    expect(normalizeAmazonCaSearchIndex("NonExistentCategory")).toBe("All");
    expect(normalizeAmazonCaSearchIndex("HomeAndKitchen")).toBe("HomeAndKitchen");
  });

  it("remaps legacy Kitchen category to HomeAndKitchen and supports single-request category browsing including All", async () => {
    clearAmazonCreatorsTokenCache();
    const settingsStore = new Map<string, string>([["amazon_creators_enabled", "true"]]);
    const fakeDb = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          all: async () => ({
            results: Array.from(settingsStore.entries()).map(([key, value]) => ({ key, value })),
          }),
          run: async () => ({ meta: { changes: 1 } }),
          sql,
          args,
        }),
        all: async () => ({
          results: Array.from(settingsStore.entries()).map(([key, value]) => ({ key, value })),
        }),
      }),
      batch: async (stmts: Array<{ sql?: string; args?: unknown[] }>) => {
        for (const stmt of stmts) {
          if (stmt.sql?.includes("INSERT INTO system_settings") && stmt.args) {
            settingsStore.set(String(stmt.args[0]), String(stmt.args[1]));
          }
        }
        return stmts.map(() => ({ meta: { changes: 1 } }));
      },
    } as unknown as D1Database;

    const env = {
      AMAZON_CREDENTIAL_ID: "cred-id-ca",
      AMAZON_CREDENTIAL_SECRET: "cred-secret-ca",
      AMAZON_PARTNER_TAG: "yvrjournal-20",
    } as unknown as Parameters<typeof searchAmazonCreatorsItems>[0];

    const sentPayloads: Array<Record<string, unknown>> = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes("/oauth2/token") || url.includes("/auth/o2/token")) {
          return new Response(JSON.stringify({ access_token: "tok-ca-val", expires_in: 3600 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        sentPayloads.push(body);
        return new Response(
          JSON.stringify({
            searchResult: {
              totalResultCount: 1,
              items: [
                {
                  asin: "B00KITCHEN1",
                  itemInfo: { title: { displayValue: "Instant Pot Duo 7-in-1" } },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

    try {
      const kitchenRes = await searchAmazonCreatorsItems(env, fakeDb, {
        searchIndex: "Kitchen",
        sortBy: "Featured",
        now: new Date("2026-12-25T16:00:00.000Z"),
      });

      expect(kitchenRes.ok).toBe(true);
      expect(kitchenRes.usedFallbackKeyword).toBe("home kitchen");
      expect(kitchenRes.items).toHaveLength(1);
      expect(sentPayloads).toHaveLength(1);
      expect(sentPayloads[0].searchIndex).toBe("HomeAndKitchen");
      expect(sentPayloads[0].keywords).toBe("home kitchen");

      // Opening All-category tab with default no-discount & no-keywords works in 1 call
      const allRes = await searchAmazonCreatorsItems(env, fakeDb, {
        searchIndex: "All",
        now: new Date("2026-12-25T16:00:01.000Z"),
      });
      expect(allRes.ok).toBe(true);
      expect(allRes.usedFallbackKeyword).toBe("deal");
      expect(sentPayloads).toHaveLength(2);
      expect(sentPayloads[1].searchIndex).toBe("All");
      expect(sentPayloads[1].keywords).toBe("deal");
    } finally {
      fetchSpy.mockRestore();
      clearAmazonCreatorsTokenCache();
    }
  });

  it("skips CamelCamelCamel RSS network requests when amazon_camel_enabled is false", async () => {
    const fakeDb = {
      prepare: (sql: string) => ({
        bind: () => ({ sql }),
        sql,
      }),
      batch: async () => [
        { results: [{ key: "amazon_camel_enabled", value: "false" }] },
        { meta: { changes: 2 } },
        { meta: { changes: 0 } },
      ],
    } as unknown as D1Database;

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const result = await syncAmazonDeals(fakeDb, {
        manual: false,
        now: new Date("2026-12-25T16:00:00.000Z"),
      });
      expect(result.skippedDisabled).toBe(true);
      expect(result.prunedExpired).toBe(2);
      expect(result.feeds.popular.skipped).toBe(true);
      expect(result.feeds.recent.skipped).toBe(true);
      expect(result.feeds.daily.skipped).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("extracts official BrowseNodeInfo salesRank (preferring best category rank) and optional customerReviews in normalizeCreatorsItemSummary", () => {
    const withSubRank = normalizeCreatorsItemSummary({
      asin: "B0RANKTEST1",
      itemInfo: { title: { displayValue: "Ninja Air Fryer" } },
      browseNodeInfo: {
        websiteSalesRank: { contextFreeName: "Home & Kitchen", salesRank: 45 },
        browseNodes: [
          { displayName: "Small Appliances", salesRank: 12 },
          { displayName: "Air Fryers", salesRank: 3 },
        ],
      },
      customerReviews: { starRating: { value: 4.7 }, count: 2345 },
    });
    expect(withSubRank?.salesRank).toBe(3);
    expect(withSubRank?.salesRankCategory).toBe("Air Fryers");
    expect(withSubRank?.starRating).toBe(4.7);
    expect(withSubRank?.reviewCount).toBe(2345);

    const withRootOnly = normalizeCreatorsItemSummary({
      asin: "B0RANKTEST2",
      itemInfo: { title: { displayValue: "Coffee Grinder" } },
      browseNodeInfo: {
        websiteSalesRank: { contextFreeName: "Home & Kitchen", salesRank: 128 },
        browseNodes: [{ displayName: "Kitchen" }],
      },
    });
    expect(withRootOnly?.salesRank).toBe(128);
    expect(withRootOnly?.salesRankCategory).toBe("Home & Kitchen");
    expect(withRootOnly?.starRating).toBeNull();
    expect(withRootOnly?.reviewCount).toBeNull();
  });

  it("prunes expired Amazon publish history rows only when retentionDays > 0", async () => {
    const calls: Array<{ sql: string; args: unknown[] }> = [];
    const fakeDb = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          run: async () => {
            calls.push({ sql, args });
            return { meta: { changes: 3 } };
          },
        }),
      }),
    } as unknown as D1Database;

    const now = new Date("2026-12-26T00:00:00.000Z");

    // retentionDays = 0 means permanent retention (no DELETE executed)
    const permanentDeleted = await pruneExpiredAmazonPublishHistory(fakeDb, 0, now);
    expect(permanentDeleted).toBe(0);
    expect(calls).toHaveLength(0);

    // retentionDays = 30 deletes rows older than 30 days before now
    const prunedCount = await pruneExpiredAmazonPublishHistory(fakeDb, 30, now);
    expect(prunedCount).toBe(3);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain("DELETE FROM amazon_publish_history");
    expect(calls[0].args).toEqual(["2026-11-26T00:00:00.000Z"]);

    // parseSettingsRows supports arbitrary custom integer days (0..3650, default 90)
    expect(parseSettingsRows([], {}).amazon_history_retention_days).toBe(90);
    expect(
      parseSettingsRows([{ key: "amazon_history_retention_days", value: "14" }], {})
        .amazon_history_retention_days
    ).toBe(14);
    expect(
      parseSettingsRows([{ key: "amazon_history_retention_days", value: "0" }], {})
        .amazon_history_retention_days
    ).toBe(0);
    expect(
      parseSettingsRows([{ key: "amazon_history_retention_days", value: "9999" }], {})
        .amazon_history_retention_days
    ).toBe(3650);

    // parseSettingsRows supports arbitrary custom discount percentages (0..99, default 0)
    expect(parseSettingsRows([], {}).amazon_search_default_min_discount).toBe(0);
    expect(
      parseSettingsRows([{ key: "amazon_search_default_min_discount", value: "23" }], {})
        .amazon_search_default_min_discount
    ).toBe(23);
    expect(
      parseSettingsRows([{ key: "amazon_search_default_min_discount", value: "150" }], {})
        .amazon_search_default_min_discount
    ).toBe(99);
  });

  it("defaults keyword searches to Relevance, supports direct ASIN lookup, and caches repeated search queries", async () => {
    clearAmazonCreatorsTokenCache();
    const sentUrls: string[] = [];
    const sentBodies: Array<Record<string, unknown>> = [];

    const env = {
      AMAZON_CREDENTIAL_ID: "cred_id_test",
      AMAZON_CREDENTIAL_SECRET: "cred_secret_test",
      AMAZON_PARTNER_TAG: "yvrjournal-20",
    } as unknown as Parameters<typeof searchAmazonCreatorsItems>[0];

    const fakeDb = {
      prepare: () => ({
        bind: () => ({
          all: async () => ({
            results: [
              { key: "amazon_creators_enabled", value: "true" },
              { key: "amazon_creators_last_success_at", value: "2026-12-25T16:00:00.000Z" },
            ],
          }),
          run: async () => ({ meta: { changes: 1 } }),
        }),
        all: async () => ({
          results: [
            { key: "amazon_creators_enabled", value: "true" },
            { key: "amazon_creators_last_success_at", value: "2026-12-25T16:00:00.000Z" },
          ],
        }),
      }),
      batch: async () => [],
    } as unknown as D1Database;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("oauth") || url.includes("token")) {
        return new Response(JSON.stringify({ access_token: "tok_test", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      sentUrls.push(url);
      sentBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      if (url.endsWith("/getItems")) {
        return new Response(
          JSON.stringify({
            itemsResult: {
              items: [
                {
                  asin: "B0GOOGLE01",
                  itemInfo: { title: { displayValue: "Google Pixel Buds Pro 2" } },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          searchResult: {
            totalResultCount: 42,
            items: [
              {
                asin: "B0GOOGLE02",
                itemInfo: { title: { displayValue: "Google TV Streamer 4K" } },
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    try {
      const now = new Date("2026-12-25T16:01:00.000Z");
      // 1. Keyword search without explicit sortBy defaults to Relevance
      const kwRes = await searchAmazonCreatorsItems(env, fakeDb, {
        keywords: "google",
        searchIndex: "Electronics",
        now,
      });
      expect(kwRes.ok).toBe(true);
      expect(sentUrls[0]).toContain("/searchItems");
      expect(sentBodies[0].keywords).toBe("google");
      expect(sentBodies[0].sortBy).toBe("Relevance");

      // 2. Repeating identical query within 5 min hits in-isolate cache (no extra fetch)
      const cachedRes = await searchAmazonCreatorsItems(env, fakeDb, {
        keywords: "google",
        searchIndex: "Electronics",
        now: new Date("2026-12-25T16:02:00.000Z"),
      });
      expect(cachedRes.ok).toBe(true);
      expect(sentUrls).toHaveLength(1);

      // 3. Direct ASIN in search input routes to /getItems
      const asinRes = await searchAmazonCreatorsItems(env, fakeDb, {
        keywords: "B0GOOGLE01",
        searchIndex: "All",
        now,
      });
      expect(asinRes.ok).toBe(true);
      expect(asinRes.items).toHaveLength(1);
      expect(asinRes.items[0].asin).toBe("B0GOOGLE01");
      expect(sentUrls[1]).toContain("/getItems");
    } finally {
      fetchSpy.mockRestore();
      clearAmazonCreatorsTokenCache();
    }
  });

  it("pre-warms the 5 favorite categories into D1 amazon_search_cache and serves cross-node L2 cache hits with 0 Amazon API calls", async () => {
    clearAmazonCreatorsTokenCache();
    expect(AMAZON_PREWARM_CATEGORIES).toEqual([
      "Electronics",
      "HomeAndKitchen",
      "HealthPersonalCare",
      "ToolsAndHomeImprovement",
      "Beauty",
    ]);

    const d1CacheStore = new Map<
      string,
      { payload_json: string; fetched_at: string; expires_at: string }
    >();
    const searchedIndices: string[] = [];

    const env = {
      AMAZON_CREDENTIAL_ID: "cred_id_prewarm",
      AMAZON_CREDENTIAL_SECRET: "cred_secret_prewarm",
      AMAZON_PARTNER_TAG: "yvrjournal-20",
    } as unknown as Parameters<typeof prewarmAmazonCreatorsFavoriteCategories>[0];

    const fakeDb = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          first: async () => {
            if (sql.includes("FROM amazon_search_cache")) {
              return d1CacheStore.get(String(args[0])) ?? null;
            }
            return null;
          },
          run: async () => {
            if (sql.includes("INSERT INTO amazon_search_cache")) {
              d1CacheStore.set(String(args[0]), {
                payload_json: String(args[2]),
                fetched_at: String(args[3]),
                expires_at: String(args[4]),
              });
              return { meta: { changes: 1 } };
            }
            if (sql.includes("DELETE FROM amazon_search_cache")) {
              return { meta: { changes: 0 } };
            }
            return { meta: { changes: 1 } };
          },
          all: async () => ({
            results: [
              { key: "amazon_creators_enabled", value: "true" },
              { key: "amazon_creators_last_success_at", value: "2026-12-25T20:00:00.000Z" },
            ],
          }),
        }),
        all: async () => ({
          results: [
            { key: "amazon_creators_enabled", value: "true" },
            { key: "amazon_creators_last_success_at", value: "2026-12-25T20:00:00.000Z" },
          ],
        }),
      }),
      batch: async () => [],
    } as unknown as D1Database;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("oauth") || url.includes("token")) {
        return new Response(JSON.stringify({ access_token: "tok_prewarm", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      searchedIndices.push(String(body.searchIndex));
      return new Response(
        JSON.stringify({
          searchResult: {
            totalResultCount: 100,
            items: [
              {
                asin: `B0WARM${searchedIndices.length}000`,
                itemInfo: { title: { displayValue: `Warmed ${String(body.searchIndex)} Deal` } },
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    try {
      const startTime = new Date("2026-12-25T20:05:00.000Z");
      const warmRes = await prewarmAmazonCreatorsFavoriteCategories(env, fakeDb, {
        defaultMinDiscount: 15,
        interRequestDelayMs: 0,
        now: startTime,
      });

      expect(warmRes.skipped).toBe(false);
      expect(warmRes.warmedCount).toBe(5);
      expect(warmRes.failedCount).toBe(0);
      expect(searchedIndices).toEqual([
        "Electronics",
        "HomeAndKitchen",
        "HealthPersonalCare",
        "ToolsAndHomeImprovement",
        "Beauty",
      ]);
      expect(d1CacheStore.size).toBe(5);

      // Simulate cold isolate / different Cloudflare edge node by wiping L1 memory cache
      clearAmazonCreatorsTokenCache();

      // User opens Electronics with default discount 15% 10 minutes later -> hits L2 D1 cache (0 Amazon API calls!)
      const l2Hit = await searchAmazonCreatorsItems(env, fakeDb, {
        searchIndex: "Electronics",
        minSavingPercent: 15,
        sortBy: "Featured",
        itemCount: 10,
        itemPage: 1,
        now: new Date("2026-12-25T20:15:00.000Z"),
      });

      expect(l2Hit.ok).toBe(true);
      expect(l2Hit.cached).toBe(true);
      expect(l2Hit.items).toHaveLength(1);
      expect(l2Hit.items[0].title).toBe("Warmed Electronics Deal");
      // Still only 5 searchItems calls total (zero new calls on cross-node hit)
      expect(searchedIndices).toHaveLength(5);
    } finally {
      fetchSpy.mockRestore();
      clearAmazonCreatorsTokenCache();
    }
  });

  it("retries transient Amazon Creators HTTP 500 once and does not enter global cooldown on persistent 500", async () => {
    clearAmazonCreatorsTokenCache();
    const settingsStore = new Map<string, string>([["amazon_creators_enabled", "true"]]);
    const fakeDb = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          first: async () => null,
          all: async () => ({
            results: Array.from(settingsStore.entries()).map(([key, value]) => ({ key, value })),
          }),
          run: async () => {
            if (sql.includes("INSERT INTO system_settings")) {
              settingsStore.set(String(args[0]), String(args[1]));
            }
            return { meta: { changes: 1 } };
          },
        }),
        all: async () => ({
          results: Array.from(settingsStore.entries()).map(([key, value]) => ({ key, value })),
        }),
      }),
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        for (const stmt of stmts) {
          if (typeof stmt.run === "function") await stmt.run();
        }
        return [];
      },
    } as unknown as Parameters<typeof searchAmazonCreatorsItems>[1];

    const env = {
      AMAZON_CREDENTIAL_ID: "cid",
      AMAZON_CREDENTIAL_SECRET: "csec",
      AMAZON_PARTNER_TAG: "yvr-20",
      DB: fakeDb,
    } as unknown as Parameters<typeof searchAmazonCreatorsItems>[0];

    let searchAttempts = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/auth/o2/token")) {
        return new Response(JSON.stringify({ access_token: "tok_500_test", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      searchAttempts++;
      // 1st attempt: transient 500 -> 2nd attempt succeeds!
      if (searchAttempts === 1) {
        return new Response(
          JSON.stringify({ message: "An unexpected error occurred while processing your request." }),
          { status: 500, headers: { "Content-Type": "application/json" } }
        );
      }
      if (searchAttempts === 2) {
        return new Response(
          JSON.stringify({
            searchResult: {
              totalResultCount: 1,
              items: [
                {
                  asin: "B0RETRY5001",
                  detailPageURL: "https://www.amazon.ca/dp/B0RETRY5001",
                  itemInfo: { title: { displayValue: "Recovered Item After 500" } },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      // 3rd & 4th attempts: persistent 500 on a different category
      return new Response(
        JSON.stringify({ message: "An unexpected error occurred while processing your request." }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    });

    try {
      const recovered = await searchAmazonCreatorsItems(env, fakeDb, {
        searchIndex: "Electronics",
        itemPage: 1,
        retryDelayMs: 0,
        now: new Date("2026-12-26T05:55:00.000Z"),
      });
      expect(recovered.ok).toBe(true);
      expect(recovered.items).toHaveLength(1);
      expect(recovered.items[0].asin).toBe("B0RETRY5001");
      expect(searchAttempts).toBe(2);

      const persistent500 = await searchAmazonCreatorsItems(env, fakeDb, {
        searchIndex: "Beauty",
        itemPage: 1,
        retryDelayMs: 0,
        now: new Date("2026-12-26T05:56:00.000Z"),
      });
      expect(persistent500.ok).toBe(false);
      expect(persistent500.degraded).toBe(false);
      expect(persistent500.creatorsState.status).toBe("active");
      expect(settingsStore.get("amazon_creators_cooldown_until") ?? "").toBe("");
      expect(searchAttempts).toBe(4);
    } finally {
      fetchSpy.mockRestore();
      clearAmazonCreatorsTokenCache();
    }
  });

  it("aggregates Amazon publish history counts and latest publish timestamps per ASIN including URL-only rows", async () => {
    const boundArgs: unknown[][] = [];
    const mockRows = [
      {
        asin: "b09b2sbhqk",
        product_url: "https://www.amazon.ca/dp/B09B2SBHQK",
        published_at: "2026-12-26T18:00:00.000Z",
      },
      {
        asin: null,
        product_url: "https://www.amazon.ca/Some-Product/dp/B09B2SBHQK?tag=yvr-20",
        published_at: "2026-12-24T12:00:00.000Z",
      },
      {
        asin: "B0C1234567",
        product_url: null,
        published_at: "2026-12-25T09:30:00.000Z",
      },
      {
        asin: null,
        product_url: "https://example.com/no-asin-here",
        published_at: "2026-12-25T08:00:00.000Z",
      },
    ];

    const fakeDb = {
      prepare: (_sql: string) => ({
        bind: (...args: unknown[]) => {
          boundArgs.push(args);
          return {
            all: async () => ({ results: mockRows }),
          };
        },
        all: async () => ({ results: mockRows }),
      }),
    } as unknown as Parameters<typeof getAmazonPublishCountsByAsin>[0];

    const res = await getAmazonPublishCountsByAsin(fakeDb, {
      retentionDays: 90,
      now: new Date("2026-12-26T19:00:00.000Z"),
    });

    expect(boundArgs).toHaveLength(1);
    expect(String(boundArgs[0][0])).toBe("2026-09-27T19:00:00.000Z");
    expect(res.counts).toEqual({
      B09B2SBHQK: 2,
      B0C1234567: 1,
    });
    expect(res.lastPublishedAt).toEqual({
      B09B2SBHQK: "2026-12-26T18:00:00.000Z",
      B0C1234567: "2026-12-25T09:30:00.000Z",
    });
  });
});




