import { create } from 'zustand'
import { repairModelJson } from '../tools/jsonRepair.js'

export type InteractiveKind =
  | 'choice'
  | 'comparison'
  | 'feature'
  | 'design'
  | 'technical'
  | 'format'
  | 'model'
  | 'permission'
  | 'plan'
  | 'preview'
  | 'clarify'

export const INTERACTIVE_FENCE = 'gemo-interactive'

export type InteractiveOption = {
  id: string
  title: string
  description?: string
  icon?: string
  recommended?: boolean
}

/**
 * v2.4 — عقد الاستبيان الجديد من الجذور (أمر «Question ui لي يطلعه الموديل
 * رح نزيلها من جذور نضام و تصميم و نعيده مره اخره بي دقه و ادق و نجيب نفس
 * نضامها عملها من minimax docs ai» + تصميم BoardUI Questionnaire):
 *
 * بطاقة واحدة في خيط الشات، سؤال واحد لكل خطوة، السؤال أعلى البطاقة،
 * والأجوبة صفوف محدّدة يقودها مفتاح رقم أو مربع اختيار، مع صف «أخرى»
 * نصي حر اختياري، وتذييل فيه حبّة لكل خطوة بجوار السابق/التالي.
 */
export type QuestionnaireStep = {
  id: string
  question: string
  select: 'single' | 'multiple'
  options: InteractiveOption[]
  /** صف «أخرى» النصي الحرة أسفل الخيارات */
  other: boolean
  /** سؤال مفتوح بلا خيارات (صف إدخال نص واحد) — صيغة الأسئلة القديمة */
  freeText: boolean
}

export type InteractiveSpec = {
  kind: InteractiveKind
  question: string
  description?: string
  options: InteractiveOption[]
  /** الصيغة القديمة: أسئلة حرة متتالية */
  questions?: string[]
  /** الصيغة الجديدة: خطوات استبيان كاملة (v2.4 — BoardUI/MiniMax ask_user) */
  steps?: QuestionnaireStep[]
  multi?: boolean
  allowCustom?: boolean
  skippable?: boolean
  actionLabel?: string
}

export const isQuestionnaireSpec = (spec: InteractiveSpec): boolean => {
  if (Array.isArray(spec.steps) && spec.steps.length > 0) {
    return true
  }
  return Array.isArray(spec.questions) && spec.questions.length > 0
}

/** الخطوات الفعلية للعرض — الصيغة الجديدة أولاً ثم القديمة (أسئلة حرة) */
export const questionnaireStepsOf = (spec: InteractiveSpec): QuestionnaireStep[] => {
  if (spec.steps && spec.steps.length > 0) {
    return spec.steps
  }
  const questions = spec.questions ?? []
  return questions.map((question, index) => ({
    id: `q-${index + 1}`,
    question,
    select: 'single' as const,
    options: [],
    other: false,
    freeText: true,
  }))
}

const KINDS: readonly InteractiveKind[] = [
  'choice', 'comparison', 'feature', 'design', 'technical', 'format', 'model', 'permission', 'plan', 'preview', 'clarify',
]

const MAX_OPTIONS = 4
const MAX_TEXT = 240
const MAX_QUESTIONS = 4
const MAX_STEPS = 4

const asText = (value: unknown, max = MAX_TEXT): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

const parseOption = (value: unknown, index: number): InteractiveOption | null => {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  const title = asText(record.title ?? record.label ?? record.value, 120)
  if (!title) {
    return null
  }
  const rawId = asText(record.id ?? record.value, 40)
  const option: InteractiveOption = {
    id: rawId || title.toLowerCase().replace(/\s+/g, '-').slice(0, 40) || `option-${index + 1}`,
    title,
    ...(asText(record.description, 200) ? { description: asText(record.description, 200) } : {}),
    ...(asText(record.icon, 4) ? { icon: asText(record.icon, 4) } : {}),
    ...(record.recommended === true ? { recommended: true } : {}),
  }
  return option
}

/** v2.4 — تحليل خطوة استبيان واحدة بعقد BoardUI:
 *  question (السؤال) + select: 'single' | 'multiple' + options [{label, description}]
 *  + other: true لصف «أخرى» النصي. */
const parseStep = (value: unknown, index: number): QuestionnaireStep | null => {
  if (typeof value === 'string') {
    const question = asText(value, 200)
    if (!question) {
      return null
    }
    return { id: `q-${index + 1}`, question, select: 'single', options: [], other: false, freeText: true }
  }
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  const question = asText(record.question ?? record.prompt ?? record.title, 200)
  if (!question) {
    return null
  }
  const rawId = asText(record.id, 40)
  const select: 'single' | 'multiple' = record.select === 'multiple' || record.multi === true ? 'multiple' : 'single'
  const seen = new Set<string>()
  const options: InteractiveOption[] = []
  for (const item of (Array.isArray(record.options) ? record.options : []).slice(0, MAX_OPTIONS)) {
    const option = parseOption(item, options.length)
    if (!option || seen.has(option.id)) {
      continue
    }
    seen.add(option.id)
    options.push(option)
  }
  const freeText = options.length === 0
  return {
    id: rawId || `q-${index + 1}`,
    question,
    select,
    options,
    other: freeText ? false : record.other === true,
    freeText,
  }
}

export const parseInteractiveSpec = (raw: string): InteractiveSpec | null => {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    const repaired = repairModelJson(raw)
    if (repaired === undefined) {
      return null
    }
    value = repaired
  }
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  let kind = KINDS.find((item) => item === record.kind)
  if (!kind) {
    const hasSteps = Array.isArray(record.steps) && record.steps.length > 0
    const hasQuestions = Array.isArray(record.questions) && record.questions.length > 0
    if (hasSteps || hasQuestions) {
      kind = 'clarify'
    } else if (record.multi === true) {
      kind = 'feature'
    } else if (Array.isArray(record.options)) {
      kind = 'choice'
    } else {
      return null
    }
  }
  const steps: QuestionnaireStep[] = []
  const seenStepIds = new Set<string>()
  for (const item of (Array.isArray(record.steps) ? record.steps : []).slice(0, MAX_STEPS)) {
    const step = parseStep(item, steps.length)
    if (step && !seenStepIds.has(step.id)) {
      seenStepIds.add(step.id)
      steps.push(step)
    }
  }
  const questions = Array.isArray(record.questions)
    ? record.questions
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, 200))
        .filter((item) => item.length > 0)
        .slice(0, MAX_QUESTIONS)
    : []
  /* v2.19 — the headline may be omitted when a step or a free-text question
     already carries the question; fall back to the first one instead of
     dropping the whole card. */
  const question = asText(record.question, 200) || steps[0]?.question || questions[0] || ''
  if (!question) {
    return null
  }
  const questionnaire = steps.length >= 1 || questions.length >= 2
  if (!questionnaire && !Array.isArray(record.options)) {
    return null
  }
  const seen = new Set<string>()
  const options: InteractiveOption[] = []
  let recommendedSeen = false
  const rawOptions = Array.isArray(record.options) ? record.options : []
  for (const item of rawOptions.slice(0, MAX_OPTIONS)) {
    const option = parseOption(item, options.length)
    if (!option || seen.has(option.id)) {
      continue
    }
    seen.add(option.id)
    if (option.recommended && recommendedSeen) {
      delete option.recommended
    }
    if (option.recommended) {
      recommendedSeen = true
    }
    options.push(option)
  }
  /* An open-ended clarify card may legitimately carry no options (only the
     free-text row): the model emits {kind:"clarify", options:[], allowCustom:true}.
     Rejecting it left the raw JSON visible as a code block in the answer. */
  const openClarify = kind === 'clarify' && options.length < 2 && record.allowCustom !== false
  if (!questionnaire && options.length < 2 && !openClarify) {
    return null
  }
  const sensitive = kind === 'permission' || kind === 'plan'
  const multi = sensitive ? false : record.multi === true || (kind === 'feature' && record.multi !== false)
  return {
    kind,
    question,
    ...(asText(record.description, 300) ? { description: asText(record.description, 300) } : {}),
    options: questionnaire ? [] : options,
    ...(questionnaire && questions.length >= 2 ? { questions } : {}),
    ...(questionnaire && steps.length > 0 ? { steps } : {}),
    multi,
    allowCustom: sensitive ? false : record.allowCustom !== false || record.other === true,
    skippable: sensitive ? false : record.skippable === true,
    ...(asText(record.actionLabel, 24) ? { actionLabel: asText(record.actionLabel, 24) } : {}),
  }
}

export type InteractiveCardState = {
  selected: string[]
  custom: string
  answers: string[]
  /** v2.4 — حالة كل خطوة استبيان: الخيارات المختارة + نص «أخرى» */
  stepStates: Record<string, { selected: string[]; custom: string }>
  done: boolean
}

type InteractiveStateStore = {
  cards: Record<string, InteractiveCardState>
}

const INTERACTIVE_STATE_KEY = 'chat-demo:interactive-state'

const readPersisted = (): Record<string, InteractiveCardState> => {
  try {
    const raw = localStorage.getItem(INTERACTIVE_STATE_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as Record<string, InteractiveCardState>
    if (typeof value !== 'object' || value === null) {
      return {}
    }
    const clean: Record<string, InteractiveCardState> = {}
    for (const [id, state] of Object.entries(value)) {
      if (
        typeof state === 'object' &&
        state !== null &&
        Array.isArray(state.selected) &&
        state.selected.every((item): item is string => typeof item === 'string')
      ) {
        const stepStates: Record<string, { selected: string[]; custom: string }> = {}
        if (state.stepStates && typeof state.stepStates === 'object') {
          for (const [stepId, stepState] of Object.entries(state.stepStates)) {
            if (
              stepState &&
              typeof stepState === 'object' &&
              Array.isArray(stepState.selected) &&
              stepState.selected.every((item): item is string => typeof item === 'string') &&
              typeof stepState.custom === 'string'
            ) {
              stepStates[stepId] = { selected: stepState.selected, custom: stepState.custom.slice(0, 600) }
            }
          }
        }
        clean[id] = {
          selected: state.selected,
          custom: typeof state.custom === 'string' ? state.custom : '',
          answers: Array.isArray(state.answers)
            ? (state.answers as unknown[]).filter((item): item is string => typeof item === 'string')
            : [],
          stepStates,
          done: state.done === true,
        }
      }
    }
    return clean
  } catch {
    return {}
  }
}

export const useInteractiveState = create<InteractiveStateStore>(() => ({
  cards: readPersisted(),
}))

const persist = (cards: Record<string, InteractiveCardState>) => {
  try {
    localStorage.setItem(INTERACTIVE_STATE_KEY, JSON.stringify(cards))
  } catch {
  }
}

const MAX_PERSISTED_CARDS = 200
let persistScheduled = false
const schedulePersist = (cards: Record<string, InteractiveCardState>) => {
  if (persistScheduled) {
    return
  }
  persistScheduled = true
  queueMicrotask(() => {
    persistScheduled = false
    const entries = Object.entries(cards)
    if (entries.length <= MAX_PERSISTED_CARDS) {
      persist(cards)
      return
    }
    const pruned: Record<string, InteractiveCardState> = {}
    for (const [key, state] of entries.slice(-MAX_PERSISTED_CARDS)) {
      pruned[key] = state
    }
    useInteractiveState.setState({ cards: pruned })
    persist(pruned)
  })
}

const updateCard = (key: string, update: (state: InteractiveCardState) => InteractiveCardState) => {
  useInteractiveState.setState((store) => {
    const current = store.cards[key] ?? { selected: [], custom: '', answers: [], stepStates: {}, done: false }
    const rest = { ...store.cards }
    delete rest[key]
    const next = { ...rest, [key]: update(current) }
    schedulePersist(next)
    return { cards: next }
  })
}

export const setCardSelection = (key: string, selected: string[]) =>
  updateCard(key, (state) => ({ ...state, selected, done: false }))

export const setCardCustomText = (key: string, custom: string) =>
  updateCard(key, (state) => ({ ...state, custom: custom.slice(0, 600), done: false }))

export const setCardAnswers = (key: string, answers: string[]) =>
  updateCard(key, (state) => ({
    ...state,
    answers: answers.map((answer) => answer.slice(0, 600)),
    done: false,
  }))

/** v2.4 — تحديث حالة خطوة استبيان واحدة (خيارات مختارة + نص «أخرى») */
export const setStepState = (key: string, stepId: string, selected: string[], custom: string) =>
  updateCard(key, (state) => ({
    ...state,
    stepStates: { ...state.stepStates, [stepId]: { selected, custom: custom.slice(0, 600) } },
    done: false,
  }))

/** v2.22 — حالات الخطوات تبقى بعد الإنجاز: لقطة الخروج في الحوض تعرض
 *  اختيارات المستخدم الأخيرة وهي تتلاشى، والجواب نفسه يسافر في رسالة
 *  المستخدم العادية. */
export const markCardDone = (key: string, selected: string[], custom: string, answers: string[] = []) =>
  updateCard(key, (state) => ({
    ...state,
    selected,
    custom: custom.slice(0, 600),
    answers,
    done: true,
  }))

export const getCardState = (key: string): InteractiveCardState =>
  useInteractiveState.getState().cards[key] ?? { selected: [], custom: '', answers: [], stepStates: {}, done: false }

/* نفس لغات السياج التي يقبلها العارض المضمن (MarkdownAstRenderer) — كي لا
 * تختفي بطاقة كتبها النموذج بصيغة json/text/code عن الحوض. */
const INTERACTIVE_FALLBACK_LANGS = new Set(['json', 'text', 'txt', 'tool', ''])

const closeTrailingFence = (markdown: string): string => {
  if (!markdown.includes('```')) {
    return markdown
  }
  let open = false
  for (const line of markdown.split('\n')) {
    if (/^ {0,3}(`{3,}|~{3,})/.test(line)) {
      open = !open
    }
  }
  return open ? `${markdown.replace(/\s+$/, '')}\n\`\`\`` : markdown
}

/** v2.19 — بطاقات الأسئلة المكتملة في نص الإجابة، بترتيب ظهورها. تُقرأ من
 *  سياج gemo-interactive (أو سياج json/text الذي يحمل مخططاً صالحاً)؛
 *  السياج المفتوح في نهاية الرد يُغلق افتراضياً كي لا تختفي البطاقة. */
export const interactiveCardsOf = (markdown: string): InteractiveSpec[] => {
  const cards: InteractiveSpec[] = []
  const source = closeTrailingFence(markdown)
  const fence = /```([^\n`]*)\n([\s\S]*?)```/g
  let match: RegExpExecArray | null
  while ((match = fence.exec(source)) !== null) {
    const lang = ((match[1] ?? '').trim().toLowerCase().split(/\s+/)[0] ?? '')
    const interactiveLang = lang.replace(/_/g, '-').startsWith(INTERACTIVE_FENCE)
    if (!interactiveLang && !INTERACTIVE_FALLBACK_LANGS.has(lang)) {
      continue
    }
    const spec = parseInteractiveSpec(match[2] ?? '')
    if (spec) {
      cards.push(spec)
    }
  }
  return cards
}

export const forgetInteractiveCardsForMessages = (messageIds: string[]) => {
  if (messageIds.length === 0) {
    return
  }
  const doomed = new Set(messageIds)
  useInteractiveState.setState((store) => {
    const entries = Object.entries(store.cards).filter(([key]) => !doomed.has(key.split(':')[0] ?? ''))
    const next = Object.fromEntries(entries)
    if (entries.length === Object.keys(store.cards).length) {
      return store
    }
    persist(next)
    return { cards: next }
  })
}

/** v2.20 — جواب نظيف يقرأه الإنسان قبل النموذج: بلا رموز سهمية ولا
 *  علامات تنصيص، لأن نفس النص يظهر في فقاعة المستخدم. */
export const composeInteractiveReply = (
  spec: InteractiveSpec,
  selectedIds: string[],
  custom: string,
  skipped = false
): string => {
  const chosen = spec.options.filter((option) => selectedIds.includes(option.id))
  const lines: string[] = []
  if (skipped) {
    lines.push('Skipped')
  } else if (chosen.length > 0) {
    const titles = chosen.map((option) => option.title)
    lines.push(spec.multi ? titles.join(' · ') : titles[0] ?? '')
  } else if (custom.trim()) {
    return custom.trim()
  } else {
    lines.push('…')
  }
  if (custom.trim()) {
    lines.push(custom.trim())
  }
  return lines.join('\n')
}

/** صياغة جواب الاستبيان متعدد الخطوات: سطر لكل خطوة بالصياغة
 *  «n) السؤال — الجواب» حتى يقرأه النموذج مرتبطاً بسؤاله مباشرة. */
export const composeQuestionnaireReply = (
  stepAnswers: { question: string; chosen: string[]; custom: string }[],
  skipped = false
): string => {
  if (skipped) {
    return 'Skipped'
  }
  const lines = stepAnswers.map((step, index) => {
    const answer = [step.chosen.join(' · '), step.custom.trim()]
      .filter(Boolean)
      .join(' + ')
    return `${index + 1}) ${step.question.slice(0, 120)} — ${answer || '—'}`
  })
  return lines.join('\n')
}

/* ---------------------------------------------------------------------------
 * v3.10 — شبكة أمان الأسئلة النصية (أمر المالك: «اسئلة في عوض يطلع واجه ask
 * ui لا بل طلع في شات — أكبر مشكلة»). التوجيه في البرومبت يمنع النموذج من
 * سؤال المستخدم نصًا، وحين يخالفه رغم ذلك (نموذج أصغر أو لغة مختلطة) تلتقط
 * هذه الطبقة سؤال الاستيضاح النصي وتعرضه في بطاقة الحوض نفسها التي تعرض
 * سياج gemo-interactive — بلا تغيير في النص المخزَّن (النموذج يرى أسئلته
 * وأجوبة المستخدم كما هي) وبلا اختلاق: الأسئلة هي أسئلة النموذج نفسه.
 * ------------------------------------------------------------------------- */

/** سطر ينتهي بعلامة استفهام (مع زخرفة ماركدون مسموحة في الذيل). */
const QUESTION_TAIL_RE = /[؟?]\s*[)\]]?\**\s*[.،,]?\s*$/
/** سؤال مرقّم يبدأ مجموعة: «1.» / «**2)**» / «- 3.» */
const NUMBERED_LINE_RE = /^\s*(?:[-*•]\s*)?(?:\*\*)?\(?\d{1,2}[.)](?:\*\*)?\s+/
/** بادئات الزخرفة التي تُنزع قبل قراءة نص السؤال. */
const DECORATION_RE = /^\s*(?:[-*•]\s+|(?:\*\*)?\(?\d{1,2}[.)]\s+(?:\*\*)?|\*\*)/
/** إشارة الاستيضاح في المقدمة: النموذج يقول إنه يسأل قبل أن يسأل. */
const ASK_LEADIN_RE =
  /(خلني أسأل|أسألك|أسئلة سريعة|سؤال سريع|جاوبني|وضّح لي|وضح لي|قصدك بـ|وش تبي|وش تبغى|شلون تفضّل|شلون تفضل|أخبرني عن|صف لي|حدّد لي|حدد لي|let me ask|a few questions|quick questions|tell me (?:what|which|how)|what (?:exactly )?do you (?:mean|want|need|prefer)|which (?:one )?do you (?:prefer|want|need)|how (?:do|would|should) you (?:want|prefer|like)|help me understand|clarif)/i
/** بدائل داخل السؤال («جدول ولا مخطط؟») — إشارة قوية أنه استيضاح لا محتوى. */
const ALTERNATIVES_RE = /(\bأو\b|\bولا\b|\bأم\b|\bor\b|\bvs\.?\b| \/ )/i
/** رد الاستيضاع الخالص قصير بطبيعته؛ أطول من هذا فليس استيضاحًا. */
const PROSE_ASK_MAX_CHARS = 2400
const PROSE_ASK_MAX_LEADIN = 400

const stripDecoration = (line: string): string =>
  line.replace(DECORATION_RE, '').replace(/\s+$/g, '').replace(/^\*\*/, '').replace(/\*\*$/, '').trim()

const cleanQuestionText = (line: string): string =>
  stripDecoration(line)
    .replace(/[؟?]\s*[)\]]?\s*[.،,]?\s*$/, '')
    .trim()

export type ProseAsk = {
  spec: InteractiveSpec
  /** [start, end) داخل نص الماركدون الكامل — ما يُرفع من العرض إلى البطاقة. */
  range: [number, number]
}

/**
 * يكتشف رد «أسئلة استيضاح نصية» في نهاية الإجابة ويعيده كبطاقة، أو null.
 * العقد صارم كي لا يلمس محتوى ينتهي بالأسئلة بطبيعته (قوائم ألغاز، أسئلة
 * مقابلات، تمارين): لا سياج، رد قصير، كتلة أسئلة لاحقة (2–4 مجموعات)،
 * مقدمة قصيرة، وإشارة استيضاح صريحة في المقدمة أو بدائل داخل الأسئلة.
 */
export const proseAskOf = (markdown: string): ProseAsk | null => {
  if (!markdown || markdown.includes(INTERACTIVE_FENCE)) {
    return null
  }
  if (/```|~~~/.test(markdown)) {
    return null
  }
  const text = markdown.replace(/\s+$/, '')
  if (text.length === 0 || text.length > PROSE_ASK_MAX_CHARS) {
    return null
  }

  // مواضع الأسطر + جمع كتلة الأسئلة اللاحقة (يسمح بسطر فارغ واحد بين المجموعات).
  const lines: { start: number; text: string }[] = []
  let offset = 0
  for (const line of text.split('\n')) {
    lines.push({ start: offset, text: line })
    offset += line.length + 1
  }
  /* ذيل ختامي قصير بعد الأسئلة («جاوبني وأجهزه لك على طول!») — يُضمّن مع
   * الكتلة في العرض لأنه جزء من الطلب، لكنه ليس سؤالًا. */
  let cursor = lines.length - 1
  while (cursor >= 0 && lines[cursor].text.trim() === '') {
    cursor -= 1
  }
  const closerLines: string[] = []
  while (cursor >= 0 && closerLines.length < 2) {
    const raw = lines[cursor].text.trim()
    if (raw === '') {
      cursor -= 1
      continue
    }
    if (QUESTION_TAIL_RE.test(stripDecoration(raw))) {
      break
    }
    if (raw.length > 120) {
      return null
    }
    closerLines.unshift(raw)
    cursor -= 1
  }

  const block: { start: number; text: string }[] = []
  let index = cursor
  let skippedBlank = false
  while (index >= 0) {
    const line = lines[index]
    const raw = line.text.trim()
    if (raw === '') {
      if (block.length === 0) {
        break
      }
      if (skippedBlank) {
        break
      }
      skippedBlank = true
      index -= 1
      continue
    }
    if (!QUESTION_TAIL_RE.test(stripDecoration(raw))) {
      break
    }
    skippedBlank = false
    block.unshift(line)
    index -= 1
  }
  if (block.length < 2 || block.length > 12) {
    return null
  }

  // تجميع: الأسطر المرقّمة رؤوس مجموعات، وما بينها أسطر فرعية تنضم إليها.
  const numberedIndexes = block
    .map((line, position) => (NUMBERED_LINE_RE.test(line.text) ? position : -1))
    .filter((position) => position >= 0)
  const groups: string[][] = []
  if (numberedIndexes.length > 0) {
    for (let position = 0; position < block.length; position += 1) {
      if (NUMBERED_LINE_RE.test(block[position].text)) {
        groups.push([block[position].text])
      } else if (groups.length > 0) {
        groups[groups.length - 1].push(block[position].text)
      }
    }
  } else {
    for (const line of block) {
      groups.push([line.text])
    }
  }
  if (groups.length < 2 || groups.length > 4) {
    return null
  }
  const questions = groups.map((group) => {
    const head = cleanQuestionText(group[0] ?? '')
    const extras = group
      .slice(1)
      .map((line) => cleanQuestionText(line))
      .filter((part) => part.length > 0)
    return [head, ...extras].filter(Boolean).join(' / ').slice(0, 200)
  })
  if (questions.some((question) => question.length < 3)) {
    return null
  }

  const leadIn = text.slice(0, block[0].start).trim()
  if (leadIn.length > PROSE_ASK_MAX_LEADIN) {
    return null
  }
  const askSignal =
    ASK_LEADIN_RE.test(leadIn) ||
    closerLines.some((line) => ASK_LEADIN_RE.test(line)) ||
    questions.some((question) => ALTERNATIVES_RE.test(question))
  if (!askSignal) {
    return null
  }

  const headline =
    (leadIn ? leadIn.split('\n').map((line) => line.trim()).filter(Boolean).at(-1) : '') ||
    questions[0]
  const spec: InteractiveSpec = {
    kind: 'clarify',
    question: headline.replace(/[:：]\s*$/, '').slice(0, 200),
    options: [],
    questions,
    multi: false,
    allowCustom: true,
    skippable: true,
  }
  return { spec, range: [block[0].start, text.length] }
}

/** بطاقات الأسئلة المعلّقة لآخر رد: سياج النموذج أولًا، ثم شبكة أمان النص. */
export const pendingQuestionSpecsOf = (
  markdown: string,
  options?: { allowProse?: boolean }
): InteractiveSpec[] => {
  const cards = interactiveCardsOf(markdown)
  if (cards.length > 0 || options?.allowProse === false) {
    return cards
  }
  const prose = proseAskOf(markdown)
  return prose ? [prose.spec] : cards
}
