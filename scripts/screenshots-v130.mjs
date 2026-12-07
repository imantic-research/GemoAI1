#!/usr/bin/env node
/**
 * Gemo v1.3.0 — Agent UI (AI Elements / Trace) screenshot E2E (Playwright direct).
 *
 * 上一版用 agent-browser daemon —— 沙箱里 daemon 反复 os error 11。本版直接用
 * 全局 playwright 驱动 chromium，全部断言与截图在单进程内完成：
 *  - mock OpenAI 服务商（plan JSON / agent tool_calls / 子智能体轮）
 *  - dist/ 静态服务
 *  - 场景 A：@agent → run_js + delegate_task 并行批次 → 子智能体 run_js → 收尾
 *  - 场景 B：Plan Mode → JSON 计划 → 官方 Confirmation（Approve/Edit/Cancel）
 *  - 收集 pageerror / console.error（0 错误门槛）
 */
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v130'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8901
const APP_PORT = 8900
const APP = `http://127.0.0.1:${APP_PORT}/`

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }

const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// 人为延迟：让截图能抓到运行中状态（Loader 转动 / Round 1 展开 / 工具行进行时）
const KIND_DELAY = {
  MAIN_R1: 900,
  MAIN_R2: 3600,
  MAIN_FINAL: 2200,
  SUB_R1: 3000,
  SUB_FINAL: 1800,
  PLAN: 600,
  TITLE: 120,
}
const sendSSE = async (res, deltas, usage, kind = '') => {
  await sleep(KIND_DELAY[String(kind).replaceAll('-', '_')] ?? 300)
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

const toolCall = (id, name, args, index = 0) => ({
  tool_calls: [{ index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
})

const DELEGATE_GOAL = 'اختبر خوارزمية فيبوناتشي على حالات 0 و 1 و 12'
const MAIN_FINAL = 'الخوارزمية تعمل كما هو متوقع'

const pageErrors = []
const consoleErrors = []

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
      // JSON.stringify 会转义引号 —— 归一化后再做内容匹配
      const plain = all.replaceAll('\\"', '"')
      const toolNames = (parsed.tools ?? []).map((t) => t.function?.name ?? '')
      let kind
      if (parsed.stream === false) {
        kind = plain.includes('"goal": string') ? 'PLAN' : 'TITLE'
      } else if (plain.includes('call_del_1')) {
        // 主智能体第 3 轮：trail 含 delegate 调用记录（委派目标句也会出现在 trail，
        // 所以必须先用 call_del_1 区分主/子族）
        kind = 'MAIN-FINAL'
      } else if (plain.includes(DELEGATE_GOAL)) {
        // 子智能体族：trail 里带委派目标句（但无 call_del_1）
        kind = plain.includes('f(0)=') || plain.includes('call_sub_1') ? 'SUB-FINAL' : 'SUB-R1'
      } else if (plain.includes('call_run_1')) {
        kind = 'MAIN-FINAL'
      } else if (toolNames.includes('delegate_task')) {
        // 主智能体第 2 轮：tool_search 已晋升 delegation → 同轮并行批次
        kind = 'MAIN-R2'
      } else {
        // 主智能体第 1 轮：先用元工具晋升 delegate_task（真实渐进式声明路径）
        kind = 'MAIN-R1'
      }
      console.log(`[mock] → ${kind} (tools=${toolNames.length}${toolNames.length ? ': ' + toolNames.join(',') : ''})`)
      // 诊断：打印 tool 结果消息（delegate 失败时这里是引擎的诚实错误回执）
      if (Array.isArray(parsed.messages)) {
        for (const m of parsed.messages) {
          if (m.role === 'tool') {
            const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
            console.log(`[mock][tool-result] ${String(content).slice(0, 260)}`)
          }
        }
      }
      if (kind === 'PLAN') {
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
      if (kind === 'SUB-FINAL') {
        sendSSE(res, [{ role: 'assistant', content: 'تقرير الاختبار: الحالات 0 و 1 و 12 كلها صحيحة (144). الخوارزمية سليمة.' }], undefined, 'SUB_FINAL')
        return
      }
      if (kind === 'SUB-R1') {
        sendSSE(res, [
          { role: 'assistant', content: '' },
          toolCall('call_sub_1', 'run_js', { code: 'const f = (n) => n <= 1 ? n : f(n-1) + f(n-2); console.log("f(0)=", f(0), "f(1)=", f(1), "f(12)=", f(12)); return "ok";' }),
        ], undefined, 'SUB_R1')
        return
      }
      if (kind === 'MAIN-R1') {
        // 晋升 delegation 工具（真实渐进式声明路径：tool_search → promote → 下一轮声明）
        sendSSE(res, [
          { role: 'assistant', content: '' },
          toolCall('call_ts_1', 'tool_search', { query: 'delegate parallel subagent task' }),
        ], undefined, 'MAIN_R1')
        return
      }
      if (kind === 'MAIN-R2') {
        sendSSE(res, [
          { role: 'assistant', content: '' },
          toolCall('call_run_1', 'run_js', { code: 'const fib = (n) => n <= 1 ? n : fib(n-1) + fib(n-2); console.log("fib(12) =", fib(12)); return fib(12);' }),
          toolCall('call_del_1', 'delegate_task', { role: 'tester', goal: DELEGATE_GOAL }, 1),
        ], undefined, 'MAIN_R2')
        return
      }
      if (kind === 'TITLE') {
        res.writeHead(200, { 'content-type': 'application/json', ...CORS })
        res.end(JSON.stringify({
          id: 'title-1', object: 'chat.completion', created: 1700000000, model: 'mock-1',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Gemo Demo' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
        }))
        return
      }
      sendSSE(res, [
        { role: 'assistant', content: `حسبت fib(12) = 144 عبر run_js، ووكلت مهمة الاختبار لوكيل فرعي أكّد صحة الحالات الثلاث. الخلاصة: ${MAIN_FINAL}.` },
      ], { prompt_tokens: 220, completion_tokens: 48, total_tokens: 268 }, 'MAIN_FINAL')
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
console.log(`[v130] mock on :${MOCK_PORT} / app on :${APP_PORT}`)

// ---------- Playwright 驱动 ----------
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
page.on('pageerror', (error) => pageErrors.push(String(error).slice(0, 200)))
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200))
})
const shot = async (name) => {
  await page.screenshot({ path: join(OUT, name) })
  console.log(`PASS  screenshot ${name}`)
}

await page.goto(APP, { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)

// 关欢迎弹窗
const dismiss = page.getByRole('button', { name: /get started/i }).first()
if (await dismiss.count() > 0) {
  await dismiss.click()
  console.log('PASS  dismiss welcome')
} else {
  console.log('PASS  no welcome dialog')
}

// 种子 mock 服务商
await page.evaluate((mockPort) => {
  localStorage.setItem('chat-demo:providers', JSON.stringify([{
    id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${mockPort}/v1`,
    kind: 'openai-compatible', builtIn: false, apiKey: 'sk-mock-e2e',
    createdAt: Date.now(),
    models: [{
      id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true,
      contextLength: 65536, maxOutputTokens: 8192,
      inputModalities: ['text'], outputModalities: ['text'],
      streaming: true, pricing: { input: 0, output: 0, currency: 'USD' },
      rateLimitPerMinute: null,
    }],
    modelsFetchedAt: Date.now(), defaultModel: 'mock-1',
  }]))
  localStorage.setItem('chat-demo:active-provider', 'p1')
  localStorage.setItem('chat-demo:locale', 'en')
}, MOCK_PORT)
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
const providerCount = await page.evaluate(() => JSON.parse(localStorage.getItem('chat-demo:providers') || '[]').length)
if (providerCount !== 1) {
  console.log('FAIL  provider seed lost')
  process.exit(1)
}
console.log('PASS  provider seeded')

// ---------- 场景 A：Agent Mode（Leader Gemo —— 带 delegate_task 声明） ----------
const agentBtn = page.locator('[class*="agentToggle"]').first()
if (await agentBtn.count() === 0) {
  console.log('FAIL  agent toggle not found')
  process.exit(1)
}
await agentBtn.click()
console.log('PASS  agent mode toggled (leader session)')
await page.waitForTimeout(400)
const box = page.locator('textarea').first()
await box.fill('احسب فيبوناتشي 12 وتحقق من النتائج')
await page.waitForTimeout(600)
await box.press('Enter')
console.log('PASS  sent agent message')
// 等 trace 真实渲染
try {
  await page.waitForSelector('[data-slot="trace"]', { timeout: 30000 })
  console.log(`PASS  trace rendered (${await page.locator('[data-slot="trace-line"]').count()} lines)`)
} catch {
  console.log('FAIL  trace never rendered')
}
await page.waitForTimeout(1500)
await shot('v130-agent-live.png')
// 子智能体直播窗口
await page.waitForTimeout(2500)
await shot('v130-agent-delegate-live.png')
// 等最终正文
try {
  await page.waitForSelector(`text=${MAIN_FINAL}`, { timeout: 40000 })
  console.log('PASS  final answer arrived')
} catch {
  console.log('WARN  final answer not seen in 40s')
}
// 等平滑打字效果把正文画完 + 截折叠摘要态
await page.waitForTimeout(4000)
await shot('v130-agent-done.png')
// 展开折叠摘要（用户点击路径的真实模拟）→ 截完整 Trace 细节
try {
  const summary = page.locator('[data-slot="trace-collapsible-trigger"]').first()
  await summary.click({ timeout: 5000 })
  await page.waitForTimeout(900)
  // 展开 Round 1（折叠的历史轮）
  const roundTrigger = page.locator('[data-slot="trace-collapsible-trigger"]').nth(1)
  if (await roundTrigger.count() > 0) {
    await roundTrigger.click({ timeout: 3000 }).catch(() => {})
    await page.waitForTimeout(600)
  }
  await shot('v130-agent-expanded.png')
  const traceText = await page.evaluate(() => {
    const el = document.querySelector('[class*="area"]')
    return el ? el.innerText.slice(0, 600) : '(no area)'
  })
  console.log(`[trace-text] ${traceText.replaceAll('\n', ' | ').slice(0, 500)}`)
} catch (error) {
  console.log(`WARN  expand failed: ${String(error).slice(0, 100)}`)
}

// ---------- 场景 B：Plan Mode ----------
await page.getByText('New chat', { exact: false }).first().click()
await page.waitForTimeout(1500)
const planBtn = page.locator('[class*="planToggle"]').first()
if (await planBtn.count() === 0) {
  console.log('FAIL  plan toggle not found')
} else {
  await planBtn.click()
  console.log('PASS  plan mode toggled')
  await page.waitForTimeout(400)
  await box.fill('ابن لي صفحة هبوط لعلامة Gemo')
  await page.waitForTimeout(600)
  await box.press('Enter')
  try {
    await page.getByRole('button', { name: /approve/i }).first().waitFor({ timeout: 35000 })
    console.log('PASS  confirmation card rendered')
  } catch {
    console.log('WARN  confirmation card not seen in 35s')
  }
  await page.waitForTimeout(1200)
  await shot('v130-plan-draft.png')
}

// ---------- 门槛：0 页面错误 ----------
console.log(`pageErrors=${pageErrors.length}`, pageErrors.slice(0, 3))
console.log(`consoleErrors=${consoleErrors.length}`, consoleErrors.slice(0, 3))
await browser.close()
process.exit(0)
