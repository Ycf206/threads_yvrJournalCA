const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Cache public Cloudflare Access JWKS & imported read-only RS256 CryptoKeys per teamDomain
// (5 min TTL, with 60s refetch cooldown on unknown `kid` to prevent refetch/CPU DoS). Never stores user/request state.
const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;
const JWKS_REFETCH_COOLDOWN_MS = 60 * 1000;
interface CachedTeamJwks {
  fetchedAt: number;
  expiresAt: number;
  keys: JwkKey[];
  imported: Map<string, CryptoKey>;
}
const teamJwksCache = new Map<string, CachedTeamJwks>();

export interface AccessJwtPayload {
  aud?: string | string[];
  email?: string;
  exp?: number;
  iat?: number;
  nbf?: number;
  iss?: string;
  sub?: string;
  type?: string;
  common_name?: string;
}

export interface AccessVerifyConfig {
  teamDomain: string;
  audience: string;
  allowedEmails?: string;
}

export interface AccessVerifyResult {
  ok: boolean;
  email?: string | null;
  subject?: string | null;
  error?: string;
}

export function normalizeAccessTeamDomain(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function parseAllowedEmails(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  return raw
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const bytes = base64UrlToBytes(segment);
    return JSON.parse(decoder.decode(bytes)) as T;
  } catch {
    return null;
  }
}

export interface JwkKey extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

async function getImportedRsaKey(
  jwk: JwkKey,
  cacheMap?: Map<string, CryptoKey>
): Promise<CryptoKey | null> {
  if (jwk.kty !== "RSA") return null;
  const cacheKey = jwk.kid || (jwk.n ? `n:${jwk.n.slice(0, 24)}` : "");
  if (cacheMap && cacheKey) {
    const existing = cacheMap.get(cacheKey);
    if (existing) return existing;
  }
  try {
    const imported = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    if (cacheMap && cacheKey) {
      cacheMap.set(cacheKey, imported);
    }
    return imported;
  } catch {
    return null;
  }
}

type ParsedAccessJwt =
  | {
      ok: true;
      headerSeg: string;
      payloadSeg: string;
      sigSeg: string;
      header: { alg?: string; kid?: string };
      payload: AccessJwtPayload;
    }
  | { ok: false; error: string };

/**
 * Validates inexpensive JWT structure & claims (alg, exp, nbf, iss, aud, allowedEmails)
 * BEFORE triggering any remote JWKS fetch or RSA signature verification.
 */
function parseAndValidateAccessJwtClaims(
  token: string,
  config: AccessVerifyConfig,
  nowSec: number
): ParsedAccessJwt {
  const parts = token.trim().split(".");
  if (parts.length !== 3) {
    return { ok: false, error: "無效的 Cloudflare Access JWT 格式" };
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerSeg);
  const payload = decodeBase64UrlJson<AccessJwtPayload>(payloadSeg);

  if (!header || !payload) {
    return { ok: false, error: "無法解析 Cloudflare Access JWT 內容" };
  }

  if (header.alg !== "RS256") {
    return { ok: false, error: `不支援的 JWT 簽章演算法 (${header.alg ?? "unknown"})` };
  }

  // 1. Validate expiration & not-before (30s clock skew leeway)
  if (typeof payload.exp !== "number" || nowSec >= payload.exp + 30) {
    return { ok: false, error: "Cloudflare Access 憑證已過期，請重新整理頁面登入" };
  }
  if (typeof payload.nbf === "number" && nowSec + 30 < payload.nbf) {
    return { ok: false, error: "Cloudflare Access 憑證尚未生效" };
  }

  // 2. Validate issuer (Team Domain)
  const expectedIssuer = normalizeAccessTeamDomain(config.teamDomain).toLowerCase();
  const tokenIssuer = String(payload.iss ?? "").trim().replace(/\/+$/, "").toLowerCase();
  if (!expectedIssuer || tokenIssuer !== expectedIssuer) {
    return { ok: false, error: "Cloudflare Access JWT 簽發網域 (iss) 不符" };
  }

  // 3. Validate audience (AUD tag — Cloudflare Access sends `aud` as an array or string)
  const expectedAud = config.audience.trim();
  const audList = Array.isArray(payload.aud)
    ? payload.aud.map(String)
    : payload.aud
      ? [String(payload.aud)]
      : [];
  if (!expectedAud || !audList.includes(expectedAud)) {
    return { ok: false, error: "Cloudflare Access Application AUD 不符" };
  }

  // 4. Optional strict email allowlist check
  const allowedEmails = parseAllowedEmails(config.allowedEmails);
  const tokenEmail = (payload.email ?? "").trim().toLowerCase();
  if (allowedEmails.length > 0) {
    if (!tokenEmail || !allowedEmails.includes(tokenEmail)) {
      return {
        ok: false,
        error: `此帳號 (${tokenEmail || "unknown"}) 不在允許存取清單中`,
      };
    }
  }

  return { ok: true, headerSeg, payloadSeg, sigSeg, header, payload };
}

/**
 * Verifies a Cloudflare Access RS256 JWT against a provided set of JWKs.
 * Exported separately so unit tests can verify cryptographic signatures offline.
 */
export async function verifyAccessJwtWithJwks(
  token: string,
  jwks: JwkKey[],
  config: AccessVerifyConfig,
  nowSec: number = Math.floor(Date.now() / 1000),
  importedKeyCache?: Map<string, CryptoKey>
): Promise<AccessVerifyResult> {
  const parsed = parseAndValidateAccessJwtClaims(token, config, nowSec);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  const { headerSeg, payloadSeg, sigSeg, header, payload } = parsed;

  // 5. Verify RS256 cryptographic signature using strictly matching JWK(s) when `kid` is specified
  const hasKidInJwks = jwks.some((k) => Boolean(k.kid));
  const candidateKeys =
    header.kid && hasKidInJwks
      ? jwks.filter((k) => k.kid === header.kid || !k.kid)
      : jwks;

  if (candidateKeys.length === 0) {
    return { ok: false, error: "找不到對應的 Cloudflare Access 公鑰" };
  }

  let sigBytes: Uint8Array<ArrayBuffer>;
  try {
    sigBytes = base64UrlToBytes(sigSeg);
  } catch {
    return { ok: false, error: "JWT 簽章編碼無效" };
  }
  const signingInput = encoder.encode(`${headerSeg}.${payloadSeg}`);

  for (const jwk of candidateKeys) {
    const cryptoKey = await getImportedRsaKey(jwk, importedKeyCache);
    if (!cryptoKey) continue;
    try {
      const valid = await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        cryptoKey,
        sigBytes,
        signingInput
      );
      if (valid) {
        return {
          ok: true,
          email: payload.email ?? null,
          subject: payload.sub ?? null,
        };
      }
    } catch {
      // Try next matching key
    }
  }

  return { ok: false, error: "Cloudflare Access JWT 簽章驗證失敗" };
}

async function fetchTeamJwks(
  teamDomain: string
): Promise<{ ok: true; entry: CachedTeamJwks } | { ok: false; error: string }> {
  const certsUrl = `${teamDomain}/cdn-cgi/access/certs`;
  let resp: Response;
  try {
    resp = await fetch(certsUrl, {
      headers: { Accept: "application/json" },
      cf: { cacheTtl: 300, cacheEverything: true },
      signal: AbortSignal.timeout(8_000),
    } as RequestInit);
  } catch (err) {
    return {
      ok: false,
      error: `無法連線至 Cloudflare Access 公鑰服務：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!resp.ok) {
    return {
      ok: false,
      error: `無法取得 Cloudflare Access 公鑰 (HTTP ${resp.status})`,
    };
  }

  let keys: JwkKey[] = [];
  try {
    const json = (await resp.json()) as { keys?: JwkKey[] };
    keys = Array.isArray(json.keys) ? json.keys : [];
  } catch {
    return { ok: false, error: "Cloudflare Access 公鑰回應格式無效" };
  }

  const nowMs = Date.now();
  const entry: CachedTeamJwks = {
    fetchedAt: nowMs,
    expiresAt: nowMs + JWKS_CACHE_TTL_MS,
    keys,
    imported: new Map(),
  };
  teamJwksCache.set(teamDomain, entry);
  return { ok: true, entry };
}

/**
 * Fetches Cloudflare Access public JWKS from `<teamDomain>/cdn-cgi/access/certs`
 * (cached per teamDomain with cooldown-protected refresh on key rotation) and verifies the request's JWT.
 */
export async function verifyCloudflareAccessRequest(
  request: Request,
  config: AccessVerifyConfig,
  cookieToken?: string
): Promise<AccessVerifyResult> {
  const headerToken = request.headers.get("cf-access-jwt-assertion")?.trim();
  const token = headerToken || cookieToken?.trim();

  if (!token) {
    return {
      ok: false,
      error: "缺少 Cloudflare Access 驗證標頭 (Cf-Access-Jwt-Assertion)，請透過 Cloudflare Access 登入。",
    };
  }

  const teamDomain = normalizeAccessTeamDomain(config.teamDomain);
  if (!teamDomain) {
    return { ok: false, error: "CF_ACCESS_TEAM_DOMAIN 設定無效" };
  }

  // Validate cheap JWT claims BEFORE touching JWKS cache or making network subrequests
  const nowSec = Math.floor(Date.now() / 1000);
  const preCheck = parseAndValidateAccessJwtClaims(token, config, nowSec);
  if (!preCheck.ok) {
    return { ok: false, error: preCheck.error };
  }

  const tokenKid = preCheck.header.kid;
  const nowMs = Date.now();
  let cached = teamJwksCache.get(teamDomain);

  const hasValidCache = Boolean(cached && nowMs < cached.expiresAt);
  const kidMatched =
    hasValidCache && (!tokenKid || cached!.keys.some((k) => k.kid === tokenKid));
  const withinRefetchCooldown =
    hasValidCache && nowMs - cached!.fetchedAt < JWKS_REFETCH_COOLDOWN_MS;

  if (!hasValidCache || (!kidMatched && !withinRefetchCooldown)) {
    const fetched = await fetchTeamJwks(teamDomain);
    if (!fetched.ok) {
      return { ok: false, error: fetched.error };
    }
    cached = fetched.entry;
  }

  return verifyAccessJwtWithJwks(token, cached!.keys, config, nowSec, cached!.imported);
}
