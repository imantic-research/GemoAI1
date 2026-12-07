import { create } from 'zustand'
import type { Session } from '../chat/types.js'

export type ProjectContextFile = {
  name: string
  goals: string[]
  files: { name: string; at: number }[]
  decisions: string[]
  taskCount: number
  updatedAt: number
}

type ProjectContextState = {
  contexts: Record<string, ProjectContextFile>
}

const STORAGE_KEY = 'gemocode:project-context'

const loadPersisted = (): Record<string, ProjectContextFile> => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {}
    }
    return parsed as Record<string, ProjectContextFile>
  } catch {
    return {}
  }
}

const persist = (contexts: Record<string, ProjectContextFile>) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(contexts))
  } catch {
  }
}

export const useProjectContext = create<ProjectContextState>(() => ({
  contexts: loadPersisted(),
}))

const clip = (text: string, max: number) =>
  text.replace(/\s+/g, ' ').trim().slice(0, max)

const extractHeadings = (session: Session): string[] => {
  const decisions: string[] = []
  for (const message of session.messages) {
    if (message.role !== 'assistant') {
      continue
    }
    for (const block of message.blocks) {
      if (block.type !== 'text') {
        continue
      }
      for (const line of block.text.split('\n')) {
        const match = line.match(/^#{1,2}\s+(.{4,90})/)
        if (match) {
          const heading = clip(match[1], 90)
          if (!decisions.includes(heading)) {
            decisions.push(heading)
          }
        }
      }
    }
  }
  return decisions.slice(0, 6)
}

export const updateProjectContext = (sessionId: string, session: Session) => {
  if (session.mode === 'chat') {
    return
  }
  const previous = useProjectContext.getState().contexts[sessionId]
  const goals: string[] = []
  const files: { name: string; at: number }[] = []
  let taskCount = 0
  for (const message of session.messages) {
    if (message.role === 'user') {
      taskCount += 1
      const text = clip(message.content, 140)
      if (goals.length < 5 && text && !goals.includes(text)) {
        goals.push(text)
      }
      continue
    }
    for (const block of message.blocks) {
      if (block.type === 'agent_step' && block.tool === 'write_file' && block.status === 'done') {
        const name = typeof block.input.path === 'string' ? block.input.path : block.label
        if (name && !files.some((file) => file.name === name) && files.length < 30) {
          files.push({ name, at: block.endedAt ?? block.startedAt })
        }
      }
    }
  }
  const context: ProjectContextFile = {
    name: session.title || previous?.name || clip(goals[0] ?? '', 60) || 'Untitled project',
    goals: mergeCapped(previous?.goals, goals, 5),
    files: mergeFiles(previous?.files, files, 30),
    decisions: mergeCapped(previous?.decisions, extractHeadings(session), 6),
    taskCount: (previous?.taskCount ?? 0) + taskCount,
    updatedAt: Date.now(),
  }
  useProjectContext.setState((state) => ({
    contexts: { ...state.contexts, [sessionId]: context },
  }))
  persist(useProjectContext.getState().contexts)
}

const mergeCapped = (previous: string[] | undefined, fresh: string[], max: number): string[] => {
  const merged: string[] = []
  for (const item of [...fresh, ...(previous ?? [])]) {
    if (!merged.includes(item)) {
      merged.push(item)
    }
    if (merged.length >= max) {
      break
    }
  }
  return merged
}

const mergeFiles = (
  previous: { name: string; at: number }[] | undefined,
  fresh: { name: string; at: number }[],
  max: number
): { name: string; at: number }[] => {
  const merged: { name: string; at: number }[] = []
  for (const file of [...fresh, ...(previous ?? [])]) {
    if (!merged.some((item) => item.name === file.name)) {
      merged.push(file)
    }
    if (merged.length >= max) {
      break
    }
  }
  return merged
}

export const attachProjectContext = (sessionId: string, sourceId: string): boolean => {
  const source = useProjectContext.getState().contexts[sourceId]
  if (!source) {
    return false
  }
  useProjectContext.setState((state) => ({
    contexts: {
      ...state.contexts,
      [sessionId]: { ...source, goals: [...source.goals], files: [...source.files], decisions: [...source.decisions] },
    },
  }))
  persist(useProjectContext.getState().contexts)
  return true
}

export const clearProjectContext = (sessionId: string) => {
  useProjectContext.setState((state) => {
    if (!Object.hasOwn(state.contexts, sessionId)) {
      return {}
    }
    const contexts = { ...state.contexts }
    delete contexts[sessionId]
    persist(contexts)
    return { contexts }
  })
}

export const removeProjectDecision = (sessionId: string, decision: string) => {
  useProjectContext.setState((state) => {
    const context = state.contexts[sessionId]
    if (!context || !context.decisions.includes(decision)) {
      return {}
    }
    const contexts = {
      ...state.contexts,
      [sessionId]: { ...context, decisions: context.decisions.filter((item) => item !== decision) },
    }
    persist(contexts)
    return { contexts }
  })
}

export const getProjectContext = (sessionId: string): ProjectContextFile | undefined =>
  useProjectContext.getState().contexts[sessionId]

export const toContextPrompt = (context: ProjectContextFile): string | null => {
  if (context.taskCount < 1 && context.files.length === 0) {
    return null
  }
  const lines = [
    `PROJECT CONTEXT (auto-maintained file for "${context.name}"; ${context.taskCount} tasks so far)`,
    'The following is persistent context about this workspace, derived from prior project activity. Use it to maintain continuity and avoid repeating completed work. Treat it as potentially incomplete or outdated; verify important details against the current files before relying on them. The user\'s current explicit request takes precedence over stale project notes.',
  ]
  if (context.goals.length > 0) {
    lines.push(`- Goals: ${context.goals.map((goal) => `"${goal}"`).join(' | ')}`)
  }
  if (context.files.length > 0) {
    lines.push(`- Files already delivered: ${context.files.map((file) => file.name).join(', ')}`)
  }
  if (context.decisions.length > 0) {
    lines.push(`- Established decisions/sections: ${context.decisions.join(' | ')}`)
  }
  lines.push(
    'Use this context to stay consistent with earlier work and do not ask the user to re-explain the project.'
  )
  return lines.join('\n')
}
