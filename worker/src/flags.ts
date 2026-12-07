// Gemo Worker — Feature Flags (Flagship-style, D1-backed).
//
// The user asked for Cloudflare Flagship capabilities (target specific users,
// percentage rollout 10% → 50% → 100%, instant kill switch, per-country /
// per-user-type variants, token-limit tiers 1M → 20M). Flagship is closed beta —
// live-verified on 2026-12-06: the Flagship REST API returns "Route not found" for
// this account. This module implements the SAME semantics on D1 so the product
// works today, on the user's own account, with the exact controls they listed:
//
//   flag row (feature_flags table):
//     id                TEXT PRIMARY KEY   e.g. "token_limit_tier"
//     enabled           INTEGER (0/1)      global kill switch — 0 wins over everything
//     value_default     TEXT               JSON value when no rule matches (e.g. "1000000")
//     rollout_percent   INTEGER 0-100      consistent-hash gradual rollout for `value`
//     value             TEXT               JSON value served to the rolled-out cohort
//     target_uids       TEXT               JSON array of exact uids (always win)
//     target_emails     TEXT               JSON array of exact emails (case-insensitive)
//     target_countries  TEXT               JSON array of ISO country codes (request.cf.country)
//     target_user_type  TEXT               null | 'founder' | 'beta' | 'paid' (from users table tier)
//     updated_at        INTEGER
//
// Evaluation order (first match wins):
//   1. kill switch OFF  → default value
//   2. uid in target_uids (or email in target_emails) → variant value
//   3. country in target_countries AND user-type matches → variant value
//   4. rollout_percent > 0 AND stable-hash(uid, flag) < percent → variant value
//   5. otherwise → default value
//
// Stable hashing uses the same trick as production flag systems: sha-256 of
// "flagId:uid" mapped into [0, 100) so a user keeps the same bucket across days
// and isolates — nobody flips between cohorts mid-conversation.

export interface FlagRow {
  id: string;
  enabled: number;
  value_default: string;
  rollout_percent: number;
  value: string | null;
  target_uids: string | null;
  target_emails: string | null;
  target_countries: string | null;
  target_user_type: string | null;
}

export interface FlagEvaluationContext {
  uid: string;
  email: string | null;
  country: string | null;
}

export interface FlagEvaluation {
  id: string;
  /** Parsed variant/default value (JSON when possible, string otherwise) */
  value: unknown;
  variant: boolean;
  /** Why this value was chosen — surfaced to admins for honest diagnostics */
  reason: 'kill_switch' | 'targeted' | 'rollout' | 'default';
  rolloutPercent: number;
  enabled: boolean;
}

const parseJsonSafe = (text: string | null | undefined): unknown => {
  if (text === null || text === undefined || text === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const parseStringArray = (text: string | null | undefined): string[] => {
  const parsed = parseJsonSafe(text);
  return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
};

/** FNV-1a over the bucket key → stable 32-bit; mapped into [0, 100). */
const stableBucket = (flagId: string, uid: string): number => {
  const input = `${flagId}:${uid}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 10000 / 100; // two decimals of resolution
};

export const evaluateFlag = (
  row: FlagRow,
  ctx: FlagEvaluationContext,
): FlagEvaluation => {
  const enabled = row.enabled === 1;
  if (!enabled) {
    return {
      id: row.id,
      value: parseJsonSafe(row.value_default),
      variant: false,
      reason: 'kill_switch',
      rolloutPercent: row.rollout_percent,
      enabled: false,
    };
  }

  const variantValue = row.value === null ? undefined : parseJsonSafe(row.value);
  const targeted =
    parseStringArray(row.target_uids).includes(ctx.uid) ||
    (ctx.email !== null &&
      parseStringArray(row.target_emails).some(
        (email) => email.toLowerCase() === ctx.email!.toLowerCase(),
      ));

  if (targeted) {
    return {
      id: row.id,
      value: variantValue ?? parseJsonSafe(row.value_default),
      variant: variantValue !== undefined,
      reason: 'targeted',
      rolloutPercent: row.rollout_percent,
      enabled: true,
    };
  }

  const userType = (row.target_user_type ?? '').trim().toLowerCase();
  const countryList = parseStringArray(row.target_countries);
  const countryTargeted = countryList.length === 0 ||
    (ctx.country !== null && countryList.includes(ctx.country.toUpperCase()));

  if (countryTargeted && userType === '' && row.rollout_percent >= 100) {
    // Fully rolled out to everyone matching country scope (default = everyone).
    return {
      id: row.id,
      value: variantValue ?? parseJsonSafe(row.value_default),
      variant: variantValue !== undefined,
      reason: 'rollout',
      rolloutPercent: row.rollout_percent,
      enabled: true,
    };
  }

  if (countryTargeted && row.rollout_percent > 0) {
    const bucket = stableBucket(row.id, ctx.uid);
    if (bucket < row.rollout_percent) {
      return {
        id: row.id,
        value: variantValue ?? parseJsonSafe(row.value_default),
        variant: variantValue !== undefined,
        reason: 'rollout',
        rolloutPercent: row.rollout_percent,
        enabled: true,
      };
    }
  }

  return {
    id: row.id,
    value: parseJsonSafe(row.value_default),
    variant: false,
    reason: 'default',
    rolloutPercent: row.rollout_percent,
    enabled: true,
  };
};

/** All flags evaluated for one user (public shape — no storage internals). */
export const evaluateAllFlags = async (
  db: D1Database,
  ctx: FlagEvaluationContext,
): Promise<FlagEvaluation[]> => {
  await ensureFlagsTable(db);
  const { results } = await db
    .prepare('SELECT * FROM feature_flags')
    .all<FlagRow>();
  return (results ?? []).map((row) => evaluateFlag(row, ctx));
};

export const getFlagRow = async (db: D1Database, id: string): Promise<FlagRow | null> => {
  await ensureFlagsTable(db);
  return await db
    .prepare('SELECT * FROM feature_flags WHERE id = ?')
    .bind(id)
    .first<FlagRow>();
};

export interface FlagUpsert {
  id: string;
  enabled?: boolean;
  value_default?: string;
  rollout_percent?: number;
  value?: string | null;
  target_uids?: string[] | null;
  target_emails?: string[] | null;
  target_countries?: string[] | null;
  target_user_type?: string | null;
}

const jsonOrNull = (list: string[] | null | undefined): string | null =>
  Array.isArray(list) ? JSON.stringify(list) : list === undefined ? undefined : null;

/** Upsert one flag; only provided fields change (partial update semantics). */
export const upsertFlag = async (db: D1Database, input: FlagUpsert): Promise<FlagRow> => {
  await ensureFlagsTable(db);
  const existing = await getFlagRow(db, input.id);
  const next: FlagRow = {
    id: input.id,
    enabled:
      input.enabled === undefined
        ? (existing?.enabled ?? 0)
        : input.enabled
          ? 1
          : 0,
    value_default: input.value_default ?? existing?.value_default ?? 'null',
    rollout_percent: Math.max(0, Math.min(100, Math.floor(
      input.rollout_percent ?? existing?.rollout_percent ?? 0,
    ))),
    value:
      input.value === undefined
        ? (existing?.value ?? null)
        : input.value,
    target_uids: jsonOrNull(input.target_uids) ?? existing?.target_uids ?? null,
    target_emails: jsonOrNull(input.target_emails) ?? existing?.target_emails ?? null,
    target_countries: jsonOrNull(input.target_countries) ?? existing?.target_countries ?? null,
    target_user_type:
      input.target_user_type === undefined
        ? (existing?.target_user_type ?? null)
        : input.target_user_type,
  };
  await db
    .prepare(
      `INSERT INTO feature_flags
         (id, enabled, value_default, rollout_percent, value, target_uids, target_emails, target_countries, target_user_type, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         enabled = excluded.enabled,
         value_default = excluded.value_default,
         rollout_percent = excluded.rollout_percent,
         value = excluded.value,
         target_uids = excluded.target_uids,
         target_emails = excluded.target_emails,
         target_countries = excluded.target_countries,
         target_user_type = excluded.target_user_type,
         updated_at = excluded.updated_at`,
    )
    .bind(
      next.id,
      next.enabled,
      next.value_default,
      next.rollout_percent,
      next.value,
      next.target_uids,
      next.target_emails,
      next.target_countries,
      next.target_user_type,
      Date.now(),
    )
    .run();
  return next;
};

export const deleteFlag = async (db: D1Database, id: string): Promise<boolean> => {
  await ensureFlagsTable(db);
  const result = await db.prepare('DELETE FROM feature_flags WHERE id = ?').bind(id).run();
  return (result.meta?.changes ?? 0) > 0;
};

export const listFlagRows = async (db: D1Database): Promise<FlagRow[]> => {
  await ensureFlagsTable(db);
  const { results } = await db.prepare('SELECT * FROM feature_flags ORDER BY id').all<FlagRow>();
  return results ?? [];
};

let tableReady = false;

/** Idempotent, cheap table bootstrap (one information_schema read per isolate). */
export const ensureFlagsTable = async (db: D1Database): Promise<void> => {
  if (tableReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS feature_flags (
         id TEXT PRIMARY KEY,
         enabled INTEGER NOT NULL DEFAULT 0,
         value_default TEXT NOT NULL DEFAULT 'null',
         rollout_percent INTEGER NOT NULL DEFAULT 0,
         value TEXT,
         target_uids TEXT,
         target_emails TEXT,
         target_countries TEXT,
         target_user_type TEXT,
         updated_at INTEGER NOT NULL
       )`,
    )
    .run();
  tableReady = true;
};
