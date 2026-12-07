#!/usr/bin/env node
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

const MOCK_PORT = 8941
const APP_PORT = 8940
const APP = `http://127.0.0.1:${APP_PORT}/`

let failures = 0
const ok = (cond, label) => {
  if (cond) {
    console.log(`PASS  ${label}`)
  } else {
    console.log(`FAIL  ${label}`)
    failures += 1
  }
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }

const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const sendSSE = async (res, deltas, usage, extraDelayPerDelta = 0, initialDelay = 300) => {
  await sleep(initialDelay)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    if (extraDelayPerDelta) {
      await sleep(extraDelayPerDelta)
    }
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  res.write('data: [DONE]\n\n')
  res.end()
}

const toolCall = (id, name, args, index = 0) => ({
  tool_calls: [{ index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
})

const INTERACTIVE_CARD = `\`\`\`gemo-interactive
{
  "kind": "choice",
  "question": "أي أسلوب تفضّل للتنفيذ؟",
  "multi": false,
  "skippable": true,
  "allowCustom": true,
  "options": [
    { "id": "fast", "title": "سريع ومباشر", "description": "أقصر مسار للنتيجة", "recommended": true },
    { "id": "thorough", "title": "شامل ومفصّل", "description": "تحقق كامل قبل التسليم" },
    { "id": "hybrid", "title": "هجين متوازن" }
  ]
}
\`\`\``

let requestCount = 0
// A2 helpers: chat stream that never finishes until released
let holdChatStream = true
let holdChatResolve = null

const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
    res.writeHead(200, { 'content-type': 'application/json', ...CORS })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-1', object: 'model', owned_by: 'mock' }] }))
    return
  }
  if (req.method === 'POST' && req.url.includes('/chat/completions')) {
    requestCount += 1
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { }
      if (parsed.stream === false) {
        const blob = JSON.stringify(parsed.messages ?? [])
        const title = blob.includes('احسب فيبوناتشي')
          ? 'Title-Agent'
          : blob.includes('جملة طويلة')
            ? 'Title-Chat'
            : 'Status probe'
        await sendSSE(res, [{ role: 'assistant', content: title }], undefined, 0, 100)
        return
      }
      const lastUser = (parsed.messages ?? []).filter((m) => m.role === 'user').at(-1)?.content ?? ''
      const lastUserText = typeof lastUser === 'string' ? lastUser : JSON.stringify(lastUser)
      const tail = (parsed.messages ?? []).at(-1)
      if (tail?.role === 'assistant' && typeof tail.content === 'string' && tail.content.includes('الجزء الأول')) {
        await sendSSE(res, [{ role: 'assistant', content: ' والجزء الثاني اكتمل بعد العودة.' }], undefined, 40, 250)
        return
      }
      if (lastUserText.includes('Task resumed from the last checkpoint')) {
        await sendSSE(res, [{ role: 'assistant', content: 'اكتملت المهمة بعد الاستئناف: النتيجة 144.' }], undefined, 30, 200)
        return
      }
      if (lastUserText.includes('اسألني عن الأسلوب')) {
        await sendSSE(res, [{ role: 'assistant', content: `قبل أن أبدأ، اختر:\n\n${INTERACTIVE_CARD}` }], undefined, 30, 250)
        return
      }
      if (lastUserText.includes('جملة طويلة')) {
        if (holdChatStream) {
          res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
          const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
          const id = `chatcmpl-${Date.now()}`
          send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: { role: 'assistant', content: 'الجزء الأول' }, finish_reason: null }] })
          await new Promise((resolve) => { holdChatResolve = resolve })
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        await sendSSE(res, [{ role: 'assistant', content: 'الجزء الأول والجزء الثاني اكتمل بعد العودة.' }], undefined, 30, 200)
        return
      }
      if ((parsed.messages ?? []).some((m) => m.role === 'tool')) {
        await sendSSE(res, [{ role: 'assistant', content: 'اكتملت المهمة بعد الاستئناف: النتيجة 144.' }], undefined, 20, 8000)
        return
      }
      if (lastUserText.includes('احسب فيبوناتشي')) {
        await sendSSE(res, [{ role: 'assistant', content: null, ...toolCall('call_run_1', 'run_js', { code: 'console.log([0,1,1,2,3,5,8,13,21,34,55,89,144].at(-1))' }) }], undefined, 0, 600)
        return
      }
      const deltas = [
        { reasoning_content: 'أحلل السؤال أولاً. ' },
        { reasoning_content: 'أتحقق من المعطيات. ' },
        { role: 'assistant', content: 'الجواب النهائي جاهز.' },
      ]
      await sendSSE(res, deltas, { prompt_tokens: 64, completion_tokens: 80, total_tokens: 144 }, 220, 8000)
    })
    return
  }
  res.writeHead(404, { 'content-type': 'application/json', ...CORS })
  res.end(JSON.stringify({ error: { message: 'not found' } }))
})

const staticApp = http.createServer((req, res) => {
  const urlPath = req.url.split('?')[0]
  let filePath = resolve(distDir, `.${urlPath === '/' ? '/index.html' : urlPath}`)
  if (!filePath.startsWith(distDir)) {
    res.writeHead(403)
    return res.end()
  }
  if (!existsSync(filePath)) {
    filePath = resolve(distDir, 'index.html')
  }
  const ext = filePath.slice(filePath.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' })
  res.end(readFileSync(filePath))
})

const pageErrors = []
const consoleErrors = []

let sharedContext = null
const newPage = async (browser) => {
  if (!sharedContext) {
    sharedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  }
  const page = await sharedContext.newPage()
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text())
    }
  })
  return page
}

const seedProvider = async (page) => {
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate((port) => {
    localStorage.setItem('chat-demo:providers', JSON.stringify([
      {
        id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${port}/v1`,
        kind: 'openai-compatible', builtIn: false, apiKey: 'sk-mock-e2e',
        createdAt: Date.now(),
        models: [{
          id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true,
          contextLength: 65536, maxOutputTokens: 8192,
          inputModalities: ['text'], outputModalities: ['text'],
          streaming: true, pricing: { input: 0, output: 0, currency: 'USD' },
          rateLimitPerMinute: null,
        }],
        modelsFetchedAt: Date.now(), defaultModel: 'mock-1',
      },
    ]))
    localStorage.setItem('chat-demo:active-provider', 'p1')
    localStorage.setItem('chat-demo:locale', 'en')
    localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  }, MOCK_PORT)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2000)
}

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()

  {
    const page = await newPage(browser)
    await seedProvider(page)
    const box = page.locator('textarea').first()
    await box.fill('فكر خطوة خطوة ثم اجمع من 1 إلى 4')
    await box.press('Enter')

    await page.waitForSelector('[class*="shine"]', { timeout: 12000 })
    const probe1 = await page.evaluate(() => {
      const el = document.querySelector('[class*="shine"]')
      if (!el) {
        return null
      }
      const width = el.getBoundingClientRect().width
      const travel = el.style.getPropertyValue('--shine-travel')
      const anim = el.getAnimations().find((a) => /shine/.test(String(a.animationName)))
      const keyframes = anim && anim.effect && anim.effect.getKeyframes
        ? anim.effect.getKeyframes().map((k) => Math.round((k.offset ?? 0) * 100) / 100)
        : null
      return { width, travel, playState: anim?.playState, keyframes, animCount: el.getAnimations().length }
    })
    ok(probe1 && Number.parseFloat(probe1.travel) > 60, `S1 travel is width-adaptive (width=${probe1?.width?.toFixed(0)}px, travel=${probe1?.travel})`)
    ok(probe1 && Array.isArray(probe1.keyframes) && probe1.keyframes.length === 2 && probe1.keyframes[0] === 0 && probe1.keyframes[1] === 1,
      `S2 keyframes have NO 60% hold (offsets=${JSON.stringify(probe1?.keyframes)}) — the stop is removed`)
    ok(probe1?.playState === 'running', 'S2b shine animation running')

    const continuity = await page.evaluate(async () => {
      const samples = []
      for (let i = 0; i < 12; i += 1) {
        const el = document.querySelector('[class*="shine"]')
        if (!el) {
          return samples
        }
        const anim = el.getAnimations().find((a) => /shine/.test(String(a.animationName)))
        samples.push(anim ? { state: anim.playState, t: anim.currentTime } : null)
        await new Promise((r) => setTimeout(r, 300))
      }
      return samples
    })
    const allRunning = continuity.length === 12 && continuity.every((s) => s && s.state === 'running')
    const timesAdvance = continuity.length === 12 && continuity.every((s, i) => i === 0 || (s && continuity[i - 1] && s.t !== continuity[i - 1].t))
    ok(allRunning, 'S3 sweep stays RUNNING across a full 3.4s cycle (12 samples @300ms)')
    ok(timesAdvance, 'S3b animation clock advances at every sample (no frozen window)')

    const healed = await page.evaluate(async () => {
      const el = document.querySelector('[class*="shine"]')
      if (!el) {
        return false
      }
      el.getAnimations().forEach((a) => {
        if (/shine/.test(String(a.animationName))) {
          a.cancel()
        }
      })
      const deadNow = el.getAnimations().filter((a) => a.playState === 'running').length === 0
      await new Promise((r) => setTimeout(r, 3400))
      const alive = el.getAnimations().some((a) => /shine/.test(String(a.animationName)) && a.playState === 'running')
      return deadNow && alive
    })
    ok(healed, 'S4 SELF-HEAL: canceled animation revived by the watchdog within 3.4s')

    const shineText = await page.locator('[class*="shine"]').first().innerText().catch(() => '')
    ok(shineText.length > 0, `H1 first-frame status title renders («${shineText}»)`)
    await page.waitForFunction(() => document.body.innerText.includes('الجواب النهائي جاهز.'), { timeout: 30000 })
      .then(() => console.log('PASS  H2 chat reply settles'))
      .catch(() => ok(false, 'H2 chat reply settles'))
    await page.close()
  }

  {
    const page = await newPage(browser)
    await seedProvider(page)
    const box = page.locator('textarea').first()
    await box.fill('اسألني عن الأسلوب')
    await box.press('Enter')
    await page.waitForSelector('[data-testid="interactive-choice"]', { timeout: 20000 })
    await page.waitForTimeout(700)
    const q1 = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="interactive-choice"]')
      const group = card?.querySelector('[role="radiogroup"]')
      const options = group ? [...group.querySelectorAll('[role="radio"]')] : []
      const hints = card ? [...card.querySelectorAll('span[class*="optionKey"]')].map((el) => el.textContent) : []
      return {
        rows: options.length,
        roles: options.map((o) => o.getAttribute('role')),
        hints,
        hasCustom: !!card?.querySelector('input[class*="customInput"]'),
        hasSubmit: !!card?.querySelector('button:not([role])'),
      }
    })
    ok(q1.rows === 3 && q1.roles.every((r) => r === 'radio'), `Q1 ${q1.rows} Claude-style option rows render (radiogroup)`)
    ok(q1.hints.join(',') === '1,2,3', `Q1b keyboard hints 1..N visible (${q1.hints.join(',')})`)
    ok(q1.hasCustom && q1.hasSubmit, 'Q1c custom «Other» row + submit action render')

    await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur())
    await page.keyboard.press('2')
    await page.waitForTimeout(250)
    const q2 = await page.evaluate(() => {
      const options = [...document.querySelectorAll('[data-testid="interactive-choice"] [role="radio"]')]
      return options.map((o) => o.getAttribute('aria-checked'))
    })
    ok(q2.join(',') === 'false,true,false', `Q2 digit key 2 selects option 2 (checked=${q2.join(',')})`)
    await page.keyboard.press('1')
    await page.waitForTimeout(250)
    await page.locator('[data-testid="interactive-choice"] button:not([role])').first().click()
    await page.waitForSelector('[data-testid="interactive-answered"]', { timeout: 8000 })
    const q3 = await page.evaluate(() => document.querySelector('[data-testid="interactive-answered"]')?.textContent ?? '')
    ok(q3.includes('سريع ومباشر'), `Q3 submit → Smart Card Dismissal summary («${q3.trim().slice(0, 40)}…»)`)
    await page.waitForFunction(() => document.body.innerText.includes('اكتملت المهمة بعد الاستئناف') || document.body.innerText.includes('الجواب النهائي جاهز.'), { timeout: 20000 })
      .then(() => console.log('PASS  Q3b composed answer sent and replied'))
      .catch(() => ok(false, 'Q3b composed answer sent and replied'))
    await page.screenshot({ path: resolve(OUT, 'Q4-interactive-card-answered-light.png') })
    await page.close()
  }

  {
    const page = await newPage(browser)
    await seedProvider(page)
    await page.getByRole('button', { name: 'New chat' }).first().click().catch(() => { })
    await page.waitForTimeout(400)
    const agentBtn = page.locator('[class*="agentToggle"]').first()
    if (await agentBtn.count() > 0) {
      await agentBtn.click()
      await page.waitForTimeout(300)
    }
    const box = page.locator('textarea').first()
    await box.fill('احسب فيبوناتشي 12 وتحقق من النتائج')
    await box.press('Enter')
    await page.waitForFunction(() => document.body.innerText.includes('Run JS') || document.body.innerText.includes('Executing'), { timeout: 15000 }).catch(() => { })
    await page.waitForTimeout(2500)
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('pagehide'))
    })
    await page.waitForTimeout(400)
    await page.close()
    holdChatStream = true

    const page2 = await newPage(browser)
    await page2.goto(APP, { waitUntil: 'domcontentloaded' })
    await page2.waitForTimeout(1800)
    const sessionItem = page2.locator('[class*="list"] [class*="item"]').first()
    await sessionItem.click({ timeout: 10000 })
    await page2.waitForTimeout(600)
    const toastSeen = await page2
      .waitForFunction(() => document.body.innerText.includes('Picking up where your work stopped'), { timeout: 6000 })
      .then(() => true)
      .catch(() => false)
    ok(toastSeen, 'A1 auto-resume toast shown on return')
    const resumedReply = await page2
      .waitForFunction(() => document.body.innerText.includes('اكتملت المهمة بعد الاستئناف'), { timeout: 25000 })
      .then(() => true)
      .catch(() => false)
    ok(resumedReply, 'A1b interrupted agent task RESUMED automatically (checkpoint → final answer)')
    const noDupQuestion = await page2.evaluate(() => {
      const bubbles = [...document.querySelectorAll('main [class*="user"], main [class*="bubble"]')].filter((el) => el.textContent?.includes('احسب فيبوناتشي'))
      return bubbles.length
    })
    ok(noDupQuestion <= 2, `A1c resume adds no duplicate user question (bubbles=${noDupQuestion})`)
    await page2.screenshot({ path: resolve(OUT, 'A1-auto-resume-dark.png') })
    await page2.close()
  }

  {
    holdChatStream = true
    holdChatResolve = null
    const page = await newPage(browser)
    await seedProvider(page)
    const box = page.locator('textarea').first()
    await box.fill('اكتب لي جملة طويلة جداً')
    await box.press('Enter')
    await page.waitForFunction(() => document.body.innerText.includes('الجزء الأول'), { timeout: 15000 })
    console.log('PASS  A2 partial answer received («الجزء الأول»)')
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('pagehide'))
    })
    await page.waitForTimeout(400)
    await page.close()

    const page2 = await newPage(browser)
    await page2.goto(APP, { waitUntil: 'domcontentloaded' })
    await page2.waitForTimeout(1800)
    const item = page2.locator('[class*="list"] [class*="item"]').first()
    await item.click({ timeout: 10000 })
    await page2.waitForTimeout(800)
    const continued = await page2
      .waitForFunction(() => document.body.innerText.includes('والجزء الثاني اكتمل بعد العودة.'), { timeout: 25000 })
      .then(() => true)
      .catch(() => false)
    ok(continued, 'A2 chat answer auto-CONTINUED from the persisted prefix after return')
    const partialSurvived = await page2.evaluate(() => document.body.innerText.includes('الجزء الأول'))
    ok(partialSurvived, 'A2b the partial text received before exit survived (nothing lost)')
    await page2.screenshot({ path: resolve(OUT, 'A2-chat-continue.png') })
    await page2.close()
  }

  await browser.close()
  mockApp.close()
  staticApp.close()

  console.log(`\npageErrors: ${pageErrors.length}`)
  for (const error of pageErrors) {
    console.log(`  pageerror: ${error}`)
  }
  console.log(`consoleErrors: ${consoleErrors.length}`)
  for (const error of consoleErrors.slice(0, 8)) {
    console.log(`  console.error: ${error.slice(0, 160)}`)
  }
  if (pageErrors.length > 0) {
    failures += 1
  }
  console.log(`requests: ${requestCount}`)
  console.log(`screenshots → ${OUT}`)
  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
  if (failures > 0) {
    process.exitCode = 1
  }
}

run().catch((error) => {
  console.error('HARNESS ERROR:', error)
  process.exit(1)
})
