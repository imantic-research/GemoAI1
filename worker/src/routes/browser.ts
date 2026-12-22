import {
  BROWSER_RUN_COST_TOKENS,
  browserRunConfigured,
  parseBrowserRunRequest,
  runBrowserAction,
} from '../browserRun';
import type { Env } from '../env';
import { errorPayload, json, requireAuth } from '../http';
import { recordUsage } from '../quota';

/** POST /v1/browser-run — authenticated Browser Run proxy. */
export const handleBrowserRunRoute = async (request: Request, env: Env): Promise<Response> => {
  const user = await requireAuth(request, env);

  const options = { accountId: env.CF_ACCOUNT_ID ?? '', apiToken: env.BROWSER_RUN_API_TOKEN ?? '' };
  if (!browserRunConfigured(options)) {
    return errorPayload(
      'Browser Run is not configured on the Worker yet: set the CF_ACCOUNT_ID variable and the BROWSER_RUN_API_TOKEN secret (a Cloudflare API token with "Browser Run - Edit" permission), then retry.',
      'browser_run_unconfigured',
      501,
    );
  }

  let parsed: { action: 'screenshot' | 'markdown' | 'content'; url: string };
  try {
    parsed = await parseBrowserRunRequest(request);
  } catch (error) {
    return errorPayload(
      error instanceof Error ? error.message : 'Invalid Browser Run request',
      'bad_request',
      400,
    );
  }

  try {
    const result = await runBrowserAction(options, parsed.action, parsed.url, request.signal);
    await recordUsage(env.DB, user.uid, BROWSER_RUN_COST_TOKENS, 0).catch(() => undefined);
    return json({
      action: parsed.action,
      url: parsed.url,
      data: result.data,
      binary: result.binary,
      content_type: result.contentType,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Browser Run failed';
    return errorPayload(message, 'browser_run_error', 502);
  }
};
