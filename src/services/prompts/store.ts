import { create } from 'zustand'
import { createId } from '../../utils/id.js'

/**
 * 提示词库：内置常用提示词 + 用户自定义提示词，支持搜索与一键插入输入框。
 * 内置项不可删除；自定义项可编辑、删除。存 localStorage（最多 MAX 条）。
 */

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
    // 与内置项合并：内置项保持 id，用户对内置项的修改以本地为准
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
    // v1.1.0 修复：持久化封顶与内存态同一表达式 —— 旧写 MAX_PROMPTS + 6（206），
    // 内存态 MAX_PROMPTS + builtinPrompts().length（212）：满库时磁盘逐次丢最旧 6 条
    // 自定义提示词，刷新后静默消失（状态/存储失配 —— addPrompt 注释声称已修的正是这类）。
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_PROMPTS + builtinPrompts().length)))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

export const usePrompts = create<PromptsState>(() => ({ items: readStored() }))

const replaceItems = (items: PromptItem[]) => {
  writeStored(items)
  usePrompts.setState({ items })
}

/** 新建自定义提示词；名称或内容为空返回 false */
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
  // v1.1.0：内存态同口径封顶（旧实现只在持久化时截断 —— 会话内可无限增长，
  // 刷新后静默消失；状态与存储永远对不上）
  replaceItems([item, ...usePrompts.getState().items].slice(0, MAX_PROMPTS + builtinPrompts().length))
  return true
}

/** 编辑提示词（内置项也可改内容与名称）；内容为空返回 false */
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

/** 删除自定义提示词；内置项不可删除 */
export const removePrompt = (id: string) => {
  replaceItems(usePrompts.getState().items.filter((item) => item.id !== id || item.builtIn))
}

/** 简单的关键词过滤：名称与正文不区分大小写匹配 */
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
