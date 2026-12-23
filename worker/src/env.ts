/** Shared Worker environment bindings. */
export interface Env {
  DB: D1Database;
  FIREBASE_API_KEY: string;
  FIREBASE_PROJECT_ID: string;
  /**
   * v3.0 — مزوّد واحد: https://api-inference.modelscope.ai/v1 (ModelScope
   * API-Inference، بروتوكول متوافق مع OpenAI). إعداد عام قابل للفحص،
   * ليس سراً؛ المفتاح وحده هو السر (GEMO_API_KEY).
   */
  GEMO_BASE_URL: string;
  /** Provider key — Worker secret only, never in a file, log or response. */
  GEMO_API_KEY: string;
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
