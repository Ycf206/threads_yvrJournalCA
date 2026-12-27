import { describe, expect, it, vi } from "vitest";
import { clusterCrossSourceStories, extractStoryTokens } from "../../shared/storyCluster";
import { clearSettingsCache, getAllSettings, upsertSetting, upsertSettingsBatch } from "../lib/settings";
import { getVancouverHour } from "../lib/time";
import {
  computeFailureBackoffNextFetchIso,
  parseBcFerriesServiceNoticesHtml,
  parseEpicFreeGamesJson,
  SOURCE_FAILURE_BACKOFF_MIN_MINUTES,
  SOURCE_FAILURE_BACKOFF_THRESHOLD,
} from "../services/crawler";
import { pruneOrphanedR2Uploads } from "../services/media";
import {
  computeHourlyAnalytics,
  processDueScheduledPosts,
  type ScheduledPostRow,
} from "../services/scheduler";
import type { WorkerEnv } from "../types";

const BASE_ENV = {
  GEMINI_DEFAULT_MODEL: "gemini-3.1-flash-lite-preview",
  GEMINI_DEFAULT_THINKING_LEVEL: "low",
} as unknown as WorkerEnv;

describe("Epic Games Store Free Games parser", () => {
  it("parses active free games, ignores Mystery/upcoming teasers, and avoids bogus 2060 effectiveDate", () => {
    const now = new Date("2026-12-26T20:00:00Z");
    const rawJson = JSON.stringify({
      data: {
        Catalog: {
          searchStore: {
            elements: [
              {
                id: "game_active_1",
                title: "Control Ultimate Edition",
                description: "Supernatural third-person action-adventure game.",
                effectiveDate: "2060-12-08T16:00:00.000Z",
                productSlug: "control/home",
                seller: { name: "505 Games" },
                keyImages: [
                  { type: "Thumbnail", url: "https://cdn.example.com/thumb.jpg" },
                  { type: "OfferImageWide", url: "https://cdn.example.com/wide.jpg" },
                ],
                price: {
                  totalPrice: {
                    originalPrice: 5499,
                    fmtPrice: { originalPrice: "CA$54.99", discountPrice: "0" },
                  },
                },
                promotions: {
                  promotionalOffers: [
                    {
                      promotionalOffers: [
                        {
                          startDate: "2026-12-26T16:00:00.000Z",
                          endDate: "2026-12-27T16:00:00.000Z",
                          discountSetting: { discountType: "PERCENTAGE", discountPercentage: 0 },
                        },
                      ],
                    },
                  ],
                  upcomingPromotionalOffers: [],
                },
              },
              {
                id: "game_mystery_1",
                title: "Mystery Game",
                effectiveDate: "2060-01-01T00:00:00.000Z",
                promotions: {
                  promotionalOffers: [],
                  upcomingPromotionalOffers: [
                    {
                      promotionalOffers: [
                        {
                          startDate: "2026-12-27T16:00:00.000Z",
                          endDate: "2026-12-28T16:00:00.000Z",
                          discountSetting: { discountType: "PERCENTAGE", discountPercentage: 0 },
                        },
                      ],
                    },
                  ],
                },
              },
              {
                id: "game_discounted_not_free",
                title: "Paid Discounted Game",
                promotions: {
                  promotionalOffers: [
                    {
                      promotionalOffers: [
                        {
                          startDate: "2026-12-20T16:00:00.000Z",
                          endDate: "2026-12-30T16:00:00.000Z",
                          discountSetting: { discountType: "PERCENTAGE", discountPercentage: 50 },
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    });

    const items = parseEpicFreeGamesJson(rawJson, 10, now);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("【Epic 限免】Control Ultimate Edition");
    expect(items[0].url).toBe("https://store.epicgames.com/en-US/p/control");
    expect(items[0].imageUrl).toBe("https://cdn.example.com/wide.jpg");
    expect(items[0].priceText).toContain("CA$54.99");
    expect(items[0].publishedAt).toBe("2026-12-26T16:00:00.000Z");
    expect(items[0].externalId).toBe("epic_free:game_active_1:2026-12-26");
  });
});

describe("BC Ferries Service Notices HTML parser", () => {
  it("extracts regions and deduplicates notices sharing the same serviceNoticeCode across routes", () => {
    const html = `
      <div class="notices">
        <h3 class="service-region" id="r1">Metro Vancouver - Vancouver Island</h3>
        <a href="?serviceNoticeCode=8804352012040&amp;subscriptionRoute=HSB-DEP">
          Sailing Delay&nbsp;-&nbsp;Vancouver (Horseshoe Bay) - Nanaimo (Departure Bay)
        </a>
        <a href="?serviceNoticeCode=8804352012040&amp;subscriptionRoute=HSB-LNG">
          Sailing Delay&nbsp;-&nbsp;Vancouver (Horseshoe Bay) - Langdale
        </a>
        <h3 class="service-region" id="r2">Southern Gulf Islands</h3>
        <a href="?serviceNoticeCode=9901122334455&amp;subscriptionRoute=TSA-SGI">
          Vessel Replacement - Tsawwassen - Southern Gulf Islands
        </a>
      </div>
    `;

    const items = parseBcFerriesServiceNoticesHtml(
      html,
      "https://www.bcferries.com/current-conditions/service-notices",
      20,
      new Date("2026-12-26T20:00:00Z")
    );

    expect(items).toHaveLength(2);
    expect(items[0].externalId).toBe("bcferries:8804352012040");
    expect(items[0].url).toBe(
      "https://www.bcferries.com/current-conditions/service-notices?serviceNoticeCode=8804352012040&subscriptionRoute=HSB-DEP"
    );
    expect(items[0].summary).toContain("Metro Vancouver - Vancouver Island");
    expect(items[0].summary).toContain("HSB-DEP, HSB-LNG");
    expect(items[1].externalId).toBe("bcferries:9901122334455");
    expect(items[1].summary).toContain("Southern Gulf Islands");
  });
});

describe("Cross-source story clustering", () => {
  it("clusters matching coverage across different outlets while keeping same-source articles separate", () => {
    const items = [
      {
        id: "1",
        source_id: "src_dailyhive",
        title: "SkyTrain Millennium Line Broadway Extension delayed until fall 2027",
      },
      {
        id: "2",
        source_id: "src_dailyhive",
        title: "SkyTrain Millennium Line Broadway Extension station art revealed",
      },
      {
        id: "3",
        source_id: "src_cbc_bc",
        title: "Broadway Extension for SkyTrain Millennium Line delayed to 2027, province confirms",
      },
      {
        id: "4",
        source_id: "src_vancouver_sun",
        title: "Best new ramen restaurants opening in Richmond this winter",
      },
    ];

    const clusters = clusterCrossSourceStories(items);
    // Item 1 folds Item 3 (different source), Item 2 stays separate (same source as Item 1), Item 4 stays separate
    expect(clusters).toHaveLength(3);
    expect(clusters[0].primary.id).toBe("1");
    expect(clusters[0].related.map((r) => r.id)).toEqual(["3"]);
    expect(clusters[1].primary.id).toBe("2");
    expect(clusters[1].related).toHaveLength(0);
    expect(clusters[2].primary.id).toBe("4");
  });

  it("extracts salient CJK bigrams while filtering generic regional terms", () => {
    const tokens = extractStoryTokens("溫哥華天車百老匯延線工程延期至2027年");
    expect(tokens.has("溫哥")).toBe(false);
    expect(tokens.has("百老")).toBe(true);
    expect(tokens.has("2027")).toBe(true);
  });
});

describe("Settings L1 isolate cache & invalidation", () => {
  it("caches getAllSettings reads and invalidates immediately on upsertSetting / upsertSettingsBatch", async () => {
    const store = new Map<string, string>([["crawler_enabled", "true"]]);
    let selectCalls = 0;

    const fakeDb = {
      prepare(sql: string) {
        return {
          _params: [] as unknown[],
          bind(...params: unknown[]) {
            this._params = params;
            return this;
          },
          async all() {
            if (sql.includes("FROM system_settings")) {
              selectCalls++;
              return {
                results: [...store.entries()].map(([key, value]) => ({ key, value })),
              };
            }
            return { results: [] };
          },
          async run() {
            if (sql.includes("INSERT INTO system_settings")) {
              store.set(String(this._params[0]), String(this._params[1]));
            }
            return { success: true, meta: { changes: 1 } };
          },
        };
      },
      async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database;

    const first = await getAllSettings(fakeDb, BASE_ENV);
    const second = await getAllSettings(fakeDb, BASE_ENV);
    expect(first.crawler_enabled).toBe(true);
    expect(second.crawler_enabled).toBe(true);
    expect(selectCalls).toBe(1);

    await upsertSetting(fakeDb, "crawler_enabled", "false");
    const third = await getAllSettings(fakeDb, BASE_ENV);
    expect(third.crawler_enabled).toBe(false);
    expect(selectCalls).toBe(2);

    await upsertSettingsBatch(fakeDb, [["crawler_enabled", "true"]]);
    const fourth = await getAllSettings(fakeDb, BASE_ENV);
    expect(fourth.crawler_enabled).toBe(true);
    expect(selectCalls).toBe(3);

    clearSettingsCache(fakeDb);
  });
});

describe("Per-source failure backoff", () => {
  it("keeps normal schedule below 5 consecutive failures and backs off to >= 6 hours at >= 5 failures", () => {
    const now = new Date("2026-12-26T18:05:00Z");
    const normal = computeFailureBackoffNextFetchIso(60, SOURCE_FAILURE_BACKOFF_THRESHOLD - 1, now);
    expect(normal.backedOff).toBe(false);

    const backedOff = computeFailureBackoffNextFetchIso(60, SOURCE_FAILURE_BACKOFF_THRESHOLD, now);
    expect(backedOff.backedOff).toBe(true);
    const diffMinutes = (Date.parse(backedOff.nextFetchIso) - now.getTime()) / 60_000;
    expect(diffMinutes).toBeGreaterThanOrEqual(SOURCE_FAILURE_BACKOFF_MIN_MINUTES - 60);
  });
});

describe("R2 orphan upload pruning protects scheduled post images", () => {
  it("skips deleting R2 keys referenced by pending scheduled posts even if older than 24 hours", async () => {
    const deleted: string[] = [];
    const oldDate = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const fakeBucket = {
      async list() {
        return {
          truncated: false,
          objects: [
            { key: "threads-uploads/2026-12-24/abandoned-1111.jpg", uploaded: oldDate },
            { key: "threads-uploads/2026-12-24/scheduled-2222.jpg", uploaded: oldDate },
          ],
        };
      },
      async delete(keys: string | string[]) {
        deleted.push(...(Array.isArray(keys) ? keys : [keys]));
      },
    } as unknown as R2Bucket;

    const protectedKeys = new Set(["threads-uploads/2026-12-24/scheduled-2222.jpg"]);
    const count = await pruneOrphanedR2Uploads(fakeBucket, 24, protectedKeys);
    expect(count).toBe(1);
    expect(deleted).toEqual(["threads-uploads/2026-12-24/abandoned-1111.jpg"]);
  });
});

describe("Scheduled publishing queue processor", () => {
  it("claims due pending rows, publishes them, and marks failed after retry exhaustion", async () => {
    const rows = new Map<string, ScheduledPostRow>([
      [
        "sched_ok",
        {
          id: "sched_ok",
          scheduled_for: "2026-12-26T17:00:00.000Z",
          status: "pending",
          channel_id: "ch_news",
          content: "【時事台】準時排程發佈測試",
          media_type: "TEXT",
          image_urls_json: "[]",
          link_attachment: null,
          topic_tag: "溫哥華生活",
          source_url: null,
          include_source_url: 0,
          link_in_first_reply: 0,
          source_url_prefix: null,
          thread_replies_json: "[]",
          feed_item_id: null,
          approval_id: null,
          flipp_flyer_id: null,
          amazon_deal_id: null,
          amazon_publish_json: null,
          attempts: 0,
          error_message: null,
          published_post_id: null,
          threads_permalink: null,
          created_at: "2026-12-26T16:00:00.000Z",
          updated_at: "2026-12-26T16:00:00.000Z",
          published_at: null,
        },
      ],
      [
        "sched_fail_final",
        {
          id: "sched_fail_final",
          scheduled_for: "2026-12-26T17:05:00.000Z",
          status: "pending",
          channel_id: "ch_news",
          content: "【時事台】重試後失敗測試",
          media_type: "TEXT",
          image_urls_json: "[]",
          link_attachment: null,
          topic_tag: "溫哥華生活",
          source_url: null,
          include_source_url: 0,
          link_in_first_reply: 0,
          source_url_prefix: null,
          thread_replies_json: "[]",
          feed_item_id: null,
          approval_id: null,
          flipp_flyer_id: null,
          amazon_deal_id: null,
          amazon_publish_json: null,
          attempts: 1,
          error_message: null,
          published_post_id: null,
          threads_permalink: null,
          created_at: "2026-12-26T16:00:00.000Z",
          updated_at: "2026-12-26T16:00:00.000Z",
          published_at: null,
        },
      ],
    ]);

    const fakeDb = {
      prepare(sql: string) {
        return {
          _params: [] as unknown[],
          bind(...params: unknown[]) {
            this._params = params;
            return this;
          },
          async all() {
            if (sql.includes("FROM scheduled_posts")) {
              return {
                results: [...rows.values()].filter((r) => r.status === "pending"),
              };
            }
            return { results: [] };
          },
          async run() {
            if (sql.includes("SET status = 'publishing'")) {
              const id = String(this._params[1]);
              const row = rows.get(id);
              if (row && row.status === "pending") {
                row.status = "publishing";
                row.attempts += 1;
                return { success: true, meta: { changes: 1 } };
              }
              return { success: true, meta: { changes: 0 } };
            }
            if (sql.includes("SET status = 'published'")) {
              const id = String(this._params[4]);
              const row = rows.get(id);
              if (row) {
                row.status = "published";
                row.published_post_id = String(this._params[0]);
              }
              return { success: true, meta: { changes: 1 } };
            }
            if (sql.includes("UPDATE scheduled_posts") && sql.includes("SET status = ?")) {
              const id = String(this._params[3]);
              const row = rows.get(id);
              if (row) {
                row.status = this._params[0] as ScheduledPostRow["status"];
                row.error_message = String(this._params[1]);
              }
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 1 } };
          },
        };
      },
    } as unknown as D1Database;

    const mockPublish = vi.fn(async (_db, _env, payload) => {
      if (payload.content?.includes("失敗")) {
        return { ok: false as const, status: 400 as const, error: "Threads API 500" };
      }
      return {
        ok: true as const,
        post: null,
        postId: "th_999",
        threadsPostId: "999",
        permalink: "https://www.threads.net/t/999",
        publishedFeedItemIds: [],
        publishedFlyerIds: [],
        publishedAmazonDealIds: [],
        publishedApprovalIds: [],
        publishedRepliesCount: 0,
        replyIds: [],
        replyErrors: [],
        linkReplyPublished: false,
        cleanedTempCount: 0,
      };
    });

    const summary = await processDueScheduledPosts(fakeDb, BASE_ENV, {
      now: new Date("2026-12-26T18:00:00.000Z"),
      publishFn: mockPublish,
    });

    expect(summary).toEqual({ checked: 2, published: 1, failed: 1, retried: 0 });
    expect(rows.get("sched_ok")?.status).toBe("published");
    expect(rows.get("sched_fail_final")?.status).toBe("failed");
    expect(rows.get("sched_fail_final")?.error_message).toBe("Threads API 500");
  });
});

describe("Vancouver hourly posting analytics", () => {
  it("buckets published timestamps accurately into America/Vancouver hours", () => {
    // 2025-12-26 is PST (UTC-8): 17:30 UTC -> 09:30 Vancouver (hour 9)
    expect(getVancouverHour("2025-12-26T17:30:00Z")).toBe(9);
    // 2026-07-15 is PDT (UTC-7): 02:15 UTC -> 19:15 Vancouver (hour 19)
    expect(getVancouverHour("2026-07-15T02:15:00Z")).toBe(19);

    const byHour = computeHourlyAnalytics([
      { published_at: "2025-12-26T17:30:00Z", views: 1000, likes: 40, replies: 5, reposts: 3, quotes: 2 },
      { published_at: "2025-12-26T17:50:00Z", views: 500, likes: 20, replies: 2, reposts: 2, quotes: 1 },
      { published_at: "2026-07-15T02:15:00Z", views: 2000, likes: 100, replies: 10, reposts: 5, quotes: 5 },
    ]);

    expect(byHour).toHaveLength(24);
    expect(byHour[9]).toEqual({
      hour: 9,
      post_count: 2,
      total_views: 1500,
      avg_views: 750,
      avg_engagements: 37.5,
      engagement_rate: 5,
    });
    expect(byHour[19]).toEqual({
      hour: 19,
      post_count: 1,
      total_views: 2000,
      avg_views: 2000,
      avg_engagements: 120,
      engagement_rate: 6,
    });
    expect(byHour[0].post_count).toBe(0);
  });
});
