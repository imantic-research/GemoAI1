import { createGraph, type TaskGraph } from './taskGraph.js'

export type ExecutionMode = 'chat_direct' | 'chat_augmented' | 'agent_loop' | 'background_task'

/** نتيجة مصنف النية (chat/intentClassifier.ts) — معطى للمنسق لا منبع له */
export type IntentResult = {
  needTools: boolean
  domain: 'code' | 'web' | 'files' | 'data' | 'time' | null
  confidence: number
}

export type ClassifyInput = {
  mode: 'chat' | 'agent'
  /** @tools أو forceAgent لرسالة واحدة */
  forceTools: boolean
  /** نية مصنف الشات التكيفي (null = المصنف معطل/لم يُشغل) */
  intent: IntentResult | null
  /** إعداد المستخدم: أدوات الشات التكيفية (engineSettings.adaptiveChatTools) */
  adaptiveChatTools: boolean
  /** طلب صريح بمهمة خلفية (قادم من Task Center) */
  backgroundRequested?: boolean
  /** المهام الخلفية مفعلة في الإعدادات (engineSettings.backgroundTasks) */
  backgroundEnabled?: boolean
}

export type ClassifyDecision = {
  mode: ExecutionMode
  /** لماذا؟ (سطر تشخيصي — يظهر في trace الكامل فقط) */
  reason: string
}

/** التصنيف الحتمي — المرآة الدقيقة لقرار toolsEnabled القائم + الأنماط الجديدة */
export const classifyMode = (input: ClassifyInput): ClassifyDecision => {
  const { mode, forceTools, intent, adaptiveChatTools } = input
  if (input.backgroundRequested === true && input.backgroundEnabled === true) {
    return { mode: 'background_task', reason: 'requested+enabled' }
  }
  if (mode === 'agent') {
    return { mode: 'agent_loop', reason: 'agent session (v1.17 path)' }
  }
  if (forceTools) {
    return { mode: 'chat_augmented', reason: '@tools force (v1.17 path)' }
  }
  if (adaptiveChatTools && intent && intent.needTools && intent.confidence >= 0.6) {
    return { mode: 'chat_augmented', reason: `adaptive intent:${intent.domain ?? 'generic'}` }
  }
  return { mode: 'chat_direct', reason: 'no tools needed (v1.17 default)' }
}

export const planExecution = (
  goal: string,
  steps?: readonly string[] | null
): TaskGraph => {
  if (steps && steps.length >= 1) {
    return createGraph(goal, steps)
  }
  const sentences = goal
    .split(/(?:[.؛;]|\n)+/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4)
    .slice(0, 3)
  return createGraph(goal, sentences.length >= 1 ? sentences : [goal.slice(0, 120)])
}

export const CHAT_CORE_TOOLS = [
  'web_search',
  'read_link',
  'python_run',
  'run_js',
  'semantic_search',
  'memory_search',
  'list_project_files',
] as const
