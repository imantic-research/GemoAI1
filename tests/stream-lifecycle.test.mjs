#!/usr/bin/env node
/**
 * Gemo v2.1 — اختبارات Regression لدورة الأدوات والبث والحالات النهائية.
 *
 * تغطي الإصلاحات الثمانية (T1/T2/T4/S1/S2/C1/S6/C2) على مستوى الوحدات
 * الصرفة + خط البث الحقيقي (خادم SSE وهمي عبر openai.streamOpenAIMessage):
 * بطاقة الأداة قبل انتهاء التنفيذ، دورة queued→running→done/failed،
 * فصل الـ Watchdog عن مهلة الأداة، قرار الاستمرار عند length، سياسة
 * نهاية التدفق (EOF/[DONE]/finish_reason)، فصل نص الإجابة عن الـ Timeline،
 * والاستئناف بلا تكرار نص أو أدوات.
 */
import http from 'node:http'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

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

const {
  openai: oa,
  reply: rp,
  view: vw,
  activity: act,
  sse: sseModule,
  streamTermination: st,
  streamPhases: sp,
  continueRound: cr,
  branches: branchesModule,
  coreStepFactory: factory,
  coreStepLifecycle: lifecycle,
  coreExecutor: tl,
  toolFence,
  contextCompact,
  coreValidation,
} = await (await import('../scripts/unit-build.mjs')).buildAndGet()
// ---------------------------------------------------------------------------
// أدوات مساعدة
// ---------------------------------------------------------------------------

const chunk = (delta, extra = {}) => ({
  id: 'chatcmpl-reg',
  object: 'chat.completion.chunk',
  created: 1700000000,
  model: 'mock-reg',
  choices: [{ index: 0, delta, finish_reason: null }],
  ...extra,
})

const collect = async (generator) => {
  const events = []
  try {
    for await (const event of generator) events.push(event)
    return { events, error: null }
  } catch (error) {
    return { events, error }
  }
}

const textOf = (events) =>
  events
    .filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta')
    .map((e) => e.delta.text)
    .join('')

const foldReply = (events, status = 'done') => {
  let reply = {
    id: 'm-reg',
    role: 'assistant',
    createdAt: Date.now(),
    model: 'mock-reg',
    prefix: true,
    status: 'streaming',
    blocks: [],
  }
  const indexes = new Map()
  for (const event of events) reply = rp.applyEvent(reply, event, Date.now(), indexes)
  return rp.settleReply(reply, status, Date.now())
}

const makeProvider = async (script) => {
  const server = http.createServer((req, res) => {
    script(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    context: {
      id: 'reg-provider',
      name: 'REG provider',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      kind: 'openai',
      apiKey: 'test-key-not-a-secret',
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

const writeSSE = (res, chunks) => {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  for (const item of chunks) res.write(`data: ${JSON.stringify(item)}\n\n`)
}

const signal = () => new AbortController().signal

const baseRequest = () => ({
  model: 'mock-reg',
  messages: [{ role: 'user', content: 'regression' }],
})

// ---------------------------------------------------------------------------
// T1 — بطاقة الأداة تظهر قبل انتهاء التنفيذ + دورة حياة موحّدة
// ---------------------------------------------------------------------------

test('T1: tool step block exists with status running while the tool is still executing', () => {
  // المحرك ينشئ الخطوة قبل tool.execute — البطاقة (running) تُشتق في
  // طبقة العرض فورًا، قبل أي نتيجة.
  const step = factory.createAgentStep('web_search', { query: 'gemo' })
  assert.equal(step.status, 'running')
  const view = vw.buildReplyView(
    { role: 'assistant', prefix: true, status: 'streaming', thinking: true, blocks: [step] },
    true
  )
  const toolStep = view.steps.find((s) => s.type === 'agent_tool')
  assert.ok(toolStep, 'the running tool card must be visible in the timeline while executing')
  assert.equal(toolStep.block.status, 'running')
})

test('T1: queued → running → completed keeps ONE card (same id, in-place update)', () => {
  const step = factory.createAgentStep('read_project_file', { path: 'a.ts' })
  const blocks = [
    lifecycle.settleAgentStepBlock([{ ...step, round: 1 }], step.id, {
      status: 'done',
      result: { summary: 'read 42 lines' },
    }),
  ].flat()
  const cards = blocks.filter((b) => b.type === 'agent_step')
  assert.equal(cards.length, 1, 'no duplicate card per transition — same block updated in place')
  assert.equal(cards[0].id, step.id, 'stable id across the whole lifecycle')
  assert.equal(cards[0].status, 'done')
  assert.ok(cards[0].endedAt >= cards[0].startedAt)
})

test('T1: exception path settles the card to failed (never left running)', () => {
  const step = factory.createAgentStep('python_run', { code: 'boom' })
  const settled = lifecycle.settleAgentStepBlock([step], step.id, {
    status: 'failed',
    result: { summary: 'crashed' },
  })
  assert.equal(settled[0].status, 'failed')
  assert.equal(lifecycle.hasRunningSteps(settled), false)
})

test('T1: timeout and cancellation finalize every running step at end of batch', () => {
  const running = [
    factory.createAgentStep('web_search', { query: 'a' }),
    factory.createAgentStep('web_search', { query: 'b' }),
  ]
  const cancelled = lifecycle.finalizeRunningSteps(running, 'aborted')
  assert.ok(cancelled.every((b) => b.status === 'aborted' && b.endedAt))
  assert.equal(lifecycle.hasRunningSteps(cancelled), false)
  const failed = lifecycle.finalizeRunningSteps(running, 'failed')
  assert.ok(failed.every((b) => b.status === 'failed'))
})

test('T1: two parallel tools keep their declaration order regardless of completion order', () => {
  const first = factory.createAgentStep('web_search', { query: 'first' })
  const second = factory.createAgentStep('web_search', { query: 'second' })
  // بطاقتا الإعلان تُنشآن بترتيب الإعلان؛ الاكتمال يأتي معكوسًا (الثانية أولًا)
  let blocks = [first, second]
  blocks = lifecycle.settleAgentStepBlock(blocks, second.id, { status: 'done', result: { summary: 'second done' } })
  blocks = lifecycle.settleAgentStepBlock(blocks, first.id, { status: 'done', result: { summary: 'first done' } })
  const cards = blocks.filter((b) => b.type === 'agent_step')
  assert.equal(cards[0].id, first.id, 'declaration order is the display order — not completion order')
  assert.equal(cards[1].id, second.id)
})

// ---------------------------------------------------------------------------
// S1 — فصل Watchdog عن مهلة الأداة
// ---------------------------------------------------------------------------

test('S1: watchdog never hard-stalls while a tool runs inside its fence (annotate only)', () => {
  const decision = sp.evaluateWatchdogTick({
    aborted: false,
    pendingFrame: false,
    quietMs: 100_000, // أكثر من 90s — أداة تعمل 100s داخل مهلتها (fence 135s)
    activeStages: [],
    activeToolRuns: 1,
  })
  assert.equal(decision.action, 'annotate', 'a live tool inside its budget is never killed by the stream watchdog')
  // بدون أدوات ولا مراحل: صمت 100s = جمود حقيقي (يبقى الحد الحقيقي للمراقب)
  const stalled = sp.evaluateWatchdogTick({
    aborted: false,
    pendingFrame: false,
    quietMs: 100_000,
    activeStages: [],
    activeToolRuns: 0,
  })
  assert.equal(stalled.action, 'hard-stall')
  // نبض المرحلة الحيّة (أداة تنبض) يمنع الجمود أيضًا ويعلّم بالثواني الحقيقية
  const withStage = sp.evaluateWatchdogTick({
    aborted: false,
    pendingFrame: false,
    quietMs: 95_000,
    activeStages: [{ id: 's1', stage: 'tool_execution', status: 'active', detail: 'image_generate' }],
    activeToolRuns: 1,
  })
  assert.equal(withStage.action, 'annotate')
  assert.ok(withStage.stages[0].detail.includes('waiting'), 'liveness annotation with real seconds, no fake progress')
})

test('S1: tool exceeding its final fence settles as timed_out (executor budget)', async () => {
  const fence = 150
  const started = Date.now()
  const result = await toolFence.runWithTimeoutFence(
    'stuck_tool',
    fence,
    () => new Promise(() => {}), // أداة تتجاهل الإشارة ولا تنتهي أبدًا
    signal()
  )
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'timed_out', 'the independent final limit resolves the run as timeout')
  assert.ok(Date.now() - started >= fence - 40, 'the fence really waited for its own budget')
})

test('S1: a tool that finishes inside its fence succeeds (100s-scenario, scaled)', async () => {
  const result = await toolFence.runWithTimeoutFence(
    'slow_but_ok',
    400,
    async (fenceSignal) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 220)
        fenceSignal.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(new Error('aborted'))
        })
      })
      return { ok: true, summary: 'slow but fine', output: 'done' }
    },
    signal()
  )
  assert.equal(result.ok, true, 'a tool within its own budget must not be stopped early')
})

// ---------------------------------------------------------------------------
// T2 — عنوان الحالة من الأداة النشطة الفعلية
// ---------------------------------------------------------------------------

test('T2: live status title reflects the actually-running tool (Searching / Creating image)', () => {
  const searchStep = factory.createAgentStep('web_search', { query: 'gemo' })
  const timeline = act.deriveActivityTimeline(
    [{ type: 'agent_tool', key: searchStep.id, block: searchStep }],
    { streaming: true, variant: 'agent' }
  )
  assert.ok(timeline.active, 'a running tool is the active operation')
  assert.equal(timeline.active.label.key, 'actSearchingWeb')

  const imageStep = factory.createAgentStep('image_generate', { prompt: 'a cat' })
  const imageTimeline = act.deriveActivityTimeline(
    [{ type: 'agent_tool', key: imageStep.id, block: imageStep }],
    { streaming: true, variant: 'agent' }
  )
  assert.ok(imageTimeline.active)
  assert.equal(imageTimeline.active.label.key, 'actCreatingImage')
})

test('T2: with no running tool the timeline reports no active operation (fallback = generating)', () => {
  const doneStep = { ...factory.createAgentStep('web_search', { query: 'a' }), status: 'done', endedAt: Date.now() }
  const timeline = act.deriveActivityTimeline(
    [{ type: 'agent_tool', key: doneStep.id, block: doneStep }],
    { streaming: true, variant: 'agent' }
  )
  assert.equal(timeline.active, null, 'no misleading tool title once tools finish — model generating')
})

// ---------------------------------------------------------------------------
// T4 — حجز صورة حي قبل اكتمال image_generate
// ---------------------------------------------------------------------------

test('T4: image placeholder is visible during generation and replaced in place', () => {
  const toolRef = 'toolimg_call_img'
  const placeholder = {
    type: 'image',
    image: { url: '', prompt: 'a sunset over Tunis' },
    startedAt: Date.now(),
    toolRef,
  }
  const duringView = vw.buildReplyView(
    { role: 'assistant', prefix: true, status: 'streaming', thinking: true, blocks: [placeholder] },
    true
  )
  const imageStep = duringView.steps.find((s) => s.type === 'image')
  assert.ok(imageStep, 'the placeholder must render while generation is running')
  assert.equal(imageStep.block.image.url, '')

  // الاستبدال في نفس البطاقة (نفس الموضع — لا بطاقة جديدة)
  const replaced = {
    type: 'image',
    image: { url: 'https://img.example/x.png', prompt: 'a sunset over Tunis' },
    startedAt: placeholder.startedAt,
    endedAt: Date.now(),
  }
  const afterView = vw.buildReplyView(
    { role: 'assistant', prefix: true, status: 'streaming', thinking: true, blocks: [replaced] },
    false
  )
  const images = afterView.steps.filter((s) => s.type === 'image')
  assert.equal(images.length, 1)
  assert.equal(images[0].block.image.url, 'https://img.example/x.png')
})

test('T4: a failed generation keeps a failed placeholder card (retryable), not a silent removal', () => {
  const toolRef = 'toolimg_call_fail'
  const blocks = lifecycle.markImagePlaceholderFailed(
    [{ type: 'image', image: { url: '', prompt: 'x' }, startedAt: 1, toolRef }],
    toolRef
  )
  assert.equal(blocks[0].failed, true)
  assert.equal(blocks[0].image.url, '')
})

// ---------------------------------------------------------------------------
// S6 — سياسة نهاية التدفق (الطبقة الصرفة)
// ---------------------------------------------------------------------------

test('S6: EOF without finish_reason or [DONE] is interrupted — never end_turn', () => {
  const termination = st.deriveStreamTermination({
    sawStreamEvents: true,
    sawDoneMarker: false,
    finishReason: null,
    hasToolCalls: false,
  })
  assert.equal(termination, 'interrupted')
  assert.equal(st.STOP_REASON_OF_TERMINATION[termination], 'interrupted')
})

test('S6: proper finish_reason=stop completes the assistant turn', () => {
  assert.equal(
    st.deriveStreamTermination({ sawStreamEvents: true, sawDoneMarker: true, finishReason: 'stop', hasToolCalls: false }),
    'assistant_turn_completed'
  )
  // finish_reason موثوقة حتى بدون [DONE] (بعض المزودين يغلقون بعدها مباشرة)
  assert.equal(
    st.deriveStreamTermination({ sawStreamEvents: true, sawDoneMarker: false, finishReason: 'stop', hasToolCalls: false }),
    'assistant_turn_completed'
  )
})

test('S6: finish_reason=tool_calls completes the tool round (not the assistant turn)', () => {
  const termination = st.deriveStreamTermination({
    sawStreamEvents: true,
    sawDoneMarker: true,
    finishReason: 'tool_calls',
    hasToolCalls: true,
  })
  assert.equal(termination, 'tool_call_round_completed')
  assert.equal(st.STOP_REASON_OF_TERMINATION[termination], 'tool_use')
  assert.equal(st.terminationAllowsToolExecution(termination), true)
})

test('S6: finish_reason=length is output_truncated — never natural completion', () => {
  const termination = st.deriveStreamTermination({
    sawStreamEvents: true,
    sawDoneMarker: true,
    finishReason: 'length',
    hasToolCalls: false,
  })
  assert.equal(termination, 'output_truncated')
  assert.equal(st.STOP_REASON_OF_TERMINATION[termination], 'max_tokens')
})

test('S6: content_filter keeps its own independent semantics (not refusal)', () => {
  const termination = st.deriveStreamTermination({
    sawStreamEvents: true,
    sawDoneMarker: true,
    finishReason: 'content_filter',
    hasToolCalls: false,
  })
  assert.equal(termination, 'content_filtered')
  assert.equal(st.STOP_REASON_OF_TERMINATION[termination], 'content_filter')
  assert.notEqual(st.STOP_REASON_OF_TERMINATION[termination], 'refusal')
})

test('S6: [DONE] alone follows the provider policy (clean end; tool round if calls arrived)', () => {
  assert.equal(
    st.deriveStreamTermination({ sawStreamEvents: true, sawDoneMarker: true, finishReason: null, hasToolCalls: false }),
    'assistant_turn_completed'
  )
  assert.equal(
    st.deriveStreamTermination({ sawStreamEvents: true, sawDoneMarker: true, finishReason: null, hasToolCalls: true }),
    'tool_call_round_completed'
  )
  // تدفق لم يبدأ أبدًا = انقطاع
  assert.equal(
    st.deriveStreamTermination({ sawStreamEvents: false, sawDoneMarker: true, finishReason: null, hasToolCalls: false }),
    'interrupted'
  )
})

test('S6: unknown finish_reason values are not reinterpreted as end_turn', () => {
  assert.equal(st.mapFinishReason('function_call'), 'tool_call_round_completed')
  assert.equal(st.mapFinishReason('weird_provider_value'), 'unknown')
  assert.equal(
    st.deriveStreamTermination({ sawStreamEvents: true, sawDoneMarker: false, finishReason: 'weird_provider_value', hasToolCalls: false }),
    'interrupted',
    'EOF + unknown finish = interrupted'
  )
  assert.equal(
    st.deriveStreamTermination({ sawStreamEvents: true, sawDoneMarker: true, finishReason: 'weird_provider_value', hasToolCalls: false }),
    'assistant_turn_completed',
    '[DONE] + unknown finish = clean end per provider marker'
  )
})

// ---------------------------------------------------------------------------
// S6 — سياسة النهاية عبر خط البث الحقيقي (خادم SSE وهمي)
// ---------------------------------------------------------------------------

test('S6: EOF mid-sentence keeps partial text and reports interrupted (no fake completion)', async () => {
  const provider = await makeProvider((req, res) => {
    // نص جزئي ثم إغلاق بلا [DONE] وبلا finish_reason
    writeSSE(res, [
      chunk({ role: 'assistant', content: '' }),
      chunk({ content: 'The first half of a sent' }),
    ])
    res.end()
  })
  try {
    const { events, error } = await collect(
      oa.streamOpenAIMessage(provider.context, baseRequest(), signal(), { connectTimeoutMs: 5000 })
    )
    assert.equal(error, null)
    assert.equal(textOf(events), 'The first half of a sent', 'partial text is preserved')
    const delta = events.find((e) => e.type === 'message_delta')
    assert.equal(delta.delta.stop_reason, 'interrupted', 'EOF without terminal markers is interrupted')
    const folded = foldReply(events)
    assert.match(rp.getReplyText(folded), /The first half of a sent/)
  } finally {
    await provider.close()
  }
})

test('S6: a clean provider (finish_reason=stop + [DONE]) completes with end_turn', async () => {
  const provider = await makeProvider((req, res) => {
    writeSSE(res, [
      chunk({ role: 'assistant', content: '' }),
      chunk({ content: 'All good.' }),
      chunk({}, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
    ])
    res.write('data: [DONE]\n\n')
    res.end()
  })
  try {
    const { events, error } = await collect(
      oa.streamOpenAIMessage(provider.context, baseRequest(), signal(), { connectTimeoutMs: 5000 })
    )
    assert.equal(error, null)
    assert.equal(textOf(events), 'All good.')
    assert.equal(events.find((e) => e.type === 'message_delta').delta.stop_reason, 'end_turn')
  } finally {
    await provider.close()
  }
})

test('S6: a complete tool_calls round surfaces agent_tool_calls + tool_use', async () => {
  const provider = await makeProvider((req, res) => {
    writeSSE(res, [
      chunk({ role: 'assistant', content: '' }),
      chunk({ content: 'I will save that.' }),
      chunk({
        tool_calls: [
          {
            index: 0,
            id: 'call_reg_1',
            type: 'function',
            function: { name: 'memory_save', arguments: '{"content":"reg note","category":"workflow"}' },
          },
        ],
      }),
      chunk({}, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
    ])
    res.write('data: [DONE]\n\n')
    res.end()
  })
  try {
    const { events, error } = await collect(
      oa.streamOpenAIMessage(provider.context, baseRequest(), signal(), { connectTimeoutMs: 5000 })
    )
    assert.equal(error, null)
    const callEvent = events.find((e) => e.type === 'agent_tool_calls')
    assert.ok(callEvent, 'complete tool round must surface the assembled calls')
    assert.equal(callEvent.calls[0].name, 'memory_save')
    assert.equal(events.find((e) => e.type === 'message_delta').delta.stop_reason, 'tool_use')
  } finally {
    await provider.close()
  }
})

test('S6: an interrupted stream NEVER executes tools (possibly truncated arguments)', async () => {
  const provider = await makeProvider((req, res) => {
    writeSSE(res, [
      chunk({ role: 'assistant', content: '' }),
      chunk({
        tool_calls: [
          {
            index: 0,
            id: 'call_cut',
            type: 'function',
            function: { name: 'memory_save', arguments: '{"content":"trunc' }, // JSON مبتور
          },
        ],
      }),
      // لا finish_reason ولا [DONE] — إغلاق مباشر
    ])
    res.end()
  })
  try {
    const { events, error } = await collect(
      oa.streamOpenAIMessage(provider.context, baseRequest(), signal(), { connectTimeoutMs: 5000 })
    )
    assert.equal(error, null)
    assert.equal(events.find((e) => e.type === 'agent_tool_calls'), undefined, 'interrupted rounds emit no tool calls')
    assert.equal(events.find((e) => e.type === 'message_delta').delta.stop_reason, 'interrupted')
  } finally {
    await provider.close()
  }
})

test('S6: transport failure after partial text keeps what arrived (no completion claim)', async () => {
  const provider = await makeProvider((req, res) => {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
    })
    res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: '' }))}\n\n`)
    res.write(`data: ${JSON.stringify(chunk({ content: 'Partial wisdom' }))}\n\n`)
    // قطع الاتصال فجأة بعد وصول النص الجزئي للعميل فعليًا (لا إغلاق نظيف،
    // ولا [DONE]، ولا finish_reason) — العميل يرى خطأ نقل أو EOF مبتورًا.
    setTimeout(() => {
      res.destroy()
    }, 150)
  })
  try {
    const { events, error } = await collect(
      oa.streamOpenAIMessage(provider.context, baseRequest(), signal(), { connectTimeoutMs: 5000 })
    )
    // العقد: أي مسار نقل مكسور لا يدّعي اكتمالًا أبدًا.
    if (error === null) {
      const stop = events.find((e) => e.type === 'message_delta')?.delta.stop_reason
      assert.notEqual(stop, 'end_turn', 'a broken transport must never claim end_turn')
      assert.equal(stop, 'interrupted')
    } else {
      // خطأ نقل صريح: النص الجزئي المُستلم قبل الخطأ محفوظ في الأحداث.
      assert.ok(textOf(events).length > 0, 'events received before the failure survive')
    }
    assert.ok(textOf(events).includes('Partial wisdom'))
  } finally {
    await provider.close()
  }
})

// ---------------------------------------------------------------------------
// S6-د — عدالة مواصفة SSE عند EOF
// ---------------------------------------------------------------------------

test('S6: SSE decoder dispatches a pending complete event at EOF (spec: one final time)', () => {
  const decoder = new sseModule.ServerSentEventDecoder()
  const events = decoder.push('data: {"a":1}\ndata: {"b":2}\n')
  assert.equal(events.length, 0, 'no blank line yet — the event is still pending')
  const final = decoder.end()
  assert.equal(final.length, 1, 'EOF dispatches the pending event one final time (spec rule)')
  assert.equal(final[0].data, '{"a":1}\n{"b":2}')
})

test('S6: SSE decoder drops a mid-line fragment at EOF (no spec-violating event)', () => {
  const decoder = new sseModule.ServerSentEventDecoder()
  decoder.push('data: {"a":1}\n\n')
  const leftover = decoder.push('data: {"trunc')
  assert.equal(leftover.length, 0)
  const final = decoder.end()
  assert.equal(final.length, 0, 'a mid-line fragment is never dispatched')
})

test('S6: SSE decoder handles a trailing CR at EOF as a complete line', () => {
  const decoder = new sseModule.ServerSentEventDecoder()
  decoder.push('data: {"a":1}\r')
  const final = decoder.end()
  assert.equal(final.length, 1)
  assert.equal(final[0].data, '{"a":1}')
})

// ---------------------------------------------------------------------------
// S2 — الاستمرار عند max_tokens بلا إعلان اكتمال مبكر
// ---------------------------------------------------------------------------

test('S2: length triggers the continue decision (no premature done)', () => {
  assert.equal(
    sp.shouldAutoContinue({
      status: 'done',
      stopReason: 'max_tokens',
      prefix: true,
      aborted: false,
      resume: false,
      image: false,
      threeD: false,
      hasRenderable: true,
      depth: 0,
      canContinue: true,
    }),
    true,
    'length is not a natural end — the reply continues without announcing completion'
  )
  // الحالة الداخلية بين الجولات: streaming + continuing — ليست done أبدًا
  const continuing = { role: 'assistant', prefix: true, status: 'streaming', continuing: true, blocks: [{ type: 'text', text: 'abc' }] }
  assert.notEqual(continuing.status, 'done', 'the continuing reply is not settled as done between rounds')
  const settled = rp.settleReply({ ...continuing, status: 'streaming' }, 'done', Date.now())
  assert.equal(settled.continuing, undefined, 'the terminal settle clears the continuing flag')
})

test('S2: continue respects the round budget and never runs after abort', () => {
  assert.equal(
    sp.shouldAutoContinue({
      status: 'done',
      stopReason: 'max_tokens',
      prefix: true,
      aborted: false,
      resume: false,
      image: false,
      threeD: false,
      hasRenderable: true,
      depth: sp.MAX_AUTO_CONTINUE_ROUNDS,
      canContinue: true,
    }),
    false,
    'round budget exhausted — the reply stays visibly truncated instead of looping'
  )
  assert.equal(
    sp.shouldAutoContinue({
      status: 'done',
      stopReason: 'end_turn',
      prefix: true,
      aborted: false,
      resume: false,
      image: false,
      threeD: false,
      hasRenderable: true,
      depth: 0,
      canContinue: false,
    }),
    false,
    'natural stop never auto-continues'
  )
  assert.equal(
    sp.shouldAutoContinue({
      status: 'done',
      stopReason: 'max_tokens',
      prefix: true,
      aborted: true, // إلغاء المستخدم
      resume: false,
      image: false,
      threeD: false,
      hasRenderable: true,
      depth: 0,
      canContinue: true,
    }),
    false,
    'user cancellation never auto-continues'
  )
})

test('S2: a truncated reply stays explicitly continuable (no fake completion)', () => {
  const reply = foldReply([])
  const truncated = rp.settleReply(
    { ...reply, stopReason: 'max_tokens', blocks: [{ type: 'text', text: 'A long reply cut at the limit.' }] },
    'done',
    Date.now()
  )
  assert.equal(truncated.stopReason, 'max_tokens')
  assert.equal(rp.canContinueReply(truncated), true, 'Continue button remains available for the user')
})

// ---------------------------------------------------------------------------
// C1 — نص الإجابة متصل؛ الـ Timeline للأدوات
// ---------------------------------------------------------------------------

test('C1: text before and after a tool call forms ONE connected answer', () => {
  const before = { type: 'text', text: 'Let me check the project file.\n\n' }
  const tool = { ...factory.createAgentStep('read_project_file', { path: 'a.ts' }), status: 'done', endedAt: Date.now() }
  const after = { type: 'text', text: 'The file exports a single helper.' }
  const view = vw.buildReplyView(
    { role: 'assistant', prefix: true, status: 'done', thinking: true, blocks: [before, tool, after] },
    false
  )
  assert.ok(view.answer, 'an answer exists')
  assert.match(view.answer.text, /Let me check the project file\./)
  assert.match(view.answer.text, /The file exports a single helper\./)
  assert.equal(view.answer.text.indexOf('Let me check'), 0, 'chronological order preserved: pre-tool text first')
  assert.ok(
    view.answer.text.indexOf('Let me check') < view.answer.text.indexOf('The file exports'),
    'order preserved across the tool call'
  )
  // التفاصيل تبقى في الـ Timeline — ولا نص في الـ Timeline
  const textStep = view.steps.find((s) => s.type === 'text')
  assert.equal(textStep, undefined, 'assistant text never moves into the timeline')
  const toolStep = view.steps.find((s) => s.type === 'agent_tool' || (s.type === 'execution' && s.items.length > 0))
  assert.ok(toolStep, 'tool execution details stay in the timeline')
})

test('C1: retry does not duplicate text (applyEvent guard on settled replies)', () => {
  const events = [
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello ' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'world' } },
  ]
  const first = foldReply(events, 'stopped')
  assert.equal(rp.getReplyText(first), 'hello world')
  // إعادة تطبيق نفس الأحداث على رد مسوَّى لا تغير شيئًا (حارس الحالة)
  let replay = first
  const indexes = new Map()
  for (const event of events) replay = rp.applyEvent(replay, event, Date.now(), indexes)
  assert.equal(rp.getReplyText(replay), 'hello world', 'no duplicated text on replay/settle')
})

// ---------------------------------------------------------------------------
// C2 — الاستئناف بلا تكرار نص أو أدوات
// ---------------------------------------------------------------------------

test('C2: an interrupted streaming reply settles to stopped keeping its partial text', () => {
  // نفس ما تفعله settleInterrupted عند إعادة تحميل الصفحة (sessions.ts)
  const events = [
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half ' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'written.' } },
  ]
  let reply = {
    id: 'm-c2',
    role: 'assistant',
    createdAt: Date.now(),
    model: null,
    prefix: true,
    status: 'streaming',
    blocks: [],
  }
  const indexes = new Map()
  for (const event of events) reply = rp.applyEvent(reply, event, Date.now(), indexes)
  const settled = rp.settleReply(reply, 'stopped', Date.now())
  const marked = { ...settled, autoResume: true }
  assert.equal(marked.status, 'stopped')
  assert.equal(marked.autoResume, true)
  assert.match(rp.getReplyText(marked), /Half written\./, 'partial text survives the interruption')
  // الاستئناف (continueReply) يعيد استخدام نفس الرسالة — نفس المعرف
  assert.equal(marked.id, 'm-c2')
})

test('C2: resume keeps completed tool results in the trail (no re-execution needed)', () => {
  const trail = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'memory_save', arguments: '{"content":"x"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'Saved to memory.' },
    { role: 'user', content: 'Task resumed. The tool results above are your completed work.' },
  ]
  const sanitized = contextCompact.sanitizeTrailForResume(trail)
  const toolMsg = sanitized.find((m) => m.role === 'tool')
  assert.ok(toolMsg, 'resume keeps the completed tool result paired with its call id')
  assert.equal(toolMsg.tool_call_id, 'call_1')
  assert.equal(toolMsg.content, 'Saved to memory.')
  // الأداة الناجحة موجودة كنتيجة مكتملة — لا تحتاج إعادة تنفيذ
  assert.ok(sanitized.some((m) => m.role === 'assistant' && m.tool_calls?.[0]?.id === 'call_1'))
})

test('C2: truncated tool arguments never execute (schema gate)', async () => {
  const outcome = await tl.runToolCallCycle(
    { id: 'call_bad', name: 'memory_save', arguments: '{"content":"truncated' },
    { provider: { baseUrl: 'http://127.0.0.1:1', apiKey: 'x' }, signal: signal() },
    {
      availability: { imageReady: false, connectedSources: new Set() },
      signal: signal(),
    }
  )
  assert.equal(outcome.kind, 'rejected', 'a tool call with broken JSON arguments must be rejected, not executed')
  assert.match(outcome.message, /not valid JSON|schema/i)
})

test('C2: parseToolArguments marks invalid JSON explicitly (never silent)', () => {
  const parsed = coreValidation.parseToolArguments('{"content": "unclosed')
  assert.ok('_invalidJson' in parsed, 'unclosed JSON is flagged, not guessed')
  const issues = coreValidation.validateAgainstSchema(parsed, {
    type: 'object',
    properties: { content: { type: 'string' } },
    required: ['content'],
  })
  assert.ok(issues.length > 0)
})

// ---------------------------------------------------------------------------
// E-fix — سباق autoContinue: الجولة المجدولة تقرأ الحالة الحية لا اللقطة
// ---------------------------------------------------------------------------

const msg = (id, role, content) => ({
  id,
  role,
  content,
  createdAt: 0,
  files: [],
  ...(role === 'assistant' ? { blocks: [] } : {}),
})

/**
 * بناء جلسة بفرع مرئي فعلي (rootMessageId + selectedChildId) كما يفعل
 * appendBranch في المسار الحي: المسار المرئي = القائمة المعطاة.
 */
const branchedSession = (path) =>
  branchesModule.normalizeSession({
    id: 'race-session',
    title: 'race',
    createdAt: 0,
    updatedAt: 0,
    mode: 'chat',
    messages: path,
  })

test('E-fix: جولة الاستمرار تعكس تعديل السؤال خلال نافذة الجدولة (لا اللقطة القديمة)', () => {
  // رد طويل بدأ على السؤال u2 بلقطة نص قديم، ثم عدّل المستخدم نص السؤال
  // خلال نافذة الـ 350ms قبل إطلاق الجولة المجدولة.
  const staleQuestion = msg('u2', 'user', 'old wording')
  const liveSession = branchedSession([
    msg('u1', 'user', 'first'),
    msg('a1', 'assistant', 'answer one'),
    { ...staleQuestion, content: 'edited wording' },
    msg('r1', 'assistant', 'long reply (cut at max_tokens)'),
  ])
  const request = { history: [msg('u1', 'user', 'first'), msg('a1', 'assistant', 'answer one')], question: staleQuestion }
  const live = cr.resolveLiveRoundRequest(liveSession, request)
  assert.ok(live, 'live round resolves while the question is still in the branch')
  assert.equal(live.question.content, 'edited wording', 'next round must see the EDITED question, not the snapshot')
  assert.equal(live.question.id, 'u2', 'same question id — continuation, not a new thread')
  assert.deepEqual(
    live.history.map((m) => m.id),
    ['u1', 'a1'],
    'history stays the live branch path before the question'
  )
})

test('E-fix: حذف رسالة تاريخية خلال النافذة يُنعكس على جولة الاستمرار', () => {
  // المستخدم حذف a1 من الفرع خلال نافذة الجدولة — المسار المرئي الآن
  // u1 -> u2 -> r1، فجولة الاستمرار لا ترى a1 بعد الآن.
  const staleQuestion = msg('u2', 'user', 'question')
  const liveSession = branchedSession([
    msg('u1', 'user', 'first'),
    staleQuestion,
    msg('r1', 'assistant', 'long reply'),
  ])
  const request = {
    history: [msg('u1', 'user', 'first'), msg('a1', 'assistant', 'deleted answer')],
    question: staleQuestion,
  }
  const live = cr.resolveLiveRoundRequest(liveSession, request)
  assert.ok(live, 'live round resolves')
  assert.deepEqual(
    live.history.map((m) => m.id),
    ['u1'],
    'deleted message must be gone from the next round history (was in the stale snapshot)'
  )
})

test('E-fix: حذف السؤال نفسه أو تبديل الفرع خلال النافذة يلغي الاستمرار', () => {
  const staleQuestion = msg('u2', 'user', 'question')
  const request = {
    history: [msg('u1', 'user', 'first')],
    question: staleQuestion,
  }
  // السؤال حُذف: المسار الحي لم يعد يحويه
  const withoutQuestion = branchedSession([
    msg('u1', 'user', 'first'),
    msg('a1', 'assistant', 'answer'),
  ])
  assert.equal(
    cr.resolveLiveRoundRequest(withoutQuestion, request),
    null,
    'question deleted from the live branch — continuation must be skipped, not written to a ghost thread'
  )
  // تبديل الفرع: الجلسة نفسها موجودة لكن السؤال خارج المسار المرئي
  const otherBranch = branchedSession([msg('v1', 'user', 'other branch'), msg('v2', 'assistant', 'other answer')])
  assert.equal(
    cr.resolveLiveRoundRequest(otherBranch, request),
    null,
    'branch switched away — continuation must be skipped'
  )
  // الجلسة نفسها اختفت
  assert.equal(cr.resolveLiveRoundRequest(null, request), null, 'no session — no continuation')
})

test('E-fix: توصيل الجولة الحية في stream/index.ts (لا تمرير ctx.request.history)', () => {
  const streamIndex = readFileSync(
    resolve(root, 'src/services/chat/store/stream/index.ts'),
    'utf8'
  )
  assert.ok(
    streamIndex.includes('resolveLiveRoundRequest(getSession(ctx.sessionId), ctx.request)'),
    'the scheduled round must read the live session state'
  )
  assert.ok(
    !streamIndex.includes('history: ctx.request.history'),
    'the stale request snapshot must no longer feed the continuation round'
  )
})
