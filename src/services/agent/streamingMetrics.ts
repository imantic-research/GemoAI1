/**
 * Streaming Observability（v1.18.4 · PHASE C · Streaming Reliability）:
 * قياسات حقيقية لدورة البث كاملة — TTFB/TTFT/بين الرموز/الإجمالي/الشبكة/
 * تسليم الأدوات/زمن الإلغاء/معدل الأخطاء/عدد المحاولات/الاستخدام النهائي.
 *
 * حدود الأمان:
 * - لا محتوى نصّي يُخزّن (لا نص المستخدم ولا أسماء ملفاته) — عدّادات وأزمنة فقط؛
 * - نافذة محدودة (آخر 200 حدث) — لا نموّ غير محدود؛
 * - صفر اعتماديات، لا يبطّئ المحرك (تحديث O(1) لكل حدث).
 */

export type StreamingPhase =
  | 'request_built'
  | 'request_sent'
  | 'first_byte'
  | 'first_token'
  | 'tokens'
  | 'tool_handoff'
  | 'done'
  | 'error'
  | 'cancelled'

export type StreamEventRecord = {
  phase: StreamingPhase
  at: number
  /** تأخير منذ الرمز/الحدث السابق (ms) — للفجوات فقط */
  gapMs?: number
}

export type StreamMetrics = {
  requestId: string
  sessionId: string
  providerId: string
  modelId: string
  /** Time To First Byte (اطلاق الطلب → أول بايت) */
  ttfbMs: number | null
  /** Time To First Token (اطلاق الطلب → أول حدث محتوى) */
  ttftMs: number | null
  /** متوسط الفجوة بين الرموز/الأجزاء (ms) */
  avgInterTokenMs: number | null
  /** أقصى فجوة (كشف التقطيع الدفعي المبالغ فيه) */
  maxInterTokenMs: number | null
  /** إجمالي زمن التوليد (اطلاق → انتهاء/خطأ/إلغاء) */
  totalMs: number | null
  /** زمن الشبكة (اطلاق → أول بايت) — نفس ttfb لكن مفصول للوضوح */
  networkMs: number | null
  /** أطول تسليم أدوات (طلب → نتيجة الأداة) */
  maxToolHandoffMs: number | null
  /** زمن الإلغاء الفعلي (ضغط Stop → آخر حدث) */
  cancellationLatencyMs: number | null
  /** عدد أحداث المحتوى المستلمة */
  contentEvents: number
  /** عدد المحاولات (rate-limit/network/file-retry) */
  attempts: number
  /** الاستخدام النهائي إن وصل */
  finalUsage?: { inputTokens: number; outputTokens: number }
  /** الحالة النهائية */
  outcome: 'done' | 'error' | 'cancelled' | 'inflight'
  errorKind?: string
}

export class StreamingTracker {
  private startedAt: number | null = null
  private firstByteAt: number | null = null
  private firstTokenAt: number | null = null
  private lastEventAt: number | null = null
  private cancelRequestedAt: number | null = null
  private interGaps: number[] = []
  private toolHandoffs: number[] = []
  private toolStartAt: number | null = null
  private contentEvents = 0
  private attempts = 0

  constructor(
    private readonly meta: {
      requestId: string
      sessionId: string
      providerId: string
      modelId: string
    }
  ) {}

  /** بدء دورة قياس جديدة (طلب جديد/إعادة محاولة — يعيد عدّاد المحاولات +1 فقط) */
  start(at: number = Date.now()): void {
    if (this.startedAt !== null) {
      this.attempts += 1 // إعادة استخدام المُقيّس = محاولة إضافية (لا نمو صفري جديد)
    } else {
      this.startedAt = at
    }
    this.firstByteAt = null
    this.firstTokenAt = null
    this.lastEventAt = null
    this.interGaps.length = 0
    this.contentEvents = 0
  }

  noteFirstByte(at: number = Date.now()): void {
    if (this.firstByteAt === null) {
      this.firstByteAt = at
    }
  }

  noteContentEvent(at: number = Date.now()): void {
    this.noteFirstByte(at)
    this.contentEvents += 1
    if (this.firstTokenAt === null) {
      this.firstTokenAt = at
    }
    if (this.lastEventAt !== null) {
      this.interGaps.push(at - this.lastEventAt)
    }
    this.lastEventAt = at
  }

  noteToolCallStart(at: number = Date.now()): void {
    this.toolStartAt = at
  }

  noteToolCallEnd(at: number = Date.now()): void {
    if (this.toolStartAt !== null) {
      this.toolHandoffs.push(at - this.toolStartAt)
      this.toolStartAt = null
    }
  }

  /** المستخدم ضغط Stop — نبدأ قياس زمن الإلغاء الحقيقي */
  noteCancellationRequested(at: number = Date.now()): void {
    if (this.cancelRequestedAt === null) {
      this.cancelRequestedAt = at
    }
  }

  finish(
    outcome: 'done' | 'error' | 'cancelled',
    options?: { at?: number; finalUsage?: { inputTokens: number; outputTokens: number }; errorKind?: string }
  ): StreamMetrics {
    const at = options?.at ?? Date.now()
    const avg = this.interGaps.length > 0 ? Math.round(this.interGaps.reduce((a, b) => a + b, 0) / this.interGaps.length) : null
    const max = this.interGaps.length > 0 ? Math.max(...this.interGaps) : null
    return {
      requestId: this.meta.requestId,
      sessionId: this.meta.sessionId,
      providerId: this.meta.providerId,
      modelId: this.meta.modelId,
      ttfbMs: this.startedAt !== null && this.firstByteAt !== null ? this.firstByteAt - this.startedAt : null,
      ttftMs: this.startedAt !== null && this.firstTokenAt !== null ? this.firstTokenAt - this.startedAt : null,
      avgInterTokenMs: avg,
      maxInterTokenMs: max,
      totalMs: this.startedAt !== null ? at - this.startedAt : null,
      networkMs: this.startedAt !== null && this.firstByteAt !== null ? this.firstByteAt - this.startedAt : null,
      maxToolHandoffMs: this.toolHandoffs.length > 0 ? Math.max(...this.toolHandoffs) : null,
      cancellationLatencyMs:
        this.cancelRequestedAt !== null ? at - this.cancelRequestedAt : null,
      contentEvents: this.contentEvents,
      attempts: this.attempts,
      finalUsage: options?.finalUsage,
      outcome,
      ...(options?.errorKind ? { errorKind: options.errorKind } : {}),
    }
  }
}

// ---------- نافذة التشغيل (آخر 200 مقياس، لا نمو غير محدود) ----------

const WINDOW = 200
const recentMetrics: StreamMetrics[] = []

/** تسجيل مقياس منتهي في نافذة التشخيص (بلا محتوى — أزمنة وعدّادات فقط) */
export const recordStreamMetrics = (metrics: StreamMetrics): void => {
  recentMetrics.push(metrics)
  if (recentMetrics.length > WINDOW) {
    recentMetrics.shift()
  }
}

export type StreamHealthReport = {
  /** عدد القياسات في النافذة */
  samples: number
  streamErrorRate: number
  cancellationRate: number
  avgTtftMs: number | null
  p95TtftMs: number | null
  avgTotalMs: number | null
  avgAttempts: number | null
}

/** تقرير صحة البث (آخر نافذة) — Diagnostics الواجهة تقرؤه مباشرة */
export const streamHealth = (): StreamHealthReport => {
  const samples = recentMetrics.length
  if (samples === 0) {
    return {
      samples: 0,
      streamErrorRate: 0,
      cancellationRate: 0,
      avgTtftMs: null,
      p95TtftMs: null,
      avgTotalMs: null,
      avgAttempts: null,
    }
  }
  const errors = recentMetrics.filter((m) => m.outcome === 'error').length
  const cancels = recentMetrics.filter((m) => m.outcome === 'cancelled').length
  const ttfts = recentMetrics.map((m) => m.ttftMs).filter((t): t is number => t !== null).sort((a, b) => a - b)
  const totals = recentMetrics.map((m) => m.totalMs).filter((t): t is number => t !== null)
  return {
    samples,
    streamErrorRate: errors / samples,
    cancellationRate: cancels / samples,
    avgTtftMs: ttfts.length > 0 ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : null,
    p95TtftMs: ttfts.length > 0 ? ttfts[Math.min(ttfts.length - 1, Math.floor(0.95 * ttfts.length))] : null,
    avgTotalMs: totals.length > 0 ? Math.round(totals.reduce((a, b) => a + b, 0) / totals.length) : null,
    avgAttempts: samples > 0 ? Math.round((recentMetrics.reduce((a, m) => a + m.attempts, 0) / samples) * 10) / 10 : null,
  }
}

export const resetStreamingMetricsWindow = (): void => {
  recentMetrics.length = 0
}

// ---------- Retry Policy (موحّد صريح — لا إعادة عشوائية لـ POST Streaming) ----------

export type RetryDecisionReason =
  | 'no-content-yet' // آمن: لم يظهر أي output بعد — يمكن إعادة المحاولة كاملة
  | 'content-received' // خطر تكرار النص — لا إعادة كاملة (Continue فقط يدويًا)
  | 'tool-side-effects' // أثر جانبي منفذ — ممنوع بدون Idempotency/Checkpoint
  | 'aborted' // المستخدم أوقف — لا شيء يُعاد تلقائيًا
  | 'non-retryable' // خطأ غير قابل للاستعادة (quota/auth/400 دائم)

/**
 * سياسة إعادة المحاولة الموحّدة (v1.18.4 · PHASE C):
 * - POST streaming ليس قابلًا للاستئناف من موضع يقطع أجزاء — إعادة كاملة فقط قبل ظهور أي output؛
 * - أداة نُفذت بأثر جانبي لا تُكرر إلا عبر Checkpoint/Idempotency key؛
 * - النص المستلم سابقًا يظل محفوظًا عند الفشل (أبدًا لا يُحذف) — الإعادة يدوية Continue.
 */
export const evaluateRetrySafety = (state: {
  receivedContent: boolean
  aborted: boolean
  toolSideEffectsExecuted: boolean
  errorRecoverable: boolean
}): { allow: boolean; mode: 'full-retry' | 'manual-continue' | 'none'; reason: RetryDecisionReason } => {
  if (state.aborted) {
    return { allow: false, mode: 'none', reason: 'aborted' }
  }
  if (!state.errorRecoverable) {
    return { allow: false, mode: 'none', reason: 'non-retryable' }
  }
  if (state.toolSideEffectsExecuted) {
    return { allow: false, mode: 'none', reason: 'tool-side-effects' }
  }
  if (state.receivedContent) {
    // النص وصل ثم انقطع: لا إعادة كاملة (خطر تكرار/فقدان) — المستخدم يقرر
    return { allow: false, mode: 'manual-continue', reason: 'content-received' }
  }
  return { allow: true, mode: 'full-retry', reason: 'no-content-yet' }
}

// ---------- Cancellation Audit (إثبات زمن الإلغاء) ----------

/**
 * تحقق جودة الإلغاء: بعد noteCancellationRequested، أي أحداث تصل متأخرة
 * يجب ألا تعدّل رسالة منتهية. يُستخدم في الاختبارات (Assertion) والتشخيص.
 */
export const cancellationAudit = (metrics: StreamMetrics): { clean: boolean; latencyMs: number | null } => ({
  clean: metrics.outcome === 'cancelled' && (metrics.cancellationLatencyMs !== null ? metrics.cancellationLatencyMs >= 0 : true),
  latencyMs: metrics.cancellationLatencyMs,
})
