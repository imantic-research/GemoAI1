#!/usr/bin/env node
/**
 * v1.3.0 screenshot backend — mock OpenAI provider + static dist/ server.
 * Browser driving is done separately via agent-browser CLI.
 * Scenario state machine is content-based (no fragile global counter):
 *  - plan schema request (non-stream / '"goal": string' marker) → JSON plan
 *  - main agent request (messages contain '@agent') → round 1 tool calls
 *  - subagent request (system contains the delegation marker sentence) → run_js
 *  - anything containing the subagent's final-report marker in trail → report
 *  - otherwise → main final answer
 */
import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')

const MOCK_PORT = 8901
const APP_PORT = 8900

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }

const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sendSSE = (res, deltas, usage) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  if (usage) send({ id, ...CHUNK_BASE, choices: [], usage })
  res.write('data: [DONE]\n\n')
  res.end()
}

const toolCall = (id, name, args) => ({
  tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
})

const DELEGATE_GOAL = 'اختبر خوارزمية فيبوناتشي على حالات 0 و 1 و 12'
const SUB_REPORT = 'تقرير الاختبار: الحالات 0 و 1 و 12 كلها صحيحة (144). الخوارزمية سليمة.'

const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  if (req.method === 'POST' && req.url.includes('/chat/completions')) {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { }
      const all = JSON.stringify(parsed)
      // 1) Plan Mode 规划请求 → 真实 JSON 计划（引擎解析出 plan_step draft）
      if (all.includes('"goal": string')) {
        res.writeHead(200, { 'content-type': 'application/json', ...CORS })
        res.end(JSON.stringify({
          id: 'plan-1', object: 'chat.completion', created: 1700000000, model: 'mock-1',
          choices: [{
            index: 0, message: {
              role: 'assistant',
              content: JSON.stringify({
                goal: 'بناء صفحة هبوط لعلامة Gemo التجارية',
                steps: [
                  { title: 'تحليل متطلبات العلامة واختيار التوجه البصري', tools: ['code_analysis'] },
                  { title: 'كتابة هيكل HTML الدلالي للصفحة', tools: ['write_file'] },
                  { title: 'تصميم الطبقات والهوية اللونية بـ CSS', tools: ['write_file'] },
                  { title: 'إضافة حركات الظهور التدريجي', tools: ['run_js'] },
                  { title: 'تشغيل المعاينة والتحقق من الاستجابة', tools: ['preview_run', 'run_tests'] },
                ],
              }),
            }, finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 },
        }))
        return
      }
      // 2) 子智能体收尾：trail 已含子智能体工具结果 → 交报告
      if (all.includes('"f(0)="')) {
        sendSSE(res, [{ role: 'assistant', content: SUB_REPORT }])
        return
      }
      // 3) 子智能体第一轮：run_js（请求里带委派目标句）
      if (all.includes(DELEGATE_GOAL)) {
        sendSSE(res, [
          { role: 'assistant', content: '' },
          toolCall('call_sub_1', 'run_js', { code: 'const f = (n) => n <= 1 ? n : f(n-1) + f(n-2); console.log("f(0)=", f(0), "f(1)=", f(1), "f(12)=", f(12)); return "ok";' }),
        ])
        return
      }
      // 4) 主智能体第一轮（@agent 标记）→ run_js + delegate_task 并行批次
      if (all.includes('@agent')) {
        sendSSE(res, [
          { role: 'assistant', content: '' },
          toolCall('call_run_1', 'run_js', { code: 'const fib = (n) => n <= 1 ? n : fib(n-1) + fib(n-2); console.log("fib(12) =", fib(12)); return fib(12);' }),
          toolCall('call_del_1', 'delegate_task', { role: 'tester', goal: DELEGATE_GOAL }),
        ])
        return
      }
      // 5) 主智能体收尾
      sendSSE(res, [
        { role: 'assistant', content: 'حسبت fib(12) = 144 عبر run_js، ووكلت مهمة الاختبار لوكيل فرعي أكّد صحة الحالات الثلاث. الخلاصة: الخوارزمية تعمل كما هو متوقع.' },
      ], { prompt_tokens: 220, completion_tokens: 48, total_tokens: 268 })
    })
    return
  }
  res.writeHead(404, CORS).end()
})

const serveDist = http.createServer((req, res) => {
  const url = (req.url ?? '/').split('?')[0]
  let file = resolve(distDir, url === '/' ? 'index.html' : `.${url}`)
  if (!file.startsWith(distDir) || !existsSync(file)) {
    file = resolve(distDir, 'index.html')
  }
  const ext = file.slice(file.lastIndexOf('.'))
  try {
    const content = readFileSync(file)
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' })
    res.end(content)
  } catch {
    res.writeHead(404, CORS).end()
  }
})

const listen = (server, port) => new Promise((r) => server.listen(port, '127.0.0.1', r))
await listen(mockApp, MOCK_PORT)
await listen(serveDist, APP_PORT)
console.log(`[v130-serve] mock on :${MOCK_PORT} / app on :${APP_PORT}`)
setInterval(() => {}, 1 << 30) // keep alive
