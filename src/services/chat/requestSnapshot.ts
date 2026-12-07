import type { ChatModel } from '../api/types.js'
import { useProviders, getActiveModelEffort, getActiveModelId, getActiveProvider, getModelInfoIn } from '../providers/store.js'
import { getSupportedEfforts, type EffortLevel } from '../providers/capabilities.js'

/**
 * Request Snapshot（v1.18.4 · PHASE A · Request & Thinking Integrity）：
 * عقد بيانات موحّد لحظة الإنشاء للطلب الواحد — هو مصدر الحقيقة الوحيد لِما يُرسَل فعليًا
 * خلال دورة حياة الرسالة كاملة (New / Continue / Retry / Regenerate / Resume)。
 *
 * الجذور التي يعالجها (فُحصت في v1.18.3 وأُثبتت بالكود):
 * 1. الردود القديمة كانت تخزّن model كسلسلة فقط → عند تغيير المستخدم للمزوّد النشط،
 *    تفسير الرسائل القديمة يجري على مزوّد جديد (getActiveModelInfo(modelId) يقرأ
 *    المزوّد الحالي لا مزوّد الرسالة الأصلية) — Request/Provider mismatch حقيقي.
 * 2. resumeAgentTask كان ينشئ createReply() جديدًا (إعدادات حية) بينما Checkpoint
 *    يحتفظ فعلاً بـ providerId/modelId دون استهلاك — الاستئناف كان يرسل لمزوّد
 *    مختلف عن الذي بدأ المهمة.
 * 3. clampEffortToModel/getActiveModelEffort كانا يقرآن الإعداد الحي أثناء البث —
 *    snapshot الحالة الآن يُقرأ مرة واحدة عند الإنشاء ثم يظل ثابتًا طوال الطلب.
 *
 * حدود الأمان:
 * - لا يخزّن API Keys ولا Access Tokens إطلاقًا (بيانات الاتصال تُحل من المزوّد
 *   وقت الإرسال عبر getProviderContextFor — المفتاح لا يدخل الرسالة المحفوظة).
 * - الحقول كلها اختيارية عدا schemaVersion/createdAt — الرسائل القديمة (v1.18.3-)
 *   بلا snapshot تبقى صالحة (سياسة التوافق صريحة في resolveSnapshotPolicy).
 */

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
  // الجهد: يُقصّ على ما يدعمه الموديل نفسه (لا الموديل النشط لاحقًا)؛ OFF = لا جهد إطلاقًا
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

// ---------- سياسة التوافق: رسائل قديمة بلا snapshot ----------

/**
 * v1.18.4 سياسة صريحة للرسائل القديمة (لا تخمين):
 * - رسالة قديمة (model فقط، بلا snapshot): تُفسَّر على المزوّد الذي يملك سجلًّا
 *   يحتوي ذلك الموديل؛ إن لم يوجد في أي مزوّد مسجل → مزوّد نشط + تحذير صريح
 *   في اللقطة المشتقة (legacy:true) — لا ادّعاء أنها أُرسلت له.
 * - السلوك الافتراضي مطابق لسلوك v1.18.3 تمامًا (الحفاظ على التوافق الخلفي:
 *   الرسائل القديمة لا تتغير، لا تُهاجر قسرًا، ولا تنكسر عند حقول ناقصة).
 */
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
  // الموديل مسجل في مزوّد آخر؟ التفسير يتبعه؛ وإلا يظل على النشط (سلوك 1.18.3).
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

/**
 * v1.19.0 (جذر «Resume قد يستعمل مزودًا مختلفًا إذا تكرر اسم الموديل»):
 * حلّ سجل المزود للقطة — providerId الدقيق أولًا، دائمًا:
 * 1) السجل بالمعرّف نفسه (مزوّد الرسالة الأصلي — الحقيقة المخزّنة)؛ حتى لو لم
 *    يعد الموديل في قائمة اكتشافه الحالية (الاكتشاف قد تأخر/تغيّر — الطلب يرسل
 *    modelId كما هو والقدرات تُقصّ بالحد فقط)؛
 * 2) سجل المزوّد محذوف → البحث باسم الموديل (توافق الرسائل القديمة الموثّق)؛
 * 3) لا مالك → المزوّد النشط (سقوط 1.18.3 الموثّق، legacy).
 * القرار حتمي قابل للاختبار: تكرار اسم الموديل لدى مزوّدين لم يعد يؤثر إطلاقًا
 * عندما تحمل اللقطة providerId (كل لقطات v1.18.4+ تحمله).
 */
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

/**
 * v1.18.4.1 (إصلاح انحراف الجهد): قرار الجهد الفعلي للطلب — قرار صرف واحد قابل للاختبار.
 * - رسالة حاملة للقطة (v1.18.4+): جهد اللقطة حرفيًا — `undefined` يعني «بلا جهد
 *   وقت الإرسال» (الجهد OFF أو الموديل لا يدعمه)، وليس «اقرأ الإعداد الحي».
 *   السقوط الحي هنا كان يسمح لـ Retry/Continue/Resume برسالة قديمة أُرسلت بلا جهد
 *   أن ترسل جهد الإعداد الحي بعد تغييره — Request drift حقيقي (الجذر المُصلَح).
 * - رسالة قديمة بلا لقطة (توافق 1.18.3): جهد اللقطة المشتقة ثم السقوط الحي مرة واحدة
 *   (السلوك الموثق لـ deriveSnapshotFromMessage يُشترط فوقه لا حوله).
 */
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
  // v1.19.0: سجل المزوّد يُحل بـ providerId الدقيق أولاً (resolveSnapshotProvider) —
  // تكرار اسم الموديل لدى مزوّدين لم يعد يعيد التفسير إلى مزوّد آخر غير مزوّد المهمة.
  const provider = resolveSnapshotProvider({ providerId: checkpoint.providerId, modelId: checkpoint.modelId })
  // v1.18.4.1 (إصلاح جهد الاستئناف): جهد المهمة الأصلية من Checkpoint نفسها —
  // لا getActiveModelEffort() الحي. الجذر: الاستئناف كان يقرأ جهد الإعداد الحالي،
  // فمهمة بدأت بجهد low تُستأنف بعد رفع الجهد إلى high فتذهب بجهد مختلف عن
  // مهمتها الأصلية (request configuration drift). سياسة التوافق صريحة:
  // - checkpoint بلا effort (بيانات 1.18.4): legacy:true ولا جهد مُرسل —
  //   القيمة التاريخية غير متوفرة، ولا يُخمَّن جهد حي مكانها؛
  // - effort موجود: يُقصّ على ما يدعمه موديل المهمة الحالي في السجل (clamp
  //   واحد) — الموديل نفسه لكن بيانات قدراته قد تحدّثت؛ غير مدعوم → لا جهد.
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
    // v1.18.4.1 دلالة legacy الدقيقة: legacy الحقيقي = بيانات ما قبل عقد الاستئناف
    // (thinking غير موثق). أما thinking موثق بلا effort (بيانات 1.18.4 قبل إصلاح
    // الجهد) فليست legacy كاملة — الجهد التاريخي غير متوفر فحسب (لا يُخمَّن).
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
