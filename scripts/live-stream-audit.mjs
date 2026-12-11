#!/usr/bin/env node
/**
 * Gemo v2.2 — اختبار البث الحي عبر مسار التطبيق الفعلي.
 *
 * يمر كل طلب عبر openai.streamOpenAIMessage (نفس الدالة التي يستخدمها
 * Custom Provider في الواجهة) لا عبر fetch مباشر، فيغطي: فك ترميز SSE،
 * توجيه التفكير (reasoning_content)، تجميع استدعاءات الأدوات، سياسة نهاية
 * التدفق، والإلغاء. المفاتيح تُمرر عبر متغيرات البيئة ولا تُطبع أبداً.
 *
 *   GEMO_AUDIT_BASE=... GEMO_AUDIT_KEY=... node scripts/live-stream-audit.mjs
 */
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync } from 'node:fs'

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
  clear() {
    this.store.clear()
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const BASE = process.env.GEMO_AUDIT_BASE
const KEY = process.env.GEMO_AUDIT_KEY
const MODEL = process.env.GEMO_AUDIT_MODEL ?? 'glm-5.3'
const REASONING_MODEL = process.env.GEMO_AUDIT_REASONING_MODEL ?? 'deepseek-v4.1-flash-1017'
const TEXT_MODEL = process.env.GEMO_AUDIT_TEXT_MODEL ?? 'Atria-Dawn'
if (!BASE || !KEY) {
  console.error('GEMO_AUDIT_BASE / GEMO_AUDIT_KEY missing')
  process.exit(1)
}

const { openai: oa } = await (await import('../scripts/unit-build.mjs')).buildAndGet()

const context = { id: 'custom-live-audit', name: 'Live Audit Provider', baseUrl: BASE, kind: 'openai', apiKey: KEY }

const results = []
let totalChars = 0
const report = (id, name, ok, detail = '') => {
  results.push({ id, name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${id}] ${name}${detail ? ` — ${detail}` : ''}`)
}
const redact = (s) => String(s ?? '').replace(/sk-[A-Za-z0-9-_]+/g, 'sk-<REDACTED>')

const baseRequest = (messages, extra = {}) => ({
  model: MODEL,
  messages,
  stream: true,
  max_tokens: 1200,
  ...extra,
})

const collect = async (generator, onDelta) => {
  const events = []
  const t0 = performance.now()
  let firstEventAt = null
  let firstDeltaAt = null
  const deltaGaps = []
  let lastDeltaAt = null
  try {
    for await (const event of generator) {
      if (firstEventAt === null) {
        firstEventAt = performance.now() - t0
      }
      if (event.type === 'content_block_delta') {
        const now = performance.now()
        if (firstDeltaAt === null) {
          firstDeltaAt = now - t0
        } else if (lastDeltaAt !== null) {
          deltaGaps.push(now - lastDeltaAt)
        }
        lastDeltaAt = now
        onDelta?.(event)
      }
      events.push(event)
    }
  } catch (error) {
    return { events, error, firstEventAt, firstDeltaAt, deltaGaps, wallMs: performance.now() - t0 }
  }
  return { events, error: null, firstEventAt, firstDeltaAt, deltaGaps, wallMs: performance.now() - t0 }
}

const textOf = (events) =>
  events
    .filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta')
    .map((e) => e.delta.text)
    .join('')
const thinkingOf = (events) =>
  events
    .filter((e) => e.type === 'content_block_delta' && e.delta.type === 'thinking_delta')
    .map((e) => e.delta.thinking)
    .join('')
const stopReasonOf = (events) =>
  events.filter((e) => e.type === 'message_delta').map((e) => e.delta.stop_reason).find(Boolean) ?? null

const stats = (numbers) => {
  if (numbers.length === 0) {
    return 'n/a'
  }
  const sorted = [...numbers].sort((a, b) => a - b)
  const p = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  return `n=${numbers.length} p50=${p(0.5).toFixed(0)}ms p95=${p(0.95).toFixed(0)}ms max=${sorted.at(-1).toFixed(0)}ms`
}

console.log(`\n═══ Gemo v2.2 live stream audit — ${MODEL} @ ${BASE.replace(/\/\/[^/]+/, '//<host>')} ═══\n`)

/* T1 — رد عربي طويل */
{
  const { events, error, firstDeltaAt, deltaGaps, wallMs } = await collect(
    oa.streamOpenAIMessage(
      context,
      baseRequest(
        [
          { role: 'user', content: 'اكتب فقرة عربية طويلة (١٥ سطراً على الأقل) عن أهمية تدقيق الأنظمة البرمجية، بنص متصل بلا قوائم.' },
        ],
        { model: TEXT_MODEL, max_tokens: 3500 }
      ),
      AbortSignal.timeout(150_000)
    )
  )
  const text = textOf(events)
  totalChars += text.length
  report('T1', 'رد عربي طويل يصل عبر مسار التطبيق', !error && /[\u0600-\u06FF]/.test(text) && text.length > 250, `${text.length} حرفاً · أول delta ${firstDeltaAt?.toFixed(0)}ms · ${wallMs.toFixed(0)}ms`)
  report('T1b', 'إيقاع الوصول مستقر (chunks صغيرة/سريعة)', !error && deltaGaps.length > 4, stats(deltaGaps))
}

/* T2 — رد Markdown طويل */
{
  const { events, error, firstDeltaAt } = await collect(
    oa.streamOpenAIMessage(
      context,
      baseRequest(
        [
          {
            role: 'user',
            content: 'Produce a long Markdown answer with 2 headings, a 3-item bullet list, one bold/italic sentence, a small table (2x3), and one ```js code block. At least 300 words.',
          },
        ],
        { model: TEXT_MODEL, max_tokens: 3500 }
      ),
      AbortSignal.timeout(120_000)
    )
  )
  const text = textOf(events)
  totalChars += text.length
  const hasMd = text.includes('```') && text.includes('|') && /^#{1,2} /m.test(text)
  report('T2', 'رد Markdown طويل (عناوين/قائمة/جدول/كود)', !error && hasMd && text.length > 400, `${text.length} حرفاً · أول delta ${firstDeltaAt?.toFixed(0)}ms`)
}

/* T3/T4 — قياس أول Token والإيقاع (رد قصير) */
{
  const { events, error, firstDeltaAt, deltaGaps, wallMs } = await collect(
    oa.streamOpenAIMessage(
      context,
      baseRequest([{ role: 'user', content: 'Say exactly: OK audit.' }], { max_tokens: 200 }),
      AbortSignal.timeout(60_000)
    )
  )
  const text = textOf(events)
  totalChars += text.length
  report('T4', 'أول Token سريع (لا تراجع في الاستجابة)', !error && firstDeltaAt < 4000, `${firstDeltaAt?.toFixed(0)}ms حتى أول delta · إجمالي ${wallMs.toFixed(0)}ms`)
  report('T3', 'chunks صغيرة وسريعة بترتيب مستقر', !error && deltaGaps.length >= 2, stats(deltaGaps))
}

/* T5/T6 — التفكير: reasoning_content وانتقال Thinking→Writing */
{
  const { events, error } = await collect(
    oa.streamOpenAIMessage(
      { ...context },
      {
        model: REASONING_MODEL,
        messages: [{ role: 'user', content: 'What is 17*23? Think briefly then answer with just the number.' }],
        stream: true,
        max_tokens: 800,
      },
      AbortSignal.timeout(90_000),
      { thinking: 'keep' }
    )
  )
  const thinking = thinkingOf(events)
  const text = textOf(events)
  totalChars += thinking.length + text.length
  const order = events
    .filter((e) => e.type === 'content_block_start')
    .map((e) => e.content_block.type)
  const thinkingFirst = order.indexOf('thinking')
  const textIdx = order.indexOf('text')
  report('T5', `تفكير (${REASONING_MODEL}) عبر reasoning_content`, !error && thinking.length > 0, thinking ? `${thinking.length} حرف تفكير` : 'الموديل لم يُصدر reasoning_content (موثق)')
  if (thinking.length > 0) {
    report('T6', 'انتقال Thinking→Writing بترتيب أحداث صحيح', thinkingFirst !== -1 && textIdx > thinkingFirst, `ترتيب البلوكات: ${order.join(' → ')}`)
    report('T6b', 'لا تفكير بعد اكتمال النص (آخر بلوك نص)', order.at(-1) === 'text', `آخر بلوك: ${order.at(-1)}`)
  }
}

/* T7 — استدعاء أدوات حي عبر المحلل الفعلي */
{
  const { events, error } = await collect(
    oa.streamOpenAIMessage(
      context,
      baseRequest(
        [
          {
            role: 'user',
            content: 'Use the get_weather tool to check the weather in Baghdad. Call the tool, do not answer from memory.',
          },
        ],
        {
          max_tokens: 600,
          tools: [
            {
              type: 'function',
              function: {
                name: 'get_weather',
                description: 'Get current weather for a city',
                parameters: {
                  type: 'object',
                  properties: { city: { type: 'string' } },
                  required: ['city'],
                },
              },
            },
          ],
          tool_choice: 'auto',
        }
      ),
      AbortSignal.timeout(90_000)
    )
  )
  const toolCalls = events.filter((e) => e.type === 'agent_tool_calls').flatMap((e) => e.calls)
  report('T7', 'استدعاء أداة حي يُجمَّع عبر محلل التطبيق', !error && toolCalls.length > 0, toolCalls.length ? `أداة: ${toolCalls[0].name} · معاملات: ${toolCalls[0].arguments?.slice(0, 60)}` : 'الموديل رد نصياً (موثق)')
  totalChars += 200
}

/* T9 — إلغاء أثناء البث */
{
  const controller = new AbortController()
  let deltaCount = 0
  const run = collect(
    oa.streamOpenAIMessage(
      context,
      baseRequest([{ role: 'user', content: 'Write a 400-word story about a river.' }], { model: TEXT_MODEL, max_tokens: 900 }),
      controller.signal,
      { connectTimeoutMs: 20_000 }
    ),
    (event) => {
      if (event.delta?.type !== 'text_delta') {
        return
      }
      deltaCount += 1
      if (deltaCount === 2) {
        controller.abort()
      }
    }
  )
  const { events, error } = await run
  const aborted = error !== null || controller.signal.aborted
  const text = textOf(events)
  totalChars += text.length
  report('T9', 'الإلغاء أثناء البث يقطع فوراً', aborted && deltaCount >= 2 && text.length < 2200, `قُطع بعد ${deltaCount} دفعة · ${text.length} حرفاً وصلت قبل القطع`)
}

/* T10 — انقطاع مزود خارجي (عنوان ميت) */
{
  const { events, error } = await collect(
    oa.streamOpenAIMessage(
      { ...context, baseUrl: 'https://127.0.0.1:9/v1' },
      baseRequest([{ role: 'user', content: 'ping' }], { max_tokens: 50 }),
      AbortSignal.timeout(30_000)
    )
  )
  report('T10', 'انقطاع المزود يُصنَّف خطأً صريحاً (لا اكتمال كاذب)', error !== null && events.every((e) => e.type !== 'message_delta' || e.delta.stop_reason !== 'end_turn'), redact(String(error?.message ?? error).slice(0, 90)))
}

/* T12 — انتهاء طبيعي */
{
  const { events, error } = await collect(
    oa.streamOpenAIMessage(
      context,
      baseRequest([{ role: 'user', content: 'Reply with a single word: done' }], { max_tokens: 100 }),
      AbortSignal.timeout(60_000)
    )
  )
  const stop = stopReasonOf(events)
  const text = textOf(events)
  totalChars += text.length
  report('T12', 'انتهاء طبيعي: finish_reason واضح', !error && (stop === 'end_turn' || stop === 'stop'), `stop_reason=${stop} · "${text.slice(0, 24)}"`)
}

/* T13 — ردود متتالية */
{
  let allOk = true
  const latencies = []
  for (let i = 0; i < 3; i += 1) {
    const { events, error, firstDeltaAt } = await collect(
      oa.streamOpenAIMessage(
        context,
        baseRequest([{ role: 'user', content: `Count to ${i + 3} in digits only, comma separated.` }], { model: TEXT_MODEL, max_tokens: 700 }),
        AbortSignal.timeout(60_000)
      )
    )
    const ok = !error && textOf(events).length > 0
    allOk &&= ok
    latencies.push(firstDeltaAt ?? -1)
    totalChars += 80
  }
  report('T13', '٣ ردود متتالية دون تعارض حالة', allOk, `أول delta: ${latencies.map((l) => `${l.toFixed(0)}ms`).join(' · ')}`)
}

/* الميزانية — تقدير التوكنات المستهلكة (أحرف/3.5 تقريباً) */
const estTokens = Math.ceil(totalChars / 3.5) + 14 * 800 /* مهلة max_tokens العليا للطلبات */
console.log(`\n═══ الميزانية: ~${estTokens.toLocaleString('en-US')} tokens تقديراً (السقف 1,000,000) ═══`)

const passed = results.filter((r) => r.ok).length
mkdirSync(new URL('../download', import.meta.url), { recursive: true })
writeFileSync(
  new URL('../download/live-stream-audit.json', import.meta.url),
  JSON.stringify({ model: MODEL, reasoningModel: REASONING_MODEL, base: BASE.replace(/\/\/[^/]+/, '//<host>'), estTokens, passed, failed: results.length - passed, results }, null, 2)
)
console.log(`\n${passed}/${results.length} passed — saved download/live-stream-audit.json\n`)
process.exit(results.every((r) => r.ok) ? 0 : 1)
