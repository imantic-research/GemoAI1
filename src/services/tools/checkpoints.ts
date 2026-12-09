import type { OpenAIChatMessage } from '../api/openai.js'
import { trimTrailToSafeBoundary } from './contextCompact.js'
import type { AgentReason, AgentToolName } from './types.js'

export type CheckpointToolRecord = {
  tool: AgentToolName | string
  argsSummary: string
  ok: boolean
  summary: string
  at: number
}

export type TaskCheckpoint = {
  taskId: string
  sessionId: string
  goal: string
  phase: string
  completedSteps: number
  toolHistory: CheckpointToolRecord[]
  agentTrail: OpenAIChatMessage[]
  filesDelivered: number
  failure?: { reason: AgentReason | string; message: string }
  resumeNote?: string
  providerId: string
  modelId: string
  thinking?: boolean
  effort?: string
  schemaVersion?: number
  status: 'running' | 'stopped' | 'failed' | 'resumable' | 'done' | 'superseded'
  savedAt: number
  expiresAt?: number
}

const KEY = 'gemocode:agent-checkpoints'
const MAX_CHECKPOINTS = 8
const MAX_CHECKPOINT_BYTES = 512 * 1024
export const CHECKPOINT_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const CHECKPOINT_SCHEMA_VERSION = 1
const TRAIL_TOOL_OUTPUT_LIMIT = 6000
const TRAIL_MESSAGE_LIMIT = 80

const readAll = (): Record<string, TaskCheckpoint> => {
  try {
    const raw = localStorage.getItem(KEY)
    const all = raw ? (JSON.parse(raw) as Record<string, TaskCheckpoint>) : {}
    const now = Date.now()
    let pruned = false
    for (const [id, checkpoint] of Object.entries(all)) {
      const expiresAt = checkpoint.expiresAt ?? checkpoint.savedAt + CHECKPOINT_TTL_MS
      if (expiresAt < now) {
        delete all[id]
        pruned = true
      }
    }
    if (pruned) {
      try {
        localStorage.setItem(KEY, JSON.stringify(all))
      } catch {
      }
    }
    return all
  } catch {
    return {}
  }
}

const writeAll = (all: Record<string, TaskCheckpoint>) => {
  try {
    const now = Date.now()
    let entries = Object.values(all)
      .filter(
        (item) =>
          item.status !== 'done' &&
          item.status !== 'superseded' &&
          (item.expiresAt ?? item.savedAt + CHECKPOINT_TTL_MS) >= now
      )
      .sort((a, b) => b.savedAt - a.savedAt)
    if (entries.length > MAX_CHECKPOINTS) {
      const head = entries.slice(0, MAX_CHECKPOINTS)
      const overflow = entries.slice(MAX_CHECKPOINTS)
      const budgetHead = JSON.stringify(head).length
      const kept: typeof overflow = []
      let used = budgetHead
      for (const item of overflow) {
        const size = JSON.stringify(item).length
        if (used + size > MAX_CHECKPOINT_BYTES) {
          break
        }
        kept.push(item)
        used += size
      }
      entries = [...head, ...kept]
    }
    localStorage.setItem(
      KEY,
      JSON.stringify(Object.fromEntries(entries.map((item) => [item.sessionId, item])))
    )
  } catch {
  }
}

const sanitizeTrail = (trail: OpenAIChatMessage[]): OpenAIChatMessage[] =>
  trimTrailToSafeBoundary(trail, TRAIL_MESSAGE_LIMIT).map((message) => {
    if (message.role === 'tool' && typeof message.content === 'string' && message.content.length > TRAIL_TOOL_OUTPUT_LIMIT) {
      const head = message.content.slice(0, TRAIL_TOOL_OUTPUT_LIMIT - 300)
      const tail = message.content.slice(-200)
      const dropped = message.content.length - (TRAIL_TOOL_OUTPUT_LIMIT - 300) - 200
      return { ...message, content: `${head}\n…[truncated ${dropped} chars for storage]…\n${tail}` }
    }
    return message
  })

export const saveCheckpoint = (checkpoint: TaskCheckpoint) => {
  const all = readAll()
  all[checkpoint.sessionId] = {
    ...checkpoint,
    agentTrail: sanitizeTrail(checkpoint.agentTrail),
    expiresAt: Date.now() + CHECKPOINT_TTL_MS,
  }
  writeAll(all)
}

let checkpointDebounceTimer: ReturnType<typeof setTimeout> | null = null
let pendingCheckpoint: TaskCheckpoint | null = null

const flushPendingCheckpoint = () => {
  if (checkpointDebounceTimer) {
    clearTimeout(checkpointDebounceTimer)
    checkpointDebounceTimer = null
  }
  if (pendingCheckpoint) {
    const cp = pendingCheckpoint
    pendingCheckpoint = null
    saveCheckpoint(cp)
  }
}

export const saveCheckpointDebounced = (checkpoint: TaskCheckpoint) => {
  if (checkpoint.status !== 'running') {
    flushPendingCheckpoint()
    saveCheckpoint(checkpoint)
    return
  }
  pendingCheckpoint = checkpoint
  if (checkpointDebounceTimer) {
    return
  }
  checkpointDebounceTimer = setTimeout(() => {
    checkpointDebounceTimer = null
    flushPendingCheckpoint()
  }, 2500)
}

export const flushCheckpoints = () => {
  flushPendingCheckpoint()
}

export const getCheckpoint = (sessionId: string): TaskCheckpoint | null =>
  readAll()[sessionId] ?? null

export const hasResumableCheckpoint = (sessionId: string): boolean => {
  const checkpoint = readAll()[sessionId]
  return (
    !!checkpoint &&
    (checkpoint.status === 'resumable' ||
      checkpoint.status === 'running' ||
      checkpoint.status === 'stopped' ||
      checkpoint.status === 'failed') &&
    checkpoint.agentTrail.length > 0
  )
}

export const clearCheckpoint = (sessionId: string) => {
  const all = readAll()
  if (all[sessionId]) {
    delete all[sessionId]
    writeAll(all)
  }
}

export const clearAllCheckpoints = (): number => {
  const all = readAll()
  const count = Object.keys(all).length
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* noop */
  }
  return count
}

export const checkpointStats = (): { count: number; oldestAt?: number; newestAt?: number; bytes: number } => {
  const all = readAll()
  const entries = Object.values(all)
  const timestamps = entries.map((item) => item.savedAt)
  return {
    count: entries.length,
    oldestAt: timestamps.length > 0 ? Math.min(...timestamps) : undefined,
    newestAt: timestamps.length > 0 ? Math.max(...timestamps) : undefined,
    bytes: new Blob([JSON.stringify(all)]).size,
  }
}

export const markCheckpointConsumed = (sessionId: string) => {
  const all = readAll()
  const checkpoint = all[sessionId]
  if (checkpoint && checkpoint.status === 'resumable') {
    checkpoint.status = 'running'
    checkpoint.savedAt = Date.now()
    writeAll(all)
  }
}

export const summarizeArgs = (input: Record<string, unknown>): string => {
  const text = JSON.stringify(input) ?? '{}'
  return text.length > 160 ? `${text.slice(0, 160)}…` : text
}
