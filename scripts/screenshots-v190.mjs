#!/usr/bin/env node
/**
 * v1.9.0 UI-audit screenshots: Claude-style card (unanswered/answered, light+dark),
 * shine title closeup, My Gemo 3D page both themes, chat welcome — for visual QA.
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
const OUT = '/tmp/render/v190'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8971
const APP_PORT = 8970
const APP = `http://127.0.0.1:${APP_PORT}/`
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sendSSE = async (res, deltas, extraDelayPerDelta = 0, initialDelay = 300) => {
  await sleep(initialDelay)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    if (extraDelayPerDelta) await sleep(extraDelayPerDelta)
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  res.write('data: [DONE]\n\n')
  res.end()
}

const INTERACTIVE_CARD = `\`\`\`gemo-interactive
{
  "kind": "choice",
  "question": "أي أسلوب تفضّل لتنفيذ المهمة؟",
  "multi": false,
  "skippable": true,
  "allowCustom": true,
  "options": [
    { "id": "fast", "title": "سريع ومباشر", "description": "أقصر مسار للنتيجة مع أقل عدد من الخطوات", "recommended": true },
    { "id": "thorough", "title": "شامل ومفصّل", "description": "تحقق كامل من كل خطوة قبل التسليم النهائي" },
    { "id": "hybrid", "title": "هجين متوازن" }
  ]
}
\`\`\``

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
        await sendSSE(res, [{ role: 'assistant', content: 'Card QA' }], 0, 100)
        return
      }
      const lastUser = (parsed.messages ?? []).filter((m) => m.role === 'user').at(-1)?.content ?? ''
      const lastUserText = typeof lastUser === 'string' ? lastUser : JSON.stringify(lastUser)
      if (lastUserText.includes('اسألني')) {
        await sendSSE(res, [{ role: 'assistant', content: `اختر من فضلك:\n\n${INTERACTIVE_CARD}` }], 30, 250)
        return
      }
      if (lastUserText.includes('فكر')) {
        await sendSSE(res, [{ reasoning_content: 'تحليل سريع. ' }, { role: 'assistant', content: 'تم.' }], 260, 5200)
        return
      }
      await sendSSE(res, [{ role: 'assistant', content: 'تم.' }], 0, 200)
    })
    return
  }
  res.writeHead(404, CORS)
  res.end()
})
const staticApp = http.createServer((req, res) => {
  const urlPath = req.url.split('?')[0]
  let filePath = resolve(distDir, `.${urlPath === '/' ? '/index.html' : urlPath}`)
  if (!filePath.startsWith(distDir)) { res.writeHead(403); return res.end() }
  if (!existsSync(filePath)) { filePath = resolve(distDir, 'index.html') }
  const ext = filePath.slice(filePath.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' })
  res.end(readFileSync(filePath))
})

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  const seed = async () => {
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await page.evaluate((port) => {
      localStorage.setItem('chat-demo:providers', JSON.stringify([
        { id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${port}/v1`, kind: 'openai-compatible', builtIn: false, apiKey: 'sk-mock', createdAt: Date.now(), models: [{ id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true, contextLength: 65536, maxOutputTokens: 8192, inputModalities: ['text'], outputModalities: ['text'], streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null }], modelsFetchedAt: Date.now(), defaultModel: 'mock-1' },
      ]))
      localStorage.setItem('chat-demo:active-provider', 'p1')
      localStorage.setItem('chat-demo:locale', 'en')
      localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
      localStorage.removeItem('chat-demo:theme-preference')
    }, MOCK_PORT)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1800)
  }
  await seed()

  // C1: unanswered Claude-style card, light theme (closeup)
  const box = page.locator('textarea').first()
  await box.fill('اسألني عن الأسلوب')
  await box.press('Enter')
  await page.waitForSelector('[data-testid="interactive-choice"]', { timeout: 20000 })
  await page.waitForTimeout(900)
  // select option 2 via keyboard for the selected-state view
  await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur())
  await page.keyboard.press('2')
  await page.waitForTimeout(400)
  let cardBox = await page.locator('[data-testid="interactive-choice"]').boundingBox()
  if (cardBox) {
    await page.screenshot({ path: `${OUT}/C1-card-unanswered-light.png`, clip: { x: Math.max(0, cardBox.x - 40), y: Math.max(0, cardBox.y - 30), width: Math.min(900, cardBox.width + 80), height: cardBox.height + 60 } })
  }

  // C2: same card, dark theme
  await page.evaluate(() => localStorage.setItem('chat-demo:theme-preference', 'dark'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1800)
  const item = page.locator('[class*="list"] [class*="item"]').first()
  await item.click({ timeout: 8000 }).catch(() => { })
  await page.waitForSelector('[data-testid="interactive-choice"]', { timeout: 15000 })
  await page.waitForTimeout(800)
  await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur())
  await page.keyboard.press('1')
  await page.waitForTimeout(400)
  cardBox = await page.locator('[data-testid="interactive-choice"]').boundingBox()
  if (cardBox) {
    await page.screenshot({ path: `${OUT}/C2-card-unanswered-dark.png`, clip: { x: Math.max(0, cardBox.x - 40), y: Math.max(0, cardBox.y - 30), width: Math.min(900, cardBox.width + 80), height: cardBox.height + 60 } })
  }

  // C3: shine title closeup, dark (agent skeleton window ~5s)
  await page.getByRole('button', { name: 'New chat' }).first().click().catch(() => { })
  await page.waitForTimeout(400)
  const box2 = page.locator('textarea').first()
  await box2.fill('فكر خطوة خطوة')
  await box2.press('Enter')
  await page.waitForSelector('[class*="shine"]', { timeout: 12000 })
  await page.waitForTimeout(700)
  const shineBox = await page.locator('[class*="shine"]').first().boundingBox()
  if (shineBox) {
    await page.screenshot({ path: `${OUT}/C3-shine-title-dark.png`, clip: { x: Math.max(0, shineBox.x - 30), y: Math.max(0, shineBox.y - 22), width: Math.min(620, shineBox.width + 220), height: shineBox.height + 44 } })
    await page.waitForTimeout(900)
    await page.screenshot({ path: `${OUT}/C3b-shine-title-dark-t2.png`, clip: { x: Math.max(0, shineBox.x - 30), y: Math.max(0, shineBox.y - 22), width: Math.min(620, shineBox.width + 220), height: shineBox.height + 44 } })
  }

  // C4/C5: My Gemo both themes
  await page.getByRole('button', { name: 'My Gemo' }).first().click()
  await page.waitForSelector('[class*="heroCard"]', { timeout: 10000 })
  await page.waitForTimeout(900)
  await page.screenshot({ path: `${OUT}/C4-my-gemo-dark.png` })
  await page.evaluate(() => localStorage.setItem('chat-demo:theme-preference', 'light'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1800)
  await page.getByRole('button', { name: 'My Gemo' }).first().click()
  await page.waitForSelector('[class*="heroCard"]', { timeout: 10000 })
  await page.waitForTimeout(900)
  await page.screenshot({ path: `${OUT}/C5-my-gemo-light.png` })

  await browser.close()
  mockApp.close()
  staticApp.close()
  console.log(`screenshots → ${OUT}`)
}
run().catch((e) => { console.error(e); process.exit(1) })
