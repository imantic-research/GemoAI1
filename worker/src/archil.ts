// Archil cloud disk + sandbox integration (Gemo Cloud side).
//
// Every agent execution tool (remote_terminal / remote_python / remote_node /
// git_command), the cloud file workspace and the interactive terminal run on
// the deployment's Archil account:
//   - serverless exec: one Firecracker microVM per command, the disk mounted
//     at /mnt/archil, result returned when the command exits;
//   - S3-compatible object API (Bearer API key, no SigV4): per-session
//     workspace files under `gemo-workspaces/<uid>/<sessionId>/`;
//   - persistent sandbox: the interactive terminal shell, bridged in
//     archilTerminal.ts.
//
// Nothing here is simulated: every call hits the real control plane / object
// gateway, and failures surface as honest errors.

import type { Env } from './index';
import {
  parseListV2,
  sanitizeRelativePath,
  sanitizeSegment,
  workspaceKeyFor,
  workspaceMountPathFor,
  type WorkspaceFile,
} from './archilCore';

export {
  decodeXmlEntities,
  parseListV2,
  sanitizeRelativePath,
  sanitizeSegment,
  workspaceKeyFor,
  workspaceMountPathFor,
  type WorkspaceFile,
} from './archilCore';

export interface ArchilConfig {
  apiKey: string;
  diskId: string;
  sandboxId?: string;
  region: string;
}

const DEFAULT_REGION = 'aws-us-east-1';

const CONTROL_HOSTS: Record<string, string> = {
  'aws-us-east-1': 'https://control.green.us-east-1.aws.prod.archil.com',
  'aws-us-west-2': 'https://control.green.us-west-2.aws.prod.archil.com',
  'aws-eu-west-1': 'https://control.green.eu-west-1.aws.prod.archil.com',
};

const S3_HOSTS: Record<string, string> = {
  'aws-us-east-1': 'https://s3.green.us-east-1.aws.prod.archil.com',
  'aws-us-west-2': 'https://s3.green.us-west-2.aws.prod.archil.com',
  'aws-eu-west-1': 'https://s3.green.eu-west-1.aws.prod.archil.com',
};

export class ArchilError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'ArchilError';
  }
}

export const readArchilConfig = (env: Env): ArchilConfig | null => {
  const apiKey = env.ARCHIL_API_KEY;
  const diskId = env.ARCHIL_DISK_ID;
  if (!apiKey || !diskId) return null;
  return {
    apiKey,
    diskId,
    sandboxId: env.ARCHIL_SANDBOX_ID || undefined,
    region: env.ARCHIL_REGION || DEFAULT_REGION,
  };
};

export const archilConfigured = (env: Env): boolean => readArchilConfig(env) !== null;

const controlBase = (cfg: ArchilConfig): string =>
  CONTROL_HOSTS[cfg.region] ?? CONTROL_HOSTS[DEFAULT_REGION];

/** Absolute control-plane URL for one path (used by the terminal bridge too). */
export const controlUrlFor = (cfg: ArchilConfig, path: string): string => `${controlBase(cfg)}${path}`;

const s3Base = (cfg: ArchilConfig): string => S3_HOSTS[cfg.region] ?? S3_HOSTS[DEFAULT_REGION];

/** One uniform control-plane call; unwraps the {success, data} envelope. */
const controlCall = async (
  cfg: ArchilConfig,
  path: string,
  init?: RequestInit,
): Promise<Record<string, unknown>> => {
  let response: Response;
  try {
    response = await fetch(`${controlBase(cfg)}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch (error) {
    throw new ArchilError(
      `Archil control plane unreachable: ${error instanceof Error ? error.message : 'network error'}`,
      502,
      'archil_unreachable',
    );
  }
  const text = await response.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { success?: boolean; data?: unknown; error?: string; code?: string };
    if (!response.ok || body.success === false) {
      throw new ArchilError(
        `Archil API ${response.status}: ${body.error ?? (text.slice(0, 300) || response.statusText)}`,
        response.status === 200 ? 502 : response.status,
        body.code ?? 'archil_error',
      );
    }
    return (body.data ?? {}) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof ArchilError) throw error;
    throw new ArchilError(`Archil API returned a malformed body (${response.status})`, 502, 'archil_bad_body');
  }
};

// ---------- Path safety ----------

// ---------- Serverless exec ----------

export interface DiskExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  totalMs: number;
}

const EXEC_TIMEOUT_MAX_SECONDS = 300;

/**
 * Run one shell command in a fresh microVM with the disk mounted. The command
 * runs with its working directory inside the caller's own workspace subtree;
 * `mkdir -p` guarantees the directory exists first.
 */
export const execInWorkspace = async (
  cfg: ArchilConfig,
  uid: string,
  sessionId: string,
  command: string,
  options?: { env?: Record<string, string>; baseImage?: string; timeoutSeconds?: number },
): Promise<DiskExecResult> => {
  const cwd = workspaceMountPathFor(uid, sessionId);
  const exports = Object.entries(options?.env ?? {})
    .map(([key, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return '';
      return `export ${key}='${value.replace(/'/g, `'\\''`)}';`;
    })
    .filter(Boolean)
    .join(' ');
  const wrapped = `mkdir -p '${cwd}'; cd '${cwd}' || exit 127; ${exports}${command}`;

  const body: Record<string, unknown> = { command: wrapped };
  const timeoutSeconds = Math.floor(options?.timeoutSeconds ?? 0);
  if (timeoutSeconds > 0) {
    body.timeoutSeconds = Math.min(timeoutSeconds, EXEC_TIMEOUT_MAX_SECONDS);
  }
  if (options?.baseImage && /^[\w./:@+-]+$/.test(options.baseImage) && options.baseImage.length <= 200) {
    body.baseImage = options.baseImage;
  }

  const data = await controlCall(cfg, `/api/disks/${cfg.diskId}/exec`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const result = data as { exitCode?: unknown; stdout?: unknown; stderr?: unknown; timing?: { totalMs?: unknown } };
  return {
    exitCode: typeof result.exitCode === 'number' ? result.exitCode : null,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
    totalMs: typeof result.timing?.totalMs === 'number' ? result.timing.totalMs : 0,
  };
};

// ---------- Object API (S3-style, Bearer auth) ----------

const objectUrl = (cfg: ArchilConfig, key: string): string =>
  `${s3Base(cfg)}/${cfg.diskId}/${key.split('/').map(encodeURIComponent).join('/')}`;

const validateKey = (uid: string, sessionId: string, relative: string): string => {
  const sid = sanitizeSegment(sessionId);
  if (!sid) throw new ArchilError('sessionId is required', 400, 'bad_request');
  const root = workspaceKeyFor(uid, sid);
  if (typeof relative !== 'string' || !relative.length || relative.length > 400) {
    throw new ArchilError('path is required (max 400 chars)', 400, 'bad_request');
  }
  if (relative.startsWith('/') || relative.split('/').some((part) => part === '..')) {
    throw new ArchilError('path must stay inside the session workspace', 400, 'bad_request');
  }
  return `${root}/${relative}`;
};

export const putObject = async (
  cfg: ArchilConfig,
  key: string,
  content: string,
  contentType = 'application/octet-stream',
): Promise<void> => {
  const response = await fetch(objectUrl(cfg, key), {
    method: 'PUT',
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': contentType },
    body: content,
  });
  if (!response.ok) {
    throw new ArchilError(`object PUT failed (${response.status})`, response.status, 'archil_s3_error');
  }
};

export const getObject = async (cfg: ArchilConfig, key: string): Promise<string | null> => {
  const response = await fetch(objectUrl(cfg, key), {
    method: 'GET',
    headers: { Authorization: `Bearer ${cfg.apiKey}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new ArchilError(`object GET failed (${response.status})`, response.status, 'archil_s3_error');
  }
  return response.text();
};

const MAX_LIST_KEYS = 1_000;

/** List every object under one session's workspace subtree (paginated). */
export const listWorkspaceTree = async (
  cfg: ArchilConfig,
  root: string,
  limit = 500,
): Promise<WorkspaceFile[]> => {
  const files: WorkspaceFile[] = [];
  let token: string | null = null;
  do {
    const query = new URLSearchParams({
      'list-type': '2',
      prefix: root,
      'max-keys': '500',
    });
    if (token) query.set('continuation-token', token);
    const response = await fetch(`${s3Base(cfg)}/${cfg.diskId}?${query.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
    });
    if (!response.ok) {
      throw new ArchilError(`object LIST failed (${response.status})`, response.status, 'archil_s3_error');
    }
    const parsed = parseListV2(await response.text(), root);
    files.push(...parsed.files);
    token = parsed.truncated ? parsed.nextToken : null;
  } while (token && files.length < MAX_LIST_KEYS);
  return files.slice(0, limit);
};

export const deleteObject = async (cfg: ArchilConfig, key: string): Promise<void> => {
  const response = await fetch(objectUrl(cfg, key), { method: 'DELETE', headers: { Authorization: `Bearer ${cfg.apiKey}` } });
  if (!response.ok && response.status !== 404) {
    throw new ArchilError(`object DELETE failed (${response.status})`, response.status, 'archil_s3_error');
  }
};

const deleteAllWithConcurrency = async (cfg: ArchilConfig, keys: string[], concurrency = 8): Promise<number> => {
  let deleted = 0;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, keys.length) }, async () => {
    while (cursor < keys.length) {
      const index = cursor;
      cursor += 1;
      await deleteObject(cfg, keys[index]);
      deleted += 1;
    }
  });
  await Promise.all(workers);
  return deleted;
};

// ---------- Smart session cleanup ----------

export interface PurgeReport {
  sessionId: string;
  deletedObjects: number;
  killedProcesses: number;
  errors: string[];
}

/**
 * Delete one chat session's whole subtree on the disk and (best effort) stop
 * its terminal shells inside the sandbox. Called when the user deletes a chat
 * so cloud storage does not accumulate dead sessions.
 */
export const purgeSession = async (cfg: ArchilConfig, uid: string, sessionId: string): Promise<PurgeReport> => {
  const report: PurgeReport = { sessionId, deletedObjects: 0, killedProcesses: 0, errors: [] };
  const sid = sanitizeSegment(sessionId);
  if (!sid) {
    report.errors.push('invalid session id');
    return report;
  }
  const root = `${workspaceKeyFor(uid, sid)}/`;
  try {
    const files = await listWorkspaceTree(cfg, root);
    if (files.length) {
      report.deletedObjects = await deleteAllWithConcurrency(cfg, files.map((file) => file.key));
    }
  } catch (error) {
    report.errors.push(error instanceof Error ? error.message : String(error));
  }
  try {
    report.killedProcesses = await killSessionShells(cfg, uid, sid);
  } catch (error) {
    // The sandbox may be paused or absent — shells die with it anyway.
    report.errors.push(`sandbox cleanup skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
  return report;
};

/** Kill bash shells whose working directory is the deleted session's workspace. */
const killSessionShells = async (cfg: ArchilConfig, uid: string, sessionId: string): Promise<number> => {
  if (!cfg.sandboxId) return 0;
  const guestDir = workspaceMountPathFor(uid, sessionId);
  const script =
    `count=0; for p in $(pgrep -x bash 2>/dev/null); do ` +
    `target=$(readlink /proc/$p/cwd 2>/dev/null) && [ "$target" = '${guestDir}' ] && kill "$p" 2>/dev/null && count=$((count+1)); done; echo "$count"`;
  // There is no REST exec on sandboxes — the SDK's process WebSocket is the
  // only way in; if the sandbox is paused or unreachable the shells die with
  // it and the disk purge (done above) remains the authoritative cleanup.
  const { Archil } = await import('disk');
  const client = new Archil({ apiKey: cfg.apiKey, region: cfg.region });
  const sandbox = await client.sandboxes.get(cfg.sandboxId);
  const result = await sandbox.exec(script, { timeoutSeconds: 30 });
  const count = Number(result.stdout.trim());
  return Number.isFinite(count) ? count : 0;
};

// ---------- Sandbox management ----------

export const getSandboxState = async (cfg: ArchilConfig): Promise<Record<string, unknown> | null> => {
  if (!cfg.sandboxId) return null;
  return controlCall(cfg, `/api/sandboxes/${cfg.sandboxId}`);
};

export const resumeSandbox = async (cfg: ArchilConfig): Promise<Record<string, unknown>> => {
  if (!cfg.sandboxId) throw new ArchilError('no sandbox configured', 400, 'archil_no_sandbox');
  const state = await getSandboxState(cfg).catch(() => null);
  const status = typeof (state as { status?: unknown })?.status === 'string' ? (state as { status: string }).status : '';
  if (status === 'paused') {
    return controlCall(cfg, `/api/sandboxes/${cfg.sandboxId}/resume`, { method: 'POST', body: '{}' });
  }
  if (status === 'exited' || status === 'stopped' || status === 'failed') {
    return controlCall(cfg, `/api/sandboxes/${cfg.sandboxId}/start`, { method: 'POST', body: '{}' });
  }
  return state ?? {};
};

/** Mint a short-lived WebSocket connection URL for the sandbox process API. */
export const mintSandboxConnection = async (cfg: ArchilConfig): Promise<{ url: string; expiresAt?: string }> => {
  if (!cfg.sandboxId) throw new ArchilError('no sandbox configured', 400, 'archil_no_sandbox');
  const data = await controlCall(cfg, `/api/sandboxes/${cfg.sandboxId}/connections`, { method: 'POST', body: '{}' });
  const url = typeof (data as { url?: unknown }).url === 'string' ? (data as { url: string }).url : '';
  if (!url) throw new ArchilError('sandbox connection URL missing', 502, 'archil_bad_connection');
  return { url, expiresAt: typeof (data as { expires_at?: unknown }).expires_at === 'string' ? (data as { expires_at: string }).expires_at : undefined };
};
