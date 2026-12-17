/**
 * upstream.ts — v2.9.1 (إصلاح جذور دورة حياة الطلب على المزوّد الوحيد).
 *
 * الجذور الثلاثة التي تعالجها هذه الوحدة (أوامر المستخدم: «حلل الجذور
 * الجذور الجذور … ماكس توكن أنا عاد مش عامل max token يعني أعدها بلا
 * حدود … ماتعمل حدود»):
 *
 *  1) قناة المزوّد ترجع 429 عابرة («Channel rate limit reached for model»)
 *     عند تتابع الطلبات السريع. تطبيق آخر بنفس المفتاح «لا يرى» الخطأ لأنه
 *     يعيد المحاولة بصمت — بينما كان جهازنا يمررها فورًا للعميل فتنفجر
 *     عنده آلة recovery/switch-provider المرئية من أول رسالة. الحل من
 *     الجذر: الـWorker (القمع الوحيد لكل الطلبات) يعيد المحاولة بنفسه
 *     بأسلوب الشركات الكبرى (DeepSeek/OpenAI docs): backoff أُسّي قصير
 *     + احترام Retry-After العلوي إن وُجد — فيختفي الـ429 العابر كليًا
 *     عن العميل. تصرّ الجوانبية القصوى بلا أي علامة اكتمال.
 *
 *  2) لا سقف مخرجات من عندنا: المزوّد نفسه لا يعلن أي max_output_tokens
 *     في /models (تحقق مباشر)، فكان رقم 32768 في نشرتنا مختلقًا من عندنا
 *     يقصّ الردود. الآن: كل حقول سقف المخرجات (max_tokens /
 *     max_completion_tokens / max_output_tokens) تُجرد من جسم الطلب قبل
 *     التمرير — «بلا حدود» حرفيًا: حدود المزوّد نفسه هي الوحيدة التي
 *     تحكم (finish_reason=length الصادق + الاستئناف التلقائي عند العميل).
 *
 *  3) محاولات صادقة معدودة: 3 محاولات إجمالًا، مهلة انتظار قصوى مضبوطة،
 *     والإخفاق النهائي يُصنَّف بالرسالة الصادقة الموجودة (errors.ts) مع
 *     عدد المحاولات — لا إخفاء ولا تهويل.
 */

export type UpstreamFetch = typeof fetch

/** عدد المحاولات الإجمالي (المحاولة الأولى + 3 إعادات) — قياسًا على القناة
 * الحية: التهدئة الفعلية بين 8 و16 ثانية بعد الطلب الناجح، وبلا Retry-After
 * علوي إطلاقًا (قياس مباشر) — فالجدول [1s, 3s, 6s] ≈ 11 ثانية صبرًا
 * يمتص الازدحام المُقاس دون أن يقترب من مهلة أول بايت عند العميل (25s). */
export const UPSTREAM_MAX_ATTEMPTS = 4
/** أقصى انتظار نتركه لـRetry-After العلوي (الثواني) قبل أن نكتفي بجدولنا. */
export const UPSTREAM_RETRY_AFTER_CAP_S = 8
/** أقصى زمن جانبي إجمالي يسمح به قرار إعادة المحاولة (ميلي ثانية). */
export const UPSTREAM_RETRY_BUDGET_MS = 16_000

const BASE_DELAYS_MS = [1_000, 3_000, 6_000]

/**
 * انتظار المحاولة رقم `attempt` (1-based على المحاولات الفاشلة):
 * أُسّي قصير (1s ثم 3s ثم 6s) مع jitter ±20%، محترمًا Retry-After العلوي
 * (مقيّدًا بالسقف) حين يتفوق على جدولنا. دالة نقية — تُختبر كما هي.
 */
export const retryDelayMs = (attempt: number, retryAfterSeconds?: number | null): number => {
  const base = BASE_DELAYS_MS[Math.min(Math.max(attempt, 1), BASE_DELAYS_MS.length) - 1] ?? 6_000
  const jitter = base * (Math.random() * 0.4 - 0.2)
  const ours = Math.max(250, Math.round(base + jitter))
  const headerHint =
    typeof retryAfterSeconds === 'number' &&
    Number.isFinite(retryAfterSeconds) &&
    retryAfterSeconds > 0
      ? Math.min(Math.ceil(retryAfterSeconds * 1000), UPSTREAM_RETRY_AFTER_CAP_S * 1000)
      : 0
  return Math.max(ours, headerHint)
}

/** هل يستحق هذا الرد العلوي إعادة محاولة؟ 429 فقط — القناة العابرة الموثقة. */
export const isRetryableUpstreamStatus = (status: number): boolean => status === 429

export const readRetryAfterSeconds = (response: Response): number | null => {
  const raw = response.headers.get('retry-after')
  if (!raw) {
    return null
  }
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds > 0) {
    return seconds
  }
  const asDate = Date.parse(raw)
  if (Number.isFinite(asDate)) {
    return Math.max(1, (asDate - Date.now()) / 1000)
  }
  return null
}

export type UpstreamOutcome = {
  response: Response
  /** عدد محاولات upstream التي أُنفذت فعلاً (المحاولة الأولى = 1). */
  attempts: number
  /** مجموع ما انتظرناه بين المحاولات (ms) — 0 عند النجاح من أول محاولة. */
  waitedMs: number
}

/**
 * يجلب من المزوّد مع إعادة محاولة 429 الصامتة. الـfetch قابل للحقن
 * (اختبارات نقية بلا شبكة). الفشل الشبكي يُرمى كما هو — يعالجه المُستدعي
 * (502 الصادقة)؛ القرار هنا محصور في 429 العابرة.
 */
/** Default sleep that rejects immediately when the request signal aborts. */
const abortableSleep = (ms: number, signal?: AbortSignal | null): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'))
      return
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const onAbort = () => {
      if (timer) clearTimeout(timer)
      reject(signal?.reason ?? new Error('aborted'))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })

export const fetchUpstreamWithRetry = async (
  url: string,
  init: RequestInit,
  options: { fetcher?: UpstreamFetch; sleep?: (ms: number) => Promise<void> } = {}
): Promise<UpstreamOutcome> => {
  const doFetch = options.fetcher ?? fetch
  const signal = init.signal ?? undefined
  const sleep = options.sleep ?? ((ms: number) => abortableSleep(ms, signal))
  let waitedMs = 0
  let attempts = 0
  let last: Response | null = null
  for (let attempt = 1; attempt <= UPSTREAM_MAX_ATTEMPTS; attempt += 1) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    attempts = attempt
    const response = await doFetch(url, init)
    if (!isRetryableUpstreamStatus(response.status)) {
      return { response, attempts, waitedMs }
    }
    // نستهلك الجسم كي يُغلق الاتصال قبل أي انتظار — لا مآخذ معلقة.
    try {
      await response.arrayBuffer()
    } catch {
      /* الجسم اختيارية القراءة؛ الإغلاق هو المهم */
    }
    last = response
    if (attempt === UPSTREAM_MAX_ATTEMPTS || waitedMs >= UPSTREAM_RETRY_BUDGET_MS) {
      break
    }
    const delay = retryDelayMs(attempt, readRetryAfterSeconds(response))
    waitedMs += delay
    await sleep(delay)
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
  }
  // وصلنا هنا بعد نفاد المحاولات: الرد الأخير (429) يُعاد كما هو ليصنّفه
  // classifyUpstreamFailure بالرسالة الصادقة الموجودة.
  return { response: last!, attempts, waitedMs }
}

/**
 * يجرد كل حقول سقف المخرجات من جسم طلب العميل — «بلا حدود»:
 * حدود المزوّد نفسه فقط هي التي تحكم. دالة نقية تُختبر كما هي.
 */
export const stripOutputCaps = <T extends Record<string, unknown>>(body: T): T => {
  const next: Record<string, unknown> = { ...body }
  delete next.max_tokens
  delete next.max_completion_tokens
  delete next.max_output_tokens
  return next as T
}
