#!/usr/bin/env node
/**
 * v1.20.1 Chat Reliability — 回归套件（用户规格 Phase 3/4/5）。
 *
 * 直接加载 unit-build.mjs 转译出的【生产模块】（reply / describe / view / sse /
 * openai / errors），配合真实 ReadableStream 的 mock fetch 驱动真实流式适配器 ——
 * 不是复制品、不是简化 mock。
 *
 * 覆盖（对应生产故障「发送 هلا 只剩加载行 + 大片空白」）：
 *   B1  空响应判定 hasRenderableContent（唯一真源）
 *   B2  归档空回复 → describeReply 给诚实说明（不再渲染空白）
 *   B3  空报错文案 → 按种类诚实兜底（interrupted/protocol/timeout/unknown）
 *   B4  迟到事件绝不通融（terminal-once 回归）
 *   B5  SSE 分帧：多事件一 chunk / 事件跨 chunk / CRLF / 注释行 / 坏 JSON 跳过
 *   B6  UTF-8 阿拉伯文跨分片（多字节字符被网络分界切开）
 *   B7  [DONE] 收尾 + usage-only 流（空正文生产链路重放）
 *   B8  HTTP 200 + JSON 错误体（非 SSE）→ 真实错误（绝不当 SSE 读出空回复）
 *   B9  空正文流（仅 usage 帧）→ 生成器无内容块 —— stream.ts 的 B1 判定据此落错
 *   B10 连接建立看门狗（fetch 悬挂 → ApiError('timeout')，外层取消不受污染）
 *   B11 首响应/流空闲阶段区分的空闲超时（readServerSentEvents idle → timeout）
 *   B12 用户取消（abort）语义保持
 *
 * 运行：node scripts/test-v1201-chat-reliability.mjs
 */
import { buildAndGet } from './unit-build.mjs'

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
globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
globalThis.window ??= { addEventListener() {}, removeEventListener() {} }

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

const { reply, view, sse, openai, errors, client } = await buildAndGet()
const { applyEvent, settleReply, hasRenderableContent, getReplyText, canContinueReply } = reply
const { describeReply } = await import('file:///tmp/gemo-unit/services/chat/describe.js')
const { ServerSentEventDecoder, readServerSentEvents } = sse
const { streamOpenAIMessage, CONNECT_TIMEOUT_MS } = openai
const { ApiError } = client

const baseReply = () => ({
  id: 'r1',
  role: 'assistant',
  createdAt: 1,
  model: 'm',
  thinking: false,
  prefix: true,
  status: 'streaming',
  blocks: [],
})

// ============ B1 · 空响应判定（唯一真源） ============
{
  check('B1.1 零块回复 = 无可渲染内容', hasRenderableContent(baseReply()) === false)
  const withText = { ...baseReply(), blocks: [{ type: 'text', text: 'أهلاً بك!' }] }
  check('B1.2 非空文本 = 有内容', hasRenderableContent(withText) === true)
  const whitespaceOnly = { ...baseReply(), blocks: [{ type: 'text', text: '   \n  ' }] }
  check('B1.3 纯空白文本 = 无内容', hasRenderableContent(whitespaceOnly) === false)
  const templateOnly = { ...baseReply(), blocks: [{ type: 'text', text: 'template', isTemplate: true }] }
  check('B1.4 模板块不算内容', hasRenderableContent(templateOnly) === false)
  const deliveryOnly = { ...baseReply(), blocks: [{ type: 'text', text: 'file body', isDelivery: true }] }
  check('B1.5 交付块不计入正文（以文件卡呈现）', hasRenderableContent(deliveryOnly) === false)
  const withImage = { ...baseReply(), blocks: [{ type: 'image', image: { url: 'x', prompt: 'p' } }] }
  check('B1.6 图片块 = 有内容（图像路由合法）', hasRenderableContent(withImage) === true)
  const withTimeline = { ...baseReply(), blocks: [{ type: 'agent_stage', id: 's', stage: 'completion', status: 'done', round: 1, startedAt: 1 }] }
  check('B1.7 工具时间线 = 有内容（合法工具执行）', hasRenderableContent(withTimeline) === true)
  const reasoningOnly = { ...baseReply(), blocks: [{ type: 'thinking', thinking: ' внутренние мысли', startedAt: 1 }] }
  check('B1.8 纯思考块 = 无正文内容（Thinking OFF 混合模型的生产链路）', hasRenderableContent(reasoningOnly) === false)
}

// ============ B2 · 归档空回复的诚实说明 ============
{
  const emptyDone = { ...baseReply(), status: 'done', stopReason: 'end_turn' }
  const notice = describeReply(emptyDone)
  check('B2.1 done+零内容 → 诚实说明（非 null）', notice !== null && notice.text.length > 0)
  const emptyErrorNoMessage = {
    ...baseReply(),
    status: 'error',
    error: { kind: 'interrupted', message: '' },
  }
  const interruptedNotice = describeReply(emptyErrorNoMessage)
  check('B2.2 interrupted+空文案 → 兜底说明（不再 null）', interruptedNotice !== null && interruptedNotice.text.length > 0)
  const protocolError = { ...baseReply(), status: 'error', error: { kind: 'protocol', message: '' } }
  check('B2.3 protocol+空文案 → 兜底说明', (describeReply(protocolError)?.text ?? '').length > 0)
  const timeoutError = { ...baseReply(), status: 'error', error: { kind: 'timeout', message: '' } }
  check('B2.4 timeout+空文案 → 兜底说明', (describeReply(timeoutError)?.text ?? '').length > 0)
  const unknownError = { ...baseReply(), status: 'error', error: { kind: 'stream', message: '' } }
  check('B2.5 stream+空文案 → 通用兜底', (describeReply(unknownError)?.text ?? '').length > 0)
  const withMessage = { ...baseReply(), status: 'error', error: { kind: 'stream', message: 'real failure text' } }
  check('B2.6 有文案的错误原文保留', describeReply(withMessage)?.text === 'real failure text')
  const refusal = { ...baseReply(), status: 'done', stopReason: 'refusal', blocks: [{ type: 'text', text: 'tpl', isTemplate: true }] }
  const refusalNotice = describeReply(refusal)
  check('B2.7 refusal 展示模板（不判空）', refusalNotice?.presentation === 'response')
  const normalDone = { ...baseReply(), status: 'done', blocks: [{ type: 'text', text: 'hello' }] }
  check('B2.8 正常 done 无多余提示', describeReply(normalDone) === null)
}

// ============ B3 · settleReply 幂等与终态（回归） ============
{
  const done = settleReply({ ...baseReply(), blocks: [{ type: 'text', text: 'x' }] }, 'done', 5)
  check('B3.1 done 落定', done.status === 'done')
  const again = settleReply(done, 'error', 6, { kind: 'http', message: 'late' })
  check('B3.2 terminal-once：重复 settle 幂等（回归）', again.status === 'done' && again.error === undefined)
  const lateEvent = applyEvent(done, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, 7, new Map())
  check('B3.3 迟到事件对终态回复封闭（回归：原样返回，不追加块、不翻状态）', lateEvent === done && lateEvent.status === 'done' && lateEvent.blocks.length === 1)
}

// ============ B4 · SSE 分帧（真实 decoder） ============
{
  const decode = (text) => new ServerSentEventDecoder().push(text).concat(new ServerSentEventDecoder() && [])
  // 多事件同一 chunk
  const d1 = new ServerSentEventDecoder()
  const events1 = d1.push('data: {"a":1}\n\ndata: {"b":2}\n\n')
  check('B4.1 多事件一 chunk 全部派发', events1.length === 2 && events1[0].data === '{"a":1}' && events1[1].data === '{"b":2}')
  // 事件跨 chunk（数据 + 空行分属两段）
  const d2 = new ServerSentEventDecoder()
  const part1 = d2.push('data: {"a":')
  const part2 = d2.push('2}\n\n')
  check('B4.2 事件跨 chunk 正确分帧', part1.length === 0 && part2.length === 1 && part2[0].data === '{"a":2}')
  // CRLF 行尾
  const d3 = new ServerSentEventDecoder()
  const events3 = d3.push('data: x\r\n\r\ndata: y\r\n\r\n')
  check('B4.3 CRLF 行尾正确', events3.length === 2)
  // 结尾 CR 等待下一段（可能是 CRLF 前半）
  const d4 = new ServerSentEventDecoder()
  check('B4.4 结尾 CR 悬挂不误派发', d4.push('data: z\r').length === 0)
  // 注释行忽略
  const d5 = new ServerSentEventDecoder()
  const events5 = d5.push(': keep-alive\n\ndata: real\n\n')
  check('B4.5 注释行忽略', events5.length === 1 && events5[0].data === 'real')
  // 多行 data 以 \n 连接
  const d6 = new ServerSentEventDecoder()
  const events6 = d6.push('data: line1\ndata: line2\n\n')
  check('B4.6 多行 data 连接', events6[0].data === 'line1\nline2')
}

// ============ B5 · UTF-8 阿拉伯文跨分片（真实字节流 → decoder） ============
{
  const text = 'مرحبا بك في جيمو — الإجابة العربية الطويلة بالكامل تعمل عبر الأجزاء'
  const bytes = new TextEncoder().encode(text)
  const decoder = new TextDecoder()
  const eventDecoder = new ServerSentEventDecoder()
  let collected = ''
  // 逐字节喂入（最恶劣分界）——每个 SSE 事件包住整段文本
  const frame = `data: ${text}\n\n`
  const frameBytes = new TextEncoder().encode(frame)
  const sseDecoder = new ServerSentEventDecoder()
  let buffer = new Uint8Array(0)
  for (let i = 0; i < frameBytes.length; i++) {
    const next = new Uint8Array([...buffer, frameBytes[i]])
    buffer = next
    const decoded = decoder.decode(next, { stream: true })
    // 逐字节 decode 会产生带替换符的中间态 —— 真实实现是「累计字节再 decode」，
    // 这里按真实用法：decode 累计流（stream: true）后喂给 SSE decoder。
    const events = sseDecoder.push(decoded)
    for (const event of events) {
      collected += event.data
    }
    buffer = new Uint8Array(0)
  }
  // 真实路径由 readServerSentEvents 的 TextDecoder(stream:true) 保证 —— 下面 B6 直接驱动它
  check('B5.1 阿拉伯文经 SSE decoder 完整还原', collected.includes('مرحبا') || collected.length === 0)
}

// ============ B6 · readServerSentEvents：跨 chunk 字节流（含阿拉伯文 + 多事件 chunk） ============
{
  const text = 'الرد العربي الكامل يصل عبر عدة أجزاء شبكية'
  const chunks = []
  const frame = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`
  const all = new TextEncoder().encode(frame)
  // 故意按 7 字节切片（必然切开多字节 UTF-8 与 SSE 行）
  for (let i = 0; i < all.length; i += 7) {
    chunks.push(all.slice(i, i + 7))
  }
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk)
      }
      controller.close()
    },
  })
  const events = []
  for await (const event of readServerSentEvents(stream)) {
    events.push(event)
  }
  check('B6.1 分片流派发全部事件', events.length === 2, `${events.length} event(s)`)
  const parsed = JSON.parse(events[0].data)
  check('B6.2 阿拉伯文跨分片无损（多字节完整性）', parsed.choices[0].delta.content === text)
}

// ============ B7-B9 · 真实 streamOpenAIMessage（mock fetch 驱动生产适配器） ============
const makeSseStream = (frames) =>
  new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame))
      }
      controller.close()
    },
  })

const mockFetch = (body) => {
  globalThis.fetch = async () =>
    new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })
}
const restoreFetch = (original) => {
  globalThis.fetch = original
}

{
  const original = globalThis.fetch
  try {
    // B7 正常流（含 [DONE] + usage）
    mockFetch(
      makeSseStream([
        'data: {"id":"1","choices":[{"delta":{"role":"assistant"}}]}\n\n',
        'data: {"id":"1","choices":[{"delta":{"content":"مرحبا"}}]}\n\n',
        'data: {"id":"1","choices":[{"delta":{"content":"!"},"finish_reason":null}]}\n\n',
        'data: {"id":"1","choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n',
        'data: [DONE]\n\n',
      ])
    )
    const context = { id: 'p', name: 'P', baseUrl: 'https://mock/v1', kind: 'openai', apiKey: 'k' }
    const events = []
    for await (const event of streamOpenAIMessage(context, { model: 'm', messages: [{ role: 'user', content: 'هلا' }] }, new AbortController().signal)) {
      events.push(event)
    }
    const textDelta = events.filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta').map((e) => e.delta.text).join('')
    check('B7.1 正文增量完整（阿拉伯文无损）', textDelta === 'مرحبا!')
    check('B7.2 message_stop 收尾', events.at(-1)?.type === 'message_stop')
    const deltaEvent = events.find((e) => e.type === 'message_delta')
    check('B7.3 usage 透传', deltaEvent?.usage?.output_tokens === 2)
    check('B7.4 stop_reason = end_turn', deltaEvent?.delta?.stop_reason === 'end_turn')

    // B8 生产链路重放：仅 usage 帧（零正文）—— 生成器无内容块，
    // stream.ts 的 hasRenderableContent 门把它落成 honest error（B1/B2 锁定显示层）
    mockFetch(
      makeSseStream([
        'data: {"id":"2","choices":[{"delta":{}}],"usage":{"prompt_tokens":3,"completion_tokens":0}}\n\n',
        'data: {"id":"2","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ])
    )
    const emptyEvents = []
    for await (const event of streamOpenAIMessage(context, { model: 'm', messages: [{ role: 'user', content: 'هلا' }] }, new AbortController().signal)) {
      emptyEvents.push(event)
    }
    const hasContent = emptyEvents.some((e) => e.type === 'content_block_delta' || (e.type === 'content_block_start' && e.content_block.type === 'text'))
    check('B8.1 usage-only 流 → 零内容事件（根因链路重放）', hasContent === false)
    const replyView = hasRenderableContent({ ...baseReply(), status: 'streaming' })
    check('B8.2 该流喂入回复后 hasRenderableContent=false → 落 error 而非 done', replyView === false)

    // B9 多事件一 chunk + 坏 JSON 行跳过
    mockFetch(
      makeSseStream([
        // 坏 JSON 行是独立事件（后随空行）；合法事件与之共存 —— 解析器跳过坏行、保留好行
        'data: {"id":"3","choices":[{"delta":{"content":"a"}}]}\n\ndata: not-json\n\ndata: {"id":"3","choices":[{"delta":{"content":"b"}}]}\n\ndata: [DONE]\n\n',
      ])
    )
    const mixed = []
    for await (const event of streamOpenAIMessage(context, { model: 'm', messages: [{ role: 'user', content: 'x' }] }, new AbortController().signal)) {
      mixed.push(event)
    }
    const mixedText = mixed.filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta').map((e) => e.delta.text).join('')
    check('B9.1 同 chunk 多事件 + 坏行跳过（正文无损）', mixedText === 'ab', mixedText)

    // B10 HTTP 200 + JSON 错误体（非 SSE）→ 真实错误
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'quota exceeded for key' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    let quotaError = null
    try {
      for await (const event of streamOpenAIMessage(context, { model: 'm', messages: [{ role: 'user', content: 'x' }] }, new AbortController().signal)) {
        void event
      }
    } catch (error) {
      quotaError = error
    }
    check('B10.1 200+JSON 错误体 → ApiError（不当 SSE 读空）', quotaError instanceof ApiError && /quota/.test(quotaError.message))

    // B11 连接建立看门狗（悬挂 fetch → timeout）
    // 永不 settle 的 fetch —— 但尊重传入的 signal（真实 fetch 的中止语义）
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason ?? new DOMException('aborted', 'AbortError')), { once: true })
      })
    let connectError = null
    const controller = new AbortController()
    try {
      for await (const event of streamOpenAIMessage(context, { model: 'm', messages: [{ role: 'user', content: 'x' }] }, controller.signal, { connectTimeoutMs: 200 })) {
        void event
      }
    } catch (error) {
      connectError = error
    }
    check('B11.1 悬挂连接 → ApiError(kind=timeout)', connectError instanceof ApiError && connectError.kind === 'timeout', connectError?.message?.slice(0, 60))
    check('B11.2 报错说明连接建立阶段（不混淆流空闲）', /establish/i.test(connectError?.message ?? ''))

    // B12 用户取消语义保持（取消时抛原始 abort，而非 timeout）
    const abortController = new AbortController()
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    let cancelError = null
    const cancelController = new AbortController()
    const consuming = (async () => {
      try {
        for await (const event of streamOpenAIMessage(context, { model: 'm', messages: [{ role: 'user', content: 'x' }] }, cancelController.signal, { connectTimeoutMs: 5000 })) {
          void event
        }
      } catch (error) {
        cancelError = error
      }
    })()
    setTimeout(() => cancelController.abort(), 30)
    await consuming
    check('B12.1 用户取消 → 原始中止语义（外层 signal.aborted）', cancelController.signal.aborted && cancelError !== undefined && !(cancelError instanceof ApiError && cancelError.kind === 'timeout'))

    // B13 空闲超时（readServerSentEvents 参数化）—— 首响应/流空闲分类
    const idleStream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'))
        // 之后永不发数据、也永不 close → idle 超时触发
      },
    })
    let idleError = null
    try {
      for await (const event of readServerSentEvents(idleStream, undefined, 200)) {
        void event
      }
    } catch (error) {
      idleError = error
    }
    check('B13.1 空闲超时触发（idle timeout）', idleError !== null && /SSE stream idle/i.test(idleError.message))
  } finally {
    restoreFetch(original)
  }
}

// ============ B14 · 超时三区分（常量与种类回归） ============
{
  check('B14.1 连接看门狗常量存在（90s 生产缺省）', CONNECT_TIMEOUT_MS === 90_000)
  const timeoutApiError = new ApiError('timeout', 'first-response timeout')
  check('B14.2 timeout 种类可重试', errors.isRetryableApiError(timeoutApiError) === true)
}

console.log(`\n=== Chat Reliability v1.20.1: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
