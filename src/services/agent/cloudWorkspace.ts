// Gemo Cloud workspace (Archil disk + sandbox) client-side service.
//
// Talks to the Worker's /v1/exec/* and /v1/terminal/ws routes. Availability is
// probed once per sign-in and cached; the executor, the terminal panel and the
// agent system prompt all read from this store.

import { create } from 'zustand'
import { API_ORIGIN } from '../api/client.js'
import { currentToken, ensureFreshToken } from '../auth/store.js'

export type CloudWorkspaceStatus = 'unknown' | 'checking' | 'available' | 'unavailable'

export type CloudWorkspaceInfo = {
  region?: string
  sandboxStatus?: string | null
  workspaceRoot?: string
  capabilities?: string[]
}

type CloudWorkspaceState = {
  status: CloudWorkspaceStatus
  info: CloudWorkspaceInfo | null
  checkedAt: number
}

export const useCloudWorkspace = create<CloudWorkspaceState>(() => ({
  status: 'unknown',
  info: null,
  checkedAt: 0,
}))

export const cloudWorkspaceInfo = (): CloudWorkspaceInfo | null => useCloudWorkspace.getState().info
export const cloudWorkspaceStatus = (): CloudWorkspaceStatus => useCloudWorkspace.getState().status

const cloudHeaders = async (): Promise<HeadersInit | null> => {
  const token = (await ensureFreshToken()) || currentToken()
  if (!token) return null
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  }
}

/** Probe /v1/exec/status once and cache the result for a minute. */
export const refreshCloudWorkspaceStatus = async (force = false): Promise<CloudWorkspaceStatus> => {
  const state = useCloudWorkspace.getState()
  if (!force && state.status !== 'unknown' && Date.now() - state.checkedAt < 60_000) {
    return state.status
  }
  const token = currentToken()
  if (!token) {
    useCloudWorkspace.setState({ status: 'unavailable', info: null, checkedAt: Date.now() })
    return 'unavailable'
  }
  useCloudWorkspace.setState({ status: 'checking' })
  try {
    const response = await fetch(`${API_ORIGIN}/v1/exec/status`, {
      headers: await cloudHeaders() ?? {},
    })
    if (!response.ok) {
      useCloudWorkspace.setState({ status: 'unavailable', info: null, checkedAt: Date.now() })
      return 'unavailable'
    }
    const body = (await response.json()) as { configured?: boolean } & CloudWorkspaceInfo
    const available = body.configured === true
    useCloudWorkspace.setState({
      status: available ? 'available' : 'unavailable',
      info: available
        ? {
            region: body.region,
            sandboxStatus: body.sandboxStatus ?? null,
            workspaceRoot: body.workspaceRoot,
            capabilities: body.capabilities ?? [],
          }
        : null,
      checkedAt: Date.now(),
    })
    return available ? 'available' : 'unavailable'
  } catch {
    useCloudWorkspace.setState({ status: 'unavailable', info: null, checkedAt: Date.now() })
    return 'unavailable'
  }
}

/** POST a JSON body to one /v1/exec route with the caller's Firebase token. */
export const cloudRequest = async <T>(
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> => {
  const headers = await cloudHeaders()
  if (!headers) {
    throw new Error('sign in to use the Gemo Cloud workspace')
  }
  const response = await fetch(`${API_ORIGIN}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  })
  const text = await response.text().catch(() => '')
  let parsed: unknown = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = null
  }
  if (!response.ok) {
    const message =
      typeof (parsed as { error?: { message?: string } })?.error?.message === 'string'
        ? (parsed as { error: { message: string } }).error.message
        : `cloud request failed (${response.status})`
    throw new Error(message)
  }
  return parsed as T
}

export type PurgeReport = {
  sessionId: string
  deletedObjects: number
  killedProcesses: number
  errors: string[]
}

/**
 * Delete one chat session's whole workspace subtree on the cloud disk (and
 * stop its sandbox shells). Fire-and-forget from the chat-delete flow: local
 * deletion never waits on the network.
 */
export const purgeCloudSessions = (sessionIds: string[]): void => {
  if (!sessionIds.length || !currentToken()) return
  void cloudRequest<{ purged: PurgeReport[] }>('/v1/sessions/purge', { sessionIds }).catch(() => undefined)
}
