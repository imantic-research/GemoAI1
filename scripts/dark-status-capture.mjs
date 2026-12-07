#!/usr/bin/env node
/**
 * Gemo v1.7.0 — dark-theme live status captures (Playwright direct).
 * تلتقط حالات الحالة الحية في الثيم الداكن (المرجع الأصلي لـ btn-shine):
 *  D1 首帧 shine 状态（暗色）
 *  D2 轮间间隙状态（暗色）
 *  D3 执行中状态（暗色，若时机抓得到）
 */
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v170-dark'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8931
const APP_PORT = 8930
const APP = `http://127.0.0.1:${APP_PORT}/`
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const sendSSE = async (res, deltas, usage, extraDelayPerDelta = 0, initialDelay = 300) => {
  await sleep(initialDelay)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    if (extraDelayPerDelta) await sleep(extraDelayPerDelta)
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
const MAIN_FINAL = 'الخوارزمية تعمل كما هو متوقع — فيبوناتشي 12 = 144.'

const pageErrors = []
const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end() }
  if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
    res.writeHead(200, { 'content-type': 'application/json', ...CORS })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-1', object: 'model', owned_by: 'mock' }] }))
    return
  }
  if (req.method === 'POST' && req.url.includes('/chat/completions')) {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', async () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { }
      if (parsed.stream === false) {
        await sendSSE(res, [{ role: 'assistant', content: 'Status probe' }], undefined, 0, 100)
        return
      }
      const lastUser = (parsed.messages ?? []).filter((m) => m.role === 'user').at(-1)?.content ?? ''
      if ((parsed.messages ?? []).some((m) => m.role === 'tool')) {
        await sendSSE(res, [{ role: 'assistant', content: MAIN_FINAL }], undefined, 1400, 1100)
        return
      }
      await sendSSE(res, [{ role: 'assistant', content: null, ...toolCall('call_run_1', 'run_js', { code: 'console.log(144)' }) }], undefined, 0, 900)
    })
    return
  }
  res.writeHead(404, { 'content-type': 'application/json', ...CORS })
  res.end(JSON.stringify({ error: { message: 'not found' } }))
})
const staticApp = http.createServer((req, res) => {
  const urlPath = req.url.split('?')[0]
  let filePath = resolve(distDir, `.${urlPath === '/' ? '/index.html' : urlPath}`)
  if (!filePath.startsWith(distDir)) { res.writeHead(403); return res.end() }
  if (!existsSync(filePath)) filePath = resolve(distDir, 'index.html')
  const ext = filePath.slice(filePath.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' })
  res.end(readFileSync(filePath))
})

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  const shot = (n) => page.screenshot({ path: resolve(OUT, n) })

  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate((port) => {
    localStorage.setItem('chat-demo:providers', JSON.stringify([
      {
        id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${port}/v1`,
        kind: 'openai-compatible', builtIn: false, apiKey: 'sk-mock-e2e', createdAt: Date.now(),
        models: [{ id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true, contextLength: 65536, maxOutputTokens: 8192, inputModalities: ['text'], outputModalities: ['text'], streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null }],
        modelsFetchedAt: Date.now(), defaultModel: 'mock-1',
      },
    ]))
    localStorage.setItem('chat-demo:active-provider', 'p1')
    localStorage.setItem('chat-demo:locale', 'en')
    localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
    localStorage.setItem('chat-demo:theme-preference', 'dark')
  }, MOCK_PORT)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2400)

  const box = page.locator('textarea').first()
  // D1: 首帧 shine（暗色）—— 发送后立即截图
  await box.fill('مرحبا')
  await box.press('Enter')
  try {
    await page.waitForSelector('[class*="shine"]', { timeout: 6000 })
    const title = await page.locator('[class*="shine"]').first().innerText()
    console.log(`D1 dark first-frame status: "${title}"`)
    const style = await page.evaluate(() => {
      const el = document.querySelector('[class*="shine"]')
      const cs = getComputedStyle(el)
      return { anim: cs.animationName, dim: getComputedStyle(el).getPropertyValue('--shine-dim') }
    })
    console.log(`D1 style: ${JSON.stringify(style)}`)
    await shot('D1-dark-first-frame-shine.png')
  } catch { console.log('D1 capture missed') }
  await page.waitForFunction(() => document.body.innerText.length > 60, { timeout: 15000 }).catch(() => {})
  // 停止本轮，切 Agent 模式做执行/间隙捕获
  await page.getByRole('button', { name: 'Stop generating' }).click().catch(() => {})
  await page.waitForTimeout(800)
  await page.locator('button:has-text("New chat")').first().click().catch(() => {})
  await page.waitForTimeout(500)
  const agentBtn = page.locator('[class*="agentToggle"]').first()
  if (await agentBtn.count() > 0) {
    await agentBtn.click()
    await page.waitForTimeout(400)
    await box.fill('احسب فيبوناتشي 12 وتحقق من النتائج')
    await box.press('Enter')
    await page.waitForSelector('[data-slot="trace"]', { timeout: 30000 })
    await page.waitForFunction(() => /Executing/.test(document.querySelector('[data-slot="trace-title"]')?.textContent ?? ''), { timeout: 6000 }).then(() => {
      console.log('D2 executing observed')
    }).catch(() => console.log('D2 executing window fast — capturing gap instead'))
    await shot('D2-dark-executing.png')
    await page.waitForFunction(() => document.body.innerText.includes('Continuing after the last step'), { timeout: 15000 }).catch(() => {})
    await shot('D3-dark-round-gap.png')
    await page.waitForFunction(() => document.body.innerText.includes('فيبوناتشي 12 = 144'), { timeout: 30000 }).catch(() => {})
    await shot('D4-dark-final.png')
  }
  await browser.close()
  mockApp.close()
  staticApp.close()
  console.log(`pageErrors: ${pageErrors.length}`)
  for (const e of pageErrors) console.log(`  ${e}`)
  console.log(`screenshots → ${OUT}`)
}
run().catch((e) => { console.error('HARNESS ERROR:', e); process.exit(1) })
