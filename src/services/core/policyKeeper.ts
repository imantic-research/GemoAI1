import { resolvePermission, type PermissionDecision, type ToolPolicy } from '../agent/permissions.js'
import { runWithTimeoutFence } from '../chat/store/toolFence.js'
import { validateToolResult, type ToolValidation } from '../agent/validation.js'
import type { ToolExecuteResult } from '../agent/tools.js'

export type GuardStages = {
  permission: PermissionDecision
  validated: ToolValidation
}

export type GuardOutcome =
  | { stage: 'permission'; blocked: true; decision: PermissionDecision }
  | { stage: 'approval'; blocked: true; decision: PermissionDecision }
  | { stage: 'execute'; blocked: false; result: ToolExecuteResult; validation: ToolValidation; ms: number }
  | { stage: 'timeout'; blocked: true; result: ToolExecuteResult }

export type GuardInput = {
  /** اسم الأداة (builtin أو ديناميكية — مصدرها يظهر في التشخيص) */
  name: string
  /** سياسة الأداة (من registry للأدوات المدمجة، أو ask للأدوات المبنية/MCP افتراضيًا) */
  policy: ToolPolicy
  /** وسائط الاستدعاء (تمرر للتحقق النتيجي — validateToolResult يفحص توافق المسار/الملف) */
  args: Record<string, unknown>
  timeoutMs: number
  /** الإطلاق الفعلي — من executeAgentTool عند التوصيل (حقن للاختبارات) */
  start: (signal: AbortSignal) => Promise<ToolExecuteResult>
  /** إلغاء الجلسة الخارجي (يمرر للسور كما هو) */
  outerSignal?: AbortSignal
}

export const guardToolCall = async (input: GuardInput): Promise<GuardOutcome> => {
  // الجولة 6: تمرير الوسائط — استثناء قراءة api_request (GET/HEAD) يعمل في مسار
  // الوكلاء الفرعيين أيضاً (كان يُعتمد كل GET هنا رغم وعد المعفاة في permissions)
  const decision = resolvePermission(input.name, input.policy, 'builtin', input.args)
  if (decision.action === 'block') {
    return { stage: 'permission', blocked: true, decision }
  }
  if (decision.action === 'approve') {
    return { stage: 'approval', blocked: true, decision }
  }
  const t0 = Date.now()
  const result = await runWithTimeoutFence(input.name, input.timeoutMs, input.start, input.outerSignal)
  const ms = Date.now() - t0
  if (!result.ok && result.reason === 'timed_out') {
    return { stage: 'timeout', blocked: true, result }
  }
  const validated = validateToolResult(input.name, input.args, result)
  return { stage: 'execute', blocked: false, result, validation: validated, ms }
}

/** فحص ثابت مساعد: هل هذه النتيجة ناتج سور (timeout)؟ (لتشخيص stream عند التوصيل) */
export const isTimeoutResult = (result: ToolExecuteResult): boolean =>
  !result.ok && result.reason === 'timed_out'
