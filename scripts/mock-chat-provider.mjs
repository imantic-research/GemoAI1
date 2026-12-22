#!/usr/bin/env node
/**
 * Deterministic mock chat provider for browser integration tests.
 *
 * Listens on 127.0.0.1:8787 (the dev-server /v1 proxy target) and speaks the
 * OpenAI-compatible chat-completions stream:
 *  - normal text for a plain message;
 *  - a memory_save tool_call round when the message contains "usetool";
 *  - an http_request POST tool_call round when it contains "approvalpost"
 *    (target: POST /v1/echo on the same mock, so both Allow and Deny can be
 *    checked against the hit log at GET /debug/echo-hits);
 *  - Deep Research planner / verifier / final-report answers when the request
 *    carries their system prompts or the collected source pack;
 *  - a slow stream when the message contains SLOWTEST (for cancellation).
 *
 * Test use only. It is not part of the product runtime.
 */
import http from 'node:http'

const PORT = Number(process.env.MOCK_CHAT_PORT ?? 8787)
const encoder = new TextEncoder()

const echoHits = []
const chatAuth = []
let retryFailsLeft = 4
const PLANNER_JSON = JSON.stringify([
  'quantum computing explained',
  'quantum computing latest 2026',
  'quantum computing applications',
])
const VERIFIER_JSON = JSON.stringify({
  corroborated: ['Quantum computing uses qubits [1,2]'],
  conflicts: [],
  gaps: ['hardware cost figures'],
})
const REPORT_TEXT =
  '# Quantum computing (mock report)\n\nQuantum computing uses qubits [1,2].\n\n## Sources\n\n[1] Source one\n[2] Source two'

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

const frame = (chunk) => `data: ${JSON.stringify(chunk)}\n\n`
const chunkOf = (delta, finish = null) => ({
  id: 'chatcmpl-mock',
  object: 'chat.completion.chunk',
  model: 'mock-model',
  choices: [{ index: 0, delta, finish_reason: finish }],
})
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const textOf = (content) => {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.filter((part) => part.type === 'text').map((part) => part.text).join(' ')
  }
  return ''
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    return sendJson(res, 200, { data: [{ id: 'mock-model', name: 'mock-model' }] })
  }
  if (req.method === 'GET' && url.pathname === '/v1/firebase-config') {
    return sendJson(res, 200, { apiKey: '', projectId: '' })
  }
  if (req.method === 'GET' && url.pathname === '/v1/echo') {
    return sendJson(res, 200, { ok: true, method: 'GET' })
  }
  if (req.method === 'GET' && url.pathname === '/v1/testpage') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end('<!doctype html><html><head><title>Phase 6 page</title></head><body><h1>Phase 6</h1><p>Regression test page for web_open.</p></body></html>')
  }
  if (req.method === 'GET' && url.pathname === '/v1/sample.txt') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('phase 6 sample file for web_download\n')
  }
  if (req.method === 'POST' && url.pathname === '/v1/echo') {
    let raw = ''
    for await (const part of req) raw += part
    echoHits.push({ at: Date.now(), body: raw.slice(0, 500) })
    return sendJson(res, 200, { ok: true, received: raw.slice(0, 200) })
  }
  if (req.method === 'GET' && url.pathname === '/debug/echo-hits') {
    return sendJson(res, 200, { hits: echoHits })
  }
  if (req.method === 'GET' && url.pathname === '/debug/chat-auth') {
    return sendJson(res, 200, { requests: chatAuth })
  }
  if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
    return sendJson(res, 404, { error: { message: 'not found', type: 'not_found' } })
  }

  let body = ''
  for await (const part of req) body += part
  let payload
  try {
    payload = JSON.parse(body)
  } catch {
    return sendJson(res, 400, { error: { message: 'invalid json', type: 'bad_request' } })
  }

  chatAuth.push({ at: Date.now(), hasAuth: Boolean(req.headers.authorization), auth: req.headers.authorization ?? '' })

  const messages = Array.isArray(payload.messages) ? payload.messages : []
  const systemText = messages.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n')
  const lastUser = [...messages].reverse().find((message) => message.role === 'user')
  const userText = textOf(lastUser?.content)
  const allText = messages.map((m) => textOf(m.content)).join('\n')
  const hasToolResult = messages.some((message) => message.role === 'tool')
  const hasTools = Array.isArray(payload.tools) && payload.tools.length > 0

  // Deep Research stages use completeText (stream:false → plain JSON completion).
  const planner = systemText.includes('Break the research question')
  const verifier = systemText.includes('research cross-verification engine')
  const report = allText.includes('DEEP RESEARCH SOURCE PACK')
  if (payload.stream === false) {
    const content = planner ? PLANNER_JSON : verifier ? VERIFIER_JSON : report ? REPORT_TEXT : 'Hello from the mock provider.'
    return sendJson(res, 200, {
      id: 'chatcmpl-mock',
      object: 'chat.completion',
      created: Date.now(),
      model: payload.model ?? 'mock-model',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 6 },
    })
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })

  const write = (chunk) => res.write(encoder.encode(frame(chunk)))
  const finishText = async (text) => {
    write(chunkOf({ role: 'assistant', content: '' }))
    for (const piece of text.match(/.{1,60}/gs) ?? []) {
      write(chunkOf({ content: piece }))
      await sleep(10)
    }
    write(chunkOf({}, 'stop', { usage: { prompt_tokens: 12, completion_tokens: 6 } }))
    res.write('data: [DONE]\n\n')
    res.end()
  }

  if (planner) {
    return finishText(PLANNER_JSON)
  }
  if (verifier) {
    return finishText(VERIFIER_JSON)
  }
  if (report) {
    return finishText(REPORT_TEXT)
  }

  write(chunkOf({ role: 'assistant', content: '' }))

  // First attempts drop the connection (shows the error + Retry UI); Retry then succeeds.
  if (userText.includes('retrytest') && retryFailsLeft > 0) {
    retryFailsLeft -= 1
    res.destroy()
    return
  }

  if (hasTools && !hasToolResult && userText.includes('usetool')) {
    write(chunkOf({ content: 'Checking memory. ' }))
    write(
      chunkOf({
        tool_calls: [
          {
            index: 0,
            id: 'call_mock_1',
            type: 'function',
            function: { name: 'memory_save', arguments: '{"content":"browser test note","category":"workflow"}' },
          },
        ],
      })
    )
    write(chunkOf({}, 'tool_calls'))
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  const matrixMatch = userText.match(/matrix\s+(compact_context|memory_save|memory_search|skill_save|skill_list|web_open|web_download|http_request)/)
  if (hasTools && !hasToolResult && matrixMatch) {
    const origin =
      req.headers.origin ||
      (req.headers.referer ? new URL(req.headers.referer).origin : null) ||
      'http://127.0.0.1:3000'
    const matrixArgs = {
      compact_context: {},
      memory_save: { content: 'phase 6 matrix note', category: 'workflow' },
      memory_search: { query: 'phase6 matrix' },
      skill_save: {
        name: 'phase6-skill',
        description: 'Regression test skill for Phase 6 verification',
        triggers: ['phase6'],
        steps: ['Open settings', 'Run the checks'],
      },
      skill_list: {},
      web_open: { url: `${origin}/v1/testpage` },
      web_download: { url: `${origin}/v1/sample.txt`, path: 'phase6-sample.txt' },
      http_request: { url: `${origin}/v1/echo`, method: 'GET' },
    }
    const toolName = matrixMatch[1]
    write(chunkOf({ content: `Calling ${toolName}. ` }))
    write(
      chunkOf({
        tool_calls: [
          {
            index: 0,
            id: `call_matrix_${toolName}`,
            type: 'function',
            function: { name: toolName, arguments: JSON.stringify(matrixArgs[toolName]) },
          },
        ],
      })
    )
    write(chunkOf({}, 'tool_calls'))
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  if (hasTools && !hasToolResult && userText.includes('approvalpost')) {
    const origin =
      req.headers.origin ||
      (req.headers.referer ? new URL(req.headers.referer).origin : null) ||
      'http://127.0.0.1:3000'
    const args = JSON.stringify({
      url: `${origin}/v1/echo`,
      method: 'POST',
      body: JSON.stringify({ approval: 'probe' }),
    })
    write(chunkOf({ content: 'Preparing the POST request. ' }))
    write(
      chunkOf({
        tool_calls: [
          {
            index: 0,
            id: 'call_mock_post_1',
            type: 'function',
            function: { name: 'http_request', arguments: args },
          },
        ],
      })
    )
    write(chunkOf({}, 'tool_calls'))
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  if (hasToolResult) {
    write(chunkOf({ content: 'Tool finished. Final answer here.' }))
    write(chunkOf({}, 'stop', { usage: { prompt_tokens: 12, completion_tokens: 6 } }))
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  if (userText.includes('SLOWTEST')) {
    write(chunkOf({ content: 'Start ' }))
    for (let index = 0; index < 60; index += 1) {
      await sleep(400)
      if (res.destroyed) return
      write(chunkOf({ content: `word${index} ` }))
    }
    write(chunkOf({}, 'stop'))
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  write(chunkOf({ content: 'Hello ' }))
  await sleep(120)
  write(chunkOf({ content: 'from the mock provider.' }))
  write({ ...chunkOf({}, 'stop'), usage: { prompt_tokens: 12, completion_tokens: 6 } })
  res.write('data: [DONE]\n\n')
  res.end()
})

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`mock chat provider on http://127.0.0.1:${PORT}/v1\n`)
})
