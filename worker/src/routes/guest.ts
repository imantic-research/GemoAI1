import type { Env } from '../env';
import {
  GUEST_CREDENTIAL_HEADER,
  GUEST_CREDENTIAL_RENEW_AFTER_MS,
  guestCredentialAvailable,
  issueGuestCredential,
  verifyGuestCredential,
} from '../guestCredential';
import { errorPayload, json } from '../http';
import { checkRateLimit } from '../rateLimit';

const limited = (retryAfterSeconds: number): Response =>
  json(
    {
      error: {
        message:
          'Too many new devices requested a guest credential from this network. ' +
          'The app keeps working under the shared network identity; try again later for a per-device identity.',
        type: 'rate_limited',
        code: 429,
      },
    },
    429,
    { 'Retry-After': String(Math.max(1, retryAfterSeconds)) },
  );

/**
 * POST /v1/guest-credential — issue (or confirm) the guest device credential.
 *
 * Contract:
 *  - Firebase deployments do not issue guest credentials (403 guest_mode_disabled).
 *  - A request that already carries a valid, not-yet-renewable credential gets it
 *    confirmed without consuming issuance budget (validate-only path).
 *  - Otherwise a new credential is issued, rate-limited per client IP with a
 *    one-minute burst window and a rolling UTC-day window (rateLimit.ts).
 *  - Response: { credential, expiresAt, renewAfter, valid: true }.
 *    The client sends `credential` back on every API call as X-Gemo-Device.
 */
export const handleGuestCredential = async (request: Request, env: Env): Promise<Response> => {
  if (env.FIREBASE_API_KEY?.trim()) {
    return errorPayload(
      'This deployment uses signed-in accounts; guest credentials are not issued.',
      'guest_mode_disabled',
      403,
    );
  }
  if (!guestCredentialAvailable(env)) {
    return errorPayload(
      'Guest credentials are unavailable on this deployment. Requests continue under the per-network guest identity.',
      'guest_credential_unavailable',
      503,
    );
  }

  const presented = request.headers.get(GUEST_CREDENTIAL_HEADER)?.trim();
  const now = Date.now();
  if (presented) {
    const verdict = await verifyGuestCredential(env, presented, now);
    if (verdict.ok && now < verdict.claims.iat + GUEST_CREDENTIAL_RENEW_AFTER_MS) {
      return json({
        credential: presented,
        expiresAt: verdict.claims.exp,
        renewAfter: verdict.claims.iat + GUEST_CREDENTIAL_RENEW_AFTER_MS,
        valid: true,
      });
    }
  }

  // Daily ceiling first: a network that exhausted it should not also burn its burst window.
  const daily = await checkRateLimit(env, request, 'guest-credential-day', null, now);
  if (!daily.allowed) return limited(daily.retryAfterSeconds);
  const burst = await checkRateLimit(env, request, 'guest-credential', null, now);
  if (!burst.allowed) return limited(burst.retryAfterSeconds);

  const issued = await issueGuestCredential(env, now);
  if (!issued) {
    return errorPayload(
      'Guest credentials are unavailable on this deployment. Requests continue under the per-network guest identity.',
      'guest_credential_unavailable',
      503,
    );
  }
  return json({ credential: issued.credential, expiresAt: issued.claims.exp, renewAfter: issued.renewAfter, valid: true });
};
