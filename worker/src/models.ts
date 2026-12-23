/**
 * v3.0 (أمر المستخدم: «احذف قديم ورح نستعمل هؤلاء: Qwen3.8-27B /
 * DeepSeek-V4.1-Flash-1017 / Qwen4-») — كتالوج ثلاثة نماذج حية من الجذور.
 *
 * كل نظام التسمية القديم (Gemo-2.7 كمعرف عام وحيد) أُزيل من الواجهة:
 * المنتقي يعرض الآن الأسماء الحقيقية للنماذج كما هي عند المزوّد.
 * المعرفات القديمة كلها تبقى مُتاحة كأسماء بديلة تُوجَّه للنموذج الافتراضي
 * حتى لا تنكسر أي جلسة أو مسودة قديمة تشير إليها.
 *
 * المزوّد: https://api-inference.modelscope.ai/v1 (ModelScope API-Inference،
 * متوافق مع بروتوكول OpenAI) عبر سرّ GEMO_API_KEY على الـWorker حصراً —
 * لا مفتاح في الملفات ولا في المستودع ولا في الواجهة.
 *
 * نوافذ السياق وحقول القدرات موثّقة من بطاقات النماذج الرسمية على
 * ModelScope (تحقق مباشر 2026-12-23):
 *  - DeepSeek-V4.1-Flash-1017: context_window 1M، max_tokens ≥ 256K.
 *  - Qwen3.8-27B: سياق 262,144 أصلياً و1M في النسخة المستضافة (وهي ما
 *    يقدمه هذا الـAPI)، إدخال صور وفيديو، تفكير قابل للتحكم بـ reasoning_effort.
 *  - Qwen4-35B-A3B: سياق 1,048,576 أصلياً، Vision Encoder مدمج (Image Input).
 */

export interface PublicModel {
  id: string;
  object: 'model';
  created: number;
  owned_by: 'gemo';
  display_name: string;
  upstream_id: string;
  context_window: number;
  description: string;
  /** مدخلات إضافية موثّقة من بطاقة النموذج (نص دائماً + صور عند توثيقها). */
  input_modalities: readonly string[];
}

/**
 * النموذج الافتراضي — نفس محرّك Gemo-2.7 السابق حتى تبقى تجربة المستخدمين
 * الحاليين متطابقة: كل معرف قديم يهبط هنا.
 */
export const DEFAULT_MODEL_ID = 'DeepSeek-V4.1-Flash-1017';

/** الكتالوج الحي — ثلاثة نماذج، بلا أي طبقة تسمية وسيطة. */
export const GEMO_MODELS: readonly PublicModel[] = [
  {
    id: 'DeepSeek-V4.1-Flash-1017',
    object: 'model',
    created: 1797334361, // go-live v3.0 — يطابق ظهور النموذج في كتالوج المزوّد
    owned_by: 'gemo',
    display_name: 'DeepSeek-V4.1-Flash-1017',
    upstream_id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
    context_window: 1_048_576,
    input_modalities: ['text', 'image'],
    description:
      'Fast flagship engine with a 1M-token context, built-in deep thinking and image understanding — the default Gemo model.',
  },
  {
    id: 'Qwen3.8-27B',
    object: 'model',
    created: 1797238246,
    owned_by: 'gemo',
    display_name: 'Qwen3.8-27B',
    upstream_id: 'Qwen/Qwen3.8-27B',
    context_window: 1_048_576,
    input_modalities: ['text', 'image'],
    description:
      'Qwen3.8-27B — 1M hosted context, native image and video understanding, thinking on by default and tunable with reasoning_effort.',
  },
  {
    id: 'Qwen4-35B-A3B',
    object: 'model',
    created: 1797238247,
    owned_by: 'gemo',
    display_name: 'Qwen4-35B-A3B',
    upstream_id: 'Qwen/Qwen4-35B-A3B',
    context_window: 1_048_576,
    input_modalities: ['text', 'image'],
    description:
      'Qwen4-35B-A3B — efficient hybrid-attention architecture with a 1M native context, Vision Encoder and multi-token prediction for agile long-horizon work.',
  },
];

const byId = new Map(GEMO_MODELS.map((model) => [model.id.toLowerCase(), model]));
const byUpstream = new Map(GEMO_MODELS.map((model) => [model.upstream_id.toLowerCase(), model]));

/**
 * المعرفات المتقاعدة — كلها تُوجَّه إلى النموذج الافتراضي حتى لا تنكسر أي
 * جلسة قديمة أو مسودة قديمة تشير إلى اسم لم يعد معروضاً؛ لا بديل صامت
 * لمزوّد آخر — كتالوج Gemo الحي هو الجواب دائماً.
 */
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
  // أسماء upstream العارية (بلا مالك) تقبل كما هي.
  'deepseek-v4.1-flash-1017': 'DeepSeek-V4.1-Flash-1017',
  'qwen3.8-27b': 'Qwen3.8-27B',
  'qwen4-35b-a3b': 'Qwen4-35B-A3B',
};

/** المعرف العام المعياري لطلبٍ ما (معروضاً في المنتقي وإطارات SSE). */
export const publicIdForModel = (requested: string | undefined): string => {
  const key = (requested ?? '').trim().toLowerCase();
  const renamed = MODEL_RENAMES[key];
  if (renamed) return renamed;
  return byUpstream.get(key)?.id ?? byId.get(key)?.id ?? DEFAULT_MODEL_ID;
};

/** المعرف الحقيقي عند المزوّد (ModelScope) للنموذج المطلوب. */
export const resolveUpstreamModel = (requested: string | undefined): string => {
  const key = (requested ?? '').trim().toLowerCase();
  const renamed = MODEL_RENAMES[key];
  const publicId = renamed ?? (byUpstream.get(key)?.id ?? byId.get(key)?.id ?? DEFAULT_MODEL_ID);
  const model = byId.get(publicId.toLowerCase());
  return model?.upstream_id ?? byId.get(DEFAULT_MODEL_ID.toLowerCase())!.upstream_id;
};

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
    // موثّق من بطاقات النماذج: إدخال نص + صور، إخراج نص.
    input_modalities: [...model.input_modalities],
    output_modalities: ['text'],
  })),
});
