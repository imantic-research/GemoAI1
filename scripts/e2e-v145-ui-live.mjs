#!/usr/bin/env node
/**
 * Gemo v1.45.0 — LIVE UI + provider E2E (dist build + real MiMo key, zero mocks):
 *   E0  App boots from dist with zero main-frame errors (v1.45.0 markers in bundle)
 *   E1  Settings → General owns the Theme control (first item, 3 options)
 *       — user command «تبع Theme رجعها وين كانت في تبع general»
 *   E2  Session top bar has NO session title next to the model selector
 *       — user command «اسم جلسه خليها فقط تضهر في سايد بار»
 *   E3  Composer mirror paints URL/email as colored link tokens (zero-drift chips)
 *   E4  Sent bubble re-renders url/email as rich translucent chips
 *   E5  Image intent: «Creat photo cat 🐈» with NO image model configured →
 *       honest "needs an image model" notice — NEVER "I'm a text-only AI"
 *       (the exact user-reported bug, inverted into its correct behavior)
 *   E6  Direct MiMo API checks: /models + chat + streaming SSE with the live key
 * Run: npm run build && node scripts/e2e-v145-ui-live.mjs
 * Requires network access to https://token-plan-sgp.xiaomimimo.com
 */
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v145-live'
mkdirSync(OUT, { recursive: true })

const APP_PORT = 8996
const APP = `http://127.0.0.1:${APP_PORT}/`
const MIMO_BASE = 'https://token-plan-sgp.xiaomimimo.com/v1'
const MIMO_KEY = 'tp-sj8lku75s0zjurem7e669ral1ept25mltvsicebp4e79r7iu'
const MIMO_MODEL = 'mimo-v2.6-flash'

let failures = 0
const ok = (label, cond, detail = '') => {
  if (cond) {
    console.log(`PASS  ${label}${detail ? ` — ${detail}` : ''}`)
  } else {
    console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
    failures += 1
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
}

// ---------- E6a (direct, before browser): MiMo /models ----------
try {
  const res = await fetch(`${MIMO_BASE}/models`, { headers: { Authorization: `Bearer ${MIMO_KEY}` } })
  const data = await res.json().catch(() => ({}))
  const ids = Array.isArray(data?.data) ? data.data.map((m) => m.id) : []
  ok('E6 MiMo /models 200 with model list', res.status === 200 && ids.length > 0, `${res.status} · ${ids.length} models`)
} catch (error) {
  ok('E6 MiMo /models reachable', false, String(error).slice(0, 120))
}

// ---------- E6b: MiMo chat + streaming ----------
try {
  const res = await fetch(`${MIMO_BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${MIMO_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MIMO_MODEL,
      stream: true,
      messages: [{ role: 'user', content: 'Reply with exactly: GEMO145-OK' }],
    }),
  })
  ok('E6 MiMo streaming chat 200 + SSE', res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/event-stream'), `status=${res.status}`)
  const text = await res.text()
  const events = text.split('\n\n').filter((chunk) => chunk.includes('data:'))
  const joined = [...text.matchAll(/"content":"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join('')
  ok('E6 MiMo streaming events > 0 and content non-empty', events.length > 0 && joined.length > 0, `${events.length} SSE chunks · "${joined.slice(0, 40)}"`)
} catch (error) {
  ok('E6 MiMo streaming chat reachable', false, String(error).slice(0, 120))
}

// ---------- dist markers ----------
const distAssets = (() => {
  const files = []
  const walk = (dir) => {
    for (const entry of readDirSyncSafe(dir)) {
      const full = resolve(dir, entry)
      if (entry.endsWith('.js') || entry.endsWith('.css')) files.push(full)
      else if (!entry.includes('.')) walk(full)
    }
  }
  const readDirSyncSafe = (dir) => {
    try {
      return require('node:fs').readdirSync(dir)
    } catch {
      return []
    }
  }
  walk(distDir)
  return files
})()
const bundleAll = distAssets.map((f) => readFileSync(f, 'utf8')).join('\n')
ok('dist: v1.45.0 markers (ds-streaming-tail + regenerate + Something else + rich-chip)',
  bundleAll.includes('ds-streaming-tail') && bundleAll.includes('imageRegenerateAction') &&
  bundleAll.includes('interactiveSomethingElse') && bundleAll.includes('rich-chip'))

// ---------- static server ----------
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', APP)
  let filePath = resolve(distDir, decodeURIComponent(url.pathname).replace(/^\//, ''))
  if (!existsSync(filePath) || filePath === distDir) {
    filePath = resolve(distDir, 'index.html')
  }
  const ext = filePath.slice(filePath.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' })
  res.end(readFileSync(filePath))
})
await new Promise((r) => server.listen(APP_PORT, r))

const browser = await chromium.launch({ args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const mainFrameErrors = []
await page.addInitScript(() => {
  try {
    if (window.top === window) {
      window.__mainErrors = []
      window.addEventListener('error', (e) => window.__mainErrors.push(String(e.error ?? e.message)))
      window.addEventListener('unhandledrejection', (e) => window.__mainErrors.push(`rejection: ${String(e.reason)}`))
    }
  } catch {
    /* sandboxed preview frame */
  }
})
const readMainErrors = () => page.evaluate(() => window.__mainErrors ?? []).catch(() => [])
const assertNoMainErrors = async (label) => {
  const captured = await readMainErrors()
  const all = [...mainFrameErrors, ...captured.filter((e) => !/sandboxed/i.test(e))]
  ok(label, all.length === 0, all.slice(0, 2).join(' | '))
}
page.on('pageerror', (err) => {
  if (!/localStorage.*sandboxed|sandboxed.*localStorage/i.test(String(err))) {
    mainFrameErrors.push(String(err))
  }
})

await page.addInitScript(([providers, activeId]) => {
  localStorage.setItem('chat-demo:providers', providers)
  localStorage.setItem('chat-demo:active-provider', activeId)
}, [
  JSON.stringify([
    {
      id: 'mimo-live-e2e',
      name: 'MiMo Live E2E',
      baseUrl: MIMO_BASE,
      kind: 'openai',
      builtIn: false,
      apiKey: MIMO_KEY,
      createdAt: Date.now(),
      modelsFetchedAt: Date.now(),
      defaultModel: MIMO_MODEL,
      models: [
        {
          id: MIMO_MODEL, name: MIMO_MODEL, ownedBy: 'xiaomi', ready: true,
          contextLength: 262144, maxOutputTokens: 32768,
          inputModalities: [], outputModalities: [],
          streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null,
        },
      ],
    },
  ]),
  'mimo-live-e2e',
])

await page.goto(APP, { waitUntil: 'networkidle' })
await sleep(1200)

const welcome = page.locator('div[role="dialog"][aria-label="Welcome to Gemo"]')
if (await welcome.isVisible().catch(() => false)) {
  const start = welcome.locator('button.primary, button:has-text("Get started")').first()
  if (await start.isVisible().catch(() => false)) {
    await start.click()
  } else {
    await page.keyboard.press('Escape')
  }
  await sleep(400)
}
ok('E0: Welcome overlay dismissed', !(await welcome.isVisible().catch(() => false)))
await assertNoMainErrors('E0: app boots with zero page errors')

const send = async (text) => {
  const textarea = page.locator('textarea[data-chat-input]').first()
  for (let i = 0; i < 20 && !(await textarea.isVisible().catch(() => false)); i += 1) {
    await sleep(300)
  }
  await textarea.click()
  await textarea.fill(text)
  await textarea.press('Enter')
}

// v1.40.0 Auth Gate：发送前必须登录 —— E2E 用一次性 Firebase 邮箱账号真实登录
//（先 Sign in，账号不存在时切 Sign up 建号）。绝对不 mock —— 与线上行为一致。
const E2E_EMAIL = 'e2e-v145@gemo-test.dev'
const E2E_PASSWORD = 'Gemo-e2e-145!'
const ensureSignedInViaUI = async () => {
  const overlay = page.locator('[role="dialog"] input[type="email"]').first()
  for (let i = 0; i < 24 && !(await overlay.isVisible().catch(() => false)); i += 1) {
    await sleep(500)
  }
  if (!(await overlay.isVisible().catch(() => false))) {
    return true // 已登录 / 无闸
  }
  await page.locator('[role="dialog"] input[type="email"]').first().fill(E2E_EMAIL)
  await page.locator('[role="dialog"] input[type="password"]').first().fill(E2E_PASSWORD)
  await page.locator('[role="dialog"] button[type="submit"]').first().click()
  await sleep(2500)
  // 账号不存在 → 切 Sign up 再来一次
  if (await page.locator('[role="dialog"] [role="alert"]').first().isVisible().catch(() => false)) {
    await page.locator('button:has-text("Create account")').first().click()
    await sleep(700)
    await page.locator('[role="dialog"] input[type="email"]').first().fill(E2E_EMAIL)
    await page.locator('[role="dialog"] input[type="password"]').first().fill(E2E_PASSWORD)
    await page.locator('[role="dialog"] button[type="submit"]').first().click()
    await sleep(3000)
  }
  const stillOpen = await page.locator('[role="dialog"] input[type="email"]').first().isVisible().catch(() => false)
  ok('auth: signed in via throwaway Firebase email account', !stillOpen, stillOpen ? 'dialog still open' : '')
  return !stillOpen
}
const settleReply = async (maxMs, minStableMs = 6000) => {
  let lastText = ''
  let stableSince = 0
  const started = Date.now()
  while (Date.now() - started < maxMs) {
    await sleep(2500)
    const streaming = await page.evaluate(() => document.body.textContent?.includes('■') ?? false)
    const text = await page.evaluate(() => (document.querySelector('main') ?? document.body).textContent ?? '')
    if (!streaming && text === lastText) {
      if (!stableSince) stableSince = Date.now()
      if (Date.now() - stableSince >= minStableMs && text.trim().length > 0) {
        return text
      }
    } else {
      stableSince = 0
      lastText = text
    }
  }
  return lastText
}

// ---------- E1: Settings → General owns Theme ----------
// Ctrl+K → «Open settings: General»（CommandPalette 实测路径 —— 访客态无 Account 菜单）
await page.keyboard.press('Control+k')
await sleep(700)
const paletteCommand = page.locator('button:has-text("Open settings: General")').first()
if (!(await paletteCommand.isVisible().catch(() => false))) {
  await page.keyboard.type('general')
  await sleep(500)
}
await paletteCommand.click()
await sleep(900)
const themeRadioGroup = page.locator('[role="dialog"] [role="radiogroup"][aria-label*="Theme" i]').first()
const themeVisible = await themeRadioGroup.isVisible().catch(() => false)
ok('E1: Theme radiogroup visible in the dialog', themeVisible)
if (themeVisible) {
  const themeOptions = await themeRadioGroup.locator('[role="radio"]').count()
  ok('E1: Theme has 3 options (Light/Dark/System)', themeOptions === 3, `count=${themeOptions}`)
  // التحقق أنها في قسم General (التبويب الأول المحدد) وليس Appearance
  const activeTab = await page.locator('[role="tablist"] [role="tab"][aria-selected="true"]').first().textContent().catch(() => '')
  ok('E1: active settings tab is General', /general/i.test(activeTab ?? ''), (activeTab ?? '').trim())
}
await page.keyboard.press('Escape')
await sleep(500)
await assertNoMainErrors('E1: zero page errors after settings')

// ---------- E2: top bar has no session title ----------
const textarea = page.locator('textarea[data-chat-input]').first()
await send('hello from v1.45 e2e')
await sleep(1200)
// v1.40.0 Auth Gate：未登录的第一次发送会打开登录弹层 —— 真实登录后重发
await ensureSignedInViaUI()
if (!(await page.locator('[role="dialog"] input[type="email"]').first().isVisible().catch(() => false))) {
  await textarea.click()
  await textarea.fill('hello from v1.45 e2e')
  await textarea.press('Enter')
}
await sleep(1500)
const headerDiagnostics = await page.evaluate(() => {
  const hashed = (substr) => document.querySelectorAll(`[class*="${substr}"]`).length
  return {
    titleAfterSelector: hashed('titleAfterSelector'),
    header: hashed('_header'),
    selectorTrigger: document.querySelectorAll('[class*="ModelSelectorTop"], [class*="trigger"]').length,
  }
})
ok('E2: no titleAfterSelector element in the header', headerDiagnostics.titleAfterSelector === 0, JSON.stringify(headerDiagnostics))
await assertNoMainErrors('E2: zero page errors after first send')

// ---------- E3 + E4: composer link/email chips ----------
await textarea.click()
await textarea.fill('check https://example.com/page and mail me@gemo.app now')
await sleep(400)
const mirrorChips = await page.evaluate(() => ({
  linkTokens: document.querySelectorAll('[class*="linkToken"]').length,
  mirror: document.querySelectorAll('[class*="mirrorHighlight"]').length,
}))
ok('E3: composer mirror paints 2 colored link tokens (url + email)',
  mirrorChips.linkTokens >= 2 && mirrorChips.mirror >= 1, JSON.stringify(mirrorChips))
await page.screenshot({ path: resolve(OUT, 'composer-chips.png'), fullPage: false })
await textarea.press('Enter')
// v1.22.0 Queued Sends：回合还在流式时发送进入排队 —— 轮询等待气泡芯片出现（≤90s）
let bubbleChips = { richChips: 0, translucent: 0 }
for (let i = 0; i < 36; i += 1) {
  await sleep(2500)
  bubbleChips = await page.evaluate(() => ({
    richChips: document.querySelectorAll('.rich-chip').length,
    translucent: document.querySelectorAll('.rich-chip[data-translucent="true"]').length,
  }))
  if (bubbleChips.richChips >= 2) break
}
ok('E4: sent bubble renders url+email as rich translucent chips',
  bubbleChips.richChips >= 2 && bubbleChips.translucent >= 2, JSON.stringify(bubbleChips))
await page.screenshot({ path: resolve(OUT, 'sent-bubble-chips.png'), fullPage: true })

// ---------- E5: image intent — honest routing, never «text-only» ----------
const newChat = page.locator('button:has-text("New chat")').first()
if (await newChat.isVisible().catch(() => false)) {
  await newChat.click()
  await sleep(800)
}
await send('Creat photo cat 🐈')
const imageTurnText = await settleReply(150_000)
writeFileSync(resolve(OUT, 'image-turn-reply.txt'), imageTurnText)
const textOnlyRefusal = /text-only|can'?t (?:create|generate).*images|i cannot (?:create|generate) images/i.test(imageTurnText)
ok('E5: «Creat photo cat 🐈» NEVER gets a text-only refusal', !textOnlyRefusal,
  textOnlyRefusal ? 'refusal wording found' : 'routing path engaged')
const honestNotice = /image (?:generation )?model|image model|Image Model|image pipeline|Image route|توليد الصور|نموذج الصور|صور|إعدادات/i.test(imageTurnText)
ok('E5: reply explains the honest image-model path (any language — en or ar)',
  honestNotice, honestNotice ? 'honest notice present' : imageTurnText.slice(-160))
await page.screenshot({ path: resolve(OUT, 'image-turn.png'), fullPage: true })
await assertNoMainErrors('E5: zero page errors after image turn')

await browser.close()
server.close()

console.log(`\n=== Gemo v1.45.0 LIVE E2E: ${failures === 0 ? 'ALL PASS' : `${failures} FAIL`} ===`)
process.exit(failures === 0 ? 0 : 1)
