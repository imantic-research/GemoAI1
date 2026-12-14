/**
 * patientComplete — v2.9.1 (request-lifecycle).
 *
 * الجذر: الطلبات الخلفية (توليد العنوان، استخراج الذاكرة، جولة تصحيح
 * الادعاءات) تجري بعد اكتمال الرد الرئيسي مباشرة — أي في ذروة ضغط قناة
 * المزوّد ذاتها (كل رسالة واحدة = 3-4 توليدات متتابعة). الرد الرئيسي
 * يُمتص عابره في الـWorker (upstream.ts) وينتظر العميل بصدق، لكن الطلب
 * الخلفي عند فشله كان يُبتلع بصمت فتضيع العناوين والذكريات — والطلب
 * «إدارة دورة حياة المحادثة» من جذورها.
 *
 * هذه الدالة تمنح الطلبات الخلفية صبرًا خاصًا بها: إعادة محاولة هادئة
 * (بلا أي واجهة) لـ429/5xx العابرة بمسافة تنازلية 4s ثم 8s. الكمون
 * غير مُحس هنا — لا يراه المستخدم أصلًا (العمليات كلها fire-and-forget).
 */

import { ApiError } from './client.js'
import { completeText, type OpenAIChatRequest } from './openai.js'
import type { ProviderContext } from '../providers/types.js'

export const BACKGROUND_RETRY_DELAYS_MS = [4_000, 8_000]
/** 5xx أيضًا عابرة عادة في الخلفية — إعادة صامتة واحدة على الأقل تستحق. */
const isTransientBackgroundError = (error: unknown): boolean => {
  if (!(error instanceof ApiError)) {
    return false
  }
  if (error.status === 429) {
    return true
  }
  return (error.status ?? 0) >= 500
}

const sleep = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      resolve(false)
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * completeText بصبر خلفي: المحاولة الأولى + إعادتان هادئتان (4s ثم 8s)
 * عند 429/5xx العابرة. الإلغاء يُحترم فورًا في كل خطوة.
 */
export const completeTextPatient = async (
  context: ProviderContext,
  request: OpenAIChatRequest,
  signal: AbortSignal
): Promise<string> => {
  let attempt = 0
  for (;;) {
    try {
      return await completeText(context, request, signal)
    } catch (error) {
      const delayIndex = attempt
      if (delayIndex >= BACKGROUND_RETRY_DELAYS_MS.length || !isTransientBackgroundError(error) || signal.aborted) {
        throw error
      }
      const survived = await sleep(BACKGROUND_RETRY_DELAYS_MS[delayIndex]!, signal)
      if (!survived) {
        throw error
      }
      attempt += 1
    }
  }
}
