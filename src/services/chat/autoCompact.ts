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

/** R5 — مفتاح الخزن نفسه الذي يحسبه مسار الطلب: يُصدَّر ليحسبه التحميل
 * الاستباقي في الخلفية بنفس القيمة تماماً فيضرب نفس المدخل. */
export const autoCompactCacheKey = (sessionId: string, rounds: Round[]): string => {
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
  'You compact earlier conversation history for an AI assistant.',
  'Below are the OLDEST turns that no longer fit the active context window; newer turns remain verbatim.',
  'Write a crisp factual handover (max ~200 words) so the assistant continues seamlessly without re-asking anything:',
  '1) the user\'s main goal(s), standing constraints, language/dialect/tone preferences;',
  '2) settled decisions, key facts, names, constraints, and agreed choices;',
  '3) current progress or state (conversation, writing, learning, or technical work);',
  '4) open threads or unresolved questions.',
  'Write terse bullet notes with zero preamble and keep the conversation\'s original language.',
].join(' ')

const cleanSummary = (text: string): string | null => {
  const cleaned = text.replace(/<\/?think>/gi, '').replace(/\s+/g, ' ').trim()
  return cleaned.length >= 40 ? cleaned.slice(0, 2400) : null
}

export const clearAutoCompactSummaries = (sessionId?: string): void => {
  if (sessionId === undefined) {
    inMemorySummaries.clear()
    inFlightSummaries.clear()
    return
  }
  for (const key of inMemorySummaries.keys()) {
    if (key.startsWith(`${sessionId}:`)) {
      inMemorySummaries.delete(key)
    }
  }
  for (const key of inFlightSummaries.keys()) {
    if (key.startsWith(`${sessionId}:`)) {
      inFlightSummaries.delete(key)
    }
  }
}

export const autoCompactCacheSize = (): number => inMemorySummaries.size

export type AutoCompactCaller = (
  context: Parameters<typeof completeText>[0],
  request: OpenAIChatRequest,
  signal?: AbortSignal
) => Promise<string>

/* R5-TTFT — الطلبات الجارية للخلاصات: طلب واحد لكل مفتاح يتشاركه كل
 * المستدعين (الطلب الحي + التحميل الاستباقي في الخلفية)، والتوليد يُكمِل
 * حتى لو انسحب مستدعٍ واحد بانتهاء مهلته — النتيجة تُخزَّن للدور القادم. */
const inFlightSummaries = new Map<string, Promise<string | null>>()

/** سقف انتظار الطلب الحي على الخلاصة — حماية زمن أول كلمة (كان بلا سقف) */
export const AUTO_COMPACT_MAX_WAIT_MS = 1500

const raceWithTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T | null> => {
  if (timeoutMs <= 0) {
    return null
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

/**
 * يضمن وجود خلاصة للجولات المُقصّة: خزن → توليد → خزن.
 * يُرجع null إذا لم تصلح أي جولة للتلخيص أو فشل الطلب — لا يرمي أبداً.
 *
 * R5-TTFT — سلوك جديد بالكامل تحت الغطاء:
 * - التوليد يبدأ مرة واحدة لكل مفتاح ويُشارك مع كل مستدعٍ (in-flight dedup).
 * - الطلب الحي ينتظر حتى سقف AUTO_COMPACT_MAX_WAIT_MS فقط: عند تجاوزه يرجع
 * null فوراً (هضم محلي هذه الدور) بينما يستمر التوليد بالخلفية ويُخزَّن
 * للدور القادم — لم يعد توليد الخلاصة قادراً على حبس أول كلمة.
 * - maxWaitMs: 0 = استدعاء خلفي صرف (التحميل الاستباقي بعد التسوية).
 */
export const ensureAutoCompactSummary = async (
  sessionId: string,
  omittedRounds: Round[],
  call: AutoCompactCaller,
  context: Parameters<typeof completeText>[0],
  model: string,
  signal?: AbortSignal,
  options?: { maxWaitMs?: number }
): Promise<string | null> => {
  const usable = omittedRounds.slice(-MAX_ROUNDS_IN_SUMMARY_REQUEST)
  if (usable.length === 0) {
    return null
  }
  const key = autoCompactCacheKey(sessionId, omittedRounds)
  const cached = inMemorySummaries.get(key)
  if (cached) {
    // v2.24 — لمسة LRU: الخلاصة المستعملة لا تُطرد قبل الراكدة.
    inMemorySummaries.delete(key)
    inMemorySummaries.set(key, cached)
    return cached.summary
  }
  let running = inFlightSummaries.get(key)
  if (!running) {
    running = generateSummaryAndCache(usable, call, context, model, signal, key)
    inFlightSummaries.set(key, running)
  }
  return raceWithTimeout(running, options?.maxWaitMs ?? AUTO_COMPACT_MAX_WAIT_MS)
}

const generateSummaryAndCache = async (
  usable: Round[],
  call: AutoCompactCaller,
  context: Parameters<typeof completeText>[0],
  model: string,
  signal: AbortSignal | undefined,
  key: string
): Promise<string | null> => {
  const transcript = usable
    .map((round) => excerptOf(round))
    .filter((part): part is string => part !== null)
    .join('\n\n')
  if (!transcript) {
    inFlightSummaries.delete(key)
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
    inFlightSummaries.delete(key)
    if (!summary) {
      return null
    }
    while (inMemorySummaries.size > 100) {
      const oldest = inMemorySummaries.keys().next().value
      if (oldest === undefined) {
        break
      }
      inMemorySummaries.delete(oldest)
    }
    inMemorySummaries.set(key, { summary, createdAt: Date.now() })
    return summary
  } catch {
    inFlightSummaries.delete(key)
    return null
  }
}

/** صيغة الحقن النهائية في رسالة النظام */
export const autoCompactContext = (summary: string): string =>
  `[Earlier conversation, auto-compact handover — the turns below were summarized to fit the context window; treat this as established ground truth]:\n${summary}`

export const autoCompactStageId = (): string => `autocompact_${createId()}`
export type { OpenAIChatMessage }
