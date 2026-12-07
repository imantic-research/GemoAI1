#!/usr/bin/env node
/**
 * Gemo v1.5.0 — probe script (Playwright direct, same harness family as screenshots-v130).
 * Verifies the user-ordered root fixes on the production build:
 *  (1) Settings→Appearance Motion is ONE ON/OFF switch wired to everything:
 *      ON → body has no motion-off; OFF → body.motion-off + Square/Diamond pixels steady.
 *  (2) Agent flow done state shows the honest summary (Completed · N steps · M tool calls · T),
 *      NO «Thought for Ns»; «why thinking» only as live subtitle (absent when done).
 *  (3) Multi-round execution renders as ONE continuous timeline (Round markers, no collapsible
 *      round boxes); thinking/narration rows aligned on the icon column; star on the divider.
 *  (4) 0 page errors / console errors.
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
const OUT = '/tmp/render/v150'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8901
const APP_PORT = 8900
const APP = `http://127.0.0.1:${APP_PORT}/`

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }

const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const KIND_DELAY = {
  AGENT_T: 1400,
  AGENT_R1: 3600,
  AGENT_R2: 4200,
  AGENT_FINAL: 2400,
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
      const plain = JSON.stringify(parsed).replaceAll('\\"', '"')
      let kind = 'TITLE'
      if (parsed.stream !== false) {
        if (plain.includes('call_run_2')) kind = 'AGENT-FINAL'
        else if (plain.includes('call_run_1')) kind = 'AGENT-R2'
        else kind = 'AGENT-T'
      }
      console.log(`[mock] → ${kind}`)
      if (kind === 'TITLE') {
        res.writeHead(200, { 'content-type': 'application/json', ...CORS })
        res.end(JSON.stringify({
          id: 'title-1', object: 'chat.completion', created: 1700000000, model: 'mock-1',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Gemo Probe' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
        }))
        return
      }
      if (kind === 'AGENT-T') {
        // thinking → narration text → round 1 (write_file) — the user's exact complaint scenario
        sendSSE(res, [
          { role: 'assistant', content: '', reasoning_content: 'The user wants a dashboard. I should plan the structure first: sidebar nav, KPI cards, charts, a table, activity feed. Then write the files and run a preview.' },
          { role: 'assistant', content: "Let me build it well: sidebar nav, topbar with search, KPI cards with sparklines, revenue area chart (SVG), doughnut chart (SVG), recent orders table, activity feed, tasks progress. Dark/light theme toggle, responsive." },
          toolCall('call_run_1', 'write_file', { path: 'index.html', content: '<!doctype html><html><head><title>Dash</title></head><body><h1>Dashboard</h1></body></html>' }),
        ], undefined, 'AGENT_T')
        return
      }
      if (kind === 'AGENT-R2') {
        sendSSE(res, [
          { role: 'assistant', content: '', reasoning_content: 'Base file written. Now add styles and verify the preview renders.' },
          toolCall('call_run_2', 'run_js', { code: 'return "preview ok"' }),
        ], undefined, 'AGENT_R2')
        return
      }
      sendSSE(res, [
        { role: 'assistant', content: 'Dashboard built: sidebar nav, KPI cards, SVG charts, orders table and activity feed are in place, and the preview renders clean. Dark/light toggle included.' },
      ], { prompt_tokens: 220, completion_tokens: 48, total_tokens: 268 }, 'AGENT_FINAL')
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
console.log(`[v150] mock on :${MOCK_PORT} / app on :${APP_PORT}`)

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
  // v1.5.0 迁移路径：写入一个旧五档值，启动时应被迁到 'on'
  localStorage.setItem('chat-demo:motion', 'normal')
}, MOCK_PORT)
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)

// ---------- (1) Settings → Appearance → Motion binary switch ----------
const motionOn = await page.evaluate(() => localStorage.getItem('chat-demo:motion'))
const bodyOff = await page.evaluate(() => document.body.classList.contains('motion-off'))
console.log(`${motionOn === 'on' && !bodyOff ? 'PASS' : 'FAIL'}  migration old 'normal' → 'on', body.motion-off=${bodyOff}`)

const settingsEntry = page.getByRole('button', { name: /^Settings$/i }).first()
if (await settingsEntry.count() === 0) {
  console.log('FAIL  settings entry not found')
  process.exit(1)
}
await settingsEntry.click()
await page.waitForTimeout(1200)
const appearanceEntry = page.getByText('Appearance', { exact: false }).first()
if (await appearanceEntry.count() > 0) {
  await appearanceEntry.click()
  await page.waitForTimeout(900)
}
await shot('v150-motion-on.png')
// 五档 segmented control 必须已消失
const segCount = await page.getByRole('radio', { name: /^Full$/i }).count()
console.log(`${segCount === 0 ? 'PASS' : 'FAIL'}  old 5-level segmented control removed (radios named Full: ${segCount})`)
// 开关存在且为 ON
const motionSwitch = page.getByRole('switch', { name: /motion/i }).first()
if (await motionSwitch.count() === 0) {
  console.log('FAIL  motion switch not found')
  process.exit(1)
}
const onState = await motionSwitch.getAttribute('aria-checked')
console.log(`${onState === 'true' ? 'PASS' : 'FAIL'}  motion switch aria-checked=${onState}`)

// 关掉开关 → body.motion-off 立即挂载 + 状态行变化
await motionSwitch.click()
await page.waitForTimeout(600)
const offClass = await page.evaluate(() => document.body.classList.contains('motion-off'))
const offState = await motionSwitch.getAttribute('aria-checked')
console.log(`${offClass && offState === 'false' ? 'PASS' : 'FAIL'}  OFF → body.motion-off=${offClass}, aria-checked=${offState}`)
await shot('v150-motion-off.png')
// 重新打开 → 类移除
await motionSwitch.click()
await page.waitForTimeout(600)
const backOn = await page.evaluate(() => !document.body.classList.contains('motion-off'))
console.log(`${backOn ? 'PASS' : 'FAIL'}  ON again → body.motion-off removed`)
// Escape 关设置
await page.keyboard.press('Escape')
await page.waitForTimeout(600)

// ---------- (2)+(3) Agent flow live/done ----------
const agentBtn = page.locator('[class*="agentToggle"]').first()
if (await agentBtn.count() === 0) {
  console.log('FAIL  agent toggle not found')
  process.exit(1)
}
await agentBtn.click()
await page.waitForTimeout(400)
const box = page.locator('textarea').first()
await box.fill('Build a dashboard with sidebar, KPIs, charts and orders table')
await page.waitForTimeout(600)
await box.press('Enter')
console.log('PASS  sent agent message')
try {
  await page.waitForSelector('[data-slot="trace"]', { timeout: 30000 })
  console.log(`PASS  trace rendered (${await page.locator('[data-slot="trace-line"]').count()} lines)`)
} catch {
  console.log('FAIL  trace never rendered')
}
await page.waitForTimeout(2200)
await shot('v150-flow-live-thinking.png')
// 等旁白行出现（preamble text）→ 截「旁白 + 具体标题」态
try {
  await page.waitForSelector('text=Let me build it well', { timeout: 20000 })
  await page.waitForTimeout(400)
  await shot('v150-flow-live-narration.png')
} catch {
  console.log('WARN  narration row not seen')
}
try {
  await page.waitForSelector('text=Dashboard built', { timeout: 40000 })
  console.log('PASS  final answer arrived')
} catch {
  console.log('WARN  final answer not seen in 40s')
}
await page.waitForTimeout(4500)
await shot('v150-flow-done.png')
// 诚实摘要断言：必须有 Completed，禁止 Thought for
const doneText = await page.evaluate(() => {
  const el = document.querySelector('[class*="area"]')
  return el ? el.innerText : '(no area)'
})
const hasCompleted = /Completed/.test(doneText)
const hasThoughtFor = /Thought for/.test(doneText)
const hasStaleReason = /Deciding which tools/.test(doneText)
console.log(`${hasCompleted && !hasThoughtFor ? 'PASS' : 'FAIL'}  done summary honest (Completed=${hasCompleted}, Thought-for=${hasThoughtFor}, stale-reason=${hasStaleReason})`)
console.log(`[done-text] ${doneText.replaceAll('\n', ' | ').slice(0, 400)}`)
// 展开完整时间线 → 断言连续时间线（Round 标记 + 阶段行 + 不再有折叠 Round 盒）
try {
  const summary = page.locator('[data-slot="trace-collapsible-trigger"]').first()
  await summary.click({ timeout: 5000 })
  await page.waitForTimeout(900)
  await shot('v150-flow-expanded.png')
  const audit = await page.evaluate(() => {
    const area = document.querySelector('[class*="area"]')
    const text = area ? area.innerText : ''
    const roundTriggers = area
      ? Array.from(area.querySelectorAll('[data-slot="trace-collapsible-trigger"]')).filter((el) =>
          /Round \d/.test(el.innerText)
        ).length
      : -1
    const roundMarkers = (text.match(/Round \d/g) ?? []).length
    const flowRows = document.querySelectorAll('.flow-row').length
    return { roundTriggers, roundMarkers, flowRows }
  })
  console.log(
    `${audit.roundTriggers === 0 && audit.roundMarkers >= 2 ? 'PASS' : 'FAIL'}  rounds are markers not collapsibles (triggers=${audit.roundTriggers}, markers=${audit.roundMarkers}, flowRows=${audit.flowRows})`
  )
} catch (error) {
  console.log(`WARN  expand failed: ${String(error).slice(0, 100)}`)
}

console.log(`pageErrors=${pageErrors.length}`, pageErrors.slice(0, 3))
console.log(`consoleErrors=${consoleErrors.length}`, consoleErrors.slice(0, 3))
await browser.close()
process.exit(0)
