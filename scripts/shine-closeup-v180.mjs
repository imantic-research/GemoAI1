#!/usr/bin/env node
/**
 * Shine close-up capture — 3 frames of the sweep at 3x scale (visual proof
 * for the user: the band visibly travels across the status title).
 * Runs against the built dist + mock provider, BOTH themes.
 */
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire('/home/z/my-project/gemo/gemo-v1.7.0/scripts/x.js')
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const distDir = '/home/z/my-project/gemo/gemo-v1.7.0/dist'
const OUT = '/tmp/render/v180/closeups'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8941
const APP_PORT = 8942
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const sendSSE = async (res, deltas, initialDelay = 1600) => {
  await sleep(initialDelay)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    await sleep(260)
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  res.write('data: [DONE]\n\n')
  res.end()
}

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
        await sendSSE(res, [{ role: 'assistant', content: 'Status probe' }], 100)
        return
      }
      const deltas = [
        { reasoning_content: 'أحلل السؤال. ' },
        { reasoning_content: 'أتحقق من المعطيات. ' },
        { reasoning_content: 'جاهز للإجابة. ' },
        { role: 'assistant', content: 'المجموع هو 10.' },
      ]
      await sendSSE(res, deltas)
    })
    return
  }
  res.writeHead(404, CORS)
  res.end()
})

const staticApp = http.createServer((req, res) => {
  const p = req.url.split('?')[0]
  let f = resolve(distDir, `.${p === '/' ? '/index.html' : p}`)
  if (!existsSync(f)) f = resolve(distDir, 'index.html')
  res.writeHead(200, { 'content-type': MIME[f.slice(f.lastIndexOf('.'))] ?? 'application/octet-stream' })
  res.end(readFileSync(f))
})

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, deviceScaleFactor: 3, reducedMotion: 'reduce' })
    await page.goto(`http://127.0.0.1:${APP_PORT}/`, { waitUntil: 'domcontentloaded' })
    await page.evaluate(([port, themePref]) => {
      localStorage.setItem('chat-demo:providers', JSON.stringify([
        { id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${port}/v1`, kind: 'openai-compatible', builtIn: false, apiKey: 'sk-mock-e2e', createdAt: Date.now(),
          models: [{ id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true, contextLength: 65536, maxOutputTokens: 8192, inputModalities: ['text'], outputModalities: ['text'], streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null }],
          modelsFetchedAt: Date.now(), defaultModel: 'mock-1' },
      ]))
      localStorage.setItem('chat-demo:active-provider', 'p1')
      localStorage.setItem('chat-demo:locale', 'en')
      localStorage.setItem('chat-demo:theme-preference', themePref)
      localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
    }, [MOCK_PORT, theme])
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(2200)
    const box = page.locator('textarea').first()
    await box.fill('فكر خطوة خطوة ثم اجمع من 1 إلى 4')
    await box.press('Enter')
    await page.waitForSelector('[class*="shine"]', { timeout: 10000 })
    // 等一拍让扫光走到可见相位，再连拍 3 帧（间隔 600ms ≈ 20% 周期）
    await page.waitForTimeout(500)
    for (let i = 0; i < 3; i += 1) {
      const el = await page.locator('[class*="shine"]').first().boundingBox()
      if (!el) break
      await page.screenshot({
        path: resolve(OUT, `shine-${theme}-${i + 1}.png`),
        clip: { x: Math.max(0, el.x - 30), y: Math.max(0, el.y - 14), width: Math.min(520, el.width + 120), height: el.height + 28 },
      })
      await page.waitForTimeout(600)
    }
    await page.close()
  }
  await browser.close()
  mockApp.close()
  staticApp.close()
  console.log('close-ups →', OUT)
}

run().catch((e) => { console.error(e); process.exit(1) })
