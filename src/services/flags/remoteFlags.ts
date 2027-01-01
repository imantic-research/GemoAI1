/**
 * v3.9 — Remote feature flags (أعلام الميزات من الخادم).
 *
 * The Worker already owns a complete flag engine (`worker/src/flags.ts`:
 * kill switch, per-user / per-email / per-country targeting, percentage
 * rollout) behind `GET /v1/flags`, maintained through `POST /v1/admin/flags`.
 * Nothing in the app ever read it. This module is the missing consumer.
 *
 * Contract:
 *  - The server's evaluated value is an UPPER BOUND on a feature. A feature the
 *    server turned off is off for everyone it targets, whatever the local
 *    setting says; a feature the server allows is still governed locally.
 *  - An unknown flag (never configured on the server) allows the feature — the
 *    local settings decide, exactly as before this module existed.
 *  - Flags load in the background after boot and refresh every
 *    REFRESH_INTERVAL_MS; the last good answer is cached on the device so the
 *    bound also applies offline. Failure never blocks and never throws.
 *  - The tools registry receives the bound through an injected gate
 *    (`setRemoteFlagGate`) so the tool core stays free of store imports.
 */
import { create } from 'zustand'
import { deviceHeaders, sessionToken } from '../auth/deviceCredential.js'
import { setRemoteFlagGate } from '../tools/core/registry.js'

/** The feature flags this app knows how to bound. Any other id is ignored. */
export const REMOTE_FLAG_IDS = ['memory', 'skills', 'web_search', 'auto_compact'] as const
export type RemoteFlagId = (typeof REMOTE_FLAG_IDS)[number]

export type RemoteFlagState = {
  id: string
  /** The server's evaluated value for this device (truthy = allowed). */
  allowed: boolean
  /** Why the server decided this — surfaced for honest diagnostics. */
  reason: 'kill_switch' | 'targeted' | 'rollout' | 'default' | string
  rolloutPercent: number
}

export type RemoteFlagsSnapshot = {
  flags: Partial<Record<RemoteFlagId, RemoteFlagState>>
  /** epoch ms of the last successful server answer (0 = never). */
  loadedAt: number
}

const STORAGE_KEY = 'chat-demo:remote-flags'
const REFRESH_INTERVAL_MS = 10 * 60 * 1000
const FETCH_TIMEOUT_MS = 8_000
const KNOWN_IDS: ReadonlySet<string> = new Set(REMOTE_FLAG_IDS)

const readCached = (): RemoteFlagsSnapshot => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { flags: {}, loadedAt: 0 }
    const parsed = JSON.parse(raw) as RemoteFlagsSnapshot
    if (!parsed || typeof parsed !== 'object' || typeof parsed.loadedAt !== 'number' || !parsed.flags) {
      return { flags: {}, loadedAt: 0 }
    }
    const flags: RemoteFlagsSnapshot['flags'] = {}
    for (const [id, state] of Object.entries(parsed.flags)) {
      if (KNOWN_IDS.has(id) && state && typeof state.allowed === 'boolean') {
        flags[id as RemoteFlagId] = state
      }
    }
    return { flags, loadedAt: parsed.loadedAt }
  } catch {
    return { flags: {}, loadedAt: 0 }
  }
}

export const useRemoteFlags = create<RemoteFlagsSnapshot>(() => readCached())

const persist = (snapshot: RemoteFlagsSnapshot): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
  } catch {
    // Storage unavailable: the flags live for this session only.
  }
}

let refreshing: Promise<void> | null = null

const applyEvaluations = (evaluations: unknown): boolean => {
  if (!Array.isArray(evaluations)) return false
  const flags: RemoteFlagsSnapshot['flags'] = {}
  for (const entry of evaluations) {
    const id = (entry as { id?: unknown })?.id
    if (typeof id !== 'string' || !KNOWN_IDS.has(id)) continue
    const value = (entry as { value?: unknown })?.value
    const reason = (entry as { reason?: unknown })?.reason
    const rolloutPercent = (entry as { rolloutPercent?: unknown })?.rolloutPercent
    flags[id as RemoteFlagId] = {
      id,
      allowed: Boolean(value),
      reason: typeof reason === 'string' ? reason : 'default',
      rolloutPercent: typeof rolloutPercent === 'number' ? rolloutPercent : 0,
    }
  }
  const snapshot: RemoteFlagsSnapshot = { flags, loadedAt: Date.now() }
  useRemoteFlags.setState(snapshot)
  persist(snapshot)
  return true
}

/**
 * Fetches the flags for this device from the Worker. Concurrent calls share one
 * request. Resolves (never throws) even when the Worker is unreachable.
 */
export const refreshRemoteFlags = (): Promise<void> => {
  if (refreshing) return refreshing
  refreshing = (async () => {
    try {
      const token = sessionToken()
      const response = await fetch('/v1/flags', {
        headers: { ...deviceHeaders(), Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (!response.ok) return
      const body = (await response.json()) as { flags?: unknown }
      applyEvaluations(body.flags)
    } catch {
      // Offline, timed out or a deployment without D1: the cached answer stays in force.
    }
  })()
  refreshing.finally(() => {
    refreshing = null
  })
  return refreshing
}

/** Starts the background refresh loop once per app session (idempotent). */
let loopStarted = false
export const startRemoteFlags = (): void => {
  void refreshRemoteFlags()
  if (loopStarted || typeof window === 'undefined') return
  loopStarted = true
  window.setInterval(() => void refreshRemoteFlags(), REFRESH_INTERVAL_MS)
  window.addEventListener('online', () => void refreshRemoteFlags())
}

/**
 * Whether the server allows a feature for this device. Unknown flags allow it:
 * the local settings decide, exactly as before remote flags existed.
 */
export const remoteAllowed = (id: RemoteFlagId): boolean => {
  const state = useRemoteFlags.getState().flags[id]
  return state ? state.allowed : true
}

/** The server's decision for one flag (diagnostics), or null when it never answered. */
export const remoteFlagState = (id: RemoteFlagId): RemoteFlagState | null =>
  useRemoteFlags.getState().flags[id] ?? null

// The tools registry asks this gate before declaring a tool whose
// `remoteFlag` is set; it stays null (everything allowed) until this module loads.
setRemoteFlagGate((id) => remoteAllowed(id as RemoteFlagId))
