/**
 * v3.9 — Guest device credential (اعتماد جهاز الضيف).
 *
 * Root problem this replaces: guest identity was derived from
 * `IP + User-Agent`, so any client could mint a fresh identity (and a fresh
 * daily token budget) by changing one header. Nothing bound a guest to a
 * stable, server-recognised identity.
 *
 * Design — a stateless, HMAC-signed credential issued once per device:
 *  - `POST /v1/guest-credential` issues `gguest1.<payload>.<signature>` where
 *    payload = { v, iat, exp, jti } and the signature is
 *    HMAC-SHA256(key, "gguest1.<payload>"). The random `jti` IS the identity:
 *    uid = "guest:" + sha256(jti)[0:24]. No device data ever leaves the device.
 *  - Issuance is rate-limited per client IP (burst + daily window) in
 *    rateLimit.ts, so one network cannot multiply identities.
 *  - Every later request presents it in `X-Gemo-Device`; verification is a
 *    pure HMAC check (no D1 read on the hot path).
 *  - A missing, malformed or expired credential falls back to the legacy
 *    guest identity keyed by IP ONLY (the User-Agent no longer takes part),
 *    so old clients keep working and the old bypass stays closed.
 *  - The signing key is the Worker secret `GUEST_CREDENTIAL_SECRET` when set;
 *    otherwise a sub-key derived from `GEMO_API_KEY` with HKDF-SHA256 (domain
 *    separated, so the provider key itself is never used as an HMAC key and
 *    never appears in any output). Rotating the source secret simply issues
 *    every guest a new identity on their next visit.
 */
import type { Env } from './env';

export const GUEST_CREDENTIAL_HEADER = 'X-Gemo-Device';
export const GUEST_CREDENTIAL_PREFIX = 'gguest1.';
/** A credential stays valid for 90 days; clients renew after GUEST_CREDENTIAL_RENEW_AFTER_MS. */
export const GUEST_CREDENTIAL_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const GUEST_CREDENTIAL_RENEW_AFTER_MS = 60 * 24 * 60 * 60 * 1000;
/** Tolerated clock skew when checking iat/exp (seconds). */
const CLOCK_SKEW_MS = 60 * 1000;
/** jti: 16 random bytes → 22 base64url characters. */
const JTI_BYTES = 16;
const MAX_CREDENTIAL_LENGTH = 512;

export interface GuestCredentialClaims {
  v: 1;
  /** Issued at (epoch ms). */
  iat: number;
  /** Expires at (epoch ms). */
  exp: number;
  /** Random credential id — the guest identity. */
  jti: string;
}

export type GuestEnv = Pick<Env, 'GUEST_CREDENTIAL_SECRET' | 'GEMO_API_KEY'>;

const encoder = new TextEncoder();

const base64UrlEncode = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const base64UrlDecode = (text: string): Uint8Array | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
};

const hex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** Constant-time comparison of two same-length byte sequences. */
const timingSafeEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a[index] ^ b[index];
  return diff === 0;
};

const keyCache = new Map<string, Promise<CryptoKey>>();

/** Non-reversible fingerprint for the cache key — the secret itself is never a Map key. */
const fingerprint = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
};

/**
 * The HMAC key: the dedicated secret, or an HKDF sub-key of the provider key
 * (salt + info domain-separate it from every other use of that key).
 */
const signingKey = (env: GuestEnv): Promise<CryptoKey> | null => {
  const dedicated = env.GUEST_CREDENTIAL_SECRET?.trim();
  const fallback = env.GEMO_API_KEY?.trim();
  const source = dedicated || fallback;
  if (!source) return null;
  const cacheKey = `${dedicated ? 'secret' : 'derived'}:${source.length}:${fingerprint(source)}`;
  let key = keyCache.get(cacheKey);
  if (!key) {
    key = (async () => {
      if (dedicated) {
        return crypto.subtle.importKey('raw', encoder.encode(dedicated), { name: 'HMAC', hash: 'SHA-256' }, false, [
          'sign',
          'verify',
        ]);
      }
      const ikm = await crypto.subtle.importKey('raw', encoder.encode(source), 'HKDF', false, ['deriveBits']);
      const derived = await crypto.subtle.deriveBits(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: encoder.encode('gemo-guest-credential-v1'),
          info: encoder.encode('hmac-signing-key'),
        },
        ikm,
        256,
      );
      return crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    })();
    keyCache.set(cacheKey, key);
    // Bound the cache: a Worker isolate sees very few distinct secrets.
    if (keyCache.size > 8) keyCache.delete(keyCache.keys().next().value as string);
  }
  return key;
};

export const guestCredentialAvailable = (env: GuestEnv): boolean =>
  Boolean(env.GUEST_CREDENTIAL_SECRET?.trim() || env.GEMO_API_KEY?.trim());

const sign = async (key: CryptoKey, data: string): Promise<string> => {
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return base64UrlEncode(new Uint8Array(signature));
};

export interface IssuedGuestCredential {
  credential: string;
  claims: GuestCredentialClaims;
  /** When the client should ask for a fresh one (epoch ms). */
  renewAfter: number;
}

export const issueGuestCredential = async (
  env: GuestEnv,
  now = Date.now(),
  random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(JTI_BYTES)),
): Promise<IssuedGuestCredential | null> => {
  const key = await signingKey(env);
  if (!key) return null;
  const claims: GuestCredentialClaims = {
    v: 1,
    iat: now,
    exp: now + GUEST_CREDENTIAL_TTL_MS,
    jti: base64UrlEncode(random()),
  };
  const payload = base64UrlEncode(encoder.encode(JSON.stringify(claims)));
  const signingInput = `${GUEST_CREDENTIAL_PREFIX}${payload}`;
  const credential = `${signingInput}.${await sign(key, signingInput)}`;
  return { credential, claims, renewAfter: now + GUEST_CREDENTIAL_RENEW_AFTER_MS };
};

export type GuestCredentialVerdict =
  | { ok: true; claims: GuestCredentialClaims }
  | { ok: false; reason: 'malformed' | 'expired' | 'not_yet_valid' | 'bad_signature' };

export const verifyGuestCredential = async (
  env: GuestEnv,
  credential: string,
  now = Date.now(),
): Promise<GuestCredentialVerdict> => {
  if (typeof credential !== 'string' || credential.length > MAX_CREDENTIAL_LENGTH) {
    return { ok: false, reason: 'malformed' };
  }
  const firstDot = credential.indexOf('.');
  const lastDot = credential.lastIndexOf('.');
  if (firstDot === -1 || lastDot === firstDot || !credential.startsWith(GUEST_CREDENTIAL_PREFIX)) {
    return { ok: false, reason: 'malformed' };
  }
  const payloadText = credential.slice(firstDot + 1, lastDot);
  const signatureText = credential.slice(lastDot + 1);
  const payloadBytes = base64UrlDecode(payloadText);
  const signatureBytes = base64UrlDecode(signatureText);
  if (!payloadBytes || !signatureBytes || signatureBytes.length !== 32) {
    return { ok: false, reason: 'malformed' };
  }
  let parsed: Partial<GuestCredentialClaims> | null = null;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<GuestCredentialClaims>;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (
    !parsed ||
    parsed.v !== 1 ||
    typeof parsed.jti !== 'string' ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(parsed.jti) ||
    typeof parsed.iat !== 'number' ||
    typeof parsed.exp !== 'number' ||
    !Number.isFinite(parsed.iat) ||
    !Number.isFinite(parsed.exp)
  ) {
    return { ok: false, reason: 'malformed' };
  }
  if (parsed.exp <= now) return { ok: false, reason: 'expired' };
  if (parsed.iat > now + CLOCK_SKEW_MS) return { ok: false, reason: 'not_yet_valid' };
  if (parsed.exp - parsed.iat > GUEST_CREDENTIAL_TTL_MS + CLOCK_SKEW_MS) {
    // A payload claiming a longer life than the policy allows was not issued by us.
    return { ok: false, reason: 'malformed' };
  }
  const key = await signingKey(env);
  if (!key) return { ok: false, reason: 'bad_signature' };
  const expected = await sign(key, credential.slice(0, lastDot));
  const expectedBytes = base64UrlDecode(expected);
  if (!expectedBytes || !timingSafeEqual(expectedBytes, signatureBytes)) {
    return { ok: false, reason: 'bad_signature' };
  }
  return { ok: true, claims: parsed as GuestCredentialClaims };
};

/** The stable guest uid for a verified credential (or for the legacy IP fallback). */
export const guestUidFor = async (seed: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`gemo-guest:${seed}`));
  return `guest:${hex(new Uint8Array(digest)).slice(0, 24)}`;
};
