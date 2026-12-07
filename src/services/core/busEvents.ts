/**
 * Bus Events（v1.18.0 · بناة أحداث الناقل — مصدر الحقيقة الوحيد للنقاط الخمس）:
 * دوال نقية حتمية تبني أحداث CognitiveEvent من مخلفات المحرك الحقيقية (قرار
 * التوجيه / نتيجة الأداة / حكم Judge / قرار حاكمية الذاكرة / حالة التسوية).
 * stream.ts ينشر بهذه البناة حرفيًا عند النقاط الخمس، والاختبارات الذهبية تطابق
 * نفس البناء على آثار محادثات مرجعية — بناء واحد لا ينحرف بين الإنتاج والاختبار.
 *
 * مبادئ صارمة:
 * - صفر اعتماديات (ولا zustand ولا الناقل نفسه): يعيد أحداثًا فقط، النشر قرار stream.ts.
 * - لا حدث زائف: كتابة ذاكرة مرفوضة (rejected-*) لا تنتشر أبدًا — null يعني لا نشر.
 * - صمت آمن: كل باني دالة خالصة؛ الاستدعاء لا يعدل حالة ولا يرمي استثناء.
 */

import type { CognitiveEvent } from './cognitiveBus.js'

/**
 * قرار حاكمية كتابة الذاكرة — المرآة البنيوية لـ AddMemoryResult من memory/store.ts
 * (تعريف محلي بلا استيراد: هذا الوحدة تبقى بلا أي اعتمادية).
 * الاختبارات الذهبية تتحقق أن الجدول يغطي الحالات السبع كلها.
 */
export type MemoryWriteStatus =
  | 'added'
  | 'duplicate-refreshed'
  | 'merged'
  | 'conflict-replaced'
  | 'conflict-kept-pinned'
  | 'rejected-sensitive'
  | 'rejected-invalid'

/** قرار التوجيه الفعلي لجولة المحادثة (من resolveEngineForTurn) */
export type RouteDecision = { mode: 'agent' | 'chat'; forceAgent: boolean }

/** نقطة 1/5 — قرار التوجيه الحقيقي (قبل أي طلب) */
export const routeEvent = (decision: RouteDecision, at: number = Date.now()): CognitiveEvent => ({
  kind: 'route',
  decision: { mode: decision.mode, forceAgent: decision.forceAgent },
  applied: true,
  at,
})

/** نقطة 5/5 — تسوية الجولة النهائية ب статусها الحقيقي */
export const taskSettleEvent = (
  sessionId: string,
  status: 'done' | 'stopped' | 'error',
  at: number = Date.now()
): CognitiveEvent => ({ kind: 'task', phase: status, sessionId, at })

/** نقطة 2/5 — نتيجة أداة نفّذت فعلًا (ok + زمن التنفيذ الفعلي؛ المرفوضة قبل التنفيذ لا تمر من هنا) */
export const toolDoneEvent = (
  name: string,
  ok: boolean,
  ms: number,
  sessionId: string,
  at: number = Date.now()
): CognitiveEvent => ({ kind: 'tool', name, ok, ms, sessionId, at })

/** نقطة 3/5 — حكم Judge الحقيقي (null-verdict = القفزة المتسامية لا تُبث) */
export const judgeVerdictEvent = (
  verdict: 'pass' | 'fail',
  score: number,
  sessionId: string,
  at: number = Date.now()
): CognitiveEvent => ({ kind: 'judge', verdict, score, sessionId, at })

/**
 * ربط حالة الحاكمية بعملية الناقل: القرارات الحاكمية الحقيقية بأسمائها الأصلية —
 * المرفوض حساس/غير صالح → null (لا حدث زائف في الأثر).
 */
export const MEMORY_OP_OF: Record<MemoryWriteStatus, 'add' | 'merge' | 'conflict' | null> = {
  added: 'add',
  'duplicate-refreshed': 'merge',
  merged: 'merge',
  'conflict-replaced': 'conflict',
  'conflict-kept-pinned': 'conflict',
  'rejected-sensitive': null,
  'rejected-invalid': null,
}

/** نقطة 4/5 — كتابة ذاكرة فعلية بقرارها الحاكمي؛ يعيد null عند المرفوض (لا ينشر) */
export const memoryWriteEvent = (
  status: MemoryWriteStatus,
  layer: string,
  id: string,
  at: number = Date.now()
): CognitiveEvent | null => {
  const op = MEMORY_OP_OF[status]
  return op ? { kind: 'memory', op, layer, id, at } : null
}

/** مخلفات المحرك الخام بترتيب وقوعها في جولة محادثة واحدة (للاختبارات الذهبية) */
export type TurnArtifact =
  | { t: 'route'; mode: 'agent' | 'chat'; forceAgent: boolean }
  | { t: 'tool'; name: string; ok: boolean; ms: number }
  | { t: 'judge'; verdict: 'pass' | 'fail'; score: number }
  | { t: 'memory'; status: MemoryWriteStatus; layer: string; id: string }
  | { t: 'settle'; status: 'done' | 'stopped' | 'error' }

/**
 * الأثر الكامل لجولة محادثة: نفس البناة الخمسة بترتيب المخلفات —
 * الساعة المحقونة تجعل الطوابع الزمنية حتمية ومتزايدة صرامة (المطابقة الذهبية).
 */
export const buildTurnTrace = (
  sessionId: string,
  artifacts: readonly TurnArtifact[],
  now: () => number = Date.now
): CognitiveEvent[] => {
  let tick = 0
  const at = () => now() + tick++
  const events: CognitiveEvent[] = []
  for (const artifact of artifacts) {
    switch (artifact.t) {
      case 'route':
        events.push(routeEvent({ mode: artifact.mode, forceAgent: artifact.forceAgent }, at()))
        break
      case 'tool':
        events.push(toolDoneEvent(artifact.name, artifact.ok, artifact.ms, sessionId, at()))
        break
      case 'judge':
        events.push(judgeVerdictEvent(artifact.verdict, artifact.score, sessionId, at()))
        break
      case 'memory': {
        const event = memoryWriteEvent(artifact.status, artifact.layer, artifact.id, at())
        if (event) {
          events.push(event)
        }
        break
      }
      case 'settle':
        events.push(taskSettleEvent(sessionId, artifact.status, at()))
        break
    }
  }
  return events
}
