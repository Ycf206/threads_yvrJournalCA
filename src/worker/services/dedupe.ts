import { sha256Hex } from "../lib/crypto";

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_",
  "qid",
  "sr",
  "sprefix",
  "crid",
  "dib",
  "dib_tag",
  "keywords",
  "psc",
  "aff",
  "keep_tld",
  "ebis",
  "erelext",
  "rec",
]);

// Preserve synthetic item fragments generated for multi-item JSON/API sources (TransLink alerts/banners, ECCC weather alerts)
const SYNTHETIC_ITEM_FRAGMENT_RE = /^#(?:alert|banner|eccc)-/i;

// Strict Amazon marketplace hostname matcher (avoids false positives like notamazon.com or amazon.evil.com)
const AMAZON_HOSTNAME_RE =
  /^(?:[a-z0-9-]+\.)*amazon\.(?:ca|com|co\.uk|co\.jp|com\.au|com\.mx|com\.br|com\.be|com\.tr|de|fr|es|it|in|sg|nl|se|pl|ae|sa|eg|ie)$/i;

export function normalizeCanonicalUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (!SYNTHETIC_ITEM_FRAGMENT_RE.test(parsed.hash)) {
      parsed.hash = "";
    }
    parsed.hostname = parsed.hostname.toLowerCase();

    // Canonicalize Amazon product URLs down to /dp/ASIN so affiliate/tracking variants dedupe cleanly
    const amazonAsinMatch = parsed.pathname.match(
      /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[/?#]|$)/i
    );
    if (AMAZON_HOSTNAME_RE.test(parsed.hostname) && amazonAsinMatch) {
      return `https://${parsed.hostname}/dp/${amazonAsinMatch[1].toUpperCase()}`;
    }

    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase()) || key.toLowerCase().startsWith("utm_")) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.searchParams.sort();

    // Remove trailing slash except root
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }

    return parsed.toString();
  } catch {
    return trimmed.toLowerCase();
  }
}

/**
 * Extracts a stable site-specific external ID for sources whose URL slugs or titles
 * change after posting (e.g., RedFlagDeals forum threads)
 * so deleted or published items never resurrect on subsequent crawls.
 */
export function extractStableExternalId(
  url: string,
  rawExternalId?: string | null
): string | null {
  const trimmedUrl = url.trim();
  try {
    const parsed = new URL(trimmedUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === "forums.redflagdeals.com" || host.endsWith(".redflagdeals.com")) {
      const rfdMatch = parsed.pathname.match(/-(\d{6,})\/?$/);
      if (rfdMatch?.[1]) {
        return `rfd-topic:${rfdMatch[1]}`;
      }
    }
  } catch {
    // Fall back to rawExternalId
  }

  const trimmedExt = rawExternalId?.trim() || "";
  return trimmedExt || null;
}

export function normalizeTitleForFingerprint(title: string): string {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ") // remove bracket tags like [Amazon.ca] if minor variations occur? Actually keep retailer? No, keep core words
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .slice(0, 120);
}

export async function computeDedupeKeys(
  url: string,
  title: string,
  externalId?: string | null
): Promise<{
  canonicalUrl: string;
  dedupeHash: string;
  titleFingerprint: string;
}> {
  const canonicalUrl = normalizeCanonicalUrl(url);
  // Normalize protocol (http -> https) and leading www. for the hash so minor URL variants dedupe cleanly
  const normalizedForHash = canonicalUrl
    .replace(/^http:\/\//i, "https://")
    .replace(/^https:\/\/www\./i, "https://");
  const hashSource = externalId && externalId.startsWith("amazon:")
    ? externalId.toLowerCase()
    : normalizedForHash;

  const cleanTitle = title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .slice(0, 140);

  const [dedupeHash, titleFingerprint] = await Promise.all([
    sha256Hex(hashSource),
    sha256Hex(cleanTitle || normalizedForHash),
  ]);

  return { canonicalUrl, dedupeHash, titleFingerprint };
}
