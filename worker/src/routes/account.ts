import type { Env } from '../env';
import {
  evaluateAllFlags,
  type FlagEvaluation,
  type FlagEvaluationContext,
} from '../flags';
import { json, requireAuth } from '../http';
import {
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

/** POST /v1/me — upsert the user and return quota + usage window. */
export const handleMe = async (request: Request, env: Env): Promise<Response> => {
  const user = await requireAuth(request, env);
  await touchUser(env.DB, user.uid, user.email, user.displayName);
  const quota = await getQuota(env.DB, user.uid);
  const window = await getWindow(env.DB, user.uid);
  return json({
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    quota,
    window,
    resetsInSeconds: secondsUntilUtcMidnight(),
  });
};

/** GET /v1/quota — display-only usage snapshot. */
export const handleQuota = async (request: Request, env: Env): Promise<Response> => {
  const user = await requireAuth(request, env);
  const quota = await getQuota(env.DB, user.uid);
  const window = await getWindow(env.DB, user.uid);
  return json({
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
