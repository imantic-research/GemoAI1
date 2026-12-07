#!/usr/bin/env node
/**
 * v1.10.0 UI-audit screenshots + regression: the user-reported surfaces.
 * W1/W2 welcome rounded pill (light+dark) · S1/S2 Select dropdown open (dark+light,
 * the exact broken case from the user screenshot) · N1 notifications (task queue
 * gone) · P1 personalization (agent crew gone) · PC1 provider catalog browser ·
 * PC2 preset form (Claude) · R1 chat main light.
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
const OUT = '/tmp/render/v1100'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8981
const APP_PORT = 8980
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
      await sendSSE(res, [{ role: 'assistant', content: 'تم ✓' }], 0, 200)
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

const errors = []
const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(String(e)))
  const setTheme = async (theme) => {
    await page.evaluate((t) => localStorage.setItem('chat-demo:theme-preference', t), theme)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1500)
  }
  const seed = async () => {
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await page.evaluate((port) => {
      localStorage.setItem('chat-demo:providers', JSON.stringify([
        { id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${port}/v1`, kind: 'openai', builtIn: false, apiKey: 'sk-mock', createdAt: Date.now(), models: [{ id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true, contextLength: 65536, maxOutputTokens: 8192, inputModalities: ['text'], outputModalities: ['text'], streaming: true, pricing: { prompt: null, cachedPrompt: null, completion: null }, rateLimitPerMinute: null }], modelsFetchedAt: Date.now(), defaultModel: 'mock-1' },
      ]))
      localStorage.setItem('chat-demo:active-provider', 'p1')
      localStorage.setItem('chat-demo:locale', 'en')
      localStorage.setItem('chat-demo:theme-preference', 'dark')
      // alpha welcome visible on first load (no 'seen' flag)
    }, MOCK_PORT)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1800)
  }
  await seed()

  // W1: welcome card, dark — rounded Get started pill
  await page.waitForSelector('[aria-label="Welcome to Gemo"]', { timeout: 8000 })
  await page.waitForTimeout(900)
  await page.screenshot({ path: `${OUT}/W1-welcome-dark.png` })
  // W2: dismiss via keyboard+click, reopen in light theme through fresh profile? Simpler: light theme reload shows it again (no storage)
  await page.evaluate(() => localStorage.setItem('chat-demo:theme-preference', 'light'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1500)
  await page.waitForSelector('[aria-label="Welcome to Gemo"]', { timeout: 8000 })
  await page.waitForTimeout(900)
  await page.screenshot({ path: `${OUT}/W2-welcome-light.png` })
  // dismiss for the rest of the run
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  await page.evaluate(() => localStorage.setItem('chat-demo:alpha-welcome-1', 'seen'))

  // S1: Settings General (dark) with the voice Select dropdown OPEN — user's exact case
  await setTheme('dark')
  const openSettings = async () => {
    await page.getByRole('button', { name: 'Settings' }).first().click()
    await page.waitForTimeout(900)
  }
  await openSettings()
  const voiceTrigger = page.getByRole('button', { name: 'Read-aloud voice' }).first()
  await voiceTrigger.click()
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${OUT}/S1-settings-voice-open-dark.png` })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${OUT}/S1b-settings-general-dark.png` })

  // S2: same dropdown open in LIGHT theme
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  await setTheme('light')
  await openSettings()
  await page.getByRole('button', { name: 'Read-aloud voice' }).first().click()
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${OUT}/S2-settings-voice-open-light.png` })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)

  // N1: Notifications center (dark) — task queue must be gone
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  await setTheme('dark')
  await page.getByRole('button', { name: 'Notifications' }).first().click().catch(async () => {
    await page.locator('[class*="bell"], [aria-label*="otification"]').first().click()
  })
  await page.waitForTimeout(900)
  await page.screenshot({ path: `${OUT}/N1-notifications-dark.png` })
  const queueGone = await page.evaluate(() => !document.body.textContent.includes('Task queue'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)

  // P1: Personalization (dark) — agent crew must be gone
  await openSettings()
  await page.getByRole('tab', { name: 'Personalization' }).first().click()
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${OUT}/P1-personalization-dark.png` })
  const crewGone = await page.evaluate(() => !document.body.textContent.includes('Agent crew'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)

  // PC1: Provider Center → Add provider → catalog browser (dark)
  await openSettings()
  await page.getByRole('tab', { name: 'Providers' }).first().click()
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${OUT}/PC0-provider-center-dark.png` })
  await page.getByRole('button', { name: 'Add provider' }).first().click()
  await page.waitForTimeout(900)
  await page.screenshot({ path: `${OUT}/PC1-provider-catalog-dark.png` })
  // search filter demo
  await page.getByPlaceholder('Search providers or URLs…').fill('open')
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${OUT}/PC1b-catalog-search-open.png` })
  await page.getByPlaceholder('Search providers or URLs…').fill('')
  await page.waitForTimeout(400)
  // PC2: pick the Claude preset → form with preset banner + key link
  await page.locator('button', { hasText: 'Anthropic Claude' }).first().click()
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${OUT}/PC2-preset-claude-form.png` })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)

  // R1: chat main light (sanity)
  await setTheme('light')
  await page.screenshot({ path: `${OUT}/R1-chat-light.png` })
  // R2: chat main dark
  await setTheme('dark')
  await page.screenshot({ path: `${OUT}/R2-chat-dark.png` })

  await browser.close()
  mockApp.close()
  staticApp.close()
  console.log(`queue section gone: ${queueGone}`)
  console.log(`agent crew gone: ${crewGone}`)
  console.log(`page errors: ${errors.length}`)
  if (errors.length) console.log(errors.join('\n'))
  console.log(`screenshots → ${OUT}`)
}
run().catch((e) => { console.error(e); process.exit(1) })
