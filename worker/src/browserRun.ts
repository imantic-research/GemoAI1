// Gemo Worker — Cloudflare Browser Run proxy (v1.48.5).
//
// The user asked for Browser Run support inside the Gemo project. Browser Run is
// Cloudflare's headless-browser product (REST API + Workers bindings). This route
// proxies three quick actions (screenshot / markdown / content) so the SPA can use
// them without ever holding a Cloudflare token in the browser:
//
//   POST /v1/browser-run { action, url }  →  { data: base64|text, content_type }
//
// Auth: the caller's Firebase ID token (same as every other /v1 route). Upstream
// auth uses the BROWSER_RUN_API_TOKEN Worker secret — a dedicated Cloudflare API
// token with "Browser Run - Edit" permission. Cost control: every call is charged
// against the caller's daily token quota (flat BROWSER_RUN_COST_TOKENS) and the
// URL must be http(s). The account id comes from the CF_ACCOUNT_ID var.
//
// Live-verified REST shape on 2026-12-06:
//   https://api.cloudflare.com/client/v4/accounts/{account_id}/browser-run/{action}
//   Authorization: Bearer <API token>   body: {"url": "..."}
// Non-2xx upstream answers are passed back as honest provider errors (type
// provider_error family) — never misread as auth failures.

export type BrowserRunAction = 'screenshot' | 'markdown' | 'content';

const ALLOWED_ACTIONS: readonly BrowserRunAction[] = ['screenshot', 'markdown', 'content'];

/** Flat quota cost per Browser Run call (tokens against the daily allowance) */
export const BROWSER_RUN_COST_TOKENS = 1_500;

const MAX_URL_LENGTH = 2_000;

export interface BrowserRunOptions {
  accountId: string;
  apiToken: string;
}

export const browserRunConfigured = (options: Partial<BrowserRunOptions>): boolean =>
  Boolean(options.accountId && options.apiToken);

export interface BrowserRunResult {
  /** base64 (screenshot) or text (markdown/content) payload */
  data: string;
  binary: boolean;
  contentType: string;
}

/**
 * Call the Browser Run REST API. Returns the raw payload; HTTP failures are
 * converted into an honest Error carrying the upstream status + excerpt.
 */
export const runBrowserAction = async (
  options: BrowserRunOptions,
  action: BrowserRunAction,
  url: string,
): Promise<BrowserRunResult> => {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    options.accountId,
  )}/browser-run/${action}`;

  const upstream = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ url }),
  });

  if (!upstream.ok) {
    const text = (await upstream.text().catch(() => '')) || '';
    const excerpt = text
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
      .slice(0, 300);
    throw new Error(
      `Browser Run upstream error ${upstream.status}: ${excerpt || upstream.statusText}`,
    );
  }

  const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream';
  if (action === 'screenshot') {
    const buffer = await upstream.arrayBuffer();
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return {
      data: btoa(binary),
      binary: true,
      contentType: contentType.startsWith('image/') ? contentType : 'image/png',
    };
  }

  const text = await upstream.text();
  // The REST envelope for text actions is {"success":true,"result":"..."} — unwrap
  // when present, otherwise return the body as-is.
  try {
    const parsed = JSON.parse(text) as { success?: boolean; result?: unknown };
    if (parsed && typeof parsed.success === 'boolean' && typeof parsed.result === 'string') {
      return { data: parsed.result, binary: false, contentType: 'text/plain; charset=utf-8' };
    }
  } catch {
    /* not an envelope — raw text */
  }
  return { data: text, binary: false, contentType };
};

/** Validate the caller's request body. Throws Error with a user-safe message. */
export const parseBrowserRunRequest = async (request: Request): Promise<{
  action: BrowserRunAction;
  url: string;
}> => {
  const body = (await request.json().catch(() => null)) as
    | { action?: unknown; url?: unknown }
    | null;
  const action = typeof body?.action === 'string' ? (body.action as BrowserRunAction) : 'screenshot';
  if (!ALLOWED_ACTIONS.includes(action)) {
    throw new Error(`Unknown Browser Run action "${action}" — allowed: ${ALLOWED_ACTIONS.join(', ')}`);
  }
  const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
  if (!rawUrl) {
    throw new Error('url is required');
  }
  if (rawUrl.length > MAX_URL_LENGTH) {
    throw new Error(`url exceeds ${MAX_URL_LENGTH} characters`);
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('url is not a valid absolute URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('only http(s) URLs are supported');
  }
  return { action, url: parsed.toString() };
};
