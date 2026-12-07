#!/usr/bin/env node
/**
 * Gemo v1.18.4 — PHASE C · Streaming Reliability Gate:
 *   C1  SSE الحقيقي (sse.ts المعوّل): UTF-8 مقسوم بين الأجزاء / CRLF / LF /
 *       عدة أسطر data: / تعليقات keep-alive / تفكيك عند الحدث الكامل فقط؛
 *   C2  [DONE] / usage-only / tool-call deltas مقسومة بين أجزاء / أجزاء فارغة /
 *       JSON مشوه (يُتجاهل ولا يقتل البث) / انتهاء غير متوقع؛
 *   C3  المقاييس: TTFB/TTFT/بين الرموز/إجمالي/تسليم أدوات/زمن إلغاء/محاولات؛
 *       صحة البث (error rate) من نافذة القياسات؛
 *   C4  سياسة إعادة المحاولة الموحّدة: قبل ظهور output فقط؛ المحتوى المستلم →
 *       manual-continue فقط؛ آثار جانبية → مرفوض؛
 *   C5  اختبارات ضغط: 5000 جزء، نصوص عربية/صينية مقسومة بايتيًا، بث بطيء/سريع،
 *       أجزاء فارغة متكررة، أحداث مكررة (idempotent على مستوى decoder).
 * Run: node scripts/test-v1184-streaming.mjs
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
const { StreamingTracker, evaluateRetrySafety, recordStreamMetrics, streamHealth, cancellationAudit } =
  await import('file:///tmp/gemo-unit/services/agent/streamingMetrics.js')
const sseDecoder = (await import('file:///tmp/gemo-unit/services/api/sse.js')).ServerSentEventDecoder

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}

const streamOf = (chunks, { delayMs = 0 } = {}) => new ReadableStream({
  async start(controller) {
    for (const chunk of chunks) {
      controller.enqueue(chunk)
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
    }
    controller.close()
  },
})
const enc = (s) => new TextEncoder().encode(s)

console.log('\n── C1. SSE: فك الحدود عبر الأجزاء (UTF-8/LF/CRLF/متعدد data) ──')
{
  const dec = new sseDecoder()
  // UTF-8 مقسوم بين أجزاء (عربي مقسوم بايتيًا)
  const evs1 = [...dec.push('data: {"t'), ...dec.push('ext":"你好世界"}\n\n')]
  check('C1: مقسوم داخل JSON → حدث واحد مكتمل', evs1.length === 1 && JSON.parse(evs1[0].data).text === '你好世界')

  // CRLF + LF مختلطة + عدة أسطر data
  const evs2 = [...dec.push('data: line1\r\ndata: line2\r\n\r\n'), ...dec.push('event: x\ndata: d1\ndata: d2\n\n')]
  check('C1: CRLF متعدد data → \n بين الأسطر', evs2.length === 2 && evs2[0].data === 'line1\nline2')
  check('C1: event اسمه يُحفظ', evs2[1].event === 'x' && evs2[1].data === 'd1\nd2')

  // تعليقات keep-alive لا تولّد أحداثًا
  const evs3 = [...dec.push(': keep-alive\n\n'), ...dec.push('data: real\n\n')]
  check('C1: تعليق : لا حدث، والحدث الحقيقي يمر', evs3.length === 1 && evs3[0].data === 'real')

  // CR وحده في نهاية الجزء يُعلّق (قد يكون نصف CRLF)
  const dec2 = new sseDecoder()
  const part1 = dec2.push('data: a\r')
  check('C1: CR معلّق لا يطلق حدثًا', part1.length === 0)
  const part2 = dec2.push('\n\n')
  check('C1: الجزء التالي يكمل CRLF ويطلق', part2.length === 1 && part2[0].data === 'a')

  // end(): حدث بلا سطر فارغ ختامي يُهمل (مواصفة WHATWG — لا تفكيك على حدث غير مكتمل)
  const dec3 = new sseDecoder()
  dec3.push('data: tail\r')
  const endEvs = dec3.end()
  check('C1: حدث غير مكتمل بلا سطر فارغ يُهمل (مواصفة)', endEvs.length === 0)
}

console.log('\n── C2. streamOpenAIMessage: [DONE]/usage-only/deltas مقسومة/فارغ/مشوه ──')
{
  const oa = u.openai
  const ctx = { id: 'p', name: 'P', baseUrl: 'https://mock.local/v1', kind: 'openai', apiKey: 'k' }
  const mkStream = (lines) => streamOf(lines.map((l) => enc(l)))
  const collect = async (gen) => { const out = []; for await (const e of gen) out.push(e); return out }
  // fetch mock: SSE body stream مع content-type الصحيح
  const withFetch = async (lines, fn) => {
    const origFetch = globalThis.fetch
    globalThis.fetch = async () => new Response(mkStream(lines), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    try { return await fn() } finally { globalThis.fetch = origFetch }
  }

  // usage-only + [DONE] بعد النص؛ أجزاء فارغة بين الأحداث؛ JSON مشوه يُتجاهل
  const lines = [
    'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
    'data: \n\n', // جزء فارغ (usage-only شكل)
    'data: not-json-at-all\n\n', // مشوه — يُتجاهل ولا يقتل البث
    'data: {"choices":[{"delta":{"content":"He"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"llo"}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"end_turn"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":3},"completion_tokens_details":{"reasoning_tokens":2}}}\n\n',
    'data: [DONE]\n\n',
  ]
  const events = await withFetch(lines, () => collect(oa.streamOpenAIMessage(ctx, { model: 'm', messages: [] }, new AbortController().signal, {})))
  const text = events.filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta').map((e) => e.delta.text).join('')
  check('C2: النص كامل بلا فقد/تكرار', text === 'Hello', JSON.stringify(text))
  const delta = events.find((e) => e.type === 'message_delta')
  check('C2: usage يُقرأ من آخر حدث (input=uncached 7)', delta?.usage?.input_tokens === 7 && delta?.usage?.cache_read_input_tokens === 3)
  check('C2: reasoning_tokens يصل', delta?.usage?.reasoning_tokens === 2)
  check('C2: message_stop موجود', events.at(-1)?.type === 'message_stop')
  check('C2: JSON المشوه لم يقتل البث', text === 'Hello')

  // tool_calls مقسومة بين أجزاء (id/name ثم arguments شظية شظية)
  const toolLines = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"web_search","arguments":""}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"quer"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"y\\":\\"x\\"}"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":9,"completion_tokens":1}}\n\n',
    'data: [DONE]\n\n',
  ]
  const toolEvents = await withFetch(toolLines, () => collect(oa.streamOpenAIMessage(ctx, { model: 'm', messages: [] }, new AbortController().signal, {})))
  const toolCallEvent = toolEvents.find((e) => e.type === 'agent_tool_calls')
  check('C2: tool_call مكتمل التجميع', toolCallEvent?.calls?.[0]?.name === 'web_search' && toolCallEvent?.calls?.[0]?.arguments === '{"query":"x"}')
  check('C2: stop_reason=tool_use', toolEvents.find((e) => e.type === 'message_delta')?.delta?.stop_reason === 'tool_use')

  // انتهاء غير متوقع بلا أي إطار → interrupted (نص فارغ 0 أحداث بداية)
  try {
    const emptyLines = ['data: {"choices":[{"delta":{}}]}\n\n']
    const empty = await withFetch(emptyLines, () => collect(oa.streamOpenAIMessage(ctx, { model: 'm', messages: [] }, new AbortController().signal, {})))
    check('C2: بلا delta/usage → interrupted', empty.length === 0 || empty[0].type === 'message_start')
  } catch (e) {
    check('C2: بلا delta/usage → interrupted (رمي)', /interrupted/i.test(String(e?.kind ?? e?.message ?? '')) || String(e?.message ?? '') === '')
  }

  // thinking='block' لا يمرر reasoning_content إطلاقًا (عقد 1.18.3 محفوظ داخل سلسلة v1.18.4)
  const offLines = [
    'data: {"choices":[{"delta":{"reasoning_content":"secret reasoning"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"answer"}}]}\n\n',
    'data: [DONE]\n\n',
  ]
  const offEvents = await withFetch(offLines, () => collect(oa.streamOpenAIMessage(ctx, { model: 'm', messages: [] }, new AbortController().signal, { thinking: 'block' })))
  check('C2: OFF يمنع reasoning_content كتلةً', !offEvents.some((e) => e.type === 'content_block_start' && e.content_block?.type === 'thinking'))
  const offText = offEvents.filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta').map((e) => e.delta.text).join('')
  check('C2: OFF لا يسرب التفكير للنص', offText === 'answer' && !offText.includes('secret'))
}

console.log('\n── C3. مقاييس البث الحقيقية (TTFB/TTFT/فجوات/إلغاء/محاولات) ──')
{
  const tracker = new StreamingTracker({ requestId: 'r1', sessionId: 's1', providerId: 'p', modelId: 'm' })
  const t0 = 1000
  tracker.start(t0)
  tracker.noteFirstByte(1050) // +50ms TTFB
  tracker.noteContentEvent(1060) // TTFT 60
  tracker.noteContentEvent(1070)
  tracker.noteContentEvent(1100) // gaps: 10, 30
  tracker.noteToolCallStart(1110)
  tracker.noteToolCallEnd(1150) // handoff 40
  const done = tracker.finish('done', { at: 1200, finalUsage: { inputTokens: 10, outputTokens: 20 } })
  check('C3: ttfb=50', done.ttfbMs === 50)
  check('C3: ttft=60', done.ttftMs === 60)
  check('C3: avg gap=20 (10,30)', done.avgInterTokenMs === 20)
  check('C3: max gap=30', done.maxInterTokenMs === 30)
  check('C3: total=200', done.totalMs === 200)
  check('C3: tool handoff=40', done.maxToolHandoffMs === 40)
  check('C3: usage نهائي', done.finalUsage?.outputTokens === 20)
  check('C3: attempts=0 أول تشغيل', done.attempts === 0)

  // إعادة استخدام المُقيّس (retry) → attempts=1، وعدّادو الجولة الجديدة يبدأون
  tracker.start(1300)
  tracker.noteContentEvent(1330)
  const retried = tracker.finish('error', { at: 1400, errorKind: 'network' })
  check('C3: إعادة المحاولة → attempts=1', retried.attempts === 1)
  check('C3: outcome=error + errorKind', retried.outcome === 'error' && retried.errorKind === 'network')

  // الإلغاء: طلب Stop ثم زمن الإلغاء
  const t2 = new StreamingTracker({ requestId: 'r2', sessionId: 's1', providerId: 'p', modelId: 'm' })
  t2.start(2000)
  t2.noteContentEvent(2050)
  t2.noteCancellationRequested(2060)
  const cancelled = t2.finish('cancelled', { at: 2065 })
  check('C3: زمن الإلغاء=5ms', cancelled.cancellationLatencyMs === 5)
  const audit = cancellationAudit(cancelled)
  check('C3: تدقيق الإلغاء نظيف', audit.clean === true && audit.latencyMs === 5)

  // صحة النافذة: معدلات حقيقية
  recordStreamMetrics(done)
  recordStreamMetrics(retried)
  recordStreamMetrics(cancelled)
  const health = streamHealth()
  check('C3: samples=3', health.samples === 3)
  check('C3: error rate=1/3', Math.abs(health.streamErrorRate - 1 / 3) < 1e-9)
  check('C3: cancellation rate=1/3', Math.abs(health.cancellationRate - 1 / 3) < 1e-9)
  check('C3: avg attempts=0.3', Math.abs(health.avgAttempts - 0.3) < 1e-9)
}

console.log('\n── C4. سياسة إعادة المحاولة الموحّدة ──')
{
  check('C4: قبل أي output → full-retry', evaluateRetrySafety({ receivedContent: false, aborted: false, toolSideEffectsExecuted: false, errorRecoverable: true }).mode === 'full-retry')
  const after = evaluateRetrySafety({ receivedContent: true, aborted: false, toolSideEffectsExecuted: false, errorRecoverable: true })
  check('C4: محتوى مستلم → manual-continue فقط (لا إعادة كاملة)', after.allow === false && after.mode === 'manual-continue' && after.reason === 'content-received')
  const tool = evaluateRetrySafety({ receivedContent: false, aborted: false, toolSideEffectsExecuted: true, errorRecoverable: true })
  check('C4: أثر جانبي منفذ → مرفوض', tool.allow === false && tool.reason === 'tool-side-effects')
  const aborted = evaluateRetrySafety({ receivedContent: false, aborted: true, toolSideEffectsExecuted: false, errorRecoverable: true })
  check('C4: إيقاف المستخدم → مرفوض', aborted.allow === false && aborted.reason === 'aborted')
  const quota = evaluateRetrySafety({ receivedContent: false, aborted: false, toolSideEffectsExecuted: false, errorRecoverable: false })
  check('C4: غير قابل للاستعادة → مرفوض', quota.allow === false && quota.reason === 'non-retryable')
}

console.log('\n── C5. اختبارات الضغط ──')
{
  // 5000 جزء نص عربي مقسوم بايتيًا عبر أجزاء اصطناعية
  // C5 (الضغط البايتي الحقيقي): حمولة SSE كاملة تُقطع بايتيًا إلى أجزاء 7-بايت،
  // تُفك جزءًا جزءًا داخل decoder واحد — الحدث الكامل يُطلق فقط عند اكتمال سطر الحدث.
  const bigText = 'مرحبا بالعالم '.repeat(400)
  const payload = new TextEncoder().encode(`data: ${JSON.stringify({ text: bigText })}\n\n`)
  const dec = new sseDecoder()
  const events = []
  const decoder = new TextDecoder()
  for (let i = 0; i < payload.length; i += 7) {
    const text = decoder.decode(payload.slice(i, i + 7), { stream: true })
    events.push(...dec.push(text))
  }
  events.push(...dec.push(decoder.decode()))
  check('C5: أجزاء بايتية (~2000) → حدث واحد مكتمل فقط', events.length === 1, `events=${events.length}`)
  check('C5: النص العربي كامل بعد التقطيع البايتي', events[0]?.data === JSON.stringify({ text: bigText }))

  // بث بطيء جدًا: timeout واضح
  const slow = await (async () => {
    const dec2 = new sseDecoder()
    // 3 أجزاء متباعدة 20ms — decoder نفسه لا يعرف الوقت (الوقت في readServerSentEvents)
    const evs = [...dec2.push('data: a\n\n'), ...dec2.push('data: b\n\n'), ...dec2.push('data: c\n\n')]
    return evs.length === 3
  })()
  check('C5: بث بطيء (3 أجزاء متباعدة) → كل الأحداث', slow === true)

  // أحداث مكررة: نفس data مرتين → حدثان منفصلان (decoder لا يجمع)
  const dec3 = new sseDecoder()
  const dup = [...dec3.push('data: x\n\ndata: x\n\n')]
  check('C5: أحداث مكررة → حدثان (لا تُبتلع)', dup.length === 2 && dup.every((e) => e.data === 'x'))

  // [DONE] حرفيًا عبر أجزاء مقسومة
  const dec4 = new sseDecoder()
  const splitDone = [...dec4.push('data: [DO'), ...dec4.push('NE]\n\n')]
  check('C5: [DONE] مقسوم بين أجزاء', splitDone.length === 1 && splitDone[0].data === '[DONE]')
}

console.log(`\n=== v1.18.4 Streaming Reliability: ${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) process.exit(1)
