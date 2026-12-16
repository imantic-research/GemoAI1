/**
 * v2.2.0-update (R4) — طبقة قابلية الوصول للمزود (reachability).
 *
 * الجذر الذي أصلحناه: عند 429 كان المحرك يبدّل المحادثة الحية إلى أول مزود
 * بديل «يملك مفتاحًا» دون أي تحقق أن هذا المزود قابل للاتصال من المتصفح
 * أصلًا. مزود لا يسمح بـ CORS للمتصفح يفشل فورًا بـ TypeError: Failed to
 * fetch، والمحاولة تُعاد ضده 3 مرات (لأن سياق الـfallback لا يُلغى أبدًا)
 * فيتحول خطأ عابر (rate limit قابل للانتظار) إلى «Network Error» مضلِّل
 * دائم — بينما المزود الأصلي سليم تمامًا.
 *
 * هذه الطبقة تجيب سؤالًا واحدًا بصدق: هل يستطيع *هذا المتصفح* إتمام طلب
 * chat/completions نحو هذا الـbaseUrl؟ الدليل الوحيد الموثوق هو طلب حقيقي
 * بنفس شكل الطلب الفعلي (preflight + استجابة قابلة للقراءة)؛ أي حالة HTTP
 * (200/401/404/429) تثبت أن المسار مفتوح، بينما رفض fetch نفسه يثبت انسداده
 * (CORS / DNS / TLS / رفض اتصال).
 *
 * التخزين: ذاكرة لكل جلسة صفحة (Map على مستوى الوحدة) — لا تُحفظ في
 * localStorage لأن القابلية تتغير مع الشبكة/الـVPN، وسلبية قديمة مخزّنة
 * ستحجب مزودًا صار متاحًا.
 */

import { offReasoningWire } from '../reasoning/planner.js'

export type ReachabilityVerdict = {
  reachable: boolean
  checkedAt: number
  detail: string
}

/** نتيجة ناجحة تُعاد محاكمتها بعد 10 دقائق؛ فاشلة بعد 5 دقائق فقط. */
export const REACHABILITY_OK_TTL_MS = 10 * 60_000
export const REACHABILITY_FAIL_TTL_MS = 5 * 60_000
export const REACHABILITY_PROBE_TIMEOUT_MS = 8_000
/** سقف عدد المزودات البديلة التي نجربها في قرار تبديل واحد (زمن/توكنات). */
export const REACHABILITY_MAX_PROBES_PER_DECISION = 3

const cache = new Map<string, ReachabilityVerdict>()

export const clearReachabilityCache = (): void => {
  cache.clear()
}

export const reachabilityVerdict = (baseUrl: string, now: number = Date.now()): ReachabilityVerdict | null => {
  const verdict = cache.get(baseUrl)
  if (!verdict) {
    return null
  }
  const ttl = verdict.reachable ? REACHABILITY_OK_TTL_MS : REACHABILITY_FAIL_TTL_MS
  return now - verdict.checkedAt <= ttl ? verdict : null
}

/** دليل سلبي من الطلب الحي نفسه: فشل fetch أثناء محاولة فعلية. */
export const markProviderUnreachable = (baseUrl: string, detail: string, now: number = Date.now()): void => {
  cache.set(baseUrl, { reachable: false, checkedAt: now, detail })
}

/** دليل إيجابي من الطلب الحي نفسه: بدأ البث/وصلت استجابة فعلًا. */
export const markProviderReachable = (baseUrl: string, now: number = Date.now()): void => {
  cache.set(baseUrl, { reachable: true, checkedAt: now, detail: 'live request succeeded' })
}

/**
 * تقييم نتيجة التحقيق كما يفعل المتصفح: أي استجابة HTTP قابلة للقراءة
 * (يحلّها fetch دون رمي) تعني أن preflight والاستجابة اجتازا فحص CORS —
 * أي أن المتصفح قادر على إتمام الطلب. دالة نقية قابلة للاختبار.
 */
export const evaluateProbeOutcome = (
  outcome: { kind: 'response'; status: number } | { kind: 'fetch-error'; message: string } | { kind: 'timeout' }
): ReachabilityVerdict => {
  if (outcome.kind === 'response') {
    return {
      reachable: true,
      checkedAt: Date.now(),
      detail: `endpoint answered with HTTP ${outcome.status} (CORS passed — the browser can reach this provider)`,
    }
  }
  if (outcome.kind === 'timeout') {
    return {
      reachable: false,
      checkedAt: Date.now(),
      detail: 'probe timed out — the provider did not answer in time from this browser',
    }
  }
  return {
    reachable: false,
    checkedAt: Date.now(),
    detail: `probe failed to reach the provider: ${outcome.message}`,
  }
}

/**
 * تحقيق فعلي واحد: POST شبيه بالطلب الحقيقي (نفس المسار، نفس الترويسات)
 * بأرخص جس ممكن — max_tokens: 1. لا يُستدعى إلا عند قرار تبديل fallback،
 * والنتيجة تُخزَّن، فلا يتحول إلى إنفاق متكرر.
 */
export const probeProviderReachability = async (
  baseUrl: string,
  options: {
    apiKey?: string | null
    model?: string | null
    providerId?: string
    providerKind?: string
    signal?: AbortSignal
    now?: number
  } = {}
): Promise<ReachabilityVerdict> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REACHABILITY_PROBE_TIMEOUT_MS)
  const onOuterAbort = () => controller.abort(options.signal?.reason)
  if (options.signal?.aborted) {
    controller.abort(options.signal.reason)
  } else {
    options.signal?.addEventListener('abort', onOuterAbort, { once: true })
  }
  let verdict: ReachabilityVerdict
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...(options.model ? { model: options.model } : {}),
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
        // Hidden reachability probe: never reason silently.
        ...(options.model
          ? offReasoningWire(
              { id: options.providerId, kind: options.providerKind, baseUrl },
              options.model
            )
          : {}),
      }),
      signal: controller.signal,
    })
    verdict = evaluateProbeOutcome({ kind: 'response', status: response.status })
    // نستهلك الجسد كي يُغلق الاتصال نظيفًا (وإلا يبقى مفتوحًا عند بعض المتصفحات)
    try {
      await response.arrayBuffer()
    } catch {
    }
  } catch (error) {
    if (options.signal?.aborted) {
      verdict = evaluateProbeOutcome({ kind: 'fetch-error', message: 'aborted by the user' })
    } else if (controller.signal.aborted) {
      verdict = evaluateProbeOutcome({ kind: 'timeout' })
    } else {
      verdict = evaluateProbeOutcome({
        kind: 'fetch-error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onOuterAbort)
  }
  cache.set(baseUrl, verdict)
  return verdict
}

/** ذاكرة أولًا؛ إن لم توجد نتيجة حديثة نتحقق فعليًا. */
export const ensureProviderReachability = (
  baseUrl: string,
  options: {
    apiKey?: string | null
    model?: string | null
    providerId?: string
    providerKind?: string
    signal?: AbortSignal
  } = {}
): Promise<ReachabilityVerdict> => {
  const cached = reachabilityVerdict(baseUrl)
  if (cached) {
    return Promise.resolve(cached)
  }
  return probeProviderReachability(baseUrl, options)
}

/**
 * تحويل الذاكرة إلى شكل صحة يفهمه selectFallback: المزود المعروف
 * بعدم القابلية الآن = cooldown حتى انتهاء صلاحية النتيجة السلبية.
 */
export const reachabilityCooldown = (
  baseUrl: string,
  now: number = Date.now()
): { health: 'healthy' | 'cooldown'; cooldownUntil?: number } | undefined => {
  const verdict = cache.get(baseUrl)
  if (!verdict || verdict.reachable) {
    return undefined
  }
  const cooldownUntil = verdict.checkedAt + REACHABILITY_FAIL_TTL_MS
  if (cooldownUntil <= now) {
    return undefined
  }
  return { health: 'cooldown', cooldownUntil }
}
