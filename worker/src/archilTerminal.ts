// Interactive terminal bridge: browser WebSocket <-> Archil sandbox PTY.
//
// The browser speaks a small JSON protocol over /v1/terminal/ws; this module
// forwards it to a real `bash` running inside the deployment's persistent
// Archil sandbox (the `disk` SDK owns the sandbox process wire protocol).
// Output streams back as base64 frames; input, resize and kill map 1:1.

import {
  ArchilError,
  controlUrlFor,
  readArchilConfig,
  resumeSandbox,
  sanitizeSegment,
  workspaceMountPathFor,
  type ArchilConfig,
} from './archil';
import type { Env } from './index';

interface TerminalClientMessage {
  type?: string;
  data?: string;
  cols?: number;
  rows?: number;
}

const encodeFrame = (data: Uint8Array): string => {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < data.length; i += CHUNK) {
    binary += String.fromCharCode(...data.subarray(i, i + CHUNK));
  }
  return btoa(binary);
};

const sendJson = (socket: WebSocket, payload: Record<string, unknown>): void => {
  try {
    socket.send(JSON.stringify(payload));
  } catch {
    /* client went away — the bridge tears down below */
  }
};

/** Run one command inside the sandbox through the SDK (waits for exit). */
const sandboxExec = async (
  cfg: ArchilConfig,
  command: string,
): Promise<{ status: string; exitCode?: number; stdout: string; stderr: string }> => {
  const { Archil } = await import('disk');
  const client = new Archil({ apiKey: cfg.apiKey, region: cfg.region });
  const sandbox = await client.sandboxes.get(cfg.sandboxId ?? '');
  const result = await sandbox.exec(command, { timeoutSeconds: 60 });
  return {
    status: result.status,
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
  };
};

const ensureSandboxReady = async (cfg: ArchilConfig): Promise<void> => {
  await resumeSandbox(cfg).catch(() => undefined);
  // Resume is asynchronous server-side; give it a short window before the PTY
  // opens, then let sandbox.run surface any remaining failure honestly.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const state = await fetch(controlUrlFor(cfg, `/api/sandboxes/${cfg.sandboxId}`), {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
    })
      .then((response) => response.json() as Promise<{ data?: { status?: string } }>)
      .catch(() => null);
    const status = state?.data?.status;
    if (status === 'running' || status === 'starting' || status === 'pending') return;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
};

export const handleTerminalWebSocket = async (
  request: Request,
  env: Env,
  uid: string,
  ctx: { waitUntil(promise: Promise<unknown>): void },
): Promise<Response> => {
  const cfg = readArchilConfig(env);
  if (!cfg || !cfg.sandboxId) {
    return new Response(
      JSON.stringify({ error: { message: 'Cloud terminal is not configured on this deployment.', type: 'archil_unconfigured', code: 503 } }),
      { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
    );
  }

  const url = new URL(request.url);
  const sessionId = sanitizeSegment(url.searchParams.get('session')) ?? 'default';
  const cols = Math.max(20, Math.min(500, Number(url.searchParams.get('cols')) || 120));
  const rows = Math.max(5, Math.min(200, Number(url.searchParams.get('rows')) || 32));
  const guestCwd = workspaceMountPathFor(uid, sessionId);

  const pair = new WebSocketPair();
  const server = pair[1];
  server.accept();

  ctx.waitUntil(
    (async () => {
      let closed = false;
      const tearDown = () => {
        if (closed) return;
        closed = true;
        try {
          server.close(1000);
        } catch {
          /* already closing */
        }
      };

      try {
        await ensureSandboxReady(cfg);
        const { Archil } = await import('disk');
        const client = new Archil({ apiKey: cfg.apiKey, region: cfg.region });
        const sandbox = await client.sandboxes.get(cfg.sandboxId ?? '');

        // The workspace directory must exist before the shell starts in it.
        await sandbox.exec(`mkdir -p '${guestCwd}'`, { timeoutSeconds: 60 }).catch(() => undefined);

        const process = await sandbox.run('bash --login', {
          cwd: guestCwd,
          terminal: { cols, rows },
          env: {
            TERM: 'xterm-256color',
            GEMO_CLOUD: '1',
            GEMO_SESSION_ID: sessionId,
            PS1: `\\u@\\h:\\w$ `,
          },
        });

        sendJson(server, { type: 'started', cwd: guestCwd });

        void (async () => {
          for await (const chunk of process.output) {
            sendJson(server, { type: 'output', data: encodeFrame(chunk.data) });
          }
        })();

        const resultPromise = process.wait().catch((error: unknown) => ({
          status: 'failed',
          exitCode: undefined,
          exitReason: error instanceof Error ? error.message : String(error),
        }));

        server.addEventListener('message', (event: MessageEvent) => {
          let message: TerminalClientMessage;
          try {
            message = JSON.parse(typeof event.data === 'string' ? event.data : '') as TerminalClientMessage;
          } catch {
            return;
          }
          if (message.type === 'input' && typeof message.data === 'string') {
            void process.sendInput(message.data).catch(() => undefined);
          } else if (message.type === 'resize') {
            const nextCols = Math.max(20, Math.min(500, Number(message.cols) || cols));
            const nextRows = Math.max(5, Math.min(200, Number(message.rows) || rows));
            void process.resize({ cols: nextCols, rows: nextRows }).catch(() => undefined);
          } else if (message.type === 'kill') {
            void process.kill().catch(() => undefined);
          }
        });

        server.addEventListener('close', () => {
          void process.kill().catch(() => undefined);
        });

        const result = await resultPromise;
        sendJson(server, {
          type: 'exit',
          status: result.status,
          exitCode: result.exitCode,
          exitReason: result.exitReason,
        });
        tearDown();
      } catch (error) {
        sendJson(server, {
          type: 'error',
          message: error instanceof ArchilError || error instanceof Error ? error.message : 'terminal bridge failed',
        });
        tearDown();
      }
    })(),
  );

  return new Response(null, { status: 101, webSocket: pair[0] });
};
