import { timeoutSignal } from './abort';
import { AUTH_CACHE_MAX_ENTRIES, AUTH_CACHE_TTL_MS, FIREBASE_LOOKUP_TIMEOUT_MS } from './limits';
import {
  GUEST_CREDENTIAL_HEADER,
  guestCredentialAvailable,
  guestUidFor,
  verifyGuestCredential,
  type GuestEnv,
} from './guestCredential';
import { clientIp } from './rateLimit';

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

const cache = new Map<string, CacheEntry>();

export class AuthError extends Error {
  readonly status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}

/**
 * v3.0 — وضع الضيف: عندما لا يكون مفتاح Firebase مُعدّاً على الـWorker
 * لا توجد هوية قابلة للتحقق، فيعمل التطبيق كاملاً (تحدث + عدّاد استخدام
 * حقيقي في D1 لكل ضيف) ويُستبدل تلقائياً بمصادقة Firebase الحقيقية بمجرد
 * تعيين المفتاح.
 *
 * v3.9 — جذر الهوية (أمر المالك: «هوية الضيف مربوطة بالـIP وUser-Agent،
 * فيمكن تجاوز الحصة»): كانت الهوية تُشتق من IP + User-Agent، فكان تغيير
 * ترويسة واحدة يمنح هوية جديدة وحصة يومية جديدة. الآن:
 *  1. اعتماد جهاز موقّع (X-Gemo-Device، يصدره /v1/guest-credential مرة واحدة
 *     لكل جهاز) هو الهوية عندما يكون صالحًا — بلا حساب وبلا أي بيانات جهاز.
 *  2. بلا اعتماد صالح (عميل قديم، انتهت صلاحيته، أو توقيع غير صحيح) تبقى
 *     هوية احتياطية من **عنوان IP فقط** — الـUser-Agent لم يعد يشترك في
 *     الاشتقاق، فلم يعد بإمكان عميل أن يصنع هويات بلا نهاية.
 * إصدار الاعتماد نفسه محدود لكل IP (اندفاع + نافذة يومية) في rateLimit.ts.
 */
export const guestUserFor = async (request: Request, env?: GuestEnv): Promise<FirebaseUser> => {
  const presented = request.headers.get(GUEST_CREDENTIAL_HEADER)?.trim();
  if (presented && env && guestCredentialAvailable(env)) {
    const verdict = await verifyGuestCredential(env, presented);
    if (verdict.ok) {
      return {
        uid: await guestUidFor(`device:${verdict.claims.jti}`),
        email: null,
        displayName: 'Guest',
        photoUrl: null,
      };
    }
  }
  const ip = clientIp(request);
  return {
    uid: await guestUidFor(`ip:${ip}`),
    email: null,
    displayName: 'Guest',
    photoUrl: null,
  };
};

export const extractBearerToken = (request: Request): string => {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) throw new AuthError('Missing bearer token');
  return match[1].trim();
};

interface FirebaseLookupPayload {
  users?: Array<{
    localId?: string;
    email?: string;
    displayName?: string;
    photoUrl?: string;
  }>;
  error?: { message?: string };
}

export const verifyFirebaseIdToken = async (
  apiKey: string,
  idToken: string,
): Promise<FirebaseUser> => {
  const hit = cache.get(idToken);
  const now = Date.now();
  if (hit && hit.expiresAt > now) return hit.user;
  if (hit) cache.delete(idToken);

  const scope = timeoutSignal(undefined, FIREBASE_LOOKUP_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: scope.signal,
      },
    );
    // Read the body before cleanup so the timeout also covers a stalled body.
    const payload = (await response.json().catch(() => null)) as FirebaseLookupPayload | null;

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
    cache.set(idToken, { user, expiresAt: now + AUTH_CACHE_TTL_MS });
    if (cache.size > AUTH_CACHE_MAX_ENTRIES) {
      // Drop expired entries first, then evict the oldest insertion.
      for (const [key, entry] of cache) {
        if (entry.expiresAt <= now) cache.delete(key);
      }
      while (cache.size > AUTH_CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
    }
    return user;
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError('Could not verify the session with Firebase (network failure or timeout)', 503);
  } finally {
    scope.cleanup();
  }
};
