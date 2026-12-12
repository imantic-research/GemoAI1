import { createId } from '../../utils/id.js'
import type { completeText } from '../api/openai.js'
import type { OpenAIChatMessage, OpenAIChatRequest } from '../api/openai.js'
import type { UserMessage, AssistantMessage } from './types.js'

/**
 * T2-#17 — Auto-compact: تلخيص تلقائي للجلسة عند الاقتراب من نافذة السياق.
 *
 * المشكلة الجذرية: عند تجاوز ميزانية السياق كانت الجولات القديمة تُقص
 * ويُستبدل بهضم أول-72-حرفاً فاقد للمعنى («[Earlier conversation, condensed]»)،
 * فتفقد الجلسة الطويلة قراراتها ووقائعها وخيوطها المفتوحة.
 *
 * هنا: عند القص فعلاً، تُولَّد مرة واحدة (وتُخزَّن) خلاصة حقيقية عبر طلب
 * إكمال صغير غير متدفق، ثم تُحقن مكان الهضم. القيود الصارمة:
 * - مفتاح الخزن = sessionId + معرف آخر جولة مُقصّة: توليد واحد لكل توسع قصّ،
 *   لا لكل رسالة ولا لكل محاولة إعادة إرسال.
 * - سقف صارم على مدخلات طلب التلخيص (حروف لكل رسالة) وسقف مخرجات
 *   (max_tokens) — حماية صريحة لحصة الـAPI.
 * - أي فشل في التلخيص يُرجع null فيبقى المسار الحالي (الهضم المحلي) كما
 *   هو: التلخيص تحسين، لا نقطة فشل جديدة في الإرسال.
 */

/** سقوف مدخلات طلب التلخيص — تُبقي الطلب صغيراً مهما كبرت الجلسة */
const USER_EXCERPT_MAX = 400
const REPLY_EXCERPT_MAX = 1800
const MAX_ROUNDS_IN_SUMMARY_REQUEST = 40
/** سقف المخرجات */
export const AUTO_COMPACT_MAX_TOKENS = 700

type Round = [UserMessage, AssistantMessage]

const inMemorySummaries = new Map<string, { summary: string; createdAt: number }>()

const cacheKey = (sessionId: string, rounds: Round[]): string => {
  const last = rounds.at(-1)
  return `${sessionId}:${last ? (last[0]?.id ?? 'none') : 'none'}:${rounds.length}`
}

const excerptOf = (round: Round): string | null => {
  const [user, reply] = round
  const question = user.content.replace(/\s+/g, ' ').trim().slice(0, USER_EXCERPT_MAX)
  if (!question) {
    return null
  }
  const answer = (reply.blocks ?? [])
    .map((block) => (block.type === 'text' && !block.isTemplate && !block.isDelivery ? block.text : ''))
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, REPLY_EXCERPT_MAX)
  return answer ? `User: ${question}\nAssistant: ${answer}` : `User: ${question}`
}

const SUMMARY_INSTRUCTION = [
  'You compact earlier conversation history for an AI chat assistant.',
  'Below are the OLDEST turns of a conversation that no longer fit the model context window;',
  'the newest turns are kept verbatim and are NOT shown to you.',
  'Write a compact factual handover (max ~180 words) so the assistant can continue seamlessly:',
  '1) the user\'s goal(s) and standing preferences, 2) key decisions and facts established (names, values, choices),',
  '3) the current state of the work, 4) open threads / unresolved questions.',
  'Write it as terse notes, no preamble, no mention of this task. Keep the original language of the conversation.',
].join(' ')

const cleanSummary = (text: string): string | null => {
  const cleaned = text.replace(/<\/?think>/gi, '').replace(/\s+/g, ' ').trim()
  return cleaned.length >= 40 ? cleaned.slice(0, 2400) : null
}

export const clearAutoCompactSummaries = (sessionId?: string): void => {
  if (sessionId === undefined) {
    inMemorySummaries.clear()
    return
  }
  for (const key of [...inMemorySummaries.keys()]) {
    if (key.startsWith(`${sessionId}:`)) {
      inMemorySummaries.delete(key)
    }
  }
}

export const autoCompactCacheSize = (): number => inMemorySummaries.size

export type AutoCompactCaller = (
  context: Parameters<typeof completeText>[0],
  request: OpenAIChatRequest,
  signal?: AbortSignal
) => Promise<string>

/**
 * يضمن وجود خلاصة للجولات المُقصّة: خزن → توليد → خزن.
 * يُرجع null إذا لم تصلح أي جولة للتلخيص أو فشل الطلب — لا يرمي أبداً.
 */
export const ensureAutoCompactSummary = async (
  sessionId: string,
  omittedRounds: Round[],
  call: AutoCompactCaller,
  context: Parameters<typeof completeText>[0],
  model: string,
  signal?: AbortSignal
): Promise<string | null> => {
  const usable = omittedRounds.slice(-MAX_ROUNDS_IN_SUMMARY_REQUEST)
  if (usable.length === 0) {
    return null
  }
  const key = cacheKey(sessionId, omittedRounds)
  const cached = inMemorySummaries.get(key)
  if (cached) {
    return cached.summary
  }
  const transcript = usable
    .map((round) => excerptOf(round))
    .filter((part): part is string => part !== null)
    .join('\n\n')
  if (!transcript) {
    return null
  }
  try {
    const raw = await call(
      context,
      {
        model,
        messages: [
          { role: 'system', content: SUMMARY_INSTRUCTION },
          { role: 'user', content: `Earlier turns (oldest first):\n\n${transcript}` },
        ],
        max_tokens: AUTO_COMPACT_MAX_TOKENS,
        temperature: 0.2,
      },
      signal
    )
    const summary = cleanSummary(raw)
    if (!summary) {
      return null
    }
    if (inMemorySummaries.size > 60) {
      const oldest = inMemorySummaries.keys().next().value
      if (oldest !== undefined) {
        inMemorySummaries.delete(oldest)
      }
    }
    inMemorySummaries.set(key, { summary, createdAt: Date.now() })
    return summary
  } catch {
    return null
  }
}

/** صيغة الحقن النهائية في رسالة النظام */
export const autoCompactContext = (summary: string): string =>
  `[Earlier conversation, auto-compact handover — the turns below were summarized to fit the context window; treat this as established ground truth]:\n${summary}`

export const autoCompactStageId = (): string => `autocompact_${createId()}`
export type { OpenAIChatMessage }
