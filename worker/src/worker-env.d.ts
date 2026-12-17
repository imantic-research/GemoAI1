/**
 * Minimal Cloudflare Workers ambient types for type-checking Worker modules
 * outside the wrangler build (unit-build compiles worker sources in tests).
 */

interface D1Result<T = unknown> {
  results?: T[];
  success?: boolean;
  meta?: { changes?: number; last_row_id?: number; duration?: number };
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface Request {
  cf?: { country?: string | null } | null;
}
