#!/usr/bin/env node
import http from 'node:http'
import { writeFileSync } from 'node:fs'

let round = 0
const logRequest = (body) => {
  try {
    const raw0 = JSON.stringify(body.messages?.[0]?.content ?? '')
    const isMemoryExtraction = raw0.includes('memory-curation') || raw0.includes('memory-extraction')
    const isJudge = raw0.includes('You are the Judge')
    const isTitle = raw0.includes('title')
    const name = isMemoryExtraction ? '/tmp/mock-last-memory.json' : isJudge ? '/tmp/mock-last-judge.json' : isTitle ? '/tmp/mock-last-title.json' : '/tmp/mock-last-chat.json'
    writeFileSync(name, JSON.stringify({ tools: body.tools?.map((t) => t.function?.name) ?? [], reasoning_effort: body.reasoning_effort ?? null, model: body.model ?? null, messages: body.messages ?? [] }, null, 1))
  } catch {}
}

const sse = (res, obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)

const readBody = (req) =>
  new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw))
      } catch {
        resolve({})
      }
    })
  })

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '600',
    })
    res.end()
    return
  }
  if (req.method === 'GET' && req.url.includes('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
    res.end(JSON.stringify({ data: [{ id: 'mock-agent-x', name: 'Mock Agent X', owned_by: 'mock', is_ready: true }] }))
    return
  }
  if (req.method !== 'POST' || !req.url.includes('/chat/completions')) {
    res.writeHead(404).end()
    return
  }
  const body = await readBody(req)
  logRequest(body)
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  })
  const finish = (text) => {
    sse(res, { id: 'mock', model: 'mock-agent-x', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] })
    res.write(`data: ${JSON.stringify({ id: 'mock', model: 'mock-agent-x', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  }
  const toolCall = (id, name, args) => {
    sse(res, {
      id: 'mock',
      model: 'mock-agent-x',
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content: null,
            tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
          },
          finish_reason: null,
        },
      ],
    })
    res.write(`data: ${JSON.stringify({ id: 'mock', model: 'mock-agent-x', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  }

  if (Array.isArray(body.tools) && body.tools.length > 0) {
    round += 1
    if (round === 1) {
      toolCall('call_w', 'write_file', {
        path: 'index.html',
        content: '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>Demo</title>\n</head>\n<body>\n<h1>Hello</h1>\n<p>Original paragraph.</p>\n</body>\n</html>\n',
      })
    } else if (round === 2) {
      toolCall('call_e', 'edit_file', {
        path: 'index.html',
        old_text: '<h1>Hello</h1>',
        new_text: '<h1>Hello Gemo v9.7.5</h1>',
      })
    } else if (round === 3) {
      toolCall('call_p', 'apply_patch', {
        path: 'index.html',
        patches: [{ old_text: '<p>Original paragraph.</p>', new_text: '<p>Patched paragraph with diff.</p>' }],
      })
    } else {
      finish('Task complete: created index.html, then applied two targeted diffs (edit_file + apply_patch). All changes are in the delivery panel.')
    }
  } else {
    finish('{"verdict":"pass","score":95,"note":"deliverables match the request","issues":[]}')
  }
})

server.listen(8788, '127.0.0.1', () => console.log('e2e mock on http://127.0.0.1:8788/v1'))
