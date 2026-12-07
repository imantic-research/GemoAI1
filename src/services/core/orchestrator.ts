/**
 * Orchestrator（v1.18.0 · المنسق — نواة الذكاء الموحدة）:
 * يستقبل الهدف ويصنف نمط التنفيذ (شات مباشر / شات مقوّى / حلقة وكيل / مهمة خلفية)
 * ويبني رسم المهام الابتدائي — تعميم حتمي لقرية التحديد القائمة
 * (toolsEnabled = isAgentSession || request.tools في stream.ts) مع مسار تراجع كامل.
 *
 * حدود صارمة (من البرومبت):
 * - القرار حتمي ومفحوص على مجموعة ذهبية — لا عشوائية ولا استدعاء نموذج داخل المصنف.
 * - النية تدخل معطى (IntentResult من intentClassifier) — لا استيراد متبادل.
 * - مسار التراجع: chat + بلا نية + بلا @tools = chat_direct مطابق تمامًا لسلوك v1.17.
 */

import { createGraph, type TaskGraph } from './taskGraph.js'

export type ExecutionMode = 'chat_direct' | 'chat_augmented' | 'agent_loop' | 'background_task'

/** نتيجة مصنف النية (chat/intentClassifier.ts) — معطى للمنسق لا منبع له */
export type IntentResult = {
  needTools: boolean
  domain: 'code' | 'web' | 'files' | 'data' | 'time' | null
  confidence: number
}

export type ClassifyInput = {
  /** وضع الجلسة — المصدر الوحيد للحقيقة كما في v1.17 (engineRouting) */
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

/**
 * بناء الرسم الابتدائي من الهدف: يقبل خطوات جاهزة (من parseStructuredPlan /
 * parsePlanSteps القائمين) أو يقسم هدفًا قصيرًا جملةً جملة (≤3 عقد بلا تخمين).
 * المنسق لا يخترع خطة — الخطة الكاملة تبقى من النموذج كما في v1.17.
 */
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

/** شات مقوّى: نواة الأدوات الخفيفة السبع (CHAT_CORE_TOOLS — موجودة كلها فعلًا في v1.17) */
export const CHAT_CORE_TOOLS = [
  'web_search',
  'read_link',
  'python_run',
  'run_js',
  'semantic_search',
  'memory_search',
  'list_project_files',
] as const
