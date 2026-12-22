-- Gemo AI — D1 schema, migration 0001 (item 22).
--
-- Before this file the Worker queried `usage_daily` and `users` with no
-- migration anywhere in the repository (only `feature_flags` created itself at
-- runtime inside flags.ts). A fresh D1 database therefore failed on the first
-- quota check. These statements mirror the exact columns the code reads/writes.
--
-- Apply locally:  npm run db:migrate
-- Apply remotely: npm run db:migrate:remote

CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  email TEXT,
  display_name TEXT,
  created_at INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

CREATE TABLE IF NOT EXISTS usage_daily (
  uid TEXT NOT NULL,
  day TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (uid, day)
);

CREATE INDEX IF NOT EXISTS idx_usage_daily_day ON usage_daily (day);

-- P0.6 — server-side daily image quota (5/day per user). The Worker also
-- creates this table lazily at runtime; keeping it here makes fresh databases
-- consistent before traffic lands.
CREATE TABLE IF NOT EXISTS images_daily (
  uid TEXT NOT NULL,
  day TEXT NOT NULL,
  images INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (uid, day)
);

CREATE INDEX IF NOT EXISTS idx_images_daily_day ON images_daily (day);

CREATE TABLE IF NOT EXISTS feature_flags (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  value_default TEXT NOT NULL DEFAULT 'null',
  rollout_percent INTEGER NOT NULL DEFAULT 0,
  value TEXT,
  target_uids TEXT,
  target_emails TEXT,
  target_countries TEXT,
  target_user_type TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0
);
