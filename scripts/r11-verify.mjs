#!/usr/bin/env node
/**
 * R11 — DOM-precise verification of the redesigned composer + captures.
 * Verifies geometry (chip next to +), the thinking/effort gate, icon sizes,
 * mascot theme pair, textarea dir, menu placement, then saves screenshots.
 */
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/r11'
const DL = '/home/z/my-project/download'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8941
const APP_PORT = 8940
const APP = `http://127.0.0.1:${APP_PORT}/`
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'gpt-5-mini' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const sendSSE = async (res, deltas) => {
  await sleep(200)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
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
      { id: 'mock-1', object: 'model', owned_by: 'mock' },
    ] }))
    return
  }
  if (req.method === 'POST' && req.url.includes('/chat/completions')) {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', async () => { await sendSSE(res, [{ role: 'assistant', content: 'تم — النظام يعمل.' }]) })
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

const bootstrapSrc = (args) => {
  const { theme, thinking, mockPort } = args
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
  localStorage.setItem('chat-demo:model-efforts', JSON.stringify({ 'p1::gpt-5-mini': 'high' }))
}

const results = []
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`)
}

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('pageerror', (e) => pageErrors.push(String(e)))

  /* ---------- DARK + thinking ON ---------- */
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate(bootstrapSrc, { theme: 'dark', thinking: true, mockPort: MOCK_PORT })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2400)

  // 1) localStorage thinking flag actually loaded
  const flag = await page.evaluate(() => localStorage.getItem('chat-demo:thinking'))
  check('localStorage thinking=true written', flag === 'true')

  // 2) geometry: model chip sits right after the + button in the same row
  const geo = await page.evaluate(() => {
    const row = document.querySelector('[class*="functionRow"]')
    const plus = row?.querySelector('button[class*="plusButton"]')
    const chip = row?.querySelector('button[class*="trigger"]') // ModelPicker trigger
    const effort = [...(row?.querySelectorAll('button') ?? [])].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('Reasoning effort'))
    const send = [...(row?.querySelectorAll('button') ?? [])].find((b) => (b.getAttribute('aria-label') ?? '').toLowerCase().startsWith('send'))
    const rect = (el) => el ? JSON.parse(JSON.stringify(el.getBoundingClientRect())) : null
    const size = (el) => el ? { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) } : null
    const base = (src) => (src.split('/').pop() ?? '').split('.')[0]
    return {
      hasRow: !!row, hasPlus: !!plus, hasChip: !!chip, chipLabel: chip?.textContent?.trim() ?? null,
      plus: rect(plus), chip: rect(chip), effort: rect(effort), send: size(send),
      chipTag: chip?.className ?? '', plusTag: plus?.className ?? '',
      textareaDir: document.querySelector('textarea[data-chat-input]')?.getAttribute('dir'),
    }
  })
  check('composer function row exists', geo.hasRow)
  check('+ button present', geo.hasPlus)
  check('model chip present next to +', geo.hasChip, `label="${geo.chipLabel}"`)
  if (geo.plus && geo.chip) {
    const sameRow = Math.abs(geo.plus.y - geo.chip.y) < 4
    const rightSide = geo.chip.x > geo.plus.x
    const adjacent = geo.chip.x - (geo.plus.x + geo.plus.width) < 16
    check('model chip sits beside + (same row, adjacent)', sameRow && rightSide && adjacent,
      `dx=${Math.round(geo.chip.x - (geo.plus.x + geo.plus.width))}px`)
  }
  check('effort chip visible with thinking ON', !!geo.effort)
  check('textarea dir=auto', geo.textareaDir === 'auto')

  // 2b) send button appears with content — 34px unified slot
  await page.locator('textarea[data-chat-input]').first().fill('hi')
  await page.waitForTimeout(350)
  const sendGeo = await page.evaluate(() => {
    const row = document.querySelector('[class*="functionRow"]')
    const send = [...(row?.querySelectorAll('button') ?? [])].find((b) => (b.getAttribute('aria-label') ?? '').toLowerCase().startsWith('send'))
    const arrow = send?.querySelector('svg')
    if (!send) return { w: null }
    return { w: Math.round(send.getBoundingClientRect().width), h: Math.round(send.getBoundingClientRect().height), icon: arrow ? Math.round(arrow.getBoundingClientRect().width) : null }
  })
  check('send button 34px with a 20px arrow', sendGeo.w === 34 && sendGeo.h === 34 && sendGeo.icon === 20, JSON.stringify(sendGeo))
  await page.locator('textarea[data-chat-input]').first().fill('')
  await page.waitForTimeout(250)

  // 3) mascot: two imgs, dark art visible in dark theme (hashed filenames — match by base name)
  const mascot = await page.evaluate(() => {
    const imgs = [...document.querySelectorAll('[data-slot="gemo-mascot"] img')]
    const visible = imgs.filter((i) => getComputedStyle(i).display !== 'none')
    const base = (src) => (src.split('/').pop() ?? '').split('.')[0]
    return { count: imgs.length, visibleSrc: visible.map((i) => base(i.src)), allSrc: imgs.map((i) => base(i.src)) }
  })
  check('mascot renders the theme pair (2 imgs)', mascot.count === 2, JSON.stringify(mascot.allSrc))
  check('dark theme shows the dark art', mascot.visibleSrc.includes('gemo-wizard-dark'))

  await page.screenshot({ path: resolve(OUT, '01-dark-welcome.png') })

  // 4) model menu: opens above composer, no textarea overlap, thinking row with brain svg
  const modelChip = page.getByRole('button', { name: /^Model/i }).first()
  await modelChip.click()
  await page.waitForTimeout(600)
  const menuInfo = await page.evaluate(() => {
    const menu = document.querySelector('[role="listbox"][aria-label="Model"]')
    const ta = document.querySelector('textarea[data-chat-input]')
    if (!menu || !ta) return { ok: false }
    const m = menu.getBoundingClientRect()
    const t = ta.getBoundingClientRect()
    const thinkingRow = [...menu.querySelectorAll('button')].find((b) => (b.getAttribute('aria-selected') !== null) && b.textContent.includes('Thinking'))
    const brainSvg = thinkingRow?.querySelector('svg') ?? null
    return {
      ok: true, above: m.bottom <= t.top + 2, overlapFree: m.bottom <= t.top + 2 || m.top >= t.bottom,
      rows: menu.querySelectorAll('button').length, hasThinkingRow: !!thinkingRow,
      hasBrainSvg: !!brainSvg, thinkingState: thinkingRow?.textContent?.match(/On|Off/)?.[0] ?? null,
      width: Math.round(m.width), radius: getComputedStyle(menu).borderRadius,
    }
  })
  check('model menu opens above the composer (no input overlap)', menuInfo.above)
  check('model menu lists 3 models + thinking row', menuInfo.rows === 4, `rows=${menuInfo.rows}`)
  check('thinking row present with the brain icon', menuInfo.hasThinkingRow && menuInfo.hasBrainSvg)
  check('thinking row reads state On', menuInfo.thinkingState === 'On', `state=${menuInfo.thinkingState}`)
  await page.screenshot({ path: resolve(OUT, '02-dark-model-menu-open.png') })

  // 5) effort popover opens above the right cluster
  const effortChip = page.getByRole('button', { name: /^Reasoning effort/i }).first()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(450)
  await effortChip.click()
  await page.waitForTimeout(600)
  const effortInfo = await page.evaluate(() => {
    const menu = document.querySelector('[role="listbox"][aria-label="Reasoning effort"]')
    if (!menu) return { ok: false }
    const m = menu.getBoundingClientRect()
    const ta = document.querySelector('textarea[data-chat-input]').getBoundingClientRect()
    return { ok: true, above: m.bottom <= ta.top + 2, rows: menu.querySelectorAll('button').length, selected: [...menu.querySelectorAll('[aria-selected="true"]')].map((b) => b.textContent.trim().split('\n')[0]) }
  })
  check('effort popover opens (Auto + 4 levels = 5 rows)', effortInfo.ok && effortInfo.rows === 5, `rows=${effortInfo.rows}`)
  check('effort popover sits above the composer', effortInfo.above)
  check('effort selection reflects the stored level (High)', effortInfo.selected?.some((s) => s.startsWith('High')), JSON.stringify(effortInfo.selected))
  await page.screenshot({ path: resolve(OUT, '04-dark-effort-open.png') })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(350)

  // 6) Arabic typing renders RTL
  await page.locator('textarea[data-chat-input]').first().fill('مرحباً، هذه كتابة عربية داخل الصندوق الجديد')
  await page.waitForTimeout(450)
  const rtl = await page.evaluate(() => {
    const ta = document.querySelector('textarea[data-chat-input]')
    return { dir: getComputedStyle(ta).direction, aligned: getComputedStyle(ta).textAlign }
  })
  check('Arabic text direction is RTL inside the composer', rtl.dir === 'rtl', JSON.stringify(rtl))
  await page.screenshot({ path: resolve(OUT, '03-dark-arabic-typed.png') })
  await page.locator('textarea[data-chat-input]').first().fill('')

  // 7) THE CONFLICT FIX: thinking OFF must hide the effort control entirely
  await modelChip.click()
  await page.waitForTimeout(500)
  await page.getByRole('option', { name: /Thinking/i }).first().click()
  await page.waitForTimeout(500)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  const effortAfterOff = await page.getByRole('button', { name: /^Reasoning effort/i }).count()
  check('effort control hidden when thinking is OFF (root conflict fix)', effortAfterOff === 0, `count=${effortAfterOff}`)
  await page.screenshot({ path: resolve(OUT, '05-dark-thinking-off-no-effort.png') })

  /* ---------- LIGHT ---------- */
  await page.evaluate(() => localStorage.setItem('chat-demo:thinking', 'true'))
  await page.evaluate(() => localStorage.setItem('chat-demo:theme-preference', 'light'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2400)
  const mascotLight = await page.evaluate(() => {
    const imgs = [...document.querySelectorAll('[data-slot="gemo-mascot"] img')]
    const visible = imgs.filter((i) => getComputedStyle(i).display !== 'none')
    const base = (src) => (src.split('/').pop() ?? '').split('.')[0]
    return { visibleSrc: visible.map((i) => base(i.src)), dark: !!document.body.hasAttribute('data-ds-dark-theme') }
  })
  check('light theme shows the light art', mascotLight.visibleSrc.includes('gemo-wizard-light'), JSON.stringify(mascotLight.visibleSrc))
  check('light theme drops the dark attribute', !mascotLight.dark)
  const effortLight = await page.getByRole('button', { name: /^Reasoning effort/i }).count()
  check('effort control back with thinking ON in light theme', effortLight === 1, `count=${effortLight}`)
  await page.screenshot({ path: resolve(OUT, '06-light-welcome.png') })

  const modelChip2 = page.getByRole('button', { name: /^Model/i }).first()
  await modelChip2.click()
  await page.waitForTimeout(600)
  await page.screenshot({ path: resolve(OUT, '07-light-model-menu-open.png') })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(350)
  const effortChip2 = page.getByRole('button', { name: /^Reasoning effort/i }).first()
  if ((await effortChip2.count()) > 0) {
    await effortChip2.click()
    await page.waitForTimeout(600)
    await page.screenshot({ path: resolve(OUT, '08-light-effort-open.png') })
    await page.keyboard.press('Escape')
  }

  check('no page errors', pageErrors.length === 0, pageErrors.join(' | ') || 'none')

  const failed = results.filter((r) => !r.pass)
  console.log(`\n=== ${results.length - failed.length}/${results.length} checks passed ===`)
  if (failed.length > 0) {
    console.log('FAILED:', failed.map((f) => f.name).join(' | '))
  }

  // copy the key screenshots into the user's download folder
  for (const f of ['01-dark-welcome.png', '02-dark-model-menu-open.png', '04-dark-effort-open.png', '03-dark-arabic-typed.png', '05-dark-thinking-off-no-effort.png', '06-light-welcome.png', '07-light-model-menu-open.png', '08-light-effort-open.png']) {
    const src = resolve(OUT, f)
    if (existsSync(src)) copyFileSync(src, resolve(DL, `r11-${f}`))
  }
  await browser.close()
  process.exit(failed.length > 0 ? 1 : 0)
}

run().catch((e) => { console.error(e); process.exit(1) })
