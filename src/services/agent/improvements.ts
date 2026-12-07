import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { addMemory } from '../memory/store.js'

export type ImprovementKind = 'path-verification' | 'quality-fix' | 'loop-guard'

export type ImprovementSuggestion = {
  id: string
  kind: ImprovementKind
  taskSummary: string
  evidence: string
  proposedRule: string
  status: 'pending' | 'approved' | 'dismissed'
  createdAt: number
  sessionId: string
}

const PROPOSED_RULES: Record<ImprovementKind, string> = {
  'path-verification':
    'Before naming a file path in a final answer, verify it exists in the workspace (list_project_files / read_project_file). Never reference a path that was not verified.',
  'quality-fix':
    'Run the strongest available verification (run_tests / preview_run / self-check) BEFORE presenting the result, so avoidable issues never reach the final answer.',
  'loop-guard':
    'If a tool call fails twice with identical arguments, change the approach (different tool or different parameters) instead of retrying the same call.',
}

const KEY = 'gemocode:improvements'
const MAX_ENTRIES = 20
const DEDUPE_WINDOW_MS = 24 * 3600 * 1000

const read = (): ImprovementSuggestion[] => {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) {
      return []
    }
    const saved = JSON.parse(raw) as ImprovementSuggestion[]
    return Array.isArray(saved) ? saved.filter((entry) => entry && typeof entry.id === 'string').slice(0, MAX_ENTRIES) : []
  } catch {
    return []
  }
}

const write = (entries: ImprovementSuggestion[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries.slice(0, MAX_ENTRIES)))
  } catch {
  }
}

type ImprovementsState = { suggestions: ImprovementSuggestion[] }

export const useImprovements = create<ImprovementsState>(() => ({ suggestions: read() }))

const persist = (suggestions: ImprovementSuggestion[]) => {
  useImprovements.setState({ suggestions })
  write(suggestions)
}

export const recordImprovementObservation = (
  kind: ImprovementKind,
  sessionId: string,
  taskSummary: string,
  evidence: string
) => {
  try {
    const existing = useImprovements.getState().suggestions
    const now = Date.now()
    const recent = existing.find(
      (entry) =>
        entry.kind === kind &&
        entry.status !== 'dismissed' &&
        now - entry.createdAt < DEDUPE_WINDOW_MS
    )
    if (recent) {
      return
    }
    const suggestion: ImprovementSuggestion = {
      id: `imp_${createId()}`,
      kind,
      taskSummary: taskSummary.replace(/\s+/g, ' ').slice(0, 120),
      evidence: evidence.replace(/\s+/g, ' ').slice(0, 400),
      proposedRule: PROPOSED_RULES[kind],
      status: 'pending',
      createdAt: now,
      sessionId,
    }
    persist([suggestion, ...existing].slice(0, MAX_ENTRIES))
  } catch {
  }
}

export const approveImprovement = (id: string) => {
  persist(
    useImprovements.getState().suggestions.map((entry) =>
      entry.id === id ? { ...entry, status: 'approved' as const } : entry
    )
  )
  const suggestion = useImprovements.getState().suggestions.find((entry) => entry.id === id)
  if (suggestion) {
    addMemory(suggestion.proposedRule, 'instruction', { source: 'user', baseScore: 0.85 })
  }
}

export const dismissImprovement = (id: string) => {
  persist(
    useImprovements.getState().suggestions.map((entry) =>
      entry.id === id ? { ...entry, status: 'dismissed' as const } : entry
    )
  )
}

export const clearResolvedImprovements = () => {
  persist(useImprovements.getState().suggestions.filter((entry) => entry.status === 'pending'))
}
