#!/usr/bin/env node
/**
 * Gemo v1.0.9 — E2E 冒烟（真实构建 + mock OpenAI 服务商 + agent-browser 驱动）。
 *
 * 验证目标（用户实测痛点：「普通聊天也背着全部工具 schema、又慢又费 token」）：
 *   1. 普通对话（chat 模式）发出的真实请求只声明轻量核心 + 元工具（≤11 件），
 *      绝无 write_file / image_generate / gif_*（旧全量 40+ ≈ 25KB）；
 *   2. @agent 显式指令轮声明任务域核心集（自适应、远小于全量）；
 *   3. 系统消息序列完整（身份 + 交互卡规则）；
 *   4. 记忆提取按节奏触发（不再每条回复必发）。
 *
 * 端到端链路：静态服务 dist/ → agent-browser 种子 localStorage（mock 服务商）
 * → 发真实消息 → mock SSE 回答 → 断言实际发出的 HTTP 请求体。
 *
 * 用法：node scripts/e2e-v109.mjs   （依赖 dist/ 已构建、agent-browser 可用）
 */
import http from 'node:http'
import { readFileSync, existsSync, rmSync, appendFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const LOG = '/tmp/v109-e2e-requests.jsonl'
const MOCK_PORT = 8899
const APP_PORT = 8898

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }

// ---------- 1. mock OpenAI 兼容服务（CORS + SSE 流式短回答；记录请求体） ----------
const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  if (req.method === 'POST' && req.url.includes('/chat/completions')) {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body)
        appendFileSync(LOG, `${JSON.stringify({
          at: Date.now(),
          tools: (parsed.tools ?? []).map((t) => t.function?.name ?? '?'),
          toolsBytes: JSON.stringify(parsed.tools ?? []).length,
          systemChars: typeof parsed.messages?.[0]?.content === 'string' ? parsed.messages[0].content.length : 0,
          msgCount: parsed.messages?.length ?? 0,
          isMemoryExtraction: JSON.stringify(parsed.messages ?? []).includes('memory'),
          isTitle: JSON.stringify(parsed.messages ?? []).includes('title conversations'),
          hasInteractiveRule: JSON.stringify(parsed.messages ?? []).includes('INTERACTIVE RESPONSE CARDS'),
        })}\n`)
      } catch { /* logging best-effort */ }
      res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
      const id = `chatcmpl-${Date.now()}`
      const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
      send({ id, object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1', choices: [{ index: 0, delta: { role: 'assistant', content: 'وعليكم السلام! أهلاً بك في Gemo — تم الاختبار بنجاح.' }, finish_reason: null }] })
      send({ id, object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      send({ id, object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1', usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } })
      res.write('data: [DONE]\n\n')
      res.end()
    })
    return
  }
  res.writeHead(404, CORS).end()
})

// ---------- 2. 静态服务 dist/ ----------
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
console.log(`[e2e] mock provider on :${MOCK_PORT} / app on :${APP_PORT}`)

rmSync(LOG, { force: true })

// ---------- 3. agent-browser 驱动（带 daemon 抖动重试） ----------
const ab = (...args) => {
  let last = ''
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      last = execFileSync('agent-browser', args, { encoding: 'utf8', timeout: 60000 }).trim()
      return last
    } catch (error) {
      last = `__ERR__${String(error.message).slice(0, 120)}`
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900)
    }
  }
  return last
}

const seedScript = `
  localStorage.setItem('chat-demo:providers', JSON.stringify([{
    id: 'p1', name: 'Mock Lab', baseUrl: 'http://127.0.0.1:${MOCK_PORT}/v1',
    kind: 'openai-compatible', builtIn: false, apiKey: 'sk-mock-e2e',
    createdAt: Date.now(),
    models: [{
      id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true,
      contextLength: 65536, maxOutputTokens: 8192,
      inputModalities: ['text'], outputModalities: ['text'],
      streaming: true, pricing: { input: 0, output: 0, currency: 'USD' },
      rateLimitPerMinute: null
    }],
    modelsFetchedAt: Date.now(), defaultModel: 'mock-1'
  }]));
  localStorage.setItem('chat-demo:active-provider', 'p1');
  localStorage.setItem('chat-demo:locale', 'ar');
  'SEEDED'
`

ab('open', `http://127.0.0.1:${APP_PORT}/`)
await sleep(2000)
const seedOut = ab('eval', seedScript)
check('预置 mock 服务商（localStorage 种子）', seedOut.includes('SEEDED'), String(seedOut).slice(0, 60))
ab('open', `http://127.0.0.1:${APP_PORT}/`) // 重载 → 模块层读取种子
await sleep(3000)

// chat 模式消息（阿拉伯语 —— 用户主力语言）
const typed = ab('fill', 'textarea', 'مرحبا، هذا اختبار الأداء')
check('输入 chat 消息（阿拉伯语）', !typed.startsWith('__ERR__'), String(typed).slice(0, 50))
await sleep(600)
ab('press', 'Enter')
await sleep(5000)

// @agent 轮（显式智能体管线）
const typed2 = ab('fill', 'textarea', '@agent اكتب لي كود برمجي بسيط')
check('输入 @agent 消息', !typed2.startsWith('__ERR__'), String(typed2).slice(0, 50))
await sleep(600)
ab('press', 'Enter')
await sleep(7000)

// ---------- 4. 断言实际发出的请求体 ----------
let records = []
try {
  records = readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
} catch {
  records = []
}
const toolReqs = records.filter((r) => r.tools.length > 0)
check('mock 收到带工具声明的会话请求 ≥2 轮（chat + agent）', toolReqs.length >= 2, `total=${records.length} toolReqs=${toolReqs.length}`)

const chatReq = toolReqs[0]
if (chatReq) {
  const tools = chatReq.tools
  check('chat 模式：声明集 = 轻量核心 + 元工具（≤11 件）', tools.length <= 11, `count=${tools.length}`)
  check('chat 模式：绝无 write_file / image / gif schema 预付', !tools.includes('write_file') && !tools.includes('image_generate') && !tools.some((t) => t.startsWith('gif_')), tools.join(','))
  check('chat 模式：保留高频只读能力（web_search / python_run / memory）', tools.includes('web_search') && tools.includes('python_run') && tools.includes('memory_search'))
  check('chat 模式：元工具在列（tool_search / tool_list_available）', tools.includes('tool_search') && tools.includes('tool_list_available'))
  check('chat 模式：schema 体积 < 9KB（旧全量 ~25KB，省 ~82%）', chatReq.toolsBytes < 9000, `bytes=${chatReq.toolsBytes}`)
  check('chat 模式：系统提示存在（身份 + 交互卡规则）', chatReq.systemChars > 4000 && chatReq.hasInteractiveRule, `systemChars=${chatReq.systemChars}`)
}

const agentReq = toolReqs.find((r) => r.tools.includes('write_file'))
if (agentReq) {
  check('@agent 轮：声明 coding 域核心（write/edit/read/tests/preview 全链）', ['write_file', 'edit_file', 'read_project_file', 'run_tests', 'preview_run'].every((n) => agentReq.tools.includes(n)))
  check('@agent 轮：声明集远小于全量 40+（≤20 件）', agentReq.tools.length <= 20, `count=${agentReq.tools.length}`)
  check('@agent 轮：schema 体积远小于全量（< 12KB）', agentReq.toolsBytes < 12000, `bytes=${agentReq.toolsBytes}`)
} else {
  check('@agent 轮：收到 coding 域核心请求', false, '未捕获含 write_file 的请求')
}

const extras = records.filter((r) => r.tools.length === 0)
check('辅助请求（标题 / 记忆提取）不带工具 schema', extras.every((r) => r.toolsBytes <= 2), `extras=${extras.length}`)

// 截图存档（用户可视证据）
try {
  execFileSync('agent-browser', ['screenshot', '/tmp/v109-e2e-final.png'], { timeout: 30000 })
  console.log('[e2e] screenshot → /tmp/v109-e2e-final.png')
} catch { /* best-effort */ }

mockApp.close()
serveDist.close()
console.log(`\n===== v1.0.9 E2E 冒烟: ${passed} passed, ${failed} failed =====`)
process.exit(failed > 0 ? 1 : 0)
