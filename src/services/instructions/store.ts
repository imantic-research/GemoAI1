import { create } from 'zustand'
import { useSettings } from '../settings.js'

/**
 * 定制指令（Personalization）：昵称、性格预设、自定义语气，
 * 「关于用户」与「期望的回复方式」两段文本，开启后附加到每次请求的系统提示词。
 * 存 localStorage，长度受限。
 */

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
  /** 昵称：模型对用户的称呼 */
  nickname: string
  /** 性格预设；custom 时使用 customTone */
  personality: PersonalityId
  /** 自定义性格描述（personality === 'custom' 或作为附加语气时使用） */
  customTone: string
  /** 关于用户：姓名、职业、偏好等背景 */
  about: string
  /** 期望的回复方式：语气、格式、语言等 */
  instructions: string
}

const STORAGE_KEY = 'chat-demo:custom-instructions'
export const CUSTOM_INSTRUCTIONS_MAX = 2000
export const NICKNAME_MAX = 40
export const CUSTOM_TONE_MAX = 600

/** 性格预设对应的系统提示词片段（写入请求，不展示给用户） */
const PERSONALITY_PROMPTS: Record<Exclude<PersonalityId, 'custom'>, string> = {
  default: '',
  professional:
    'Personality: professional. Stay precise, neutral and businesslike. Use clear structure, avoid slang, emoji and filler. Back claims with specifics.',
  friendly:
    'Personality: warm and friendly. Be approachable and encouraging, use a conversational tone, and sprinkle in light empathy — but stay focused and useful.',
  concise:
    'Personality: concise. Lead with the answer in one or two sentences. Use short bullets only when they beat prose. Never pad, never restate the question.',
  detailed:
    'Personality: thorough. Give complete, well-structured explanations with context, examples and edge cases. Prefer depth over brevity when they conflict.',
  playful:
    'Personality: playful. Keep things light with tasteful humor and vivid wording, while still delivering correct, on-point answers.',
  academic:
    'Personality: academic. Reason rigorously, define terms on first use, cite reasoning steps explicitly, and flag uncertainty or assumptions.',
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
    // 存储不可用时只在内存中生效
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

/**
 * 拼装附加到系统提示词的片段。
 * 未开启或所有字段都为空时返回 null，请求照常不带定制指令。
 */
export const getCustomInstructionsPrompt = (): string | null => {
  const { enabled, personality, customTone, about, instructions } =
    useCustomInstructions.getState()
  if (!enabled) {
    return null
  }
  // 昵称取个人资料卡的显示名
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
