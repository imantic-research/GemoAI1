import { create } from 'zustand'
import { createId } from '../../utils/id.js'

export type PromptItem = {
  id: string
  name: string
  content: string
  createdAt: number
}

const STORAGE_KEY = 'chat-demo:prompt-library'
const MAX_PROMPTS = 200
export const PROMPT_NAME_MAX = 40
export const PROMPT_CONTENT_MAX = 4000


type PromptsState = {
  items: PromptItem[]
}

const readStored = (): PromptItem[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return []
    }
    const value = JSON.parse(raw)
    if (!Array.isArray(value)) {
      return []
    }
    // v3.10 — إزالة البذور المدمجة من الجذور (أمر المالك): أي عنصر مخزَّن
    // من الجيل القديم (builtIn أو معرّف prompt-*) يُمحى مرة واحدة عند القراءة.
    return value
      .filter(
        (item): item is PromptItem =>
          typeof item === 'object' &&
          item !== null &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          typeof item.content === 'string' &&
          typeof item.createdAt === 'number'
      )
      .filter((item) => !(item as { builtIn?: unknown }).builtIn && !item.id.startsWith('prompt-'))
      .slice(0, MAX_PROMPTS)
  } catch {
    return []
  }
}

const writeStored = (items: PromptItem[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_PROMPTS)))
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
    createdAt: Date.now(),
  }
  replaceItems([item, ...usePrompts.getState().items].slice(0, MAX_PROMPTS))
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
  replaceItems(usePrompts.getState().items.filter((item) => item.id !== id))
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
