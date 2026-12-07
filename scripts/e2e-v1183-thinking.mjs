#!/usr/bin/env node
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v1183'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8971
const APP_PORT = 8970
const APP = `http://127.0.0.1:${APP_PORT}/`

let failures = 0
const ok = (cond, label) => {
  if (cond) { console.log(`PASS  ${label}`) } else { console.log(`FAIL  ${label}`); failures += 1 }
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const OPEN = '<' + 'think' + '>'
const CLOSE = '<' + '/think' + '>'

const capturedRequests = []

const sendSSE = async (res, deltas, initialDelay = 120) => {
  await sleep(initialDelay)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  res.write('data: [DONE]\n\n')
  res.end()
}

const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end() }
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json', ...CORS })
    return res.end(JSON.stringify({ data: [{ id: 'mock-1' }] }))
  }
  if (req.method === 'POST' && req.url?.startsWith('/v1/chat/completions')) {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch {}
      capturedRequests.push(parsed)
      const messages = parsed.messages ?? []
      const lastUser = [...messages].reverse().find((m) => m.role === 'user')
      const userText = typeof lastUser?.content === 'string' ? lastUser.content : ''
      if (userText.includes('OFFCHECK')) {
        return sendSSE(res, [
          { role: 'assistant', content: '' },
          { reasoning_content: 'The user asked me to verify off-mode. I should reason anyway because I am a hybrid model.' },
          { content: 'Visible ' },
          { content: '<th' },
          { content: 'ink>inline hidden reasoning that must never appear' },
          { content: ' anywhere in the answer' + CLOSE.replace('</t', '</t') },
          { content: ' and the final visible answer.' },
        ])
      }
      if (userText.includes('ONCHECK')) {
        return sendSSE(res, [
          { role: 'assistant', content: '' },
          { reasoning_content: 'Deliberate reasoning shown to the user in on-mode.' },
          { content: 'The on-mode answer body.' },
        ])
      }
      void sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'Hello from the Gemo mock provider.' }])
    })
    return
  }
  res.writeHead(404, CORS)
  res.end()
})

const staticApp = http.createServer((req, res) => {
  const urlPath = (req.url ?? '/').split('?')[0]
  let filePath = resolve(distDir, `.${urlPath}`)
  if (!filePath.startsWith(distDir)) { res.writeHead(403); return res.end() }
  if (!existsSync(filePath) || filePath === distDir) { filePath = resolve(distDir, 'index.html') }
  const ext = filePath.slice(filePath.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', ...CORS })
  res.end(readFileSync(filePath))
})

await new Promise((r) => mockApp.listen(MOCK_PORT, r))
await new Promise((r) => staticApp.listen(APP_PORT, r))
console.log(`mock :${MOCK_PORT} · dist :${APP_PORT}`)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(String(error)))

await page.goto(APP, { waitUntil: 'domcontentloaded' })
await page.evaluate((port) => {
  const mockModels = [{
    id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true,
    contextLength: 65536, maxOutputTokens: 8192,
    inputModalities: ['text'], outputModalities: ['text'],
    streaming: true, pricing: { prompt: null, cachedPrompt: null, completion: null }, rateLimitPerMinute: null,
  }]
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    { id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${port}/v1`, kind: 'openai', builtIn: false, apiKey: 'sk-mock-e2e', createdAt: Date.now(), models: mockModels, modelsFetchedAt: Date.now(), defaultModel: 'mock-1' },
  ]))
  localStorage.setItem('chat-demo:active-provider', 'p1')
  localStorage.setItem('chat-demo:locale', 'en')
  localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  localStorage.setItem('chat-demo:thinking', 'false')
  localStorage.setItem('gemocode:agent-engine', JSON.stringify({ memoryEnabled: false, traceDisplay: 'full' }))
}, MOCK_PORT)
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)

const composer = () => page.locator('textarea, [contenteditable="true"]').first()
const sendQuestion = async (text) => {
  await composer().fill(text)
  await composer().press('Enter')
}

await sendQuestion('OFFCHECK one')
await page.waitForFunction(() => document.body.innerText.includes('final visible answer'), null, { timeout: 20000 })
await page.waitForTimeout(800)

{
  const req = capturedRequests.at(-1)
  ok(req && !('reasoning_effort' in req), 'T1 OFF: 请求体不含 reasoning_effort')
  ok(req && !('thinking' in req), 'T1 OFF: 请求体不含 thinking')
  ok(req && !('enable_thinking' in req), 'T1 OFF: 请求体不含 enable_thinking')
}

{
  const body = await page.evaluate(() => document.body.innerText)
  ok(!body.includes('Thinking'), 'T2 OFF: 无「Thinking」字样')
  ok(!body.includes('Thought for'), 'T2 OFF: 无「Thought for …」时长')
  ok(!body.includes('inline hidden reasoning'), 'T3 OFF: 内联 think 标签内容未泄入界面')
  ok(!body.includes('The user asked me to verify off-mode'), 'T2 OFF: reasoning_content 内容未泄入界面')
  ok(body.includes('Visible') && body.includes('final visible answer'), 'T2 OFF: 正文完整可见')
  ok(!body.includes('<th'), 'T3 OFF: 标签字符本身不出现')
}
await page.screenshot({ path: resolve(OUT, 'thinking-off.png'), fullPage: false })

await page.evaluate(() => {
  localStorage.setItem('chat-demo:thinking', 'true')
})
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2000)
await sendQuestion('ONCHECK one')
await page.waitForFunction(() => document.body.innerText.includes('The on-mode answer body.'), null, { timeout: 20000 })
await page.waitForTimeout(800)
{
  const body = await page.evaluate(() => document.body.innerText)
  ok(body.includes('Thinking'), 'T4 ON（对照）: 思考行显示')
  const row = page.locator('div', { hasText: /^Thinking/ }).filter({ has: page.locator('[class*="cursor-pointer"]') }).first()
  let opened = false
  try {
    const clickable = page
      .locator('div.cursor-pointer', { hasText: 'Thinking' })
      .first()
    await clickable.click({ timeout: 3000 })
    opened = true
  } catch {
    opened = false
  }
  await page.waitForTimeout(600)
  const bodyAfter = await page.evaluate(() => document.body.innerText)
  ok(opened && bodyAfter.includes('Deliberate reasoning shown to the user'), 'T4 ON（对照）: 思考内容点击展开可见')
}
await page.screenshot({ path: resolve(OUT, 'thinking-on.png'), fullPage: false })

ok(pageErrors.length === 0, `H 全程零 page error${pageErrors.length ? ` — ${pageErrors[0]}` : ''}`)

await browser.close()
mockApp.close()
staticApp.close()

console.log(`\n=== E2E v1.18.3 Thinking Enforcement: ${failures === 0 ? 'ALL PASS' : failures + ' FAIL'} ===`)
if (failures > 0) process.exit(1)
