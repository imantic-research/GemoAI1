/** نقاط دورة الحياة التسع المطلوبة (PHASE 5) */
export type HookPoint =
  | 'onSessionStart'
  | 'onSessionEnd'
  | 'beforeModelRequest'
  | 'afterModelResponse'
  | 'beforeToolCall'
  | 'afterToolCall'
  | 'onApprovalRequired'
  | 'beforeCompaction'
  | 'afterCompaction'

export const HOOK_POINTS: readonly HookPoint[] = [
  'onSessionStart',
  'onSessionEnd',
  'beforeModelRequest',
  'afterModelResponse',
  'beforeToolCall',
  'afterToolCall',
  'onApprovalRequired',
  'beforeCompaction',
  'afterCompaction',
]

/** حمولات مكتوبة لكل نقطة — عقد صارم لا حمولة عامة */
export type HookPayloads = {
  onSessionStart: { sessionId: string; mode: 'chat' | 'agent' }
  onSessionEnd: { sessionId: string; mode: 'chat' | 'agent'; status: 'done' | 'stopped' | 'error' }
  beforeModelRequest: { sessionId: string; round: number; model: string; toolCount: number; isAgentSession: boolean }
  afterModelResponse: { sessionId: string; round: number; hasToolCalls: boolean; ms: number }
  /** decision هي قرارية الصلاحية الموحدة بعد الحسم — الخطاف يرى القرار ولا يغيّره إلا للتشديد */
  beforeToolCall: { sessionId: string; tool: string; args: Record<string, unknown>; permissionAction: 'run' | 'approve' }
  afterToolCall: { sessionId: string; tool: string; ok: boolean; ms: number; source: 'builtin' | 'plugin' | 'mcp' | 'subagent' }
  onApprovalRequired: { sessionId: string; tool: string }
  beforeCompaction: { sessionId: string; trailMessages: number; budgetTokens: number }
  afterCompaction: { sessionId: string; compacted: boolean; summary: string | null }
}

/** النتيجة الاختيارية للخطاف: رفض beforeToolCall فقط له أثر تنفيذي */
export type HookVeto = { veto: true; reason: string } | { veto?: false } | void

export type HookHandler<P> = (payload: P, signal: AbortSignal | undefined) => HookVeto | Promise<HookVeto>

export type HookOptions = {
  /** معرف تشخيصي (يظهر في نتائج emit) — يُشتق تلقائيًا إن غاب */
  id?: string
  /** الأصغر يعمل أولًا (افتراضي 100)؛ التعادل بترتيب التسجيل */
  priority?: number
  /** سقف زمن كل استدعاء (افتراضي 2000ms) */
  timeoutMs?: number
}

export type HookEmitResult = {
  point: HookPoint
  /** عدد الخطافات التي اكتمل استدعاؤها (بنجاح أو خطأ مُسجّل) */
  ran: number
  /** جولة مرفوضة كليًا (عودية لنفس النقطة أو abort قبل البدء) */
  skipped: boolean
  skipReason?: 'reentrant' | 'aborted'
  /** رفض beforeToolCall — الاتجاه الوحيد المسموح: تشديد لا تخفيف */
  vetoes: { id: string; reason: string }[]
  errors: { id: string; message: string }[]
}

export type HookRegistry = {
  registerHook: <P extends HookPoint>(
    point: P,
    handler: HookHandler<HookPayloads[P]>,
    opts?: HookOptions
  ) => () => void
  emitHook: <P extends HookPoint>(
    point: P,
    payload: HookPayloads[P],
    opts?: { signal?: AbortSignal; timeoutMs?: number }
  ) => Promise<HookEmitResult>
  subscriberCount: (point?: HookPoint) => number
  clearHooks: (point?: HookPoint) => void
}

export type HookRegistryOptions = {
  /** سقف زمن افتراضي لكل خطاف (اختبارات) */
  defaultTimeoutMs?: number
}

const DEFAULT_HOOK_TIMEOUT_MS = 2_000
/** سقف مطلق لعدد خطافات النقطة الواحدة — بلا انفجار تسجيل */
const MAX_HOOKS_PER_POINT = 32

type RegisteredHook = {
  id: string
  seq: number
  priority: number
  timeoutMs: number
  run: (payload: unknown, signal: AbortSignal | undefined) => Promise<HookVeto>
}

export const createHookRegistry = (opts: HookRegistryOptions = {}): HookRegistry => {
  const defaultTimeoutMs = opts.defaultTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS
  const registry = new Map<HookPoint, RegisteredHook[]>()
  const active = new Set<HookPoint>()
  let seq = 0

  const registerHook = <P extends HookPoint>(
    point: P,
    handler: HookHandler<HookPayloads[P]>,
    hookOpts: HookOptions = {}
  ): (() => void) => {
    const list = registry.get(point) ?? []
    if (list.length >= MAX_HOOKS_PER_POINT) {
      throw new Error(`hook point "${point}" reached its registration cap (${MAX_HOOKS_PER_POINT})`)
    }
    seq += 1
    const entry: RegisteredHook = {
      id: hookOpts.id ?? `hook-${seq}`,
      seq,
      priority: typeof hookOpts.priority === 'number' ? hookOpts.priority : 100,
      timeoutMs: typeof hookOpts.timeoutMs === 'number' && hookOpts.timeoutMs > 0 ? hookOpts.timeoutMs : defaultTimeoutMs,
      run: (payload, signal) => Promise.resolve(handler(payload as HookPayloads[P], signal)),
    }
    list.push(entry)
    registry.set(point, list)
    let unregistered = false
    return () => {
      if (unregistered) {
        return
      }
      unregistered = true
      const current = registry.get(point)
      if (!current) {
        return
      }
      const index = current.indexOf(entry)
      if (index >= 0) {
        current.splice(index, 1)
      }
      if (current.length === 0) {
        registry.delete(point)
      }
    }
  }

  const emitHook = async <P extends HookPoint>(
    point: P,
    payload: HookPayloads[P],
    emitOpts: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<HookEmitResult> => {
    const result: HookEmitResult = { point, ran: 0, skipped: false, vetoes: [], errors: [] }
    if (active.has(point)) {
      result.skipped = true
      result.skipReason = 'reentrant'
      return result
    }
    if (emitOpts.signal?.aborted) {
      result.skipped = true
      result.skipReason = 'aborted'
      return result
    }
    const list = Array.from(registry.get(point) ?? []).sort((a, b) =>
      a.priority !== b.priority ? a.priority - b.priority : a.seq - b.seq
    )
    if (list.length === 0) {
      return result
    }
    active.add(point)
    try {
      for (const hook of list) {
        if (emitOpts.signal?.aborted) {
          result.skipReason = 'aborted'
          break
        }
        const limit = emitOpts.timeoutMs ?? hook.timeoutMs
        try {
          const outcome = await Promise.race([
            hook.run(payload, emitOpts.signal).catch((err) => {
              throw err
            }),
            new Promise<never>((_, reject) => {
              setTimeout(() => reject(new Error(`hook "${hook.id}" timed out after ${limit}ms`)), limit)
            }),
          ])
          result.ran += 1
          if (point === 'beforeToolCall' && outcome && typeof outcome === 'object' && (outcome as { veto?: boolean }).veto === true) {
            result.vetoes.push({ id: hook.id, reason: String((outcome as { reason?: unknown }).reason ?? 'hook veto') })
          }
        } catch (err) {
          result.ran += 1
          result.errors.push({
            id: hook.id,
            message: (err instanceof Error ? err.message : String(err)).slice(0, 160),
          })
        }
      }
    } finally {
      active.delete(point)
    }
    return result
  }

  const subscriberCount = (point?: HookPoint): number => {
    if (point) {
      return (registry.get(point) ?? []).length
    }
    let total = 0
    for (const list of registry.values()) {
      total += list.length
    }
    return total
  }

  const clearHooks = (point?: HookPoint): void => {
    if (point) {
      registry.delete(point)
    } else {
      registry.clear()
    }
  }

  return { registerHook, emitHook, subscriberCount, clearHooks }
}

/** المفرد الإنتاجي — نقطة التوصيل الوحيدة لمسار التشغيل الحقيقي */
const globalHooks = createHookRegistry()
export const runtimeHooks = globalHooks
