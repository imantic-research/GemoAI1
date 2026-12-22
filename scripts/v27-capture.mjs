#!/usr/bin/env node
/**
 * v2.7 — capture + verify every change of this round:
 *  - welcome (dark + light) with the new sora mascot AND a display name set,
 *    so the flourish line renders precisely under the name,
 *  - a live chat exchange (mock SSE) to verify the composer bottom breathing
 *    gap (18px) and the full message flow,
 *  - a provider error turn (500) to verify the red integrated error card,
 *  - the polished effort menu (single-line copy, divider, no footer),
 *  - PWA: manifest served, sw registered with the shell precache, and the
 *    offline shell reload (network cut → cached shell still renders).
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
const OUT = '/tmp/render/v27'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8951
const APP_PORT = 8950
const APP = `http://127.0.0.1:${APP_PORT}/`
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'gpt-5-mini' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const sendSSE = async (res, deltas) => {
  await sleep(200)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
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
    ] }))
    return
  }
  if (req.method === 'POST' && req.url.includes('/chat/completions')) {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', async () => {
      if (body.includes('force an error')) {
        await sleep(150)
        // v2.7 — خطأ نهائي فوري (401) لرصد البطاقة الحمراء النهائية؛
        // الـ500 كان يفعّل سلسلة «Provider is busy» فتُلتقط الحالة الوسيطة.
        res.writeHead(401, { 'content-type': 'application/json', ...CORS })
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided — mock key rejected', type: 'invalid_request_error', code: 'invalid_api_key' } }))
        return
      }
      await sendSSE(res, [{ role: 'assistant', content: 'الرد جاهز من النموذج الوهمي — كل شيء يعمل. Here is a real answer line so the chat column has visible content and the composer sits in the live flow.' }])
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

const bootstrapSrc = ({ theme, thinking, mockPort }) => {
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    {
      id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      kind: 'openai-compatible', builtIn: false, apiKey: 'sk-mock-e2e', createdAt: Date.now(),
      models: [
        { id: 'gpt-5-mini', name: 'GPT-5 mini', ownedBy: 'mock', ready: true, contextLength: 400000, maxOutputTokens: 32768, inputModalities: ['text'], outputModalities: ['text'], streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null },
        { id: 'gpt-5', name: 'GPT-5', ownedBy: 'mock', ready: true, contextLength: 400000, maxOutputTokens: 32768, inputModalities: ['text'], outputModalities: ['text'], streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null },
      ],
      modelsFetchedAt: Date.now(), defaultModel: 'gpt-5-mini',
    },
  ]))
  localStorage.setItem('chat-demo:active-provider', 'p1')
  localStorage.setItem('chat-demo:locale', 'en')
  localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  localStorage.setItem('chat-demo:theme-preference', theme)
  localStorage.setItem('chat-demo:thinking', String(thinking))
  localStorage.setItem('chat-demo:display-name', 'Ahmed Al-Rashid')
  localStorage.setItem('chat-demo:model-efforts', JSON.stringify({ map: { 'p1::gpt-5-mini': 'high' } }))
}

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  const shot = (n) => page.screenshot({ path: resolve(OUT, n) })

  /* ---------- DARK: welcome with a display name ---------- */
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate(bootstrapSrc, { theme: 'dark', thinking: true, mockPort: MOCK_PORT })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2400)
  await shot('01-dark-welcome-name-flourish.png')

  /* ---------- polished effort menu (on the healthy session) ---------- */
  const effortChip = page.locator('button[aria-label^="Reasoning effort"]').first()
  const effortCount = await effortChip.count()
  console.log('effort chip count:', effortCount)
  if (effortCount > 0) {
    await effortChip.click()
    await page.waitForTimeout(700)
    await shot('04-dark-effort-menu.png')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(350)
  }

  /* ---------- live chat: send a message, mock replies ---------- */
  const box = page.locator('textarea[data-chat-input]').first()
  await box.fill('مرحبا، هذا اختبار المحادثة الحية')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1800)
  await shot('02-dark-live-chat-bottom.png')

  /* ---------- provider error → red integrated card ---------- */
  await box.fill('force an error please')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1600)
  await shot('03-dark-error-card.png')

  /* ---------- LIGHT (fresh route to the welcome screen) ---------- */
  await page.evaluate(() => {
    localStorage.setItem('chat-demo:theme-preference', 'light')
  })
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2400)
  await shot('05-light-welcome-name-flourish.png')

  const box2 = page.locator('textarea[data-chat-input]').first()
  await box2.fill('hello light theme test')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1800)
  await shot('06-light-live-chat-bottom.png')

  /* ---------- PWA checks ---------- */
  const manifestOk = await page.evaluate(async () => {
    const response = await fetch('/manifest.webmanifest', { cache: 'no-store' })
    const body = await response.json()
    return Boolean(body.icons.find((icon) => icon.purpose === 'maskable')) && body.id === '/'
  })
  const swState = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return { registered: false }
    const registration = await navigator.serviceWorker.getRegistration('/')
    const active = registration?.active ?? null
    const keys = await caches.keys()
    let shellEntries = 0
    if (keys.includes('gemo-shell-v1')) {
      const cache = await caches.open('gemo-shell-v1')
      shellEntries = (await cache.keys()).length
    }
    return { registered: Boolean(active), state: active?.state ?? 'none', caches: keys, shellEntries }
  })
  console.log('manifest ok (maskable icon + id):', manifestOk)
  console.log('service worker:', JSON.stringify(swState))

  /* ---------- offline shell: cut the network, reload ---------- */
  const context = page.context()
  await context.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1800)
  await shot('07-offline-shell.png')
  const offlineRendered = await page.evaluate(() => {
    const root = document.getElementById('root')
    return Boolean(root && root.childElementCount > 0)
  })
  const offlineUrl = page.url()
  await context.setOffline(false)
  console.log('offline shell rendered root content:', offlineRendered, 'at', offlineUrl)

  console.log(`pageErrors: ${pageErrors.length ? pageErrors.join(' | ') : 'none'}`)
  await browser.close()
  process.exit(0)
}

run().catch((e) => { console.error(e); process.exit(1) })
