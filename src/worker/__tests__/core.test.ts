import { describe, expect, it } from "vitest";
import { estimateFreeTierQuota } from "../../shared/quota";
import {
  decryptSecret,
  encryptSecret,
  signSessionToken,
  timingSafeEqualString,
  verifySessionToken,
} from "../lib/crypto";
import { buildAmazonAffiliateUrl } from "../services/amazon";
import {
  decodeHtmlEntities,
  parseHtmlListings,
  parseRssOrAtomXml,
} from "../services/crawler";
import { computeDedupeKeys, normalizeCanonicalUrl } from "../services/dedupe";
import { resolveValidThinkingLevel } from "../services/gemini";

describe("Free-tier quota estimator", () => {
  it("reports safe status for default Vancouver sources", () => {
    const res = estimateFreeTierQuota([
      { type: "rss", frequency_minutes: 60, enabled: 1 },
      { type: "rss", frequency_minutes: 60, enabled: 1 },
      { type: "rss", frequency_minutes: 60, enabled: 1 },
      { type: "rss", frequency_minutes: 360, enabled: 1 },
      { type: "amazon", frequency_minutes: 360, enabled: 1 },
    ]);
    expect(res.status).toBe("safe");
    expect(res.cronTriggerCount).toBe(2);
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

  it("warns when Amazon Creators API is set to 10 minutes", () => {
    const res = estimateFreeTierQuota([
      { type: "amazon", frequency_minutes: 10, enabled: 1 },
    ]);
    expect(res.status).toBe("warning");
    expect(res.warnings.some((w) => w.includes("Amazon"))).toBe(true);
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
  });
});

describe("RSS & HTML parsers", () => {
  it("parses RSS 2.0 feeds with CDATA, media images, and HTML entities", () => {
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
            <media:content url="https://604now.com/img/blossom.jpg" />
          </item>
        </channel>
      </rss>`;
    const items = parseRssOrAtomXml(sampleRss, "https://604now.com/feed/");
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Vancouver Cherry Blossom & Food Fest 2026");
    expect(items[0].imageUrl).toBe("https://604now.com/img/blossom.jpg");
    expect(items[0].summary).toContain("Free outdoor festival");
  });

  it("extracts RedFlagDeals and City of Vancouver HTML links", () => {
    const rfdHtml = `
      <ul>
        <li><a class="topictitle" href="/amazon-ca-airpods-pro-2-249-99-2712345/">[Amazon.ca] AirPods Pro 2 - $249.99 (Save 25%)</a></li>
        <li><a href="/login">Sign in</a></li>
      </ul>`;
    const rfdItems = parseHtmlListings(rfdHtml, "https://forums.redflagdeals.com/hot-deals-f9/", {});
    expect(rfdItems).toHaveLength(1);
    expect(rfdItems[0].url).toBe("https://forums.redflagdeals.com/amazon-ca-airpods-pro-2-249-99-2712345/");

    const covHtml = `
      <main>
        <a href="/news-calendar/vancouver-winter-storm-update-dec-2026.aspx">City of Vancouver Winter Storm Update &amp; Warming Centres</a>
        <a href="/news-calendar/news.aspx">News Home</a>
      </main>`;
    const covItems = parseHtmlListings(covHtml, "https://vancouver.ca/news-calendar/news.aspx", {});
    expect(covItems).toHaveLength(1);
    expect(covItems[0].title).toContain("Warming Centres");
  });

  it("decodes numeric and named HTML entities", () => {
    expect(decodeHtmlEntities("Save &#36;50 &amp; Get &#x27;Free&#x27; Shipping")).toBe(
      "Save $50 & Get 'Free' Shipping"
    );
  });
});

describe("Amazon affiliate URL & Web Crypto helpers", () => {
  it("appends Associate partner tag cleanly", () => {
    const url = buildAmazonAffiliateUrl("B09XS7JWHH", "www.amazon.ca", "yvrjournal-20");
    expect(url).toBe("https://www.amazon.ca/dp/B09XS7JWHH?tag=yvrjournal-20");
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

  it("validates Gemini model thinking levels accurately", () => {
    expect(resolveValidThinkingLevel("gemini-4-hydrogen", "low")).toBe("low");
    expect(resolveValidThinkingLevel("gemini-4-hydrogen", "minimal")).toBe("low");
    expect(resolveValidThinkingLevel("gemini-3.5-flash-lite", "minimal")).toBe("minimal");
    expect(resolveValidThinkingLevel("gemini-4-carbon", "xhigh")).toBe("medium");
  });
});
