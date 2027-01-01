import { ApiError } from '../../api/client.js'
import { classifyCompatibilityError } from '../../api/compatibility.js'
import type { OpenAIChatRequest } from '../../api/openai.js'
import { completeTextPatient } from '../../api/patientComplete.js'
import { extractFileIds, getFileErrorCode } from '../../api/errors.js'

import { cancelUpload } from '../../attachments.js'
import { getActiveModelInfo, getProviderContext } from '../../providers/store.js'
import type { EffortLevel, ReasoningPlan } from '../../reasoning/types.js'
import { offReasoningWire, planReasoning } from '../../reasoning/planner.js'
import { isReasoningRejection } from '../../reasoning/rejection.js'
import { visionEvidenceOf } from '../../providers/capabilityRegistry.js'
import { probeModelVision } from '../../providers/visionProbe.js'
import { getSkillPrompt, getSkillPromptCompact } from '../../integrations/store.js'
import { getCustomInstructionsPrompt, getUserContextPrompt } from '../../instructions/store.js'
import { SLIDE_INTENT_RE, analyzeTurnIntent, composeSystemPrompt, detectResponseShape, promptBudgetForContext } from '../../policy/prompt/index.js'
import type { ResponseIntent, ResponseShape } from '../../policy/prompt/index.js'
import { estimateMessagesTokens, estimateTextTokens, estimateToolSpecsTokens } from '../../tools/tokenEstimate.js'
import { resolveModelCapabilities } from '../../tokens/registry.js'
import { calculateOutputBudget } from '../../tokens/adaptiveBudget.js'
import { buildTokenParameters, stripTokenParameters } from '../../tokens/requestParams.js'
import type { ToolRunReason } from '../../tools/types.js'
import { notifyProviderError, notifyTaskDone } from '../../notifications/store.js'
import { getVisibleMessages } from '../branches.js'
import { UNKNOWN_CONTEXT_WINDOW_TOKENS, loadImageDataUrls, loadTextAttachments, planContextRounds, textAttachmentLimitsFor, toOpenAIMessages } from '../openaiRequest.js'
import { digestEarlierRounds } from '../historyDigest.js'
import { getContextRounds } from '../reply.js'
import { autoCompactContext, ensureAutoCompactSummary } from '../autoCompact.js'
import { remoteAllowed } from '../../flags/remoteFlags.js'
import { useEngineSettings } from '../../tools/engineSettings.js'
import { recordSessionRecap } from '../../memory/sessionMemory.js'
import { extractDeliveryFiles } from '../fileDelivery.js'
import type { AssistantMessage, FileAttachment, Message, UserMessage } from '../types.js'
import { getSession, persist, updateSession } from './core.js'
import { currentBackgroundSignal } from '../backgroundWork.js'
const CHAT_SKILL_PROMPT_BUDGET = 6_000

export { detectResponseShape }
export type { ResponseShape }

export type SystemPromptOptions = {
  lean?: boolean
  responseShape?: ResponseShape
  responseIntent?: ResponseIntent
  slides?: boolean
  askRequested?: boolean
  /** verified facts about the active model — the MODEL_CAPABILITIES module renders them */
  model?: {
    id: string
    label?: string
    contextTokens?: number | null
    maxOutputTokens?: number | null
    vision?: boolean
    visionSource?: string
  }
  toolNames?: string[]
  toolsEnabled?: boolean
  injectedContextTokens?: number
  budgetTokens?: number
  omitRuntimeToolBelt?: boolean
}

/**
 * Assembles the instruction layer from the independent prompt modules.
 * Static rules never change between turns; only verified runtime facts do.
 */
export const getSystemPrompt = (opts?: SystemPromptOptions): string => {
  const lean = opts?.lean === true
  const custom = getCustomInstructionsPrompt()
  const userContext = getUserContextPrompt()
  const skills = lean
    ? getSkillPromptCompact()
    : getSkillPrompt({ maxTotalChars: CHAT_SKILL_PROMPT_BUDGET })
  return composeSystemPrompt({
    lean,
    responseShape: opts?.responseShape ?? 'simple',
    responseIntent: opts?.responseIntent,
    slides: opts?.slides === true,
    askRequested: opts?.askRequested === true,
    customInstructions: custom,
    userContext,
    skills,
    model: opts?.model ?? null,
    toolNames: opts?.toolNames,
    toolsEnabled: opts?.toolsEnabled,
    injectedContextTokens: opts?.injectedContextTokens,
    // R7 — ميزانية البرومبت تتبع سعة سياق النموذج الفعلي، لا رقماً عالمياً.
    budgetTokens: opts?.budgetTokens ?? promptBudgetForContext(opts?.model?.contextTokens ?? null),
    omitRuntimeToolBelt: opts?.omitRuntimeToolBelt,
  }).text
}

export const SAFETY_CHECK = { level: 'high' } as const
export const FILE_RETRY_WINDOW_MS = 30_000
export const FILE_RETRY_BASE_DELAY = 1000

export { runtimeCapabilityNote } from '../../policy/prompt/index.js'
export type Request = {
  history: Message[]
  question: UserMessage
  prefix?: AssistantMessage
  tools?: boolean
  /** v0.7.4 — مهارة مثبّتة من لوحة «/» أو «Try skill»: توجيه أولوية لهذه الجولة + شريحة في الرسالة. */
  skill?: { id: string; name: string }
  autoContinueDepth?: number
}

const NOTIFY_MIN_DURATION_MS = 10_000

export const notifyReplySettled = (sessionId: string, reply: AssistantMessage) => {
  if (reply.status !== 'done' && reply.status !== 'stopped') {
    return
  }
  const session = getSession(sessionId)
  const hasToolWork = reply.blocks.some(
    (block) => block.type === 'tool_step' || block.type === 'research_progress'
  )
  const durationMs = Date.now() - reply.createdAt
  if (!hasToolWork && durationMs < NOTIFY_MIN_DURATION_MS) {
    return
  }
  const firstQuestion = session?.messages.find((message) => message.role === 'user')
  const fallbackTitle =
    (firstQuestion?.role === 'user' ? firstQuestion.content : '') ||
    firstQuestion?.files[0]?.name ||
    reply.latestReminder ||
    ''
  const title = session?.title || fallbackTitle.slice(0, 30)
  const summary = reply.blocks
    .filter(
      (block) =>
        block.type === 'text' && !block.isTemplate && !block.isDelivery && block.text.trim()
    )
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
    .trim()
    .slice(0, 120)
  notifyTaskDone(
    { key: 'notificationTaskDoneTitle' },
    {
      key: summary ? 'notificationTaskDoneBody' : 'notificationTaskDoneBodyEmpty',
      params: summary ? { title, summary } : { title },
    },
    `task-done:${reply.id}`,
    hasToolWork
  )
}

export const notifyReplyError = (reply: AssistantMessage) => {
  if (reply.status !== 'error' || !reply.error) {
    return
  }
  if (reply.error.kind === 'upload') {
    return
  }
  const status = reply.error.status
  const key =
    status === 401
      ? 'notificationProviderUnauthorized'
      : status === 402
        ? 'notificationProviderBalance'
        : status === 429
          ? 'notificationProviderRateLimited'
          : 'notificationProviderFailed'
  notifyProviderError(
    { key },
    {
      key: 'notificationProviderErrorBody',
      params: { message: reply.error.message || String(status ?? '') },
    },
    `provider:${status ?? 'network'}`
  )
}

// سياسة تنفيذ الأدوات المُصلَّبة (مهلة + إعادة محاولة عابرة) تعيش في
// tools/core/executor.ts — المنفّذ الموحّد الذي يستهلكه مسار البث
// (stream/tools.ts) عبر نفس السياسة.

export const generateOpenAITitle = async (
  sessionId: string,
  context: ReturnType<typeof getProviderContext>,
  model: string,
  question: UserMessage,
  parentSignal?: AbortSignal
) => {
  const fallback = (question.content || question.files[0]?.name || '').trim().slice(0, 24)
  const instruction =
    'Generate a concise, natural conversation title (3-6 words; for Chinese, max 12 characters) capturing the user\'s topic or intent in the same language as the opening message. Output ONLY the plain title text — no quotes, no answer, no self-reference.'
  let title = fallback
  try {
    const reasoning = offReasoningWire(context, model)
    // v2.9.1 (request-lifecycle) — توليد العنوان طلب خلفي غير مرئي؛ يُمنح
    // صبرًا خاصًا (إعادات 4s/8s على 429/5xx العابرة) بدل أن يضيع بصمت
    // عند ذروة ازدحام القناة مباشرة بعد اكتمال الرد الرئيسي.
    const result = await completeTextPatient(
      context,
      {
        model,
        messages: [
          { role: 'system', content: instruction },
          {
            role: 'user',
            content: `Opening message:\n${(question.content || '').slice(0, 400)}`,
          },
        ],
        // R7 — مهمة العنوان تحتاج ~40 توكن؛ 3000 كان إهداراً غير مبرر.
        max_tokens: 256,
        temperature: 0.7,
        ...(Object.keys(reasoning).length > 0 ? { reasoning } : {}),
      },
      parentSignal ?? currentBackgroundSignal()
    )
    const cleaned = result
      .trim()
      .replace(/^["'“”«»]+|["'“”«»]+$/g, '')
      .slice(0, 40)
    if (cleaned) {
      title = cleaned
    }
  } catch {
  }
  if (title) {
    updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
    persist(sessionId)
    if (useEngineSettings.getState().memoryEnabled && remoteAllowed('memory')) {
      const titled = getSession(sessionId)
      if (titled) {
        recordSessionRecap(titled)
      }
    }
  }
}

type RequestInjections = {
  prefix?: AssistantMessage
  /** Reasoning-anchored retry after a provider turn that ended with reasoning only. */
  reasoningContinuation?: { reasoning: string; instruction: string }
  searchContext?: string
  effort?: EffortLevel
  autonomyPrompt?: string
  memoryContext?: string
  projectRules?: string
  semanticContext?: string
  skillsContext?: string
  skillDirective?: string
  searchNotice?: string
  /** T2-#16 — توجيه نمط الرد الشخصي (concise/detailed/code)؛ null = متوازن بلا حقن */
  styleDirective?: string | null
  /** T2-#17 — هوية الجلسة لمفتاح خزن خلاصة auto-compact */
  sessionId?: string
  /** T2-#17 — إيقاف صريح لتوليد الخلاصة (جولات استئناف/إعادة توليد لا تُلخّص من جديد) */
  compactSummaryDisabled?: boolean
  /** Thinking is on for this turn (from the one reasoning plan) — reserves reasoning budget. */
  thinking?: boolean
  /** The single Reasoning Controller plan for this turn. */
  reasoning?: ReasoningPlan
  toolsReserveTokens?: number
  trailReserveTokens?: number
  contextWindowScale?: number
  capabilityNote?: string
}

const TASK_VERB_RE = new RegExp(
  [
    // English task/creation/analysis cues
    '\\b(write|build|creat|made|make|design|generat|draft|code|implement|refactor|debug|fix|analyz|analyse|summar|translat|explain|report|plan|essay|article|table|diagram|chart|logo|website|app|document|presentation|research|compare|review|convert|calculate|script|function|component|landing|dashboard|slide)\\w*',
    '(اكتب|صمم|حلل|تحليل|لخص|تلخيص|اشرح|أشرح|خطه|خطة|خطط|تقرير|جدول|موقع|برمج|أنشئ|انشئ|انشئي|اعمل|سوي|حل|الحل|شرح|ملخص|رسم|مخطط|عرض|ملف|كود|برنامج|تطبيق)',
    // Markup / code / link presence
    '(```|<\\/?[a-z][\\w-]*>|https?://|\\b(?:html|css|javascript|typescript|python|sql|svg|json|react|node)\\b)',
  ].join('|'),
  'i'
)

export const needsFullPrompt = (
  question: UserMessage,
  context: {
    hasHeavyInjections?: boolean
  }
): boolean => {
  if (context.hasHeavyInjections) {
    return true
  }
  if (question.files.length > 0) {
    return true
  }
  const content = question.content.trim()
  if (content.length === 0 || content.length > 200) {
    return true
  }
  return TASK_VERB_RE.test(content)
}

const replyTextOf = (reply: ReturnType<typeof getContextRounds>[number][1]): string =>
  (reply.blocks || [])
    .map((block) => (block.type === 'text' && !block.isTemplate ? block.text : ''))
    .join('\n')

/** الهضم المحلي للجولات المُقصّة — يغطّي أحدثها (الأقرب للنافذة الحيّة). */
const summarizeEarlierRounds = (
  rounds: ReturnType<typeof getContextRounds>
): string | undefined =>
  digestEarlierRounds(
    rounds.map(([user, reply]) => ({
      userText: user.content || '',
      replyText: replyTextOf(reply),
    }))
  )

const PINNED_CODE_MAX_CHARS = 6000

const extractPinnedCodeContext = (
  omittedRounds: ReturnType<typeof getContextRounds>
): string | undefined => {
  for (let index = omittedRounds.length - 1; index >= 0; index -= 1) {
    const [, reply] = omittedRounds[index] ?? []
    if (!reply) {
      continue
    }
    const replyText = (reply.blocks || [])
      .map((block) => (block.type === 'text' && !block.isTemplate ? block.text : ''))
      .join('\n')
    if (!replyText.includes('```')) {
      continue
    }
    const fenceRe = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g
    let match: RegExpExecArray | null
    let lastLang = ''
    let lastBody = ''
    while ((match = fenceRe.exec(replyText)) !== null) {
      const lang = (match[1] ?? '').trim()
      const body = match[2] ?? ''
      if (lang.toLowerCase() === 'mermaid' || !body.trim()) {
        continue
      }
      lastLang = lang
      lastBody = body
    }
    if (!lastBody.trim()) {
      continue
    }
    const truncated = lastBody.length > PINNED_CODE_MAX_CHARS
    const body = truncated
      ? `…${lastBody.slice(-PINNED_CODE_MAX_CHARS)}`
      : lastBody
    return [
      '[Pinned code context — current working version]: the most recent code produced earlier in this conversation (its original message was trimmed from history). Treat it as the live state of the work: continue from it, never restart it from scratch, and keep its language and file intent unless the user asks otherwise.',
      '```' + lastLang,
      body,
      '```',
      truncated ? '(code shown from the tail — earlier lines were trimmed for context budget)' : '',
    ]
      .filter(Boolean)
      .join('\n')
  }
  return undefined
}

const CONSTRAINT_HINT_RE =
  /\b(?:always|never|must|prefer|only|don'?t|do\s+not|avoid|keep\s+it|respond\s+in|write\s+in|use|using|without|budget|limit|deadline|language|dialect|tone)\b|لا\s+ت|دائماً|دايم|يفضل|أفضل|تجنب|فقط|بدون|بالعربي|بالانجليزي|باللهجة|باختصار|مهم\s+جداً|التزم|خليك|خلّيك/i

export const extractPinnedConstraints = (
  omittedRounds: ReturnType<typeof getContextRounds>
): string | undefined => {
  if (omittedRounds.length === 0) {
    return undefined
  }
  const picked: string[] = []
  const seen = new Set<string>()
  for (let index = omittedRounds.length - 1; index >= 0 && picked.length < 6; index -= 1) {
    const [user] = omittedRounds[index] ?? []
    const text = (user?.content ?? '').replace(/\s+/g, ' ').trim()
    if (!text || text.length < 8 || !CONSTRAINT_HINT_RE.test(text)) {
      continue
    }
    const line = text.length > 180 ? `${text.slice(0, 177)}…` : text
    if (!seen.has(line)) {
      seen.add(line)
      picked.unshift(`- ${line}`)
    }
  }
  if (picked.length === 0) {
    return undefined
  }
  return [
    '[Pinned user constraints & preferences from trimmed turns — keep respecting these without re-asking]:',
    ...picked,
  ].join('\n')
}

export const buildOpenAIRequest = async (
  model: string,
  history: Message[],
  question: UserMessage,
  injections: RequestInjections
) => {
  const modelInfo = getActiveModelInfo(model)
  const providerContextForVision = getProviderContext()
  const questionHasImages = question.files.some((file) => file.isImage)
  let visionEvidence = visionEvidenceOf(providerContextForVision, modelInfo ?? { id: model })
  // R5-TTFT — فحص الرؤية يُطلَق فوراً ولا يُنتظر هنا: يعمل بالتوازي مع
  // تخطيط السياق وطلب الخلاصة، فزمن الشبكة الخاص به يختفي داخل الزمن
  // الأكبر بدل أن يُضاف تسلسلياً إلى زمن أول كلمة.
  const visionProbe =
    !visionEvidence.active &&
    questionHasImages &&
    (visionEvidence.source === 'none' || visionEvidence.status === 'unknown')
      ? probeModelVision(providerContextForVision, model)
      : null
  const contextLength = Math.floor(
    (modelInfo?.contextLength && modelInfo.contextLength > 0
      ? modelInfo.contextLength
      : UNKNOWN_CONTEXT_WINDOW_TOKENS) *
      Math.max(0.05, Math.min(1, injections.contextWindowScale ?? 1))
  )
  const lean = !needsFullPrompt(question, {
    hasHeavyInjections: Boolean(
      injections.autonomyPrompt ||
        injections.searchContext ||
        injections.projectRules ||
        injections.semanticContext ||
        injections.skillsContext ||
        (injections.toolsReserveTokens ?? 0) > 0
    ),
  })
  const LEAN_HISTORY_MESSAGES = 24
  const windowHistoryCap = Math.max(16, Math.min(200, Math.floor(contextLength / 1800)))
  const historyCap = lean ? LEAN_HISTORY_MESSAGES : windowHistoryCap
  const leanHistory = history.length > historyCap ? history.slice(-historyCap) : history
  const turnProfile = analyzeTurnIntent(question.content)
  const responseShape = turnProfile.shape
  const responseIntent = turnProfile.intent
  const slides = SLIDE_INTENT_RE.test(question.content)
  const contextReserve =
    [
      injections.memoryContext,
      injections.autonomyPrompt,
      injections.searchContext,
      injections.skillsContext,
      injections.skillDirective,
      injections.searchNotice,
      injections.capabilityNote,
    ].reduce((sum, part) => sum + (part ? estimateTextTokens(part) : 0), 0) +
    (injections.toolsReserveTokens ?? 0) +
    (injections.trailReserveTokens ?? 0)
  // R5-TTFT — تخطيط الجولات ببادئة تقديرية (فارق توكنات الرؤية الضئيل لا
  // يغيّر قرار الاحتفاظ/الحذف) حتى يستمر العمل بينما فحص الرؤية جارٍ.
  const initialVision = visionEvidence.active
  const promptFor = (visionActive: boolean): string =>
    getSystemPrompt({
      lean,
      responseShape,
      responseIntent,
      slides,
      askRequested: turnProfile.askRequested === true,
      model: {
        id: model,
        contextTokens: contextLength,
        maxOutputTokens: modelInfo?.maxOutputTokens ?? null,
        vision: visionActive,
        visionSource: visionEvidence.source,
      },
      injectedContextTokens: contextReserve,
      omitRuntimeToolBelt: Boolean(injections.capabilityNote),
    })
  let systemPrompt = promptFor(initialVision)
  const provisionalPromptTokens = estimateTextTokens(systemPrompt)
  // Rounds are extracted once: the plan, the compaction digest and the omitted
  // list all read the same array instead of walking the history again.
  const allRounds = getContextRounds(leanHistory)
  // v2.9.1 (R3-context) — خطة السياق تُحسب مرة واحدة لكل طلب، وتُستخدم
  // لاختيار الجولات ولتحميل المرفقات وللبناء النهائي معاً. كان البناء النهائي
  // (toOpenAIMessages) يعيد الحساب من الصفر بتقدير مختلف قليلاً، فكان ممكناً
  // أن تختار الطبقتان مجموعتين مختلفتين.
  const contextPlan = planContextRounds(leanHistory, question, contextLength, {
    reserveTokens: contextReserve,
    systemPromptTokens: provisionalPromptTokens,
    rounds: allRounds,
  })
  const keptRounds = contextPlan.rounds.map(
    ({ user, reply }) => [user, reply] as [UserMessage, AssistantMessage]
  )
  // المُقصّ = كل جولة ليست في الخطة (لا «أول N») — المخطط قد يُبقي الجولة
  // الافتتاحية مع نافذة حديثة، فحساب «أول N» كان يعدّ جولات مُرسلة ضمن
  // المُقصّة فيتكرر ذكرها في الهضم.
  const keptUserIds = new Set(keptRounds.map(([user]) => user.id))
  const budgetOmittedRounds = allRounds.filter(([user]) => !keptUserIds.has(user.id))
  const capOmittedRounds = getContextRounds(history.slice(0, Math.max(0, history.length - leanHistory.length)))
  const omittedRounds = [...capOmittedRounds, ...budgetOmittedRounds]
  // R5-TTFT — طلب الخلاصة يُطلَق الآن (خلفية) قبل انتظار فحص الرؤية: أثقل
  // عمليتين على المسار الحرج (شبكة الفحص + توليد الخلاصة) تعملان معاً.
  const compactReasoning = offReasoningWire(providerContextForVision, model)
  const summaryTicket =
    omittedRounds.length > 0 &&
    useEngineSettings.getState().autoCompact &&
    remoteAllowed('auto_compact') &&
    !injections.compactSummaryDisabled
      ? ensureAutoCompactSummary(
          injections.sessionId ?? '',
          omittedRounds,
          (context, request, signal) =>
            completeTextPatient(
              context,
              {
                ...request,
                ...(Object.keys(compactReasoning).length > 0 ? { reasoning: compactReasoning } : {}),
              },
              signal ?? currentBackgroundSignal()
            ),
          providerContextForVision,
          model,
          undefined,
          // TTFT — المسار الحي لا ينتظر توليد الخلاصة إطلاقاً: يبدأ التوليد
          // في الخلفية ويُخزَّن للدور القادم، ويُستخدم الهضم المحلي الآن.
          { maxWaitMs: 0 }
        )
      : null
  if (visionProbe) {
    const probeVerdict = await visionProbe
    if (probeVerdict === 'supported') {
      visionEvidence = { active: true, source: 'server-receipt', status: 'supported' }
    } else if (probeVerdict === 'unsupported') {
      visionEvidence = { active: false, source: 'server-receipt', status: 'unsupported' }
    }
  }
  const vision = visionEvidence.active
  const visionUnsupportedByEvidence =
    !vision && visionEvidence.source === 'server-receipt'
  // Reuse the already-composed prompt unless the vision probe changed the
  // verified facts; composing the full instruction layer twice was wasted work
  // on every turn before fetch().
  if (vision !== initialVision) {
    systemPrompt = promptFor(vision)
  }
  /* T2-#17 — Auto-compact: عند قصّ جولات فعلي، تُولَّد (مرة واحدة، مخزّنة)
     خلاصة حقيقية عبر النموذج وتحلّ محل هضم أول-72-حرفاً. الفشل أو الإيقاف
     يعودان بالهضم المحلي الحالي — لا نقطة فشل جديدة في الإرسال. */
  const summary = summaryTicket ? await summaryTicket : null
  const earlierContext = summary
    ? autoCompactContext(summary)
    : summarizeEarlierRounds(omittedRounds)
  const pinnedConstraints = extractPinnedConstraints(omittedRounds)
  const pinnedCodeContext = extractPinnedCodeContext(omittedRounds)
  const scopedFiles = [...question.files, ...keptRounds.flatMap(([user]) => user.files)]
  // R5-TTFT — الصور والنصوص تُحمَّل معاً بالتوازي (كانتا تسلسليتين)،
  // فتُختصر المدة إلى أقصى قراءة واحدة بدل مجموع القراءات.
  const [images, texts] = await Promise.all([
    vision ? loadImageDataUrls(question.files) : Promise.resolve(new Map<string, string>()),
    loadTextAttachments(scopedFiles, undefined, textAttachmentLimitsFor(contextLength)),
  ])
  const questionImages = question.files.filter((file) => file.isImage)
  const visionHonestyNotice =
    !vision && questionImages.length > 0
      ? [
          visionUnsupportedByEvidence
            ? `SYSTEM NOTICE (image attachment): the user attached ${questionImages.length} image(s) in this turn (${questionImages.map((file) => file.name).slice(0, 3).join(', ')}), but the active model "${model}" does not support image input (verified against the provider), so the image(s) were NOT sent to the model — the model cannot see them at all.`
            : `SYSTEM NOTICE (image attachment): the user attached ${questionImages.length} image(s) in this turn (${questionImages.map((file) => file.name).slice(0, 3).join(', ')}), but image support for the active model "${model}" could not be verified with the provider, so the image(s) were NOT sent to the model — the model cannot see them at all.`,
          'In your reply: (1) tell the user clearly, in their language and in the first lines, that the image(s) could not be viewed because the current model has no (verified) vision; (2) never describe, guess or invent the image content; (3) offer the real alternatives: paste the relevant content as text/code, or pick a vision-capable model in Settings → Providers (a model whose capabilities include image input); (4) if the message text alone is answerable, answer it normally.',
        ].join('\n')
      : undefined
  const messages = toOpenAIMessages(
    systemPrompt,
    leanHistory,
    question,
    images,
    injections.prefix,
    contextLength,
    texts,
    contextReserve,
    contextPlan,
    undefined,
    injections.reasoningContinuation
  )
  const turnContextParts = [
    earlierContext,
    pinnedConstraints,
    pinnedCodeContext,
    /* T2-#16 — نمط الرد الشخصي قبل السياقات الطارئة: توجيه واحد قصير
       يعبر كل الأدوار، ولا يُحقن إطلاقاً في الوضع المتوازن الافتراضي */
    injections.styleDirective ?? null,
    injections.memoryContext,
    injections.skillsContext,
    injections.skillDirective,
    injections.searchContext,
    injections.autonomyPrompt,
    visionHonestyNotice,
    injections.searchNotice,
    ...(injections.capabilityNote ? [injections.capabilityNote] : []),
  ].filter((part): part is string => Boolean(part))
  // Keep messages[0] byte-identical for prompt prefix caching, and consolidate
  // all dynamic per-turn context into a single structured <turn_context> system
  // message for strict compatibility across OpenAI/DeepSeek/Qwen/Anthropic/Gemini.
  const assembled =
    turnContextParts.length > 0
      ? [
          messages[0]!,
          { role: 'system' as const, content: `<turn_context>\n${turnContextParts.join('\n\n')}\n</turn_context>` },
          ...messages.slice(1),
        ]
      : messages
  /* One reasoning plan owns whether thinking is on for this turn. The wire
     fields are produced by the provider adapter from this plan (engineStream),
     never by ad-hoc boolean flags here. */
  const plan =
    injections.reasoning ??
    planReasoning({
      requested: injections.thinking === true,
      effort: injections.effort,
      providerId: providerContextForVision.id,
      providerKind: providerContextForVision.kind,
      baseUrl: providerContextForVision.baseUrl,
      model: {
        id: model,
        contextLength: modelInfo?.contextLength ?? null,
        maxOutputTokens: modelInfo?.maxOutputTokens ?? null,
      },
    })
  const thinkingOn = plan.budgetReserve
  /* R7 — لا سقف عالمي. الجذر القديم: Math.max(4096, min(…)) كان يرفع السقف
     فوق حد النموذج المعلن كلما كان الحد أقل من 4096 (نموذج بحد 2048 كان
     يستلم 4096 ⇒ رفض 400 ⇒ دورة «Recovering from an error» من أول رسالة).
     الآن: القدرات الحقيقية + الميزانية التكيفية، والاسم الصحيح للمعامل. */
  const capabilities = resolveModelCapabilities({
    providerId: providerContextForVision.id,
    providerKind: providerContextForVision.kind,
    model: {
      id: model,
      contextLength: modelInfo?.contextLength ?? null,
      maxOutputTokens: modelInfo?.maxOutputTokens ?? null,
    },
    supportsReasoning: plan.supported,
  })
  const outputBudget = calculateOutputBudget({
    capabilities,
    inputTokens: estimateMessagesTokens(assembled) + (injections.toolsReserveTokens ?? 0),
    thinkingEnabled: thinkingOn,
  })
  // v2.5 — لا تُرسل «none» أبداً: غياب الحقل = بلا طلب تفكير، وهو الشكل
  // الوحيد الذي يقبله كل مزوّد.
  return {
    model,
    messages: assembled,
    ...buildTokenParameters({
      capabilities,
      budget: outputBudget,
    }),
  } as OpenAIChatRequest
}

export type ModelOutputBudgetArgs = {
  provider: { id: string; kind: string }
  modelId: string
  modelInfo: { id: string; contextLength?: number | null; maxOutputTokens?: number | null } | null
  thinkingEnabled: boolean
  effort?: string | null
  requestedMaxOutputTokens?: number | null
}

/**
 * R7 — يعيد حساب سقف المخرجات لطلب جاهز، بنموذج قد يكون بديلاً (fallback)
 * أو مختلفاً عن نموذج بناء الطلب. كل أسماء السقف القديمة تُحذف أولاً حتى لا
 * يبقى معامل من نموذج آخر.
 */
export const applyModelOutputBudget = (
  request: OpenAIChatRequest,
  args: ModelOutputBudgetArgs
): OpenAIChatRequest => {
  const capabilities = resolveModelCapabilities({
    providerId: args.provider.id,
    providerKind: args.provider.kind,
    model: {
      id: args.modelId,
      contextLength: args.modelInfo?.contextLength ?? null,
      maxOutputTokens: args.modelInfo?.maxOutputTokens ?? null,
    },
    supportsReasoning: args.thinkingEnabled,
  })
  const tools = Array.isArray(request.tools) ? request.tools : []
  const budget = calculateOutputBudget({
    capabilities,
    inputTokens:
      estimateMessagesTokens(request.messages) + estimateToolSpecsTokens(tools),
    thinkingEnabled: args.thinkingEnabled,
    requestedMaxOutputTokens: args.requestedMaxOutputTokens ?? null,
  })
  const base = stripTokenParameters({ ...request, model: args.modelId })
  return {
    ...base,
    ...buildTokenParameters({ capabilities, budget }),
  } as OpenAIChatRequest
}

export const isEffortRejected = (
  error: unknown,
  sent?: { wire?: Record<string, unknown>; effort?: string }
): boolean => {
  // v2.2.0-update (R1) — 422 أيضاً: intern-s2 على discovery-api يرفض القيمة
  // غير المدعومة بحالة 422 بنفس نص الرسالة تماماً («unknown variant `none`…»)،
  // والقصر على 400 كان يمرّر الخطأ خاماً إلى المستخدم بلا أي استشفاء.
  if (!(error instanceof ApiError) || (error.status !== 400 && error.status !== 422)) {
    return false
  }
  // When the caller tells us which reasoning fields were actually sent, only
  // a rejection that names one of them (or a value/generic parameter error on
  // a request that carried reasoning fields) counts. An unrelated 400 must
  // never strip the off switch and silently turn thinking back on.
  if (sent) {
    return isReasoningRejection(error.message, sent)
  }
  const decision = classifyCompatibilityError({ status: error.status, message: error.message, param: 'reasoning_effort' })
  const regexHit = /reasoning[_ ]?effort|enable_thinking|output_config|(?:^|[^a-z])thinking(?:[^a-z]|$)|unknown\s+(?:argument|parameter|field|variant)|unexpected\s+argument|unsupported\s+(?:parameter|value|chat\s+parameter)/i.test(
    error.message
  )
  return regexHit || (decision.isCompatibilityError && (decision.param === 'reasoning_effort' || decision.param === null))
}

export const isMaxTokensRejected = (error: unknown): boolean => {
  // v2.2.0-update (R1) — 422 أيضاً لاتساق سياسة التوافق مع مزودات Strict-JSON.
  if (!(error instanceof ApiError) || (error.status !== 400 && error.status !== 422)) {
    return false
  }
  const decision = classifyCompatibilityError({ status: error.status, message: error.message, param: 'max_tokens' })
  const regexHit = /max[_ ]?tokens|unknown\s+(?:argument|parameter|field)|unexpected\s+argument|unsupported\s+(?:parameter|value)/i.test(
    error.message
  )
  return regexHit || (decision.isCompatibilityError && (decision.param === 'max_tokens' || decision.param === null))
}

const CODE_FENCE_RE = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g

export const hasUndeliveredCodeBlock = (text: string): boolean => {
  if (!text.includes('```')) {
    return false
  }
  CODE_FENCE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = CODE_FENCE_RE.exec(text)) !== null) {
    if (
      (match[1] ?? '').trim().toLowerCase() !== 'mermaid' &&
      (match[2] ?? '').trim()
    ) {
      return true
    }
  }
  return false
}

export const stripDuplicateDeliveries = (text: string, deliveredBodies: Set<string>): string => {
  if (deliveredBodies.size === 0 || !text.includes('```')) {
    return text
  }
  return text
    .replace(CODE_FENCE_RE, (whole, _info: string, body: string) => {
      const normalized = (body ?? '').replace(/\s+/g, ' ').trim()
      return normalized && deliveredBodies.has(normalized) ? '' : whole
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

export const prepareFiles = async (
  sessionId: string,
  request: Request
) => {
  request = refreshRequest(sessionId, request)
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
  }
}

const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

export const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

export const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      Math.min(FILE_RETRY_BASE_DELAY * 2 ** Math.min(attempt, 5), FILE_RETRY_WINDOW_MS)
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })
export const mapErrorToReason = (error: AssistantMessage['error']): ToolRunReason => {
  if (!error) {
    return 'interrupted'
  }
  switch (error.kind) {
    case 'network':
      return 'network_error'
    case 'interrupted':
      return 'interrupted'
    case 'upload':
      return 'resource_exhausted'
    default:
      return error.status === 429 ? 'resource_exhausted' : 'provider_error'
  }
}

export const collectProjectFiles = (sessionId: string): { name: string; content: string }[] => {
  const session = getSession(sessionId)
  if (!session) {
    return []
  }
  const markdown = getVisibleMessages(session)
    .filter((message) => message.role === 'assistant')
    .flatMap((message) => (message.role === 'assistant' ? message.blocks : []))
    .filter((block) => block.type === 'text' && block.isDelivery === true)
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n\n')
  return extractDeliveryFiles(markdown).map((file) => ({
    name: file.name,
    content: file.code,
  }))
}
