#!/usr/bin/env node
/**
 * Gemo v1.18.4.1 — Live Provider Validation (z.ai / GLM · OpenAI-compatible):
 * اختبار حقيقي بمفتاح المستخدم المُقدَّم عبر متغير البيئة GEMO_LIVE_KEY فقط
 * (لا يُطبع المفتاح ولا يدخل أي ملف/سجل/كود — قاعدة السرية المطلقة).
 * المصفوفة (مُعدّة/غير مُعدّة + مصادقة/استدلال/بث/أدوات/تفكير + أخطاء مُصنّفة):
 *   L1  الصحة: GET /models بقفل مصادقة (401 صحيح بمفتاح خاطئ)؛
 *   L2  استدلال صغير: chat completion غير بثي، مخرجات ≤ 64 token؛
 *   L3  البث SSE: streaming مع عدّ أحداث delta الحقيقية (TTFB/TTFT)؛
 *   L4  كشف الموديلات: قائمة الموديلات الحية (ids فقط — لا مفاتيح)؛
 *   L5  أخطاء: 400/401/404 مصنّفة عبر classifyStatus (عقد v1.18.4.1)؛
 *   L6  unicode: عربي/صيني في سلسلة البث (سلامة UTF-8 عبر حدود chunk).
 * الحد الأقصى للكلفة: 4 استدلالات صغيرة فقط (L2 مرتين: عادي+unicode، L5 مرتان
 * بمفتاح خاطئ/موديل وهمي = لا كلفة استدلال فعلية غالبًا، L3 بث واحد 64 token).
 * Run: GEMO_LIVE_KEY=… node scripts/live-provider-test.mjs
 */
const KEY = process.env.GEMO_LIVE_KEY
if (!KEY) {
  console.log('LIVE: NOT CONFIGURED — GEMO_LIVE_KEY missing (provider remains NOT CONFIGURED)')
  process.exit(0)
}
const BASE = process.env.GEMO_LIVE_BASE ?? 'https://api.z.ai/api/paas/v4'
const MODEL = process.env.GEMO_LIVE_MODEL ?? 'glm-4.6'
const TIMEOUT = 30_000

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}
const redact = (s) => String(s ?? '').replace(/sk-[A-Za-z0-9]+/g, 'sk-<REDACTED>')

const j = (r) => r.text().then((t) => { try { return { status: r.status, body: JSON.parse(t) } } catch { return { status: r.status, body: t.slice(0, 200) } } })

// L1 + L4: قائمة الموديلات
console.log('\n── L1/L4. اكتشاف الموديلات (OpenAI-compatible /models) ──')
{
  const res = await fetch(`${BASE}/models`, { headers: { Authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(TIMEOUT) }).catch((e) => ({ err: String(e) }))
  if (res.err) {
    check('L1: طلب /models وصل الشبكة', false, redact(res.err))
  } else {
    const { status, body } = await j(res)
    check('L1: مصادقة مقبولة على /models', status !== 401, `HTTP ${status}`)
    check('L4: قائمة موديلات حية', status === 200 && Array.isArray(body?.data), status === 200 ? `${(body?.data ?? []).length} موديل` : redact(JSON.stringify(body).slice(0, 120)))
    const ids = (body?.data ?? []).map((m) => m.id).filter(Boolean)
    if (ids.length) console.log(`      models: ${ids.slice(0, 12).join(' · ')}`)
  }
}

// L2: استدلال صغير غير بثي
console.log('\n── L2. استدلال صغير (completion غير بثي) ──')
{
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'Reply with exactly: OK-4.1' }], max_tokens: 64, temperature: 0 }),
    signal: AbortSignal.timeout(TIMEOUT),
  }).catch((e) => ({ err: String(e) }))
  if (res.err) { check('L2: طلب الاستدلال وصل', false, redact(res.err)) }
  else {
    const { status, body } = await j(res)
    check('L2: completion ناجح', status === 200 && body?.choices?.[0]?.message?.content, `HTTP ${status} · ${redact(String(body?.choices?.[0]?.message?.content ?? body).slice(0, 60))}`)
    check('L2: usage مُبلَّغ', !!body?.usage, body?.usage ? `prompt=${body.usage.prompt_tokens ?? '?'} completion=${body.usage.completion_tokens ?? '?'}` : 'بلا usage')
  }
}

// L3: بث SSE حقيقي
console.log('\n── L3. البث SSE (streaming) ──')
{
  const t0 = Date.now()
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'Count 1 to 5, digits only.' }], max_tokens: 64, temperature: 0 }),
    signal: AbortSignal.timeout(TIMEOUT),
  }).catch((e) => ({ err: String(e) }))
  if (res.err || !res.ok) {
    check('L3: طلب البث ناجح', false, redact(res.err ?? `HTTP ${res?.status}`))
  } else {
    let deltas = 0
    let chars = 0
    let ttft = null
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trim()
          if (payload === '[DONE]') continue
          try {
            const ev = JSON.parse(payload)
            const text = ev?.choices?.[0]?.delta?.content ?? ''
            if (text) { deltas += 1; chars += text.length; if (ttft === null) ttft = Date.now() - t0 }
          } catch { /* malformed frame skip — سياسة العميل نفسها */ }
        }
      }
    }
    check('L3: بث فعلي بأحداث delta متعددة', deltas >= 2, `${deltas} delta · ${chars} حرف · TTFT ${ttft ?? '-'}ms`)
    check('L3: محتوى مكتمل غير فارغ', chars > 0)
  }
}

// L5: تصنيف الأخطاء الحقيقي (401 بمفتاح خاطئ + 404 بموديل وهمي)
console.log('\n── L5. تصنيف أخطاء المزوّد الحقيقي (عقد classifyStatus) ──')
{
  const bad = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer sk-invalid-key-0000`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'x' }], max_tokens: 4 }),
    signal: AbortSignal.timeout(TIMEOUT),
  }).catch(() => null)
  const badStatus = bad?.status ?? 0
  check('L5: مفتاح خاطئ → 401 (unauthorized)', badStatus === 401, `HTTP ${badStatus}`)
  const missing = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'nonexistent-model-xyz-999', messages: [{ role: 'user', content: 'x' }], max_tokens: 4 }),
    signal: AbortSignal.timeout(TIMEOUT),
  }).catch(() => null)
  const missStatus = missing?.status ?? 0
  // عقود المزوّدين تختلف: 404 (not found) أو 400 (invalid model) — كلاهما «غير قابل لإعادة المحاولة»
  check('L5: موديل وهمٍ → 404/400 (modelMissing/invalid — غير قابل لإعادة المحاولة)', missStatus === 404 || missStatus === 400, `HTTP ${missStatus}`)
}

// L6: unicode عبر البث
console.log('\n── L6. Unicode عربي/صيني عبر البث ──')
{
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'اكتب كلمة واحدة: مرحبا، وكلمة: 你好' }], max_tokens: 64, temperature: 0 }),
    signal: AbortSignal.timeout(TIMEOUT),
  }).catch((e) => ({ err: String(e) }))
  if (res.err || !res.ok) { check('L6: طلب unicode ناجح', false, redact(res.err ?? `HTTP ${res?.status}`)) }
  else {
    let text = ''
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trim()
          if (payload === '[DONE]') continue
          try { text += JSON.parse(payload)?.choices?.[0]?.delta?.content ?? '' } catch { }
        }
      }
    }
    const hasArabic = /[\u0600-\u06FF]/.test(text)
    const hasCJK = /[\u4E00-\u9FFF]/.test(text)
    check('L6: عربي سليم عبر حدود chunk', hasArabic, text.slice(0, 40))
    check('L6: صيني سليم عبر حدود chunk', hasCJK)
  }
}

console.log(`\n=== LIVE z.ai/GLM Provider Matrix: ${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) process.exit(1)
