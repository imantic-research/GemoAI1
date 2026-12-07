import { estimateTextTokens } from './tokenEstimate.js'
/**
 * Context Budget Manager（v1.18.4 · PHASE E · توحيد توزيع السياق）:
 * موزّع موحّد لميزانية سياق الطلب على عناصره العشرة (تعليمات النظام / الرسالة
 * الحالية / الذاكرة ذات الصلة / سياق المشروع / تاريخ المحادثة / Agent Trail /
 * نتائج الأدوات / الخطة النشطة / معلومات Checkpoint / حجز المخرجات).
 *
 * التصميم:
 * - قياس per-model: النافذة تأتي من موديل الطلب (RequestSnapshot.capabilitySnapshot.
 *   contextLength) — لا تقدير واحد للجميع؛ عند غياب النافذة → تقدير محافظ 32K؛
 * - ترتيب الحماية (لا يُقلَّص أولًا أبدًا): التعليمات الأساسية → الهدف/السؤال
 *   الحالي → نتائج الأدوات المهمة → الخطة النشطة → ثم التاريخ الأقدم فالأقدم؛
 * - حجز المخرجات (10% افتراضيًا) قبل أي توزيع؛
 * - كل عملية قصّ تسجّل سببها (compactReason) — لا قصّ صامت.
 */

export type ContextElementKind =
  | 'system_instructions'
  | 'developer_instructions'
  | 'current_user_message'
  | 'relevant_memory'
  | 'project_context'
  | 'conversation_history'
  | 'agent_trail'
  | 'tool_results'
  | 'active_plan'
  | 'checkpoint_info'
  | 'output_reserve'

export type ContextElement = {
  kind: ContextElementKind
  /** النص الكامل للعنصر (يُقاس بـ tokenEstimate الموحّد) */
  content: string
  /** أصغر أثر يُبقى عند التقليص (ملخص/أول سطر)؛ undefined = محمي كاملًا */
  floorExcerpt?: string
  /** أولوية الحماية: أقل = أكثر حماية (لا يُمس قبل الأعلى) */
  protectRank: number
}

/** رتب الحماية القياسية (أدنى رتبة = أول من يُحمى بالكامل) */
export const PROTECT_RANKS: Record<ContextElementKind, number> = {
  system_instructions: 0,
  developer_instructions: 1,
  current_user_message: 0,
  relevant_memory: 4,
  project_context: 5,
  conversation_history: 8,
  agent_trail: 6,
  tool_results: 3,
  active_plan: 2,
  checkpoint_info: 4,
  output_reserve: -1, // حجز — يُطرح قبل التوزيع ولا يدخل المنافسة
}

export type BudgetPlan = {
  modelContextWindow: number
  outputReserveTokens: number
  availableTokens: number
  allocations: {
    kind: ContextElementKind
    tokens: number
    kept: boolean
    truncated: boolean
    keptChars: number
  }[]
  totalAllocated: number
  compactionReason?: string
}

/** تقدير محافظ عند غياب نافذة الموديل (لا تقدير واحد للجميع — الافتراض أصغر) */
export const DEFAULT_WINDOW_TOKENS = 32_000
/** حجز المخرجات الافتراضي */
export const OUTPUT_RESERVE_RATIO = 0.1

export const planContextBudget = (
  elements: ContextElement[],
  options?: {
    contextWindow?: number | null
    outputReserveRatio?: number
  }
): BudgetPlan => {
  const window = options?.contextWindow && options.contextWindow > 0 ? options.contextWindow : DEFAULT_WINDOW_TOKENS
  const reserve = Math.floor(window * (options?.outputReserveRatio ?? OUTPUT_RESERVE_RATIO))
  const available = window - reserve
  const measured = elements.map((element) => ({
    element,
    tokens: estimateTextTokens(element.content),
  }))
  const totalNeeded = measured.reduce((sum, m) => sum + m.tokens, 0)
  const allocations: BudgetPlan['allocations'] = []
  let compactionReason: string | undefined
  // ضمن الميزانية: كل شيء يُحفظ كاملًا
  if (totalNeeded <= available) {
    for (const m of measured) {
      allocations.push({ kind: m.element.kind, tokens: m.tokens, kept: true, truncated: false, keptChars: m.element.content.length })
    }
    return { modelContextWindow: window, outputReserveTokens: reserve, availableTokens: available, allocations, totalAllocated: totalNeeded }
  }
  // تجاوز: قصّ بالترتيب العكسي للحماية (الأعلى رتبة أولًا) حتى الدخول في الميزانية
  compactionReason = `context budget exceeded: needed ${totalNeeded} tokens > available ${available} (window ${window}, output reserve ${reserve}) — trimming lowest-protection elements first`
  const sorted = [...measured].sort((a, b) => b.element.protectRank - a.element.protectRank)
  let running = totalNeeded
  for (const m of sorted) {
    if (running <= available) {
      break
    }
    if (m.element.floorExcerpt !== undefined) {
      const floorTokens = estimateTextTokens(m.element.floorExcerpt)
      const saved = m.tokens - floorTokens
      if (saved > 0 && running - saved <= available) {
        running -= saved
        allocations.push({ kind: m.element.kind, tokens: floorTokens, kept: true, truncated: true, keptChars: m.element.floorExcerpt.length })
        const idx = measured.indexOf(m)
        measured[idx] = { element: { ...m.element, content: m.element.floorExcerpt }, tokens: floorTokens }
        continue
      }
    }
    // بلا أرضية حماية → إسقاط العنصر كاملًا (مع تسجيل السبب)
    running -= m.tokens
    allocations.push({ kind: m.element.kind, tokens: 0, kept: false, truncated: true, keptChars: 0 })
    const idx = measured.indexOf(m)
    measured[idx] = { element: { ...m.element, content: '' }, tokens: 0 }
  }
  for (const m of measured) {
    const already = allocations.find((a) => a.kind === m.element.kind)
    if (!already) {
      allocations.push({ kind: m.element.kind, tokens: m.tokens, kept: true, truncated: false, keptChars: m.element.content.length })
    }
  }
  return {
    modelContextWindow: window,
    outputReserveTokens: reserve,
    availableTokens: available,
    allocations,
    totalAllocated: running,
    compactionReason,
  }
}

// ---------- Agent Trail Budget (الجزء الذي يحكم trail الأدوات) ----------

export type TrailBudgetDecision = {
  budgetTokens: number
  mustCompact: boolean
  reason: string
}

/**
 * قرار ضغط trail الأدوات (نفس عتبة 0.22 الموجودة — موحّدة هنا كمصدر واحد):
 * window من موديل الطلب؛ trail فوق 22% → mustCompact مع سبب صريح.
 */
export const evaluateTrailBudget = (
  trailTokens: number,
  contextWindow: number | null | undefined,
  options?: { ratio?: number }
): TrailBudgetDecision => {
  const window = contextWindow && contextWindow > 0 ? contextWindow : DEFAULT_WINDOW_TOKENS
  const ratio = options?.ratio ?? 0.22
  const budget = Math.floor(window * ratio)
  const mustCompact = trailTokens > budget
  return {
    budgetTokens: budget,
    mustCompact,
    reason: mustCompact
      ? `agent trail ${trailTokens} tokens exceeds ${ratio * 100}% window budget (${budget}) — compaction required`
      : `agent trail ${trailTokens} tokens within budget (${budget})`,
  }
}

// ---------- Recovery Failure Classifier (تصنيف الفشل الصريح) ----------

export type FailureCategory =
  | 'network_failure' // الشبكة: طلب لم يصل — إعادة محاولة مفيدة
  | 'provider_failure' // المزوّد: 5xx/مزوّد معطّل — backoff ثم إعادة
  | 'auth_failure' // المصادقة: 401/403 — لا إعادة (مفتاح)
  | 'rate_limit' // 429 — انتظار Retry-After
  | 'context_overflow' // تجاوز النافذة — تقليص ثم إعادة
  | 'tool_failure' // فشل أداة — لا يكرر تلقائيًا
  | 'invalid_input' // 400 دائم — إصلاح المدخل
  | 'permission_denied' // رفض صلاحيات — لا إعادة
  | 'timeout' // مهلة — إعادة محتملة بعد حدود
  | 'unknown'

export type RecoveryPlan = {
  category: FailureCategory
  /** هل إعادة المحاولة معقولة أصلًا */
  retryable: boolean
  /** أقصى محاولات (حدود صريحة — لا حلقة لا نهائية) */
  maxRetries: number
  /** هل العملية السابقة اكتملت جزئيًا (side effects محتملة) */
  partialSideEffects: boolean
  strategy: 'full-retry' | 'backoff-retry' | 'compact-then-retry' | 'fix-input' | 'escalate-user' | 'stop'
  note: string
}

/** تصنيف فشل → خطة استرداد (حدود صريحة لكل صنف) */
export const classifyFailure = (
  error: { kind?: string; status?: number; message?: string },
  options?: { receivedContent?: boolean; toolSideEffects?: boolean }
): RecoveryPlan => {
  const status = error.status
  const message = error.message ?? ''
  const kind = error.kind ?? ''
  if (status === 401 || status === 403 || /unauthorized|invalid api key/i.test(message)) {
    return { category: 'auth_failure', retryable: false, maxRetries: 0, partialSideEffects: !!options?.toolSideEffects, strategy: 'escalate-user', note: 'authentication failed — user must fix the key' }
  }
  if (status === 429 || /rate limit|too many requests/i.test(message) || kind === 'rateLimited') {
    return { category: 'rate_limit', retryable: true, maxRetries: 3, partialSideEffects: false, strategy: 'backoff-retry', note: 'rate limited — honor Retry-After with backoff' }
  }
  if (status === 400 && /context|maximum.*tokens|too long/i.test(message)) {
    return { category: 'context_overflow', retryable: true, maxRetries: 1, partialSideEffects: !!options?.toolSideEffects, strategy: 'compact-then-retry', note: 'context overflow — compact and resend once' }
  }
  if ((status !== undefined && status >= 500) || kind === 'serverBusy') {
    return { category: 'provider_failure', retryable: true, maxRetries: 2, partialSideEffects: false, strategy: 'backoff-retry', note: 'provider-side failure — bounded retries' }
  }
  if (kind === 'network' || kind === 'interrupted') {
    return {
      category: 'network_failure',
      retryable: !options?.receivedContent && !options?.toolSideEffects,
      maxRetries: 3,
      partialSideEffects: !!options?.toolSideEffects,
      strategy: options?.receivedContent || options?.toolSideEffects ? 'stop' : 'full-retry',
      note: options?.receivedContent ? 'content already received — no automatic full retry' : 'network failure before any output — full retry safe',
    }
  }
  if (/permission denied|blocked by/i.test(message)) {
    return { category: 'permission_denied', retryable: false, maxRetries: 0, partialSideEffects: false, strategy: 'stop', note: 'permission denied — never auto-retry' }
  }
  if (kind === 'timeout' || /timed? ?out/i.test(message)) {
    return { category: 'timeout', retryable: true, maxRetries: 2, partialSideEffects: !!options?.toolSideEffects, strategy: 'backoff-retry', note: 'timeout — bounded retry with backoff' }
  }
  if (status === 400 || status === 422) {
    return { category: 'invalid_input', retryable: false, maxRetries: 0, partialSideEffects: false, strategy: 'fix-input', note: 'invalid input — fix the request, do not retry blindly' }
  }
  return { category: 'unknown', retryable: false, maxRetries: 0, partialSideEffects: !!options?.toolSideEffects, strategy: 'stop', note: 'unclassified failure — conservative stop' }
}
