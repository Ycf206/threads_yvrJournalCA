/**
 * Lightweight, zero-AI cross-source story clustering for Vancouver/BC news & deals.
 * Groups items from DIFFERENT data sources whose titles share significant domain tokens
 * (proper nouns, numbers, locations, event names) so editors immediately spot duplicate coverage.
 */

export interface ClusterableStory {
  id: string;
  source_id: string;
  title: string;
}

export interface StoryCluster<T extends ClusterableStory> {
  primary: T;
  related: T[];
  sharedTokens: string[];
}

const STOP_WORDS = new Set([
  // Common English stopwords
  "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for", "of", "with", "by",
  "from", "as", "is", "are", "was", "were", "be", "been", "being", "has", "have", "had",
  "will", "would", "could", "should", "may", "might", "can", "not", "no", "into", "over",
  "after", "before", "under", "between", "through", "during", "about", "against", "this",
  "that", "these", "those", "it", "its", "their", "our", "your", "his", "her", "who",
  "what", "when", "where", "why", "how", "more", "most", "some", "all", "new", "says",
  "say", "said", "now", "just", "here", "heres", "out", "off", "up", "down", "back",
  "get", "gets", "getting", "make", "makes", "set", "sets", "top", "best", "first",
  "last", "next", "year", "years", "day", "days", "week", "weeks", "month", "months",
  "today", "tonight", "tomorrow", "weekend", "time", "report", "reports", "update",
  "news", "video", "photos", "look", "see", "know", "need", "want", "check",
  // Overly generic regional words present in almost every local headline
  "vancouver", "metro", "bc", "british", "columbia", "canada", "canadian", "lower", "mainland",
  "city", "area", "region", "local", "deal", "deals", "sale", "free", "save", "off",
]);

/**
 * Extracts normalized salient tokens (English words >= 3 chars, numbers >= 2 digits,
 * and CJK bigrams) while stripping overly generic local stopwords.
 */
export function extractStoryTokens(title: string): Set<string> {
  const tokens = new Set<string>();
  const normalized = title
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/&amp;/g, " ");

  // English / alphanumeric tokens
  const latinMatches = normalized.match(/[a-z0-9]{2,}/g) ?? [];
  for (const raw of latinMatches) {
    // Skip pure 2-letter non-numeric tokens except notable abbreviations
    if (/^[a-z]{2}$/.test(raw)) continue;
    // Light stem for common plurals
    const stem =
      raw.length >= 5 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw;
    if (STOP_WORDS.has(raw) || STOP_WORDS.has(stem)) continue;
    tokens.add(stem);
  }

  // CJK 2-character shingles for Chinese headlines
  const cjkChunks = normalized.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const chunk of cjkChunks) {
    if (chunk === "溫哥華" || chunk === "加拿大" || chunk === "卑詩省") continue;
    for (let i = 0; i < chunk.length - 1; i++) {
      const bigram = chunk.slice(i, i + 2);
      if (bigram === "溫哥" || bigram === "哥華" || bigram === "加拿" || bigram === "拿大") {
        continue;
      }
      tokens.add(bigram);
    }
  }

  return tokens;
}

/**
 * Computes token overlap between two titles. Two items from different sources match if:
 * - They share at least 3 salient tokens AND overlap coefficient >= 0.42, OR
 * - They share at least 2 salient tokens AND Jaccard >= 0.45 (short specific headlines).
 */
export function matchStoryTokens(
  a: Set<string>,
  b: Set<string>
): { matched: boolean; shared: string[] } {
  if (a.size < 2 || b.size < 2) return { matched: false, shared: [] };
  const shared: string[] = [];
  for (const tok of a) {
    if (b.has(tok)) shared.push(tok);
  }
  if (shared.length < 2) return { matched: false, shared };

  const minSize = Math.min(a.size, b.size);
  const unionSize = a.size + b.size - shared.length;
  const overlap = shared.length / minSize;
  const jaccard = unionSize > 0 ? shared.length / unionSize : 0;

  const matched =
    (shared.length >= 3 && overlap >= 0.42) ||
    (shared.length >= 2 && jaccard >= 0.45);

  return { matched, shared };
}

/**
 * Groups cross-source duplicate coverage while preserving the original list ordering.
 * Items from the SAME source_id are never folded together so distinct articles from one outlet remain separate.
 */
export function clusterCrossSourceStories<T extends ClusterableStory>(
  items: readonly T[]
): StoryCluster<T>[] {
  if (items.length <= 1) {
    return items.map((primary) => ({ primary, related: [], sharedTokens: [] }));
  }

  const tokenList = items.map((it) => extractStoryTokens(it.title));
  const assigned = new Uint8Array(items.length);
  const clusters: StoryCluster<T>[] = [];

  for (let i = 0; i < items.length; i++) {
    if (assigned[i]) continue;
    assigned[i] = 1;
    const primary = items[i];
    const primaryTokens = tokenList[i];
    const related: T[] = [];
    const sharedSet = new Set<string>();
    const seenSources = new Set<string>([primary.source_id]);

    for (let j = i + 1; j < items.length; j++) {
      if (assigned[j]) continue;
      const candidate = items[j];
      // Only cluster stories across DIFFERENT sources
      if (seenSources.has(candidate.source_id)) continue;

      const { matched, shared } = matchStoryTokens(primaryTokens, tokenList[j]);
      if (matched) {
        assigned[j] = 1;
        seenSources.add(candidate.source_id);
        related.push(candidate);
        for (const t of shared) sharedSet.add(t);
      }
    }

    clusters.push({
      primary,
      related,
      sharedTokens: [...sharedSet].slice(0, 4),
    });
  }

  return clusters;
}
