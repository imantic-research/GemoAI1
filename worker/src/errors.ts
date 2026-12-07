// Gemo Worker — upstream (MiMo) error classification.
//
// ROOT FIX (v1.48.5, user requirement #6): upstream provider failures used to be
// forwarded verbatim with their original HTTP status — a dead MiMo key surfaced as
// a bare 401 that the client misread as "Gemo session expired", trapping users in
// a sign-in-again loop while Firebase was perfectly healthy.
//
// Contract:
//  - Worker-auth rejections (Firebase ID token problems) keep type `auth_session`.
//  - Upstream provider failures get type `provider_*` + a message that names the
//    real cause and the upstream status. They NEVER look like auth_session, so the
//    client shows "the provider rejected the request" instead of demanding re-login.
//  - The MIMO_API_KEY value never appears in any message or log.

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
}

/**
 * Classify an upstream failure into an honest, machine-readable payload.
 * `upstreamBody` is truncated and key-scrubbed before being attached.
 */
export const classifyUpstreamFailure = (
  upstreamStatus: number,
  upstreamBody: string | null,
): ProviderFailure => {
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
      kind = upstreamStatus >= 500 ? 'provider_error' : 'provider_error';
      clientStatus = 502;
      break;
  }

  const detail = sanitizeUpstreamDetail(upstreamBody);
  const base = kindMessage(kind);
  return {
    kind,
    message: detail ? `${base} Provider said: ${detail}` : base,
    status: clientStatus,
    upstreamStatus,
  };
};

/** Extract a short, safe excerpt of the upstream error body (no key material).
 *  v1.48.6: exported — the provider-test proxy reuses the same scrubbing contract. */
export const sanitizeUpstreamDetail = (body: string | null): string | null => {
  if (!body) return null;
  const scrubbed = body
    .replace(/tp-[A-Za-z0-9]+/g, 'tp-***')
    .replace(/sk-[A-Za-z0-9]+/g, 'sk-***')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***');
  const clipped = scrubbed.trim().slice(0, 300);
  return clipped.length > 0 ? clipped : null;
};

/** Uniform JSON error response for provider failures. */
export const providerErrorResponse = (failure: ProviderFailure): Response =>
  new Response(
    JSON.stringify({
      error: {
        message: failure.message,
        type: providerErrorType(failure.kind),
        code: failure.status,
        upstream_status: failure.upstreamStatus,
      },
    }),
    {
      status: failure.status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    },
  );
