import { create } from 'zustand'
import { createId } from '../../utils/id.js'

export type PromptItem = {
  id: string
  name: string
  content: string
  builtIn: boolean
  createdAt: number
}

const STORAGE_KEY = 'chat-demo:prompt-library'
const MAX_PROMPTS = 200
export const PROMPT_NAME_MAX = 40
export const PROMPT_CONTENT_MAX = 4000

const builtinPrompts = (): PromptItem[] => [
  {
    id: 'prompt-translate',
    name: 'Translate',
    content:
      'Translate the text below. Keep the original tone and formatting, and reply with the translation only:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-summarize',
    name: 'Summarize',
    content: 'Summarize the text below in 3 bullet points, then a one-sentence takeaway:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-code-review',
    name: 'Code review',
    content:
      'Review the code below. Point out bugs, edge cases and readability issues, and give fixed code snippets where possible:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-explain',
    name: 'Explain simply',
    content:
      'Explain the following as if I am a complete beginner: use a short analogy and one concrete example:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-polish',
    name: 'Polish writing',
    content:
      'Polish the text below for clarity and tone while keeping my meaning. Then list briefly what you changed:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-brainstorm',
    name: 'Brainstorm',
    content:
      'Brainstorm 10 ideas about the topic below. For each idea, add one line explaining why it works:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-role-senior-dev',
    name: 'Act as senior dev',
    content:
      'Act as a senior software engineer. Review my plan below: list risks I missed, suggest the simplest solution, and sketch the key files or components:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-sql-query',
    name: 'Write SQL',
    content:
      'Write a SQL query for the requirement below. Give the final query first, then a short explanation of each clause:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-email-reply',
    name: 'Draft email reply',
    content:
      'Draft a professional reply to the email below. Keep it short, friendly, and end with a clear next step:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-unit-test',
    name: 'Write unit tests',
    content:
      'Write unit tests for the code below. Cover the happy path, edge cases, and failure modes; use a table of test cases first:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-step-by-step',
    name: 'Step-by-step guide',
    content:
      'Explain how to do the task below as a numbered step-by-step guide. Each step: one action + why it matters:\n\n',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'prompt-compare',
    name: 'Compare options',
    content:
      'Compare the options below in a table: key differences, pros, cons, and a final recommendation for a small team:\n\n',
    builtIn: true,
    createdAt: 0,
  },
]

type PromptsState = {
  items: PromptItem[]
}

const readStored = (): PromptItem[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return builtinPrompts()
    }
    const value = JSON.parse(raw)
    if (!Array.isArray(value)) {
      return builtinPrompts()
    }
    const locals = value.filter(
      (item): item is PromptItem =>
        typeof item === 'object' &&
        item !== null &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.content === 'string'
    )
    const merged = builtinPrompts().map((preset) => {
      const local = locals.find((item) => item.id === preset.id)
      return local ? { ...preset, ...local, id: preset.id, builtIn: true } : preset
    })
    const customs = locals.filter((item) => !presetIds().has(item.id)).slice(0, MAX_PROMPTS)
    return [...merged, ...customs]
  } catch {
    return builtinPrompts()
  }
}

const presetIds = () => new Set(builtinPrompts().map((item) => item.id))

const writeStored = (items: PromptItem[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_PROMPTS + builtinPrompts().length)))
  } catch {
  }
}

export const usePrompts = create<PromptsState>(() => ({ items: readStored() }))

const replaceItems = (items: PromptItem[]) => {
  writeStored(items)
  usePrompts.setState({ items })
}

export const addPrompt = (name: string, content: string): boolean => {
  const trimmedName = name.trim()
  const trimmedContent = content.trim()
  if (!trimmedName || !trimmedContent) {
    return false
  }
  const item: PromptItem = {
    id: createId(),
    name: trimmedName.slice(0, PROMPT_NAME_MAX),
    content: trimmedContent.slice(0, PROMPT_CONTENT_MAX),
    builtIn: false,
    createdAt: Date.now(),
  }
  replaceItems([item, ...usePrompts.getState().items].slice(0, MAX_PROMPTS + builtinPrompts().length))
  return true
}

export const updatePrompt = (id: string, name: string, content: string): boolean => {
  const trimmedName = name.trim()
  const trimmedContent = content.trim()
  if (!trimmedName || !trimmedContent) {
    return false
  }
  replaceItems(
    usePrompts.getState().items.map((item) =>
      item.id === id
        ? {
            ...item,
            name: trimmedName.slice(0, PROMPT_NAME_MAX),
            content: trimmedContent.slice(0, PROMPT_CONTENT_MAX),
          }
        : item
    )
  )
  return true
}

export const removePrompt = (id: string) => {
  replaceItems(usePrompts.getState().items.filter((item) => item.id !== id || item.builtIn))
}

export const filterPrompts = (items: PromptItem[], query: string): PromptItem[] => {
  const keyword = query.trim().toLowerCase()
  if (!keyword) {
    return items
  }
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(keyword) || item.content.toLowerCase().includes(keyword)
  )
}
