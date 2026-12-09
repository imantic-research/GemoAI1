import { create } from 'zustand'
import { repairModelJson } from '../tools/jsonRepair.js'

export type InteractiveKind =
  | 'choice'
  | 'comparison'
  | 'feature'
  | 'design'
  | 'technical'
  | 'format'
  | 'model'
  | 'permission'
  | 'plan'
  | 'preview'
  | 'clarify'

export const INTERACTIVE_FENCE = 'gemo-interactive'

export type InteractiveOption = {
  id: string
  title: string
  description?: string
  icon?: string
  recommended?: boolean
}

export type InteractiveSpec = {
  kind: InteractiveKind
  question: string
  description?: string
  options: InteractiveOption[]
  questions?: string[]
  multi?: boolean
  allowCustom?: boolean
  skippable?: boolean
  actionLabel?: string
}

export const isQuestionnaireSpec = (spec: InteractiveSpec): boolean =>
  Array.isArray(spec.questions) && spec.questions.length > 0

const KINDS: readonly InteractiveKind[] = [
  'choice', 'comparison', 'feature', 'design', 'technical', 'format', 'model', 'permission', 'plan', 'preview', 'clarify',
]

const MAX_OPTIONS = 6
const MAX_TEXT = 240
const MAX_QUESTIONS = 6

const asText = (value: unknown, max = MAX_TEXT): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

const parseOption = (value: unknown, index: number): InteractiveOption | null => {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  const title = asText(record.title, 120)
  if (!title) {
    return null
  }
  const rawId = asText(record.id, 40)
  const option: InteractiveOption = {
    id: rawId || title.toLowerCase().replace(/\s+/g, '-').slice(0, 40) || `option-${index + 1}`,
    title,
    ...(asText(record.description, 200) ? { description: asText(record.description, 200) } : {}),
    ...(asText(record.icon, 4) ? { icon: asText(record.icon, 4) } : {}),
    ...(record.recommended === true ? { recommended: true } : {}),
  }
  return option
}

export const parseInteractiveSpec = (raw: string): InteractiveSpec | null => {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    const repaired = repairModelJson(raw)
    if (repaired === undefined) {
      return null
    }
    value = repaired
  }
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  let kind = KINDS.find((item) => item === record.kind)
  if (!kind) {
    const hasQuestions = Array.isArray(record.questions) && record.questions.length > 0
    if (hasQuestions) {
      kind = 'clarify'
    } else if (record.multi === true) {
      kind = 'feature'
    } else if (Array.isArray(record.options)) {
      kind = 'choice'
    } else {
      return null
    }
  }
  const question = asText(record.question, 200)
  if (!question) {
    return null
  }
  const questions = Array.isArray(record.questions)
    ? record.questions
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, 200))
        .filter((item) => item.length > 0)
        .slice(0, MAX_QUESTIONS)
    : []
  const questionnaire = questions.length >= 2
  if (!questionnaire && !Array.isArray(record.options)) {
    return null
  }
  const seen = new Set<string>()
  const options: InteractiveOption[] = []
  let recommendedSeen = false
  const rawOptions = Array.isArray(record.options) ? record.options : []
  for (const item of rawOptions.slice(0, MAX_OPTIONS)) {
    const option = parseOption(item, options.length)
    if (!option || seen.has(option.id)) {
      continue
    }
    seen.add(option.id)
    if (option.recommended && recommendedSeen) {
      delete option.recommended
    }
    if (option.recommended) {
      recommendedSeen = true
    }
    options.push(option)
  }
  if (!questionnaire && options.length < 2) {
    return null
  }
  const sensitive = kind === 'permission' || kind === 'plan'
  const multi = sensitive ? false : record.multi === true || (kind === 'feature' && record.multi !== false)
  return {
    kind,
    question,
    ...(asText(record.description, 300) ? { description: asText(record.description, 300) } : {}),
    options: questionnaire ? [] : options,
    ...(questionnaire ? { questions } : {}),
    multi,
    allowCustom: sensitive ? false : record.allowCustom !== false,
    skippable: sensitive ? false : record.skippable === true,
    ...(asText(record.actionLabel, 24) ? { actionLabel: asText(record.actionLabel, 24) } : {}),
  }
}

export type InteractiveCardState = {
  selected: string[]
  custom: string
  answers: string[]
  done: boolean
}

type InteractiveStateStore = {
  cards: Record<string, InteractiveCardState>
}

const INTERACTIVE_STATE_KEY = 'chat-demo:interactive-state'

const readPersisted = (): Record<string, InteractiveCardState> => {
  try {
    const raw = localStorage.getItem(INTERACTIVE_STATE_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as Record<string, InteractiveCardState>
    if (typeof value !== 'object' || value === null) {
      return {}
    }
    const clean: Record<string, InteractiveCardState> = {}
    for (const [id, state] of Object.entries(value)) {
      if (
        typeof state === 'object' &&
        state !== null &&
        Array.isArray(state.selected) &&
        state.selected.every((item): item is string => typeof item === 'string')
      ) {
        clean[id] = {
          selected: state.selected,
          custom: typeof state.custom === 'string' ? state.custom : '',
          answers: Array.isArray(state.answers)
            ? (state.answers as unknown[]).filter((item): item is string => typeof item === 'string')
            : [],
          done: state.done === true,
        }
      }
    }
    return clean
  } catch {
    return {}
  }
}

export const useInteractiveState = create<InteractiveStateStore>(() => ({
  cards: readPersisted(),
}))

const persist = (cards: Record<string, InteractiveCardState>) => {
  try {
    localStorage.setItem(INTERACTIVE_STATE_KEY, JSON.stringify(cards))
  } catch {
  }
}

const MAX_PERSISTED_CARDS = 200
let persistScheduled = false
const schedulePersist = (cards: Record<string, InteractiveCardState>) => {
  if (persistScheduled) {
    return
  }
  persistScheduled = true
  queueMicrotask(() => {
    persistScheduled = false
    const entries = Object.entries(cards)
    if (entries.length <= MAX_PERSISTED_CARDS) {
      persist(cards)
      return
    }
    const pruned: Record<string, InteractiveCardState> = {}
    for (const [key, state] of entries.slice(-MAX_PERSISTED_CARDS)) {
      pruned[key] = state
    }
    useInteractiveState.setState({ cards: pruned })
    persist(pruned)
  })
}

const updateCard = (key: string, update: (state: InteractiveCardState) => InteractiveCardState) => {
  useInteractiveState.setState((store) => {
    const current = store.cards[key] ?? { selected: [], custom: '', answers: [], done: false }
    const rest = { ...store.cards }
    delete rest[key]
    const next = { ...rest, [key]: update(current) }
    schedulePersist(next)
    return { cards: next }
  })
}

export const setCardSelection = (key: string, selected: string[]) =>
  updateCard(key, (state) => ({ ...state, selected, done: false }))

export const setCardCustomText = (key: string, custom: string) =>
  updateCard(key, (state) => ({ ...state, custom: custom.slice(0, 600), done: false }))

export const setCardAnswers = (key: string, answers: string[]) =>
  updateCard(key, (state) => ({
    ...state,
    answers: answers.map((answer) => answer.slice(0, 600)),
    done: false,
  }))

export const markCardDone = (key: string, selected: string[], custom: string, answers: string[] = []) =>
  updateCard(key, () => ({ selected, custom: custom.slice(0, 600), answers, done: true }))

export const getCardState = (key: string): InteractiveCardState =>
  useInteractiveState.getState().cards[key] ?? { selected: [], custom: '', answers: [], done: false }

export const forgetInteractiveCardsForMessages = (messageIds: string[]) => {
  if (messageIds.length === 0) {
    return
  }
  const doomed = new Set(messageIds)
  useInteractiveState.setState((store) => {
    const entries = Object.entries(store.cards).filter(([key]) => !doomed.has(key.split(':')[0] ?? ''))
    const next = Object.fromEntries(entries)
    if (entries.length === Object.keys(store.cards).length) {
      return store
    }
    persist(next)
    return { cards: next }
  })
}

export const composeInteractiveReply = (
  spec: InteractiveSpec,
  selectedIds: string[],
  custom: string,
  skipped = false
): string => {
  const chosen = spec.options.filter((option) => selectedIds.includes(option.id))
  const lines: string[] = []
  if (skipped) {
    lines.push('▸ ✔')
  } else if (chosen.length > 0) {
    const titles = chosen.map((option) => `“${option.title}”`)
    lines.push(spec.multi ? `▸ ${titles.join(' · ')}` : `▸ ${titles[0] ?? ''}`)
  } else if (custom.trim()) {
    return custom.trim()
  } else {
    lines.push('▸ …')
  }
  if (custom.trim()) {
    lines.push(custom.trim())
  }
  return lines.join('\n')
}

export const composeQuestionnaireReply = (
  questions: string[],
  answers: string[],
  skipped = false
): string => {
  if (skipped) {
    return '▸ ✔'
  }
  const lines = questions.map(
    (question, index) => `${index + 1}) ${answers[index]?.trim() || '—'} — ${question.slice(0, 120)}`
  )
  return ['▸', ...lines].join('\n')
}
