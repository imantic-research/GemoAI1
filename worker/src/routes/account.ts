import type { Env } from '../env';
import {
  evaluateAllFlags,
  type FlagEvaluation,
  type FlagEvaluationContext,
} from '../flags';
import { json, requireAuth } from '../http';
import {
  getDailyLimit,
  getQuota,
  getWindow,
  secondsUntilUtcMidnight,
  touchUser,
  utcDayFor,
} from '../quota';

/** Flag evaluation degrades to an empty list on store failure — never blocks. */
const evaluateAllFlagsSafe = async (
  env: Env,
  ctx: FlagEvaluationContext,
): Promise<FlagEvaluation[]> => {
  try {
    return await evaluateAllFlags(env.DB, ctx);
  } catch {
    return [];
  }
};

/** POST /v1/me — upsert the user and return quota + daily limit + usage window. */
export const handleMe = async (request: Request, env: Env): Promise<Response> => {
  const user = await requireAuth(request, env);
  await touchUser(env.DB, user.uid, user.email, user.displayName);
  const quota = await getQuota(env.DB, user.uid);
  const window = await getWindow(env.DB, user.uid);
  const daily = await getDailyLimit(env.DB, user.uid);
  return json({
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    quota,
    daily,
    window,
    resetsInSeconds: secondsUntilUtcMidnight(),
  });
};

/**
 * GET /v1/quota — the Usage page snapshot (v3.0): the cloud daily token limit
 * (plan, remaining percent, countdown to the UTC-midnight refresh) plus the
 * legacy counters for compatibility.
 */
export const handleQuota = async (request: Request, env: Env): Promise<Response> => {
  const user = await requireAuth(request, env);
  const quota = await getQuota(env.DB, user.uid);
  const window = await getWindow(env.DB, user.uid);
  const daily = await getDailyLimit(env.DB, user.uid);
  return json({
    /** v3.0 — الحد اليومي المعروض بنمط Antigravity/AI Studio. */
    daily: {
      plan: daily.plan,
      planLabel: daily.planLabel,
      usedTokens: daily.usedTokens,
      limitTokens: daily.limitTokens,
      remainingTokens: daily.remainingTokens,
      percentRemaining: daily.percentRemaining,
      resetsInSeconds: daily.resetsInSeconds,
      resetAt: daily.resetAt,
      exhausted: daily.exhausted,
    },
    /** Legacy counters (kept so old clients keep rendering). */
    quota,
    window,
    resetsInSeconds: secondsUntilUtcMidnight(),
    day: utcDayFor(),
  });
};

/** GET /v1/flags — evaluated feature flags for the signed-in user. */
export const handleFlags = async (request: Request, env: Env): Promise<Response> => {
  const user = await requireAuth(request, env);
  const evaluations = await evaluateAllFlagsSafe(env, {
    uid: user.uid,
    email: user.email,
    country: request.cf?.country ?? null,
  });
  return json({ flags: evaluations });
};
