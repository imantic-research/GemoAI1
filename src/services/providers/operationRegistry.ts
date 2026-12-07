import { create } from 'zustand'
import type { DiscoveredModel } from './types.js'
import { isImageModel } from '../api/imageGen.js'

export type OperationId =
  | 'chat.completion'
  | 'image.generation'
  | 'image.edit'
  | 'speech.synthesis'
  | 'speech.recognition'
  | 'embeddings'

export type OperationStatus = 'supported' | 'unsupported' | 'unknown'

export type OperationEvidence = 'server-receipt' | 'metadata' | 'none'

export type OperationRecord = {
  status: OperationStatus
  evidence: OperationEvidence
  endpoint?: string
  detail?: string
  verifiedAt: number
  expiresAt: number
}

export type ModelOperationRecord = {
  providerId: string
  modelId: string
  operations: Partial<Record<OperationId, OperationRecord>>
  updatedAt: number
}

export type OperationRegistryState = Record<string, ModelOperationRecord>

export const RECEIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000

export const operationRecordKey = (providerId: string, modelId: string): string =>
  `${providerId}::${modelId}`

const isRecordExpired = (record: OperationRecord, now: number): boolean =>
  record.expiresAt > 0 && record.expiresAt <= now

const setOperationRecord = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  operation: OperationId,
  record: OperationRecord | null,
  now: number
): OperationRegistryState => {
  const key = operationRecordKey(providerId, modelId)
  const existing = state[key]
  const operations: Partial<Record<OperationId, OperationRecord>> = { ...existing?.operations }
  if (record === null) {
    delete operations[operation]
    if (Object.keys(operations).length === 0) {
      if (!existing) {
        return state
      }
      const { [key]: _removed, ...rest } = state
      return rest
    }
  } else {
    operations[operation] = record
  }
  return {
    ...state,
    [key]: {
      providerId,
      modelId,
      operations,
      updatedAt: now,
    },
  }
}

export const effectiveOperationRecord = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  operation: OperationId,
  now: number
): OperationRecord | null => {
  const record = state[operationRecordKey(providerId, modelId)]?.operations[operation]
  if (!record || isRecordExpired(record, now)) {
    return null
  }
  return record
}

export const ingestCatalogMetadata = (
  state: OperationRegistryState,
  providerId: string,
  models: DiscoveredModel[],
  now: number
): OperationRegistryState => {
  let next = state
  const presentKeys = new Set(models.map((model) => operationRecordKey(providerId, model.id)))
  for (const key of Object.keys(next)) {
    if (key.startsWith(`${providerId}::`) && !presentKeys.has(key)) {
      const { [key]: _stale, ...rest } = next
      next = rest
    }
  }
  for (const model of models) {
    const modalities = model.outputModalities ?? []
    const inputModalities = model.inputModalities ?? []
    if (modalities.length === 0 && inputModalities.length === 0) {
      continue
    }
    if (modalities.length > 0) {
      const existing = effectiveOperationRecord(next, providerId, model.id, 'image.generation', now)
      if (existing?.evidence !== 'server-receipt') {
        if (!modalities.includes('image') && isImageModel({ id: model.id, outputModalities: modalities })) {
          next = setOperationRecord(next, providerId, model.id, 'image.generation', null, now)
        } else {
          const declared = modalities.includes('image')
            ? { status: 'supported' as const }
            : { status: 'unsupported' as const }
          next = setOperationRecord(
            next,
            providerId,
            model.id,
            'image.generation',
            {
              ...declared,
              evidence: 'metadata',
              verifiedAt: now,
              expiresAt: 0,
            },
            now
          )
        }
      }
    }
    next = ingestModalityOperation(next, providerId, model.id, 'speech.synthesis', modalities, 'audio', now)
    next = ingestModalityOperation(next, providerId, model.id, 'speech.recognition', inputModalities, 'audio', now)
    next = ingestModalityOperation(next, providerId, model.id, 'embeddings', modalities, 'embedding', now)
  }
  return next
}

const ingestModalityOperation = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  operation: OperationId,
  modalities: string[],
  target: string,
  now: number
): OperationRegistryState => {
  if (modalities.length === 0) {
    return state
  }
  const existing = effectiveOperationRecord(state, providerId, modelId, operation, now)
  if (existing?.evidence === 'server-receipt') {
    return state
  }
  const declared = modalities.includes(target)
    ? { status: 'supported' as const }
    : { status: 'unsupported' as const }
  return setOperationRecord(
    state,
    providerId,
    modelId,
    operation,
    {
      ...declared,
      evidence: 'metadata',
      verifiedAt: now,
      expiresAt: 0,
    },
    now
  )
}

export const recordOperationPositive = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  operation: OperationId,
  endpoint: string | undefined,
  now: number
): OperationRegistryState =>
  setOperationRecord(
    state,
    providerId,
    modelId,
    operation,
    {
      status: 'supported',
      evidence: 'server-receipt',
      ...(endpoint ? { endpoint } : {}),
      verifiedAt: now,
      expiresAt: now + RECEIPT_TTL_MS,
    },
    now
  )

export const recordOperationNegative = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  operation: OperationId,
  detail: string | undefined,
  now: number
): OperationRegistryState =>
  setOperationRecord(
    state,
    providerId,
    modelId,
    operation,
    {
      status: 'unsupported',
      evidence: 'server-receipt',
      ...(detail ? { detail: detail.slice(0, 200) } : {}),
      verifiedAt: now,
      expiresAt: now + RECEIPT_TTL_MS,
    },
    now
  )

export const purgeProviderRecords = (
  state: OperationRegistryState,
  providerId: string
): OperationRegistryState => {
  const prefix = `${providerId}::`
  const next: OperationRegistryState = {}
  let changed = false
  for (const [key, record] of Object.entries(state)) {
    if (key.startsWith(prefix)) {
      changed = true
      continue
    }
    next[key] = record
  }
  return changed ? next : state
}

export type ImageSelectionClass = 'confirmed' | 'unverified' | 'excluded'

export const imageSelectionClass = (
  state: OperationRegistryState,
  providerId: string,
  modelId: string,
  now: number
): ImageSelectionClass => {
  const record = effectiveOperationRecord(state, providerId, modelId, 'image.generation', now)
  if (!record) {
    return 'unverified'
  }
  return record.status === 'supported' ? 'confirmed' : 'excluded'
}

const STORAGE_KEY = 'chat-demo:operation-capabilities'

const loadStoredState = (): OperationRegistryState => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as OperationRegistryState
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const persistState = (records: OperationRegistryState) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records))
  } catch {
  }
}

type OperationCapabilityStore = {
  records: OperationRegistryState
}

export const useOperationCapabilities = create<OperationCapabilityStore>(() => ({
  records: loadStoredState(),
}))

export const operationRegistrySnapshot = (): { records: OperationRegistryState; now: number } => ({
  records: useOperationCapabilities.getState().records,
  now: Date.now(),
})

export const ingestCatalogForProvider = (providerId: string, models: DiscoveredModel[]) => {
  const now = Date.now()
  const records = ingestCatalogMetadata(useOperationCapabilities.getState().records, providerId, models, now)
  useOperationCapabilities.setState({ records })
  persistState(records)
}

export const recordImageGenerationOutcome = (
  providerId: string,
  modelId: string,
  outcome: { ok: boolean; kind?: string; endpoint?: string; detail?: string }
) => {
  if (!providerId || !modelId) {
    return
  }
  const now = Date.now()
  let records = useOperationCapabilities.getState().records
  if (outcome.ok) {
    records = recordOperationPositive(records, providerId, modelId, 'image.generation', outcome.endpoint, now)
  } else if (outcome.kind === 'model') {
    records = recordOperationNegative(records, providerId, modelId, 'image.generation', outcome.detail, now)
  } else {
    return
  }
  useOperationCapabilities.setState({ records })
  persistState(records)
}

export const invalidateProviderCapabilities = (providerId: string) => {
  const records = purgeProviderRecords(useOperationCapabilities.getState().records, providerId)
  if (records !== useOperationCapabilities.getState().records) {
    useOperationCapabilities.setState({ records })
    persistState(records)
  }
}

const CHAT_MODEL_REJECTION_RE =
  /unsupported model|model not (?:found|exist|supported|available)|not a (?:supported|valid|chat) model|invalid model|unknown model|no such model|model does not exist/i

export const classifyChatErrorKind = (message: string | null | undefined): 'model' | 'other' =>
  message && CHAT_MODEL_REJECTION_RE.test(message) ? 'model' : 'other'

export const recordChatCompletionOutcome = (
  providerId: string,
  modelId: string,
  outcome: { ok: boolean; status?: number; message?: string | null }
) => {
  if (!providerId || !modelId) {
    return
  }
  const now = Date.now()
  let records = useOperationCapabilities.getState().records
  if (outcome.ok) {
    records = recordOperationPositive(records, providerId, modelId, 'chat.completion', undefined, now)
  } else if (outcome.status === 400 && classifyChatErrorKind(outcome.message) === 'model') {
    records = recordOperationNegative(records, providerId, modelId, 'chat.completion', outcome.message ?? undefined, now)
  } else {
    return
  }
  useOperationCapabilities.setState({ records })
  persistState(records)
}

export const isChatModelProviderRejected = (
  providerId: string,
  modelId: string,
  now = Date.now()
): boolean => {
  const record = effectiveOperationRecord(
    useOperationCapabilities.getState().records,
    providerId,
    modelId,
    'chat.completion',
    now
  )
  return record?.status === 'unsupported'
}
