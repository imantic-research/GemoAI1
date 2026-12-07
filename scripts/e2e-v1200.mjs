#!/usr/bin/env node
/**
 * Gemo v1.20.0 E2E (Playwright · production dist + stateful mock provider):
 * Agent Execution Integrity — the user-reported production failure, replayed
 * end-to-end on the REAL app, plus the duplicate-tools regression.
 *
 * A  ACCEPTANCE SCENARIO (user spec): "Create a creative interactive HTML page"
 *    in Agent mode with a model that behaves exactly like the production
 *    failure: round 1 calls ONLY tool_list_available (discovery), round 2
 *    answers with plain text "I'll create the page..." and stops.
 *    Expected NEW behavior:
 *      A1 the run does NOT settle as done with 0 files — the engine injects a
 *         bounded corrective round (discovery is not execution);
 *      A2 the model then really calls write_file; the artifact is verified on
 *         disk (read-back) and the delivery card renders;
 *      A3 the completion line reports real evidence ("1 file(s) delivered");
 *      A4 the Stop pill disappears after the genuine settle (no Working-after-Done).
 * B  DUPLICATE-TOOLS REGRESSION ("400 tools contains duplicate names: tool_search"):
 *    the model calls tool_search in round 1 (noteToolUsage puts it in the used
 *    set) and again in round 2. Every request's tools array must keep unique
 *    names — request 2 must contain tool_search EXACTLY ONCE (the old code sent
 *    it twice there), the mock validates uniqueness on every request, and the
 *    run settles done without any 400-stripped tool declarations.
 * H  Zero page errors.
 *
 * Run: npm run build && node scripts/e2e-v1200.mjs
 */
import http from 'node:http'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v1200'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8971
const APP_PORT = 8970
const APP = `http://127.0.0.1:${APP_PORT}/`

let failures = 0
const ok = (cond, label) => {
  if (cond) { console.log(`PASS  ${label}`) } else { console.log(`FAIL  ${label}`); failures += 1 }
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }

const sendSSE = async (res, deltas, finishReason, initialDelay = 120) => {
  await sleep(initialDelay)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })
  res.write('data: [DONE]\n\n')
  res.end()
}

const sendJson = (res, body) => {
  res.writeHead(200, { 'content-type': 'application/json', ...CORS })
  res.end(JSON.stringify(body))
}

const toolCallDelta = (id, name, args) => ({
  tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
})

// ---------- deterministic artifacts ----------
const PAGE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sunset Interactive</title>
<style>
  body{margin:0;font-family:system-ui;background:linear-gradient(160deg,#ff9a56,#ff6b88 55%,#7a5cff);color:#fff;display:grid;place-items:center;min-height:100vh}
  .card{background:rgba(0,0,0,.35);padding:32px 40px;border-radius:20px;text-align:center;backdrop-filter:blur(6px)}
  button{margin-top:16px;padding:10px 22px;border:0;border-radius:999px;font-size:16px;cursor:pointer;background:#fff;color:#7a5cff}
  #count{font-size:64px;font-weight:800}
</style></head>
<body><div class="card"><h1>Sunset Counter</h1><div id="count">0</div>
<button id="tap">Tap me</button></div>
<script>
  let n=0;const c=document.getElementById('count');
  document.getElementById('tap').addEventListener('click',()=>{n+=1;c.textContent=n});
</script></body></html>
`

const A_FINAL = 'The interactive page is ready — delivered as sunset-index.html (gradient hero, working counter, responsive card). Use the Files panel to open or download it.'

// ---------- interception records ----------
const requests = [] // { toolNames, duplicates, userBlob, sawIntegrityFix, sawDiscoveryNote, toolBlob }
const pageErrors = []

const toolNamesOf = (parsed) => (parsed.tools ?? []).map((t) => t?.function?.name).filter(Boolean)
const userBlobOf = (parsed) => (parsed.messages ?? []).filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
const toolBlobOf = (parsed) => (parsed.messages ?? []).filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
/** unified result header format: "[tool:NAME status:success]" — the LAST tool message is authoritative */
const lastToolNameOf = (parsed) => {
  const toolMsgs = (parsed.messages ?? []).filter((m) => m.role === 'tool' && typeof m.content === 'string')
  const last = toolMsgs.at(-1)?.content ?? ''
  const match = last.match(/\[tool:([a-z_]+) status:/)
  return match ? match[1] : null
}
const isJudgeRequest = (parsed) => {
  const system = (parsed.messages ?? []).find((m) => m.role === 'system')
  return typeof system?.content === 'string' && system.content.includes('You are the Judge')
}
const sendJudgeVerdict = (res) => sendSSE(res, [
  { role: 'assistant', content: '' },
  { content: '{"verdict":"pass","score":88,"issues":[],"note":"evidence accepted"}' },
], 'stop', 60)

const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end() }
  if (req.method === 'GET' && req.url.startsWith('/__stats')) {
    return sendJson(res, { requests })
  }
  if (req.method === 'POST' && req.url?.startsWith('/v1/chat/completions')) {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch {}
      // Judge requests (quality gate, streaming): honest pass verdict — never recorded as a scenario request
      if (isJudgeRequest(parsed)) {
        return sendJudgeVerdict(res)
      }
      // non-stream helpers (titles etc.) — generic JSON
      if (parsed.stream !== true) {
        return sendJson(res, {
          id: 'mock-nonstream', object: 'chat.completion', created: 1700000000, model: 'mock-1',
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        })
      }
      const toolNames = toolNamesOf(parsed)
      const seen = new Set()
      const duplicates = []
      for (const name of toolNames) {
        if (seen.has(name)) duplicates.push(name)
        seen.add(name)
      }
      const userBlob = userBlobOf(parsed)
      const toolBlob = toolBlobOf(parsed)
      const record = {
        toolNames,
        duplicates,
        sawIntegrityFix: userBlob.includes('EXECUTION INTEGRITY'),
        sawDiscoveryNote: userBlob.includes('discovery is not execution'),
        toolBlob: toolBlob.slice(-400),
        hasToolResult: toolBlob.length > 0,
        lastToolName: lastToolNameOf(parsed),
        lastToolIsList: lastToolNameOf(parsed) === 'tool_list_available',
        lastToolIsSearch: lastToolNameOf(parsed) === 'tool_search',
        lastToolIsWrite: lastToolNameOf(parsed) === 'write_file',
        userQuestion: userBlob.slice(0, 200),
      }
      requests.push(record)

      // ---------- Scenario A: acceptance (agent mode, HTML page) ----------
      if (parsed.messages?.some((m) => typeof m.content === 'string' && m.content.includes('Create a creative interactive HTML page'))) {
        if (!record.hasToolResult) {
          // round 1: discovery ONLY (the production failure signature)
          return sendSSE(res, [{ role: 'assistant', content: '' }, toolCallDelta('call-a1', 'tool_list_available', {})], 'tool_calls')
        }
        if (record.lastToolName === 'tool_list_available' && !record.sawDiscoveryNote && !record.sawIntegrityFix) {
          // round 2: the trap — text-only answer, no tool call, no code fence
          return sendSSE(res, [
            { role: 'assistant', content: '' },
            { content: "I'll create the page now! The design: a warm sunset gradient hero, an interactive counter card, and responsive typography." },
          ], 'stop')
        }
        if (record.lastToolName === 'tool_list_available') {
          // corrective round worked → the model acts with the real file tool
          return sendSSE(res, [
            { role: 'assistant', content: '' },
            toolCallDelta('call-a2', 'write_file', { path: 'sunset-index.html', content: PAGE_HTML }),
          ], 'tool_calls')
        }
        // round 4: honest final answer after real delivery + verification
        return sendSSE(res, [{ role: 'assistant', content: '' }, { content: A_FINAL }], 'stop')
      }
      // ---------- Scenario B: duplicate tools regression (repeated tool_search) ----------
      if (parsed.messages?.some((m) => typeof m.content === 'string' && m.content.includes('TOOLSEARCHPROBE'))) {
        const searchRounds = requests.filter((r) => r.lastToolIsSearch).length
        if (!record.hasToolResult) {
          return sendSSE(res, [{ role: 'assistant', content: '' }, toolCallDelta('call-b1', 'tool_search', { query: 'html page' })], 'tool_calls')
        }
        if (record.lastToolName === 'tool_search' && searchRounds < 2) {
          return sendSSE(res, [{ role: 'assistant', content: '' }, toolCallDelta('call-b2', 'tool_search', { query: 'html page file write' })], 'tool_calls')
        }
        return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'The catalog is listed above; the work tools are active. I will act on the objective next.' }], 'stop')
      }
      // default safe answer
      return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'ok' }], 'stop')
    })
    return
  }
  res.writeHead(404, CORS)
  res.end('not found')
})

// ---------- static dist server ----------
const staticApp = http.createServer((req, res) => {
  const urlPath = (req.url ?? '/').split('?')[0]
  let filePath = resolve(distDir, '.' + (urlPath === '/' ? '/index.html' : urlPath))
  if (!filePath.startsWith(distDir)) filePath = resolve(distDir, 'index.html')
  if (!existsSync(filePath)) filePath = resolve(distDir, 'index.html')
  const ext = filePath.slice(filePath.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', ...CORS })
  res.end(require('node:fs').readFileSync(filePath))
})

const newPage = async (browser) => {
  const page = await browser.newPage({ viewport: { width: 1380, height: 940 } })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(msg.text())
  })
  return page
}

const seedProviders = async (page) => {
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate((port) => {
    const mockModels = [{
      id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true,
      contextLength: 65536, maxOutputTokens: 8192,
      inputModalities: ['text'], outputModalities: ['text'],
      streaming: true, pricing: { prompt: null, cachedPrompt: null, completion: null },
      rateLimitPerMinute: null,
    }]
    localStorage.setItem('chat-demo:providers', JSON.stringify([
      {
        id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${port}/v1`,
        kind: 'openai', builtIn: false, apiKey: 'sk-mock-e2e',
        createdAt: Date.now(), models: mockModels,
        modelsFetchedAt: Date.now(), defaultModel: 'mock-1',
      },
    ]))
    localStorage.setItem('chat-demo:active-provider', 'p1')
    localStorage.setItem('chat-demo:locale', 'en')
    localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  }, MOCK_PORT)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1800)
}

const agentTurn = async (page, question) => {
  // Agent mode ON before the first send. A restored previous session may already
  // be in agent mode (persisted per-session) — clicking would toggle it OFF, so
  // only click when the toggle is not pressed.
  const agentToggle = page.locator('button[aria-label="Agent"]').first()
  const pressed = await agentToggle.getAttribute('aria-pressed').catch(() => null)
  if (pressed !== 'true') {
    await agentToggle.click()
    await page.waitForTimeout(250)
  }
  const box = page.locator('textarea').first()
  await box.fill(question)
  await box.press('Enter')
}

const waitStopPillGone = async (page, timeoutMs = 45000) => {
  // settle signal: the final text is visible AND the stop pill disappeared
  await page.waitForTimeout(400)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const streaming = await page.locator('button[aria-label="Stop generating"]').isVisible().catch(() => false)
    if (!streaming) {
      return true
    }
    await sleep(400)
  }
  return false
}

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()

  // ============ A: ACCEPTANCE — "Create a creative interactive HTML page" ============
  {
    const page = await newPage(browser)
    await seedProviders(page)
    await agentTurn(page, 'Create a creative interactive HTML page')

    const deliveryVisible = await page.getByText('sunset-index.html', { exact: false }).first()
      .waitFor({ state: 'visible', timeout: 45000 }).then(() => true).catch(() => false)
    ok(deliveryVisible, 'A1 the requested artifact was really created and the delivery card renders (sunset-index.html)')

    const settled = await waitStopPillGone(page)
    ok(settled, 'A2 the run genuinely settled — Stop pill disappeared (no Working-after-Done)')

    const stats = await page.evaluate(async (port) => (await (await fetch(`http://127.0.0.1:${port}/__stats`)).json()), MOCK_PORT)
    const aReqs = stats.requests
    ok(aReqs.some((r) => r.sawDiscoveryNote || r.sawIntegrityFix), 'A3 the bounded corrective round was injected (discovery is not execution / execution integrity)')

    const writeRound = aReqs.find((r) => r.lastToolIsWrite)
    ok(Boolean(writeRound), 'A4 the model really called write_file after the correction (no fake delivery)')

    const dupAcross = aReqs.flatMap((r) => r.duplicates)
    ok(dupAcross.length === 0, `A5 every request carried unique tool names (duplicates seen by provider: ${JSON.stringify(dupAcross)})`)
    const listReq = aReqs.find((r) => r.lastToolIsList)
    const listCount = listReq ? listReq.toolNames.filter((n) => n === 'tool_list_available').length : -1
    ok(listCount === 1, `A6 the round after discovery declares tool_list_available EXACTLY ONCE (old code: twice → 400) — count=${listCount}`)

    const verifiedVisible = await page.getByText('verified on disk', { exact: false }).first().isVisible().catch(() => false)
    ok(verifiedVisible, 'A7 the artifact was verified on disk (read-back) and the verification line is honest')

    const completionHonest = await page.getByText('1 file(s) delivered', { exact: false }).first().isVisible().catch(() => false)
    ok(completionHonest, 'A8 the completion line reports real evidence (1 file(s) delivered)')

    await page.screenshot({ path: `${OUT}/a-acceptance.png`, fullPage: false })
    await page.close()
  }

  // ============ B: DUPLICATE-TOOLS REGRESSION — repeated tool_search ============
  {
    const page = await newPage(browser)
    await seedProviders(page)
    await agentTurn(page, 'TOOLSEARCHPROBE build me a page about rivers')

    const settled = await waitStopPillGone(page)
    ok(settled, 'B1 the repeated-discovery run settled cleanly (no 400 loop, no stripped tools)')

    const stats = await page.evaluate(async (port) => (await (await fetch(`http://127.0.0.1:${port}/__stats`)).json()), MOCK_PORT)
    const bReqs = stats.requests
    ok(bReqs.length >= 3, `B2 the run progressed across repeated tool_search rounds (${bReqs.length} requests)`)

    const afterFirstSearch = bReqs.find((r) => r.lastToolIsSearch)
    const searchCount = afterFirstSearch ? afterFirstSearch.toolNames.filter((n) => n === 'tool_search').length : -1
    ok(searchCount === 1, `B3 the request after the first tool_search declares tool_search EXACTLY ONCE (old code: twice → 400 "duplicate names") — count=${searchCount}`)

    const dupAcross = bReqs.flatMap((r) => r.duplicates)
    ok(dupAcross.length === 0, `B4 no duplicate tool name ever reached the provider (provider-side validator: ${JSON.stringify(dupAcross)})`)

    const toolDeclsStayed = bReqs.every((r) => r.toolNames.length > 0)
    ok(toolDeclsStayed, 'B5 tool declarations were never stripped mid-run (the duplicate-name 400 can no longer disable tools)')

    await page.screenshot({ path: `${OUT}/b-duplicate-regression.png`, fullPage: false })
    await page.close()
  }

  // ============ H: page health ============
  {
    const hardErrors = pageErrors.filter((e) => !/ResizeObserver loop/i.test(e))
    ok(hardErrors.length === 0, `H1 zero page errors across both scenarios (${hardErrors.length})${hardErrors.length ? ': ' + hardErrors[0].slice(0, 200) : ''}`)
  }

  if (process.env.E2E_DEBUG) {
    for (const [index, r] of requests.entries()) {
      console.log(`REQ${index}: tools=${r.toolNames.length} list=${r.lastToolIsList} search=${r.lastToolIsSearch} write=${r.lastToolIsWrite} fix=${r.sawIntegrityFix} note=${r.sawDiscoveryNote} dups=${JSON.stringify(r.duplicates)} toolBlobTail=${JSON.stringify(r.toolBlob.slice(-200))}`)
    }
  }
  await browser.close()
  console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

run().catch((error) => {
  console.error('E2E crashed:', error)
  process.exitCode = 1
  process.exit(1)
})
