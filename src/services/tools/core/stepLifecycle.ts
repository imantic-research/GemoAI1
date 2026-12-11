/**
 * Gemo Tools v2.1 — تسوية بلوكات خطوات الأدوات (agent_step) داخل رد المساعد.
 *
 * طبقة صرفة بلا أي استيراد تشغيلي: تُستخدم من مسار المحادثة
 * (store/stream/tools.ts) لضمان دورة حياة موحّدة لكل تنفيذ أداة:
 *   queued/running (قبل tool.execute) → done | failed | reason | aborted
 * وضمانات التسوية النهائية في جميع المسارات (نجاح/خطأ/timeout/إلغاء).
 */

import type { AgentStepPart } from '../types.js'

export type StepSettlePatch = {
  status: AgentStepPart['status']
  endedAt?: number
  result?: AgentStepPart['result']
  /** تحديث الإدخال بعد نجاح التحقق (نفس المعاملات المحلَّلة) */
  input?: Record<string, unknown>
}

/** عدّل نفس بلوك الخطوة (بالاسم المستقر id) — لا تنشئ بطاقة جديدة عند كل انتقال. */
export const settleAgentStepBlock = <B extends { type: string; id?: string }>(
  blocks: readonly B[],
  stepId: string,
  patch: StepSettlePatch
): B[] =>
  blocks.map((block) =>
    block.type === 'agent_step' && block.id === stepId
      ? ({
          ...block,
          status: patch.status,
          endedAt: patch.endedAt ?? Date.now(),
          ...(patch.result !== undefined ? { result: patch.result } : {}),
          ...(patch.input !== undefined ? { input: patch.input } : {}),
        } as B)
      : block
  )

/**
 * تسوية كل الخطوات التي بقيت في حالة running عند نهاية مسار التنفيذ —
 * لا يُسمح بأن تبقى أداة "running" بعد انتهاء الدورة (إلغاء/انقطاع/استثناء).
 */
export const finalizeRunningSteps = <B extends { type: string; status?: string }>(
  blocks: readonly B[],
  finalStatus: 'aborted' | 'failed',
  now = Date.now()
): B[] =>
  blocks.map((block) =>
    block.type === 'agent_step' && block.status === 'running'
      ? ({ ...block, status: finalStatus, endedAt: now } as B)
      : block
  )

/** هل بقي أي بلوك أداة في حالة running؟ (تشخيص + ضمانة نهاية الدفعة) */
export const hasRunningSteps = (blocks: readonly { type: string; status?: string }[]): boolean =>
  blocks.some((block) => block.type === 'agent_step' && block.status === 'running')

/**
 * علِّم حجز صورة الأداة (toolRef) بحالة فشل — البطاقة تبقى في مكانها
 * وتعرض حالة الفشل مع إمكانية إعادة المحاولة، بدل حذفها.
 */
export const markImagePlaceholderFailed = <B extends { type: string }>(
  blocks: readonly B[],
  toolRef: string,
  now = Date.now()
): B[] =>
  blocks.map((block) =>
    block.type === 'image' && (block as { toolRef?: string }).toolRef === toolRef
      ? ({ ...block, failed: true, endedAt: now } as B)
      : block
  )
