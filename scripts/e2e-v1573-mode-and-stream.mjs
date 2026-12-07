/**
 * v1.57.3 E2E — the two user-reported roots, proven in a real browser:
 *
 *   Scenario A («بالرغم أني اخترت وضع الشات استخدم حركة الأجينت»):
 *     explicit Chat pick on a NEW conversation + an agent-sounding request
 *     ("Build me a modern, responsive landing page website") must stay a clean
 *     chat turn: the upstream receives a request WITHOUT tools (toolCount=0),
 *     the reply is the chat-path text, the pill still shows Chat, and no agent
 *     machinery (no "Task complete … write_file" answer) appears.
 *
 *   Scenario C («Stream hung … nothing actionable for 25s» screenshot):
 *     Work mode turn where the FIRST upstream request streams keep-alive pings
 *     for 28s with zero real events (MOCK_SLOW_FIRST). Under the old
 *     pre-first-event window (25s) this exact shape was cut with the event-stall
 *     card; now the turn must complete normally with NO "Stream hung" text ever
 *     appearing, and the agent loop (write_file → final answer) must finish.
 *
 * Run: node scripts/e2e-v1573-mode-and-stream.mjs
 */
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v1573-e2e'
mkdirSync(OUT, { recursive: true })

const APP_PORT = 8996
const APP = `http://127.0.0.1:${APP_PORT}/`
// hermetic runs: a unique mock port per run (orphaned listeners from crashed
// runs must never be able to answer for us)
const MOCK_PORT = 8790 + (process.pid % 200)
const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}/v1`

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

/** mock provider child process (fresh counters per scenario) */
let mockProcess = null
const startMock = (env = {}) =>
  new Promise((resolveStart) => {
    mockProcess = spawn(process.execPath, [resolve(root, 'scripts/mock-provider.mjs')], {
      env: { ...process.env, MOCK_PORT: String(MOCK_PORT), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    mockProcess.stdout.on('data', (d) => {
      if (String(d).includes('mock provider on')) resolveStart()
    })
    // fallthrough resolve (already-running port etc.)
    setTimeout(resolveStart, 2500)
  })
const stopMock = () =>
  new Promise((r) => {
    if (!mockProcess) return r()
    mockProcess.kill('SIGKILL')
    mockProcess = null
    setTimeout(r, 400)
  })

const requestLog = () => {
  try {
    return readFileSync('/tmp/mock-requests.jsonl', 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  } catch {
    return []
  }
}
const clearLog = () => {
  try {
    rmSync('/tmp/mock-requests.jsonl')
  } catch {}
}

await startMock()

const browser = await chromium.launch({ args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
await page.addInitScript(([providers, activeId]) => {
  localStorage.setItem('chat-demo:providers', providers)
  localStorage.setItem('chat-demo:active-provider', activeId)
}, [
  JSON.stringify([
    {
      id: 'mock-e2e-v1573',
      name: 'Mock E2E v1573',
      baseUrl: MOCK_BASE,
      kind: 'openai',
      builtIn: false,
      apiKey: 'mock-key',
      createdAt: Date.now(),
      modelsFetchedAt: Date.now(),
      defaultModel: 'mock-agent-x',
      models: [{ id: 'mock-agent-x', name: 'Mock Agent X', owned_by: 'mock', is_ready: true }],
    },
  ]),
  'mock-e2e-v1573',
])

await page.goto(APP, { waitUntil: 'networkidle' })
// welcome dialog
const started = page.getByRole('button', { name: 'Get started' })
if (await started.isVisible().catch(() => false)) {
  await started.click()
  await sleep(400)
}

const bodyText = () => page.evaluate(() => document.body.innerText)
const pillText = async () => {
  const pill = page.locator('button[aria-label="Chat mode"]').first()
  return (await pill.innerText()).replace(/\s+/g, ' ').trim()
}
const pickMode = async (optionText) => {
  await page.locator('button[aria-label="Chat mode"]').first().click()
  await sleep(350)
  await page.locator(`[role=option]:has-text("${optionText}")`).first().click()
  await sleep(350)
}
const sendPrompt = async (text) => {
  await page.locator('textarea').first().fill(text)
  await sleep(250)
  await page.keyboard.press('Enter')
}
/** toasts render a full-screen overlay that swallows clicks — wait it out */
const waitOverlaysGone = async () => {
  await page.keyboard.press('Escape').catch(() => {})
  for (let i = 0; i < 20; i += 1) {
    const overlay = page.locator('[class*="overlay"]')
    if ((await overlay.count()) === 0 || !(await overlay.first().isVisible().catch(() => false))) return
    await sleep(500)
  }
  await sleep(2500)
}

// ---------------- Scenario A — Chat pick is honored on an agent-sounding request ----------------
console.log('\n── A — explicit Chat pick + "Build me a website" stays chat ──')
await clearLog()
await pickMode('For everyday conversation')
ok('A pill shows Chat after explicit pick', (await pillText()).includes('Chat'), await pillText())
await sendPrompt('Build me a modern, responsive landing page website with clean design. MARKDOWN_SHOWCASE')
// chat path streams instantly; wait for the reply to land
let chatText = ''
for (let i = 0; i < 30; i += 1) {
  chatText = await bodyText()
  if (/Mock|Overview|Rendering/.test(chatText) && !/Streaming/i.test(chatText)) break
  await sleep(500)
}
await sleep(1500)
const logA = requestLog()
ok('A upstream received a tools-free request (chat pipeline)', logA.length > 0 && logA.every((e) => e.toolCount === 0), `entries=${logA.length} toolCounts=${logA.map((e) => e.toolCount).join(',')}`)
ok('A reply is the chat-path answer', /Overview|Mock|Rendering/.test(chatText), chatText.slice(0, 120).replace(/\s+/g, ' '))
ok('A no agent final-answer leak', !chatText.includes('Task complete. I built'))
ok('A pill still shows Chat after send', (await pillText()).includes('Chat'), await pillText())
ok('A no "Stream hung" card', !chatText.includes('Stream hung'))
await page.screenshot({ path: resolve(OUT, 'A-chat-stays-chat.png'), fullPage: true })

// ---------------- Scenario C — 28s of pings before first event (old cut, now completes) ----------------
console.log('\n── C — keep-alives flow 28s with zero events, agent turn completes ──')
await stopMock()
await startMock({ MOCK_SLOW_FIRST: '1', MOCK_SLOW_FIRST_MS: '28000' })
await clearLog()
await waitOverlaysGone()
await page.getByRole('button', { name: 'New chat' }).first().click()
await sleep(600)
await pickMode('For getting work done')
ok('C pill shows Work after explicit pick', (await pillText()).includes('Work'), await pillText())
const startedAt = Date.now()
await sendPrompt('Build me a modern, responsive landing page website with clean design.')
let workText = ''
let sawHungCard = false
let midWaitShot = false
for (let i = 0; i < 120; i += 1) {
  workText = await bodyText()
  if (workText.includes('Stream hung')) sawHungCard = true
  // ~30s in: the old code had already killed this turn with the event-stall card
  if (Date.now() - startedAt > 30_000 && !midWaitShot) {
    midWaitShot = true
    ok('C at 30s: no event-stall card (old code cut at 25s)', !workText.includes('Stream hung') && !workText.includes('event-stall'))
    await page.screenshot({ path: resolve(OUT, 'C-mid-wait-no-card.png'), fullPage: true })
  }
  if (workText.includes('Task complete. I built')) break
  await sleep(1000)
}
const elapsedC = Math.round((Date.now() - startedAt) / 1000)
const logC = requestLog()
ok('C agent loop ran (tools request reached upstream)', logC.some((e) => e.toolCount > 0), `toolCounts=${logC.map((e) => e.toolCount).join(',')}`)
ok(`C turn completed with the agent final answer (${elapsedC}s)`, workText.includes('Task complete. I built'), workText.slice(-160).replace(/\s+/g, ' '))
ok('C "Stream hung" card never appeared', !sawHungCard)
ok('C write_file deliverable evidence present', /landing\.html|delivery|Timeline|action/i.test(workText))
await page.screenshot({ path: resolve(OUT, 'C-slow-first-completed.png'), fullPage: true })

await browser.close()
await stopMock()
server.close()
console.log(`\n=== v1.57.3 mode+stream E2E: ${failures === 0 ? 'ALL PASS' : failures + ' FAILURES'} ===`)
console.log('artifacts:', OUT)
process.exit(failures === 0 ? 0 : 1)
