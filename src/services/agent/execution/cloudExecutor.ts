// Cloud executor: the Executor contract backed by the Gemo Cloud workspace
// (serverless execution on the account's Archil disk, files persisted per
// chat session under the caller's own subtree).
//
// Everything is real: commands run in Firecracker microVMs with Python 3.10 /
// Node 24 / git available, and files survive across calls.

import {
  EXECUTION_LIMITS,
  capExecutionOutput,
  checkExecutionPermission,
  sanitizeEnv,
  type ExecutionEnvironment,
  type ExecutionKind,
  type ExecutionRequest,
  type ExecutionResult,
  type Executor,
} from './executors.js'
import { cloudRequest, cloudWorkspaceStatus } from '../cloudWorkspace.js'

type CloudExecResponse = {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number | null
  executed: boolean
  durationMs: number
}

type CloudFileListResponse = {
  ok: boolean
  files: { path: string; size: number }[]
}

export const createCloudExecutor = (workspaceId: string): Executor => {
  const activeControllers = new Set<AbortController>()

  const guardedRequest = async <T>(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> => {
    const controller = new AbortController()
    activeControllers.add(controller)
    const onOuterAbort = () => controller.abort(signal?.reason ?? 'aborted')
    signal?.addEventListener('abort', onOuterAbort, { once: true })
    try {
      return await cloudRequest<T>(path, body, controller.signal)
    } finally {
      signal?.removeEventListener('abort', onOuterAbort)
      activeControllers.delete(controller)
    }
  }

  const configured = (): boolean => cloudWorkspaceStatus() === 'available'

  const notConfigured = (op: string): ExecutionResult => ({
    ok: false,
    stdout: '',
    stderr: `Gemo Cloud workspace is not available (or you are signed out) — ${op} was not executed`,
    exitCode: null,
    executed: false,
    durationMs: 0,
    executor: 'remote',
    refusal: 'cloud workspace unavailable — honest refusal, no fake execution',
  })

  return {
    kind: 'remote',
    isConfigured: configured,
    describe: (): ExecutionEnvironment => ({
      id: `gemo-cloud:${workspaceId}`,
      kind: 'remote',
      capabilities: configured() ? ['terminal', 'python', 'node', 'git', 'file'] : [],
      python: configured() ? { version: 'CPython 3.10 (cloud disk VM)', pip: true } : undefined,
      node: configured() ? { version: 'Node.js 24 (cloud disk VM)', packageManager: 'npm' } : undefined,
      git: configured() ? { version: 'git 2.34 (cloud disk VM)' } : undefined,
    }),
    execute: async (request: ExecutionRequest): Promise<ExecutionResult> => {
      if (!configured()) return notConfigured(request.kind)
      const permission = checkExecutionPermission('remote_execute')
      if (permission.decision === 'refused') {
        return {
          ok: false, stdout: '', stderr: permission.reason, exitCode: null,
          executed: false, durationMs: 0, executor: 'remote', refusal: permission.reason,
        }
      }
      const startedAt = Date.now()
      try {
        const result = await guardedRequest<CloudExecResponse>('/v1/exec/executions', {
          kind: request.kind,
          command: request.command,
          workspaceId,
          env: sanitizeEnv(request.env),
          timeoutMs: request.timeoutMs ?? EXECUTION_LIMITS.timeoutMs,
          ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
        }, request.signal)
        const capped = capExecutionOutput(result.stdout ?? '', result.stderr ?? '')
        return {
          ok: result.exitCode === 0,
          stdout: capped.stdout,
          stderr: capped.stderr,
          exitCode: result.exitCode,
          executed: result.executed === true,
          durationMs: Date.now() - startedAt,
          executor: 'remote',
        }
      } catch (error) {
        return {
          ok: false,
          stdout: '',
          stderr: error instanceof Error ? error.message : String(error),
          exitCode: null,
          executed: false,
          durationMs: Date.now() - startedAt,
          executor: 'remote',
          refusal: 'cloud execution request failed',
        }
      }
    },
    readFile: async (path, signal) => {
      if (!configured()) return { ok: false, content: '', error: 'Gemo Cloud workspace is not available' }
      try {
        const result = await guardedRequest<{ ok: boolean; content: string }>('/v1/exec/files/read', {
          workspaceId,
          path,
        }, signal)
        return { ok: true, content: result.content ?? '' }
      } catch (error) {
        return { ok: false, content: '', error: error instanceof Error ? error.message : String(error) }
      }
    },
    writeFile: async (path, content, signal) => {
      if (!configured()) return { ok: false, error: 'Gemo Cloud workspace is not available' }
      if (content.length > EXECUTION_LIMITS.writeChars) {
        return { ok: false, error: `content exceeds limit (${content.length} > ${EXECUTION_LIMITS.writeChars})` }
      }
      try {
        await guardedRequest('/v1/exec/files/write', { workspaceId, path, content }, signal)
        return { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    listFiles: async (prefix, signal) => {
      if (!configured()) return { ok: false, files: [], error: 'Gemo Cloud workspace is not available' }
      try {
        const result = await guardedRequest<CloudFileListResponse>('/v1/exec/files/list', {
          workspaceId,
          prefix: prefix ?? '',
        }, signal)
        return { ok: true, files: (result.files ?? []).slice(0, EXECUTION_LIMITS.listFilesMax) }
      } catch (error) {
        return { ok: false, files: [], error: error instanceof Error ? error.message : String(error) }
      }
    },
    cancelAll: (reason) => {
      for (const controller of activeControllers) controller.abort(reason)
      activeControllers.clear()
    },
  }
}

/** The kinds the cloud executor accepts (used for honest capability routing). */
export const cloudCapabilities = (): ExecutionKind[] =>
  cloudWorkspaceStatus() === 'available' ? ['terminal', 'python', 'node', 'git', 'file'] : []
