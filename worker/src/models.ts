/**
 * v2.9 (أمر المستخدم: «نموذ رح نستعملوا deepseek-v4.1-flash-1017 = Gemo-2.7 …
 * كل شي قديم زيله من جذور») — نظام نموذج واحد من الجذور.
 *
 * كل المستويات القديمة (Gemo Free / Super Gemo / Gemo Lite) وسلاسل OpenRouter
 * والمسار الاحتياطي MiMo وموديلات توليد الصور (gemo-image / gemo-image-pro)
 * والربط `AI` (Workers AI) والمنطق المتأخر (chain cooldowns) أُزيلت كلياً:
 * لم يعد هناك سلسلة ولا تعتيم ولا صور — نموذج واحد حي واحد فقط.
 *
 * المزوّد: https://discovery-api.intern-ai.org.cn/v1 عبر سرّ GEMO_API_KEY
 * على الـWorker حصراً — لا مفتاح في الملفات ولا في المستودع ولا في الواجهة.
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
}

/** المعرف العام المعروض للعميل — العلامة الموحدة الوحيدة. */
export const GEMO_MODEL_ID = 'gemo-2.7';
export const GEMO_MODEL_NAME = 'Gemo-2.7';

/** المعرف الحقيقي عند المزوّد (مؤكد حيًا: رد 200 مع reasoning_content). */
export const GEMO_UPSTREAM_MODEL = 'deepseek-v4.1-flash-1017';

/**
 * المعرفات المتقاعدة — كلها تُوجَّه إلى النموذج الوحيد حتى لا تنكسر أي جلسة
 * قديمة أو مسودة قديمة تشير إلى اسم لم يعد موجوداً؛ لا بديل صامت لمزوّد
 * آخر — نفس النموذج الوحيد هو الجواب دائماً.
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

/** كتالوج واحد صادق: Gemo-2.7 فقط — سياق 1M توكن (من بيانات المزوّد
 * الحية في /models). لا حقل سقف مخرجات إطلاقاً: المزوّد نفسه لا يعلن
 * واحداً، فإعلان رقم من عندنا كان حداً وهمياً يقصّ الردود الطويلة
 * (أمر المستخدم: «ماكس توكن أنا عاد مش عامل max token — بلا حدود»). */
export const GEMO_MODELS: readonly PublicModel[] = [
  {
    id: GEMO_MODEL_ID,
    object: 'model',
    created: 1797238246, // v2.9 go-live
    owned_by: 'gemo',
    display_name: GEMO_MODEL_NAME,
    upstream_id: GEMO_UPSTREAM_MODEL,
    context_window: 1_048_576,
    description:
      'Gemo-2.7 — one fast live engine with a 1M-token context, built-in deep thinking and image understanding.',
  },
];

/** المعرف العام دائماً Gemo-2.7 مهما كان المعرّف العلوي الحقيقي. */
export const publicIdForUpstream = (): string => GEMO_MODEL_ID;

export const resolveUpstreamModel = (requested: string | undefined): string => {
  const key = (requested ?? '').trim().toLowerCase();
  return MODEL_RENAMES[key] ?? GEMO_UPSTREAM_MODEL;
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
    // مؤكد من بيانات المزوّد الحية: إدخال نص + صور (url/base64)، إخراج نص.
    input_modalities: ['text', 'image'],
    output_modalities: ['text'],
  })),
});
