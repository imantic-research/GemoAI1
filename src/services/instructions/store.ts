import { create } from 'zustand'
import { useSettings } from '../settings.js'

export type PersonalityId =
  | 'default'
  | 'professional'
  | 'friendly'
  | 'concise'
  | 'detailed'
  | 'playful'
  | 'academic'
  | 'creative'
  | 'custom'

export type CustomInstructionsState = {
  enabled: boolean
  nickname: string
  personality: PersonalityId
  customTone: string
  about: string
  instructions: string
}

const STORAGE_KEY = 'chat-demo:custom-instructions'
export const CUSTOM_INSTRUCTIONS_MAX = 2000
export const NICKNAME_MAX = 40
export const CUSTOM_TONE_MAX = 600

const PERSONALITY_PROMPTS: Record<Exclude<PersonalityId, 'custom'>, string> = {
  default: '',
  professional:
    'Personality: professional. Stay precise, neutral and businesslike. Use clear structure, avoid slang, emoji and filler. Back claims with specifics.',
  friendly:
    'Personality: warm and friendly. Be approachable and encouraging, use a conversational tone, and sprinkle in light empathy — but stay focused and useful.',
  concise:
    'Personality: concise. Lead with the answer in one or two sentences. Use short bullets only when they beat prose. Never pad, never restate the question.',
  detailed:
    'Personality: thorough. Give complete, well-structured explanations with context, examples and edge cases, without repeating ideas or padding.',
  playful:
    'Personality: playful. Keep things light with tasteful humor and vivid wording, while still delivering correct, on-point answers.',
  academic:
    'Personality: academic. Reason rigorously, define terms on first use, cite evidence explicitly, and flag uncertainty or assumptions without disclosing hidden reasoning.',
  creative:
    'Personality: creative. Offer fresh angles, bold ideas and evocative language; when solving problems, propose at least one unconventional option.',
}

const PERSONALITY_IDS: readonly PersonalityId[] = [
  'default',
  'professional',
  'friendly',
  'concise',
  'detailed',
  'playful',
  'academic',
  'creative',
  'custom',
]

const readStored = (): CustomInstructionsState => {
  const fallback: CustomInstructionsState = {
    enabled: false,
    nickname: '',
    personality: 'default',
    customTone: '',
    about: '',
    instructions: '',
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return fallback
    }
    const value = JSON.parse(raw) as Partial<CustomInstructionsState>
    return {
      enabled: value.enabled === true,
      nickname:
        typeof value.nickname === 'string' ? value.nickname.slice(0, NICKNAME_MAX) : '',
      personality: PERSONALITY_IDS.includes(value.personality as PersonalityId)
        ? (value.personality as PersonalityId)
        : 'default',
      customTone:
        typeof value.customTone === 'string' ? value.customTone.slice(0, CUSTOM_TONE_MAX) : '',
      about: typeof value.about === 'string' ? value.about.slice(0, CUSTOM_INSTRUCTIONS_MAX) : '',
      instructions:
        typeof value.instructions === 'string'
          ? value.instructions.slice(0, CUSTOM_INSTRUCTIONS_MAX)
          : '',
    }
  } catch {
    return fallback
  }
}

const writeStored = (state: CustomInstructionsState) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
  }
}

const update = (patch: Partial<CustomInstructionsState>) => {
  useCustomInstructions.setState((state) => {
    const next = { ...state, ...patch }
    writeStored(next)
    return next
  })
}

export const useCustomInstructions = create<CustomInstructionsState>(() => readStored())

export const setInstructionsEnabled = (enabled: boolean) => update({ enabled })

export const setNickname = (nickname: string) =>
  update({ nickname: nickname.slice(0, NICKNAME_MAX) })

export const setPersonality = (personality: PersonalityId) => update({ personality })

export const setCustomTone = (customTone: string) =>
  update({ customTone: customTone.slice(0, CUSTOM_TONE_MAX) })

export const setAboutYou = (about: string) =>
  update({ about: about.slice(0, CUSTOM_INSTRUCTIONS_MAX) })

export const setResponseInstructions = (instructions: string) =>
  update({ instructions: instructions.slice(0, CUSTOM_INSTRUCTIONS_MAX) })

export const getCustomInstructionsPrompt = (): string | null => {
  const { enabled, personality, customTone, about, instructions } =
    useCustomInstructions.getState()
  if (!enabled) {
    return null
  }
  const nickname = useSettings.getState().displayName?.trim()
  const parts: string[] = []
  if (nickname) {
    parts.push(`The user's preferred name is "${nickname}". Address them by this name when greeting or clarifying.`)
  }
  const personalityPrompt =
    personality === 'custom'
      ? customTone.trim()
        ? `Personality: ${customTone.trim()}`
        : ''
      : PERSONALITY_PROMPTS[personality]
  if (personalityPrompt) {
    parts.push(personalityPrompt)
  }
  if (about.trim()) {
    parts.push(`About the user:\n${about.trim()}`)
  }
  if (instructions.trim()) {
    parts.push(`How to respond:\n${instructions.trim()}`)
  }
  return parts.length > 0 ? parts.join('\n\n') : null
}
