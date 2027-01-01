/**
 * v3.2 (أمر المستخدم: «ضيف آخرين كمان ضيفهم معهم تبع ModelScope… لي كانوا
 * تبع ديب سيك و كوين بي دقه») — كتالوج متعدد المزوّدين: ثمانية نماذج حية.
 *
 *   Coarena  (https://coarena.ai/api/v1، سرّ GEMO_API_KEY):
 *     gpt-6-luna (الافتراضي) / gpt-6-1-terra / gpt-6-1-sol / gpt-6-2-sol
 *   ModelScope (https://api-inference.modelscope.ai/v1، سرّ GEMO_SCOPE_KEY):
 *     deepseek-v4.1-flash-1017 / deepseek-v4.1-flash-1214 /
 *     qwen3.8-27b / qwen4-35b-a3b
 *
 * معرفات ModelScope «بدقة» كما هي عند المزوّد (تم التحقق المباشر
 * 2026-12-24: GET /v1/models ثم chat/completions بثبات وغيره على كل نموذج
 * من الأربعة؛ بقية عائلات DeepSeek/Qwen في الكتالوج ترجع 400 «has no
 * provider supported» أو 403 «account does not have access» — لذلك لم تُضف):
 *   - deepseek-ai/DeepSeek-V4.1-Flash-1017  (سياق 1M، نص+صور، تفكير)
 *   - deepseek-ai/DeepSeek-V4.1-Flash-1214  (نفس العائلة)
 *   - Qwen/Qwen3.8-27B                       (سياق 1M مستضاف، نص+صور)
 *   - Qwen/Qwen4-35B-A3B                     (سياق 1M أصلي، Vision Encoder)
 *
 * جذر مشكلة 401 السابقة (v3.0): المفتاح المزوّد من المستخدم سُحب إلى ملف
 * الأسرار بنسخة تالفة الحروف؛ المفتاح الصحيح يعمل مباشرة — وقد أعيد ضبطه
 * كسرّ GEMO_SCOPE_KEY على الـWorker.
 *
 * كل المعرفات القديمة (v2.9 Gemo وغيرها) تبقى أسماء بديلة تُوجَّه للنموذج
 * الافتراضي حتى لا تنكسر أي جلسة أو مسودة قديمة.
 */

export type ModelProvider = 'coarena' | 'modelscope';

export interface PublicModel {
  id: string;
  object: 'model';
  created: number;
  owned_by: 'gemo';
  display_name: string;
  /** The exact model id at its provider (owner-prefixed for ModelScope). */
  upstream_id: string;
  /** Which provider endpoint and secret this model routes to. */
  provider: ModelProvider;
  context_window: number;
  description: string;
  /** مدخلات إضافية موثّقة من بطاقة النموذج (نص دائماً + صور عند توثيقها). */
  input_modalities: readonly string[];
}

/**
 * النموذج الافتراضي — gpt-6-luna (طلب المستخدم الصريح في v3.1، ثابت في
 * v3.2). كل معرف قديم يهبط هنا.
 */
export const DEFAULT_MODEL_ID = 'gpt-6-luna';

/** الكتالوج الحي — ثمانية نماذج عبر مزوّدين، بلا أي طبقة تسمية وسيطة. */
export const GEMO_MODELS: readonly PublicModel[] = [
  {
    id: 'gpt-6-luna',
    object: 'model',
    created: 1790708002, // ظهور النموذج في كتالوج Coarena
    owned_by: 'gemo',
    display_name: 'GPT-6 Luna',
    upstream_id: 'gpt-6-luna',
    provider: 'coarena',
    context_window: 1_050_000,
    input_modalities: ['text', 'image'],
    description:
      'GPT-6 Luna by OpenAI — 1M context, vision and tool calling, reasoning with five effort levels — the default Gemo model.',
  },
  {
    id: 'gpt-6-1-terra',
    object: 'model',
    created: 1793044743,
    owned_by: 'gemo',
    display_name: 'GPT-6.1 Terra',
    upstream_id: 'gpt-6-1-terra',
    provider: 'coarena',
    context_window: 1_050_000,
    input_modalities: ['text', 'image'],
    description:
      'GPT-6.1 Terra — 1M context, vision and tool calling, reasoning from none to xhigh effort.',
  },
  {
    id: 'gpt-6-1-sol',
    object: 'model',
    created: 1790707987,
    owned_by: 'gemo',
    display_name: 'GPT-6.1 Sol',
    upstream_id: 'gpt-6-1-sol',
    provider: 'coarena',
    context_window: 1_050_000,
    input_modalities: ['text', 'image'],
    description:
      'GPT-6.1 Sol — 1M context, vision and tool calling, reasoning from low to xhigh effort.',
  },
  {
    id: 'gpt-6-2-sol',
    object: 'model',
    created: 1794942014,
    owned_by: 'gemo',
    display_name: 'GPT-6.2 Sol',
    upstream_id: 'gpt-6-2-sol',
    provider: 'coarena',
    context_window: 1_050_000,
    input_modalities: ['text', 'image'],
    description:
      'GPT-6.2 Sol — the newest free-tier engine: 1M context, vision and tool calling, reasoning up to max effort.',
  },
  // ---- ModelScope (طلب المستخدم v3.2: نماذج DeepSeek و Qwen «بي دقة») ----
  {
    id: 'deepseek-v4.1-flash-1017',
    object: 'model',
    created: 1797334361, // من كتالوج ModelScope
    owned_by: 'gemo',
    display_name: 'DeepSeek V4.1 Flash 1017',
    upstream_id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
    provider: 'modelscope',
    context_window: 1_048_576,
    input_modalities: ['text', 'image'],
    description:
      'DeepSeek V4.1 Flash 1017 (ModelScope) — fast 1M-context engine with built-in deep thinking and image understanding.',
  },
  {
    id: 'deepseek-v4.1-flash-1214',
    object: 'model',
    created: 1792403736, // من كتالوج ModelScope
    owned_by: 'gemo',
    display_name: 'DeepSeek V4.1 Flash 1214',
    upstream_id: 'deepseek-ai/DeepSeek-V4.1-Flash-1214',
    provider: 'modelscope',
    context_window: 1_048_576,
    input_modalities: ['text', 'image'],
    description:
      'DeepSeek V4.1 Flash 1214 (ModelScope) — the newest V4.1 Flash build: 1M context, deep thinking and image understanding.',
  },
  {
    id: 'qwen3.8-27b',
    object: 'model',
    created: 1787158178, // من كتالوج ModelScope
    owned_by: 'gemo',
    display_name: 'Qwen3.8-27B',
    upstream_id: 'Qwen/Qwen3.8-27B',
    provider: 'modelscope',
    context_window: 1_048_576,
    input_modalities: ['text', 'image'],
    description:
      'Qwen3.8-27B (ModelScope) — 1M hosted context, native image and video understanding, thinking on by default and tunable with reasoning_effort.',
  },
  {
    id: 'qwen4-35b-a3b',
    object: 'model',
    created: 1796379554, // من كتالوج ModelScope
    owned_by: 'gemo',
    display_name: 'Qwen4-35B-A3B',
    upstream_id: 'Qwen/Qwen4-35B-A3B',
    provider: 'modelscope',
    context_window: 1_048_576,
    input_modalities: ['text', 'image'],
    description:
      'Qwen4-35B-A3B (ModelScope) — efficient hybrid-attention architecture with a 1M native context, Vision Encoder and multi-token prediction.',
  },
];

const byId = new Map(GEMO_MODELS.map((model) => [model.id.toLowerCase(), model]));
const byUpstream = new Map(GEMO_MODELS.map((model) => [model.upstream_id.toLowerCase(), model]));

/**
 * المعرفات المتقاعدة — كلها تُوجَّه إلى النموذج الافتراضي حتى لا تنكسر أي
 * جلسة قديمة أو مسودة قديمة تشير إلى اسم لم يعد معروضاً. نماذج ModelScope
 * الأربعة صارت حية في v3.2 فأُزيلت من هنا (كل صيغ كتابتها القديمة
 * تُحلّ بحساسية الأحرف عبر byId/byUpstream مباشرة).
 */
/**
 * v3.6.0 — طارئ المنطقة: عندما يرفض المزوّد نموذجاً بسياسة مناطق (Coarena
 * يحجب HK وغيرها) يُعاد الطلب مرة واحدة على النموذج الشقيق من المزوّد الآخر،
 * فيحصل المستخدم على رد بدل خطأ. الطرازان المختاران هما الأقرب في القدرات
 * (استدلال + رؤية): DeepSeek Flash على ModelScope وGPT-6 Luna على Coarena.
 */
export const REGION_FALLBACK_ID: Readonly<Record<ModelProvider, string>> = {
  coarena: 'deepseek-v4.1-flash-1017',
  modelscope: 'gpt-6-luna',
}

export const resolveRegionFallback = (record: PublicModel): PublicModel | null => {
  const fallback = GEMO_MODELS.find((model) => model.id === REGION_FALLBACK_ID[record.provider])
  return fallback && fallback.provider !== record.provider ? fallback : null
}

export const MODEL_RENAMES: Readonly<Record<string, string>> = {
  // v2.9 — المعرف العام الموحّد السابق وكل تسمياته المتقاعدة.
  'gemo-2.7': DEFAULT_MODEL_ID,
  'gemo-free': DEFAULT_MODEL_ID,
  'super-gemo': DEFAULT_MODEL_ID,
  'gemo-lite': DEFAULT_MODEL_ID,
  'gemo-flash': DEFAULT_MODEL_ID,
  'gemo-max': DEFAULT_MODEL_ID,
  'mimo-v2.6-flash': DEFAULT_MODEL_ID,
  'mimo-v2.6-pro': DEFAULT_MODEL_ID,
  'mimo-v2.6-pro-ultraspeed': DEFAULT_MODEL_ID,
  // موديلات الصور المتقاعدة — الطلبات القديمة تُوجَّه للمحادثة النصية.
  'gemo-image': DEFAULT_MODEL_ID,
  'gemo-image-pro': DEFAULT_MODEL_ID,
};

/** بطاقة النموذج الكاملة لطلبٍ ما (مع إعادة التوجيه والاحتياط لللافتراضي). */
export const resolveModelRecord = (requested: string | undefined): PublicModel => {
  const key = (requested ?? '').trim().toLowerCase();
  const renamed = MODEL_RENAMES[key];
  if (renamed) return byId.get(renamed.toLowerCase()) ?? byId.get(DEFAULT_MODEL_ID.toLowerCase())!;
  return (
    byUpstream.get(key) ??
    byId.get(key) ??
    byId.get(DEFAULT_MODEL_ID.toLowerCase())!
  );
};

/** المعرف العام المعياري لطلبٍ ما (معروضاً في المنتقي وإطارات SSE). */
export const publicIdForModel = (requested: string | undefined): string => {
  const key = (requested ?? '').trim().toLowerCase();
  const renamed = MODEL_RENAMES[key];
  if (renamed) return renamed;
  return byUpstream.get(key)?.id ?? byId.get(key)?.id ?? DEFAULT_MODEL_ID;
};

/** المعرف الحقيقي عند المزوّد للنموذج المطلوب. */
export const resolveUpstreamModel = (requested: string | undefined): string =>
  resolveModelRecord(requested).upstream_id;

/** المزوّد الذي يخدم النموذج المطلوب (يحدد الـendpoint والمفتاح). */
export const providerForModel = (requested: string | undefined): ModelProvider =>
  resolveModelRecord(requested).provider;

export const modelsResponse = (): unknown => ({
  object: 'list',
  data: GEMO_MODELS.map((model) => ({
    id: model.id,
    object: model.object,
    created: model.created,
    owned_by: model.owned_by,
    // `name` هي ما يعرضه منتقي النموذج عند الاكتشاف — نحتفظ بالاثنين.
    name: model.display_name,
    display_name: model.display_name,
    description: model.description,
    context_window: model.context_window,
    context_length: model.context_window,
    // المزوّد الذي يخدم هذا النموذج (شفافية كاملة للواجهة).
    provider: model.provider,
    // موثّق من بطاقات النماذج: إدخال نص + صور، إخراج نص.
    input_modalities: [...model.input_modalities],
    output_modalities: ['text'],
  })),
});
