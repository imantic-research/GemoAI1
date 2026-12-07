#!/usr/bin/env node
/**
 * v1.26.0 بوابة جودة الوسائط والدقة (media & quality gate):
 * تثبيت عقود إصلاحات الجذر الأربعة المرصودة من لقطات الإنتاج الحية
 * (imantic-research.veldresearch.workers.dev · openai/gpt-4o-mini · OpenRoutercx):
 *
 * M1 توليد الصور عبر OpenRouter (الخطأ الحي: /api/v1/images/generations → 404):
 *    - imageEndpointCandidates يضيف المسار الرسمي الموثّق POST {base}/images لمضيف
 *      openrouter.ai (الاستجابة data[].url متوافقة مع محلل OpenAI الشكلي)؛
 *    - تصفح النماذج الحي 2026-12: عائلات gpt…image / recraft / ideogram تُعرف
 *      كنماذج صور (كانت تُفلت من IMAGE_MODEL_RE)؛
 *    - عند استنفاد كل مسارات /images* بنجاح 404، والنموذج الصريح نموذج صور →
 *      محاولة chat/completions حقيقية واحدة (message.images[].image_url.url)؛
 *    - readChatImageFromResponse يحلل الأشكال الثلاثة (images / content parts /
 *      data URL داخل نص) ولا يقبل إلا صورة حقيقية (data:image/ أو https).
 * M2 اكتشاف النماذج بصيغة OpenRouter (/models):
 *    - readModel يقرأ architecture.{input,output}_modalities (مصفوفات نصية) +
 *      context_length العلوي + pricing المسطح {prompt,completion} — النموذج
 *      الحي google/gemini-3.1-flash-image يخرج outputModalities:['image','text']؛
 *    - نماذج الاكتشاف الغنية (كائنات {type}) تبقى كما كانت (عقد G1/G4 في v1.12.0).
 * M3 Pyodide: العقد النصي — loadPackagesFromImports قبل التشغيل + مهلة 30s
 *    (الحية: ModuleNotFoundError: No module named 'matplotlib').
 * M4 صندوق JS: العقد النصي — إثراء أخطاء DOM المرجعية بإرشاد صريح (Worker بلا
 *    DOM) + وصفا الأدوات python_run / run_js يصرّحان بالبيئة الحقيقية.
 * M5 كتالوج OpenRouter حي (2026-12): نماذج شات من العصر الحالي + عائلات صور
 *    صريحة عبر mi() بmodalities — لا اعتماد على المعرفات القديمة.
 * M6 عقد البرومبت النظامي: مضاد السرد بلا تنفيذ + تصحيح فوري بلا عذر مجرد +
 *    نص سليم الإملاء (الحية: «النماذح/قآئمة» من نموذج ضعيف).
 *
 * 运行：node scripts/test-v1260-media-quality.mjs
 */
import { buildAndGet } from './unit-build.mjs'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const readSource = (rel) => readFileSync(resolve(root, rel), 'utf8')

// ---------- shim（与 test-v1120 同一口径） ----------
globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

const { imageGen, openai } = await buildAndGet()

let failures = 0
let passed = 0
const ok = (cond, label) => {
  if (cond) {
    console.log(`PASS  ${label}`)
    passed += 1
  } else {
    console.log(`FAIL  ${label}`)
    failures += 1
  }
}

// ---------- M1 توليد الصور عبر OpenRouter ----------
{
  const { imageEndpointCandidates, isImageModel, readChatImageFromResponse } = imageGen

  // M1a: المسار الرسمي الموثّق POST {base}/images موجود في المرشحين لمضيف openrouter
  const orBase = 'https://openrouter.ai/api/v1'
  const orCandidates = imageEndpointCandidates(orBase, 'google/gemini-3.1-flash-image')
  ok(
    orCandidates.includes(`${orBase}/images/generations`) && orCandidates.includes(`${orBase}/images`),
    'M1a مرشحو OpenRouter يشملون /images/generations + /images (المسار الرسمي الموثّق)'
  )
  ok(
    orCandidates.indexOf(`${orBase}/images/generations`) < orCandidates.indexOf(`${orBase}/images`),
    'M1a-2 الترتيب: المسار القياسي أولًا ثم /images (الأول 404 → الثاني ينجح)'
  )

  // M1b: OpenAI يبقى بلا /images (عقد G3a في v1.12.0 لا يتزعزع)
  const openaiCandidates = imageEndpointCandidates('https://api.openai.com/v1', 'dall-e-3')
  ok(
    openaiCandidates.length === 1 && openaiCandidates[0] === 'https://api.openai.com/v1/images/generations',
    'M1b OpenAI يبقى بمساره القياسي وحده (لا إشكال له ولا تجارب عبثية)'
  )

  // M1c: عائلات OpenRouter الحية تُعرف كنماذج صور
  ok(isImageModel({ id: 'google/gemini-3.1-flash-image' }) === true, 'M1c gemini-3.1-flash-image نموذج صور')
  ok(isImageModel({ id: 'openai/gpt-5.4-image-2' }) === true, 'M1c-2 gpt-5.4-image-2 نموذج صور (كان يُفلت من Regex)')
  ok(isImageModel({ id: 'openai/gpt-5-image' }) === true, 'M1c-3 gpt-5-image نموذج صور')
  ok(isImageModel({ id: 'recraft/recraft-v4.1-flash-v2:free' }) === true, 'M1c-4 recraft نموذج صور')
  ok(isImageModel({ id: 'google/gemini-nano-banana-2.1' }) === true, 'M1c-5 nano-banana-2.1 نموذج صور')

  // M1d: محلل استجابة الشات — الأشكال الثلاثة الحقيقية
  ok(
    readChatImageFromResponse({
      choices: [{ message: { images: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] } }],
    }) === 'data:image/png;base64,AAAA',
    'M1d شكل OpenRouter message.images[].image_url.url (data URL)'
  )
  ok(
    (readChatImageFromResponse({
      choices: [{ message: { images: [{ image_url: { url: 'https://cdn.example.com/x.png' } }] } }],
    }) ?? '').startsWith('https://'),
    'M1d-2 رابط https حقيقي مقبول'
  )
  ok(
    readChatImageFromResponse({
      choices: [{ message: { content: [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,BBBB' } }] } }],
    }) === 'data:image/jpeg;base64,BBBB',
    'M1d-3 شكل content parts مع image_url'
  )
  ok(
    (readChatImageFromResponse({
      choices: [{ message: { content: 'Here: ![img](data:image/png;base64,' + 'A'.repeat(150) + ')' } }],
    }) ?? '').startsWith('data:image/png;base64,'),
    'M1d-4 data URL مضمّن في نص markdown يُستخرج'
  )
  ok(
    readChatImageFromResponse({ choices: [{ message: { images: [{ image_url: { url: 'file:///etc/passwd' } }] } }] }) === null &&
      readChatImageFromResponse({ choices: [{ message: { content: 'no image here' } }] }) === null &&
      readChatImageFromResponse({}) === null,
    'M1d-5 غير الصور (file:// / نص مجرد / استجابة فارغة) → null (لا صور مزيفة)'
  )

  // M1e: عقد الاحتياط موجود في الكود الإنتاجي (اختبار المستوى النصي — الدالة تنتظر شبكة)
  const imageGenSource = readSource('src/services/api/imageGen.ts')
  ok(
    imageGenSource.includes('generateImageViaChat') && imageGenSource.includes("modalities: ['image', 'text']"),
    'M1e عقد الاحتياط: محاولة chat/completions واحدة مع modalities image+text'
  )
  ok(
    imageGenSource.includes('if (isImageModel({ id: model }))'),
    'M1e-2 الاحتياط مقيّد بنماذج الصور فقط (النموذج النصي الصريح لا يُساء استخدامه)'
  )
}

// ---------- M2 اكتشاف النماذج بصيغة OpenRouter ----------
{
  const { readModel } = openai
  // نموذج حي بأشكال /models الفعلية لـ OpenRouter (2026-12)
  const liveGeminiImage = readModel({
    id: 'google/gemini-3.1-flash-image',
    name: 'Gemini 3.1 Flash Image',
    architecture: {
      input_modalities: ['text', 'image'],
      output_modalities: ['image', 'text'],
    },
    context_length: 65536,
    pricing: { prompt: '0.0000003', completion: '0.0000012' },
  })
  ok(
    liveGeminiImage !== null &&
      JSON.stringify(liveGeminiImage.outputModalities) === JSON.stringify(['image', 'text']) &&
      JSON.stringify(liveGeminiImage.inputModalities) === JSON.stringify(['text', 'image']),
    'M2a نموذج OpenRouter الحي يخرج بmodalities صريحة (كانت تُضيع → Router لا يراه)'
  )
  ok(
    liveGeminiImage?.contextLength === 65536,
    'M2a-2 context_length العلوي يُقرأ (كان null دائمًا)'
  )
  ok(
    liveGeminiImage?.pricing.prompt === 0.0000003 && liveGeminiImage?.pricing.completion === 0.0000012,
    'M2a-3 pricing المسطح النصي يُحوَّل رقميًا'
  )

  // M2b: نموذج صور بحمولة نصية فقط output_modalities:['text'] → لا يُزوَّر صورة
  const textOnly = readModel({
    id: 'openrouter/free',
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  })
  ok(
    textOnly !== null && !textOnly.outputModalities.includes('image'),
    'M2b نموذج نصي يبقى نصيًا بلا تزوير قدرات'
  )

  // M2c: صيغة الاكتشاف الغنية (كائنات {type}) كما كانت — عقد عدم الانكسار
  // (سعر prompt يسكن على مُدخل النص في هذه الصيغة؛ completion على المخرجات)
  const rich = readModel({
    id: 'mimo-v2.6-flash',
    input_modalities: [
      {
        type: 'text',
        supported_inputs: { max_context_length: { value: 128000 } },
        pricing: [{ type: 'prompt', cost_usd: '0.001' }],
      },
    ],
    output_modalities: [{ type: 'text', streaming: true, pricing: [{ type: 'completion', cost_usd: '0.002' }] }],
  })
  ok(
    rich !== null && rich.contextLength === 128000 && rich.pricing.prompt === 0.001 && rich.pricing.completion === 0.002 && rich.streaming === true,
    'M2c صيغة الاكتشاف الغنية تبقى مفهومة كما كانت'
  )
}

// ---------- M3 Pyodide (عقد نصي — Worker لا يعمل في Node) ----------
{
  const pyodideSource = readSource('src/services/agent/pyodide.ts')
  ok(
    pyodideSource.includes('loadPackagesFromImports'),
    'M3 تحميل حزم الـimports تلقائيًا قبل التشغيل (جذر No module named matplotlib)'
  )
  ok(pyodideSource.includes('RUN_TIMEOUT = 30_000'), 'M3-2 المهلة 30s (تحميل matplotlib الأول يستغرق ثوانٍ)')
  ok(
    pyodideSource.includes('runPythonAsync'),
    'M3-3 التشغيل الفعلي يبقى runPythonAsync (العقد الأصلي لا يتغير)'
  )
}

// ---------- M4 صندوق JS + وصفا الأدوات ----------
{
  const sandboxSource = readSource('src/services/agent/jsSandbox.ts')
  ok(
    sandboxSource.includes('is not defined') && sandboxSource.includes('NO DOM'),
    'M4 أخطاء DOM المرجعية تُثرى بإرشاد البيئة الحقيقية (لا ReferenceError مجرد)'
  )
  const toolsSource = readSource('src/services/agent/tools.ts')
  ok(
    toolsSource.includes('load automatically when you import'),
    'M4-2 python_run يصرّح بتحميل الحزم تلقائيًا (النموذج لا يفترض عدم التوفر)'
  )
  ok(
    toolsSource.includes('sandboxed Web Worker (pure logic, no DOM)') &&
      toolsSource.includes('UNAVAILABLE'),
    'M4-3 run_js يصرّح بغياب DOM ويوجّه إلى write_file/python_run'
  )
}

// ---------- M5 كتالوج OpenRouter الحي ----------
{
  const catalogSource = readSource('src/services/providers/catalog.ts')
  for (const id of [
    'openai/gpt-5.6-luna-pro',
    'anthropic/claude-opus-5.5',
    'google/gemini-3.8-flash',
    'z-ai/glm-5.3-prime',
    'deepseek/deepseek-v4.1-flash',
    'qwen/qwen3.8-max-prime',
    'moonshotai/kimi-k3.1-pro',
    'google/gemini-3.1-flash-image',
    'openai/gpt-5.4-image-2',
  ]) {
    ok(catalogSource.includes(`'${id}'`), `M5 الكتالوج يشمل ${id}`)
  }
  ok(
    catalogSource.includes("const mi = (id: string, name?: string) => ({") &&
      catalogSource.includes("outputModalities: ['image', 'text']"),
    'M5-2 مساعد mi يعلن modalities الصور صراحةً (catalogModel يمرّرها كما هي)'
  )
  const catalogModel = catalogSource.includes('outputModalities: model.outputModalities ?? [\'text\']')
  ok(catalogModel, 'M5-3 catalogModel يمرّر modalities السريع بدل تثبيتها نصية')
}

// ---------- M6 عقد البرومبت النظامي ----------
{
  const engineSource = readSource('src/services/chat/store/engine.ts')
  ok(
    engineSource.includes('ANTI-NARRATION AND CORRECTION CONTRACT') &&
      engineSource.includes('announcing work without doing it is treated as a defect'),
    'M6 مضاد السرد بلا تنفيذ + التصحيح الفوري داخل العقد النظامي'
  )
  ok(
    engineSource.includes('never output garbled, letter-swapped or mixed-up words'),
    'M6-2 عقد نص سليم الإملاء (تحريف العربية الحي من نماذج ضعيفة)'
  )
  ok(
    engineSource.includes('correctly spelled text in the user'),
    'M6-3 التدقيق قبل الإرسال جزء من عقد اللغة'
  )
}

console.log(`\n=== v1.26.0 media-quality gate: PASS ${passed} / FAIL ${failures} ===`)
process.exit(failures > 0 ? 1 : 0)
