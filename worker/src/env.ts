/** Shared Worker environment bindings. */
export interface Env {
  DB: D1Database;
  FIREBASE_API_KEY: string;
  FIREBASE_PROJECT_ID: string;
  /** Single provider base URL (public setting, not a secret). */
  GEMO_BASE_URL: string;
  /** Provider key — Worker secret only, never in a file, log or response. */
  GEMO_API_KEY: string;
  /**
   * v2.10 — the Jarvis channel (GPT-6 models via the Responses API).
   * Base URL is a public setting; the key is a Worker secret only.
   */
  JARVIS_BASE_URL?: string;
  JARVIS_API_KEY?: string;
  CF_ACCOUNT_ID?: string;
  BROWSER_RUN_API_TOKEN?: string;
  ADMIN_TOKEN?: string;
  /** Comma-separated extra origins allowed to call /v1 (unset = same-origin). */
  ALLOWED_ORIGINS?: string;
  /** Reported by /version so a deploy can be identified without guesswork. */
  GEMO_VERSION?: string;
  ASSETS?: { fetch(request: Request): Promise<Response> };
}
