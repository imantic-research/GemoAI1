#!/usr/bin/env node
// Gemo Tools v1.0 — موفر وهمي OpenAI-compatible لعرض النظام الجديد حيًا:
// الدورة 1: استدعاءان متوازيان (web_search + memory_save) في نفس الرد —
// نمط MiniMax الموثق للاستدعاءات المتعددة. الدورة 2: الجواب النهائي بعد
// استلام نتيجتي الأداتين (رسائل role:"tool") واستكمال المحادثة.
import http from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'

let reqSeq = 0
const logRequest = (body) => {
  try {
    reqSeq += 1
    writeFileSync(`/tmp/mock-req-${reqSeq}.json`, JSON.stringify(body, null, 1))
    writeFileSync('/tmp/mock-last-request.json', JSON.stringify(body, null, 1))
    const tools = (body.tools ?? []).map((tool) => tool.function?.name)
    const toolMessages = (body.messages ?? []).filter((m) => m.role === 'tool')
    appendFileSync(
      '/tmp/mock-requests.jsonl',
      JSON.stringify({
        toolCount: tools.length,
        tools,
        toolMessages: toolMessages.map((m) => ({ id: m.tool_call_id, head: String(m.content ?? '').slice(0, 90) })),
      }) + '\n'
    )
  } catch {}
}

let round = 0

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

const FINAL_ANSWER = [
  'تم! هذا ملخص ما توصلت إليه:\n\n',
  '**MiniMax AI** شركة ذكاء اصطناعي صينية تقدم موديلات نصية ومتعددة الوسائط عبر منصة مفتوحة للمطورين،',
  ' وتدعم وثائقها الرسمية استدعاء الأدوات بصيغة JSON Schema مع استدعاءات متعددة في الرد الواحد.\n\n',
  'كما حفظت لك ملخصًا دائمًا عن هذه التجربة في الذاكرة، ويمكنك سؤالي عنه لاحقًا في أي جلسة.\n\n',
  'هل أحوّل هذا الملخص إلى عرض تقديمي أو تقرير؟',
].join('')

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, accept',
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS).end()
    return
  }
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json', ...CORS })
    res.end(JSON.stringify({ data: [{ id: 'gemo-mock-1' }, { id: 'gemo-mock-mini' }] }))
    return
  }
  if (req.method !== 'POST' || !req.url?.startsWith('/v1/chat/completions')) {
    res.writeHead(404).end()
    return
  }
  const body = await readBody(req)
  logRequest(body)
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0
  round += hasTools ? 1 : 0

  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    ...CORS,
  })

  const streamText = async (text) => {
    for (const chunk of text.match(/.{1,16}/gu) ?? []) {
      sse(res, { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: Date.now(), model: body.model ?? 'gemo-mock-1', choices: [{ index: 0, delta: { content: chunk } }] })
      await new Promise((resolve) => setTimeout(resolve, 12))
    }
  }

  if (hasTools && round === 1) {
    // رسالة قصيرة ثم استدعاءان متوازيان في نفس الرد — نمط MiniMax متعدد الاستدعاءات
    sse(res, { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: Date.now(), model: 'gemo-mock-1', choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
    await streamText('سأبحث وأحفظ الملاحظة معًا…\n')
    const calls = [
      {
        index: 0,
        id: 'call_mock_search_1',
        type: 'function',
        function: { name: 'web_search', arguments: JSON.stringify({ query: 'MiniMax AI tool calling' }) },
      },
      {
        index: 1,
        id: 'call_mock_memory_1',
        type: 'function',
        function: {
          name: 'memory_save',
          arguments: JSON.stringify({
            content: 'Gemo Tools v1.0 live demo — one registry, unified verbs, parallel execution',
            category: 'project',
          }),
        },
      },
    ]
    for (const call of calls) {
      sse(res, { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: Date.now(), model: 'gemo-mock-1', choices: [{ index: 0, delta: { tool_calls: [call] } }] })
    }
    sse(res, { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: Date.now(), model: 'gemo-mock-1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  // الجولة النهائية: الجواب مبني على نتيجتي الأداتين اللتين وصلتا كرسائلي role:"tool"
  sse(res, { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: Date.now(), model: 'gemo-mock-1', choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
  await streamText(FINAL_ANSWER)
  sse(res, {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created: Date.now(),
    model: 'gemo-mock-1',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 210, completion_tokens: 48 },
  })
  res.write('data: [DONE]\n\n')
  res.end()
})

const MOCK_PORT = Number(process.env.MOCK_PORT ?? 8788)
server.listen(MOCK_PORT, '127.0.0.1', () => console.log(`mock provider on http://127.0.0.1:${MOCK_PORT}/v1`))
