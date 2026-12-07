/**
 * 语音音色盘（叶子模块，无依赖）：
 * DeepSeek 专有接口的 stella / tide，以及 OpenAI 兼容 /audio/speech 的标准音色。
 * 单独成模块是为了避免 settings ↔ api 之间的依赖环。
 */
export type TtsVoice =
  | 'stella'
  | 'tide'
  | 'alloy'
  | 'echo'
  | 'fable'
  | 'onyx'
  | 'nova'
  | 'shimmer'

/** DeepSeek 专有接口（/v1/tools/tts）的音色 */
export const DEEPSEEK_VOICES: readonly TtsVoice[] = ['stella', 'tide']

/** OpenAI 兼容接口（/audio/speech）的音色 */
export const OPENAI_VOICES: readonly TtsVoice[] = [
  'alloy',
  'echo',
  'fable',
  'onyx',
  'nova',
  'shimmer',
]
