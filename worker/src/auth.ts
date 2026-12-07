// Gemo Worker — Firebase ID token verification.
//
// Tokens are verified by calling Google's identitytoolkit accounts:lookup with
// the project's public web API key. Google validates the token signature and
// revocation state server-side, so the Worker never needs to pin JWKS keys.
// Results are cached in memory (per isolate) keyed by the token itself, with a
// TTL safely below the 1h token lifetime.

export interface FirebaseUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoUrl: string | null;
}

interface CacheEntry {
  user: FirebaseUser;
  expiresAt: number;
}

const CACHE_TTL_MS = 50 * 60 * 1000; // token lifetime is 60min; refresh sooner.
const MAX_CACHE_ENTRIES = 2048;
const cache = new Map<string, CacheEntry>();

export class AuthError extends Error {
  readonly status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}

export const extractBearerToken = (request: Request): string => {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) throw new AuthError('Missing bearer token');
  return match[1].trim();
};

export const verifyFirebaseIdToken = async (
  apiKey: string,
  idToken: string,
): Promise<FirebaseUser> => {
  const hit = cache.get(idToken);
  const now = Date.now();
  if (hit && hit.expiresAt > now) return hit.user;

  const response = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    },
  );
  const payload = await response.json().catch(() => null) as {
    users?: Array<{
      localId?: string;
      email?: string;
      displayName?: string;
      photoUrl?: string;
    }>;
    error?: { message?: string };
  } | null;

  const record = payload?.users?.[0];
  if (!response.ok || !record?.localId) {
    const reason = payload?.error?.message ?? `lookup_failed_${response.status}`;
    throw new AuthError(`Invalid Firebase ID token: ${reason}`);
  }

  const user: FirebaseUser = {
    uid: record.localId,
    email: record.email ?? null,
    displayName: record.displayName ?? null,
    photoUrl: record.photoUrl ?? null,
  };
  cache.set(idToken, { user, expiresAt: now + CACHE_TTL_MS });
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return user;
};
