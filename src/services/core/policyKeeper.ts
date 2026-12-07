/**
 * Policy Keeper（v1.18.0 · بوابة الرقابة الواحدة — نواة الذكاء الموحدة）:
 * غلاف إجباري واحد يلف كل مسار تنفيذ أدوات جديد بالسلسلة المقدسة في v1.17:
 * resolvePermission (القرار الوحيد للصلاحيات) → runWithTimeoutFence (السور الزمني
 * مع abort حقيقي) → validateToolResult (الوجود لا يساوي نجاح) — فلا يوجد مسار
 * مختصر يتجاوز الرقابة (المحمي الرابع في الجدول 4 من البرومبت الهندسي).
 *
 * الأشد يفوز دائمًا: أي مرحلة ترفض → النتيجة تعود فورًا دون لمس التنفيذ.
 * صفر اعتماديات ثقيلة: permissions/toolFence/validation كلها طبقات نقية تُختبر في Node.
 */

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
  /** ميزانية المهلة بالميلي (registry timeout × 1.5 كما في v1.17) */
  timeoutMs: number
  /** الإطلاق الفعلي — من executeAgentTool عند التوصيل (حقن للاختبارات) */
  start: (signal: AbortSignal) => Promise<ToolExecuteResult>
  /** إلغاء الجلسة الخارجي (يمرر للسور كما هو) */
  outerSignal?: AbortSignal
}

/**
 * المسار الوحيد المسموح لأي تنفيذ أداة في v1.18.0:
 * 1. resolvePermission — الأشد يفوز: block يوقف فورًا، approve يعود لمركز الإشعارات
 *    (لا تنفيذ صامت)، run فقط يمر للتنفيذ.
 * 2. runWithTimeoutFence — السور يمتلك إشارة abort حقيقية (لا «نتيجة مرفوعة
 *    والعمل يحترق خلفيًا»).
 * 3. validateToolResult — النتيجة تُفحص قبل اعتبارها نجاحًا (الوجود لا يساوي نجاح).
 */
export const guardToolCall = async (input: GuardInput): Promise<GuardOutcome> => {
  // المرحلة 1: الصلاحية — نقطة القرار الوحيدة (لا تجاوز ولا استثناء)
  const decision = resolvePermission(input.name, input.policy)
  if (decision.action === 'block') {
    return { stage: 'permission', blocked: true, decision }
  }
  if (decision.action === 'approve') {
    // الموافقة تمر حصرًا عبر مركز الإشعارات (interactive cards) كما في v1.17 —
    // هنا فقط نوقف التنفيذ الصامت ونعيد القرار للمستدعي.
    return { stage: 'approval', blocked: true, decision }
  }
  // المرحلة 2: السور الزمني (abort حقيقي عبر الإشارة الفرعية)
  const t0 = Date.now()
  const result = await runWithTimeoutFence(input.name, input.timeoutMs, input.start, input.outerSignal)
  const ms = Date.now() - t0
  if (!result.ok && result.reason === 'timed_out') {
    return { stage: 'timeout', blocked: true, result }
  }
  // المرحلة 3: التحقق الحقيقي (الوجود لا يساوي نجاح)
  const validated = validateToolResult(input.name, input.args, result)
  return { stage: 'execute', blocked: false, result, validation: validated, ms }
}

/** فحص ثابت مساعد: هل هذه النتيجة ناتج سور (timeout)؟ (لتشخيص stream عند التوصيل) */
export const isTimeoutResult = (result: ToolExecuteResult): boolean =>
  !result.ok && result.reason === 'timed_out'
