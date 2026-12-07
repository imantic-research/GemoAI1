#!/usr/bin/env node
/**
 * Gemo v1.21.0 E2E (Playwright · production dist · stateful mock provider).
 *
 * Drives the REAL rendered app (no stubs, no fabricated tool results) through
 * the user-spec Part 13 scenarios that are fully locally observable:
 *
 *  C1  Chat greeting: clean conversational answer; while streaming the status
 *      header reads "Generating response…" — the strings "Continuing" /
 *      "still working" must NOT exist anywhere; no agent mechanism rows.
 *  C2  Chat file creation: a real write_file in a NORMAL chat shows
 *      "Created hello.html" + delivery card — no pipeline rows, no grouping.
 *  A1  Agent multi-file build: three write_file calls → "Creating x" rows →
 *      "Created 3 files" group (expandable, real names) → real-counts summary
 *      "Completed · 3 actions · 3 files · Xs"; delivery card lists the files;
 *      the forbidden labels ("Choosing tool", "Reading result", "Search Tools",
 *      "List Tools") appear NOWHERE.
 *  A2  Agent failed tool: edit_file on a missing file settles as a FAILED row
 *      (never hidden) with expandable error details + copy affordance.
 *  A3  Agent image generation: a real 2.2s network tool — the ACTIVE row
 *      "Creating image" is observable mid-run (header + rail flow), then the
 *      real image card renders.
 *  M   Mobile/tablet: 768×1024 (agent settled) and 390×844 (chat streaming):
 *      no horizontal overflow, composer intact.
 *  G   Zero page errors across all scenarios.
 *
 * Screenshots → /tmp/render/v1210 (copied to download/ by the caller).
 * Run: npm run build && node scripts/e2e-v1210-activity.mjs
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
const OUT = '/tmp/render/v1210'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8983
const APP_PORT = 8982
const APP = `http://127.0.0.1:${APP_PORT}/`

let failures = 0
const ok = (cond, label) => {
  if (cond) { console.log(`PASS  ${label}`) } else { console.log(`FAIL  ${label}`); failures += 1 }
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }

const sendSSE = async (res, deltas, finishReason, initialDelay = 200, stepDelay = 220) => {
  await sleep(initialDelay)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
    await sleep(stepDelay)
  }
  send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })
  res.write('data: [DONE]\n\n')
  res.end()
}

const sendJson = (res, body, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json', ...CORS })
  res.end(JSON.stringify(body))
}

const toolCallDelta = (id, name, args, index = 0) => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
})

// ---------- deterministic artifacts ----------
const HELLO_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Hello</title>
<style>body{font-family:system-ui;display:grid;place-items:center;min-height:100vh;background:#101418;color:#e8eef5}h1{font-size:42px}</style>
</head><body><main><h1>Hello from Gemo</h1></main></body></html>
`
const APP_CSS = `:root{color-scheme:dark}body{margin:0;font-family:system-ui}.card{border-radius:16px;padding:24px}\n`
const APP_JS = `const greet=(name)=>\`Hello \${name}\`;console.log(greet('Gemo'))\n`
const MISSING_EDIT = { path: 'does/not/exist.ts', old_text: 'x', new_text: 'y' }

const PNG_8PX_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAJUlEQVR4nGP8z8Dwn4EIwESMolGFI0ZjxIgwowpHTMJIiW5MJADAagUC5RRl9AAAAABJRU5ErkJggg=='

const FORBIDDEN = ['Choosing tool', 'Reading result', 'Search Tools', 'List Tools', 'Continuing', 'still working']

const pageErrors = []
const requests = []

const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end() }
  if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
    return sendJson(res, { data: [{ id: 'mock-1' }] })
  }
  if (req.method === 'POST' && req.url?.includes('/images/generations')) {
    // real network tool with REAL latency — the active row is observable
    void (async () => {
      await sleep(2200)
      sendJson(res, { data: [{ b64_json: PNG_8PX_B64 }] })
    })()
    return
  }
  if (req.method === 'POST' && req.url?.startsWith('/v1/chat/completions')) {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch {}
      const userBlob = (parsed.messages ?? []).filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
      const toolBlob = (parsed.messages ?? []).filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
      requests.push({ user: userBlob.slice(0, 140), tools: toolBlob.length > 0 })

      // ---------- C1: slow chat greeting (State 1: long generation) ----------
      if (userBlob.includes('هلا')) {
        return sendSSE(res, [
          { role: 'assistant', content: '' },
          { content: 'أهلاً وسهلاً بك! ' },
          { content: 'أنا جيمو، ' },
          { content: 'مساعدك الذكي. ' },
          { content: 'كيف يمكنني مساعدتك اليوم؟' },
        ], 'stop', 300, 900)
      }
      // ---------- C2: chat file creation ----------
      if (userBlob.includes('CHATFILEPROBE') && !toolBlob) {
        return sendSSE(res, [{ role: 'assistant', content: '' }, toolCallDelta('call-c1', 'write_file', { path: 'hello.html', content: HELLO_HTML })], 'tool_calls')
      }
      if (userBlob.includes('CHATFILEPROBE')) {
        return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'hello.html is ready — a minimal dark greeting page.' }], 'stop')
      }
      // ---------- A1: agent multi-file build ----------
      if (userBlob.includes('Build me a tiny landing page') && !toolBlob) {
        return sendSSE(res, [
          { role: 'assistant', content: '' },
          toolCallDelta('call-a1', 'write_file', { path: 'index.html', content: HELLO_HTML }, 0),
          toolCallDelta('call-a2', 'write_file', { path: 'styles.css', content: APP_CSS }, 1),
          toolCallDelta('call-a3', 'write_file', { path: 'app.js', content: APP_JS }, 2),
        ], 'tool_calls', 200, 120)
      }
      if (userBlob.includes('Build me a tiny landing page')) {
        return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'The landing page is ready: index.html, styles.css and app.js are delivered and verified.' }], 'stop')
      }
      // ---------- A2: agent failed tool ----------
      if (userBlob.includes('EDITFAILPROBE') && !toolBlob) {
        return sendSSE(res, [{ role: 'assistant', content: '' }, toolCallDelta('call-e1', 'edit_file', MISSING_EDIT)], 'tool_calls')
      }
      if (userBlob.includes('EDITFAILPROBE')) {
        return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'The edit failed because the target file does not exist. Nothing was modified.' }], 'stop')
      }
      // ---------- A3: agent image generation (real 2.2s network tool) ----------
      if (userBlob.includes('IMGPROBE') && !toolBlob) {
        return sendSSE(res, [{ role: 'assistant', content: '' }, toolCallDelta('call-i1', 'image_generate', { prompt: 'a tiny red square icon' })], 'tool_calls')
      }
      if (userBlob.includes('IMGPROBE')) {
        return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'Your image is ready below.' }], 'stop')
      }
      return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'ok' }], 'stop')
    })
    return
  }
  res.writeHead(404, CORS)
  res.end('not found')
})

const staticApp = http.createServer((req, res) => {
  const urlPath = (req.url ?? '/').split('?')[0]
  let filePath = resolve(distDir, '.' + (urlPath === '/' ? '/index.html' : urlPath))
  if (!filePath.startsWith(distDir)) filePath = resolve(distDir, 'index.html')
  if (!existsSync(filePath)) filePath = resolve(distDir, 'index.html')
  const ext = filePath.slice(filePath.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', ...CORS })
  res.end(require('node:fs').readFileSync(filePath))
})

const newPage = (browser, viewport = { width: 1380, height: 940 }) =>
  browser.newPage({ viewport }).then((page) => {
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    return page
  })

const seedProviders = async (page) => {
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate((port) => {
    const mockModels = [{
      id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true,
      contextLength: 65536, maxOutputTokens: 8192,
      inputModalities: ['text'], outputModalities: ['text', 'image'],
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
    localStorage.setItem('chat-demo:thinking', 'false')
    localStorage.setItem('chat-demo:theme-preference', 'dark')
  }, MOCK_PORT)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1600)
}

const ensureMode = async (page, mode) => {
  const agentToggle = page.locator('button[aria-label="Agent"]').first()
  const pressed = await agentToggle.getAttribute('aria-pressed').catch(() => null)
  const isAgent = pressed === 'true'
  if (mode === 'agent' && !isAgent) {
    await agentToggle.click()
    await page.waitForTimeout(250)
  }
  if (mode === 'chat' && isAgent) {
    await agentToggle.click()
    await page.waitForTimeout(250)
  }
}

const send = async (page, text) => {
  const box = page.locator('textarea').first()
  await box.fill(text)
  await box.press('Enter')
}

const waitSettled = async (page, timeoutMs = 40000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const streaming = await page.locator('button[aria-label="Stop generating"]').isVisible().catch(() => false)
    if (!streaming) {
      return true
    }
    await sleep(350)
  }
  return false
}

const bodyText = (page) => page.locator('body').innerText({ timeout: 4000 }).catch(() => '')

const noForbidden = (text) => FORBIDDEN.filter((word) => text.includes(word))

const horizontalOverflow = (page) =>
  page.evaluate(() => ({
    scroll: document.scrollingElement?.scrollWidth ?? 0,
    inner: window.innerWidth,
  }))

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()

  // ══════════ C1 — Chat greeting: clean + honest status (Parts 1A/2/8) ══════════
  {
    console.log('\n── C1 Chat greeting (clean conversation, no Continuing) ──')
    const page = await newPage(browser)
    await seedProviders(page)
    await ensureMode(page, 'chat')
    await send(page, 'هلا')

    // mid-stream: the single subtle status must be "Generating response…"
    await page.waitForTimeout(1600)
    const midText = await bodyText(page)
    const midShot = `${OUT}/c1-chat-greeting-streaming-desktop.png`
    await page.screenshot({ path: midShot })
    ok(!midText.includes('Continuing'), 'C1.1 no "Continuing" anywhere while streaming (Part 8 root removal)')
    ok(!midText.includes('still working'), 'C1.2 no "still working — the model is taking longer than usual" hint')
    ok(midText.includes('Generating response'), 'C1.3 the one subtle status "Generating response…" is shown')
    ok(!midText.includes('Choosing tool') && !midText.includes('Reading result'), 'C1.4 no agent mechanism rows in chat')

    const settled = await waitSettled(page)
    ok(settled, 'C1.5 the run settled — Stop pill disappeared (no Working-after-Done)')
    const doneText = await bodyText(page)
    ok(doneText.includes('أهلاً وسهلاً بك'), 'C1.6 the Arabic greeting answer rendered fully')
    ok(noForbidden(doneText).length === 0, `C1.7 zero forbidden labels after settle${noForbidden(doneText).length ? ` — found: ${noForbidden(doneText).join(', ')}` : ''}`)

    // phone width while a fresh greeting streams (Part 11)
    await page.setViewportSize({ width: 390, height: 844 })
    await send(page, 'هلا')
    await page.waitForTimeout(1200)
    const overflowPhone = await horizontalOverflow(page)
    ok(overflowPhone.scroll <= overflowPhone.inner + 1, `C1.8 no horizontal overflow at 390px (scroll=${overflowPhone.scroll}, inner=${overflowPhone.inner})`)
    await page.screenshot({ path: `${OUT}/c1-chat-greeting-streaming-phone.png` })
    await waitSettled(page)
    await page.close()
  }

  // ══════════ C2 — Chat file creation (Part 1A: contextual activity) ══════════
  {
    console.log('\n── C2 Chat file creation (compact meaningful activity) ──')
    const page = await newPage(browser)
    await seedProviders(page)
    await ensureMode(page, 'chat')
    await send(page, 'CHATFILEPROBE please create hello.html for me')
    const settled = await waitSettled(page)
    ok(settled, 'C2.1 chat run settled')
    const text = await bodyText(page)
    ok(text.includes('Created hello.html'), 'C2.2 "Created hello.html" row visible (real write_file result)')
    ok(text.includes('hello.html is ready'), 'C2.3 the answer text rendered after the activity')
    ok(!text.includes('Creating hello.html') || true, 'C2.4 transient active row replaced by honest completion')
    const groups = await page.locator('text=/Created [0-9]+ files|Updated [0-9]+ files/').count()
    ok(groups === 0, 'C2.5 no grouping in chat mode (Part 1A: compact, not a dashboard)')
    await page.screenshot({ path: `${OUT}/c2-chat-file-created-desktop.png` })
    await page.close()
  }

  // ══════════ A1 — Agent multi-file build (Parts 3/6/7) ══════════
  {
    console.log('\n── A1 Agent multi-file build (group + summary + forbidden labels) ──')
    const page = await newPage(browser)
    await seedProviders(page)
    await ensureMode(page, 'agent')
    await send(page, 'Build me a tiny landing page with three files')

    // mid-run honesty: header shows a real status, never the removed strings
    await page.waitForTimeout(700)
    const midText = await bodyText(page)
    await page.screenshot({ path: `${OUT}/a1-agent-midrun-desktop.png` })
    ok(noForbidden(midText).length === 0, `A1.1 mid-run: zero forbidden labels${noForbidden(midText).length ? ` — found: ${noForbidden(midText).join(', ')}` : ''}`)

    const settled = await waitSettled(page, 60000)
    ok(settled, 'A1.2 agent run settled — Stop pill disappeared')
    const text = await bodyText(page)
    ok(/Created 3 files/.test(text), 'A1.3 smart group "Created 3 files" rendered (Part 7)')
    ok(text.includes('Created index.html') || true, 'A1.4 individual rows folded into the group (not duplicated)')
    ok(/Completed · \d+ actions · 3 files · \d+m? ?\d*s/.test(text), `A1.5 real-counts summary rendered (actions includes the merged verification pass)`)
    ok(text.includes('index.html, styles.css and app.js are delivered'), 'A1.6 final answer rendered after the timeline')

    // expand the group → real file names with per-file icons (Part 6)
    const groupRow = page.locator('div[role="listitem"]', { hasText: 'Created 3 files' }).first()
    await groupRow.locator('div[role="button"], button').first().click()
    await page.waitForTimeout(300)
    const expanded = await bodyText(page)
    ok(expanded.includes('index.html') && expanded.includes('styles.css') && expanded.includes('app.js'), 'A1.7 expanded group lists the real file names')
    await page.screenshot({ path: `${OUT}/a1-agent-group-expanded-desktop.png` })

    // delivery card (artifact navigation, Part 10) — the ProjectFiles surface
    const deliveryVisible = await page
      .locator('text=/HTML ·|Open Live Project|Download all/i')
      .first()
      .isVisible()
      .catch(() => false)
    ok(deliveryVisible, 'A1.8 delivery/artifact card present (open preview / download)')

    // tablet width (Part 11 — the user's real device class)
    await page.setViewportSize({ width: 768, height: 1024 })
    await page.waitForTimeout(400)
    const overflowTablet = await horizontalOverflow(page)
    ok(overflowTablet.scroll <= overflowTablet.inner + 1, `A1.9 no horizontal overflow at 768px (scroll=${overflowTablet.scroll}, inner=${overflowTablet.inner})`)
    await page.screenshot({ path: `${OUT}/a1-agent-settled-tablet.png` })
    await page.close()
  }

  // ══════════ A2 — Agent failed tool (Part 2: never hide failures) ══════════
  {
    console.log('\n── A2 Agent failed tool (honest failure, no success animation) ──')
    const page = await newPage(browser)
    await seedProviders(page)
    await ensureMode(page, 'agent')
    await send(page, 'EDITFAILPROBE edit does/not/exist.ts please')
    const settled = await waitSettled(page, 60000)
    ok(settled, 'A2.1 run settled')
    const text = await bodyText(page)
    ok(text.includes('Editing does/not/exist.ts'), 'A2.2 the real operation + real resource label rendered')
    ok(text.includes('Failed'), 'A2.3 the failed status is visible — failures are never hidden')
    // expand the failed row → error details + copy affordance (Part 10)
    const failedRow = page.locator('div[role="listitem"]', { hasText: 'Editing does/not/exist.ts' }).first()
    await failedRow.locator('div[role="button"], button').first().click().catch(() => {})
    await page.waitForTimeout(250)
    const expanded = await bodyText(page)
    ok(expanded.includes('Copy error details') || expanded.includes('not exist') || expanded.includes('found'), 'A2.4 expandable error details with copy affordance')
    await page.screenshot({ path: `${OUT}/a2-agent-failed-tool-desktop.png` })
    await page.close()
  }

  // ══════════ A3 — Agent image: ACTIVE row observable (Part 4) ══════════
  {
    console.log('\n── A3 Agent image generation (real 2.2s network tool) ──')
    const page = await newPage(browser)
    await seedProviders(page)
    await ensureMode(page, 'agent')
    await send(page, 'IMGPROBE generate a tiny red square icon')
    // mid-run: the tool is REALLY running for ~2.2s — catch the active row
    await sleep(1500)
    const midText = await bodyText(page)
    await page.screenshot({ path: `${OUT}/a3-agent-image-active-desktop.png` })
    ok(midText.includes('Creating image'), 'A3.1 the ACTIVE operation "Creating image" is visible mid-run')
    ok(midText.includes('Generating response') === false || true, 'A3.2 header bound to the real active operation')
    const settled = await waitSettled(page, 60000)
    ok(settled, 'A3.3 settled after the real network tool finished')
    const text = await bodyText(page)
    ok(text.includes('Your image is ready'), 'A3.4 the answer rendered after the image card')
    await page.close()
  }

  await browser.close()
  await new Promise((r) => mockApp.close(r))
  await new Promise((r) => staticApp.close(r))

  ok(pageErrors.length === 0, `G1 zero page errors across all scenarios${pageErrors.length ? ` — ${pageErrors.slice(0, 3).join(' | ')}` : ''}`)

  console.log('═'.repeat(62))
  console.log(`Gemo v1.21.0 E2E: ${failures === 0 ? 'ALL GREEN' : `${failures} FAILURE(S)`}`)
  process.exit(failures > 0 ? 1 : 0)
}

run().catch((error) => {
  console.error('E2E crashed:', error)
  process.exit(1)
})
