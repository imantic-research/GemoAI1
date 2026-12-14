/**
 * v2.9 — نظام الاستخدام من الجذور (أمر المستخدم: «استعمال 5 ساعات يومي …
 * غيره تضهر بي ساعات 5 و تمشي و تنزل … ماتخلي فيه حد الإستعمال»).
 *
 * ما عاد هناك أي «حد» يمنع أحداً من الكلام:
 *  - حصة الصور اليومية (images_daily) أُزيلت مع ميزة توليد الصور كلياً.
 *  - سقف التوكنات اليومي (DAILY_TOKEN_LIMIT + QuotaExceededError) أُزيل —
 *    لا يوجد أي فرض حد على المسار.
 *
 * ما بقي — وللعرض فقط — مصدران صادقان:
 *  1. usage_daily: عدّ التوكنات (إحصاء فقط، لا يُفرض كحد).
 *  2. usage_windows: نافذة الاستخدام اليومية بأسلوب Claude — 5 ساعات
 *     (18000 ثانية) من زمن التوليد الفعلي لكل مستخدم لكل يوم؛ تُعرض
 *     كـ«الوقت المتبقي اليوم» وتنزل مع الاستخدام وتتجدد عند منتصف الليل.
 *     لا تحظر شيئاً — عدد صادق فقط.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

/** النافذة اليومية: 5 ساعات استعمال في اليوم (عرض فقط، لا فرض). */
export const DAILY_WINDOW_SECONDS = 5 * 60 * 60;

/** سقف تسجيل مزمن لكل طلب واحد (10 دقائق) حتى لا يتضخم العدد بفشل معلق. */
export const MAX_RECORDABLE_REQUEST_SECONDS = 900;

export const utcDayFor = (timestamp = Date.now()): string =>
  new Date(timestamp).toISOString().slice(0, 10);

export const secondsUntilUtcMidnight = (timestamp = Date.now()): number => {
  const midnight = Date.UTC(
    new Date(timestamp).getUTCFullYear(),
    new Date(timestamp).getUTCMonth(),
    new Date(timestamp).getUTCDate() + 1,
  );
  return Math.max(1, Math.ceil((midnight - timestamp) / 1000));
};

let schemaReady = false;
const ensureQuotaSchema = async (db: D1Database): Promise<void> => {
  if (schemaReady) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS users (
         uid TEXT PRIMARY KEY,
         email TEXT,
         display_name TEXT,
         created_at INTEGER NOT NULL DEFAULT 0,
         last_seen_at INTEGER NOT NULL DEFAULT 0
       )`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS usage_daily (
         uid TEXT NOT NULL,
         day TEXT NOT NULL,
         prompt_tokens INTEGER NOT NULL DEFAULT 0,
         completion_tokens INTEGER NOT NULL DEFAULT 0,
         requests INTEGER NOT NULL DEFAULT 0,
         updated_at INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (uid, day)
       )`,
    ),
    // v2.9 — نافذة الـ5 ساعات اليومية: ثواني التوليد الفعلية لكل مستخدم.
    db.prepare(
      `CREATE TABLE IF NOT EXISTS usage_windows (
         uid TEXT NOT NULL,
         day TEXT NOT NULL,
         active_seconds INTEGER NOT NULL DEFAULT 0,
         updated_at INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (uid, day)
       )`,
    ),
  ]);
  schemaReady = true;
};

/** لقطة التوكنات — إحصاء معلوماتي فقط (لا يوجد أي فرض حد في أي مكان). */
export interface QuotaSnapshot {
  day: string;
  used: number;
  requests: number;
}

export const getQuota = async (
  db: D1Database,
  uid: string,
  day = utcDayFor(),
): Promise<QuotaSnapshot> => {
  await ensureQuotaSchema(db);
  const row = await db
    .prepare(
      'SELECT prompt_tokens, completion_tokens, requests FROM usage_daily WHERE uid = ? AND day = ?',
    )
    .bind(uid, day)
    .first<{ prompt_tokens: number | null; completion_tokens: number | null; requests: number | null }>();
  const used = (row?.prompt_tokens ?? 0) + (row?.completion_tokens ?? 0);
  return {
    day,
    used,
    requests: row?.requests ?? 0,
  };
};

export const recordUsage = async (
  db: D1Database,
  uid: string,
  promptTokens: number,
  completionTokens: number,
  day = utcDayFor(),
): Promise<void> => {
  await ensureQuotaSchema(db);
  await db
    .prepare(
      `INSERT INTO usage_daily (uid, day, prompt_tokens, completion_tokens, requests, updated_at)
       VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT (uid, day) DO UPDATE SET
         prompt_tokens = prompt_tokens + excluded.prompt_tokens,
         completion_tokens = completion_tokens + excluded.completion_tokens,
         requests = requests + 1,
         updated_at = excluded.updated_at`,
    )
    .bind(uid, day, Math.max(0, promptTokens), Math.max(0, completionTokens), Date.now())
    .run();
};

export const touchUser = async (
  db: D1Database,
  uid: string,
  email: string | null,
  displayName: string | null,
): Promise<void> => {
  await ensureQuotaSchema(db);
  await db
    .prepare(
      `INSERT INTO users (uid, email, display_name, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (uid) DO UPDATE SET
         email = COALESCE(excluded.email, users.email),
         display_name = COALESCE(excluded.display_name, users.display_name),
         last_seen_at = excluded.last_seen_at`,
    )
    .bind(uid, email, displayName, Date.now(), Date.now())
    .run();
};

// ---------------------------------------------------------------------------
// v2.9 — نافذة الاستخدام اليومية (5 ساعات): العدّاد الذي «يمشي وينزل».
// ---------------------------------------------------------------------------

export interface UsageWindowSnapshot {
  day: string;
  usedSeconds: number;
  limitSeconds: number;
  remainingSeconds: number;
}

export const getWindow = async (
  db: D1Database,
  uid: string,
  limitSeconds = DAILY_WINDOW_SECONDS,
  day = utcDayFor(),
): Promise<UsageWindowSnapshot> => {
  await ensureQuotaSchema(db);
  const row = await db
    .prepare('SELECT active_seconds FROM usage_windows WHERE uid = ? AND day = ?')
    .bind(uid, day)
    .first<{ active_seconds: number | null }>();
  const usedSeconds = Math.max(0, row?.active_seconds ?? 0);
  return {
    day,
    usedSeconds,
    limitSeconds,
    remainingSeconds: Math.max(0, limitSeconds - usedSeconds),
  };
};

/** يسجّل ثواني التوليد الفعلية داخل نافذة اليوم — عرض فقط، لا فرض. */
export const recordWindowSeconds = async (
  db: D1Database,
  uid: string,
  seconds: number,
  day = utcDayFor(),
): Promise<void> => {
  const clamped = Math.min(
    MAX_RECORDABLE_REQUEST_SECONDS,
    Math.max(0, Number.isFinite(seconds) ? seconds : 0),
  );
  if (clamped <= 0) return;
  await ensureQuotaSchema(db);
  await db
    .prepare(
      `INSERT INTO usage_windows (uid, day, active_seconds, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (uid, day) DO UPDATE SET
         active_seconds = active_seconds + excluded.active_seconds,
         updated_at = excluded.updated_at`,
    )
    .bind(uid, day, Math.round(clamped), Date.now())
    .run();
};

// تقدير توكنات حتمي رخيص (~4 حروف/توكن، أكثف للـCJK) — لا يُستخدم الآن إلا
// كتقدير بديل عند تسجيل الإحصاء إن غاب usage العلوي.
export const estimatePromptTokens = (messages: unknown): number => {
  let chars = 0;
  const walk = (value: unknown, depth = 0): void => {
    if (depth > 12 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      chars += value.length;
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    if (typeof value === 'object') {
      for (const item of Object.values(value as Record<string, unknown>)) walk(item, depth + 1);
    }
  };
  walk(messages);
  return Math.ceil(chars / 4);
};
