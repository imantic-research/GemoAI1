import { isImageModel, type ImageOperation } from '../api/imageGen.js'
import {
  effectiveOperationRecord,
  imageSelectionClass,
  type OperationRegistryState,
} from './operationRegistry.js'
import { imageModalityClass, validateOperation } from './modelModality.js'

export type { ImageOperation } from '../api/imageGen.js'

export type ImageResolutionLayer =
  | 'explicit-model'
  | 'explicit-provider'
  | 'chat-model'
  | 'provider-auto'
  | 'none'

export type ImageCapabilityEvidence = 'user-selected' | 'metadata' | 'server-receipt' | 'id-pattern' | null

export type ImageCapabilityStatus = 'confirmed' | 'unverified' | 'excluded' | null

export type ImageResolutionReason =
  | 'operation-unsupported'
  | 'explicit-provider-missing'
  | 'explicit-provider-no-image-model'
  | 'no-image-model'
  | 'explicit-model-unsupported'
  | 'explicit-model-missing'
  | 'no-verified-image-model'
  | 'model-modality-incompatible'

export type ImageTargetRef = {
  providerId: string
  providerName: string
  modelId: string
  source: 'explicit' | 'auto'
}

export type ImageResolution = {
  operation: ImageOperation
  layer: ImageResolutionLayer
  target: ImageTargetRef | null
  capability: ImageCapabilityEvidence
  capabilityStatus: ImageCapabilityStatus
  registryDetail?: string
  reason?: ImageResolutionReason
  incompatibility?: { explanation: string; recommendation?: string }
}

export type ImageResolverProvider = {
  id: string
  name: string
  models: { id: string; outputModalities?: string[]; inputModalities?: string[] }[]
}

export type OperationRegistrySnapshot = {
  records: OperationRegistryState
  now: number
}

export type ResolveImageTargetInput = {
  operation: ImageOperation
  imageProviderId: string | null
  imageModelId: string | null
  providers: ImageResolverProvider[]
  activeProviderId: string
  activeModelId: string
  activeModelOutputModalities?: string[]
  registry?: OperationRegistrySnapshot
}

const metadataEvidence = (model: { id: string; outputModalities?: string[] }): ImageCapabilityEvidence => {
  if ((model.outputModalities ?? []).includes('image')) {
    return 'metadata'
  }
  return 'id-pattern'
}

const classOf = (
  registry: OperationRegistrySnapshot | undefined,
  providerId: string,
  modelId: string
): 'confirmed' | 'unverified' | 'excluded' =>
  registry
    ? imageSelectionClass(registry.records, providerId, modelId, registry.now)
    : 'unverified'

const recordOf = (
  registry: OperationRegistrySnapshot | undefined,
  providerId: string,
  modelId: string
) =>
  registry
    ? effectiveOperationRecord(registry.records, providerId, modelId, 'image.generation', registry.now)
    : null

const autoImageCandidates = (
  registry: OperationRegistrySnapshot | undefined,
  providerId: string,
  models: { id: string; outputModalities?: string[] }[]
): { model: { id: string; outputModalities?: string[] }; evidence: ImageCapabilityEvidence; status: 'confirmed' | 'unverified' }[] => {
  const usable = models.filter((model) => {
    if (!isImageModel(model) || imageModalityClass(model) === 'incompatible') {
      return false
    }
    const record = recordOf(registry, providerId, model.id)
    if (!record || record.status === 'supported') {
      return true
    }
    return record.evidence !== 'server-receipt'
  })
  const confirmed = usable.filter((model) => classOf(registry, providerId, model.id) === 'confirmed')
  const unverified = usable.filter((model) => classOf(registry, providerId, model.id) === 'unverified')
  const evidenceOf = (model: { id: string; outputModalities?: string[] }): ImageCapabilityEvidence => {
    const record = recordOf(registry, providerId, model.id)
    if (record?.status === 'supported' && record.evidence === 'server-receipt') {
      return 'server-receipt'
    }
    return metadataEvidence(model)
  }
  return [
    ...confirmed.map((model) => ({ model, evidence: evidenceOf(model), status: 'confirmed' as const })),
    ...unverified.map((model) => ({ model, evidence: evidenceOf(model), status: 'unverified' as const })),
  ]
}

const excludedImageCount = (
  registry: OperationRegistrySnapshot | undefined,
  providerId: string,
  models: { id: string; outputModalities?: string[] }[]
): number =>
  models.filter((model) => isImageModel(model) && classOf(registry, providerId, model.id) === 'excluded').length

export const resolveImageTarget = (input: ResolveImageTargetInput): ImageResolution => {
  const { operation, imageProviderId, imageModelId, providers, activeProviderId, activeModelId, activeModelOutputModalities, registry } = input
  if (operation !== 'image.generation') {
    return { operation, layer: 'none', target: null, capability: null, capabilityStatus: null, reason: 'operation-unsupported' }
  }

  if (imageProviderId) {
    const provider = providers.find((item) => item.id === imageProviderId)
    if (!provider) {
      return { operation, layer: 'none', target: null, capability: null, capabilityStatus: null, reason: 'explicit-provider-missing' }
    }
    if (imageModelId) {
      if (!provider.models.some((model) => model.id === imageModelId)) {
        return {
          operation,
          layer: 'none',
          target: null,
          capability: null,
          capabilityStatus: null,
          reason: 'explicit-model-missing',
        }
      }
      const selectedModel = provider.models.find((model) => model.id === imageModelId)
      const preflight = validateOperation({
        operation,
        protocol: 'openai',
        baseUrl: '',
        modelId: imageModelId,
        modelModalities: selectedModel
          ? { inputModalities: selectedModel.inputModalities, outputModalities: selectedModel.outputModalities }
          : undefined,
      })
      if (preflight.reason === 'model-modality-incompatible') {
        return {
          operation,
          layer: 'none',
          target: null,
          capability: null,
          capabilityStatus: 'excluded',
          reason: 'model-modality-incompatible',
          incompatibility: { explanation: preflight.explanation, recommendation: preflight.recommendation },
        }
      }
      const record = recordOf(registry, provider.id, imageModelId)
      const receiptRejected = record?.status === 'unsupported' && record.evidence === 'server-receipt'
      if (receiptRejected) {
        return {
          operation,
          layer: 'none',
          target: null,
          capability: null,
          capabilityStatus: 'excluded',
          registryDetail: record?.detail,
          reason: 'explicit-model-unsupported',
        }
      }
      const status = classOf(registry, provider.id, imageModelId)
      const capability: ImageCapabilityEvidence =
        record?.status === 'supported' && record.evidence === 'server-receipt' ? 'server-receipt' : 'user-selected'
      return {
        operation,
        layer: 'explicit-model',
        target: { providerId: provider.id, providerName: provider.name, modelId: imageModelId, source: 'explicit' },
        capability,
        capabilityStatus: status === 'confirmed' ? 'confirmed' : status === 'excluded' ? 'excluded' : 'unverified',
      }
    }
    const candidates = autoImageCandidates(registry, provider.id, provider.models)
    if (candidates.length > 0) {
      const picked = candidates[0]
      return {
        operation,
        layer: 'explicit-provider',
        target: { providerId: provider.id, providerName: provider.name, modelId: picked.model.id, source: 'explicit' },
        capability: picked.evidence,
        capabilityStatus: picked.status,
      }
    }
    return {
      operation,
      layer: 'none',
      target: null,
      capability: null,
      capabilityStatus: null,
      reason: excludedImageCount(registry, provider.id, provider.models) > 0 ? 'no-verified-image-model' : 'explicit-provider-no-image-model',
    }
  }

  const chatModel = { id: activeModelId, outputModalities: activeModelOutputModalities }
  if (
    activeModelId &&
    isImageModel(chatModel) &&
    imageModalityClass(chatModel) !== 'incompatible' &&
    classOf(registry, activeProviderId, activeModelId) !== 'excluded'
  ) {
    const status = classOf(registry, activeProviderId, activeModelId)
    const record = recordOf(registry, activeProviderId, activeModelId)
    return {
      operation,
      layer: 'chat-model',
      target: {
        providerId: activeProviderId,
        providerName: providers.find((item) => item.id === activeProviderId)?.name ?? activeProviderId,
        modelId: activeModelId,
        source: 'auto',
      },
      capability: record?.status === 'supported' && record.evidence === 'server-receipt' ? 'server-receipt' : metadataEvidence(chatModel),
      capabilityStatus: status === 'confirmed' ? 'confirmed' : 'unverified',
    }
  }

  const orderedProviders = [
    ...providers.filter((item) => item.id === activeProviderId),
    ...providers.filter((item) => item.id !== activeProviderId),
  ]
  for (const candidateProvider of orderedProviders) {
    const candidates = autoImageCandidates(registry, candidateProvider.id, candidateProvider.models)
    if (candidates.length > 0) {
      const picked = candidates[0]
      return {
        operation,
        layer: 'provider-auto',
        target: {
          providerId: candidateProvider.id,
          providerName: candidateProvider.name,
          modelId: picked.model.id,
          source: 'auto',
        },
        capability: picked.evidence,
        capabilityStatus: picked.status,
      }
    }
  }
  if (activeProviderId && orderedProviders.length > 0) {
    const active = orderedProviders.find((item) => item.id === activeProviderId)
    if (active && excludedImageCount(registry, active.id, active.models) > 0) {
      return { operation, layer: 'none', target: null, capability: null, capabilityStatus: null, reason: 'no-verified-image-model' }
    }
  }

  return { operation, layer: 'none', target: null, capability: null, capabilityStatus: null, reason: 'no-image-model' }
}
