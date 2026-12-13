#!/usr/bin/env node
/**
 * R11 — capture the redesigned composer from every requested angle:
 *  - welcome (dark + light) with the new wizard mascot,
 *  - model picker chip next to «+» with its menu open (models + thinking row),
 *  - effort popover (visible only with thinking on, gpt-5 class model),
 *  - Arabic typed text (dir=auto) in the composer.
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
const OUT = '/tmp/render/r11'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8941
const APP_PORT = 8940
const APP = `http://127.0.0.1:${APP_PORT}/`
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'gpt-5-mini' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const sendSSE = async (res, deltas, usage) => {
  await sleep(250)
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

const pageErrors = []
const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end() }
  if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
    res.writeHead(200, { 'content-type': 'application/json', ...CORS })
    res.end(JSON.stringify({ object: 'list', data: [
      { id: 'gpt-5-mini', object: 'model', owned_by: 'mock' },
      { id: 'gpt-5', object: 'model', owned_by: 'mock' },
      { id: 'mock-1', object: 'model', owned_by: 'mock' },
    ] }))
    return
  }
  if (req.method === 'POST' && req.url.includes('/chat/completions')) {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', async () => {
      await sendSSE(res, [{ role: 'assistant', content: 'الرد جاهز من النموذج الوهمي — كل شيء يعمل.' }])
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

const bootstrapSrc = (theme, thinking, mockPort) => {
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    {
      id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      kind: 'openai-compatible', builtIn: false, apiKey: 'sk-mock-e2e', createdAt: Date.now(),
      models: [
        { id: 'gpt-5-mini', name: 'GPT-5 mini', ownedBy: 'mock', ready: true, contextLength: 400000, maxOutputTokens: 32768, inputModalities: ['text'], outputModalities: ['text'], streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null },
        { id: 'gpt-5', name: 'GPT-5', ownedBy: 'mock', ready: true, contextLength: 400000, maxOutputTokens: 32768, inputModalities: ['text'], outputModalities: ['text'], streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null },
        { id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true, contextLength: 65536, maxOutputTokens: 8192, inputModalities: ['text'], outputModalities: ['text'], streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null },
      ],
      modelsFetchedAt: Date.now(), defaultModel: 'gpt-5-mini',
    },
  ]))
  localStorage.setItem('chat-demo:active-provider', 'p1')
  localStorage.setItem('chat-demo:locale', 'en')
  localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  localStorage.setItem('chat-demo:theme-preference', theme)
  localStorage.setItem('chat-demo:thinking', String(thinking))
  localStorage.setItem('chat-demo:model-efforts', JSON.stringify({ map: { 'p1::gpt-5-mini': 'high' } }))
}

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('pageerror', (e) => pageErrors.push(String(e)))

  const shot = (n) => page.screenshot({ path: resolve(OUT, n) })

  /* ---------- DARK ---------- */
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate(bootstrapSrc, { theme: 'dark', thinking: true, mockPort: MOCK_PORT })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2200)
  await shot('01-dark-welcome.png')

  // model picker menu open
  const modelChip = page.getByRole('button', { name: /^Model/i }).first()
  await modelChip.click()
  await page.waitForTimeout(650)
  await shot('02-dark-model-menu-open.png')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)

  // Arabic typing in the composer (dir=auto)
  const box = page.locator('textarea[data-chat-input]').first()
  await box.fill('مرحباً، هذا اختبار الكتابة العربية داخل الصندوق الجديد')
  await page.waitForTimeout(500)
  await shot('03-dark-arabic-typed.png')

  // effort popover open (thinking=true + gpt-5-mini → visible)
  const effortChip = page.getByRole('button', { name: /^Reasoning effort/i }).first()
  const effortVisible = await effortChip.count()
  console.log(`effort chip count (thinking on): ${effortVisible}`)
  if (effortVisible > 0) {
    await effortChip.click()
    await page.waitForTimeout(650)
    await shot('04-dark-effort-open.png')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(350)
  }
  await box.fill('')

  // thinking off → effort control must disappear (the conflict fix)
  await modelChip.click()
  await page.waitForTimeout(500)
  const thinkingRow = page.getByRole('option', { name: /Thinking/i }).first()
  await thinkingRow.click()
  await page.waitForTimeout(500)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  const effortGone = await page.getByRole('button', { name: /^Reasoning effort/i }).count()
  console.log(`effort chip count (thinking OFF, must be 0): ${effortGone}`)
  await shot('05-dark-thinking-off-no-effort.png')

  // turn thinking back on for light theme
  await modelChip.click().catch(() => {})
  await page.waitForTimeout(450)
  await page.getByRole('option', { name: /Thinking/i }).first().click().catch(() => {})
  await page.waitForTimeout(400)
  await page.keyboard.press('Escape').catch(() => {})

  /* ---------- LIGHT ---------- */
  await page.evaluate(() => {
    localStorage.setItem('chat-demo:theme-preference', 'light')
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2200)
  await shot('06-light-welcome.png')

  const modelChip2 = page.getByRole('button', { name: /^Model/i }).first()
  await modelChip2.click()
  await page.waitForTimeout(650)
  await shot('07-light-model-menu-open.png')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(350)

  const effortChip2 = page.getByRole('button', { name: /^Reasoning effort/i }).first()
  if ((await effortChip2.count()) > 0) {
    await effortChip2.click()
    await page.waitForTimeout(650)
    await shot('08-light-effort-open.png')
    await page.keyboard.press('Escape')
  }

  console.log(`pageErrors: ${pageErrors.length ? pageErrors.join(' | ') : 'none'}`)
  await browser.close()
  process.exit(0)
}

run().catch((e) => { console.error(e); process.exit(1) })
