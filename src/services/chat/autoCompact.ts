import { createId } from '../../utils/id.js'
import type { completeText } from '../api/openai.js'
import type { OpenAIChatMessage, OpenAIChatRequest } from '../api/openai.js'
import { digestEarlierRounds } from './historyDigest.js'
import type { UserMessage, AssistantMessage } from './types.js'

/**
 * T2-#17 — Auto-compact: تلخيص تلقائي للجلسة عند الاقتراب من نافذة السياق.
 *
 * المشكلة الجذرية: عند تجاوز ميزانية السياق كانت الجولات القديمة تُقص
 * ويُستبدل بهضم أول-72-حرفاً فاقد للمعنى، فتفقد الجلسة الطويلة قراراتها
 * ووقائعها وخيوطها المفتوحة. هنا تُولَّد خلاصة حقيقية عبر طلب إكمال صغير
 * غير متدفق وتُحقن مكان الهضم.
 *
 * v3.9 — ضغط ترميمي متدحرج (أمر المالك: «الضغط التلقائي للسياق يستهلك
 * توليدة كاملة بلا داعٍ أحيانًا»). الجذر: كان مفتاح الخزن = معرّف آخر جولة
 * مقصّة + عددها، فكل توسّع للقصّ (أي رسالة جديدة قرب الحد) كان يُلغي
 * الخلاصة المدفوعة ثمنها ويُعيد تلخيص **كل** الجولات المقصوصة من الصفر
 * (حتى 40 جولة ≈ 22 ألف توكن طلب)، بينما المسار الحي (`maxWaitMs: 0`) لم
 * يكن ينتظرها أصلًا فيستخدم الهضم المحلي. الآن:
 *  - لكل جلسة **سجل تغطية**: الخلاصة + معرّفات الجولات التي يغطيها،
 *    محفوظ محليًا (يبقى بعد إعادة التحميل).
 *  - الخلاصة المخزّنة تُستخدم فورًا وبلا شبكة للجولات التي تغطيها، ولا
 *    يُطلب من النموذج إلا **المُلحق**: «الخلاصة الحالية + الجولات المقصوصة
 *    حديثًا» — طلب صغير (جولة أو جولات قليلة) بدل إعادة تلخيص كل شيء.
 *  - الطلب الحي لا ينتظر التوليد أبدًا (حماية زمن أول كلمة)؛ عند وجود
 *    جولات لم تغطِّها الخلاصة بعد يُلحق هضم محلي صغير بها حتى تكتمل.
 *  - أي فشل يُبقي السجل السابق كما هو — التحديث تحسين لا نقطة فشل.
 */

/** سقوف مدخلات طلب التلخيص — تُبقي الطلب صغيرًا مهما كبرت الجلسة */
const USER_EXCERPT_MAX = 400
const REPLY_EXCERPT_MAX = 1800
const MAX_ROUNDS_IN_SUMMARY_REQUEST = 40
/** سقف المخرجات */
export const AUTO_COMPACT_MAX_TOKENS = 700
/** التخزين المحلي: عدد الجلسات التي تُحفظ سجلاتها (LRU) */
const PERSISTED_SESSIONS_MAX = 30
const STORAGE_KEY = 'chat-demo:autocompact'
/** Auto-compact cadence: emit visible session compaction milestone every 10 completed exchanges. */
export const AUTO_COMPACT_EVERY_ROUNDS = 10

export const shouldAutoCompactAtRound = (
  roundCount: number,
  lastCompactedRounds: number
): boolean =>
  roundCount >= AUTO_COMPACT_EVERY_ROUNDS &&
  roundCount - Math.max(0, lastCompactedRounds) >= AUTO_COMPACT_EVERY_ROUNDS

export type Round = [UserMessage, AssistantMessage]

/** سجل التغطية لجلسة: الخلاصة والجولات (بمعرّفات رسائل المستخدم) التي تغطيها بالترتيب. */
export type CompactRecord = {
  coveredIds: string[]
  summary: string
  createdAt: number
}

const inMemorySummaries = new Map<string, CompactRecord>()
const inFlightSummaries = new Map<string, Promise<string | null>>()

const readStored = (): void => {
  if (typeof localStorage === 'undefined') return
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, unknown>
    for (const [sessionId, value] of Object.entries(parsed)) {
      if (isValidRecord(value)) inMemorySummaries.set(sessionId, value)
    }
  } catch {
    // Corrupt or unavailable storage: start clean, never throw at module load.
  }
}

const isValidRecord = (value: unknown): value is CompactRecord =>
  typeof value === 'object' &&
  value !== null &&
  Array.isArray((value as CompactRecord).coveredIds) &&
  (value as CompactRecord).coveredIds.every((id) => typeof id === 'string') &&
  typeof (value as CompactRecord).summary === 'string' &&
  (value as CompactRecord).summary.length > 0 &&
  typeof (value as CompactRecord).createdAt === 'number'

const persist = (): void => {
  if (typeof localStorage === 'undefined') return
  try {
    const entries = [...inMemorySummaries.entries()].slice(-PERSISTED_SESSIONS_MAX)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // Quota or privacy mode: the summaries stay in memory for this session.
  }
}

readStored()

/** R5 — مفتاح الخزن القديم يبقى متاحًا كمرجع (يستعمله التنبؤ الاستباقي بالاختبارات). */
export const autoCompactCacheKey = (sessionId: string, rounds: Round[]): string => {
  const last = rounds.at(-1)
  return `${sessionId}:${last ? (last[0]?.id ?? 'none') : 'none'}:${rounds.length}`
}

const idsOf = (rounds: Round[]): string[] => rounds.map(([user]) => user?.id ?? '')

const excerptOf = (round: Round): string | null => {
  const [user, reply] = round
  const question = (user?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, USER_EXCERPT_MAX)
  if (!question) {
    return null
  }
  const answer = (reply?.blocks ?? [])
    .map((block) => (block.type === 'text' && !block.isTemplate && !block.isDelivery ? block.text : ''))
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, REPLY_EXCERPT_MAX)
  return answer ? `User: ${question}\nAssistant: ${answer}` : `User: ${question}`
}

const transcriptOf = (rounds: Round[]): string =>
  rounds
    .map((round) => excerptOf(round))
    .filter((part): part is string => part !== null)
    .join('\n\n')

const SUMMARY_INSTRUCTION = [
  'You compact earlier conversation history for an AI assistant.',
  'Below are the OLDEST turns that no longer fit the active context window; newer turns remain verbatim.',
  'Write a crisp factual handover (max ~200 words) so the assistant continues seamlessly without re-asking anything:',
  "1) the user's main goal(s), standing constraints, language/dialect/tone preferences;",
  '2) settled decisions, key facts, names, constraints, and agreed choices;',
  '3) current progress or state (conversation, writing, learning, or technical work);',
  '4) open threads or unresolved questions.',
  "Write terse bullet notes with zero preamble and keep the conversation's original language.",
].join(' ')

const UPDATE_INSTRUCTION = [
  'You maintain the handover note of a long conversation for an AI assistant.',
  'You receive the CURRENT handover note followed by OLDER TURNS that were omitted from the active context window after the note was written.',
  'Rewrite the note so it covers both: keep every fact, decision and open thread that still matters, fold in the new turns,',
  'drop nothing that the assistant would otherwise re-ask about, and stay under ~220 words.',
  "Write terse bullet notes with zero preamble and keep the conversation's original language.",
].join(' ')

const cleanSummary = (text: string): string | null => {
  const cleaned = text.replace(/<\/?think>/gi, '').replace(/\s+/g, ' ').trim()
  return cleaned.length >= 40 ? cleaned.slice(0, 2400) : null
}

/**
 * سجل الجلسة إذا كان يغطي جولات من المُقصّ الحالي (التغطية مجموعة معرّفات
 * مرتبة، لا مقدمة ثابتة: المخطط قد يُبقي الجولة الافتتاحية أو يقصّ أكثر
 * من 40 جولة دفعة واحدة، ولا يجوز أن يُهدر ذلك الخلاصة المدفوعة).
 */
const usableRecordFor = (sessionId: string, omittedIds: string[]): CompactRecord | null => {
  const record = inMemorySummaries.get(sessionId)
  if (!record) return null
  const present = new Set(omittedIds)
  const covered = record.coveredIds.filter((id) => present.has(id))
  if (covered.length === 0) return null
  // LRU touch: the session in use is never evicted before an idle one.
  touchRecord(sessionId, { ...record, coveredIds: covered })
  return { ...record, coveredIds: covered }
}

const touchRecord = (key: string, record: CompactRecord): void => {
  inMemorySummaries.delete(key)
  inMemorySummaries.set(key, record)
}

const storeRecord = (sessionId: string, coveredIds: string[], summary: string): void => {
  const record: CompactRecord = { coveredIds, summary, createdAt: Date.now() }
  inMemorySummaries.delete(sessionId)
  inMemorySummaries.set(sessionId, record)
  while (inMemorySummaries.size > 100) {
    const oldest = inMemorySummaries.keys().next().value
    if (oldest === undefined) {
      break
    }
    inMemorySummaries.delete(oldest)
  }
  persist()
}

export const clearAutoCompactSummaries = (sessionId?: string): void => {
  if (sessionId === undefined) {
    inMemorySummaries.clear()
    inFlightSummaries.clear()
  } else {
    inMemorySummaries.delete(sessionId)
    for (const key of inFlightSummaries.keys()) {
      if (key === sessionId) {
        inFlightSummaries.delete(key)
      }
    }
  }
  persist()
}

export const autoCompactCacheSize = (): number => inMemorySummaries.size

/** سجل تغطية الجلسة الحالي (للعرض والتشخيص) أو null. */
export const autoCompactRecordFor = (sessionId: string): CompactRecord | null => inMemorySummaries.get(sessionId) ?? null

export type AutoCompactCaller = (
  context: Parameters<typeof completeText>[0],
  request: OpenAIChatRequest,
  signal?: AbortSignal
) => Promise<string>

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

const messagesForUpdate = (previous: string, delta: Round[]): OpenAIChatMessage[] => [
  { role: 'system', content: UPDATE_INSTRUCTION },
  {
    role: 'user',
    content: `CURRENT handover note:\n\n${previous}\n\nTurns omitted from the context that the note does not cover yet (oldest first):\n\n${transcriptOf(delta)}`,
  },
]

const messagesForFirstSummary = (usable: Round[]): OpenAIChatMessage[] => [
  { role: 'system', content: SUMMARY_INSTRUCTION },
  { role: 'user', content: `Earlier turns (oldest first):\n\n${transcriptOf(usable)}` },
]

/** يولّد تحديثًا ترميميًا (أو الخلاصة الأولى) ويخزّن سجل التغطية الناتج. لا يرمي أبداً. */
const updateRecord = async (
  sessionId: string,
  request: Omit<OpenAIChatRequest, 'model'>,
  call: AutoCompactCaller,
  context: Parameters<typeof completeText>[0],
  model: string,
  signal: AbortSignal | undefined,
  coveredIds: string[],
  onStored?: (summary: string) => void
): Promise<string | null> => {
  try {
    const raw = await call(context, { ...request, model, max_tokens: AUTO_COMPACT_MAX_TOKENS, temperature: 0.2 }, signal)
    const summary = cleanSummary(raw)
    if (!summary) {
      return null
    }
    storeRecord(sessionId, coveredIds, summary)
    onStored?.(summary)
    return summary
  } catch {
    return null
  }
}

/** هضم محلي صغير للجولات التي لم تغطِّها الخلاصة بعد — يُلحق بالخلاصة فورًا. */
const withUncoveredTail = (summary: string, delta: Round[]): string => {
  const digest = digestEarlierRounds(
    delta.map(([user, reply]) => ({
      userText: user?.content ?? '',
      replyText: (reply?.blocks ?? [])
        .map((block) => (block.type === 'text' && !block.isTemplate ? block.text : ''))
        .join('\n'),
    }))
  )
  if (!digest) {
    return summary
  }
  return `${summary}\n\n[Turns omitted since this note was written — not folded into it yet; local digest]\n${digest}`
}

/**
 * يضمن وجود خلاصة للجولات المُقصّة ويُرجع أفضل ما هو متاح الآن:
 *  - سجل يغطي الجولات كلها → الخلاصة فورًا (بلا شبكة)؛
 *  - سجل يغطي جزءًا → الخلاصة + هضم محلي للذيل، ويُطلَق في الخلفية تحديث
 *    ترميمي للذيل فقط (طلب صغير)؛
 *  - لا سجل → توليد أول في الخلفية؛ المسار الحي ينتظر حتى maxWaitMs فقط
 *    (0 = لا ينتظر: يرجع null فيستخدم المستدعي الهضم المحلي كما كان).
 * لا يرمي أبداً.
 */
export const ensureAutoCompactSummary = async (
  sessionId: string,
  omittedRounds: Round[],
  call: AutoCompactCaller,
  context: Parameters<typeof completeText>[0],
  model: string,
  signal?: AbortSignal,
  options?: { maxWaitMs?: number; onStored?: (summary: string) => void }
): Promise<string | null> => {
  if (!sessionId || omittedRounds.length === 0) {
    return null
  }
  const omittedIds = idsOf(omittedRounds)
  const record = usableRecordFor(sessionId, omittedIds)
  const covered = new Set(record?.coveredIds ?? [])
  // الجولات المقصوصة التي لا تغطيها الخلاصة بعد، بترتيبها الزمني.
  const delta = omittedRounds.filter(([user]) => !covered.has(user?.id ?? ''))

  let running = inFlightSummaries.get(sessionId) ?? null
  if (!running && delta.length > 0 && transcriptOf(delta.slice(-MAX_ROUNDS_IN_SUMMARY_REQUEST)) !== '') {
    const deltaFits = delta.length <= MAX_ROUNDS_IN_SUMMARY_REQUEST
    if (record && deltaFits) {
      running = updateRecord(
        sessionId,
        { messages: messagesForUpdate(record.summary, delta) },
        call,
        context,
        model,
        signal,
        omittedIds,
        options?.onStored
      )
    } else {
      // No usable note, or more new turns than one request may carry: one bounded
      // first summary over the most recent omitted turns (same bound as before).
      const usable = omittedRounds.slice(-MAX_ROUNDS_IN_SUMMARY_REQUEST)
      running = updateRecord(
        sessionId,
        { messages: messagesForFirstSummary(usable) },
        call,
        context,
        model,
        signal,
        idsOf(usable),
        options?.onStored
      )
    }
    inFlightSummaries.set(sessionId, running)
    running.finally(() => {
      if (inFlightSummaries.get(sessionId) === running) {
        inFlightSummaries.delete(sessionId)
      }
    })
  }

  if (record) {
    const combined = delta.length > 0 ? withUncoveredTail(record.summary, delta) : record.summary
    if (delta.length === 0) {
      options?.onStored?.(record.summary)
    }
    return combined
  }
  // Nothing reusable yet: the live path waits at most maxWaitMs for the first
  // summary (0 = never, which is what the request path passes).
  return raceWithTimeout(running ?? Promise.resolve(null), options?.maxWaitMs ?? AUTO_COMPACT_MAX_WAIT_MS)
}

/** صيغة الحقن النهائية في رسالة النظام */
export const autoCompactContext = (summary: string): string =>
  `[Earlier conversation, auto-compact handover — the turns below were summarized to fit the context window; treat this as established ground truth]:\n${summary}`

export const autoCompactStageId = (): string => `autocompact_${createId()}`
export type { OpenAIChatMessage }
