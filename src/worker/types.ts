// Augmented runtime Env combining generated Cloudflare bindings from `wrangler types`
// with optional Cloudflare Workers Secrets (never stored in wrangler.jsonc)
export interface WorkerEnv extends Env {
  GEMINI_API_KEY?: string;
  THREADS_ACCESS_TOKEN?: string;
  THREADS_APP_SECRET?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  THREADS_USER_ID?: string;
  ADMIN_PASSWORD?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  CF_ACCESS_ALLOWED_EMAIL?: string;
  R2_PUBLIC_BASE_URL?: string;
  AMAZON_CREDENTIAL_ID?: string;
  AMAZON_CREDENTIAL_SECRET?: string;
  AMAZON_PARTNER_TAG?: string;
  SERPAPI_API_KEY?: string;
  HASDATA_API_KEY?: string;
}
