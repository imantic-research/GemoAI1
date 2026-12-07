/**
 * Cognitive Bus（v1.18.0 · ناقل الإدراك الموحد — نواة الذكاء الموحدة Super Intelligence）:
 * قناة نشر/اشتراك نُوع بالأنواع تربط الأنظمة القائمة (الشات / الوكيل / الذاكرة /
 * الأدوات / التوجيه / التحسين الذاتي) دون استدعاء مباشر متبادل — العقل يقرأ أحداثه
 * في مكان واحد بدل توزيع القرارات بين stream.ts و engine.ts.
 *
 * مبادئ صارمة (من البرومبت الهندسي):
 * - النواة تنسق ولا تنفذ: الناقل لا يعدل الأحداث ولا يعيد ترتيبها، فقط يبث ويؤرشف.
 * - عزل المشترك البطيء/المتعطل: أي استثناء في معالج يُبتلع آمنًا (مع مرآة sink اختيارية)
 *   ولا يوقف النشر إطلاقًا — النشر لا يفشل أبدًا بسبب مشترك.
 * - سجل حلقي محدود (500 حدث) للتشخيص، صفر تكلفة على المسار النموذجي.
 * - صفر اعتماديات: no DOM / no zustand — Node يحمّلها مباشرة عبر unit-build.
 */

/** أحداث الناقل الموحدة (عقد الملحق ب في البرومبت الهندسي) */
export type CognitiveEvent =
  | { kind: 'task'; phase: string; sessionId: string; at: number }
  | { kind: 'tool'; name: string; ok: boolean; ms: number; sessionId: string; at: number }
  | {
      kind: 'memory'
      op: 'add' | 'merge' | 'conflict' | 'evict'
      layer: string
      id: string
      at: number
    }
  | { kind: 'judge'; verdict: 'pass' | 'fail'; score: number; sessionId: string; at: number }
  | { kind: 'route'; decision: unknown; applied: boolean; at: number }
  | { kind: 'custom'; label: string; payload?: unknown; at: number }

export type CognitiveEventKind = CognitiveEvent['kind']
export type EventHandler = (event: CognitiveEvent) => void
export type Unsubscribe = () => void

/** سجل حلقي: آخر 500 حدث لكل ناقل (تشخيص بلا انفجار ذاكرة) */
export const MAX_BUS_EVENTS = 500

type Envelope = CognitiveEvent & { seq: number }

export type CognitiveBus = {
  publish: (event: CognitiveEvent) => void
  subscribe: (kind: CognitiveEventKind | '*', handler: EventHandler) => Unsubscribe
  /** لقطة الأحداث الأخيرة (الأحدث أولًا)؛ حدث اختياري بفلترة نوع */
  snapshot: (opts?: { kind?: CognitiveEventKind; sessionId?: string; limit?: number }) => Envelope[]
  size: () => number
  subscriberCount: () => number
  reset: () => void
}

export type BusOptions = {
  /** مرآة أخطاء المشتركين (تشخيص؛ لا تُرمى أبدًا) */
  onError?: (err: unknown, event: CognitiveEvent) => void
  /** ساعة للتبعية الزمنية في الاختبارات */
  now?: () => number
}

export const createCognitiveBus = (opts: BusOptions = {}): CognitiveBus => {
  const now = opts.now ?? (() => Date.now())
  const ring: Envelope[] = []
  const handlers = new Map<symbol, { kind: CognitiveEventKind | '*'; handler: EventHandler }>()
  let seq = 0

  const publish = (event: CognitiveEvent): void => {
    seq += 1
    const stamped = { ...event, at: event.at ?? now(), seq } as Envelope
    ring.push(stamped)
    if (ring.length > MAX_BUS_EVENTS) {
      ring.shift()
    }
    for (const entry of handlers.values()) {
      if (entry.kind !== '*' && entry.kind !== stamped.kind) {
        continue
      }
      try {
        entry.handler(stamped)
      } catch (err) {
        // عزل المشترك: استثناء المعالج لا يوقف النشر ولا بقية المشتركين
        try {
          opts.onError?.(err, stamped)
        } catch {
          /* حتى المرآة محمية */
        }
      }
    }
  }

  const subscribe = (kind: CognitiveEventKind | '*', handler: EventHandler): Unsubscribe => {
    const key = Symbol('bus-sub')
    handlers.set(key, { kind, handler })
    return () => {
      handlers.delete(key)
    }
  }

  const snapshot = (filter: { kind?: CognitiveEventKind; sessionId?: string; limit?: number } = {}) => {
    const limit = filter.limit ?? MAX_BUS_EVENTS
    let out = ring.slice().reverse()
    if (filter.kind) {
      out = out.filter((e) => e.kind === filter.kind)
    }
    if (filter.sessionId) {
      out = out.filter((e) => 'sessionId' in e && e.sessionId === filter.sessionId)
    }
    return out.slice(0, limit)
  }

  return {
    publish,
    subscribe,
    snapshot,
    size: () => ring.length,
    subscriberCount: () => handlers.size,
    reset: () => {
      ring.length = 0
      handlers.clear()
    },
  }
}

/** ناقل افتراضي للعملية (استخدام لاحق في stream.ts — نقاط publish الخمسة) */
const globalBus = createCognitiveBus()
export const cognitiveBus = globalBus
