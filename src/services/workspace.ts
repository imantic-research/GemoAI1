import { create } from 'zustand'
import type { EngineMode } from './chat/engineRouting.js'

export type WorkspaceMode = 'chat' | 'agent'

const AGENT_KEY = 'chat-demo:workspace-agent'
const ENGINE_KEY = 'chat-demo:engine-override'

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
  }
}

type WorkspaceState = {
  mode: WorkspaceMode
  agentId: string
  engineOverride: EngineMode
}

export const useWorkspace = create<WorkspaceState>(() => ({
  mode: read('chat-demo:workspace-mode') === 'agent' ? 'agent' : 'chat',
  agentId: read(AGENT_KEY) ?? 'gemo',
  engineOverride: 'auto',
}))

try {
  if (localStorage.getItem(ENGINE_KEY) !== null) {
    localStorage.removeItem(ENGINE_KEY)
  }
} catch {
}

export const setWorkspaceAgent = (agentId: string) => {
  write(AGENT_KEY, agentId)
  useWorkspace.setState({ agentId })
}

