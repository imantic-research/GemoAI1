/** Shared Worker environment bindings. */
export interface Env {
  DB: D1Database;
  FIREBASE_API_KEY: string;
  FIREBASE_PROJECT_ID: string;
  /**
   * v3.2 — مزوّدان حيّان:
   *   Coarena   https://coarena.ai/api/v1              (سرّ GEMO_API_KEY)
   *   ModelScope https://api-inference.modelscope.ai/v1 (سرّ GEMO_SCOPE_KEY)
   * الإعدادان العامان قابلان للفحص وليسا سراً؛ المفاتيح وحدها أسرار.
   */
  GEMO_BASE_URL: string;
  /** Provider key (Coarena) — Worker secret only, never in a file, log or response. */
  GEMO_API_KEY: string;
  /** ModelScope API-Inference base URL (public, OpenAI-compatible protocol). */
  GEMO_SCOPE_BASE_URL: string;
  /** ModelScope token — Worker secret only (deepseek/qwen models route here). */
  GEMO_SCOPE_KEY: string;
  /**
   * v3.9 — signing key for guest device credentials (X-Gemo-Device). Optional:
   * when unset, an HKDF sub-key of GEMO_API_KEY is used, so guest identity
   * works on every deployment; set it to rotate guest identities independently
   * of the provider key.
   */
  GUEST_CREDENTIAL_SECRET?: string;
  CF_ACCOUNT_ID?: string;
  BROWSER_RUN_API_TOKEN?: string;
  ADMIN_TOKEN?: string;
  /** Comma-separated extra origins allowed to call /v1 (unset = same-origin). */
  ALLOWED_ORIGINS?: string;
  /** Reported by /version so a deploy can be identified without guesswork. */
  GEMO_VERSION?: string;
  /** Deployment environment (production/preview/staging) — isolates rate-limit keys and reported version. */
  ENVIRONMENT?: string;
  ASSETS?: { fetch(request: Request): Promise<Response> };
}
