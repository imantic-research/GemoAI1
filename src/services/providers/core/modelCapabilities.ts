/**
 * Provider Core — capability engine.
 *
 * Resolves the ten capability axes for one model inside one provider from the
 * strongest available evidence:
 *   1. a registered model definition (built-in registry),
 *   2. provider metadata (`/models` payload: modalities, context, streaming),
 *   3. explicit known facts (tool calling) — never name-guessing,
 *   4. caller-supplied probes (vision probe / reasoning resolver).
 * Anything without evidence stays `unknown` — never assumed.
 */

import type {
  CapabilityEvidence,
  CapabilityState,
  ModelCapabilities,
  ModelModalityInput,
} from './contracts.js'
import { GEMO_CLOUD_MODEL_DEFINITION, knownToolCalling } from './registry.js'

const positive = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null

export type ModelCapabilityInput = {
  provider?: { id: string; kind?: string | null; baseUrl?: string | null }
  model: ModelModalityInput
  /** Reasoning fact from the Thinking Engine resolver, when available. */
  reasoning?: CapabilityState
  /** Vision verdict from metadata / family / real probe, when available. */
  vision?: CapabilityState
}

const modalityState = (
  declared: string[],
  present: (list: string[]) => boolean
): { state: CapabilityState; evidence: CapabilityEvidence[keyof CapabilityEvidence] } => {
  if (declared.length === 0) {
    return { state: 'unknown', evidence: 'none' }
  }
  return present(declared)
    ? { state: 'supported', evidence: 'metadata' }
    : { state: 'unsupported', evidence: 'metadata' }
}

export const resolveModelCapabilities = (
  input: ModelCapabilityInput
): { capabilities: ModelCapabilities; evidence: CapabilityEvidence } => {
  const { model } = input
  const inputs = model.inputModalities ?? []
  const outputs = model.outputModalities ?? []
  const evidence: CapabilityEvidence = {}

  // Registered model definition wins for every axis (single source of truth).
  if (model.id === GEMO_CLOUD_MODEL_DEFINITION.id) {
    const base = GEMO_CLOUD_MODEL_DEFINITION.capabilities
    const reasoning = input.reasoning ?? base.reasoning
    const vision = input.vision ?? base.vision
    return {
      capabilities: {
        ...base,
        // Provider-declared metadata can narrow the registered window when present.
        contextWindow: positive(model.contextLength) ?? base.contextWindow,
        maxOutputTokens: base.maxOutputTokens,
        reasoning,
        vision,
      },
      evidence: {
        ...GEMO_CLOUD_MODEL_DEFINITION.evidence,
        reasoning: input.reasoning ? 'reasoning' : GEMO_CLOUD_MODEL_DEFINITION.evidence.reasoning,
        vision: input.vision ? 'probe' : GEMO_CLOUD_MODEL_DEFINITION.evidence.vision,
      },
    }
  }

  const contextWindow = positive(model.contextLength)
  evidence.contextWindow = contextWindow === null ? 'none' : 'metadata'
  const maxOutputTokens = positive(model.maxOutputTokens)
  evidence.maxOutputTokens = maxOutputTokens === null ? 'none' : 'metadata'

  const visionState =
    input.vision ??
    (modalityState(inputs, (list) => list.includes('image')).state as CapabilityState)
  evidence.vision =
    input.vision !== undefined
      ? 'probe'
      : modalityState(inputs, (list) => list.includes('image')).evidence

  const tools = knownToolCalling(model.id)
  const toolCalling: CapabilityState = tools === null ? 'unknown' : tools ? 'supported' : 'unsupported'
  evidence.toolCalling = tools === null ? 'none' : 'registry'

  const reasoning: CapabilityState = input.reasoning ?? 'unknown'
  evidence.reasoning = input.reasoning ? 'reasoning' : 'none'

  const streaming: CapabilityState = model.streaming === false ? 'unsupported' : 'supported'
  evidence.streaming = model.streaming === false ? 'metadata' : 'none'
  evidence.structuredOutput = 'none'

  const imageGen = modalityState(outputs, (list) => list.includes('image'))
  const imageGeneration =
    model.id === GEMO_CLOUD_MODEL_DEFINITION.id
      ? GEMO_CLOUD_MODEL_DEFINITION.capabilities.imageGeneration
      : imageGen.state
  evidence.imageGeneration = imageGen.evidence

  const audio =
    inputs.includes('audio') || outputs.includes('audio')
      ? 'supported'
      : inputs.length > 0 || outputs.length > 0
        ? 'unsupported'
        : 'unknown'
  evidence.audio = audio === 'unknown' ? 'none' : 'metadata'

  const embeddings =
    outputs.includes('embedding') || /(^|\/)(embedding|bge|gte-|e5-)/i.test(model.id)
      ? 'supported'
      : outputs.length > 0
        ? 'unsupported'
        : 'unknown'
  evidence.embeddings = embeddings === 'unknown' ? 'none' : 'metadata'

  return {
    capabilities: {
      contextWindow,
      maxOutputTokens,
      vision: visionState,
      toolCalling,
      reasoning,
      streaming,
      structuredOutput: 'unknown',
      imageGeneration,
      audio,
      embeddings,
    },
    evidence,
  }
}
