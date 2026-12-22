import {
  resolveReasoningCapabilities,
  supportsThinking,
  type EffortLevel,
} from '../reasoning/capabilities.js'
import type { ModelReasoningCapabilities } from '../reasoning/types.js'
import { getActiveProvider, getModelInfoIn } from './store.js'
import { classifyModelModality, isChatCapableModel } from './modelModality.js'
import { cachedVisionVerdict } from './visionProbe.js'
import type { DiscoveredModel, ProviderContext } from './types.js'
import { listModels, providerProxyCall, verifyOpenAIKey } from '../api/openai.js'
import { ApiError } from '../api/client.js'
import { resolveModelCapabilities } from './core/modelCapabilities.js'
import type { ModelCapabilities } from './core/contracts.js'

export type CapabilityStatus = 'supported' | 'unsupported' | 'unknown'

export type ModelCapabilityReport = {
  providerId: string
  modelId: string
  /** اسم عائلة الموديل إن طابق (للتشخيص فقط — ليس دليلًا كافيًا وحده) */
  familyMatch?: string
  reasoning: CapabilityStatus
  reasoningEfforts: EffortLevel[]
  /** وصف حقل تعطيل التفكير الفعلي لهذا الموديل */
  thinkingDisable: string
  toolCalling: CapabilityStatus
  parallelToolCalls: CapabilityStatus
  vision: CapabilityStatus
  imageInput: string[]
  audioInput: CapabilityStatus
  audioOutput: CapabilityStatus
  videoInput: CapabilityStatus
  jsonMode: CapabilityStatus
  contextWindow: number | null
  maxOutput: number | null
  streaming: CapabilityStatus
  usage: CapabilityStatus
  /** The canonical ten-axis capability contract for this model. */
  capabilities: ModelCapabilities
}

/** مصادر القدرة — تُخزن مع كل تقرير للتشخيص (لا ادّعاء بلا مصدر) */
export type CapabilitySource =
  | 'effort-matrix'
  | 'server-receipt' // رد خادم مؤكد (markEffortUnsupported)
  | 'models-endpoint' // بيانات /models المكتشفة (modalities/context/usage)
  | 'family-inference' // استدلال عائلي صريح (GLM/Kimi/DeepSeek معروفة بالتفكير)
  | 'none' // لا دليل — unknown

export type ModelDiagnostics = { sources: Partial<Record<keyof ModelCapabilityReport, CapabilitySource>> }

type ProviderLike = { id: string; kind: string; baseUrl?: string }
type ModelLike = {
  id: string
  outputModalities?: string[]
  inputModalities?: string[]
  contextLength?: number | null
  maxOutputTokens?: number | null
  streaming?: boolean
}

const reasoningCapsOf = (provider: ProviderLike | undefined, model: ModelLike) =>
  resolveReasoningCapabilities({
    providerId: provider?.id,
    providerKind: provider?.kind,
    baseUrl: provider?.baseUrl,
    model,
  })

const describeThinkingDisable = (caps: ModelReasoningCapabilities): string => {
  if (!caps.supportsThinking) {
    return 'not applicable (model has no reasoning mode)'
  }
  if (!caps.canDisable) {
    return 'no off switch (model always reasons; constraint shown in UI)'
  }
  switch (caps.offStrategy) {
    case 'none-effort':
      return 'reasoning_effort: "none"'
    case 'thinking-disabled':
      return 'thinking: { type: "disabled" }'
    case 'enable-thinking-false':
      return 'enable_thinking: false'
    case 'omit':
      return 'omit reasoning fields (provider default is non-thinking)'
    default:
      return 'unknown'
  }
}

/** تقرير قدرات موحّد لموديل داخل مزوّد محدد (مثلث الحقيقة مع مصدر كل قدرة) */
export const getModelCapabilities = (
  provider: ProviderLike | undefined,
  model: ModelLike,
  diagnostics?: ModelDiagnostics
): ModelCapabilityReport => {
  const modelId = model.id
  // One resolver owns reasoning facts: the report mirrors the controller.
  const caps = reasoningCapsOf(provider, model)
  const efforts = [...caps.efforts]
  const inputs = model.inputModalities ?? []
  const outputs = model.outputModalities ?? []
  const reasoning: CapabilityStatus = caps.supportsThinking
    ? 'supported'
    : caps.source === 'unknown'
      ? 'unknown'
      : 'unsupported'
  const note = (key: keyof ModelCapabilityReport, source: CapabilitySource) => {
    if (diagnostics?.sources) {
      diagnostics.sources[key] = source
    }
  }
  note('reasoning', caps.source === 'unknown' ? 'none' : 'effort-matrix')
  const metadataVision = inputs.includes('image')
  const familyProfile = classifyModelModality(model)
  const familyVision = familyProfile.inputs.includes('vision-input')
  const probeVerdict = cachedVisionVerdict(provider?.id ?? '', modelId)
  const vision: CapabilityStatus = metadataVision
    ? 'supported'
    : familyVision
      ? 'supported'
      : probeVerdict === 'supported'
        ? 'supported'
        : probeVerdict === 'unsupported'
          ? 'unsupported'
          : 'unknown'
  const visionSource: CapabilitySource = metadataVision
    ? 'models-endpoint'
    : familyVision
      ? 'family-inference'
      : probeVerdict === 'supported' || probeVerdict === 'unsupported'
        ? 'server-receipt'
        : 'none'
  note('vision', visionSource)
  const canonical = resolveModelCapabilities({
    provider,
    model: { ...model, id: modelId },
    reasoning,
    vision,
  })
  return {
    providerId: provider?.id ?? '',
    modelId,
    familyMatch: caps.family !== 'unknown' ? caps.family : undefined,
    reasoning,
    reasoningEfforts: efforts,
    thinkingDisable: describeThinkingDisable(caps),
    toolCalling: canonical.capabilities.toolCalling,
    parallelToolCalls: 'unknown',
    vision,
    imageInput:
      metadataVision || familyVision || probeVerdict === 'supported'
        ? ['image_url (base64 data URL / http URL)']
        : [],
    audioInput: inputs.includes('audio') ? 'supported' : 'unknown',
    audioOutput: outputs.includes('audio') ? 'supported' : 'unknown',
    videoInput: inputs.includes('video') ? 'supported' : 'unknown',
    jsonMode: 'unknown',
    contextWindow: model.contextLength ?? null,
    maxOutput: model.maxOutputTokens ?? null,
    streaming: model.streaming !== false ? 'supported' : 'unsupported',
    usage: 'supported',
    capabilities: canonical.capabilities,
  }
}

export const visionEvidenceOf = (
  provider: { id: string; kind: string; baseUrl?: string } | undefined,
  model: { id: string; inputModalities?: string[]; outputModalities?: string[] }
): { active: boolean; source: CapabilitySource; status: CapabilityStatus } => {
  const diagnostics: ModelDiagnostics = { sources: {} }
  const report = getModelCapabilities(provider, model, diagnostics)
  return {
    active: report.vision === 'supported',
    source: diagnostics.sources.vision ?? 'none',
    status: report.vision,
  }
}

/** وصف حقل التعطيل من نفس المتحكم — لا مصفوفة مزوّدين ثانية هنا. */
export const thinkingDisableDialect = (
  provider: ProviderLike | undefined,
  model: ModelLike = { id: '' }
): string => describeThinkingDisable(reasoningCapsOf(provider, model))


export type DiscoveryOutcome = {
  ok: boolean
  /** تمييز صريح بين فشل الشبكة / المصادقة / API غير مدعوم / طلب خاطئ */
  reason?: 'network' | 'auth' | 'unsupported' | 'bad-request' | 'empty'
  models: DiscoveredModel[]
  /** الموديلات القابلة للاستخدام فعلًا (ready=true) مقابل المعروضة فقط */
  usable: DiscoveredModel[]
  displayOnly: DiscoveredModel[]
  error?: string
  /** عند reason='unsupported': هل المفتاح نفسه صالح (اختبار /chat)؟ غير موجود إن لم يُتحقق. */
  authOk?: boolean
}

/** تصنيف فشل اكتشاف الموديلات (تمييز صريح — لا يُبتلع في "فشل عام") */
export const classifyDiscoveryFailure = (error: unknown): DiscoveryOutcome['reason'] => {
  if (error instanceof ApiError) {
    if (error.kind === 'network') return 'network'
    if (error.status === 401 || error.status === 403) return 'auth'
    if (error.status === 404) return 'unsupported'
    if (error.status === 400 || error.status === 422) return 'bad-request'
    return 'unsupported'
  }
  return 'network'
}

/** Upstream HTTP status → discovery failure class (status 0 = never reached upstream). */
const reasonFromHttpStatus = (status: number): NonNullable<DiscoveryOutcome['reason']> => {
  if (status === 0) return 'network'
  if (status === 401 || status === 403) return 'auth'
  if (status === 404 || status === 405) return 'unsupported'
  if (status === 400 || status === 422) return 'bad-request'
  return 'unsupported'
}

const outcomeFromModels = (models: DiscoveredModel[]): DiscoveryOutcome => {
  const usable = models.filter((m) => m.ready !== false)
  const displayOnly = models.filter((m) => m.ready === false)
  if (models.length === 0) {
    return { ok: false, reason: 'empty', models: [], usable: [], displayOnly: [], error: 'empty model list' }
  }
  return { ok: true, models, usable, displayOnly }
}

/**
 * Auth-only check used when a provider is reachable but has no /models list:
 * verify mode falls back to a tiny chat probe on the server side.
 * Returns null when the outcome is inconclusive (both proxy and direct are unreachable).
 */
const probeAuthOnly = async (
  context: ProviderContext,
  signal?: AbortSignal
): Promise<boolean | null> => {
  try {
    const proxied = await providerProxyCall(context, 'verify', signal)
    if (proxied) {
      return proxied.ok
    }
  } catch (error) {
    if (error instanceof ApiError && error.serverType === 'auth_session') {
      return false
    }
  }
  const authError = await verifyOpenAIKey(context, signal)
  if (!authError) {
    return true
  }
  return authError.kind === 'network' ? null : false
}

export const discoverModels = async (
  context: ProviderContext,
  signal?: AbortSignal
): Promise<DiscoveryOutcome> => {
  // Server-side discovery first: the same-origin proxy is not subject to
  // browser CORS, so "network failure (unreachable)" now means the server
  // really could not reach the upstream — never a blocked preflight.
  try {
    const proxied = await providerProxyCall(context, 'models', signal)
    if (proxied) {
      if (proxied.ok) {
        return outcomeFromModels(proxied.models ?? [])
      }
      const reason = reasonFromHttpStatus(proxied.status)
      const failure: DiscoveryOutcome = {
        ok: false,
        reason,
        models: [],
        usable: [],
        displayOnly: [],
        error: proxied.message ?? `upstream ${proxied.status}`,
      }
      if (reason === 'unsupported') {
        const authOk = await probeAuthOnly(context, signal)
        if (authOk !== null) {
          failure.authOk = authOk
        }
      }
      return failure
    }
  } catch (error) {
    if (error instanceof ApiError && error.serverType === 'auth_session') {
      return {
        ok: false,
        reason: 'auth',
        models: [],
        usable: [],
        displayOnly: [],
        error: error.message,
      }
    }
    // Proxy itself unavailable (offline dev / Node tests): fall through to direct.
  }
  try {
    const { models, error } = await listModels(context, signal)
    if (error) {
      const reason = classifyDiscoveryFailure(error)
      const failure: DiscoveryOutcome = {
        ok: false,
        reason,
        models: [],
        usable: [],
        displayOnly: [],
        error: error.message,
      }
      if (reason === 'unsupported') {
        const authOk = await probeAuthOnly(context, signal)
        if (authOk !== null) {
          failure.authOk = authOk
        }
      }
      return failure
    }
    return outcomeFromModels(models)
  } catch (error) {
    return {
      ok: false,
      reason: classifyDiscoveryFailure(error),
      models: [],
      usable: [],
      displayOnly: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export type DiagnosticCheck = {
  name: string
  ok: boolean
  /** التفصيل الفعلي (بلا مفاتيح) */
  detail: string
}

/**
 * What diagnostics need to know about a provider. It is a plain record with
 * no store dependency: callers pass the provider context plus its model list.
 */
export type ProviderDiagnosticInput = ProviderContext & {
  models?: ModelLike[]
  defaultModel?: string | null
}

export type ProviderDiagnosticsReport = {
  providerId: string
  providerName: string
  checks: DiagnosticCheck[]
  overall: 'ok' | 'degraded' | 'error'
  /** Canonical ten-axis capabilities of the checked model, when one exists. */
  capabilities?: ModelCapabilities | null
  at: number
}

/** تشخيص مزوّد: اتصال / اكتشاف / جاهزية الموديل / عقد القدرات — بلا Zustand */
export const runProviderDiagnostics = async (
  input: ProviderDiagnosticInput,
  options?: { signal?: AbortSignal }
): Promise<ProviderDiagnosticsReport> => {
  const context: ProviderContext = {
    id: input.id,
    name: input.name,
    baseUrl: input.baseUrl,
    kind: input.kind,
    apiKey: input.apiKey,
  }
  const checks: DiagnosticCheck[] = []
  const discovery = await discoverModels(context, options?.signal)
  if (discovery.ok) {
    checks.push({
      name: 'connection+auth',
      ok: true,
      detail: `models endpoint reachable (${discovery.models.length} models)`,
    })
    checks.push({
      name: 'model availability',
      ok: discovery.usable.length > 0,
      detail: `${discovery.usable.length} usable, ${discovery.displayOnly.length} display-only`,
    })
  } else {
    const reasonLabels: Record<string, string> = {
      network: 'network failure (unreachable)',
      auth: 'authentication failed (401/403)',
      unsupported: 'models endpoint unsupported (404)',
      'bad-request': 'invalid request (400/422)',
      empty: 'empty model list',
    }
    if (discovery.reason === 'unsupported' && discovery.authOk === true) {
      // Reachable and the key passed the chat probe, but the host has no /models list.
      checks.push({
        name: 'connection+auth',
        ok: true,
        detail: 'reachable — /models endpoint unavailable, API key accepted (chat probe)',
      })
      const savedCount = input.models?.length ?? 0
      checks.push({
        name: 'model availability',
        ok: savedCount > 0,
        detail:
          savedCount > 0
            ? `${savedCount} saved model(s); the provider does not publish a live list`
            : 'the provider does not publish a /models list — add the model ID manually',
      })
    } else if (discovery.reason === 'unsupported' && discovery.authOk === false) {
      checks.push({
        name: 'connection+auth',
        ok: false,
        detail: 'authentication failed (401/403)',
      })
    } else {
      checks.push({
        name: 'connection+auth',
        ok: false,
        detail: reasonLabels[discovery.reason ?? 'network'] ?? 'unknown failure',
      })
    }
  }
  // Prefer the live discovered list when the caller has no saved models yet.
  const models =
    input.models && input.models.length > 0
      ? input.models
      : discovery.ok
        ? discovery.models
        : undefined
  const defaultModel = input.defaultModel ?? null
  if (models && defaultModel) {
    const has = models.some((m) => m.id === defaultModel)
    checks.push({
      name: 'default model registered',
      ok: has,
      detail: has ? defaultModel : `${defaultModel} not in registry`,
    })
  }
  let capabilities: ModelCapabilities | null = null
  const modelInfo =
    models?.find((m) => m.id === defaultModel) ?? models?.find((m) => isChatCapableModel(m))
  if (modelInfo) {
    const report = getModelCapabilities(
      { id: input.id, kind: input.kind, baseUrl: input.baseUrl },
      modelInfo
    )
    capabilities = report.capabilities
    const caps = report.capabilities
    checks.push({
      name: 'capability contract',
      ok: true,
      detail:
        `model ${modelInfo.id}: context=${caps.contextWindow ?? 'unknown'} ` +
        `maxOutput=${caps.maxOutputTokens ?? 'unknown'} vision=${caps.vision} tools=${caps.toolCalling} ` +
        `reasoning=${caps.reasoning} streaming=${caps.streaming} json=${caps.structuredOutput} ` +
        `image=${caps.imageGeneration} audio=${caps.audio} embeddings=${caps.embeddings}`,
    })
  }
  const failed = checks.filter((c) => !c.ok).length
  return {
    providerId: context.id,
    providerName: context.name,
    checks,
    overall: failed === 0 ? 'ok' : failed === checks.length ? 'error' : 'degraded',
    ...(capabilities !== null ? { capabilities } : {}),
    at: Date.now(),
  }
}

export const getActiveModelCapabilities = (): ModelCapabilityReport | null => {
  const provider = getActiveProvider()
  const modelId = provider.defaultModel ?? provider.models.find((m) => isChatCapableModel(m))?.id
  if (!modelId) return null
  const info = getModelInfoIn(provider, modelId)
  return getModelCapabilities(provider, info ?? { id: modelId })
}

/** SupportsThinking الموحّد (لكل الموديلات) — من نفس وحدة التفكير */
export const modelSupportsThinking = (
  provider: { id: string; kind: string; baseUrl?: string } | undefined,
  model: { id: string; outputModalities?: string[] } | undefined
): boolean => supportsThinking(provider, model)
