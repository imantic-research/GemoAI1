import type { ChatModel } from '../api/types.js'
import { useProviders, getActiveModelEffort, getActiveModelId, getActiveProvider, getModelInfoIn } from '../providers/store.js'
import { resolveReasoningCapabilities, type EffortLevel } from '../reasoning/capabilities.js'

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
  const context = { providerKind: provider.kind, baseUrl: provider.baseUrl }
  const capabilities = resolveReasoningCapabilities({
    providerId: provider.id,
    ...context,
    model: modelInfo ?? { id: modelId },
  })
  const effort = thinking
    ? resolveSnapshotEffort(provider.id, modelId, options?.effort ?? getActiveModelEffort(), context)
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
      reasoningSupported: thinking && capabilities.supportsThinking,
      toolCalling: 'unknown',
    },
    createdAt: Date.now(),
  }
}

/** قصّ الجهد على الموديل المحدد (لحظة الالتقاط) — متوافق مع getSupportedEfforts نفسها */
export const resolveSnapshotEffort = (
  providerId: string,
  modelId: string,
  effort: EffortLevel | undefined,
  context?: { providerKind?: string; baseUrl?: string }
): EffortLevel | undefined => {
  if (effort === undefined) {
    return undefined
  }
  const supported = resolveReasoningCapabilities({
    providerId,
    providerKind: context?.providerKind,
    baseUrl: context?.baseUrl,
    model: { id: modelId },
  }).efforts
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
  const legacyContext = { providerKind: provider.kind, baseUrl: provider.baseUrl }
  const legacyCaps = resolveReasoningCapabilities({
    providerId: provider.id,
    ...legacyContext,
    model: getModelInfoIn(provider, legacyModelId) ?? { id: legacyModelId },
  })
  const snapshot: RequestSnapshot = {
    schemaVersion: REQUEST_SNAPSHOT_SCHEMA_VERSION,
    providerId: provider.id,
    modelId: legacyModelId,
    thinking: legacyThinking,
    ...(legacyThinking
      ? (() => {
          const effort = resolveSnapshotEffort(
            provider.id,
            legacyModelId,
            getActiveModelEffort(),
            legacyContext
          )
          return effort ? { effort } : {}
        })()
      : {}),
    providerConfigVersion: `${provider.id}@${provider.modelsFetchedAt ?? 0}`,
    capabilitySnapshot: {
      contextLength: getModelInfoIn(provider, legacyModelId)?.contextLength ?? null,
      maxOutputTokens: getModelInfoIn(provider, legacyModelId)?.maxOutputTokens ?? null,
      reasoningSupported: legacyThinking && legacyCaps.supportsThinking,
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
