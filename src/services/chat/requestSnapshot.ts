import type { ChatModel } from '../api/types.js'
import { useProviders, getActiveModelEffort, getActiveModelId, getActiveProvider, getModelInfoIn } from '../providers/store.js'
import { getSupportedEfforts, type EffortLevel } from '../providers/capabilities.js'

export const REQUEST_SNAPSHOT_SCHEMA_VERSION = 1

export type RequestSnapshot = {
  /** إصدار العقد؛ الترقيات المستقبلية تهاجر عبر نفس الحقل */
  schemaVersion: number
  /** المزوّد الحقيقي الذي أُرسلت إليه الرسالة (id سجل المزوّد في Providers registry) */
  providerId: string
  /** الموديل الحقيقي للرسالة */
  modelId: string
  /** حالة Thinking لحظة الإرسال (التي كان يحملها الرسالة نفسها) */
  thinking: boolean
  /** Effort الملائم لذلك الموديل لحظة الإرسال (بعد القصّ على ما يدعمه)؛ undefined = لا يُرسل */
  effort?: EffortLevel
  /** إصدار بيانات المزوّد المُستخدمة للتفسير (مباشرة وقت الإنشاء؛ للتشخيص فقط) */
  providerConfigVersion?: string
  /** لقطة قدرات الموديل وقت الإرسال (نافذة السياق/الأدوات) — للحد فقط، لا للثقة المطلقة */
  capabilitySnapshot?: {
    contextLength?: number | null
    maxOutputTokens?: number | null
    reasoningSupported: boolean
    toolCalling: 'supported' | 'unsupported' | 'unknown'
  }
  createdAt: number
}

/** التقاط اللقطة من الحالة الحية — يُستدعى مرة واحدة عند إنشاء الطلب (createReply لحظة الإرسال) */
export const captureRequestSnapshot = (options?: {
  thinking: boolean
  effort?: EffortLevel
}): RequestSnapshot => {
  const provider = getActiveProvider()
  const modelId = getActiveModelId()
  const modelInfo = getModelInfoIn(provider, modelId)
  const thinking = options?.thinking === true
  const effort = thinking
    ? resolveSnapshotEffort(provider.id, modelId, options?.effort ?? getActiveModelEffort())
    : undefined
  return {
    schemaVersion: REQUEST_SNAPSHOT_SCHEMA_VERSION,
    providerId: provider.id,
    modelId,
    thinking,
    ...(effort ? { effort } : {}),
    providerConfigVersion: `${provider.id}@${provider.modelsFetchedAt ?? 0}`,
    capabilitySnapshot: {
      contextLength: modelInfo?.contextLength ?? null,
      maxOutputTokens: modelInfo?.maxOutputTokens ?? null,
      reasoningSupported: thinking && getSupportedEfforts(provider.id, modelInfo ?? { id: modelId }).length > 0,
      toolCalling: 'unknown',
    },
    createdAt: Date.now(),
  }
}

/** قصّ الجهد على الموديل المحدد (لحظة الالتقاط) — متوافق مع getSupportedEfforts نفسها */
export const resolveSnapshotEffort = (
  providerId: string,
  modelId: string,
  effort: EffortLevel | undefined
): EffortLevel | undefined => {
  if (effort === undefined) {
    return undefined
  }
  const supported = getSupportedEfforts(providerId, { id: modelId })
  return supported.includes(effort) ? effort : undefined
}

export type ResolvedRequestTarget = {
  snapshot: RequestSnapshot
  /** true = لقطة مُشتقة من رسالة قديمة بلا عقد كامل (للتشخيص والاختبارات) */
  legacy: boolean
}

export const deriveSnapshotFromMessage = (message: {
  model: ChatModel | null
  thinking?: boolean
  createdAt: number
}): ResolvedRequestTarget => {
  const legacyThinking = message.thinking === true
  const legacyModelId = message.model ?? getActiveModelId()
  const activeProvider = getActiveProvider()
  const owner = findProviderOwningModel(legacyModelId)
  const provider = owner ?? activeProvider
  const snapshot: RequestSnapshot = {
    schemaVersion: REQUEST_SNAPSHOT_SCHEMA_VERSION,
    providerId: provider.id,
    modelId: legacyModelId,
    thinking: legacyThinking,
    ...(legacyThinking
      ? (() => {
          const effort = resolveSnapshotEffort(provider.id, legacyModelId, getActiveModelEffort())
          return effort ? { effort } : {}
        })()
      : {}),
    providerConfigVersion: `${provider.id}@${provider.modelsFetchedAt ?? 0}`,
    capabilitySnapshot: {
      contextLength: getModelInfoIn(provider, legacyModelId)?.contextLength ?? null,
      maxOutputTokens: getModelInfoIn(provider, legacyModelId)?.maxOutputTokens ?? null,
      reasoningSupported:
        legacyThinking && getSupportedEfforts(provider.id, { id: legacyModelId }).length > 0,
      toolCalling: 'unknown',
    },
    createdAt: message.createdAt,
  }
  return { snapshot, legacy: !owner || message.model === null }
}

/** أول مزوّد مسجّل يملك هذا الموديل (تفسير رسالة قديمة بلا snapshot) */
export const findProviderOwningModel = (modelId: string): ReturnType<typeof getActiveProvider> | null => {
  for (const provider of useProviders.getState().providers) {
    if (provider.models.some((model) => model.id === modelId)) {
      return provider
    }
  }
  return null
}

export const resolveSnapshotProvider = (
  snapshot: Pick<RequestSnapshot, 'providerId' | 'modelId'>,
): ReturnType<typeof getActiveProvider> => {
  if (snapshot.providerId) {
    const byId = useProviders.getState().providers.find((p) => p.id === snapshot.providerId)
    if (byId) {
      return byId
    }
  }
  return findProviderOwningModel(snapshot.modelId) ?? getActiveProvider()
}

export const resolveRequestEffort = (
  message: { requestSnapshot?: RequestSnapshot },
  derived: RequestSnapshot,
  liveEffort: EffortLevel | undefined
): EffortLevel | undefined =>
  message.requestSnapshot !== undefined ? derived.effort : (derived.effort ?? liveEffort)

/** لقطة صريحة من Checkpoint (Resume): المزوّد/الموديل/الجهد/التفكير الأصليون للمهمة نفسها */
export const snapshotFromCheckpoint = (checkpoint: {
  providerId: string
  modelId: string
  savedAt: number
  thinking?: boolean
  effort?: string
}): ResolvedRequestTarget => {
  const thinking = checkpoint.thinking === true
  const provider = resolveSnapshotProvider({ providerId: checkpoint.providerId, modelId: checkpoint.modelId })
  const checkpointEffort = checkpoint.effort
  const clampedEffort =
    thinking && checkpointEffort
      ? resolveSnapshotEffort(provider.id, checkpoint.modelId, checkpointEffort as EffortLevel)
      : undefined
  return {
    snapshot: {
      schemaVersion: REQUEST_SNAPSHOT_SCHEMA_VERSION,
      providerId: checkpoint.providerId,
      modelId: checkpoint.modelId,
      thinking,
      ...(clampedEffort ? { effort: clampedEffort } : {}),
      providerConfigVersion: `${provider.id}@${provider.modelsFetchedAt ?? 0}`,
      capabilitySnapshot: {
        contextLength: getModelInfoIn(provider, checkpoint.modelId)?.contextLength ?? null,
        maxOutputTokens: getModelInfoIn(provider, checkpoint.modelId)?.maxOutputTokens ?? null,
        reasoningSupported: thinking && getSupportedEfforts(provider.id, { id: checkpoint.modelId }).length > 0,
        toolCalling: 'unknown',
      },
      createdAt: checkpoint.savedAt,
    },
    legacy: checkpoint.thinking === undefined,
  }
}

/** التحقق من صلاحية Checkpoint للاستئناف (منع استئناف متعارض) */
export const isCheckpointResumableWithSnapshot = (checkpoint: {
  taskId: string
  sessionId: string
  agentTrail: unknown[]
  status: string
  expiresAt?: number
  savedAt: number
}): { ok: boolean; reason?: string } => {
  if (checkpoint.status === 'done' || checkpoint.status === 'superseded') {
    return { ok: false, reason: `checkpoint status "${checkpoint.status}" is not resumable` }
  }
  if (!Array.isArray(checkpoint.agentTrail) || checkpoint.agentTrail.length === 0) {
    return { ok: false, reason: 'empty agent trail — nothing to resume' }
  }
  const expiresAt = checkpoint.expiresAt ?? checkpoint.savedAt + 7 * 24 * 60 * 60 * 1000
  if (expiresAt < Date.now()) {
    return { ok: false, reason: 'checkpoint expired' }
  }
  return { ok: true }
}
