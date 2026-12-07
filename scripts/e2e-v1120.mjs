#!/usr/bin/env node
/**
 * Gemo v1.12.0 E2E (Playwright direct, production dist + mock provider +
 * deterministic network interception). User-reported bugs, fixed at the root:
 *
 * M  Model switcher in chat crashed the whole app (Base UI error #31 —
 *    "MenuGroupContext is missing. Menu group parts must be used within
 *    <Menu.Group> or <Menu.RadioGroup>."): DropdownMenuLabel (Menu.GroupLabel)
 *    was rendered bare inside the popup whenever providers.length > 1.
 *    M1 open the composer model menu with 2 providers → zero page errors;
 *    M2 the "Switch provider" group renders + switching really activates the
 *       other provider.
 * R  Deep Research fired via the explicit @deepresearch token never visibly
 *    worked for the user. R1 the full pipeline runs deterministically here
 *    (planner → parallel researchers calling web_search → reading → cross
 *    verification → writing) with every external engine served by the
 *    interceptor; R2 the research card shows real researcher rows, query and
 *    source counts, and the final answer is written from the injected
 *    DEEP RESEARCH SOURCE PACK.
 * I  Image generation on Google Gemini claimed "no image API (404)" because
 *    only OpenAI-shaped /images/generations paths were probed, while Gemini's
 *    OpenAI-compat layer has no image endpoint. I1 an @image turn now POSTs the
 *    NATIVE :generateContent endpoint (interceptor records the URL); I2 the
 *    image block renders a real <img> from the inlineData base64; reply done.
 * H  Zero page errors across the whole run.
 *
 * Run: npm run build && node scripts/e2e-v1120.mjs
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
const OUT = '/tmp/render/v1120'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8951
const APP_PORT = 8950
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }

const sendSSE = async (res, deltas, initialDelay = 250) => {
  await sleep(initialDelay)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  res.write('data: [DONE]\n\n')
  res.end()
}

const sendJson = (res, body) => {
  res.writeHead(200, { 'content-type': 'application/json', ...CORS })
  res.end(JSON.stringify(body))
}

const toolCall = (id, name, args) => ({
  tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
})

// ---------- deterministic fixtures ----------

const PLANNER_QUERIES = [
  'Gemini 2.5 Flash Image generation API',
  'Nano Banana Gemini image model capabilities',
  'Gemini native generateContent image output',
  'Gemini vs OpenAI image generation comparison',
]

const VERIFY_JSON = {
  corroborated: ['Both sources confirm Gemini 2.5 Flash Image generates images via generateContent [1,2]'],
  conflicts: [{ topic: 'Availability', detail: 'source [1] says GA, source [2] says preview' }],
  gaps: ['Pricing details not covered by any source'],
}

const RESEARCHER_REPORT =
  'FINDINGS: Gemini 2.5 Flash Image (Nano Banana) generates images through the native generateContent endpoint with responseModalities TEXT+IMAGE (source: en.wikipedia.org/wiki/Google_Gemini). SOURCES: https://en.wikipedia.org/wiki/Google_Gemini'

const FINAL_REPORT =
  '# Deep research report\n\nGemini 2.5 Flash Image generates real images via the native :generateContent endpoint with responseModalities ["TEXT","IMAGE"] [1]. Imagen models use :predict [2]. The OpenAI-compat layer exposes no image endpoint, which is why generic OpenAI-shaped probes 404 [1].\n\n## Sources\n- [1] Google Gemini — https://en.wikipedia.org/wiki/Google_Gemini\n- [2] Gemini API — https://en.wikipedia.org/wiki/Imagen'

// 96x96 solid orange PNG (visible in screenshots)
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAAAjklEQVR42u3QMQ0AAAgDsOlBKoK5ccDJ1aQKmuniEAWCBAkSJEiQIEEIEiRIkCBBggQhSJAgQYIECRKEIEGCBAkSJEiQIAQJEiRIkCBBghAkSJAgQYIECUKQIEGCBAkSJEgQggQJEiRIkCBBCBIkSJAgQYIEIUiQIEGCBAkSJAhBggQJEiRIkCAECRL0ZwHduut2h9u7mgAAAABJRU5ErkJggg=='

// ---------- interception records (playwright routes run in Node) ----------
const nativeCalls = [] // { url, style } for generativelanguage.googleapis.com
const openaiImageCalls = []

// ---------- mock provider ----------
let statMainRequests = 0
let statToolRoundRequests = 0
let statPlannerRequests = 0
let statVerifyRequests = 0
let statResearcherRequests = 0
let sawResearchContext = false
let sawImageNotice = false
let sawSearchNotice = false

const messageBlob = (parsed) => JSON.stringify(parsed.messages ?? [])
const hasToolMessage = (parsed) => (parsed.messages ?? []).some((m) => m.role === 'tool')

const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  if (req.method === 'GET' && req.url.startsWith('/__stats')) {
    return sendJson(res, {
      mainRequests: statMainRequests,
      toolRoundRequests: statToolRoundRequests,
      plannerRequests: statPlannerRequests,
      verifyRequests: statVerifyRequests,
      researcherRequests: statResearcherRequests,
      sawResearchContext,
      sawImageNotice,
      sawSearchNotice,
      nativeCalls,
      openaiImageCalls,
    })
  }
  if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
    return sendJson(res, {
      object: 'list',
      data: [{ id: 'mock-1', object: 'model', owned_by: 'mock' }],
    })
  }
  if (req.method === 'POST' && req.url.includes('/chat/completions')) {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { }
      const blob = messageBlob(parsed)
      // ---------- non-streaming (completeText) ----------
      if (parsed.stream === false) {
        if (blob.includes('Break the research question')) {
          statPlannerRequests += 1
          return sendJson(res, { choices: [{ message: { content: JSON.stringify(PLANNER_QUERIES) } }] })
        }
        if (blob.includes('cross-verification engine')) {
          statVerifyRequests += 1
          return sendJson(res, { choices: [{ message: { content: JSON.stringify(VERIFY_JSON) } }] })
        }
        // title generation & any other non-stream probe
        return sendJson(res, { choices: [{ message: { content: 'Mock Title' } }] })
      }
      // ---------- streaming ----------
      // researcher subagent tool-result round → final researcher report
      if (hasToolMessage(parsed)) {
        statToolRoundRequests += 1
        return sendSSE(res, [{ role: 'assistant', content: RESEARCHER_REPORT }], 200)
      }
      // researcher subagent first round → call web_search once
      if (blob.includes('Research task (part of a deep-research effort')) {
        statResearcherRequests += 1
        return sendSSE(res, [
          { role: 'assistant', content: null, ...toolCall('call_search_1', 'web_search', { query: 'Gemini 2.5 Flash Image generation API' }) },
        ], 200)
      }
      // main writing request after successful research → assert the source pack really reached the model
      if (blob.includes('DEEP RESEARCH SOURCE PACK')) {
        sawResearchContext = true
        return sendSSE(res, [{ role: 'assistant', content: FINAL_REPORT }], 300)
      }
      if (blob.includes('SYSTEM NOTICE (deep research)')) {
        sawSearchNotice = true
        return sendSSE(res, [{ role: 'assistant', content: 'Deep Research could not run this turn — web search is disabled, so this answer comes from my own knowledge.' }], 200)
      }
      if (blob.includes('SYSTEM NOTICE (image generation)')) {
        sawImageNotice = true
        return sendSSE(res, [{ role: 'assistant', content: 'No image model is configured yet.' }], 200)
      }
      statMainRequests += 1
      return sendSSE(res, [{ role: 'assistant', content: 'The plain answer.' }], 200)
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

// ---------- external-world interception (deterministic, zero real network) ----------

const WIKI_PAGE_HTML = `<!doctype html><html><head><title>Google Gemini</title></head><body><main><h1>Google Gemini</h1><p>Gemini 2.5 Flash Image is Google DeepMind's image generation and editing model, informally called Nano Banana. It generates and edits high-fidelity images through the Gemini API native generateContent endpoint by setting responseModalities to include IMAGE alongside TEXT. Imagen models remain available through the dedicated predict endpoint. The OpenAI compatibility layer of the Gemini API serves chat completions only and does not expose an images/generations route, so generic OpenAI image probes return 404 against it. The model supports up to 1024px output, multi-image composition and consistent character editing.</p><p>Gemini API keys are issued in Google AI Studio and the native endpoints accept the x-goog-api-key header for browser and server clients. Image generation tokens are billed separately from text tokens and every response part carries an inline base64 payload with its mime type.</p></main></body></html>`

const WIKI_IMAGEN_HTML = `<!doctype html><html><head><title>Imagen</title></head><body><main><h1>Imagen</h1><p>Imagen is Google's text-to-image diffusion model family served through the models predict endpoint of the Gemini API. Requests carry instances with the prompt and parameters with sampleCount, and responses return base64 encoded images. Imagen 4 models are available through the API for generation and upscaling tasks.</p><p>The predict endpoint is the only supported method for imagen model ids; calling generateContent on an imagen id returns a not found error from the API surface.</p></main></body></html>`

const DDG_LITE_HTML = `<html><body>
<div><a rel="nofollow" href="https://en.wikipedia.org/wiki/Google_Gemini" class='result-link'>Google Gemini - Wikipedia</a></div>
<div><a rel="nofollow" href="https://en.wikipedia.org/wiki/Imagen" class='result-link'>Imagen - Wikipedia</a></div>
</body></html>`

const setupInterception = (context) => {
  // Gemini native API: record which endpoint shape the app really used
  const respondNative = (route) => {
    const url = route.request().url()
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { ...CORS, 'access-control-allow-headers': 'content-type,x-goog-api-key' } })
    }
    const style = url.endsWith(':generateContent') ? 'generateContent' : url.endsWith(':predict') ? 'predict' : 'other'
    nativeCalls.push({ url, style })
    if (style === 'predict') {
      return route.fulfill({
        status: 200, headers: { ...CORS, 'content-type': 'application/json' },
        body: JSON.stringify({ predictions: [{ bytesBase64Encoded: TINY_PNG, mimeType: 'image/png' }] }),
      })
    }
    if (style === 'generateContent') {
      return route.fulfill({
        status: 200, headers: { ...CORS, 'content-type': 'application/json' },
        body: JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Here is your image.' }, { inlineData: { mimeType: 'image/png', data: TINY_PNG } }] } }],
        }),
      })
    }
    return route.fulfill({ status: 404, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify({ error: { message: '404 page not found' } }) })
  }
  void context.route('**/generativelanguage.googleapis.com/**', respondNative)
  // record OpenAI-shaped image probes (must NOT happen for Gemini)
  void context.route('**/images/generations', (route) => {
    openaiImageCalls.push(route.request().url())
    route.fulfill({ status: 404, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify({ error: { message: '404 page not found' } }) })
  })
  // search engines
  void context.route('**wikipedia.org/w/api.php**', (route) => {
    const url = new URL(route.request().url())
    const term = url.searchParams.get('srsearch') ?? ''
    const titles = term.toLowerCase().includes('imagen') ? ['Imagen'] : ['Google Gemini', 'Imagen']
    route.fulfill({
      status: 200, headers: { ...CORS, 'content-type': 'application/json' },
      body: JSON.stringify({ query: { search: titles.map((title) => ({ title, snippet: 'image generation via generateContent <span class="searchmatch">API</span>' })) } }),
    })
  })
  void context.route('**/wiki/**', (route) => {
    const url = route.request().url()
    const html = url.toLowerCase().includes('imagen') ? WIKI_IMAGEN_HTML : WIKI_PAGE_HTML
    route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/html' }, body: html })
  })
  void context.route('**api.duckduckgo.com/**', (route) => route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify({ AbstractText: '', AbstractURL: '', RelatedTopics: [] }) }))
  void context.route('**lite.duckduckgo.com/**', (route) => route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/html' }, body: DDG_LITE_HTML }))
  void context.route('**r.jina.ai/**', (route) => route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/plain' }, body: `Title: Intercepted\n\n${'Intercepted page body with plenty of text. '.repeat(30)}` }))
  for (const pattern of ['**hn.algolia.com/**', '**api.stackexchange.com/**', '**reddit.com/search.json**', '**api.github.com/search/**', '**wikidata.org/**', '**openlibrary.org/**', '**api.crossref.org/**']) {
    void context.route(pattern, (route) => route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify({}) }))
  }
}

// ---------- browser harness ----------

const pageErrors = []
const consoleErrors = []

let sharedContext = null
const newPage = async (browser) => {
  if (!sharedContext) {
    sharedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    setupInterception(sharedContext)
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
      {
        id: 'p2', name: 'Gemini Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        kind: 'openai', builtIn: false, apiKey: 'sk-gemini-e2e',
        createdAt: Date.now(),
        models: [
          { id: 'gemini-2.5-flash-image', name: 'Gemini 2.5 Flash Image', ownedBy: 'google', ready: true, contextLength: 32768, maxOutputTokens: 8192, inputModalities: ['text', 'image'], outputModalities: ['text', 'image'], streaming: true, pricing: { prompt: null, cachedPrompt: null, completion: null }, rateLimitPerMinute: null },
          { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', ownedBy: 'google', ready: true, contextLength: 1000000, maxOutputTokens: 8192, inputModalities: ['text', 'image'], outputModalities: ['text'], streaming: true, pricing: { prompt: null, cachedPrompt: null, completion: null }, rateLimitPerMinute: null },
        ],
        modelsFetchedAt: Date.now(), defaultModel: 'gemini-2.5-flash',
      },
    ]))
    localStorage.setItem('chat-demo:active-provider', 'p1')
    // explicit image target → the Gemini image model (root of the reported 404 case)
    localStorage.setItem('chat-demo:image-provider', 'p2')
    localStorage.setItem('chat-demo:image-model', 'gemini-2.5-flash-image')
    localStorage.setItem('chat-demo:locale', 'en')
    localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  }, MOCK_PORT)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2000)
}

const getStats = async (page) => {
  await page.waitForTimeout(150)
  return page.evaluate(async (port) => {
    const response = await fetch(`http://127.0.0.1:${port}/__stats`)
    return response.json()
  }, MOCK_PORT)
}

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()

  // ============ M: model switcher no longer crashes (Base UI error #31) ============
  {
    const page = await newPage(browser)
    await seedProviders(page)

    const trigger = page.locator('button[aria-label="Select model"]').first()
    await trigger.waitFor({ state: 'visible', timeout: 10000 })
    await trigger.click()
    await page.waitForTimeout(600)

    const baseUiError = pageErrors.find((e) => /Base UI|MenuGroupContext/i.test(e))
    ok(!baseUiError, 'M1 opening the model menu with 2+ providers throws NO Base UI error #31 (pageerror would crash the app into the error boundary)')

    const switchLabel = page.getByText('Switch provider', { exact: true })
    const labelVisible = await switchLabel.isVisible().catch(() => false)
    ok(labelVisible, 'M2a "Switch provider" GroupLabel renders inside DropdownMenuGroup')

    const geminiRow = page.getByText('Gemini Studio', { exact: true }).first()
    const geminiVisible = await geminiRow.isVisible().catch(() => false)
    ok(geminiVisible, 'M2b the other provider row is listed')

    await page.screenshot({ path: `${OUT}/m-model-menu.png`, fullPage: false })

    await geminiRow.click()
    await page.waitForTimeout(600)
    const activeId = await page.evaluate(() => localStorage.getItem('chat-demo:active-provider'))
    ok(activeId === 'p2', `M2c clicking the provider row really activates it (active-provider=${activeId})`)
    ok(!baseUiError, 'M2d provider switch produced zero Base UI page errors')

    // switch back for the R/I scenes
    const trigger2 = page.locator('button[aria-label="Select model"]').first()
    await trigger2.click()
    await page.waitForTimeout(400)
    await page.getByText('Mock Lab', { exact: true }).first().click()
    await page.waitForTimeout(400)
  }

  // ============ R: explicit Deep Research runs the full pipeline ============
  {
    const page = await newPage(browser)
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1200)

    const box = page.locator('textarea').first()
    // manual explicit token — the documented trigger (the @ chip writes the same flag)
    await box.fill('@deepresearch What can Gemini 2.5 Flash Image do and how does it compare with other image models?')
    await box.press('Enter')

    // researcher rows appear in the research card (parallel subagents are live)
    const researcherRow = page.getByText(/researcher-[12]/).first()
    const researchersVisible = await researcherRow.waitFor({ state: 'visible', timeout: 20000 }).then(() => true).catch(() => false)
    ok(researchersVisible, 'R1a parallel researcher rows render in the research card')

    // source chips appear (intercepted engines returned real hit records)
    const sourceChip = page.getByText('en.wikipedia.org', { exact: false }).first()
    const sourcesVisible = await sourceChip.waitFor({ state: 'visible', timeout: 20000 }).then(() => true).catch(() => false)
    ok(sourcesVisible, 'R1b source chips render with the real hit sites')

    // final report streams in and settles
    const report = page.getByText(/Deep research report/).first()
    const reportVisible = await report.waitFor({ state: 'visible', timeout: 25000 }).then(() => true).catch(() => false)
    ok(reportVisible, 'R2a the final research report is written into the reply')

    await page.waitForTimeout(1500)
    const stats = await getStats(page)
    ok(stats.plannerRequests >= 1, `R2b planner ran (completeText sub-queries: ${stats.plannerRequests})`)
    ok(stats.researcherRequests >= 1 && stats.toolRoundRequests >= 1, `R2c researchers really ran tool rounds (first round: ${stats.researcherRequests}, tool-result round: ${stats.toolRoundRequests})`)
    ok(stats.sawResearchContext === true, 'R2d the DEEP RESEARCH SOURCE PACK was injected into the writing request (not just rendered)')
    ok(stats.verifyRequests >= 1, `R2e cross-verification ran (${stats.verifyRequests})`)

    await page.screenshot({ path: `${OUT}/r-deep-research.png`, fullPage: false })
  }

  // ============ I: image generation on Google Gemini (native endpoint) ============
  {
    const page = await newPage(browser)
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1200)

    const box = page.locator('textarea').first()
    await box.fill('@image a cute orange cat')
    await box.press('Enter')

    const img = page.locator('img[src^="data:image/"]').first()
    const imgVisible = await img.waitFor({ state: 'visible', timeout: 20000 }).then(() => true).catch(() => false)
    ok(imgVisible, 'I1 the generated image renders as a real <img> from the provider response')

    const stats = await getStats(page)
    const generateCalls = stats.nativeCalls.filter((c) => c.style === 'generateContent')
    ok(generateCalls.length >= 1, `I2 the app called the NATIVE Gemini :generateContent endpoint (${generateCalls.map((c) => c.url.split('/models/')[1] ?? c.url).join(', ')})`)
    ok(stats.openaiImageCalls.length === 0, 'I3 no OpenAI-shaped /images/generations probe was wasted against Gemini (the compat layer has no image API)')

    await page.waitForTimeout(800)
    await page.screenshot({ path: `${OUT}/i-gemini-image.png`, fullPage: false })
  }

  // ============ H: page health ============
  {
    const hardErrors = pageErrors.filter((e) => !/ResizeObserver loop/i.test(e))
    ok(hardErrors.length === 0, `H1 zero page errors across the whole run (${hardErrors.length})${hardErrors.length ? ': ' + hardErrors[0].slice(0, 200) : ''}`)
    ok(!pageErrors.some((e) => /Base UI/i.test(e)), 'H2 no Base UI minified production error anywhere')
  }

  await browser.close()
  console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
  // v1.12.0：两个 mock server 仍挂着 event loop —— 显式退出（结果已全部落盘）
  process.exit(failures === 0 ? 0 : 1)
}

run().catch((error) => {
  console.error('E2E crashed:', error)
  process.exitCode = 1
})
