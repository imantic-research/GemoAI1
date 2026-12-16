import {
  resolveReasoningCapabilities,
  supportsThinking,
  type EffortLevel,
} from '../reasoning/capabilities.js'
import type { ModelReasoningCapabilities } from '../reasoning/types.js'
import { getActiveProvider, getModelInfoIn, useProviders } from './store.js'
import { classifyModelModality, isChatCapableModel } from './modelModality.js'
import { cachedVisionVerdict } from './visionProbe.js'
import type { DiscoveredModel, ProviderContext } from './types.js'
import { listModels } from '../api/openai.js'
import { ApiError } from '../api/client.js'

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
  return {
    providerId: provider?.id ?? '',
    modelId,
    familyMatch: caps.family !== 'unknown' ? caps.family : undefined,
    reasoning,
    reasoningEfforts: efforts,
    thinkingDisable: describeThinkingDisable(caps),
    toolCalling: modelSupportsTools(modelId) === true ? 'supported' : modelSupportsTools(modelId) === false ? 'unsupported' : 'unknown',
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

/** الأدوات: مجرّبة حقيقة في المصفوفة لعمليات موديلات محددة، وإلا unknown (لا نفترض) */
const TOOL_TESTED: Record<string, boolean> = {
  'glm-5.3': true,
  'sage-a1.5-taiyi': false, // صرّح الجدول برفض tools — server-receipt
  'kimi-k3.1-pro': true,
  'qwen3.8-27b': true,
  'agents-a1': true,
  'atria-dawn': true,
  'sage-a1.5': true,
  'intern-s2': true,
  'deepseek-v4.1-flash-1017': true,
}
const modelSupportsTools = (modelId: string): boolean | null => {
  const known = TOOL_TESTED[modelId.toLowerCase()]
  if (known !== undefined) {
    return known
  }
  return null // unknown — لا دليل
}

export type DiscoveryOutcome = {
  ok: boolean
  /** تمييز صريح بين فشل الشبكة / المصادقة / API غير مدعوم / طلب خاطئ */
  reason?: 'network' | 'auth' | 'unsupported' | 'bad-request' | 'empty'
  models: DiscoveredModel[]
  /** الموديلات القابلة للاستخدام فعلًا (ready=true) مقابل المعروضة فقط */
  usable: DiscoveredModel[]
  displayOnly: DiscoveredModel[]
  error?: string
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

export const discoverModels = async (
  context: ProviderContext,
  signal?: AbortSignal
): Promise<DiscoveryOutcome> => {
  try {
    const { models, error } = await listModels(context, signal)
    if (error) {
      return {
        ok: false,
        reason: classifyDiscoveryFailure(error),
        models: [],
        usable: [],
        displayOnly: [],
        error: error.message,
      }
    }
    const usable = models.filter((m) => m.ready !== false)
    const displayOnly = models.filter((m) => m.ready === false)
    if (models.length === 0) {
      return { ok: false, reason: 'empty', models: [], usable: [], displayOnly: [], error: 'empty model list' }
    }
    return { ok: true, models, usable, displayOnly }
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

export type ProviderDiagnosticsReport = {
  providerId: string
  providerName: string
  checks: DiagnosticCheck[]
  overall: 'ok' | 'degraded' | 'error'
  at: number
}

/** تشخيص مزوّد: اتصال / اكتشاف / جاهزية الموديل الافتراضي — بما تسمح به البيئة */
export const runProviderDiagnostics = async (
  context: ProviderContext,
  options?: { signal?: AbortSignal }
): Promise<ProviderDiagnosticsReport> => {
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
    checks.push({
      name: 'connection+auth',
      ok: false,
      detail: reasonLabels[discovery.reason ?? 'network'] ?? 'unknown failure',
    })
  }
  const provider = useProviders.getState().providers.find((p) => p.id === context.id)
  const defaultModel = provider?.defaultModel ?? null
  if (provider && defaultModel) {
    const has = provider.models.some((m) => m.id === defaultModel)
    checks.push({
      name: 'default model registered',
      ok: has,
      detail: has ? defaultModel : `${defaultModel} not in registry`,
    })
  }
  const failed = checks.filter((c) => !c.ok).length
  return {
    providerId: context.id,
    providerName: context.name,
    checks,
    overall: failed === 0 ? 'ok' : failed === checks.length ? 'error' : 'degraded',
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
