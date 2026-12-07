#!/usr/bin/env node
/** Focused probe: capture the thinking-phase header (SquaresLoader + shimmer title + live subtitle). */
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
const MOCK_PORT = 8903
const APP_PORT = 8902
const APP = `http://127.0.0.1:${APP_PORT}/`
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sendSSE = async (res, deltas, usage, delay = 8000) => {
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
const toolCall = (id, name, args) => ({
  tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
})

const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end() }
  if (req.method === 'POST' && req.url.includes('/chat/completions')) {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', async () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { }
      const plain = JSON.stringify(parsed).replaceAll('\\"', '"')
      if (parsed.stream === false) {
        res.writeHead(200, { 'content-type': 'application/json', ...CORS })
        res.end(JSON.stringify({
          id: 't1', object: 'chat.completion', created: 1700000000, model: 'mock-1',
          choices: [{ index: 0, message: { role: 'assistant', content: 'T' }, finish_reason: 'stop' }],
        }))
        return
      }
      if (plain.includes('call_run_1')) {
        sendSSE(res, [{ role: 'assistant', content: 'Done writing the file.' }], undefined, 1200)
        return
      }
      // thinking streams in paced chunks (2s apart) so the thinking phase is capturable
      res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
      const id = `chatcmpl-${Date.now()}`
      const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
      const parts = [
        'The user wants a dashboard. ',
        'I should plan the structure first: sidebar nav, KPI cards and charts. ',
        'Then write the files and run a preview to verify everything renders.',
      ]
      await sleep(1500)
      for (const part of parts) {
        send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: { reasoning_content: part }, finish_reason: null }] })
        await sleep(2000)
      }
      send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: toolCall('call_run_1', 'write_file', { path: 'index.html', content: '<h1>ok</h1>' }), finish_reason: null }] })
      await sleep(1500)
      send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: { role: 'assistant', content: 'Done writing the file.' }, finish_reason: null }] })
      send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
    return
  }
  res.writeHead(404, CORS).end()
})
const serveDist = http.createServer((req, res) => {
  const url = (req.url ?? '/').split('?')[0]
  let file = resolve(distDir, url === '/' ? 'index.html' : `.${url}`)
  if (!file.startsWith(distDir) || !existsSync(file)) file = resolve(distDir, 'index.html')
  try {
    res.writeHead(200, { 'content-type': MIME[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  } catch { res.writeHead(404, CORS).end() }
})
await new Promise((r) => mockApp.listen(MOCK_PORT, '127.0.0.1', r))
await new Promise((r) => serveDist.listen(APP_PORT, '127.0.0.1', r))

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const errs = []
page.on('pageerror', (e) => errs.push(String(e).slice(0, 120)))
await page.goto(APP, { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)
const dismiss = page.getByRole('button', { name: /get started/i }).first()
if (await dismiss.count() > 0) await dismiss.click()
await page.evaluate((p) => {
  localStorage.setItem('chat-demo:providers', JSON.stringify([{
    id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${p}/v1`, kind: 'openai-compatible',
    builtIn: false, apiKey: 'sk-mock', createdAt: Date.now(),
    models: [{ id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true, contextLength: 65536, maxOutputTokens: 8192, inputModalities: ['text'], outputModalities: ['text'], streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null }],
    modelsFetchedAt: Date.now(), defaultModel: 'mock-1',
  }]))
  localStorage.setItem('chat-demo:active-provider', 'p1')
  localStorage.setItem('chat-demo:locale', 'en')
}, MOCK_PORT)
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
const agentBtn = page.locator('[class*="agentToggle"]').first()
await agentBtn.click()
await page.waitForTimeout(400)
const box = page.locator('textarea').first()
await box.fill('Build a dashboard')
await page.waitForTimeout(400)
await box.press('Enter')
// 抓思考阶段：副标题出现即截
try {
  await page.waitForSelector('text=Deciding which tools', { timeout: 15000 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(OUT, 'v150-thinking-subtitle.png') })
  console.log('PASS  thinking subtitle captured')
  const header = await page.evaluate(() => {
    const el = document.querySelector('[class*="area"]')
    return el ? el.innerText.slice(0, 220) : ''
  })
  console.log(`[header] ${header.replaceAll('\n', ' | ')}`)
} catch {
  console.log('FAIL  thinking subtitle never appeared')
}
console.log(`pageErrors=${errs.length}`, errs.slice(0, 2))
await browser.close()
process.exit(0)
