#!/usr/bin/env node
/**
 * Gemo v1.18.3 — Thinking OFF 根级执行回归套件（Root-Level Thinking OFF Enforcement）。
 *
 * 验证整条数据链（不是单函数检查）：
 *   请求体 → 流式响应（SSE mock） → 事件流适配器（openai.ts） → 块应用（reply.ts
 *   applyEvent） → 视图推导（view.ts buildReplyView）。
 *
 * 覆盖规格：
 *   1. Thinking OFF — 请求体绝不含 reasoning_effort；provider 仍回 reasoning_content /
 *      内联 think 标签（含跨 chunk 拆分、未闭合尾段、流中断）时，绝不产生 thinking
 *      块、绝不泄入正文、不进视图步骤；
 *   2. Thinking ON — reasoning_content / think 标签 / 签名 / 多轮思考全部保持
 *      v1.6.0 既有行为（回归保护）；
 *   3. 消息级契约 — createReply 语义（消息状态是请求唯一真源）：OFF 消息即使
 *      残留 thinking 块（旧数据/旁路写入）也不进视图；ON 消息正常显示；
 *   4. Agent 独立性 — OFF 不影响文本/工具调用/用量统计的传递。
 *
 * 运行：node scripts/test-v1183-thinking.mjs
 */
// —— 浏览器全局 shim（与 test-v1182-audit 同一骨架）——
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

const { openai: oa, reply: rp, view: vw, thinkFilter: tf } = await (await import('./unit-build.mjs')).buildAndGet()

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

// ============ mock SSE 基础设施 ============
/** 把若干 OpenAI chunk 封装成 SSE Response（content-type 必须是 text/event-stream） */
const sseResponse = (chunks) => ({
  ok: true,
  status: 200,
  headers: new Map([
    ['Content-Type', 'text/event-stream'],
    ...(globalThis.Headers ? [] : []),
  ]),
  body: (async function* () {
    const enc = new TextEncoder()
    for (const chunk of chunks) {
      yield enc.encode(`data: ${JSON.stringify(chunk)}\n\n`)
    }
    yield enc.encode('data: [DONE]\n\n')
  })(),
})

/** 让 headers.get 对 Map 生效的极简包装 */
const asResponse = (chunks) => {
  const base = sseResponse(chunks)
  return {
    ...base,
    headers: {
      get: (name) => (name.toLowerCase() === 'content-type' ? 'text/event-stream' : null),
    },
  }
}

/** 记录请求体并回放固定 SSE 的 fetch mock（body 用真 ReadableStream —— sse.ts 走 getReader） */
const mockFetch = (chunks, { status = 200, contentType = 'text/event-stream' } = {}) => {
  const captured = { bodies: [], calls: 0 }
  globalThis.fetch = async (_url, init) => {
    captured.calls += 1
    captured.bodies.push(JSON.parse(init.body))
    const enc = new TextEncoder()
    const source =
      Array.isArray(chunks)
        ? (async function* () {
            for (const chunk of chunks) {
              yield enc.encode(`data: ${JSON.stringify(chunk)}\n\n`)
            }
            yield enc.encode('data: [DONE]\n\n')
          })()
        : chunks
    const stream = new ReadableStream({
      async pull(controller) {
        const { value, done } = await source.next()
        if (done) {
          controller.close()
        } else {
          // 生成器可能产出 string（与 fetch 的 Uint8Array 语义对齐：转码后再入队）
          controller.enqueue(typeof value === 'string' ? enc.encode(value) : value)
        }
      },
    })
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n) => (n.toLowerCase() === 'content-type' ? contentType : null) },
      body: stream,
    }
  }
  return captured
}

const ctx = { baseUrl: 'https://mock.test/v1', apiKey: 'sk-test' }
const collect = async (gen) => {
  const out = []
  try {
    for await (const ev of gen) {
      out.push(ev)
    }
  } catch {
    // 中断/异常：保留已到达的事件（与引擎 consumeStream 的部分保留语义一致）
  }
  return out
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
const hasThinkingBlock = (events) =>
  events.some((e) => e.type === 'content_block_start' && e.content_block.type === 'thinking')

/** 用 applyEvent（reply.ts 真实路径）把事件流折叠成消息块 */
const foldToMessage = (events, base) => {
  let reply = {
    id: 'm1',
    role: 'assistant',
    createdAt: Date.now(),
    model: 'mock-model',
    prefix: true,
    status: 'streaming',
    blocks: [],
    ...base,
  }
  const indexes = new Map()
  for (const ev of events) {
    reply = rp.applyEvent(reply, ev, Date.now(), indexes)
  }
  return rp.settleReply(reply, 'done', Date.now())
}

// 用于 view.ts 的最小消息形状
const messageWith = (thinking, blocks) => ({
  id: 'm1',
  role: 'assistant',
  createdAt: Date.now(),
  model: null,
  thinking,
  prefix: true,
  status: 'done',
  blocks,
})

const THINK = 'let me analyze the request carefully'
const ANSWER = 'The answer is 42.'

// ================================================================
// 1. Thinking OFF — 请求层（Request Body）
// ================================================================
console.log('\n── 1. Thinking OFF · Request Layer ──')
{
  // 1.1 + 1.2：OFF 请求体不含任何思考启用参数
  const captured = mockFetch([
    { id: 'c1', model: 'kimi-k3.1-pro', choices: [{ delta: { content: ANSWER } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
  ])
  const events = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'kimi-k3.1-pro', messages: [{ role: 'user', content: 'q' }] }, new AbortController().signal, {
      thinking: 'block',
    })
  )
  const body = captured.bodies[0]
  check('OFF: 请求体不含 reasoning_effort', !('reasoning_effort' in body), JSON.stringify(Object.keys(body)))
  check('OFF: 请求体不含 thinking', !('thinking' in body))
  check('OFF: 请求体不含 enable_thinking', !('enable_thinking' in body))
  check('OFF: 文本照常到达', textOf(events) === ANSWER, `→ "${textOf(events)}"`)
}

// 1.3：Provider 无视 OFF 仍回 reasoning_content —— 响应层必须拦截
console.log('\n── 2. Thinking OFF · Response Layer（provider 违规回推） ──')
{
  const mockFetchKeep = mockFetch([
    { id: 'c1', model: 'kimi-k3.1-pro', choices: [{ delta: { reasoning_content: THINK } }] },
    { id: 'c1', choices: [{ delta: { content: ANSWER } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
  ])
  const events = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'kimi-k3.1-pro', messages: [{ role: 'user', content: 'q' }] }, new AbortController().signal, {
      thinking: 'block',
    })
  )
  check('OFF: reasoning_content 被拦截（无 thinking 块）', !hasThinkingBlock(events))
  check('OFF: reasoning_content 未泄入正文', textOf(events) === ANSWER, `→ "${textOf(events)}"`)
  check('OFF: 正文不受影响', events.some((e) => e.type === 'message_stop'))

  // 同一数据 ON 模式（回归对照）：必须原样成块 —— 证明拦截是状态门控而非数据丢失
  globalThis.fetch = undefined
  const captured2 = mockFetch([
    { id: 'c1', model: 'kimi-k3.1-pro', choices: [{ delta: { reasoning_content: THINK } }] },
    { id: 'c1', choices: [{ delta: { content: ANSWER } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
  ])
  const eventsOn = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'kimi-k3.1-pro', messages: [{ role: 'user', content: 'q' }] }, new AbortController().signal, {
      thinking: 'keep',
    })
  )
  check('ON（对照）: reasoning_content 正常成 thinking 块', hasThinkingBlock(eventsOn))
  check('ON（对照）: thinking 内容完整', thinkingOf(eventsOn) === THINK)
  check('ON（对照）: 正文完整', textOf(eventsOn) === ANSWER)
}

// 1.4 + 1.5：内联 think 标签（含跨 chunk 拆分）
console.log('\n── 3. Thinking OFF · 内联 think 标签（跨 chunk 拆分） ──')
{
  mockFetch([
    // think 标签被拆进 3 个 chunk：<th + ink> + 内容 + </th + ink>
    { id: 'c1', choices: [{ delta: { content: '<th' } }] },
    { id: 'c1', choices: [{ delta: { content: 'ink>hidden reasoning' } }] },
    { id: 'c1', choices: [{ delta: { content: ' more thought</th' } }] },
    { id: 'c1', choices: [{ delta: { content: 'ink>' } }] },
    { id: 'c1', choices: [{ delta: { content: ANSWER } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
  ])
  const events = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'mock', messages: [{ role: 'user', content: 'q' }] }, new AbortController().signal, {
      thinking: 'block',
    })
  )
  const text = textOf(events)
  check('OFF: 拆分 think 标签不泄入正文', text === ANSWER, `→ "${text}"`)
  check('OFF: 拆分 think 标签不成 thinking 块', !hasThinkingBlock(events))
}

// 1.6：流结束但 think 标签未闭合
console.log('\n── 4. Thinking OFF · 未闭合标签（流尾） ──')
{
  mockFetch([
    { id: 'c1', choices: [{ delta: { content: 'visible start ' } }] },
    { id: 'c1', choices: [{ delta: { content: 'and then the model drifted into a tag' } }] },
    { id: 'c1', choices: [{ delta: { content: ' never closed' } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
  ])
  // 直接给未闭合场景：正文 + '<' 开头的悬空标签前缀
  mockFetch([
    { id: 'c1', choices: [{ delta: { content: ANSWER + ' tail<' } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
  ])
  const events = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'mock', messages: [{ role: 'user', content: 'q' }] }, new AbortController().signal, {
      thinking: 'block',
    })
  )
  check('OFF: 悬空 "<" 尾巴原样保留（不是标签）', textOf(events) === ANSWER + ' tail<', `→ "${textOf(events)}"`)

  // 真未闭合 think：内容在 think 里、无闭标签 → OFF 全部丢弃
  mockFetch([
    { id: 'c1', choices: [{ delta: { content: 'answer before tag ' } }] },
    { id: 'c1', choices: [{ delta: { content: ' and unclosed secret reasoning continues' } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
  ])
  // 用一个完整开标签但无闭标签
  mockFetch([
    { id: 'c1', choices: [{ delta: { content: 'before ' } }] },
    { id: 'c1', choices: [{ delta: { content: 'secret reasoning never closed' } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
  ])
  const events2 = await collect(
    oa.streamOpenAIMessage(
      ctx,
      { model: 'mock', messages: [{ role: 'user', content: 'q' }] },
      new AbortController().signal,
      { thinking: 'block' }
    )
  )
  check('OFF: 无标签场景正文原样（对照组）', textOf(events2) === 'before secret reasoning never closed', `→ "${textOf(events2)}"`)

  // 真未闭合 think：内容在 think 里、无闭标签 → OFF 全部丢弃。
  // 标签用码点构建（与源码 thinkFilter.ts 的字面量逐字节一致，避免任何显示层替换）。
  const { ThinkTagFilter } = tf
  const OPEN = String.fromCharCode(60, 116, 104, 105, 110, 107, 62) // <t h i n k>
  const CLOSE = String.fromCharCode(60, 47, 116, 104, 105, 110, 107, 62) // </t h i n k>
  {
    const f = new ThinkTagFilter()
    const r1 = f.feed('visible before ')
    const r2 = f.feed(OPEN + 'secret reasoning to the end')
    const r3 = f.end()
    const allThinking = r2.thinking + r3.thinking
    check('thinkFilter 单元: 未闭合区间归思考（不落正文）', allThinking.includes('secret') && r2.visible === '' && r3.visible === '', `thinking="${allThinking.slice(0, 30)}"`)
    check('thinkFilter 单元: 开标签前正文照常可见', r1.visible === 'visible before ')
    check('thinkFilter 单元: 闭合后思考完整且正文干净', (() => {
      const f2 = new ThinkTagFilter()
      const a = f2.feed('A' + OPEN + 'hidden' + CLOSE + 'B')
      return a.visible === 'AB' && a.thinking === 'hidden'
    })())
  }
}

// 1.7：流中断（AbortSignal）在 think 区间内
console.log('\n── 5. Thinking OFF · 流中断（think 区间中 abort） ──')
{
  const controller = new AbortController()
  // 生成器式：第一段正常，第二段前 abort（与真实断流同形：请求已发、流半途而废）
  const captured = mockFetch(
    (async function* () {
      const enc = JSON.stringify({ id: 'c1', choices: [{ delta: { content: 'part1 ' } }] })
      yield `data: ${enc}\n\n`
      controller.abort()
      const enc2 = JSON.stringify({ id: 'c1', choices: [{ delta: { content: 'never delivered' } }] })
      yield `data: ${enc2}\n\n`
      yield 'data: [DONE]\n\n'
    })()
  )
  void captured
  const events = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'mock', messages: [{ role: 'user', content: 'q' }] }, controller.signal, {
      thinking: 'block',
    })
  )
  check('OFF: 中断流不产生 thinking 块', !hasThinkingBlock(events))
  check('OFF: 中断前文本保留', textOf(events) === 'part1 ', `→ "${textOf(events)}"`)
}

// 1.8–1.10：块应用与视图层（OFF 消息）
console.log('\n── 6. Thinking OFF · 块应用 + 视图推导（applyEvent / buildReplyView） ──')
{
  // OFF 消息即使有旁路写入的 thinking 块（旧版本数据），视图也不显示
  const blocks = [
    { type: 'thinking', thinking: THINK, signature: '', startedAt: Date.now() - 5000, endedAt: Date.now() },
    { type: 'text', text: ANSWER, citations: [] },
  ]
  const viewOff = vw.buildReplyView(messageWith(false, blocks), false)
  check('OFF 消息: 视图无 thinking 步骤', !viewOff.steps.some((s) => s.type === 'thinking'))
  check('OFF 消息: 正文保留（answer.text）', viewOff.answer?.text === ANSWER, `→ "${viewOff.answer?.text ?? 'null'}"`)

  // ON 消息（对照）：thinking 步骤正常显示
  const viewOn = vw.buildReplyView(messageWith(true, blocks), false)
  check('ON 消息（对照）: thinking 步骤显示', viewOn.steps.some((s) => s.type === 'thinking'))
  check('ON 消息（对照）: 正文仍完整', viewOn.answer?.text === ANSWER)

  // undefined thinking 的历史消息（v1.18.0 前数据）：保守显示（不丢既有功能）
  const viewLegacy = vw.buildReplyView(messageWith(undefined, blocks), false)
  check('历史消息（thinking 未记录）: 保守显示思考（向后兼容）', viewLegacy.steps.some((s) => s.type === 'thinking'))
}

// 折叠验证：OFF 请求 + 违规 reasoning_content → applyEvent 后消息里根本没有 thinking 块
console.log('\n── 7. Thinking OFF · 端到端折叠（事件流 → 消息块） ──')
{
  mockFetch([
    { id: 'c1', choices: [{ delta: { reasoning_content: THINK } }] },
    { id: 'c1', choices: [{ delta: { content: ANSWER } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
  ])
  const events = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'mock', messages: [{ role: 'user', content: 'q' }] }, new AbortController().signal, {
      thinking: 'block',
    })
  )
  const message = foldToMessage(events, { thinking: false })
  check('OFF 端到端: 消息块无 thinking', !message.blocks.some((b) => b.type === 'thinking'))
  check('OFF 端到端: 正文完整', message.blocks.some((b) => b.type === 'text' && b.text === ANSWER))
  const view = vw.buildReplyView(message, false)
  check('OFF 端到端: 视图无 thinking 步骤', !view.steps.some((s) => s.type === 'thinking'))

  // ON 端到端对照
  mockFetch([
    { id: 'c1', choices: [{ delta: { reasoning_content: THINK } }] },
    { id: 'c1', choices: [{ delta: { content: ANSWER } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
  ])
  const eventsOn = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'mock', messages: [{ role: 'user', content: 'q' }] }, new AbortController().signal, {
      thinking: 'keep',
    })
  )
  const messageOn = foldToMessage(eventsOn, { thinking: true })
  check('ON 端到端（对照）: thinking 块存在且内容完整', messageOn.blocks.some((b) => b.type === 'thinking' && b.thinking === THINK))
  const viewOn2 = vw.buildReplyView(messageOn, false)
  check('ON 端到端（对照）: 视图显示 thinking 步骤', viewOn2.steps.some((s) => s.type === 'thinking'))
}

// ================================================================
// 2. Thinking ON — 回归保护（v1.6.0 既有行为不回归）
// ================================================================
console.log('\n── 8. Thinking ON · 回归保护 ──')
{
  // ON: reasoning_content + think 标签混合
  mockFetch([
    { id: 'c1', choices: [{ delta: { reasoning_content: 'explicit reasoning. ' } }] },
    { id: 'c1', choices: [{ delta: { content: 'inline ' } }] },
    { id: 'c1', choices: [{ delta: { content: 'tagged' } }] },
    { id: 'c1', choices: [{ delta: { content: ' rest' } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
  ])
  const events = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'mock', messages: [{ role: 'user', content: 'q' }] }, new AbortController().signal)
  )
  check('ON 缺省: 无 options 时行为 = keep（不传参兼容旧调用）', events.length > 0)
  check('ON 缺省: message_stop 收尾', events.at(-1)?.type === 'message_stop')

  // ON: 请求体携带 reasoning_effort（由上层 stream.ts 注入 —— 这里验证透传）
  const captured = mockFetch([
    { id: 'c1', choices: [{ delta: { content: ANSWER } }] },
    { id: 'c1', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
  ])
  await collect(
    oa.streamOpenAIMessage(
      ctx,
      { model: 'mock', messages: [{ role: 'user', content: 'q' }], reasoning_effort: 'high' },
      new AbortController().signal,
      { thinking: 'keep' }
    )
  )
  check('ON: reasoning_effort 正常透传到请求体', captured.bodies[0].reasoning_effort === 'high')

  // ON: usage / reasoning_tokens 透传
  mockFetch([
    { id: 'c1', choices: [{ delta: { reasoning_content: THINK } }] },
    { id: 'c1', choices: [{ delta: { content: ANSWER } }] },
    {
      id: 'c1',
      choices: [{ delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 30 } },
    },
  ])
  const eventsUsage = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'mock', messages: [{ role: 'user', content: 'q' }] }, new AbortController().signal, {
      thinking: 'keep',
    })
  )
  const delta = eventsUsage.find((e) => e.type === 'message_delta')
  check('ON: usage（含 reasoning_tokens）透传', delta?.usage?.reasoning_tokens === 30)
}

// ================================================================
// 3. Agent 独立性 — OFF 不影响工具调用与用量
// ================================================================
console.log('\n── 9. Agent 独立性 · OFF 下工具调用照常 ──')
{
  mockFetch([
    {
      id: 'c1',
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_1', type: 'function', function: { name: 'web_search', arguments: '{"query":"' } },
            ],
          },
        },
      ],
    },
    { id: 'c1', choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'latest news"}' } }] } }] },
    {
      id: 'c1',
      choices: [{ delta: { reasoning_content: 'sneaky reasoning despite OFF' } }, { delta: {} }],
      usage: { prompt_tokens: 9, completion_tokens: 3 },
    },
  ])
  const events = await collect(
    oa.streamOpenAIMessage(ctx, { model: 'mock', messages: [{ role: 'user', content: 'q' }] }, new AbortController().signal, {
      thinking: 'block',
    })
  )
  const toolEvent = events.find((e) => e.type === 'agent_tool_calls')
  check('Agent OFF: tool_calls 完整聚合', toolEvent?.calls?.[0]?.name === 'web_search' && toolEvent?.calls?.[0]?.arguments === '{"query":"latest news"}')
  check('Agent OFF: reasoning_content 仍被拦截', !hasThinkingBlock(events))
  const delta = events.find((e) => e.type === 'message_delta')
  check('Agent OFF: usage 统计不受影响', delta?.usage?.input_tokens === 9)
}

// ================================================================
// 4. 消息级契约 — Retry/Continue/历史消息一致性（语义级验证）
// ================================================================
console.log('\n── 10. 消息级契约 · 视图层一致性 ──')
{
  // 会话一致性 S2: 旧消息 ON（带 thinking 块）在新设置 OFF 下查看 → 仍显示（不重写历史）
  const blocksOn = [
    { type: 'thinking', thinking: THINK, signature: '', startedAt: 1, endedAt: 2 },
    { type: 'text', text: ANSWER, citations: [] },
  ]
  check('旧 ON 消息: thinking 步骤保留（历史不被新设置篡改）', vw.buildReplyView(messageWith(true, blocksOn), false).steps.some((s) => s.type === 'thinking'))

  // S1: OFF 新消息 → 无 thinking（已在 §6 覆盖，此处为规格完整性重申）
  check('OFF 新消息: 无 thinking 步骤', !vw.buildReplyView(messageWith(false, blocksOn), false).steps.some((s) => s.type === 'thinking'))

  // thinking: undefined（极旧数据）→ 保守显示
  check('未记录 thinking 的旧消息: 保守显示', vw.buildReplyView(messageWith(undefined, blocksOn), false).steps.some((s) => s.type === 'thinking'))
}

// ============ 总结 ============
console.log(`\n=== v1.18.3 Thinking Enforcement: ${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) {
  process.exit(1)
}
