import {
  exactEffortOverride,
  getSupportedEfforts,
  isEffortUnsupported,
  supportsThinking,
  type EffortLevel,
} from './capabilities.js'
import { getActiveProvider, getModelInfoIn, useProviders } from './store.js'
import { classifyModelModality, isChatCapableModel } from './modelModality.js'
// v1.22.2：vision 证据瀑布的第三层（live-probe 回执）
import { cachedVisionVerdict } from './visionProbe.js'
import type { DiscoveredModel, ProviderContext } from './types.js'
import { listModels } from '../api/openai.js'
import { ApiError } from '../api/client.js'

/**
 * Model Capability Registry（v1.18.4 · PHASE B · Provider Intelligence）:
 * سجل موحّد لقدرات الموديلات فوق البنية القائمة (capabilities.ts المصفوفة
 * + بيانات /models المكتشفة) — لا نظام منافس، بل طبقة استعلام واحدة بمثلث
 * الحقيقة الصريح:
 *
 *   'supported'   : مصدر موثوق يثبت القدرة (مصفوفة مجربة / بيانات مزوّد /
 *                   رد فعل خادم مؤكدًا)؛
 *   'unsupported' : مصدر موثوق يثبت انعدامها (رد 400 صريح / جدول الرفض)؛
 *   'unknown'     : لا دليل بأي اتجاه — لا يُحوَّل إلى supported بمجرد الاسم.
 *
 * المصادر (تُدمج بالترتيب): جدول effort الحقيقي → effortUnsupported (رد خادم)
 * → بيانات modalities/context من /models → استدلال عائلي محافظ (صريح المصدر).
 */

export type CapabilityStatus = 'supported' | 'unsupported' | 'unknown'

export type ModelCapabilityReport = {
  providerId: string
  modelId: string
  /** اسم عائلة الموديل إن مُطابق (للتشخيص فقط — ليس دليلًا كافيًا وحده) */
  familyMatch?: string
  reasoning: CapabilityStatus
  reasoningEfforts: EffortLevel[]
  /** Dialect تعطيل التفكير الخاصة بالمزوّد (انظر dialects) */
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
  | 'effort-matrix' // مصفوفة v1.0.4 المجربة طلبًا بطلبًا
  | 'server-receipt' // رد خادم مؤكد (markEffortUnsupported)
  | 'models-endpoint' // بيانات /models المكتشفة (modalities/context/usage)
  | 'family-inference' // استدلال عائلي صريح (GLM/Kimi/DeepSeek معروفة بالتفكير)
  | 'none' // لا دليل — unknown

export type ModelDiagnostics = { sources: Partial<Record<keyof ModelCapabilityReport, CapabilitySource>> }

// ---------- استدلال عائلي محافظ (مُعلن كمصدر family-inference لا كحقيقة) ----------

const FAMILY_RULES: { re: RegExp; family: string; reasoning: CapabilityStatus }[] = [
  { re: /^(glm-?5|glm-[4-9](\.[5-9])?)/i, family: 'glm', reasoning: 'supported' },
  { re: /^kimi/i, family: 'kimi', reasoning: 'supported' },
  { re: /^deepseek/i, family: 'deepseek', reasoning: 'supported' },
  { re: /^(o[134](-|$)|gpt-5|gpt-6)/i, family: 'openai-reasoning', reasoning: 'supported' },
  { re: /^qwen3/i, family: 'qwen3', reasoning: 'supported' },
  { re: /^(llama|mistral|mixtral)/i, family: 'non-reasoning', reasoning: 'unsupported' },
  { re: /^(deepseek-chat|glm-4(-air|-flash)?)/i, family: 'non-reasoning', reasoning: 'unsupported' },
]

const familyOf = (modelId: string): { family: string; reasoning: CapabilityStatus } | null => {
  for (const rule of FAMILY_RULES) {
    if (rule.re.test(modelId)) {
      return { family: rule.family, reasoning: rule.reasoning }
    }
  }
  return null
}

// ---------- السجل الموحّد ----------

/** تقرير قدرات موحّد لموديل داخل مزوّد محدد (مثلث الحقيقة مع مصدر كل قدرة) */
export const getModelCapabilities = (
  provider: { id: string; kind: string } | undefined,
  model: { id: string; outputModalities?: string[]; inputModalities?: string[]; contextLength?: number | null; maxOutputTokens?: number | null; streaming?: boolean },
  diagnostics?: ModelDiagnostics
): ModelCapabilityReport => {
  const modelId = model.id
  const efforts = getSupportedEfforts(provider?.id ?? '', { id: modelId, outputModalities: model.outputModalities })
  const family = familyOf(modelId)
  const inputs = model.inputModalities ?? []
  const outputs = model.outputModalities ?? []
  // مثلث الحقيقة الصارم (v1.18.4):
  // - جهود مثبتة (مصفوفة/بيانات) → supported؛
  // - رد خادم مؤكد بالرفض أو تصريح المصفوفة برفض كل الجهود → unsupported؛
  // - DeepSeek dialect (kind معروف) → supported (لهجته الحقيقية thinking param)؛
  // - أي شيء آخر (استدلال الاسم وحده) → unknown — لا يُرقّى لـ supported بمجرد الاسم.
  const declared = exactEffortOverride(modelId)
  const reasoning: CapabilityStatus =
    declared !== undefined || isEffortUnsupported(provider?.id ?? '', modelId)
      ? efforts.length > 0
        ? 'supported' // مصفوفة/قاعدة عائلية مثبتة أو رد خادم مؤكد
        : 'unsupported' // تصريح صريح برفض كل الجهود (server-receipt / جدول)
      : 'unknown' // لا دليل بأي اتجاه — الجهود الافتراضية الثلاثة ليست دليلًا
  const note = (key: keyof ModelCapabilityReport, source: CapabilitySource) => {
    if (diagnostics?.sources) {
      diagnostics.sources[key] = source
    }
  }
  note('reasoning', efforts.length > 0 ? 'effort-matrix' : 'family-inference')
  // v1.22.2：vision 的证据瀑布（用户规格「图片说模型不支持」根修）——
  // 1) models-endpoint 元数据（原逻辑）；
  // 2) MiMo 官方家族表（classifyModelModality 的 official-docs 证据：mimo pro/flash
  //    本来就是多模态家族 —— 新端点 /models 不返回模态元数据时零延迟补齐）；
  // 3) live-probe 回执（visionProbe 缓存的真实服务器证据，懒触发）。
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
    familyMatch: family?.family,
    reasoning,
    reasoningEfforts: efforts,
    thinkingDisable: thinkingDisableDialect(provider),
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

/**
 * v1.22.2：vision 的单一权威判定（引擎与 UI 共用）——
 * 返回 { active, source }：active = 该模型可以真实收到图片；source = 判定依据。
 * 这是 engine.ts 图片门与 ModelSelector 徽章的唯一真源：
 * 元数据 → MiMo 官方家族 → live-probe 回执（证据瀑布，绝不无证据断言）。
 */
export const visionEvidenceOf = (
  provider: { id: string; kind: string } | undefined,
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

/** هل نمط تعطيل التفكير لهذا المزوّد معروف (Dialect خاص لا يُفترض للجميع) */
export const thinkingDisableDialect = (provider: { kind: string } | undefined): string =>
  provider?.kind === 'openai'
    ? 'omit reasoning_effort (OpenAI-compatible: sending nothing = no thinking request)'
    : 'conservative: omit all reasoning parameters'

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

// ---------- Provider Dialect Adapter (كل مزوّد له لهجته الحقيقية) ----------

export type ProviderDialect = {
  /** كيف يُفعّل التفكير */
  thinkingOn: (effort?: EffortLevel) => Record<string, unknown>
  /** كيف يُعطّل (لا معاملات تفعيل إطلاقًا) */
  thinkingOff: () => Record<string, unknown>
  /** تمرير Tool Calls */
  toolsParam: (tools: unknown[]) => Record<string, unknown>
  /** طلب JSON (Structured Output) — only if actually supported */
  jsonParam?: (json: boolean) => Record<string, unknown>
  /** قراءة Usage من الاستجابة/الاستثناءات */
  usageFromStream: 'stream_options.include_usage'
}

/**
 * Dialect لكل نوع مزوّد مسجّل فعليًا في المشروع ('openai')。
 * مبدأ أساسي: لا تفرض لهجة مزوّد على آخر — كل ما ليس معروفًا يبقى محافظًا
 * (لا معاملات غير مدعومة). openai-compatible هي reasoning_effort.
 * المزوّدون المجهولون: صفر معاملات إضافية.
 */
export const dialectFor = (kind: string): ProviderDialect => {
  switch (kind) {
    case 'openai':
      return {
        thinkingOn: (effort) => (effort ? { reasoning_effort: effort } : {}),
        thinkingOff: () => ({}), // لا معاملات — حذف كامل
        toolsParam: (tools) => (tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
        jsonParam: (json) => (json ? { response_format: { type: 'json_object' } } : {}),
        usageFromStream: 'stream_options.include_usage',
      }
    default:
      // مزوّد مجهول النوع: محافظ — لا نرسل أي معامل غير معروف
      return {
        thinkingOn: () => ({}),
        thinkingOff: () => ({}),
        toolsParam: () => ({}),
        usageFromStream: 'stream_options.include_usage',
      }
  }
}

// ---------- Model Discovery (تحصين v1.18.4) ----------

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

/**
 * اكتشاف الموديلات لِمزوّد معروف — بحدود صريحة:
 * - القائمة اليدوية للمستخدم (custom/defaultModel) لا تُستبدل بنتائج غير مكتملة؛
 * - فشل الاكتشاف لا يمس القائمة المحفوظة إطلاقًا؛
 * - ready=false يميّز المعروض فقط عن القابل للاستخدام.
 */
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

// ---------- Provider Diagnostics (قياس حقيقي، لا مجرد نجاح HTTP) ----------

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
  // 1) اكتشاف الموديلات (يدمج الاتصال + المصادقة + البنية)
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
  // 2) سجل المزوّد: الموديل الافتراضي موجود؟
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

// ---------- سجل القدرات للموديل النشط (واجهة موحّدة أعلى capabilities) ----------

export const getActiveModelCapabilities = (): ModelCapabilityReport | null => {
  const provider = getActiveProvider()
  // v1.22.0：回退取第一个可对话模型（models[0] 可能是 ASR/TTS 家族）
  const modelId = provider.defaultModel ?? provider.models.find((m) => isChatCapableModel(m))?.id
  if (!modelId) return null
  const info = getModelInfoIn(provider, modelId)
  return getModelCapabilities(provider, info ?? { id: modelId })
}

/** SupportsThinking الموحّد (لكل الموديلات) — مع provider/mInfo الحقيقيين */
export const modelSupportsThinking = (
  provider: { id: string; kind: string } | undefined,
  model: { id: string; outputModalities?: string[] } | undefined
): boolean => supportsThinking(provider, model)
