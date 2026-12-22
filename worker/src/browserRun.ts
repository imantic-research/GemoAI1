import { timeoutSignal, type TimeoutSignal } from './abort';
import { BROWSER_RUN_MAX_URL_LENGTH, BROWSER_RUN_TIMEOUT_MS } from './limits';

export type BrowserRunAction = 'screenshot' | 'markdown' | 'content';

const ALLOWED_ACTIONS: readonly BrowserRunAction[] = ['screenshot', 'markdown', 'content'];

/** Flat quota cost per Browser Run call (tokens against the daily allowance) */
export const BROWSER_RUN_COST_TOKENS = 1_500;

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

const upstreamFailure = (signal: AbortSignal | undefined, scope: TimeoutSignal): Error => {
  if (signal?.aborted) return new Error('Browser Run request was cancelled');
  if (scope.timedOut()) return new Error('Browser Run upstream timed out');
  return new Error('Browser Run upstream could not be reached');
};

export const runBrowserAction = async (
  options: BrowserRunOptions,
  action: BrowserRunAction,
  url: string,
  signal?: AbortSignal,
): Promise<BrowserRunResult> => {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    options.accountId,
  )}/browser-run/${action}`;

  // The timeout covers the whole exchange: connect, upstream body, and
  // screenshot/text decoding. Client cancel propagates through the parent signal.
  const scope = timeoutSignal(signal, BROWSER_RUN_TIMEOUT_MS);
  try {
    let upstream: Response;
    try {
      upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url }),
        signal: scope.signal,
      });
    } catch {
      throw upstreamFailure(signal, scope);
    }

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
      let buffer: ArrayBuffer;
      try {
        buffer = await upstream.arrayBuffer();
      } catch {
        throw upstreamFailure(signal, scope);
      }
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

    let text: string;
    try {
      text = await upstream.text();
    } catch {
      throw upstreamFailure(signal, scope);
    }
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
  } finally {
    scope.cleanup();
  }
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
  if (rawUrl.length > BROWSER_RUN_MAX_URL_LENGTH) {
    throw new Error(`url exceeds ${BROWSER_RUN_MAX_URL_LENGTH} characters`);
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
