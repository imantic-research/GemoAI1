export const DAY_MS = 24 * 60 * 60 * 1000;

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
    // P0.6 — server-side daily image quota (authoritative, per user, in D1).
    db.prepare(
      `CREATE TABLE IF NOT EXISTS images_daily (
         uid TEXT NOT NULL,
         day TEXT NOT NULL,
         images INTEGER NOT NULL DEFAULT 0,
         updated_at INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (uid, day)
       )`,
    ),
  ]);
  schemaReady = true;
};

export interface QuotaSnapshot {
  day: string;
  used: number;
  limit: number;
  remaining: number;
  requests: number;
}

export class QuotaExceededError extends Error {
  readonly snapshot: QuotaSnapshot;
  readonly retryAfterSeconds: number;
  constructor(snapshot: QuotaSnapshot, retryAfterSeconds: number) {
    super('Daily token quota exceeded');
    this.snapshot = snapshot;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export const getQuota = async (
  db: D1Database,
  uid: string,
  limit: number,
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
    limit,
    remaining: Math.max(0, limit - used),
    requests: row?.requests ?? 0,
  };
};

export const ensureWithinQuota = async (
  db: D1Database,
  uid: string,
  limit: number,
  estimatedPromptTokens = 0,
): Promise<QuotaSnapshot> => {
  const snapshot = await getQuota(db, uid, limit);
  if (snapshot.remaining < 1 || estimatedPromptTokens > snapshot.remaining) {
    throw new QuotaExceededError(snapshot, secondsUntilUtcMidnight());
  }
  return snapshot;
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
// P0.6 — Image quota: the daily 5-image allowance lives in D1 (images_daily),
// not in the client's localStorage. The server is the only source of truth:
// the UI displays what these functions report, and generation is rejected
// here when the allowance is spent.
// ---------------------------------------------------------------------------

export const DAILY_IMAGE_LIMIT = 5;

export interface ImageQuotaSnapshot {
  day: string;
  used: number;
  limit: number;
  remaining: number;
}

export class ImageQuotaExceededError extends Error {
  readonly snapshot: ImageQuotaSnapshot;
  readonly retryAfterSeconds: number;
  constructor(snapshot: ImageQuotaSnapshot, retryAfterSeconds: number) {
    super('Daily image quota exceeded');
    this.snapshot = snapshot;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export const getImageQuota = async (
  db: D1Database,
  uid: string,
  limit = DAILY_IMAGE_LIMIT,
  day = utcDayFor(),
): Promise<ImageQuotaSnapshot> => {
  await ensureQuotaSchema(db);
  const row = await db
    .prepare('SELECT images FROM images_daily WHERE uid = ? AND day = ?')
    .bind(uid, day)
    .first<{ images: number | null }>();
  const used = Math.max(0, row?.images ?? 0);
  return { day, used, limit, remaining: Math.max(0, limit - used) };
};

export const ensureWithinImageQuota = async (
  db: D1Database,
  uid: string,
  limit = DAILY_IMAGE_LIMIT,
): Promise<ImageQuotaSnapshot> => {
  const snapshot = await getImageQuota(db, uid, limit);
  if (snapshot.remaining < 1) {
    throw new ImageQuotaExceededError(snapshot, secondsUntilUtcMidnight());
  }
  return snapshot;
};

export const recordImageGenerated = async (
  db: D1Database,
  uid: string,
  day = utcDayFor(),
): Promise<ImageQuotaSnapshot> => {
  await ensureQuotaSchema(db);
  await db
    .prepare(
      `INSERT INTO images_daily (uid, day, images, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT (uid, day) DO UPDATE SET
         images = images + 1,
         updated_at = excluded.updated_at`,
    )
    .bind(uid, day, Date.now())
    .run();
  return getImageQuota(db, uid, DAILY_IMAGE_LIMIT, day);
};

// Cheap deterministic token estimate (~4 chars/token, denser for CJK) used only
// for the pre-flight rejection. Authoritative counting always comes from the
// upstream `usage` chunk.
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
