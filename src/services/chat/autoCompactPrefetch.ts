import { planRoundSelection, UNKNOWN_CONTEXT_WINDOW_TOKENS } from './contextPlan.js'
import type { AssistantMessage, Message, ReplyBlock, UserMessage } from './types.js'

/**
 * R5 — التحميل الاستباقي لخلاصة الضغط (auto-compact prefetch).
 *
 * المشكلة الجذرية: توليد خلاصة الجولات المُقصّة كان يجري على المسار الحرج
 * للطلب (نداء نموذج كامل قبل أن يبدأ بث الرد) — أي أن أطول جلسة كانت
 * تدفع ثمن زمن أول كلمة كاملاً مقابل ضغط السياق.
 *
 * الجذر هنا: بعد أن يستقر كل رد، تُحسَب (بدوال صرفة قابلة للاختبار)
 * الجولات التي سيقصّها الطلب القادم، ثم يُطلَق التوليد في الخلفية
 * (maxWaitMs: 0) فيجد الطلب القادم الخلاصة في الكاش جاهزة فوراً.
 * مسار الطلب يبقى شبكة أمان بسقف انتظار صغير — لا حظر طويل أبداً.
 */

export type Round = [UserMessage, AssistantMessage]

/** نفس ثابت مسار الطلب (engine.ts LEAN_HISTORY_MESSAGES) */
export const LEAN_HISTORY_MESSAGES = 8

/** نص الرد بنفس ترتيب reply.ts getReplyText — نسخة محلية نقية بلا سلسلة استيراد المتصفح */
const replyTextOf = (reply: AssistantMessage): string =>
  reply.blocks.map((block: ReplyBlock) => (block.type === 'text' ? block.text : '')).join('')

const isUsableReply = (message: Message): message is AssistantMessage =>
  message.role === 'assistant' &&
  (message.status === 'done' || message.status === 'stopped') &&
  message.stopReason !== 'refusal' &&
  !message.blocks.some((block: ReplyBlock) => block.type === 'text' && block.isTemplate) &&
  replyTextOf(message) !== ''

/** نفس منطق reply.ts getContextRounds — نسخة محلية نقية */
export const toRounds = (history: Message[]): Round[] => {
  const rounds: Round[] = []
  for (let index = 0; index + 1 < history.length; index += 1) {
    const user = history[index]
    const reply = history[index + 1]
    if (user && reply && user.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      index += 1
    }
  }
  return rounds
}

export type NextTurnPredictionInput = {
  /** التاريخ المرئي بعد استقرار الرد (يشمل الجولة المستقرة نفسها) */
  history: Message[]
  /** نافذة سياق النموذج (null = مجهولة → 131072 كما في مسار الطلب) */
  contextTokens: number | null
  /** وضع lean للطلب القادم (الدردشة القصيرة = lean → سقف 8 جولات) */
  lean: boolean
  /** احتياطي التوكنات الذي سيحسبه الطلب القادم (أدوات/ذاكرة/مهارات) */
  reserveTokens: number
  /** تقدير توكنات رسالة النظام القادمة */
  systemPromptTokens: number
}

/**
 * يتنبأ بالجولات التي سيقصّها الطلب القادم — بنفس صيغة engine.ts
 * buildOpenAIRequest حرفياً (سقف leanHistory → خطة planRoundSelection
 * → omitted = capOmitted + budgetOmitted)، مع سؤال قادم قصير نموذجي
 * (الحالة السائدة: رسالة مستخدم قصيرة بلا ملفات).
 *
 * صرفة تماماً: نفس المدخلات = نفس المخرجات، بلا شبكة ولا حالة.
 */
export const predictNextOmittedRounds = (input: NextTurnPredictionInput): Round[] => {
  const contextTokens =
    input.contextTokens && input.contextTokens > 0
      ? input.contextTokens
      : UNKNOWN_CONTEXT_WINDOW_TOKENS
  const historyCap = input.lean
    ? LEAN_HISTORY_MESSAGES
    : Math.max(16, Math.min(200, Math.floor(contextTokens / 1800)))
  const leanHistory =
    input.history.length > historyCap ? input.history.slice(-historyCap) : input.history

  const rounds = toRounds(leanHistory).map(([user, reply]) => ({
    user,
    reply,
    replyText: replyTextOf(reply),
  }))
  const placeholder: UserMessage = {
    id: '__prefetch__',
    role: 'user',
    content: 'next',
    files: [],
    createdAt: 0,
  }
  const plan = planRoundSelection(rounds, placeholder, contextTokens, {
    reserveTokens: input.reserveTokens,
    systemPromptTokens: input.systemPromptTokens,
  })

  const totalRounds = rounds.length
  const leanRounds = toRounds(leanHistory)
  const budgetOmittedRounds =
    plan.rounds.length < totalRounds
      ? leanRounds.slice(0, totalRounds - plan.rounds.length)
      : []
  const capOmittedRounds = toRounds(
    input.history.slice(0, Math.max(0, input.history.length - leanHistory.length))
  )
  return [...capOmittedRounds, ...budgetOmittedRounds]
}
