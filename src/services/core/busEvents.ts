import type { CognitiveEvent } from './cognitiveBus.js'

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
