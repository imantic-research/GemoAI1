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
  /** Time To First Token (اطلاق الطلب → أول حدث محتوى، يشمل التفكير) */
  ttftMs: number | null
  /** TTFT حقيقي للنص المرئي: اطلاق الطلب → أول حرف يظهر للمستخدم */
  ttftVisibleMs: number | null
  /** اطلاق الطلب → أول رمز تفكير (null عندما يكون التفكير مغلقاً) */
  ttftReasoningMs: number | null
  /** زمن التوليد من أول رمز إلى النهاية (ms) */
  generationMs: number | null
  /** توكنات الخرج المبلّغ عنها (تشمل التفكير) */
  outputTokens: number | null
  /** Tokens/sec = outputTokens / generationMs */
  tokensPerSecond: number | null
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
  finalUsage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; reasoningTokens?: number }
  /** الحالة النهائية */
  outcome: 'done' | 'error' | 'cancelled' | 'inflight'
  errorKind?: string
}

export class StreamingTracker {
  private startedAt: number | null = null
  private firstByteAt: number | null = null
  private firstTokenAt: number | null = null
  private firstVisibleAt: number | null = null
  private firstReasoningAt: number | null = null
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

  /** R7 — معرّف الطلب العلني: مفتاح تسجيل الاستهلاك بلا احتساب مزدوج. */
  get requestId(): string {
    return this.meta.requestId
  }

  /** بدء دورة قياس جديدة (طلب جديد/إعادة محاولة — يعيد عدّاد المحاولات +1 فقط) */
  start(at: number = Date.now()): void {
    if (this.startedAt !== null) {
      this.attempts += 1 // إعادة استخدام المُقيّس = محاولة إضافية (لا نمو صفري جديد)
    } else {
      this.startedAt = at
    }
    this.firstByteAt = null
    this.firstTokenAt = null
    this.firstVisibleAt = null
    this.firstReasoningAt = null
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

  /** أول حرف مرئي فعلي — هذا هو TTFT الذي يراه المستخدم. */
  noteVisibleToken(at: number = Date.now()): void {
    this.noteContentEvent(at)
    if (this.firstVisibleAt === null) {
      this.firstVisibleAt = at
    }
  }

  /** أول رمز تفكير — يُقاس منفصلاً ولا يحجب ظهور النص. */
  noteReasoningToken(at: number = Date.now()): void {
    this.noteContentEvent(at)
    if (this.firstReasoningAt === null) {
      this.firstReasoningAt = at
    }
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
    options?: {
      at?: number
      finalUsage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; reasoningTokens?: number }
      errorKind?: string
    }
  ): StreamMetrics {
    const at = options?.at ?? Date.now()
    const avg = this.interGaps.length > 0 ? Math.round(this.interGaps.reduce((a, b) => a + b, 0) / this.interGaps.length) : null
    const max = this.interGaps.length > 0 ? Math.max(...this.interGaps) : null
    const outputTokens = options?.finalUsage?.outputTokens ?? null
    const generationMs =
      this.firstTokenAt !== null && at > this.firstTokenAt ? at - this.firstTokenAt : null
    const tokensPerSecond =
      outputTokens !== null && outputTokens > 0 && generationMs !== null && generationMs > 0
        ? Math.round((outputTokens / (generationMs / 1000)) * 10) / 10
        : null
    return {
      requestId: this.meta.requestId,
      sessionId: this.meta.sessionId,
      providerId: this.meta.providerId,
      modelId: this.meta.modelId,
      ttfbMs: this.startedAt !== null && this.firstByteAt !== null ? this.firstByteAt - this.startedAt : null,
      ttftMs: this.startedAt !== null && this.firstTokenAt !== null ? this.firstTokenAt - this.startedAt : null,
      ttftVisibleMs:
        this.startedAt !== null && this.firstVisibleAt !== null
          ? this.firstVisibleAt - this.startedAt
          : null,
      ttftReasoningMs:
        this.startedAt !== null && this.firstReasoningAt !== null
          ? this.firstReasoningAt - this.startedAt
          : null,
      generationMs,
      outputTokens,
      tokensPerSecond,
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
  /** متوسط TTFT للنص المرئي (بدون انتظار التفكير) */
  avgVisibleTtftMs: number | null
  p95VisibleTtftMs: number | null
  /** متوسط سرعة توليد الخرج */
  avgTokensPerSec: number | null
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
      avgVisibleTtftMs: null,
      p95VisibleTtftMs: null,
      avgTokensPerSec: null,
      avgTotalMs: null,
      avgAttempts: null,
    }
  }
  const errors = recentMetrics.filter((m) => m.outcome === 'error').length
  const cancels = recentMetrics.filter((m) => m.outcome === 'cancelled').length
  const percentiles = (values: number[]) =>
    values
      .slice()
      .sort((a, b) => a - b)
  const ttfts = percentiles(recentMetrics.map((m) => m.ttftMs).filter((t): t is number => t !== null))
  const visible = percentiles(
    recentMetrics.map((m) => m.ttftVisibleMs).filter((t): t is number => t !== null)
  )
  const speeds = recentMetrics
    .map((m) => m.tokensPerSecond)
    .filter((t): t is number => t !== null)
  const totals = recentMetrics.map((m) => m.totalMs).filter((t): t is number => t !== null)
  return {
    samples,
    streamErrorRate: errors / samples,
    cancellationRate: cancels / samples,
    avgTtftMs: ttfts.length > 0 ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : null,
    p95TtftMs: ttfts.length > 0 ? ttfts[Math.min(ttfts.length - 1, Math.floor(0.95 * ttfts.length))] : null,
    avgVisibleTtftMs:
      visible.length > 0 ? Math.round(visible.reduce((a, b) => a + b, 0) / visible.length) : null,
    p95VisibleTtftMs:
      visible.length > 0 ? visible[Math.min(visible.length - 1, Math.floor(0.95 * visible.length))] : null,
    avgTokensPerSec:
      speeds.length > 0
        ? Math.round((speeds.reduce((a, b) => a + b, 0) / speeds.length) * 10) / 10
        : null,
    avgTotalMs: totals.length > 0 ? Math.round(totals.reduce((a, b) => a + b, 0) / totals.length) : null,
    avgAttempts: samples > 0 ? Math.round((recentMetrics.reduce((a, m) => a + m.attempts, 0) / samples) * 10) / 10 : null,
  }
}

export const resetStreamingMetricsWindow = (): void => {
  recentMetrics.length = 0
}

export type RetryDecisionReason =
  | 'no-content-yet' // آمن: لم يظهر أي output بعد — يمكن إعادة المحاولة كاملة
  | 'content-received' // خطر تكرار النص — لا إعادة كاملة (Continue فقط يدويًا)
  | 'tool-side-effects' // أثر جانبي منفذ — ممنوع بدون Idempotency/Checkpoint
  | 'aborted' // المستخدم أوقف — لا شيء يُعاد تلقائيًا
  | 'non-retryable' // خطأ غير قابل للاستعادة (quota/auth/400 دائم)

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
    return { allow: false, mode: 'manual-continue', reason: 'content-received' }
  }
  return { allow: true, mode: 'full-retry', reason: 'no-content-yet' }
}

export const cancellationAudit = (metrics: StreamMetrics): { clean: boolean; latencyMs: number | null } => ({
  clean: metrics.outcome === 'cancelled' && (metrics.cancellationLatencyMs !== null ? metrics.cancellationLatencyMs >= 0 : true),
  latencyMs: metrics.cancellationLatencyMs,
})
