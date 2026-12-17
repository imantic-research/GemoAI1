export type ModelModality =
  | 'text-generation'
  | 'reasoning'
  | 'streaming'
  | 'tool-calling'
  | 'multimodal-understanding'
  | 'vision-input'
  | 'image-generation'
  | 'image-editing'
  | 'audio-input'
  | 'audio-output'
  | 'speech-recognition'
  | 'speech-synthesis'
  | 'voice-design'
  | 'voice-cloning'
  | 'video-generation'
  | 'embeddings'

export type ModalityEvidence = 'metadata' | 'structural-naming' | 'official-docs' | 'none'

export type ModelModalityProfile = {
  modelId: string
  outputs: ModelModality[]
  inputs: ModelModality[]
  evidence: ModalityEvidence
  family?: string
}

const MIMO_OFFICIAL_FAMILIES: ReadonlyArray<{
  re: RegExp
  family: string
  outputs: ModelModality[]
  inputs: ModelModality[]
}> = [
  {
    re: /^mimo-v[\d.]+-tts-voiceclone/i,
    family: 'xiaomi-mimo-tts-voiceclone',
    outputs: ['speech-synthesis', 'voice-cloning', 'audio-output'],
    inputs: ['text-generation', 'audio-input'],
  },
  {
    re: /^mimo-v[\d.]+-tts-voicedesign/i,
    family: 'xiaomi-mimo-tts-voicedesign',
    outputs: ['speech-synthesis', 'voice-design', 'audio-output'],
    inputs: ['text-generation', 'audio-input'],
  },
  {
    re: /^mimo-v[\d.]+-tts/i,
    family: 'xiaomi-mimo-tts',
    outputs: ['speech-synthesis', 'audio-output'],
    inputs: ['text-generation'],
  },
  {
    re: /^mimo-v[\d.]+-asr/i,
    family: 'xiaomi-mimo-asr',
    outputs: ['speech-recognition', 'text-generation'],
    inputs: ['audio-input'],
  },
  {
    re: /^mimo-v[\d.]+-(pro|flash)/i,
    family: 'xiaomi-mimo-chat',
    outputs: ['text-generation', 'reasoning', 'streaming', 'tool-calling'],
    inputs: ['multimodal-understanding', 'vision-input', 'text-generation'],
  },
]

const STRUCTURAL_RULES: ReadonlyArray<{
  re: RegExp
  outputs: ModelModality[]
  inputs?: ModelModality[]
}> = [
  { re: /(^|[^a-z])tts([^a-z]|$)/i, outputs: ['speech-synthesis', 'audio-output'] },
  { re: /text[-_]?to[-_]?speech/i, outputs: ['speech-synthesis', 'audio-output'] },
  { re: /voice[-_]?design/i, outputs: ['voice-design', 'speech-synthesis', 'audio-output'] },
  { re: /voice[-_]?clone/i, outputs: ['voice-cloning', 'speech-synthesis', 'audio-output'] },
  { re: /^(cosyvoice|chattts|fish-?speech|orpheus|parler-tts|speecht5)/i, outputs: ['speech-synthesis', 'audio-output'] },
  { re: /^(whisper|sensevoice|paraformer|funasr|moss-?asr)/i, outputs: ['speech-recognition', 'text-generation'] },
  { re: /(^|[^a-z])asr([^a-z]|$)/i, outputs: ['speech-recognition', 'text-generation'] },
  { re: /speech[-_]?to[-_]?text|transcri/i, outputs: ['speech-recognition', 'text-generation'] },
  { re: /embed/i, outputs: ['embeddings'] },
  { re: /^(bge|gte-|e5-|jina-embeddings|voyage|nomic-embed)/i, outputs: ['embeddings'] },
  { re: /^(cogvideo|kling|sora|veo-|hunyuan-video|wan[-_]?2|runway|pika|luma)/i, outputs: ['video-generation'] },
  { re: /video[-_]?gen/i, outputs: ['video-generation'] },
]

const dedupe = (list: ModelModality[]): ModelModality[] => [...new Set(list)]

export const classifyModelModality = (model: {
  id: string
  inputModalities?: string[]
  outputModalities?: string[]
}): ModelModalityProfile => {
  const modelId = model.id
  const inputs: ModelModality[] = []
  const outputs: ModelModality[] = []
  let evidence: ModalityEvidence = 'none'
  let family: string | undefined
  for (const rule of MIMO_OFFICIAL_FAMILIES) {
    if (rule.re.test(modelId)) {
      outputs.push(...rule.outputs)
      inputs.push(...rule.inputs)
      evidence = 'official-docs'
      family = rule.family
      break
    }
  }
  if (evidence === 'none') {
    for (const rule of STRUCTURAL_RULES) {
      if (rule.re.test(modelId)) {
        outputs.push(...rule.outputs)
        inputs.push(...(rule.inputs ?? []))
        evidence = 'structural-naming'
        break
      }
    }
  }
  const declaredInputs = model.inputModalities ?? []
  const declaredOutputs = model.outputModalities ?? []
  if (declaredInputs.length > 0 || declaredOutputs.length > 0) {
    if (declaredInputs.includes('audio')) inputs.push('audio-input', 'speech-recognition')
    if (declaredInputs.includes('image')) inputs.push('vision-input', 'multimodal-understanding')
    if (declaredInputs.includes('video')) inputs.push('multimodal-understanding')
    if (declaredInputs.includes('text')) inputs.push('text-generation')
    if (declaredOutputs.includes('audio')) outputs.push('audio-output', 'speech-synthesis')
    if (declaredOutputs.includes('image')) outputs.push('image-generation')
    if (declaredOutputs.includes('video')) outputs.push('video-generation')
    if (declaredOutputs.includes('text')) outputs.push('text-generation')
    if (declaredOutputs.includes('embedding')) outputs.push('embeddings')
    if (evidence === 'none') {
      evidence = 'metadata'
    }
  }
  return {
    modelId,
    outputs: dedupe(outputs),
    inputs: dedupe(inputs),
    evidence,
    ...(family ? { family } : {}),
  }
}

const NON_CHAT_OUTPUTS: ReadonlySet<ModelModality> = new Set([
  'speech-synthesis',
  'speech-recognition',
  'voice-design',
  'voice-cloning',
  'embeddings',
  'image-generation',
  'video-generation',
])

export const isChatCapableModel = (model: { id: string; inputModalities?: string[]; outputModalities?: string[] }): boolean => {
  const profile = classifyModelModality(model)
  if (profile.evidence === 'none') {
    return true
  }
  return !profile.outputs.some((modality) => NON_CHAT_OUTPUTS.has(modality))
}
