/**
 * v2.10 — نظام نموذج متعدد القنوات من الجذور.
 *
 * القناة الأصلية (gemo): Gemo-2.7 = deepseek-v4.1-flash-1017 عبر سرّ
 * GEMO_API_KEY — كما هي بلا أي تغيير.
 *
 * القناة الجديدة (jarvis): نماذج GPT-6 (GPT-6.1 Sol / GPT-6 Astra /
 * GPT-6.3 Astra) عبر https://jarvisai.to/v1 وسرّ JARVIS_API_KEY — البوابة
 * تتكلم Responses API فقط (wire_api = "responses")، والتحويل يعيش في
 * worker/src/responses.ts. المعرفات والأسماء هنا هي حرفياً ما تعلنه
 * البوابة في GET /v1/models (تحقق حي 2026-12-17).
 *
 * المستويات القديمة (Gemo Free / Super Gemo / سلاسل OpenRouter / MiMo /
 * موديلات الصور / الربط AI) بقيت مزالة كلياً كما في v2.9.
 */

export interface PublicModel {
  id: string;
  object: 'model';
  created: number;
  owned_by: 'gemo' | 'jarvis';
  display_name: string;
  upstream_id: string;
  /** Which upstream channel serves this model. */
  channel: 'gemo' | 'jarvis';
  context_window: number | null;
  description: string;
}

/** المعرف العام المعروض للعميل — العلامة الموحدة للقناة الأصلية. */
export const GEMO_MODEL_ID = 'gemo-2.7';
export const GEMO_MODEL_NAME = 'Gemo-2.7';

/** المعرف الحقيقي عند المزوّد (مؤكد حيًا: رد 200 مع reasoning_content). */
export const GEMO_UPSTREAM_MODEL = 'deepseek-v4.1-flash-1017';

/**
 * نماذج قناة Jarvis — نفس المعرفات وأسماء العرض التي تعلنها البوابة
 * في GET /v1/models (تحقق حي 2026-12-17). لا سياق مفروض من عندنا: البوابة
 * لا تعلن نافذة سياق، فتبقى null والعميل يستخدم حده المجهول الصادق.
 * ملاحظة حية: gpt-6.3-astra موقوف مؤقتاً عند البوابة (paused) — الخطأ
 * الصادق من المزوّد يصل للمستخدم كما هو عند اختياره.
 */
export const JARVIS_MODEL_IDS = ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.3-astra'] as const;
export type JarvisModelId = (typeof JARVIS_MODEL_IDS)[number];

const JARVIS_MODEL_NAMES: Readonly<Record<JarvisModelId, string>> = {
  'gpt-6.1-sol': 'GPT-6.1 Sol',
  'gpt-6-astra': 'GPT-6 Astra',
  'gpt-6.3-astra': 'GPT-6.3 Astra',
};

/**
 * المعرفات المتقاعدة — كلها تُوجَّه إلى النموذج الأصلي حتى لا تنكسر أي
 * جلسة قديمة أو مسودة قديمة تشير إلى اسم لم يعد موجوداً؛ لا بديل صامت
 * لمزوّد آخر — Gemo-2.7 هو الجواب دائماً لهذه الأسماء.
 */
export const MODEL_RENAMES: Readonly<Record<string, string>> = {
  [GEMO_MODEL_ID]: GEMO_UPSTREAM_MODEL,
  'gemo-free': GEMO_UPSTREAM_MODEL,
  'super-gemo': GEMO_UPSTREAM_MODEL,
  'gemo-lite': GEMO_UPSTREAM_MODEL,
  'gemo-flash': GEMO_UPSTREAM_MODEL,
  'gemo-max': GEMO_UPSTREAM_MODEL,
  'mimo-v2.6-flash': GEMO_UPSTREAM_MODEL,
  'mimo-v2.6-pro': GEMO_UPSTREAM_MODEL,
  'mimo-v2.6-pro-ultraspeed': GEMO_UPSTREAM_MODEL,
  // موديلات الصور المتقاعدة — الطلبات القديمة تُوجَّه للمحادثة النصية.
  'gemo-image': GEMO_UPSTREAM_MODEL,
  'gemo-image-pro': GEMO_UPSTREAM_MODEL,
};

export type UpstreamChannel = 'gemo' | 'jarvis';

/** نتيجة توجيه معرف عميل إلى قناته الحقيقية. */
export type ResolvedModel = {
  /** المعرف الذي يُعرض للعميل في الإطارات والأجوبة. */
  publicId: string;
  /** المعرف الحقيقي عند المزوّد. */
  upstreamId: string;
  channel: UpstreamChannel;
};

const isJarvisModelId = (value: string): value is JarvisModelId =>
  (JARVIS_MODEL_IDS as readonly string[]).includes(value);

/**
 * توجيه واحد لكل طلب: معرفات GPT-6 تمر كما هي إلى قناة jarvis (المعرف
 * العام = المعرف العلوي)، وكل شيء آخر (بما فيه المتقاعد والمجهول) يذهب
 * إلى قناة gemo الأصلية — نفس سلوك v2.9 تماماً بلا انكسار.
 */
export const resolveRequestedModel = (requested: string | undefined): ResolvedModel => {
  const key = (requested ?? '').trim().toLowerCase();
  if (isJarvisModelId(key)) {
    return { publicId: key, upstreamId: key, channel: 'jarvis' };
  }
  return {
    publicId: GEMO_MODEL_ID,
    upstreamId: MODEL_RENAMES[key] ?? GEMO_UPSTREAM_MODEL,
    channel: 'gemo',
  };
};

/** كتالوج صادق: القناة الأصلية بلا سقف مخرجات («بلا حدود»)، ونماذج GPT-6
 * بسياق مجهول معلن بصدق (البوابة لا تعلن واحداً). */
export const GEMO_MODELS: readonly PublicModel[] = [
  {
    id: GEMO_MODEL_ID,
    object: 'model',
    created: 1797238246, // v2.9 go-live
    owned_by: 'gemo',
    display_name: GEMO_MODEL_NAME,
    upstream_id: GEMO_UPSTREAM_MODEL,
    channel: 'gemo',
    context_window: 1_048_576,
    description:
      'Gemo-2.7 — one fast live engine with a 1M-token context, built-in deep thinking and image understanding.',
  },
  {
    id: 'gpt-6.1-sol',
    object: 'model',
    created: 1790640000, // كما تعلنه البوابة في /models
    owned_by: 'jarvis',
    display_name: 'GPT-6.1 Sol',
    upstream_id: 'gpt-6.1-sol',
    channel: 'jarvis',
    context_window: null,
    description:
      'GPT-6.1 Sol via Jarvis AI — a GPT-6 reasoning model with reasoning summaries, efforts and tool calling, served through Gemo Cloud.',
  },
  {
    id: 'gpt-6-astra',
    object: 'model',
    created: 1788480000,
    owned_by: 'jarvis',
    display_name: 'GPT-6 Astra',
    upstream_id: 'gpt-6-astra',
    channel: 'jarvis',
    context_window: null,
    description:
      'GPT-6 Astra via Jarvis AI — a GPT-6 reasoning model with reasoning summaries, efforts and tool calling, served through Gemo Cloud.',
  },
  {
    id: 'gpt-6.3-astra',
    object: 'model',
    created: 1796947200,
    owned_by: 'jarvis',
    display_name: 'GPT-6.3 Astra',
    upstream_id: 'gpt-6.3-astra',
    channel: 'jarvis',
    context_window: null,
    description:
      'GPT-6.3 Astra via Jarvis AI — the newest GPT-6 generation, served through Gemo Cloud (currently paused upstream; the provider error is surfaced honestly).',
  },
];

/** المعرف العلوي الحقيقي لنموذج قناة gemo (الاستخدام المتقاعد). */
export const resolveUpstreamModel = (requested: string | undefined): string =>
  resolveRequestedModel(requested).upstreamId;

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
    // مؤكد من البيانات الحية: إدخال نص (gemo: + صور url/base64)، إخراج نص.
    // قناة jarvis: نص فقط — الرؤية غير مثبتة فلا تُعلن.
    input_modalities: model.channel === 'gemo' ? ['text', 'image'] : ['text'],
    output_modalities: ['text'],
  })),
});
