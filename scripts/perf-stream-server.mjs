#!/usr/bin/env node
/**
 * v2.2 — خادم SSE حتمي لمقارنة أداء الواجهة قبل/بعد التعديلات.
 * نفس النص، نفس الإيقاع (دفعة ~28 حرفاً كل 50ms) مع دفقتين كبيرتين
 * (1200 حرف فجأة) لإطلاق مسار الكشف المُوقَّت — فيتساوى الدخل بين
 * النسختين تماماً وتصبح الفروق من الواجهة وحدها.
 */
import http from 'node:http'

const PARAGRAPH = `## Streaming audit paragraph

GemoAI1 streams assistant text through a paced reveal machine: small deltas render in the same frame, and a large backlog (tool continuation, refresh resume, network burst) reveals in word-snapped 24ms slices. The renderer keeps the markdown tree memoized per block, so a new slice only appends to the last paragraph.

- Paced reveal keeps long catch-ups smooth
- No per-word spans means identical layout while streaming and after completion
- The shimmer sweep lives on status labels only, never on body text

\`\`\`js
const reveal = usePacedText(text, streaming)
\`\`\`

`.repeat(6)

const MODELS = [{ id: 'bench-model', object: 'model', owned_by: 'bench' }]

const server = http.createServer(async (req, res) => {
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, accept',
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors)
    res.end()
    return
  }
  if (req.url?.endsWith('/models')) {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: MODELS }))
    return
  }
  let raw = ''
  await new Promise((resolve) => {
    req.on('data', (c) => (raw += c))
    req.on('end', resolve)
  })
  res.writeHead(200, {
    ...cors,
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  }
  )
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  const base = { id: 'bench', object: 'chat.completion.chunk', created: Date.now() / 1000, model: 'bench-model' }
  send({ ...base, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })
  const text = PARAGRAPH
  let i = 0
  let burstAt = Math.floor(text.length * 0.35)
  const step = () => {
    if (i >= text.length) {
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'end_turn' }] })
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    // دفعة كبيرة عند 35% لإطلاق مسار اللحاق المُوقَّت
    let size = 28
    if (Math.abs(i - burstAt) < 14) {
      size = 1200
      burstAt = -1
    }
    const piece = text.slice(i, i + size)
    send({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })
    i += size
    setTimeout(step, 50)
  }
  step()
})

server.listen(4571, '127.0.0.1', () => console.log('bench stream server on http://127.0.0.1:4571/v1'))
