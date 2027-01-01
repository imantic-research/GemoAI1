/**
 * Per-IP / per-user rate limiting for the public, auth-optional Worker routes:
 *   /v1/web-search, /v1/web-open, /v1/provider-test, /v1/http-request
 *
 * These routes are abusable without a session, so each call is counted in a
 * fixed one-minute window. Authenticated callers are keyed by their Firebase
 * uid (with a higher limit), anonymous callers by client IP (CF-Connecting-IP).
 *
 * Storage: D1 table `rate_limits` when the DB binding is available (shared
 * across isolates); otherwise a bounded in-memory fallback per isolate. If D1
 * fails, the in-memory limit still applies (fail closed, never open).
 */
import type { Env } from './env';

export type RateLimitScope =
  | 'web-search'
  | 'web-open'
  | 'provider-test'
  | 'http-request'
  | 'chat-guest'
  | 'guest-credential'
  | 'guest-credential-day';

type Rule = { windowSeconds: number; anonymousLimit: number; userLimit: number };

const RULES: Record<RateLimitScope, Rule> = {
  'web-search': { windowSeconds: 60, anonymousLimit: 30, userLimit: 60 },
  'web-open': { windowSeconds: 60, anonymousLimit: 20, userLimit: 40 },
  'provider-test': { windowSeconds: 60, anonymousLimit: 20, userLimit: 40 },
  'http-request': { windowSeconds: 60, anonymousLimit: 20, userLimit: 60 },
  // v3.0 — وضع الضيف: سقف لكل IP كريم لمحادثة بشرية ويوقف الاستنزاف الآلي
  // للمفتاح العام عندما لا توجد مصادقة Firebase مُعدّة.
  'chat-guest': { windowSeconds: 60, anonymousLimit: 30, userLimit: 30 },
  // v3.9 — إصدار اعتماد الجهاز للضيف: محدود لكل شبكة (اندفاع دقيقة + سقف
  // يومي) كي لا تضربع الشبكة الواحدة هوياتها. عميل لم يحصل على اعتماد
  // يعمل بهوية IP الاحتياطية كما قبل، فلا يُحجب أي مستخدم حقيقي.
  'guest-credential': { windowSeconds: 60, anonymousLimit: 10, userLimit: 10 },
  'guest-credential-day': { windowSeconds: 24 * 60 * 60, anonymousLimit: 40, userLimit: 40 },
};

const MEMORY_MAX_KEYS = 2_000;
const memory = new Map<string, { windowStart: number; count: number }>();

export const resetRateLimitMemory = (): void => {
  memory.clear();
};

export const clientIp = (request: Request): string => {
  const cf = request.headers.get('CF-Connecting-IP')?.trim();
  if (cf) return cf;
  const forwarded = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();
  if (forwarded) return forwarded;
  return 'unknown';
};

export type RateLimitVerdict =
  | { allowed: true; remaining: number; resetSeconds: number }
  | { allowed: false; retryAfterSeconds: number };

const schemaReady = new WeakSet<object>();

const ensureRateLimitSchema = async (db: D1Database): Promise<void> => {
  if (schemaReady.has(db)) return;
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS rate_limits (
       key TEXT PRIMARY KEY,
       window_start INTEGER NOT NULL,
       count INTEGER NOT NULL
     )`,
  ).run();
  schemaReady.add(db);
};

const memoryCheck = (
  key: string,
  limit: number,
  windowSeconds: number,
  now: number,
): RateLimitVerdict => {
  const windowMs = windowSeconds * 1000;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  if (memory.size >= MEMORY_MAX_KEYS && !memory.has(key)) {
    let remove = Math.max(1, Math.floor(MEMORY_MAX_KEYS / 4));
    for (const [entryKey, entry] of memory) {
      if (entry.windowStart + windowMs <= now || remove > 0) {
        memory.delete(entryKey);
        remove -= 1;
      }
      if (remove <= 0) break;
    }
  }
  const current = memory.get(key);
  const count = current && current.windowStart === windowStart ? current.count + 1 : 1;
  memory.set(key, { windowStart, count });
  const resetSeconds = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
  if (count > limit) {
    return { allowed: false, retryAfterSeconds: resetSeconds };
  }
  return { allowed: true, remaining: Math.max(0, limit - count), resetSeconds };
};

const d1Check = async (
  db: D1Database,
  key: string,
  limit: number,
  windowSeconds: number,
  now: number,
): Promise<RateLimitVerdict> => {
  await ensureRateLimitSchema(db);
  const windowMs = windowSeconds * 1000;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start
           THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start`,
    )
    .bind(key, windowStart)
    .run();
  const row = await db
    .prepare('SELECT window_start, count FROM rate_limits WHERE key = ?')
    .bind(key)
    .first<{ window_start: number | null; count: number | null }>();
  const count = row?.count ?? 1;
  const start = row?.window_start ?? windowStart;
  const resetSeconds = Math.max(1, Math.ceil((start + windowMs - now) / 1000));
  if (count > limit) {
    return { allowed: false, retryAfterSeconds: resetSeconds };
  }
  return { allowed: true, remaining: Math.max(0, limit - count), resetSeconds };
};

/** Count one request against the per-user (signed in) or per-IP budget. */
export const checkRateLimit = async (
  env: Env,
  request: Request,
  scope: RateLimitScope,
  userId?: string | null,
  now = Date.now(),
): Promise<RateLimitVerdict> => {
  const rule = RULES[scope];
  const authenticated = typeof userId === 'string' && userId.length > 0;
  const identity = authenticated ? `user:${userId}` : `ip:${clientIp(request)}`;
  const environment = env.ENVIRONMENT?.trim() || 'production';
  const key = `${environment}:${scope}:${identity}`;
  const limit = authenticated ? rule.userLimit : rule.anonymousLimit;

  if (env.DB) {
    try {
      return await d1Check(env.DB, key, limit, rule.windowSeconds, now);
    } catch {
      // D1 unavailable/unmigrated: keep protecting with the in-memory window.
    }
  }
  return memoryCheck(key, limit, rule.windowSeconds, now);
};
