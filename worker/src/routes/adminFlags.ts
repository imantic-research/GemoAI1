import type { Env } from '../env';
import {
  deleteFlag,
  ensureFlagsTable,
  listFlagRows,
  upsertFlag,
  type FlagUpsert,
} from '../flags';
import { errorPayload, json } from '../http';

/** Constant-time-ish comparison of the admin token query/header value. */
export const adminTokenMatches = (
  provided: string | null,
  expected: string | undefined,
): boolean => {
  if (!expected || !provided) return false;
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
};

/** /v1/admin/flags — token-guarded flag CRUD (GET / POST / DELETE). */
export const handleAdminFlags = async (
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> => {
  if (!adminTokenMatches(url.searchParams.get('token') ?? request.headers.get('x-admin-token'), env.ADMIN_TOKEN)) {
    return errorPayload('admin token required', 'forbidden', 403);
  }
  await ensureFlagsTable(env.DB);
  if (request.method === 'GET') {
    return json({ flags: await listFlagRows(env.DB) });
  }
  if (request.method === 'POST') {
    const body = (await request.json().catch(() => null)) as FlagUpsert | null;
    if (!body?.id || typeof body.id !== 'string') {
      return errorPayload('flag id is required', 'bad_request', 400);
    }
    const row = await upsertFlag(env.DB, body);
    return json({ flag: row });
  }
  if (request.method === 'DELETE') {
    const id = url.searchParams.get('id');
    if (!id) return errorPayload('id query param is required', 'bad_request', 400);
    const removed = await deleteFlag(env.DB, id);
    return json({ removed });
  }
  return errorPayload('method not allowed', 'bad_request', 405);
};
