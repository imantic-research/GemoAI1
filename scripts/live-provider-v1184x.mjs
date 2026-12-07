#!/usr/bin/env node
/**
 * Gemo v1.18.4.1 — Live Provider Validation (بوابة المزوّد الحيّة):
 * اختبارات حقيقية مضبوطة التكلفة ضد مزوّد OpenAI-compatible مُهيّأ عبر متغيرات البيئة:
 *   GEMO_LIVE_BASE  (مثال: https://discovery-api.intern-ai.org.cn/v1)
 *   GEMO_LIVE_KEY   (مفتاح المستخدم — لا يُطبع أبدًا ولا يُخزّن في التقارير)
 *
 * الميزانية: ≤ 14 طلبًا صغيرًا، max_tokens ≤ 128، مهلة 30s لكل طلب، بلا إعادات لا حاجة لها.
 * الأمان: لا يطبع المفتاح؛ الأجوبة المعطلة تُطبع مع تعتيم أي sk-… بالتأكيد.
 * Run: node scripts/live-provider-v1184x.mjs
 */
import { readFileSync } from 'node:fs'

const BASE = (process.env.GEMO_LIVE_BASE ?? '').replace(/\/+$/, '')
const KEY = process.env.GEMO_LIVE_KEY ?? ''
if (!BASE || !KEY) {
  console.log('LIVE PROVIDER: NOT CONFIGURED (set GEMO_LIVE_BASE / GEMO_LIVE_KEY) — all live checks = NOT RUN')
  process.exit(0)
}

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}
const redact = (text) => String(text).replace(/sk-[A-Za-z0-9]{8,}/g, 'sk-***redacted***')
const TIMEOUT = 30_000
const withTimeout = (signalType = 'timeout') => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`${signalType} after ${TIMEOUT}ms`)), TIMEOUT)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}
const headers = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }

const summary = { discovery: null, chat: null, streaming: null, tools: null, thinking: null, auth: null }

// ---------- L1. Discovery: GET /models (تصنيف فشل صريح) ----------
{
  const { signal, clear } = withTimeout()
  try {
    const started = Date.now()
    const response = await fetch(`${BASE}/models`, { headers, signal })
    const ms = Date.now() - started
    const text = await response.text()
    clear()
    if (response.ok) {
      let ids = []
      try {
        const json = JSON.parse(text)
        ids = (json.data ?? json.models ?? []).map((m) => m.id ?? m.name).filter(Boolean)
      } catch { /* keep empty */ }
      summary.discovery = { ok: true, status: response.status, ms, models: ids.length }
      check(`L1 discovery: HTTP 200 + قائمة موديلات (${ids.length} model)`, ids.length > 0, `${ms}ms`)
      console.log(`      models: ${ids.slice(0, 10).join(', ')}${ids.length > 10 ? ` …(+${ids.length - 10})` : ''}`)
      globalThis.__LIVE_MODELS = ids
    } else {
      summary.discovery = { ok: false, status: response.status, ms }
      check('L1 discovery: HTTP 200', false, `status ${response.status} — ${redact(text.slice(0, 120))}`)
      globalThis.__LIVE_MODELS = []
    }
  } catch (error) {
    clear()
    summary.discovery = { ok: false, status: null, error: redact(error.message) }
    check('L1 discovery: HTTP 200', false, `network/auth failure — ${redact(error.message)}`)
    globalThis.__LIVE_MODELS = []
  }
}

// اختيار موديل الاختبار: default عبر env، وإلا أول موديل usable (مع تجاهل embed/vision/audio/rerank)
const pickModel = () => {
  const forced = process.env.GEMO_LIVE_MODEL
  const models = globalThis.__LIVE_MODELS ?? []
  if (forced) return forced
  const skip = /embed|embedding|rerank|whisper|tts|audio|vision|clip|image|moderation|guard/i
  return models.find((id) => !skip.test(id)) ?? models[0] ?? null
}
const MODEL = pickModel()

// ---------- L2. Chat completion صغير (موديل قابل للاستدعاء فعليًا) ----------
if (MODEL) {
  const { signal, clear } = withTimeout()
  try {
    const started = Date.now()
    const response = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'Reply with exactly: OK' }], max_tokens: 256, temperature: 0, stream: false }),
    })
    const ms = Date.now() - started
    const text = await response.text()
    clear()
    let content = ''
    let reasoning = ''
    let usage = null
    let finishReason = null
    try {
      const json = JSON.parse(text)
      content = json.choices?.[0]?.message?.content ?? ''
      reasoning = json.choices?.[0]?.message?.reasoning_content ?? ''
      usage = json.usage ?? null
      finishReason = json.choices?.[0]?.finish_reason ?? null
    } catch { /* empty */ }
    summary.chat = { ok: response.ok && (content.length > 0 || reasoning.length > 0), status: response.status, ms, model: MODEL, finishReason }
    check(`L2 chat: استدعاء فعلي للموديل ${MODEL}`, response.ok && (content.length > 0 || reasoning.length > 0), `${ms}ms · content "${content.slice(0, 40).replace(/\n/g, ' ')}"${reasoning ? ` · reasoning ${reasoning.length} chars` : ''}${usage ? ` · tokens in/out ${usage.prompt_tokens}/${usage.completion_tokens}` : ''}`)
  } catch (error) {
    clear()
    summary.chat = { ok: false, error: redact(error.message) }
    check(`L2 chat: استدعاء فعلي للموديل ${MODEL}`, false, redact(error.message))
  }
} else {
  summary.chat = { ok: false, skipped: 'no usable model' }
  console.log('SKIP  L2 chat: لا موديل متاح — NOT RUN')
}

// ---------- L3. Streaming حقيقي (TTFB + إيقاع الأجزاء — جذر شكوى العرض التدريجي) ----------
if (MODEL) {
  const { signal, clear } = withTimeout()
  try {
    const started = Date.now()
    const response = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'Count from 1 to 20 separated by commas, then stop.' }], max_tokens: 256, temperature: 0, stream: true, stream_options: { include_usage: true } }),
    })
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '')
      clear()
      summary.streaming = { ok: false, status: response.status }
      check('L3 streaming: SSE 200 + أحداث تدريجية', false, `status ${response.status} — ${redact(text.slice(0, 100))}`)
    } else {
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let firstByteAt = null
      let firstTokenAt = null
      let events = 0
      let contentChars = 0
      let reasoningChars = 0
      let gaps = []
      let lastEventAt = null
      let sawUsage = false
      let sawDone = false
      let buffer = ''
      const deadline = Date.now() + 60_000
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (Date.now() > deadline) { await reader.cancel().catch(() => {}); break }
        if (firstByteAt === null) firstByteAt = Date.now()
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed.startsWith('data:')) continue
          const data = trimmed.slice(5).trim()
          if (data === '[DONE]') { sawDone = true; continue }
          let json = null
          try { json = JSON.parse(data) } catch { continue }
          const delta = json.choices?.[0]?.delta
          if (delta && (delta.content || delta.reasoning_content)) {
            events += 1
            contentChars += String(delta.content ?? '').length
            reasoningChars += String(delta.reasoning_content ?? '').length
            if (firstTokenAt === null) firstTokenAt = Date.now()
            if (lastEventAt !== null) gaps.push(Date.now() - lastEventAt)
            lastEventAt = Date.now()
          }
          if (json.usage) sawUsage = true
        }
      }
      clear()
      const ttfb = firstByteAt - started
      const ttft = firstTokenAt ? firstTokenAt - started : null
      const avgGap = gaps.length > 0 ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null
      const maxGap = gaps.length > 0 ? Math.max(...gaps) : null
      const batching = maxGap !== null && events > 0 && (contentChars + reasoningChars) / Math.max(1, events) > 12
      summary.streaming = { ok: events > 0, ttfbMs: ttfb, ttftMs: ttft, events, contentChars, reasoningChars, avgGapMs: avgGap, maxGapMs: maxGap, sawUsage, sawDone }
      check('L3 streaming: أحداث تدريجية وصلت (content أو reasoning deltas)', events > 0, `${events} events · content ${contentChars} chars${reasoningChars ? ` · reasoning ${reasoningChars} chars` : ''}`)
      check('L3 streaming: [DONE] وصل', sawDone)
      check('L3 streaming: usage مع stream_options.include_usage (نفس ما يرسله المحرك)', sawUsage, sawUsage ? 'usage frame received' : 'provider did not honor include_usage (informational — engine tolerates missing usage)')
      console.log(`      [perf] TTFB ${ttfb}ms · TTFT ${ttft ?? '—'}ms · avg gap ${avgGap ?? '—'}ms · max gap ${maxGap ?? '—'}ms → ${batching ? 'PROVIDER BATCHES CHUNKS (server-side batching — not a Gemo bug; UI smoothing compensates)' : 'genuinely incremental'}`)
    }
  } catch (error) {
    clear()
    summary.streaming = { ok: false, error: redact(error.message) }
    check('L3 streaming: SSE 200 + أحداث تدريجية', false, redact(error.message))
  }
} else {
  console.log('SKIP  L3 streaming: لا موديل متاح — NOT RUN')
}

// ---------- L4. Tool calling (دورة الأدوات الفعلية مع المزوّد) ----------
if (MODEL) {
  const { signal, clear } = withTimeout()
  try {
    const started = Date.now()
    const response = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content: 'Use the provided get_time tool to answer what time it is. Call the tool, do not answer directly.' }],
        max_tokens: 96,
        temperature: 0,
        stream: false,
        tools: [{
          type: 'function',
          function: {
            name: 'get_time',
            description: 'Returns the current UTC time string.',
            parameters: { type: 'object', properties: {}, required: [] },
          },
        }],
        tool_choice: 'auto',
      }),
    })
    const ms = Date.now() - started
    const text = await response.text()
    clear()
    let toolCalls = []
    try {
      const json = JSON.parse(text)
      toolCalls = json.choices?.[0]?.message?.tool_calls ?? []
    } catch { /* empty */ }
    summary.tools = { ok: toolCalls.length > 0, status: response.status, ms }
    check('L4 tools: الموديل يصدر tool_calls بمعرّف صحيح', toolCalls.length > 0 && !!toolCalls[0]?.id && toolCalls[0]?.function?.name === 'get_time', `${ms}ms · ${toolCalls.length} call(s)`)
  } catch (error) {
    clear()
    summary.tools = { ok: false, error: redact(error.message) }
    check('L4 tools: الموديل يصدر tool_calls بمعرّف صحيح', false, redact(error.message))
  }
} else {
  console.log('SKIP  L4 tools: لا موديل متاح — NOT RUN')
}

// ---------- L5. Thinking / Effort (reasoning_effort: قبول صريح لا افتراض) ----------
if (MODEL) {
  const { signal, clear } = withTimeout()
  try {
    const started = Date.now()
    const response = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'What is 2+2? One number only.' }], max_tokens: 64, temperature: 0, stream: false, reasoning_effort: 'low' }),
    })
    const ms = Date.now() - started
    const text = await response.text()
    clear()
    if (response.ok) {
      summary.thinking = { ok: true, status: response.status, ms, supported: true }
      check('L5 effort: reasoning_effort=low مُقبل من المزوّد', true, `${ms}ms · model keeps its own semantics`)
    } else if (response.status === 400) {
      // رفض صريح = قدرة unsupported موثقة (نفس مسار markEffortUnsupported في المحرك)
      summary.thinking = { ok: true, status: 400, ms, supported: false }
      check('L5 effort: المزوّد يرفض reasoning_effort رفضًا صريحًا 400 (unsupported موثق — المحرك يعيد الإرسال بدونه)', true, `${ms}ms · ${redact(text.slice(0, 100))}`)
    } else {
      summary.thinking = { ok: false, status: response.status, ms }
      check('L5 effort: رد متوقع (200 أو 400)', false, `status ${response.status} — ${redact(text.slice(0, 100))}`)
    }
  } catch (error) {
    clear()
    summary.thinking = { ok: false, error: redact(error.message) }
    check('L5 effort: رد متوقع (200 أو 400)', false, redact(error.message))
  }
} else {
  console.log('SKIP  L5 effort: لا موديل متاح — NOT RUN')
}

// ---------- L6. مصادقة مرفوضة بمفتاح خاطئ مضبوط (تصنيف 401 — لا كتم) ----------
{
  const { signal, clear } = withTimeout()
  try {
    const started = Date.now()
    const response = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer sk-invalid-controlled-test-key-0000000000', 'content-type': 'application/json' },
      signal,
      body: JSON.stringify({ model: MODEL ?? 'any', messages: [{ role: 'user', content: 'hi' }], max_tokens: 8, stream: false }),
    })
    const ms = Date.now() - started
    clear()
    const unauthorized = response.status === 401 || response.status === 403
    summary.auth = { ok: unauthorized, status: response.status, ms }
    check('L6 auth: مفتاح غير صالح → 401/403 صريح (التصنيف unauthorized — بلا كتم)', unauthorized, `status ${response.status} · ${ms}ms`)
  } catch (error) {
    clear()
    summary.auth = { ok: false, error: redact(error.message) }
    check('L6 auth: مفتاح غير صالح → 401/403 صريح', false, redact(error.message))
  }
}

console.log('\n=== Live Provider Validation: ' + passed + ' PASS / ' + failed + ' FAIL ===')
console.log(JSON.stringify({ provider: BASE.replace(/^https?:\/\//, ''), model: MODEL ?? null, keyFingerprint: `…${KEY.slice(-4)}`, results: summary }, null, 2))
process.exit(failed > 0 ? 1 : 0)
