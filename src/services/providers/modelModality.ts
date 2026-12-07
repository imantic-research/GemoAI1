import type { OperationId } from './operationRegistry.js'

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

export const isSpeechSynthesisModel = (model: { id: string; inputModalities?: string[]; outputModalities?: string[] }): boolean =>
  classifyModelModality(model).outputs.includes('speech-synthesis')

export const isSpeechRecognitionModel = (model: { id: string; inputModalities?: string[]; outputModalities?: string[] }): boolean =>
  classifyModelModality(model).outputs.includes('speech-recognition')

export const isEmbeddingModel = (model: { id: string; inputModalities?: string[]; outputModalities?: string[] }): boolean =>
  classifyModelModality(model).outputs.includes('embeddings')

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

const IMAGE_INCOMPATIBLE_OUTPUTS: ReadonlySet<ModelModality> = new Set([
  'speech-synthesis',
  'speech-recognition',
  'voice-design',
  'voice-cloning',
  'embeddings',
  'video-generation',
])

export type ImageModalityClass = 'incompatible' | 'compatible-declared' | 'unverified'

export const imageModalityClass = (model: {
  id: string
  inputModalities?: string[]
  outputModalities?: string[]
}): ImageModalityClass => {
  const profile = classifyModelModality(model)
  if (profile.outputs.some((modality) => IMAGE_INCOMPATIBLE_OUTPUTS.has(modality))) {
    return 'incompatible'
  }
  if (profile.outputs.includes('image-generation')) {
    return 'compatible-declared'
  }
  return 'unverified'
}

export type IncompatibilityKind =
  | 'speech-synthesis'
  | 'speech-recognition'
  | 'voice-design'
  | 'voice-cloning'
  | 'embeddings'
  | 'video-generation'

export const imageIncompatibilityReason = (model: {
  id: string
  inputModalities?: string[]
  outputModalities?: string[]
}): IncompatibilityKind | null => {
  const profile = classifyModelModality(model)
  for (const modality of profile.outputs) {
    if (IMAGE_INCOMPATIBLE_OUTPUTS.has(modality)) {
      return modality as IncompatibilityKind
    }
  }
  return null
}

export type OperationValidationInput = {
  operation: OperationId
  protocol: string
  baseUrl: string
  modelId: string
  modelModalities?: { inputModalities?: string[]; outputModalities?: string[] }
}

export type OperationValidationReason =
  | 'model-modality-incompatible'
  | 'endpoint-unsupported'
  | 'protocol-unsupported'

export type OperationValidation = {
  compatible: boolean
  reason?: OperationValidationReason
  explanation: string
  recommendation?: string
  endpoint?: string
}

export const canonicalOperationEndpoint = (
  operation: OperationId,
  baseUrl: string,
  modelId: string
): string | null => {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (!base) {
    return null
  }
  switch (operation) {
    case 'chat.completion':
      return `${base}/chat/completions`
    case 'image.generation':
    case 'image.edit':
      return `${base}/images/generations`
    case 'speech.synthesis':
      return /(^|[^a-z])tts([^a-z]|$)/i.test(modelId) && /^mimo-v/i.test(modelId)
        ? `${base}/chat/completions`
        : `${base}/audio/speech`
    case 'speech.recognition':
      return `${base}/audio/transcriptions`
    case 'embeddings':
      return `${base}/embeddings`
    default:
      return null
  }
}

const OPERATION_REQUIRED_OUTPUTS: Partial<Record<OperationId, readonly ModelModality[]>> = {
  'image.generation': ['image-generation'],
  'image.edit': ['image-editing'],
  'speech.synthesis': ['speech-synthesis'],
  'speech.recognition': ['speech-recognition'],
  embeddings: ['embeddings'],
}

const OPERATION_FORBIDDEN_OUTPUTS: Partial<Record<OperationId, readonly ModelModality[]>> = {
  'image.generation': [...IMAGE_INCOMPATIBLE_OUTPUTS],
  'image.edit': [...IMAGE_INCOMPATIBLE_OUTPUTS],
  'speech.synthesis': ['embeddings', 'speech-recognition', 'video-generation'],
  'speech.recognition': ['speech-synthesis', 'voice-design', 'voice-cloning', 'embeddings'],
  embeddings: ['speech-synthesis', 'speech-recognition', 'image-generation'],
}

export const validateOperation = (input: OperationValidationInput): OperationValidation => {
  const { operation, baseUrl, modelId, modelModalities } = input
  const profile = classifyModelModality({ id: modelId, ...modelModalities })
  const forbidden = OPERATION_FORBIDDEN_OUTPUTS[operation] ?? []
  const conflict = profile.outputs.find((modality) => forbidden.includes(modality))
  if (conflict) {
    const family = profile.family ?? 'speech/modality family'
    return {
      compatible: false,
      reason: 'model-modality-incompatible',
      explanation:
        `Model "${modelId}" belongs to the ${family} family (evidence: ${profile.evidence}) and structurally cannot serve "${operation}" ` +
        `(conflicting modality: ${conflict}). This is a documentation/metadata-level fact, not a guess.`,
      recommendation: RECOMMENDATION_BY_OPERATION[operation],
      endpoint: canonicalOperationEndpoint(operation, baseUrl, modelId) ?? undefined,
    }
  }
  const endpoint = canonicalOperationEndpoint(operation, baseUrl, modelId)
  if (!endpoint) {
    return {
      compatible: false,
      reason: 'endpoint-unsupported',
      explanation: `Cannot derive a canonical endpoint for "${operation}" from the provider base URL.`,
      recommendation: 'Check the provider base URL (it must point at the API root, e.g. https://host/v1).',
    }
  }
  const required = OPERATION_REQUIRED_OUTPUTS[operation]
  const declared = required ? profile.outputs.some((modality) => required.includes(modality)) : true
  return {
    compatible: true,
    explanation: declared
      ? `Model "${modelId}" declares the modality required by "${operation}" (evidence: ${profile.evidence}).`
      : `No conflicting evidence for "${modelId}" × "${operation}"; capability is unverified and will be proven by the real request outcome.`,
    endpoint,
  }
}

const RECOMMENDATION_BY_OPERATION: Partial<Record<OperationId, string>> = {
  'image.generation': 'Select an image-output model (metadata declares image output, or a known image family) for image generation.',
  'image.edit': 'Image editing requires an image-editing model; use image generation for new images.',
  'speech.synthesis': 'Select a TTS model (e.g. mimo-v2.5-tts family) for speech synthesis.',
  'speech.recognition': 'Select an ASR model (e.g. mimo-v2.5-asr / whisper family) for speech recognition.',
  embeddings: 'Select an embedding model (e.g. bge / text-embedding family) for embeddings.',
}

export const MIMO_TOKEN_PLAN_REGIONS: ReadonlyArray<{ id: string; label: string; baseUrl: string }> = [
  { id: 'singapore', label: 'Singapore', baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1' },
  { id: 'china', label: 'China', baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1' },
  { id: 'europe', label: 'Europe (Amsterdam)', baseUrl: 'https://token-plan-ams.xiaomimimo.com/v1' },
]

export const recognizeMiMoTokenPlanRegion = (baseUrl: string): { regionId: string; label: string } | null => {
  const normalized = baseUrl.trim().replace(/\/+$/, '').toLowerCase()
  const match = MIMO_TOKEN_PLAN_REGIONS.find((region) => normalized.startsWith(region.baseUrl.toLowerCase()))
  return match ? { regionId: match.id, label: match.label } : null
}

export const miMoTokenPlanRegionPreserved = (previousBaseUrl: string, nextBaseUrl: string): boolean => {
  const previous = recognizeMiMoTokenPlanRegion(previousBaseUrl)
  const next = recognizeMiMoTokenPlanRegion(nextBaseUrl)
  if (!previous && !next) {
    return true
  }
  return previous?.regionId === next?.regionId
}
