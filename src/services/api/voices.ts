export type TtsVoice =
  | 'stella'
  | 'tide'
  | 'alloy'
  | 'echo'
  | 'fable'
  | 'onyx'
  | 'nova'
  | 'shimmer'

export const DEEPSEEK_VOICES: readonly TtsVoice[] = ['stella', 'tide']

export const OPENAI_VOICES: readonly TtsVoice[] = [
  'alloy',
  'echo',
  'fable',
  'onyx',
  'nova',
  'shimmer',
]
