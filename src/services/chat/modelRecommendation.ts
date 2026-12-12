import { estimateTextTokens } from '../tools/tokenEstimate.js'

/**
 * T2-#29 — توصية نموذج حسب نوع المهمة، من البيانات المُعلنة فقط.
 *
 * مبدأ الصدق الهندسي: لا «آراء» هنا عن جودة النماذج — التوصية تُشتق من
 * حقائق قابلة للتحقق يعلنها المزود (input_modalities / context_length):
 *   1) حاجة رؤية: مسودة تحمل صوراً والنموذج الحالي بلا مدخل صورة معلَن
 *      → أوصِ بنموذج ذي مدخل صورة.
 *   2) حاجة سياق طويل: تقدير توكنات (المسودة + سجل الجلسة) يقترب من نافذة
 *      النموذج الحالي → أوصِ بأكبر نافذة سياق معلَنة تسع الطلب.
 * لا توصية (null) إذا كان النموذج الحالي كافياً أو لا يوجد بديل فعلي —
 * الشريحة لا تُزعج المستخدم بلا سبب ملموس.
 */

export type RecommendableModel = {
  id: string
  ready: boolean
  /** نافذة السياق المُعلنة من المزود (توكِن) — null = مجهولة */
  contextLength: number | null
  /** مدخلات معلَنة، مثل ['text','image'] — null = مجهولة */
  inputModalities: string[] | null
}

export type ModelRecommendationReason = 'vision' | 'longContext'

export type ModelRecommendation = {
  modelId: string
  reason: ModelRecommendationReason
  /** تقدير توكنات الطلب (للعرض الشفاف في التفصيل) */
  estimatedTokens?: number
}

const UNKNOWN_CONTEXT_FALLBACK_TOKENS = 131_072
/** هامش أمان: نوصي قبل أن يمتلئ السياق فعلياً (احتياطي الردود والأدوات) */
const CONTEXT_HEADROOM_RATIO = 0.7

const hasImageInput = (model: RecommendableModel): boolean =>
  (model.inputModalities ?? []).some((modality) => modality.toLowerCase() === 'image')

export const recommendModelForQuestion = (input: {
  draftText: string
  imageAttachmentCount: number
  /** تقدير توكنات سجل الجلسة الحالي (الجولات المحفوظة) */
  historyTokens: number
  currentModelId: string
  models: RecommendableModel[]
}): ModelRecommendation | null => {
  const ready = input.models.filter((model) => model.ready && model.id)
  if (ready.length === 0) {
    return null
  }
  const current = ready.find((model) => model.id === input.currentModelId)
  if (!current) {
    return null
  }

  // 1) حاجة رؤية: صور مرفقة والنموذج الحالي بلا مدخل صورة معلَن.
  //    نتحقق فقط عندما تكون القدرة معلَنة صراحةً (null = مجهولة = لا توصية).
  if (
    input.imageAttachmentCount > 0 &&
    (current.inputModalities ?? []).length > 0 &&
    !hasImageInput(current)
  ) {
    const candidate = ready.find((model) => model.id !== current.id && hasImageInput(model))
    if (candidate) {
      return { modelId: candidate.id, reason: 'vision' }
    }
  }

  // 2) حاجة سياق طويل: التقدير يقترب من نافذة النموذج الحالي، وهناك
  //    نموذج بنافذة معلَنة أكبر تسع الطلب بهامش.
  const draftTokens = estimateTextTokens(input.draftText)
  const imageTokens = input.imageAttachmentCount * 800
  const estimated = draftTokens + imageTokens + Math.max(0, input.historyTokens)
  const currentWindow = current.contextLength ?? UNKNOWN_CONTEXT_FALLBACK_TOKENS
  if (estimated > currentWindow * CONTEXT_HEADROOM_RATIO) {
    const fits = (window: number | null): boolean => window !== null && estimated <= window * CONTEXT_HEADROOM_RATIO
    const candidate = ready
      .filter((model) => model.id !== current.id && fits(model.contextLength))
      .sort((a, b) => (b.contextLength ?? 0) - (a.contextLength ?? 0))[0]
    if (candidate && (candidate.contextLength ?? 0) > currentWindow) {
      return { modelId: candidate.id, reason: 'longContext', estimatedTokens: estimated }
    }
  }

  return null
}
