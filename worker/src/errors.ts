export type ProviderErrorKind =
  | 'provider_unconfigured'
  | 'provider_auth'
  | 'provider_forbidden'
  | 'provider_insufficient_balance'
  | 'provider_rate_limited'
  | 'provider_content_filter'
  | 'provider_error';

/** Machine-readable `error.type` for each kind (client switches on these). */
export const providerErrorType = (kind: ProviderErrorKind): string => kind;

/** Human-readable prefix that names the real culprit (upstream provider). */
const kindMessage = (kind: ProviderErrorKind): string => {
  switch (kind) {
    case 'provider_unconfigured':
      return 'The model provider is not configured on the server (missing upstream API key). Gemo Cloud cannot reach the model pool until an upstream key is set.';
    case 'provider_auth':
      return 'The model provider rejected its API key (upstream 401). This is a provider-key problem, not your Gemo session — your login is fine.';
    case 'provider_forbidden':
      return 'The model provider refused access (upstream 403): key restricted or region not served. This is a provider problem, not your Gemo session.';
    case 'provider_insufficient_balance':
      return 'The model provider reports insufficient balance/credits (upstream 402). Top up the provider account or renew the token plan.';
    case 'provider_rate_limited':
      return 'The model provider is rate-limiting requests (upstream 429): quota or plan limit reached. Retry later or upgrade the plan.';
    case 'provider_content_filter':
      return 'The model provider blocked this request (content filter). No retry will change the outcome.';
    case 'provider_error':
      return 'The model provider failed to answer (upstream server error). This is a provider outage, not your Gemo session.';
  }
};

export interface ProviderFailure {
  kind: ProviderErrorKind;
  /** Client-facing message (includes the kind message + upstream detail when useful) */
  message: string;
  /** HTTP status to hand back to the client for the WRAPPED error */
  status: number;
  /** Upstream status, surfaced for diagnostics */
  upstreamStatus: number;
  /** R11 — upstream Retry-After (seconds) when the provider said how long to wait. */
  retryAfterSeconds?: number;
}

export const classifyUpstreamFailure = (
  upstreamStatus: number,
  upstreamBody: string | null,
  options: { retryAfterSeconds?: number | null } = {},
): ProviderFailure => {
  // Coarena Model API sends structured codes on a 400 (verified live
  // 2026-12-24): model_region_restricted — the requested model is not served
  // in the Worker egress region. It is an access refusal, not a server fault,
  // so it must be classified honestly as provider_forbidden, not
  // provider_error (which would read as a provider outage).
  const bodyCode = extractErrorCode(upstreamBody);
  if (upstreamStatus === 400 && bodyCode === 'model_region_restricted') {
    const detail = sanitizeUpstreamDetail(upstreamBody);
    return {
      kind: 'provider_forbidden',
      message:
        'The model provider refused access: this model is not available in the server region on the Coarena Model API. ' +
        'Pick another model in the selector — this is a provider-side region policy, not your Gemo session.' +
        (detail ? ` Provider said: ${detail}` : ''),
      status: 502,
      upstreamStatus,
    };
  }

  let kind: ProviderErrorKind;
  let clientStatus: number;
  switch (upstreamStatus) {
    case 401:
    case 403:
      // 401 = invalid/expired provider key; 403 = restricted key/region.
      kind = upstreamStatus === 401 ? 'provider_auth' : 'provider_forbidden';
      // 502 tells the client "the thing behind Gemo Cloud failed" — the client
      // itself is authenticated and must NOT be pushed to re-login.
      clientStatus = 502;
      break;
    case 402:
      kind = 'provider_insufficient_balance';
      clientStatus = 402;
      break;
    case 421:
      kind = 'provider_content_filter';
      clientStatus = 422;
      break;
    case 429:
      kind = 'provider_rate_limited';
      clientStatus = 429;
      break;
    default:
      kind = 'provider_error';
      clientStatus = 502;
      break;
  }

  const detail = sanitizeUpstreamDetail(upstreamBody);
  const base = kindMessage(kind);
  const retryAfterSeconds =
    typeof options.retryAfterSeconds === 'number' &&
    Number.isFinite(options.retryAfterSeconds) &&
    options.retryAfterSeconds > 0
      ? options.retryAfterSeconds
      : undefined;
  return {
    kind,
    message: detail ? `${base} Provider said: ${detail}` : base,
    status: clientStatus,
    upstreamStatus,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
};

export const sanitizeUpstreamDetail = (body: string | null): string | null => {
  if (!body) return null;
  const scrubbed = body
    .replace(/tp-[A-Za-z0-9]+/g, 'tp-***')
    .replace(/sk-[A-Za-z0-9]+/g, 'sk-***')
    .replace(/coa-[A-Za-z0-9]+/g, 'coa-***')
    .replace(/ms-[A-Za-z0-9]+/g, 'ms-***')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***');
  const clipped = scrubbed.trim().slice(0, 300);
  return clipped.length > 0 ? clipped : null;
};

/** Extract `error.code` from a JSON upstream body (null when absent). */
export const extractErrorCode = (body: string | null): string | null => {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown } };
    const code = parsed?.error?.code;
    return typeof code === 'string' && code.trim() ? code.trim() : null;
  } catch {
    return null;
  }
};

/** Uniform JSON error response for provider failures. */
export const providerErrorResponse = (failure: ProviderFailure): Response => {
  const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
  const retryAfterSeconds =
    typeof failure.retryAfterSeconds === 'number' && Number.isFinite(failure.retryAfterSeconds)
      ? Math.max(1, Math.ceil(failure.retryAfterSeconds))
      : undefined;
  if (retryAfterSeconds !== undefined && failure.status === 429) {
    // R11 — the client waits the real upstream window (bounded by its own cap),
    // instead of an exponential guess that overshoots a short burst limit.
    headers['Retry-After'] = String(retryAfterSeconds);
  }
  return new Response(
    JSON.stringify({
      error: {
        message: failure.message,
        type: providerErrorType(failure.kind),
        code: failure.status,
        upstream_status: failure.upstreamStatus,
        ...(retryAfterSeconds !== undefined ? { retry_after: retryAfterSeconds } : {}),
      },
    }),
    {
      status: failure.status,
      headers,
    },
  );
};
