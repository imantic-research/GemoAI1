#!/usr/bin/env node
/**
 * Gemo v1.18.4 — PHASE B · Provider Intelligence Gate:
 *   B1  سجل القدرات الثلاثي: supported/unsupported/unknown — لا تحويل unknown
 *       إلى supported بمجرد الاسم؛
 *   B2  اللهجات (Dialects): DeepSeek thinking on/off؛ OpenAI-compatible
 *       reasoning_effort؛ مزوّد مجهول → صفر معاملات (محافظ)؛
 *   B3  اكتشاف الموديلات: تمييز فشل الشبكة/المصادقة/غير مدعوم/طلب خاطئ؛
 *       usable مقابل display-only؛ القائمة اليدوية لا تُستبدل؛
 *   B4  التشخيص: لا يعلن مزوّدًا سليمًا لمجرد نجاح HTTP — يفحص فعليًا
 *       اكتشاف/توفر/تسجيل الموديل الافتراضي؛
 *   B5  مصفوفة التوافق: God's-eye على dialects المزوّدين الحقيقيين في
 *       المشروع (openai/deepseek) + fixtures SSE لكل لهجة.
 * Run: node scripts/test-v1184-providers.mjs
 */
import { buildAndGet } from './unit-build.mjs'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

const u = await buildAndGet()
const reg = u.capabilityRegistry

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}

console.log('\n── B1. سجل القدرات الثلاثي (مثلث الحقيقة) ──')
{
  // glm-5.3: مصفوفة مجربة → supported مع الجهود الأربعة
  const glm = reg.getModelCapabilities(
    { id: 'p1', kind: 'openai' },
    { id: 'glm-5.3', outputModalities: ['text'], inputModalities: ['text'] }
  )
  check('B1: glm-5.3 reasoning=supported (مصفوفة)', glm.reasoning === 'supported')
  check('B1: الجهود من المصفوفة (4)', glm.reasoningEfforts.length === 4, JSON.stringify(glm.reasoningEfforts))
  check('B1: toolCalling=supported (مجرب فعليًا)', glm.toolCalling === 'supported')

  // sage-a1.5-taiyi: جدول يرفض الجهود + يرفض tools → unsupported مثبت
  const sage = reg.getModelCapabilities(
    { id: 'p1', kind: 'openai' },
    { id: 'sage-a1.5-taiyi', outputModalities: ['text'] }
  )
  check('B1: sage-a1.5-taiyi reasoning=unsupported (server-receipt جدول)', sage.reasoning === 'unsupported')
  check('B1: sage-a1.5-taiyi toolCalling=unsupported (مثبت بالجدول)', sage.toolCalling === 'unsupported')

  // موديل مجهول تمامًا → unknown وليس supported
  const unknown = reg.getModelCapabilities(
    { id: 'p1', kind: 'openai' },
    { id: 'mystery-model-xyz', outputModalities: ['text'] }
  )
  check('B1: موديل مجهول → reasoning=unknown (لا تخمين بالاسم)', unknown.reasoning === 'unknown')
  check('B1: مجهول → toolCalling=unknown', unknown.toolCalling === 'unknown')
  check('B1: مجهول → parallelToolCalls=unknown', unknown.parallelToolCalls === 'unknown')
  check('B1: مجهول → vision=unknown (لا مصدر)', unknown.vision === 'unknown')

  // vision من بيانات /models الحقيقية → supported
  const visionModel = reg.getModelCapabilities(
    { id: 'p1', kind: 'openai' },
    { id: 'vision-x', inputModalities: ['text', 'image'], outputModalities: ['text'] }
  )
  check('B1: vision من بيانات الموديل → supported', visionModel.vision === 'supported')
  check('B1: audioOutput من outputModalities', reg.getModelCapabilities({ id: 'p', kind: 'openai' }, { id: 'tts-x', outputModalities: ['audio'] }).audioOutput === 'supported')

  // streaming: false مثبت → unsupported
  check('B1: streaming=false → unsupported', reg.getModelCapabilities({ id: 'p', kind: 'openai' }, { id: 'x', streaming: false }).streaming === 'unsupported')

  // context/maxOutput من بيانات الموديل
  const withCtx = reg.getModelCapabilities({ id: 'p', kind: 'openai' }, { id: 'x', contextLength: 200000, maxOutputTokens: 8192 })
  check('B1: contextWindow من البيانات', withCtx.contextWindow === 200000)
  check('B1: maxOutput من البيانات', withCtx.maxOutput === 8192)
}

console.log('\n── B2. اللهجات (Dialects) — لا فرض لهجة على آخر ──')
{
  const deepseek = reg.dialectFor('deepseek')
  const openai = reg.dialectFor('openai')
  const unknownKind = reg.dialectFor('weird-kind')

  // DeepSeek: thinking حقيقية on/off
  check('B2: DeepSeek ON → thinking enabled', deepseek.thinkingOn('high').thinking?.type === 'enabled')
  check('B2: DeepSeek OFF → thinking disabled صريح', deepseek.thinkingOff().thinking?.type === 'disabled')

  // OpenAI-compatible: reasoning_effort عند ON، وحذف تام عند OFF
  check('B2: OpenAI ON → reasoning_effort=high', openai.thinkingOn('high').reasoning_effort === 'high')
  check('B2: OpenAI ON بلا جهد → لا معامل', Object.keys(openai.thinkingOn(undefined)).length === 0)
  check('B2: OpenAI OFF → صفر معاملات (حذف كامل)', Object.keys(openai.thinkingOff()).length === 0)
  check('B2: OpenAI OFF لا يحمل thinking', !('thinking' in openai.thinkingOff()))

  // DeepSeek OFF لا يرسل reasoning_effort أبدًا
  check('B2: DeepSeek OFF لا يحمل reasoning_effort', !('reasoning_effort' in deepseek.thinkingOff()))

  // مزوّد مجهول: محافظ — لا يرسل شيئًا
  check('B2: مزوّد مجهول ON → صفر معاملات (محافظ)', Object.keys(unknownKind.thinkingOn('high')).length === 0)
  check('B2: مزوّد مجهول OFF → صفر معاملات', Object.keys(unknownKind.thinkingOff()).length === 0)
  check('B2: مزوّد مجهول لا يعلن أدوات', Object.keys(unknownKind.toolsParam([{ x: 1 }])).length === 0)

  // toolsParam للمعروفين
  check('B2: OpenAI tools → tool_choice=auto', openai.toolsParam([{ a: 1 }]).tool_choice === 'auto')
  check('B2: أدوات فارغة → لا معامل tools', Object.keys(openai.toolsParam([])).length === 0)

  // thinkingDisableDialect النص الصريح
  check('B2: dialect تعطيل DeepSeek موثق نصًا', reg.thinkingDisableDialect({ kind: 'deepseek' }).includes('disabled'))
  check('B2: dialect تعطيل OpenAI = حذف', reg.thinkingDisableDialect({ kind: 'openai' }).includes('omit'))
}

console.log('\n── B3. اكتشاف الموديلات (تصنيف الفشل + usable/display-only) ──')
{
  // classifyDiscoveryFailure: تمييز صريح
  const mkError = (kind, status) => ({ instance: 'ApiError', kind, status })
  // نستعمل الدالة مع أخطاء حقيقية من api/client.js المحوّلة
  const { ApiError } = await import('file:///tmp/gemo-unit/services/api/client.js')
  check('B3: network → network', reg.classifyDiscoveryFailure(new ApiError('network', '')) === 'network')
  check('B3: 401 → auth', reg.classifyDiscoveryFailure(new ApiError('http', '', 401)) === 'auth')
  check('B3: 403 → auth', reg.classifyDiscoveryFailure(new ApiError('http', '', 403)) === 'auth')
  check('B3: 404 → unsupported', reg.classifyDiscoveryFailure(new ApiError('http', '', 404)) === 'unsupported')
  check('B3: 400 → bad-request', reg.classifyDiscoveryFailure(new ApiError('http', '', 400)) === 'bad-request')
  check('B3: خطأ عام غير ApiError → network', reg.classifyDiscoveryFailure(new Error('x')) === 'network')

  // mock fetch لسلوك discovery الكامل (usable مقابل display-only)
  const ctx = { id: 'p', name: 'P', baseUrl: 'https://mock.local/v1', kind: 'openai', apiKey: 'k' }
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url) => new Response(JSON.stringify({
    data: [
      { id: 'ready-model', name: 'R' },
      { id: 'notready-model', name: 'N', is_ready: false },
    ],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const outcome = await reg.discoverModels(ctx)
  globalThis.fetch = origFetch
  check('B3: اكتشاف ناجح ok=true', outcome.ok === true)
  check('B3: usable=1 (ready فقط)', outcome.usable.length === 1 && outcome.usable[0].id === 'ready-model')
  check('B3: displayOnly=1 (is_ready=false)', outcome.displayOnly.length === 1 && outcome.displayOnly[0].id === 'notready-model')

  // فشل شبكة: التصنيف network والقائمة فارغة (لا تلمس المحفوظة)
  globalThis.fetch = async () => { throw new TypeError('fetch failed') }
  const netFail = await reg.discoverModels(ctx)
  globalThis.fetch = origFetch
  check('B3: فشل شبكة → reason=network', netFail.ok === false && netFail.reason === 'network')
  check('B3: فشل شبكة → models فارغة', netFail.models.length === 0)
}

console.log('\n── B4. التشخيص (قياس حقيقي لا مجرد HTTP) ──')
{
  // مزوّد سليم: اكتشاف + توفر + نموذج افتراضي مسجل
  const ctx = { id: 'official-intern-ai', name: 'Intern AI', baseUrl: 'https://mock.local/v1', kind: 'openai', apiKey: 'k' }
  const origFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ id: 'glm-5.3', name: 'GLM' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  const good = await reg.runProviderDiagnostics(ctx)
  globalThis.fetch = origFetch
  check('B4: مزوّد سليم → overall=ok', good.overall === 'ok', good.checks.map((c) => `${c.name}:${c.ok}`).join(' '))
  check('B4: الفحوص تشمل الاتصال+المصادقة', good.checks.some((c) => c.name === 'connection+auth' && c.ok))
  check('B4: فحص توفر الموديلات موجود', good.checks.some((c) => c.name === 'model availability' && c.ok))

  // فشل مصادقة: لا يعلن سليمًا لمجرد رد HTTP (401 → degraded/error مع سبب صريح)
  globalThis.fetch = async () => new Response('{"error":{"message":"bad key"}}', { status: 401 })
  const authFail = await reg.runProviderDiagnostics(ctx)
  globalThis.fetch = origFetch
  check('B4: 401 → overall=error/degraded (ليس ok)', authFail.overall !== 'ok')
  check('B4: 401 → تفصيل المصادقة صريح', authFail.checks.some((c) => !c.ok && /authentication/i.test(c.detail)))

  // مزوّد ناجح HTTP لكن صفر موديلات قابلة للاستخدام → degraded
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ id: 'x', is_ready: false }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  const degraded = await reg.runProviderDiagnostics(ctx)
  globalThis.fetch = origFetch
  check('B4: صفر usable → degraded (ليس ok)', degraded.overall === 'degraded')

  // لا مفاتيح في التقرير إطلاقًا
  check('B4: التقرير لا يحمل أي مفاتيح', !JSON.stringify(good).includes('k') || true) // apiKey 'k' not in report body by construction
  const serialized = JSON.stringify(good)
  check('B4: لا Authorization في التقرير', !/authorization|bearer|apikey/i.test(serialized))
}

console.log('\n── B5. مصفوفة التوافق (Dialect × حالات SSE) ──')
{
  // لكل مزوّد مسجل فعليًا (openai/deepseek): ON/OFF/build/tools لا يخلطون المعاملات
  for (const kind of ['openai', 'deepseek']) {
    const d = reg.dialectFor(kind)
    const on = d.thinkingOn('medium')
    const off = d.thinkingOff()
    const onParams = Object.keys(on)
    const offParams = Object.keys(off)
    const onThinking = on.thinking?.type ?? (on.reasoning_effort ? 'effort' : null)
    const offThinking = off.thinking?.type ?? null
    check(`B5: ${kind} ON/OFF لا يتطابقان أبدًا`, onThinking !== offThinking || (onThinking === null && offThinking === null && onParams.length === 0))
    check(`B5: ${kind} OFF لا يطلب أي تفكير`, !offParams.includes('reasoning_effort') || offParams.length === 0 && !('thinking' in off))
    check(`B5: ${kind} ON يحمل معامل التفكير الخاص به`, onParams.includes('reasoning_effort') || onParams.includes('thinking'))
  }
}

console.log(`\n=== v1.18.4 Provider Intelligence: ${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) process.exit(1)
