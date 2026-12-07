import { create } from 'zustand'
import type { Session } from '../chat/types.js'

/**
 * Project Context File（项目上下文文件，2026 Agent 记忆层）：
 * 每个智能体会话自动维护一份「项目档案」—— 首个需求、交付过的文件、关键决策（回复标题）、
 * 任务计数，随每轮任务完成自动更新。下一轮请求时注入 system prompt，
 * 用户不必重复解释项目背景（Kimi/ChatGPT 没有的会话级项目记忆）。
 * 数据存 localStorage（轻量元数据，不含文件正文），会话删除时可清理。
 */

export type ProjectContextFile = {
  /** 项目名（会话标题） */
  name: string
  /** 核心目标：首条用户消息 + 后续关键提问（去重，最多 5 条） */
  goals: string[]
  /** 已交付文件（write_file 的产物名 + 完成时间） */
  files: { name: string; at: number }[]
  /** 关键决策/结论：助手回复中的一级标题（最多 6 条，每条截断 90 字） */
  decisions: string[]
  /** 已完成的任务（用户消息）数 */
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
    // v1.1.0：形状校验（旧实现 null/标量原样返回 —— 后续 contexts[sessionId]
    // 直接 TypeError，整轮智能体上下文更新全部崩掉）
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
    // 存储满：静默失败，内存态仍然有效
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

/** 从会话消息重建上下文文件（每轮智能体任务完成后调用；是否为智能体轮由调用方决定） */
export const updateProjectContext = (sessionId: string, session: Session) => {
  if (session.mode === 'chat') {
    // 固定 chat 的旧会话不建档（用户明确锁定为普通对话）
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
        // v1.1.0：文件清单封顶 30（goals 5 / decisions 6 都有顶，唯独 files 无界 ——
        // 200 文件的项目每轮智能体注入 + 每次持久化都拖着 200 个名字）
        if (name && !files.some((file) => file.name === name) && files.length < 30) {
          files.push({ name, at: block.endedAt ?? block.startedAt })
        }
      }
    }
  }
  const context: ProjectContextFile = {
    name: session.title || previous?.name || clip(goals[0] ?? '', 60) || 'Untitled project',
    // v1.13.0 Project Row（跨会话项目延续）：挂载来的档案历史必须存活 ——
    // 旧实现每轮从当前会话消息全量重算，挂载档案首轮即被抹掉（Choose project 名存实亡）。
    // 现在与 previous 归档合并：goals / files / decisions 以旧档为种子去重追加（封顶不变），
    // taskCount 累计，本会话新内容照常置顶。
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

/** v1.13.0：字符串归档合并 —— 新条目在前，旧条目去重垫底，封顶 max */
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

/** v1.13.0：已交付文件合并 —— 按文件名去重，新时间戳优先，封顶 max */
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

/** v1.13.0 Project Row：把既有项目档案真实挂载到新会话 —— 引擎下一轮注入
 *  （toContextPrompt），updateProjectContext 的合并规则保留其历史。
 *  来源档案原样保留（原会话不受影响），新会话得到一份继续工作的副本。 */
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

/** 会话删除时清理对应档案 */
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

/** v9.5.1：只删除某项目的一条已学决策（此前单条「forget」会清空整个项目档案 —— 修复） */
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

/** 注入 system prompt 的紧凑文本（只在已有多轮任务时注入，避免首轮噪音） */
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
