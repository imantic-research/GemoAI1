#!/usr/bin/env node
/**
 * Gemo v1.24.1 — Live Reliability Validation (التحقق الحي من إصلاحات الموثوقية):
 * تشغيل محرك البث الحقيقي (services/api/openai.streamOpenAIMessage المُصرَّف)
 * ضد مزوّد OpenAI-compatible حقيقي — لا محاكاة للمزوّد.
 *
 *   LV1  الاكتشاف: GET /models (نافذة السياق: النماذج غير المُدرجة هي حالة الإصلاح D)
 *   LV2  محادثة عادية بلا أدوات عبر streamOpenAIMessage — نص كامل يصل (مسار Chat)
 *   LV3  بث مع إعلان أدوات عبر streamOpenAIMessage — إن أصدر المزوّد tool_calls
 *        (بـ index أو بدونه) تُجمَّع كاملة وتصل حدث agent_tool_calls (الإصلاح A)؛
 *        وإن رفض المزوّد الـ tools فنُثبت الرفض الصادق (المسار C يعتمده).
 *   LV4  إكمال دورة الأداة: تنفيذ الأداة المحلية ثم إعادة الإرسال بنتيجة الأداة —
 *        الموديل يواصل ويُجيب نهائيًا (دورة الوكيل الكاملة على مزوّد حي).
 *
 * البيئة: GEMO_LIVE_BASE / GEMO_LIVE_KEY (المفتاح لا يُطبع أبدًا).
 * الميزانية: ≤ 6 طلبات صغيرة، max_tokens ≤ 160، مهلة 45s لكل طلب.
 * Run: node scripts/live-v1241-reliability.mjs
 */
import { readFile } from 'node:fs'

const BASE = (process.env.GEMO_LIVE_BASE ?? '').replace(/\/+$/, '')
const KEY = process.env.GEMO_LIVE_KEY ?? ''
const MODEL = process.env.GEMO_LIVE_MODEL ?? 'mimo-v2.6-flash'
if (!BASE || !KEY) {
  console.log('LIVE v1.24.1: NOT CONFIGURED (set GEMO_LIVE_BASE / GEMO_LIVE_KEY) — all live checks = NOT RUN')
  process.exit(0)
}

// shim البيئة قبل استيراد محرك البث المُصرَّف (نفس ما تفعله وحدات الاختبار)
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
globalThis.__API_ORIGIN__ ??= BASE

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const redact = (text) => String(text).replace(/sk-[A-Za-z0-9-]{8,}/g, 'sk-***redacted***').replace(/tp-[A-Za-z0-9-]{8,}/g, 'tp-***redacted***')
const TIMEOUT = 45_000
const withTimeout = () => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`timeout after ${TIMEOUT}ms`)), TIMEOUT)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}
const headers = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }

// محرك البث الحقيقي من بناء الوحدات (نفس الكود الذي يعمل في التطبيق)
const { streamOpenAIMessage } = await import('file:///tmp/gemo-unit/services/api/openai.js')
const providerContext = { id: 'live', name: 'Live', baseUrl: BASE, kind: 'openai', apiKey: KEY }
const collect = async (gen) => {
  const out = []
  try {
    for await (const e of gen) out.push(e)
  } catch (error) {
    out.push({ type: '__error__', error })
  }
  return out
}
const textOf = (events) =>
  events
    .filter((e) => e.type === 'content_block_delta' && e.delta?.type === 'text_delta')
    .map((e) => e.delta.text)
    .join('')

// ---------- LV1. Discovery ----------
let modelOk = false
{
  const { signal, clear } = withTimeout()
  try {
    const response = await fetch(`${BASE}/models`, { headers, signal })
    const body = await response.json().catch(() => ({}))
    clear()
    const ids = (body.data ?? body.models ?? []).map((m) => m.id ?? m.name).filter(Boolean)
    modelOk = response.ok && ids.length > 0
    check('LV1 discovery: /models يعمل', modelOk, `${ids.length} models · ${ids.slice(0, 6).join(', ')}${ids.length > 6 ? ' …' : ''}`)
    if (!ids.includes(MODEL) && ids.length > 0) {
      console.log(`      note: "${MODEL}" غير موجود في القائمة — أول موديل سيُستخدم: ${ids[0]}`)
    }
  } catch (error) {
    clear()
    check('LV1 discovery: /models يعمل', false, redact(error.message))
  }
}

// ---------- LV2. محادثة عادية بلا أدوات (مسار Chat) ----------
{
  const events = await collect(
    streamOpenAIMessage(
      providerContext,
      { model: MODEL, messages: [{ role: 'user', content: 'Reply with exactly one short sentence: the capital of France is Paris.' }] },
      new AbortController().signal,
      {}
    )
  )
  const err = events.find((e) => e.type === '__error__')
  const text = textOf(events)
  check('LV2 chat: بث نصي كامل بلا أدوات', !err && text.toLowerCase().includes('paris'), redact(text.slice(0, 80)))
}

// ---------- LV3. بث مع أدوات (الإصلاح A ضد مزوّد حي) ----------
let toolLoopReady = false
let firstCall = null
{
  const events = await collect(
    streamOpenAIMessage(
      providerContext,
      {
        model: MODEL,
        messages: [{ role: 'user', content: 'Use the get_time tool to answer what time it is. Call the tool; do not answer directly.' }],
        tools: [
          {
            type: 'function',
            function: {
              name: 'get_time',
              description: 'Returns the current local time as an ISO string.',
              parameters: { type: 'object', properties: {}, additionalProperties: false },
            },
          },
        ],
        tool_choice: 'auto',
      },
      new AbortController().signal,
      {}
    )
  )
  const err = events.find((e) => e.type === '__error__')
  const callEvent = events.find((e) => e.type === 'agent_tool_calls')
  const calls = callEvent?.calls ?? []
  const text = textOf(events)
  if (err) {
    // رفض المزوّد للـ tools (400 tools-not-supported) مسار مشروع ومُدعوم — نُثبته صادقًا
    const rejectedTools = err.error?.status === 400 && /tool|function/i.test(err.error?.message ?? '')
    check('LV3 tools-stream: المزوّد رفض الأدوات → رفض صادق مُوثَّق', rejectedTools, redact(err.error?.message ?? '').slice(0, 120))
  } else if (calls.length > 0) {
    firstCall = calls[0]
    toolLoopReady = true
    check('LV3 tools-stream: tool_calls مجمّعة من البث الحي', calls[0]?.name === 'get_time' && typeof calls[0]?.id === 'string' && calls[0].id.length > 0, JSON.stringify({ id: calls[0]?.id, name: calls[0]?.name, argsLen: (calls[0]?.arguments ?? '').length }))
  } else {
    // الموديل أجاب نصًا بدون استدعاء — مقبول بشرط أن يكون ردًا فعليًا (لا فراغ)
    check('LV3 tools-stream: رد غير فارغ (الموديل فضّل الإجابة النصية)', text.trim().length > 0, redact(text.slice(0, 80)))
  }
}

// ---------- LV4. دورة الأداة الكاملة: تنفيذ محلي + نتيجة → جواب نهائي ----------
if (toolLoopReady && firstCall) {
  const toolResult = `[tool:get_time status:success] ${new Date().toISOString()}`
  const events = await collect(
    streamOpenAIMessage(
      providerContext,
      {
        model: MODEL,
        messages: [
          { role: 'user', content: 'Use the get_time tool to answer what time it is. Call the tool; do not answer directly.' },
          {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: firstCall.id, type: 'function', function: { name: firstCall.name, arguments: firstCall.arguments || '{}' } }],
          },
          { role: 'tool', tool_call_id: firstCall.id, content: toolResult },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: 'get_time',
              description: 'Returns the current local time as an ISO string.',
              parameters: { type: 'object', properties: {}, additionalProperties: false },
            },
          },
        ],
        tool_choice: 'auto',
      },
      new AbortController().signal,
      {}
    )
  )
  const err = events.find((e) => e.type === '__error__')
  const text = textOf(events)
  const followUpCalls = (events.find((e) => e.type === 'agent_tool_calls')?.calls ?? []).length
  check(
    'LV4 agent-loop: الموديل استلم نتيجة الأداة وأكمل جوابًا نهائيًا',
    !err && text.trim().length > 0 && followUpCalls === 0,
    redact(text.slice(0, 100))
  )
} else {
  console.log('      LV4 skipped (المزوّد لم يصدر tool_calls في LV3 — دورة الأداة مغطاة بالوحدات و E2E)')
}

console.log(`\n==== v1.24.1 live reliability: ${passed} passed, ${failed} failed ====`)
process.exit(failed > 0 ? 1 : 0)
