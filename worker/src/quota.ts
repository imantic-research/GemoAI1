/**
 * v3.0 — نظام الاستخدام من الجذور (أمر المستخدم: «نحدث نظام limit مثل
 * Google AI Studio … مربوط بالكلاود يتجدد كل يوم … استعمال يومي أو 10 مليون
 * توكن»): حد توكنات يومي حقيقي لكل مستخدم، محفوظ في D1، يتجدد عند منتصف
 * الليل UTC، ويُفرض بلطف في /v1/chat/completions برسالة نظيفة قابلة
 * للعرض في الواجهة بنفس أسلوب Google AI Studio / Antigravity.
 *
 *  - usage_daily: العدّاد اليومي (prompt + completion لكل uid لكل يوم) —
 *    هو الآن مصدر الحد (10M توكن/يوم) وليس إحصاءً فقط.
 *  - usage_windows: نافذة الـ5 ساعات السابقة تبقى تُسجَّل (بيانات صادقة
 *    إضافية بلا تكلفة إضافية تُذكر) لكنها لم تعد المصدر المعروض في الواجهة.
 *  - حصة الصور اليومية (images_daily) بقيت متقاعدة بلا أي كود يقرأها.
 */

import { estimateMessagesTokens } from '../../src/engine/context/tokenEstimate';
import { MAX_RECORDABLE_REQUEST_SECONDS } from './limits';

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * الحد اليومي الافتراضي: 10,000,000 توكن (prompt + completion) لكل مستخدم
 * لكل يوم UTC — رقم كريم لمحادثة عادية ولا يلمسه مستخدم حقيقي تقريباً،
 * لكنه يوقف الاستنزاف الآلي للمفتاح العام (نفس فلسفة Google AI Studio).
 */
export const DAILY_TOKEN_LIMIT = 10_000_000;

/** واجهة خطة المستخدم المعروضة في صفحة Usage — نفس أسلوب Antigravity. */
export type PlanId = 'free';

export const PLAN_LABELS: Readonly<Record<PlanId, string>> = {
  free: 'Gemo Free',
};

/** النافذة اليومية القديمة: 5 ساعات استعمال في اليوم (تُسجَّل فقط). */
export const DAILY_WINDOW_SECONDS = 5 * 60 * 60;

export { MAX_RECORDABLE_REQUEST_SECONDS };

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

const schemaReady = new WeakSet<object>();
const ensureQuotaSchema = async (db: D1Database): Promise<void> => {
  if (schemaReady.has(db)) return;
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
  schemaReady.add(db);
};

/** لقطة عدّاد التوكنات اليومي — المصدر الخام خلف الحد اليومي. */
export interface QuotaSnapshot {
  day: string;
  used: number;
  requests: number;
}

/**
 * لقطة الحد اليومي الكاملة — هذا هو الـcontract الذي تستهلكه الواجهة
 * (صفحة Usage بنمط Antigravity: نسبة مئوية + حلقة تقدم + عدّاد تجدد).
 */
export interface DailyLimitSnapshot {
  day: string;
  plan: PlanId;
  planLabel: string;
  usedTokens: number;
  limitTokens: number;
  remainingTokens: number;
  /** 0..100 — النسبة المتبقية من الحد اليومي. */
  percentRemaining: number;
  /** ثوانٍ حتى منتصف الليل UTC (لحظة التجدد اليومي). */
  resetsInSeconds: number;
  /** لحظة التجدد (epoch ms) — تُحسب على السيرفر كي لا تنحرف ساعة العميل. */
  resetAt: number;
  requests: number;
  /** true عندما استُنفد الحد — الواجهة تعرض حالة 0% كاملة. */
  exhausted: boolean;
}

export const getDailyLimit = async (
  db: D1Database,
  uid: string,
  day = utcDayFor(),
  limitTokens = DAILY_TOKEN_LIMIT,
): Promise<DailyLimitSnapshot> => {
  const quota = await getQuota(db, uid, day);
  const remaining = Math.max(0, limitTokens - quota.used);
  const resetsInSeconds = secondsUntilUtcMidnight();
  return {
    day,
    plan: 'free',
    planLabel: PLAN_LABELS.free,
    usedTokens: quota.used,
    limitTokens,
    remainingTokens: remaining,
    percentRemaining: Math.max(0, Math.min(100, Math.round((remaining / limitTokens) * 100))),
    resetsInSeconds,
    resetAt: Date.now() + resetsInSeconds * 1000,
    requests: quota.requests,
    exhausted: quota.used >= limitTokens,
  };
};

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

// Single shared estimator (src/engine/context/tokenEstimate.ts) — used only as a
// fallback for accounting when the upstream omits usage. Never a limit.
export const estimatePromptTokens = (messages: unknown): number =>
  estimateMessagesTokens(
    (Array.isArray(messages) ? messages : []) as { content?: unknown; tool_calls?: { function: { arguments: string } }[] | null }[],
  );
