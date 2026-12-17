#!/usr/bin/env node
/**
 * Local OpenAI-compatible SSE mock for the runtime browser verification.
 * Listens on 127.0.0.1:8787 (the dev server proxies /v1 here).
 * Scenario is chosen by a keyword in the last user message.
 */
import http from 'node:http'

const PORT = Number(process.env.MOCK_PORT ?? 8787)
const requests = []
const closedEarly = []
let t0 = Date.now()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const textOf = (content) => {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text ?? part?.content ?? ''))
      .join('')
  }
  return ''
}

const server = http.createServer((req, res) => {
  const url = req.url ?? '/'

  if (url === '/__state') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ requests, closedEarly }))
    return
  }

  if (url === '/__reset') {
    requests.length = 0
    closedEarly.length = 0
    t0 = Date.now()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
    return
  }

  if (url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-1', object: 'model', owned_by: 'mock' }] }))
    return
  }

  if (!url.endsWith('/chat/completions')) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{"error":{"message":"not found"}}')
    return
  }

  let raw = ''
  req.on('data', (chunk) => {
    raw += chunk
  })
  req.on('end', () => {
    let body = {}
    try {
      body = JSON.parse(raw)
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end('{"error":{"message":"bad json"}}')
      return
    }
    const messages = Array.isArray(body.messages) ? body.messages : []
    const lastUser = [...messages].reverse().find((message) => message.role === 'user')
    const userText = textOf(lastUser?.content)
    const scenario =
      /SMALLSTREAM|BURSTSTREAM|SLOWSTREAM|CANCELSTREAM|RELOADSTREAM|THINKTOOL|THINKTEXT|HOLDTHINK|MARKDOWN|IDLE90/.exec(
        userText,
      )?.[0] ?? 'DEFAULT'
    const streaming = body.stream !== false
    const prior = requests.filter((entry) => entry.scenario === scenario && entry.stream).length
    const hasToolResult = messages.some((message) => message.role === 'tool')
    const record = {
      scenario,
      index: prior,
      at: Date.now() - t0,
      stream: streaming,
      messageCount: messages.length,
      lastRole: messages.at(-1)?.role ?? null,
      hasToolResult,
      hasTools: Array.isArray(body.tools) && body.tools.length > 0,
      reasoningWires: messages
        .filter((message) => message.role === 'assistant')
        .map((message) => message.reasoning_content ?? null),
      model: body.model ?? null,
    }
    requests.push(record)

    if (!streaming) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'chatcmpl-mock-title',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: body.model ?? 'mock-1',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'Mock Chat Title' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        }),
      )
      return
    }

    let finished = false
    res.on('close', () => {
      if (!finished) {
        closedEarly.push({ scenario, index: prior, at: Date.now() - t0 })
      }
    })

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    })
    res.flushHeaders?.()

    const write = (chunk) => {
      if (!res.writableEnded && !res.destroyed) res.write(chunk)
    }
    const delta = (d, finish = null, extra = {}) => {
      write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: d, finish_reason: finish }], ...extra })}\n\n`)
    }
    const doneFrame = (usage) => {
      if (usage) write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`)
      write('data: [DONE]\n\n')
      finished = true
      res.end()
    }
    const stopped = () => res.destroyed || res.writableEnded

    ;(async () => {
      if (scenario === 'SMALLSTREAM') {
        delta({ role: 'assistant' })
        for (let i = 0; i < 30; i += 1) {
          if (stopped()) return
          delta({ content: `S${i} ` })
          await sleep(25)
        }
        delta({}, 'stop')
        doneFrame({ prompt_tokens: 10, completion_tokens: 30 })
        return
      }

      if (scenario === 'BURSTSTREAM') {
        delta({ role: 'assistant' })
        delta({ content: 'Burst: ' })
        await sleep(25)
        delta({ content: 'B'.repeat(1200) })
        for (let i = 0; i < 80; i += 1) {
          if (stopped()) return
          delta({ content: `b${i} ` })
          await sleep(5)
        }
        delta({}, 'stop')
        doneFrame({ prompt_tokens: 10, completion_tokens: 80 })
        return
      }

      if (scenario === 'SLOWSTREAM' || scenario === 'CANCELSTREAM') {
        delta({ role: 'assistant' })
        delta({ content: 'First ' })
        for (let i = 0; i < 60; i += 1) {
          if (stopped()) return
          await sleep(120)
          if (stopped()) return
          delta({ content: `K${i} ` })
        }
        delta({}, 'stop')
        doneFrame({ prompt_tokens: 10, completion_tokens: 60 })
        return
      }

      if (scenario === 'RELOADSTREAM') {
        delta({ role: 'assistant' })
        if (prior === 0) {
          delta({ content: 'R0 ' })
          for (let i = 1; i < 40; i += 1) {
            await sleep(150)
            if (stopped()) return
            delta({ content: `R${i} ` })
          }
          delta({}, 'stop')
          doneFrame({ prompt_tokens: 10, completion_tokens: 40 })
        } else {
          for (let i = 0; i < 4; i += 1) {
            if (stopped()) return
            delta({ content: `CONT${i} ` })
            await sleep(40)
          }
          delta({}, 'stop')
          doneFrame({ prompt_tokens: 10, completion_tokens: 4 })
        }
        return
      }

      if (scenario === 'THINKTOOL') {
        delta({ role: 'assistant' })
        if (!hasToolResult) {
          delta({ reasoning_content: 'Tool thought A1 ' })
          await sleep(40)
          delta({ reasoning_content: 'Tool thought A2.' })
          await sleep(30)
          delta({
            tool_calls: [
              {
                index: 0,
                id: 'call_mem_1',
                type: 'function',
                function: {
                  name: 'memory_save',
                  arguments: JSON.stringify({
                    content: 'Runtime verification memory note for the tool cycle.',
                    category: 'project',
                  }),
                },
              },
            ],
          })
          delta({}, 'tool_calls')
          doneFrame({ prompt_tokens: 12, completion_tokens: 8 })
        } else {
          delta({ reasoning_content: 'Tool thought B1.' })
          await sleep(40)
          delta({ content: 'Final tool answer: ' })
          await sleep(30)
          delta({ content: 'saved and done.' })
          delta({}, 'stop')
          doneFrame({ prompt_tokens: 20, completion_tokens: 10 })
        }
        return
      }

      if (scenario === 'THINKTEXT') {
        delta({ role: 'assistant' })
        delta({ reasoning_content: 'Reasoning line one. ' })
        await sleep(40)
        delta({ reasoning_content: 'Reasoning line two.' })
        await sleep(40)
        delta({ content: 'Visible answer ' })
        await sleep(30)
        delta({ content: 'alpha beta gamma.' })
        delta({}, 'stop')
        doneFrame({ prompt_tokens: 10, completion_tokens: 10 })
        return
      }

      if (scenario === 'HOLDTHINK') {
        delta({ role: 'assistant' })
        delta({ reasoning_content: 'Persisted thought one. ' })
        await sleep(35)
        delta({ reasoning_content: 'Persisted thought two.' })
        await sleep(35)
        delta({ content: 'Persisted answer ' })
        await sleep(30)
        delta({ content: 'with thought.' })
        delta({}, 'stop')
        doneFrame({ prompt_tokens: 10, completion_tokens: 10 })
        return
      }

      if (scenario === 'MARKDOWN') {
        delta({ role: 'assistant' })
        const md =
          '## Heading Two\n\nThis is **bold** and `inline code`.\n\n- item one\n- item two\n- item three\n\n```js\nconst x = 1\n```\n\n' +
          'Long paragraph sentence for the long reply check. '.repeat(40)
        for (let i = 0; i < md.length; i += 60) {
          if (stopped()) return
          delta({ content: md.slice(i, i + 60) })
          await sleep(12)
        }
        delta({}, 'stop')
        doneFrame({ prompt_tokens: 10, completion_tokens: 200 })
        return
      }

      if (scenario === 'IDLE90') {
        if (prior === 0) {
          delta({ role: 'assistant' })
          // Then complete silence; the adapter/worker/watchdog time out.
          return
        }
        delta({ role: 'assistant' })
        delta({ content: 'Retried answer after timeout.' })
        delta({}, 'stop')
        doneFrame({ prompt_tokens: 10, completion_tokens: 4 })
        return
      }

      delta({ role: 'assistant' })
      delta({ content: 'OK' })
      delta({}, 'stop')
      doneFrame({ prompt_tokens: 1, completion_tokens: 1 })
    })().catch(() => {
      try {
        res.end()
      } catch {}
    })
  })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`runtime-browser-mock listening on 127.0.0.1:${PORT}`)
})
