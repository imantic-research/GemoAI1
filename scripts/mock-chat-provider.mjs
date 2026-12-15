#!/usr/bin/env node
/**
 * Deterministic mock chat provider for browser integration tests.
 *
 * Listens on 127.0.0.1:8787 (the dev-server /v1 proxy target) and speaks the
 * OpenAI-compatible chat-completions stream:
 *  - normal text for a plain message;
 *  - a tool_call round when tools are declared and no tool result is present;
 *  - a slow stream when the message contains SLOWTEST (for cancellation).
 *
 * Test use only. It is not part of the product runtime.
 */
import http from 'node:http'

const PORT = Number(process.env.MOCK_CHAT_PORT ?? 8787)
const encoder = new TextEncoder()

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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    return sendJson(res, 200, { data: [{ id: 'mock-model', name: 'mock-model' }] })
  }
  if (req.method === 'GET' && url.pathname === '/v1/firebase-config') {
    return sendJson(res, 200, { apiKey: '', projectId: '' })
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

  const messages = Array.isArray(payload.messages) ? payload.messages : []
  const lastUser = [...messages].reverse().find((message) => message.role === 'user')
  const userText =
    typeof lastUser?.content === 'string'
      ? lastUser.content
      : Array.isArray(lastUser?.content)
        ? lastUser.content.filter((part) => part.type === 'text').map((part) => part.text).join(' ')
        : ''
  const hasToolResult = messages.some((message) => message.role === 'tool')
  const hasTools = Array.isArray(payload.tools) && payload.tools.length > 0

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })

  const write = (chunk) => res.write(encoder.encode(frame(chunk)))

  if (hasTools && !hasToolResult && userText.includes('usetool')) {
    write(chunkOf({ role: 'assistant', content: 'Checking memory. ' }))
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
      }),
    )
    write(chunkOf({}, 'tool_calls'))
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  if (userText.includes('SLOWTEST')) {
    write(chunkOf({ role: 'assistant', content: 'Start ' }))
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

  write(chunkOf({ role: 'assistant', content: 'Hello ' }))
  await sleep(120)
  write(chunkOf({ content: 'from the mock provider.' }))
  write({ ...chunkOf({}, 'stop'), usage: { prompt_tokens: 12, completion_tokens: 6 } })
  res.write('data: [DONE]\n\n')
  res.end()
})

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`mock chat provider on http://127.0.0.1:${PORT}/v1\n`)
})
