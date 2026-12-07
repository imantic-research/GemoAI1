import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { addMemory } from '../memory/store.js'

/**
 * Improvement Suggestions（v1.17.0 · Bounded Autonomy 的唯一通道）：
 * 任务后复盘（Reflexion）不自动改任何行为 —— 引擎把「真实发生过的卡点」
 * （自检 / Judge 整改轮 / 循环卡死 / 声称路径核查失败）如实转成一条候选规则，
 * 只在 Memory Studio 静候用户（所有者）采纳；采纳才写入程序记忆（procedural
 * 'instruction'），未采纳零影响。绝不伪装成模型自己「学会了」。
 *
 * 诚实边界：建议内容全部来自本轮真实记录（计数 + 原文证据），不含任何臆测。
 */

export type ImprovementKind = 'path-verification' | 'quality-fix' | 'loop-guard'

export type ImprovementSuggestion = {
  id: string
  kind: ImprovementKind
  /** 真实任务目标摘要（≤120 字符，来自本轮提问） */
  taskSummary: string
  /** 原文证据（真实计数 / 自检问题原文） */
  evidence: string
  /** 候选持久规则（按 kind 固定模板 —— 采纳后写入程序记忆） */
  proposedRule: string
  status: 'pending' | 'approved' | 'dismissed'
  createdAt: number
  sessionId: string
}

/** 各卡点对应的候选规则（固定模板 —— 不由模型现场编造） */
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
/** 同类建议的静默去重窗口：24h 内同 kind 只记一条 */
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
    // 存储不可用时只在内存中生效
  }
}

type ImprovementsState = { suggestions: ImprovementSuggestion[] }

export const useImprovements = create<ImprovementsState>(() => ({ suggestions: read() }))

const persist = (suggestions: ImprovementSuggestion[]) => {
  useImprovements.setState({ suggestions })
  write(suggestions)
}

/** 任务后记录一条候选规则（fire-and-forget；去重 + 封顶 + 永不抛出） */
export const recordImprovementObservation = (
  kind: ImprovementKind,
  sessionId: string,
  taskSummary: string,
  evidence: string
) => {
  try {
    const existing = useImprovements.getState().suggestions
    const now = Date.now()
    // 同 kind 已有待定/已采纳建议且在去重窗口内 → 不重复打扰（已忽略的可再提）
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
    // 复盘记录失败 = 静默（绝不影响会话）
  }
}

/** 采纳：状态置 approved，并把候选规则写入程序记忆（instruction 类，用户可信度） */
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

/** 忽略：状态置 dismissed（同 kind 24h 内可再次提出） */
export const dismissImprovement = (id: string) => {
  persist(
    useImprovements.getState().suggestions.map((entry) =>
      entry.id === id ? { ...entry, status: 'dismissed' as const } : entry
    )
  )
}

/** 清理已忽略/已采纳的历史（保留 pending） */
export const clearResolvedImprovements = () => {
  persist(useImprovements.getState().suggestions.filter((entry) => entry.status === 'pending'))
}
