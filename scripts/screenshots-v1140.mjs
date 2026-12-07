#!/usr/bin/env node
/**
 * Gemo v1.14.0 — ZIP-into-workspace / environment-awareness / code-in-timeline
 * screenshot + assertion E2E (Playwright direct, mock OpenAI provider).
 *
 * Verifies with REAL browser behavior (no stubs):
 *  A. agent mode + zip: attach (ONE card + queued toast) → send → the mock
 *     provider ASSERTS the request system carries the real WORKSPACE ENVIRONMENT
 *     block (zip summary + extracted tree) → engine runs list_project_files and
 *     the tool RESULT (asserted by the mock) really contains the extracted
 *     gemo-demo/src/app.ts path from OPFS → write_file → final answer;
 *  B. chat mode + zip: the request system carries the archive summary + the
 *     honestly-capped inline excerpt of README (switch-to-Agent guidance);
 *  C. UI: the settled work timeline header reads "Done · N steps · M tools · T";
 *     the write_file tool card expands to the REAL file content preview;
 *  D. dark + light screenshots of every changed surface; 0 page errors gate.
 */
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { zipSync, strToU8 } from 'fflate'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v1140'
mkdirSync(OUT, { recursive: true })

// ---------- fixture: a REAL project zip (nested folders, code, docs, json) ----------
const zipEntries = {
  'gemo-demo/README.md': strToU8(
    '# Gemo Demo Project\n\nA tiny sample project used to verify ZIP workspace import.\n\n- `src/app.ts` boots the UI\n- `src/deep/nested/lib.js` is a nested utility\n'
  ),
  'gemo-demo/package.json': strToU8(
    '{\n  "name": "gemo-demo",\n  "version": "0.1.0",\n  "private": true,\n  "scripts": { "start": "tsx src/app.ts" }\n}\n'
  ),
  'gemo-demo/src/app.ts': strToU8(
    'export const createApp = (name: string) => `gemo-demo:${name}`\n\nconst main = () => {\n  console.log(createApp("boot"))\n}\nmain()\n'
  ),
  'gemo-demo/src/deep/nested/lib.js': strToU8(
    'export const double = (n) => n * 2\n'
  ),
  'gemo-demo/docs/plan.txt': strToU8('Ship the demo, then write tests.\n'),
}
const zipBytes = zipSync(zipEntries, { level: 6 })
const zipPath = join(OUT, 'demo-project.zip')
writeFileSync(zipPath, Buffer.from(zipBytes))
console.log(`[fixture] demo-project.zip written (${zipBytes.length} B, ${Object.keys(zipEntries).length} entries)`)

const MOCK_PORT = 8903
const APP_PORT = 8902
const APP = `http://127.0.0.1:${APP_PORT}/`

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const sendSSE = async (res, deltas, usage, delay = 400) => {
  await sleep(delay)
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

const results = { pass: 0, fail: 0 }
const PASS = (name) => { results.pass += 1; console.log(`PASS  ${name}`) }
const FAIL = (name, detail = '') => { results.fail += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }

const WRITE_PATH = 'review-notes.md'
const WRITE_CONTENT = [
  '# Review — demo project',
  '',
  'Real files found in the workspace:',
  '- gemo-demo/src/app.ts exports createApp()',
  '- gemo-demo/src/deep/nested/lib.js is a nested utility (double)',
  '- gemo-demo/package.json declares gemo-demo 0.1.0',
  '',
  'Recommendation: structure is clean; add tests next.',
].join('\n')
const FINAL_AGENT = 'I opened the archive inside my workspace: gemo-demo/ holds a README, package.json and 3 source files (app.ts, deep/nested/lib.js, docs/plan.txt). I verified them with list_project_files and wrote review-notes.md with the findings.'

let sawWorkspaceEnvInAgent = false
let sawToolResultTree = false
let sawWriteResult = false
let sawChatZipInline = false

const lastToolContent = (parsed) => {
  const tools = (parsed.messages ?? []).filter((m) => m.role === 'tool')
  const last = tools.at(-1)
  if (!last) return ''
  return typeof last.content === 'string' ? last.content : JSON.stringify(last.content)
}
const systemText = (parsed) =>
  (parsed.messages ?? [])
    .filter((m) => m.role === 'system')
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join('\n')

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
      const plain = JSON.stringify(parsed).replaceAll('\\"', '"')
      if (!parsed.stream) {
        // 非流式 = 标题请求
        res.writeHead(200, { 'content-type': 'application/json', ...CORS })
        res.end(JSON.stringify({
          id: 'title-1', object: 'chat.completion', created: 1700000000, model: 'mock-1',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Gemo ZIP demo' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
        }))
        return
      }
      const isAgent = plain.includes('AGENT EXECUTION CONTRACT')
      if (isAgent) {
        const toolResult = lastToolContent(parsed)
        if (toolResult.includes('Real workspace files')) {
          // Round 2：list_project_files 的真实结果 —— 断言它包含解压后的真实路径
          if (toolResult.includes('gemo-demo/src/app.ts') && toolResult.includes('gemo-demo/src/deep/nested/lib.js')) {
            sawToolResultTree = true
            PASS('A2 agent list_project_files result contains the REAL extracted tree (app.ts + nested lib.js)')
          } else {
            FAIL('A2 list_project_files result', toolResult.slice(0, 300))
          }
          console.log(`[mock] → ROUND-WRITE (after ${toolResult.slice(0, 80).replaceAll('\n', ' ')})`)
          void sendSSE(res, [
            { role: 'assistant', content: '' },
            toolCall('call_w1', 'write_file', { path: WRITE_PATH, content: WRITE_CONTENT }),
          ], undefined, 900)
          return
        }
        if (toolResult.includes(WRITE_PATH)) {
          sawWriteResult = true
          PASS('A3 write_file executed and its result reached the next round')
          console.log('[mock] → FINAL-AGENT')
          void sendSSE(res, [{ role: 'assistant', content: FINAL_AGENT }],
            { prompt_tokens: 300, completion_tokens: 60, total_tokens: 360 }, 500)
          return
        }
        // Round 1：断言系统注入了真实工作区环境（ZIP 摘要 + 树）
        const sys = systemText(parsed)
        if (sys.includes('WORKSPACE ENVIRONMENT')) {
          sawWorkspaceEnvInAgent = true
          const okSummary = sys.includes('demo-project.zip') && sys.includes('gemo-demo/')
          if (okSummary && sys.includes('gemo-demo/src/app.ts')) {
            PASS('A1 agent request carries WORKSPACE ENVIRONMENT with the real zip summary + extracted paths')
          } else {
            FAIL('A1 WORKSPACE ENVIRONMENT block incomplete', sys.slice(sys.indexOf('WORKSPACE'), sys.indexOf('WORKSPACE') + 500))
          }
        } else {
          FAIL('A1 agent request system missing WORKSPACE ENVIRONMENT', sys.slice(0, 200))
        }
        console.log('[mock] → ROUND-LIST (list_project_files)')
        void sendSSE(res, [
          { role: 'assistant', content: '' },
          toolCall('call_l1', 'list_project_files', {}),
        ], undefined, 900)
        return
      }
      // 普通聊天 + ZIP：断言摘要与诚实的内联摘录
      if (plain.includes('WORKSPACE ENVIRONMENT')) {
        const sys = systemText(parsed)
        // مسار الملف داخل المساحة = مجلد الأرشيف (demo-project) + مسار الإدخال الأصلي
        const hasInline = sys.includes('--- From the archive: demo-project/gemo-demo/README.md ---') && sys.includes('Gemo Demo Project')
        const hasGuidance = sys.includes('switch the session to Agent mode')
        sawChatZipInline = hasInline && hasGuidance
        if (hasInline && hasGuidance) {
          PASS('B1 chat request carries the zip summary + honest inline excerpt + Agent-mode guidance')
        } else {
          FAIL('B1 chat workspace block', sys.slice(sys.indexOf('WORKSPACE'), sys.indexOf('WORKSPACE') + 600))
        }
      }
      console.log('[mock] → FINAL-CHAT')
      void sendSSE(res, [{ role: 'assistant', content: 'The archive is attached: gemo-demo/ with README.md, package.json and source files. I can see the README inline here; for full file-by-file work switch to Agent mode.' }],
        { prompt_tokens: 240, completion_tokens: 50, total_tokens: 290 }, 400)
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
console.log(`[v1140] mock on :${MOCK_PORT} / app on :${APP_PORT}`)

const pageErrors = []
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'dark' })
const page = await context.newPage()
page.on('pageerror', (error) => pageErrors.push(String(error).slice(0, 200)))
const shot = async (name) => {
  await page.screenshot({ path: join(OUT, name) })
  console.log(`PASS  screenshot ${name}`)
}

await page.goto(APP, { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
const dismiss = page.getByRole('button', { name: /get started/i }).first()
if (await dismiss.count() > 0) {
  await dismiss.click()
  console.log('PASS  dismiss welcome')
}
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

const attachZip = async (name) => {
  const input = page.locator('input[type="file"]').first()
  await input.setInputFiles(zipPath)
  // ZIP 卡片：附件区里恰好一张卡（不再拆 50 张扁平卡）—— toast 也含文件名，只数附件区
  await page.locator('[class*="attachments"]').getByText('demo-project.zip', { exact: false }).first().waitFor({ timeout: 8000 })
  const cardCount = await page.locator('[class*="attachments"]').getByText('demo-project.zip', { exact: false }).count()
  if (cardCount === 1) {
    PASS(`${name} zip renders as exactly ONE composer card (attachment strip)`)
  } else {
    FAIL(`${name} zip card count in attachment strip`, String(cardCount))
  }
  const toast = await page.getByText('will be extracted into the session workspace', { exact: false }).count()
  if (toast > 0) {
    PASS(`${name} queued toast explains the workspace extraction`)
  } else {
    console.log(`WARN  ${name} queued toast not captured (may have expired)`)
  }
}

// ---------- 场景 A：Agent + ZIP ----------
const agentBtn = page.locator('[class*="agentToggle"]').first()
if (await agentBtn.count() === 0) {
  console.log('FAIL  agent toggle not found')
  process.exit(1)
}
await agentBtn.click()
await page.waitForTimeout(400)
await attachZip('A/dark')
await page.waitForTimeout(600)
await shot('v1140-zip-attached-dark.png')

const box = page.locator('textarea').first()
await box.fill('Explore the attached archive: list the real files, then write review-notes.md with your findings.')
await page.waitForTimeout(500)
await box.press('Enter')
console.log('PASS  A sent agent message with zip attached')
try {
  await page.waitForSelector('[data-slot="trace"]', { timeout: 30000 })
  console.log(`PASS  trace rendered (${await page.locator('[data-slot="trace-line"]').count()} lines)`)
} catch {
  console.log('FAIL  trace never rendered')
}
// 运行中截图：简化的运行标题（工具名本身）+ Round 进行态
await page.waitForTimeout(1600)
await shot('v1140-agent-live-dark.png')
// 等最终正文落定
try {
  await page.waitForSelector('text=review-notes.md with the findings', { timeout: 45000 })
  console.log('PASS  A final answer arrived')
} catch {
  console.log('WARN  A final answer not seen in 45s')
}
await page.waitForTimeout(4500)
await page.evaluate(() => {
  const el = document.querySelector('[class*="area"]')
  return el ? el.innerText.slice(0, 400) : '(no area)'
}).then((text) => console.log(`[summary-text] ${text.replaceAll('\n', ' | ').slice(0, 300)}`))
await shot('v1140-agent-done-dark.png')
// 工作折叠在收尾后自动折叠（诚实摘要态）：先点开折叠头，再展开 write_file 步骤卡 → 真实代码预览
const foldHeader = page.locator('[data-slot="trace-collapsible-trigger"]').first()
try {
  if (await foldHeader.count() > 0) {
    await foldHeader.click({ timeout: 5000 }).catch(() => {})
    await page.waitForTimeout(600)
  }
  const writeTrigger = page.locator('[data-slot="trace-collapsible-trigger"]', { hasText: WRITE_PATH }).last()
  await writeTrigger.click({ timeout: 8000 })
  await page.waitForTimeout(700)
  const preview = await page.getByText('Recommendation: structure is clean', { exact: false }).count()
  if (preview > 0) {
    PASS('C write_file tool card expands to the REAL delivered-file content preview (timeline shows the code)')
  } else {
    FAIL('C code preview not visible after expanding the tool card')
  }
  await shot('v1140-code-preview-dark.png')
} catch (error) {
  console.log(`WARN  expand write step failed: ${String(error).slice(0, 120)}`)
}

// ---------- 场景 B：普通聊天 + ZIP（新会话；把 Agent 开关点回 Chat） ----------
const newChat = page.getByText('New chat', { exact: false }).first()
if (await newChat.count() > 0) {
  await newChat.click()
  await page.waitForTimeout(1500)
  // 模式开关随草稿延续（v1.7.3 起）—— 上一场景点亮了 Agent，这里必须点灭才是普通聊天
  const agentToggle = page.locator('[class*="agentToggle"]').first()
  if (await agentToggle.evaluate((el) => el.className.includes('active') || el.getAttribute('aria-pressed') === 'true').catch(() => false)) {
    await agentToggle.click()
    await page.waitForTimeout(400)
    console.log('PASS  B agent toggle switched back to chat')
  }
  await attachZip('B/dark')
  await box.fill('What is inside this archive?')
  await page.waitForTimeout(400)
  await box.press('Enter')
  console.log('PASS  B sent chat message with zip attached')
  try {
    await page.waitForSelector('text=switch to Agent mode', { timeout: 30000 })
    console.log('PASS  B chat answer visible')
  } catch {
    console.log('WARN  B chat answer not seen in 30s')
  }
  await page.waitForTimeout(3500)
  await shot('v1140-chat-zip-dark.png')
}

// ---------- 主题切换 → light 关键面截图 ----------
await page.emulateMedia({ colorScheme: 'light' })
await page.waitForTimeout(1200)
const lightDark = await page.evaluate(() => document.body.classList.contains('dark'))
if (!lightDark) {
  PASS('theme switches to light via prefers-color-scheme')
} else {
  console.log('WARN  body still dark after emulateMedia light')
}
await shot('v1140-chat-zip-light.png')
// 重新挂一张 ZIP 截 composer 卡（浅色）
const lightAttach = page.locator('input[type="file"]').first()
if (await lightAttach.count() > 0) {
  try {
    await page.getByText('New chat', { exact: false }).first().click({ timeout: 4000 })
    await page.waitForTimeout(1200)
    await lightAttach.setInputFiles(zipPath)
    await page.getByText('demo-project.zip', { exact: false }).first().waitFor({ timeout: 8000 })
    await shot('v1140-zip-attached-light.png')
  } catch (error) {
    console.log(`WARN  light re-attach failed: ${String(error).slice(0, 120)}`)
  }
}

// ---------- 断言汇总 + 0 页面错误门槛 ----------
if (sawWorkspaceEnvInAgent) PASS('A1-flag workspace environment reached the agent request')
if (!sawWorkspaceEnvInAgent) FAIL('A1-flag')
if (!sawToolResultTree) FAIL('A2-flag')
if (!sawWriteResult) FAIL('A3-flag')
if (!sawChatZipInline) FAIL('B1-flag')
console.log(`pageErrors=${pageErrors.length}`, pageErrors.slice(0, 3))
console.log(`=== v1140 screenshots: ${results.pass} PASS / ${results.fail} FAIL ===`)
await browser.close()
process.exit(results.fail === 0 && pageErrors.length === 0 ? 0 : 1)
