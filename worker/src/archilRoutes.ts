// HTTP routes for the Archil-backed cloud execution system:
//   POST /v1/exec/executions          one-shot command in a disk-mounted microVM
//   POST /v1/exec/files/read|write|list|delete|mkdir   session workspace objects
//   GET  /v1/exec/status              cloud workspace capability report
//   GET  /v1/terminal/ws              interactive sandbox terminal (WebSocket)
//   POST /v1/sessions/purge           delete a chat session's cloud workspace
//
// Every route authenticates the caller with a Firebase ID token and pins all
// object paths inside `gemo-workspaces/<uid>/<sessionId>/`, so one account can
// never read or delete another account's files.

import {
  ArchilError,
  archilConfigured,
  deleteObject,
  execInWorkspace,
  getObject,
  getSandboxState,
  listWorkspaceTree,
  purgeSession,
  putObject,
  readArchilConfig,
  sanitizeRelativePath,
  sanitizeSegment,
  workspaceKeyFor,
} from './archil';
import { handleTerminalWebSocket } from './archilTerminal';
import { verifyFirebaseIdToken } from './auth';
import { QuotaExceededError, ensureWithinQuota, recordUsage } from './quota';

/** Flat quota cost per cloud execution (tokens against the daily allowance) */
export const CLOUD_EXEC_COST_TOKENS = 100;
/** Flat quota cost per cloud file operation */
export const CLOUD_FILE_COST_TOKENS = 10;

const MAX_COMMAND_CHARS = 20_000;
const MAX_CONTENT_CHARS = 2_000_000;
const ALLOWED_KINDS = ['terminal', 'python', 'node', 'git'] as const;
type ExecKind = (typeof ALLOWED_KINDS)[number];

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });

const errorPayload = (message: string, code: string, status: number): Response =>
  json({ error: { message, type: code, code: status } }, status);

const archilErrorResponse = (error: unknown): Response => {
  if (error instanceof ArchilError) {
    return errorPayload(error.message, error.code, error.status);
  }
  return errorPayload(error instanceof Error ? error.message : 'cloud execution failed', 'archil_error', 502);
};

const guardQuota = async (request: Request, env: any, cost: number): Promise<{ uid: string; email: string | null } | Response> => {
  let user: { uid: string; email: string | null };
  try {
    user = await verifyFirebaseIdToken(env.FIREBASE_API_KEY, extractBearer(request));
  } catch {
    return errorPayload('authentication required', 'auth_session', 401);
  }
  if (!env.DB) {
    return errorPayload('This deployment has no D1 database bound (DB), so cloud execution quota is unavailable.', 'storage_unavailable', 503);
  }
  try {
    await ensureWithinQuota(env.DB, user.uid, Number(env.DAILY_TOKEN_LIMIT) || 1_000_000, cost);
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      return errorPayload(
        `Daily limit reached: ${error.snapshot.used.toLocaleString('en-US')} of ${error.snapshot.limit.toLocaleString('en-US')} tokens used today. Your allowance resets at 00:00 UTC.`,
        'quota_exceeded',
        429,
      );
    }
    throw error;
  }
  return user;
};

// Minimal bearer extraction duplicated from auth.ts to keep this module free
// of AuthError plumbing (guards return plain error Responses).
const extractBearer = (request: Request): string => {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) throw new Error('missing bearer token');
  return match[1].trim();
};

// ---------- GET /v1/exec/status ----------

export const handleExecStatus = async (request: Request, env: any): Promise<Response> => {
  let user: { uid: string };
  try {
    user = await verifyFirebaseIdToken(env.FIREBASE_API_KEY, extractBearer(request));
  } catch {
    return errorPayload('authentication required', 'auth_session', 401);
  }
  const cfg = readArchilConfig(env);
  if (!cfg) {
    return json({ configured: false, reason: 'ARCHIL_API_KEY / ARCHIL_DISK_ID are not set on the Worker' });
  }
  const sandbox = cfg.sandboxId ? await getSandboxState(cfg).catch(() => null) : null;
  return json({
    configured: true,
    region: cfg.region,
    diskId: cfg.diskId,
    sandboxId: cfg.sandboxId ?? null,
    sandboxStatus: typeof (sandbox as { status?: unknown })?.status === 'string' ? (sandbox as { status: string }).status : null,
    workspaceRoot: workspaceKeyFor(user.uid, 'default').replace(/\/default$/, ''),
    capabilities: ['terminal', 'python', 'node', 'git', 'file'],
  });
};

// ---------- POST /v1/exec/executions ----------

export const handleExecExecution = async (request: Request, env: any): Promise<Response> => {
  const quota = await guardQuota(request, env, CLOUD_EXEC_COST_TOKENS);
  if (quota instanceof Response) return quota;
  const cfg = readArchilConfig(env);
  if (!cfg) {
    return errorPayload(
      'Cloud execution is not configured on this deployment (missing ARCHIL_API_KEY / ARCHIL_DISK_ID).',
      'archil_unconfigured',
      501,
    );
  }

  const body = (await request.json().catch(() => null)) as
    | { kind?: unknown; command?: unknown; workingDir?: unknown; env?: unknown; timeoutMs?: unknown; workspaceId?: unknown; baseImage?: unknown }
    | null;
  const kind = typeof body?.kind === 'string' && (ALLOWED_KINDS as readonly string[]).includes(body.kind) ? (body.kind as ExecKind) : null;
  const command = typeof body?.command === 'string' ? body.command : '';
  if (!kind) return errorPayload(`kind must be one of: ${ALLOWED_KINDS.join(', ')}`, 'bad_request', 400);
  if (!command.trim()) return errorPayload('command is required', 'bad_request', 400);
  if (command.length > MAX_COMMAND_CHARS) {
    return errorPayload(`command exceeds ${MAX_COMMAND_CHARS} characters`, 'bad_request', 400);
  }

  const sessionId = sanitizeSegment(body?.workspaceId) ?? 'default';
  const envMap: Record<string, string> = {};
  if (body?.env && typeof body.env === 'object' && !Array.isArray(body.env)) {
    for (const [key, value] of Object.entries(body.env as Record<string, unknown>)) {
      if (typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) envMap[key] = value.slice(0, 4_000);
    }
  }

  // python/node snippets arrive as source code; run them from stdin so the
  // caller never has to shell-quote their program.
  const isSnippet = kind === 'python' || kind === 'node';
  const runner = isSnippet
    ? `${kind === 'python' ? 'python3 -' : 'node'} <<'GEMO_CODE_EOF'\n${command}\nGEMO_CODE_EOF`
    : command;
  const timeoutMs = typeof body?.timeoutMs === 'number' && Number.isFinite(body.timeoutMs) ? body.timeoutMs : 120_000;

  try {
    const result = await execInWorkspace(cfg, quota.uid, sessionId, runner, {
      env: envMap,
      timeoutSeconds: Math.min(300, Math.max(30, Math.ceil(timeoutMs / 1_000) + 30)),
      baseImage: typeof body?.baseImage === 'string' ? body.baseImage : undefined,
    });
    await recordUsage(env.DB, quota.uid, CLOUD_EXEC_COST_TOKENS, 0).catch(() => undefined);
    return json({
      ok: result.exitCode === 0,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
      executed: true,
      durationMs: result.totalMs,
      executor: 'remote',
      workspaceId: sessionId,
    });
  } catch (error) {
    return archilErrorResponse(error);
  }
};

// ---------- POST /v1/exec/files/<action> ----------

export const handleExecFileOp = async (request: Request, env: any, action: string): Promise<Response> => {
  const quota = await guardQuota(request, env, CLOUD_FILE_COST_TOKENS);
  if (quota instanceof Response) return quota;
  const cfg = readArchilConfig(env);
  if (!cfg) {
    return errorPayload('Cloud workspace is not configured on this deployment.', 'archil_unconfigured', 501);
  }

  const body = (await request.json().catch(() => null)) as
    | { workspaceId?: unknown; path?: unknown; content?: unknown; prefix?: unknown }
    | null;
  const sessionId = sanitizeSegment(body?.workspaceId) ?? 'default';
  const rawPath = typeof body?.path === 'string' ? body.path : typeof body?.prefix === 'string' ? body.prefix : '';
  const isListing = action === 'list';

  try {
    const relative = sanitizeRelativePath(rawPath);
    if (relative === null) {
      if (isListing && rawPath === '') {
        // Empty prefix = the workspace root itself; only allowed for listings.
      } else {
        return errorPayload(
          'path must be relative, stay inside the workspace and use no empty or ".." segments',
          'bad_request',
          400,
        );
      }
    }
    const root = workspaceKeyFor(quota.uid, sessionId);
    if (action === 'read') {
      const content = await getObject(cfg, `${root}/${relative}`);
      if (content === null) return errorPayload('file not found', 'not_found', 404);
      return json({ ok: true, content: content.slice(0, MAX_CONTENT_CHARS) });
    }
    if (action === 'write') {
      const content = typeof body?.content === 'string' ? body.content : '';
      if (content.length > MAX_CONTENT_CHARS) {
        return errorPayload(`content exceeds limit (${content.length} > ${MAX_CONTENT_CHARS})`, 'bad_request', 400);
      }
      await putObject(cfg, `${root}/${relative}`, content);
      return json({ ok: true });
    }
    if (action === 'mkdir') {
      await putObject(cfg, `${root}/${relative}/`, '', 'application/x-directory');
      return json({ ok: true });
    }
    if (action === 'delete') {
      await deleteObject(cfg, `${root}/${relative}`);
      return json({ ok: true });
    }
    if (action === 'list') {
      const prefix = relative === null ? root : `${root}/${relative}`;
      const files = await listWorkspaceTree(cfg, `${prefix}/`, 500);
      return json({
        ok: true,
        files: files
          .map((file) => ({ path: file.path, size: file.size }))
          .filter((file) => file.path !== ''),
      });
    }
    return errorPayload('unknown file action', 'not_found', 404);
  } catch (error) {
    return archilErrorResponse(error);
  }
};

// ---------- POST /v1/sessions/purge ----------

export const handleSessionsPurge = async (request: Request, env: any): Promise<Response> => {
  let user: { uid: string };
  try {
    user = await verifyFirebaseIdToken(env.FIREBASE_API_KEY, extractBearer(request));
  } catch {
    return errorPayload('authentication required', 'auth_session', 401);
  }
  const cfg = readArchilConfig(env);
  if (!cfg) return json({ purged: [], configured: false });

  const body = (await request.json().catch(() => null)) as { sessionIds?: unknown } | null;
  const ids = Array.isArray(body?.sessionIds)
    ? (body?.sessionIds as unknown[]).filter((id): id is string => sanitizeSegment(id) !== null).slice(0, 50)
    : [];
  if (!ids.length) return json({ purged: [], configured: true });

  const purged = [];
  for (const sessionId of ids) {
    purged.push(await purgeSession(cfg, user.uid, sessionId));
  }
  return json({ purged, configured: true });
};

// ---------- GET /v1/terminal/ws (WebSocket upgrade) ----------

export const handleTerminalUpgrade = async (request: Request, env: any, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> => {
  const upgradeHeader = request.headers.get('Upgrade') ?? '';
  if (upgradeHeader.toLowerCase() !== 'websocket') {
    return errorPayload('expected a WebSocket upgrade', 'bad_request', 400);
  }
  // Browsers cannot set Authorization on WebSocket, so the Firebase token
  // rides in the query string (short-lived, same verification as headers).
  const url = new URL(request.url);
  const token = url.searchParams.get('token') ?? '';
  let user: { uid: string };
  try {
    user = await verifyFirebaseIdToken(env.FIREBASE_API_KEY, token);
  } catch {
    return errorPayload('authentication required', 'auth_session', 401);
  }
  if (!archilConfigured(env)) {
    return errorPayload('Cloud terminal is not configured on this deployment.', 'archil_unconfigured', 501);
  }
  return handleTerminalWebSocket(request, env, user.uid, ctx);
};
