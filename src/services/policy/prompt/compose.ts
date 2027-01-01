/**
 * PROMPT COMPOSER — assembles the instruction layer from independent modules.
 *
 * Rules:
 *  - Static text never changes between turns; only the dynamic facts appended
 *    in the tail do (active model, tool belt, response intelligence, context budget).
 *  - The budget follows the active model's context window
 *    (promptBudgetForContext). The constant fallback is used only when the
 *    window is unknown — it is not a global per-model budget.
 *  - Essential modules are never dropped; optional modules are dropped from
 *    lowest value upward and the drop list is reported instead of silently
 *    truncating text.
 */
import { estimateTextTokens } from '../../tools/tokenEstimate.js'
import {
  ASK_POLICY,
  CALIBRATED_LANGUAGE,
  CONTEXT_POLICY,
  CONTINUITY_MEMORY,
  CORE_IDENTITY,
  DO_NOT_LIST,
  DOMAIN_CALIBRATION,
  EFFORT_CALIBRATION,
  FEW_SHOT_ANCHORS,
  INJECTION_DEFENSE,
  INTERACTIVE_CARDS,
  INTENT_UNDERSTANDING,
  KNOWLEDGE_BOUNDARY,
  LANGUAGE_POLICY,
  MODEL_CAPABILITIES,
  OPERATING_RULES,
  OUTPUT_FORMAT,
  PERSONALITY_AND_TONE,
  PROJECT_KNOWLEDGE,
  REASONING_DISCIPLINE,
  RESPONSE_INTENT_DIRECTIVES,
  RESPONSE_POLICY,
  RESPONSE_SHAPE_EN,
  SAFETY_POLICY,
  SELF_CORRECTION,
  SLIDE_DECK,
  TOOL_POLICY,
  TURN_ASK_CONTRACT_DIRECTIVE,
  VERIFY_BEFORE_SEND,
  WRITING_QUALITY,
  type ResponseIntent,
  type ResponseShape,
} from './modules.js'

export const DEFAULT_PROMPT_BUDGET_TOKENS = 4096
/* v3.5.0 — الجذر: الميزانية الدنيا كانت 2000 ونصّ التعليمات الكامل ~3500 توكن،
   فعلى أي نموذج 128k كانت الميزانية 2560 فتُحذف المهارات المفعّلة وتوجيه شكل
   الرد وحقائق النموذج (دعم الرؤية) قبل أمثلة عديمة الوزن. الأرضية الآن تغطّي
   النص الكامل مع هامش للتعليمات المخصّصة والمهارات، والحصة 3%. */
const MIN_PROMPT_BUDGET_TOKENS = 4096
const MAX_PROMPT_BUDGET_TOKENS = 16000
const PROMPT_CONTEXT_SHARE = 0.03
const BUDGET_STORAGE_KEY = 'gemo:prompt-budget-tokens'

export const promptBudgetForContext = (
  contextTokens: number | null | undefined
): number => {
  if (typeof contextTokens !== 'number' || !Number.isFinite(contextTokens) || contextTokens <= 0) {
    return DEFAULT_PROMPT_BUDGET_TOKENS
  }
  return Math.min(
    MAX_PROMPT_BUDGET_TOKENS,
    Math.max(MIN_PROMPT_BUDGET_TOKENS, Math.floor(contextTokens * PROMPT_CONTEXT_SHARE))
  )
}

export const getPromptBudgetTokens = (): number => {
  try {
    const raw = globalThis.localStorage?.getItem(BUDGET_STORAGE_KEY)
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN
    if (Number.isFinite(parsed)) {
      return Math.min(MAX_PROMPT_BUDGET_TOKENS, Math.max(MIN_PROMPT_BUDGET_TOKENS, parsed))
    }
  } catch {
  }
  return DEFAULT_PROMPT_BUDGET_TOKENS
}

export const setPromptBudgetTokens = (tokens: number | null): number => {
  try {
    if (tokens === null || !Number.isFinite(tokens)) {
      globalThis.localStorage?.removeItem(BUDGET_STORAGE_KEY)
      return DEFAULT_PROMPT_BUDGET_TOKENS
    }
    const next = Math.min(MAX_PROMPT_BUDGET_TOKENS, Math.max(MIN_PROMPT_BUDGET_TOKENS, Math.round(tokens)))
    globalThis.localStorage?.setItem(BUDGET_STORAGE_KEY, String(next))
    return next
  } catch {
    return DEFAULT_PROMPT_BUDGET_TOKENS
  }
}

export type ModelPromptFacts = {
  id: string
  label?: string
  contextTokens?: number | null
  maxOutputTokens?: number | null
  vision?: boolean
  visionSource?: string
}

export type ComposeOptions = {
  lean?: boolean
  responseShape?: ResponseShape
  responseIntent?: ResponseIntent
  /** user custom instructions (already rendered) */
  customInstructions?: string | null
  /** authoritative account facts, independent of custom-instructions opt-in */
  userContext?: string | null
  /** enabled skills block (already rendered) */
  skills?: string | null
  slides?: boolean
  /** true when the user explicitly invited clarifying questions this turn */
  askRequested?: boolean
  model?: ModelPromptFacts | null
  /** authoritative tool names declared this turn */
  toolNames?: string[]
  toolsEnabled?: boolean
  /** tokens already reserved by this turn's injected context */
  injectedContextTokens?: number
  budgetTokens?: number
  /** omit RUNTIME_TOOL_BELT when the caller supplies the dynamic capability note separately */
  omitRuntimeToolBelt?: boolean
}

export type PromptReport = {
  budgetTokens: number
  tokens: number
  overBudget: boolean
  included: string[]
  dropped: string[]
}

type Section = { id: string; text: string; rank: number; essential?: boolean; tokens: number }

const sectionTokenCache = new Map<string, number>()
const sectionTokens = (text: string): number => {
  const cached = sectionTokenCache.get(text)
  if (cached !== undefined) {
    return cached
  }
  const tokens = estimateTextTokens(text) + 2
  if (sectionTokenCache.size > 512) {
    sectionTokenCache.clear()
  }
  sectionTokenCache.set(text, tokens)
  return tokens
}

const formatTokens = (value?: number | null) =>
  value && value > 0 ? `${Math.round(value / 1000)}k tokens` : 'unknown'

const modelFactsText = (model: ModelPromptFacts | null | undefined): string | null => {
  if (!model) {
    return null
  }
  const lines = ['ACTIVE MODEL (verified this turn, authoritative):']
  const name = model.label ? `${model.label} (${model.id})` : model.id
  lines.push(`- Model: ${name}. It is the backend only; your identity stays Gemo.`)
  lines.push(`- Context window: ${formatTokens(model.contextTokens)}; maximum output: ${formatTokens(model.maxOutputTokens)}.`)
  lines.push(
    `- Image input: ${
      model.vision
        ? 'supported - you can see attached images in this turn.'
        : 'NOT supported or not verified - images are not sent, so never describe or guess them.'
    }`
  )
  return lines.join('\n')
}

const toolBeltText = (names: string[] | undefined, enabled: boolean): string => {
  const declared = enabled ? (names ?? []).filter(Boolean) : []
  if (declared.length === 0) {
    return [
      'RUNTIME TOOL BELT (this turn): none. You have NO tool execution this turn - no web search, no browsing, no code execution, no file writes.',
      'Never promise, narrate or simulate an action you cannot execute. If fresh web information is essential, tell the user to enable Web search in Settings -> General or to ask for it directly (e.g. "ابحث عن..." for a quick search, "deep research..." for a full research turn); if a file is needed, ask the user to attach it.',
    ].join(' ')
  }
  return [
    `RUNTIME TOOL BELT (this turn, authoritative): ${declared.join(', ')}. These are the ONLY actions you can execute this turn.`,
    'When one of them serves the request, call it immediately in this turn. A capability not in this list is unavailable: say so in one honest line and deliver the closest real alternative.',
  ].join(' ')
}

const contextFactsText = (model: ModelPromptFacts | null | undefined, injectedTokens?: number): string | null => {
  const parts: string[] = []
  if (model?.contextTokens && model.contextTokens > 0) {
    parts.push(`- This turn keeps history inside the model context window (${formatTokens(model.contextTokens)}).`)
  }
  if (injectedTokens && injectedTokens > 0) {
    parts.push(`- About ${Math.round(injectedTokens)} tokens of this turn are injected context and tool definitions, not user text.`)
  }
  return parts.length > 0 ? `CONTEXT BUDGET (this turn):\n${parts.join('\n')}` : null
}

export const runtimeCapabilityNote = (
  specs: { function?: { name?: string } }[],
  toolsEnabled: boolean
): string => toolBeltText(specs.map((spec) => spec?.function?.name ?? ''), toolsEnabled)

let lastReport: PromptReport = {
  budgetTokens: DEFAULT_PROMPT_BUDGET_TOKENS,
  tokens: 0,
  overBudget: false,
  included: [],
  dropped: [],
}

export const getPromptReport = (): PromptReport => lastReport

export const composeSystemPrompt = (options: ComposeOptions = {}): { text: string; report: PromptReport } => {
  const lean = options.lean === true
  const shape = options.responseShape ?? 'simple'
  const intent = options.responseIntent
  const sections: Section[] = []
  const add = (id: string, text: string | null | undefined, rank: number, essential = false) => {
    if (text && text.trim()) {
      const trimmed = text.trim()
      sections.push({ id, text: trimmed, rank, essential, tokens: sectionTokens(trimmed) })
    }
  }

  /* Static prefix (byte-identical across turns for prompt prefix caching). */
  add('CORE_IDENTITY', CORE_IDENTITY, 0, true)
  add('PERSONALITY_AND_TONE', PERSONALITY_AND_TONE, 0, true)
  add('INJECTION_DEFENSE', INJECTION_DEFENSE, 0, true)
  add('OPERATING_RULES', OPERATING_RULES, 0, true)
  add('ASK_POLICY', ASK_POLICY, 0, true)
  add('RESPONSE_POLICY', RESPONSE_POLICY, 0, true)
  add('CALIBRATED_LANGUAGE', CALIBRATED_LANGUAGE, 0, true)
  add('SAFETY_POLICY', SAFETY_POLICY, 0, true)
  add('PROJECT_KNOWLEDGE', PROJECT_KNOWLEDGE, 2)
  add('REASONING_DISCIPLINE', REASONING_DISCIPLINE, 1)
  add('EFFORT_CALIBRATION', EFFORT_CALIBRATION, 1)
  add('SELF_CORRECTION', SELF_CORRECTION, 2)
  add('VERIFY_BEFORE_SEND', VERIFY_BEFORE_SEND, 2)
  add('INTENT_UNDERSTANDING', INTENT_UNDERSTANDING, 2)
  add('DOMAIN_CALIBRATION', DOMAIN_CALIBRATION, 2)
  add('LANGUAGE_POLICY', LANGUAGE_POLICY, 0, true)
  add('TOOL_POLICY', TOOL_POLICY, 0, true)
  add('MODEL_CAPABILITIES', MODEL_CAPABILITIES, 3)
  add('KNOWLEDGE_BOUNDARY', KNOWLEDGE_BOUNDARY, 3)
  add('CONTEXT_POLICY', CONTEXT_POLICY, 2)
  add('CONTINUITY_MEMORY', CONTINUITY_MEMORY, 2)
  add('WRITING_QUALITY', WRITING_QUALITY, 2)
  add('OUTPUT_FORMAT', OUTPUT_FORMAT, 3)
  add('FEW_SHOT_ANCHORS', FEW_SHOT_ANCHORS, 6)
  add('INTERACTIVE_CARDS', INTERACTIVE_CARDS, 0, true)
  add('CUSTOM_INSTRUCTIONS', options.customInstructions, 0, true)
  add('USER_CONTEXT', options.userContext, 0, true)
  add('SKILLS', options.skills, 1)
  add('DO_NOT_LIST', DO_NOT_LIST, 0, true)

  /* Dynamic tail (changes per turn, placed strictly after the static block). */
  if (options.omitRuntimeToolBelt !== true) {
    add('RUNTIME_TOOL_BELT', toolBeltText(options.toolNames, options.toolsEnabled === true), 1)
  }
  add('MODEL_FACTS', modelFactsText(options.model), 1)
  if (options.askRequested === true) {
    add('TURN_ASK_CONTRACT', TURN_ASK_CONTRACT_DIRECTIVE, 0, true)
  } else {
    add('RESPONSE_SHAPE', RESPONSE_SHAPE_EN[shape], 1)
    if (intent) {
      add('RESPONSE_INTENT', RESPONSE_INTENT_DIRECTIVES[intent], 1)
    }
  }
  add('CONTEXT_FACTS', contextFactsText(options.model, options.injectedContextTokens), 5)
  if (options.slides === true) {
    add('SLIDE_DECK', SLIDE_DECK, 8)
  }

  const budgetTokens = options.budgetTokens ?? getPromptBudgetTokens()
  const measure = (list: Section[]) =>
    list.reduce((sum, section) => sum + section.tokens, 0)

  if (lean) {
    // Lean turns (casual chat / quick facts) keep full conversational warmth,
    // natural intent understanding, continuity, and honesty rules while skipping
    // heavy technical/code-domain overhead.
    const keep = new Set([
      'CORE_IDENTITY',
      'PERSONALITY_AND_TONE',
      'INJECTION_DEFENSE',
      'OPERATING_RULES',
      'ASK_POLICY',
      'INTERACTIVE_CARDS',
      'TURN_ASK_CONTRACT',
      'CALIBRATED_LANGUAGE',
      'DO_NOT_LIST',
      'PROJECT_KNOWLEDGE',
      'REASONING_DISCIPLINE',
      'EFFORT_CALIBRATION',
      'SELF_CORRECTION',
      'RESPONSE_POLICY',
      'INTENT_UNDERSTANDING',
      'LANGUAGE_POLICY',
      'WRITING_QUALITY',
      'TOOL_POLICY',
      'RUNTIME_TOOL_BELT',
      'SAFETY_POLICY',
      'VERIFY_BEFORE_SEND',
      'CONTINUITY_MEMORY',
      'CONTEXT_POLICY',
      'FEW_SHOT_ANCHORS',
      'RESPONSE_SHAPE',
      'RESPONSE_INTENT',
      'CUSTOM_INSTRUCTIONS',
      'USER_CONTEXT',
      'SKILLS',
    ])
    for (let index = sections.length - 1; index >= 0; index -= 1) {
      if (!keep.has(sections[index]!.id)) {
        sections.splice(index, 1)
      }
    }
  }

  const dropped: string[] = []
  let tokens = measure(sections)
  while (tokens > budgetTokens) {
    let victimIndex = -1
    let victimRank = -1
    sections.forEach((section, index) => {
      if (section.essential) {
        return
      }
      if (section.rank > victimRank) {
        victimRank = section.rank
        victimIndex = index
      }
    })
    if (victimIndex < 0) {
      break
    }
    dropped.push(sections[victimIndex]!.id)
    tokens -= sections[victimIndex]!.tokens
    sections.splice(victimIndex, 1)
  }

  lastReport = {
    budgetTokens,
    tokens,
    overBudget: tokens > budgetTokens,
    included: sections.map((section) => section.id),
    dropped,
  }
  return { text: sections.map((section) => section.text).join('\n\n'), report: lastReport }
}
