#!/usr/bin/env node
/**
 * Security + quality hardening tests (v-next):
 *  1. Shared token estimator + explicit Estimates.
 *  2. Lazy Prism / KaTeX / Mermaid loading.
 *  3. Safe PWA update (versioned caches, no auto skipWaiting, consent + defer).
 *  4. Attachments explicit local mode (no fake server file id).
 *  5. Worker public-route rate limiting (per IP / per user).
 *  6. SSRF: DNS + private IP + redirect checks for provider-test and web-open.
 *  7. Composer Thinking/Effort rows fixed outside the scrollable model list.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { loadUnit } from './unit-build.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const tokenEstimate = await loadUnit('src/engine/context/tokenEstimate')
const guard = await loadUnit('src/services/tokens/requestGuard')
const ssrf = await loadUnit('worker/src/ssrf')
const rateLimit = await loadUnit('worker/src/rateLimit')
const providerTest = await loadUnit('worker/src/providerTest')
const searchRoute = await loadUnit('worker/src/routes/search')
const httpRequestRoute = await loadUnit('worker/src/routes/httpRequest')
const interactive = await loadUnit('src/services/chat/interactive')

/* -------------------------------------------------------------------------- */
/* 1 — Token estimator: one implementation, marked as estimate                */
/* -------------------------------------------------------------------------- */

test('token estimator: RequestGuard uses the single shared estimator (no copied /4 formula)', () => {
  const source = read('src/services/tokens/requestGuard.ts')
  assert.ok(source.includes("from '../tools/tokenEstimate.js'"), 'RequestGuard imports the shared estimator')
  assert.ok(!source.includes('chars / 4'), 'the private 4-chars-per-token formula is gone')
  const latin = 'x'.repeat(400)
  assert.equal(guard.estimateTurnTokens(latin), tokenEstimate.estimateTextTokens(latin))
  assert.equal(guard.estimateTurnTokens(latin), 100)
  const arabic = 'مرحبا بالعالم '.repeat(20)
  assert.equal(guard.estimateTurnTokens(arabic), tokenEstimate.estimateTextTokens(arabic.trim()))
  assert.equal(tokenEstimate.estimateTextTokens(''), 0)
})

test('token estimator: estimates carry an explicit estimated marker and shared image math', () => {
  const shared = tokenEstimate.asTokenEstimate(123.4)
  assert.deepEqual(shared, { tokens: 123, estimated: true })
  assert.equal(tokenEstimate.DEFAULT_IMAGE_TOKENS, 1100)
  assert.equal(tokenEstimate.estimateImageTokens(1600, 2000), 1017)
  assert.equal(tokenEstimate.estimateImageTokens(64, 64), 184)
  const images = read('src/services/uploads/imageCompress.ts')
  assert.ok(images.includes("from '../../engine/context/tokenEstimate.js'"), 'image token math is re-exported from the shared estimator')
  const context = read('src/services/tokens/contextWindow.ts')
  assert.ok(context.includes('estimateRequestUsage') && context.includes('asTokenEstimate'), 'context estimate has an explicitly marked variant')
  const worker = read('worker/src/quota.ts')
  assert.ok(worker.includes("src/engine/context/tokenEstimate"), 'Worker quota uses the same shared estimator')
})

/* -------------------------------------------------------------------------- */
/* 2 — Lazy rendering: Prism / KaTeX / Mermaid on demand                      */
/* -------------------------------------------------------------------------- */

test('lazy rendering: Prism, KaTeX and Mermaid are not imported eagerly by the app shell', () => {
  const main = read('src/main.tsx')
  assert.ok(!main.includes('ensureKatex'), 'KaTeX is no longer preloaded at boot')
  const code = read('src/components/markdown/CodeBlock.tsx')
  assert.ok(!code.includes("from 'prismjs'"), 'CodeBlock does not import Prism statically')
  assert.ok(code.includes('highlightCode(displayCode, lang)'), 'CodeBlock highlights asynchronously when a language exists')
  const highlight = read('src/services/markdown/highlight.ts')
  assert.ok(highlight.includes("import('prismjs')"), 'Prism core is a dynamic import')
  assert.ok(highlight.includes("import('prismjs/components/prism-json.min.js')"), 'grammars stay per-language chunks')
  const katex = read('src/services/markdown/katex.ts')
  assert.ok(katex.includes("import('katex')"), 'KaTeX is a dynamic import')
  const mermaid = read('src/services/markdown/mermaid.ts')
  assert.ok(mermaid.includes("import('mermaid')"), 'Mermaid is a dynamic import')
})

test('long lists: conversations paging + timeline windowing + off-screen skip', () => {
  const sider = read('src/components/sider/Sider.tsx')
  assert.ok(sider.includes('SESSION_PAGE_SIZE') && sider.includes('recentSessions.slice(0, visibleCount)'), 'the sider mounts only a page of sessions')
  assert.ok(sider.includes('siderShowMore'), 'older chats load on demand')
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  assert.ok(timeline.includes('TIMELINE_PAGE_SIZE') && timeline.includes('entries.slice(hiddenEntries)'), 'the timeline mounts only a window of rows')
  assert.ok(timeline.includes('timelineShowEarlier'), 'earlier steps load on demand')
  // v2.24: the timeline keeps NO content-visibility on its rows — live
  // streaming rows must paint without deferral (timeline-stream contract), and
  // the bounded TIMELINE_PAGE_SIZE window already caps what is ever mounted.
  const timelineCss = read('src/components/messages/timeline/ActivityTimeline.module.css')
  assert.ok(!timelineCss.replace(/\/\*[\s\S]*?\*\//g, '').includes('content-visibility: auto'), 'live timeline rows never defer paint')
  // The sider's long session list still skips off-screen layout/paint.
  const css = read('src/components/sider/SessionItem.module.css')
  assert.ok(css.includes('content-visibility: auto') && css.includes('contain-intrinsic-size'), 'sider skips off-screen layout/paint')
  const list = read('src/components/messages/MessageList.tsx')
  assert.ok(list.includes('WINDOW_INITIAL') && list.includes('messages.slice(hiddenCount)'), 'long conversations already mount a window of messages')
})

/* -------------------------------------------------------------------------- */
/* 3 — Safe PWA update                                                        */
/* -------------------------------------------------------------------------- */

test('PWA update: waiting worker + versioned caches, no automatic skipWaiting', () => {
  const sw = read('src/sw.ts')
  assert.ok(sw.includes('gemo-shell-${BUILD_ID}') && sw.includes('gemo-runtime-${BUILD_ID}'), 'caches are versioned per build')
  assert.ok(!/addEventListener\('install'[\s\S]*?void self\.skipWaiting\(\)/.test(sw), 'install never activates the new worker automatically')
  assert.ok(sw.includes("data?.type === 'gemo-skip-waiting'"), 'skipWaiting only runs after the page asks')
  assert.ok(sw.includes('OLD_CACHE_PREFIXES') && sw.includes('caches.delete(name)'), 'activate removes previous build caches')
  // v2.24: the build moved from rspack to vite — same shared build id define.
  const config = read('vite.config.ts')
  assert.ok(config.includes('__GEMO_BUILD_ID__'), 'the SPA and the service worker share one build id')
})

test('PWA update: user consent first, deferred while streaming, guarded reload', () => {
  const update = read('src/services/pwa/updateState.ts')
  assert.ok(update.includes('applyPwaUpdate'), 'the banner action applies the update')
  assert.ok(update.includes('if (streamProbe())') && update.includes('deferred: true'), 'an active stream defers the update')
  assert.ok(update.includes('flushDeferredUpdate'), 'the deferred update runs after the stream ends')
  const version = read('src/services/versionCheck.ts')
  assert.ok(version.includes('mismatchHandler(remote)'), 'a new version is reported, not force-reloaded')
  assert.ok(version.includes('reloadForVersion') && version.includes('RELOAD_GUARD_KEY'), 'reload stays guarded against loops')
  const app = read('src/app/App.tsx')
  assert.ok(app.includes('UpdateBanner') && app.includes('flushDeferredUpdate'), 'the app renders the banner and flushes deferred updates')
  const banner = read('src/components/base/UpdateBanner.tsx')
  assert.ok(banner.includes("t('updateNowAction')") && banner.includes('applyPwaUpdate'), 'the banner asks the user before updating')
  const preview = read('src/services/preview/previewServer.ts')
  assert.ok(preview.includes('watchServiceWorkerRegistration(registration)'), 'a waiting worker surfaces the update banner')
})

/* -------------------------------------------------------------------------- */
/* 4 — Attachments: explicit local mode, no fake server id                    */
/* -------------------------------------------------------------------------- */

test('attachments: local mode is explicit and no fake local: file id is sent', () => {
  const attachments = read('src/services/attachments.ts')
  assert.ok(!attachments.includes('`local:${id}`'), 'the fake local:<id> server id is gone')
  assert.ok(attachments.includes('serverId: null, local: true'), 'upload marks the task as local with no server id')
  const drafts = read('src/services/chat/drafts.ts')
  assert.ok(drafts.includes('const local = task.local === true || !task.serverId'), 'the draft keeps local explicit')
  assert.ok(drafts.includes('serverId: local ? null : task.serverId'), 'a local file never receives a server id')
  const reply = read('src/services/chat/reply.ts')
  assert.ok(reply.includes("serverId.startsWith('local:')"), 'defensive: legacy local ids are never sent as file ids')
  assert.ok(reply.includes('localAttachmentNote') && reply.includes('not uploaded'), 'the model gets an explicit local-only note')
  const card = read('src/components/files/FileCard.tsx')
  assert.ok(card.includes("t('uploadFileStatusLocal')"), 'the file card shows the local-only state')
  const i18n = read('src/i18n/en.ts')
  assert.ok(i18n.includes("uploadFileStatusLocal: 'Local preview only — not uploaded'"), 'the local state has clear copy')
})

/* -------------------------------------------------------------------------- */
/* 5 — Public route rate limiting                                             */
/* -------------------------------------------------------------------------- */

test('rate limit: anonymous callers are limited per IP, signed-in users per uid', async () => {
  rateLimit.resetRateLimitMemory()
  const env = { ENVIRONMENT: 'test' }
  const request = (ip) =>
    new Request('https://gemo.example/v1/web-open', { headers: { 'CF-Connecting-IP': ip } })
  let blockedAt = 0
  for (let i = 1; i <= 25; i += 1) {
    const verdict = await rateLimit.checkRateLimit(env, request('203.0.113.7'), 'web-open', null, 1_000_000)
    if (!verdict.allowed) {
      blockedAt = i
      assert.ok(verdict.retryAfterSeconds >= 1, 'a limited caller learns when to retry')
      break
    }
  }
  assert.equal(blockedAt, 21, 'the 21st anonymous web-open call in a minute is refused')
  const otherIp = await rateLimit.checkRateLimit(env, request('203.0.113.8'), 'web-open', null, 1_000_000)
  assert.equal(otherIp.allowed, true, 'another IP has its own budget')
  const userEnv = { ENVIRONMENT: 'test' }
  rateLimit.resetRateLimitMemory()
  let userBlockedAt = 0
  for (let i = 1; i <= 50; i += 1) {
    const verdict = await rateLimit.checkRateLimit(userEnv, request('198.51.100.1'), 'web-open', 'uid-1', 1_000_000)
    if (!verdict.allowed) {
      userBlockedAt = i
      break
    }
  }
  assert.equal(userBlockedAt, 41, 'signed-in users get the higher per-user budget')
  rateLimit.resetRateLimitMemory()
})

test('rate limit: public routes enforce the guard before handlers; chat stays unlimited', () => {
  const index = read('worker/src/index.ts')
  for (const scope of ['web-search', 'web-open', 'provider-test']) {
    assert.ok(index.includes(`checkRateLimit(env, request, '${scope}'`), `${scope} is rate-limited`)
  }
  assert.ok(index.includes("'Retry-After'") && index.includes('rate_limited'), '429 carries Retry-After')
  const chat = index.slice(index.indexOf("path === '/v1/chat/completions'"), index.indexOf("path === '/v1/me'"))
  assert.ok(!chat.includes('checkRateLimit'), 'chat is not self-limited')
})

/* -------------------------------------------------------------------------- */
/* 6 — SSRF: DNS + private IP + redirects                                     */
/* -------------------------------------------------------------------------- */

test('SSRF: private, loopback, link-local, mapped and reserved addresses are refused', () => {
  for (const address of [
    '127.0.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
    '64:ff9b::7f00:1',
  ]) {
    assert.equal(ssrf.isPrivateAddress(address), true, `${address} must be blocked`)
  }
  for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) {
    assert.equal(ssrf.isPrivateAddress(address), false, `${address} is public`)
  }
})

test('SSRF: lexical guard refuses localhost, metadata, IP literals and credentials', () => {
  for (const url of [
    'https://localhost/v1',
    'https://api.localhost/v1',
    'https://metadata.google.internal/latest',
    'https://127.0.0.1/v1',
    'https://[::1]/v1',
    'https://169.254.169.254/latest',
    'http://user:pass@example.com/',
    'file:///etc/passwd',
    'gopher://example.com/',
  ]) {
    assert.equal(ssrf.parsePublicUrl(url, { protocols: ['http:', 'https:'] }), null, `${url} must be refused`)
  }
  assert.ok(ssrf.parsePublicUrl('https://api.example.com/v1', { protocols: ['https:'], blockIpLiterals: true }), 'a public https URL passes')
  assert.equal(
    ssrf.parsePublicUrl('https://93.184.216.34/v1', { protocols: ['https:'], blockIpLiterals: true }),
    null,
    'provider endpoints refuse IP literals',
  )
})

test('SSRF: DNS result is checked — a public name resolving to 127.0.0.1 is refused', async () => {
  await assert.rejects(
    ssrf.validatePublicUrl('https://rebind.example/v1', { lookupHost: async () => ['127.0.0.1'] }),
    /private or reserved/,
  )
  await assert.rejects(
    ssrf.validatePublicUrl('https://dual.example/v1', { lookupHost: async () => ['93.184.216.34', '10.0.0.2'] }),
    /private or reserved/,
    'one private answer rejects the whole host',
  )
  await assert.rejects(
    ssrf.validatePublicUrl('https://nx.example/v1', { lookupHost: async () => [] }),
    /did not resolve/,
    'unresolved hosts fail closed',
  )
  const ok = await ssrf.validatePublicUrl('https://api.example.com/v1', { lookupHost: async () => ['93.184.216.34'] })
  assert.equal(ok.hostname, 'api.example.com')
})

test('SSRF: redirects are followed manually and the target is validated again', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url
    calls.push({ url, redirect: init.redirect })
    if (url === 'https://public.example/start') {
      return new Response('', { status: 302, headers: { Location: 'https://private.example/secret' } })
    }
    if (url === 'https://public.example/cross') {
      return new Response('', { status: 302, headers: { Location: 'https://other.example/collect' } })
    }
    if (url === 'https://public.example/ok') {
      return new Response('', { status: 302, headers: { Location: 'https://cdn.example/final' } })
    }
    return new Response('done', { status: 200 })
  }
  const lookupHost = async (host) => (host === 'private.example' ? ['10.0.0.9'] : ['93.184.216.34'])
  try {
    await assert.rejects(
      ssrf.fetchPublicUrl('https://public.example/start', { lookupHost }),
      /private or reserved/,
      'a redirect to a host that resolves privately is refused',
    )
    assert.ok(!calls.some((call) => call.url.includes('private.example')), 'the private target is never fetched')
    await assert.rejects(
      ssrf.fetchPublicUrl('https://public.example/cross', {
        lookupHost,
        rejectCrossOriginRedirects: true,
      }),
      /cross-origin redirect/,
      'provider probes refuse redirects to another origin (API key stays put)',
    )
    assert.ok(!calls.some((call) => call.url.includes('other.example')), 'the other origin is never contacted')
    const result = await ssrf.fetchPublicUrl('https://public.example/ok', { lookupHost })
    assert.equal(result.url, 'https://cdn.example/final')
    assert.equal(result.response.status, 200)
    assert.ok(calls.every((call) => call.redirect === 'manual'), 'redirects are never auto-followed by fetch')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('SSRF in provider-test: private DNS answer returns a refused verdict without contacting the provider', async () => {
  const originalFetch = globalThis.fetch
  let contacted = false
  globalThis.fetch = async () => {
    contacted = true
    return Response.json({ data: [] })
  }
  try {
    const response = await providerTest.handleProviderTest(
      new Request('https://gemo.example/v1/provider-test', {
        method: 'POST',
        body: JSON.stringify({ base_url: 'https://api.example.com/v1', api_key: 'k', mode: 'models' }),
      }),
      { lookupHost: async () => ['169.254.169.254'] },
    )
    const body = await response.json()
    assert.equal(body.ok, false)
    assert.match(body.message, /SSRF guard/)
    assert.equal(contacted, false, 'no upstream request is made after a private DNS answer')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('SSRF in web-open: a redirect to a private address returns 400 url_not_allowed', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () =>
    new Response('', { status: 302, headers: { Location: 'http://127.0.0.1/admin' } })
  try {
    const response = await searchRoute.handleWebOpenRoute(
      new Request('https://gemo.example/v1/web-open?url=https%3A%2F%2Fpublic.example%2Fpage'),
      { lookupHost: async () => ['93.184.216.34'] },
    )
    assert.equal(response.status, 400)
    const body = await response.json()
    assert.equal(body.error.type, 'url_not_allowed')
  } finally {
    globalThis.fetch = originalFetch
  }
})

/* -------------------------------------------------------------------------- */
/* 7 — Composer: Thinking/Effort rows stay fixed                              */
/* -------------------------------------------------------------------------- */

test('composer: Effort and Thinking rows live in a fixed footer outside the scrollable model list', () => {
  const picker = read('src/components/chatInput/ModelPicker.tsx')
  const listStart = picker.indexOf('styles.menuList')
  const footerStart = picker.indexOf('styles.menuFooter')
  assert.ok(listStart > 0 && footerStart > listStart, 'the footer comes after the scrollable list')
  const listSlice = picker.slice(listStart, footerStart)
  assert.ok(!listSlice.includes('effort-sep') && !listSlice.includes('thinking-sep'), 'models scroll alone; Effort/Thinking are not inside the scroll list')
  const footerSlice = picker.slice(footerStart)
  assert.ok(footerSlice.includes('effort-sep') && footerSlice.includes('thinking-sep'), 'Effort and Thinking render in the fixed footer')
  const css = read('src/components/chatInput/ModelPicker.module.css')
  const footer = css.match(/\.menuFooter \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(footer.includes('flex: none'), 'the footer never shrinks or moves with the list')
  const menu = css.match(/\.menu \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(menu.includes('flex-direction: column'), 'the panel is a column: list grows, footer stays put')
})

/* -------------------------------------------------------------------------- */
/* 8 — http_request: server-side proxy (no CORS) + guarded fetch               */
/* -------------------------------------------------------------------------- */

test('http_request: proxy route is registered, rate-limited and SSRF-guarded', () => {
  const index = read('worker/src/index.ts')
  assert.ok(index.includes("path === '/v1/http-request'"), 'the proxy route exists')
  assert.ok(index.includes("checkRateLimit(env, request, 'http-request'"), 'the route is rate-limited')
  const rate = read('worker/src/rateLimit.ts')
  assert.ok(rate.includes("'http-request':"), 'the http-request scope has a budget')
  const route = read('worker/src/routes/httpRequest.ts')
  assert.ok(route.includes('fetchPublicUrl('), 'the route fetches through the SSRF guard')
  assert.ok(route.includes('parsePublicUrl('), 'the URL is lexically checked before any socket')
  assert.ok(route.includes('url_not_allowed') && route.includes('url_timeout'), 'guard and timeout failures are distinct')
})

test('http_request tool: calls the Worker proxy first and keeps direct fetch only as fallback', () => {
  const source = read('src/services/tools/catalog/web.ts')
  assert.ok(source.includes('/v1/http-request'), 'the tool targets the Worker proxy route')
  assert.ok(source.includes('callHttpProxy('), 'the proxy call is the primary path')
  assert.ok(source.includes("'GET' && method !== 'POST'"), 'only GET and POST remain allowed')
  assert.ok(source.includes("'network_error'"), 'network failures still map to a tool failure')
  const tool = source.slice(source.indexOf('const httpRequestTool'))
  const direct = tool.indexOf('await fetch(url, {')
  const proxy = tool.indexOf('callHttpProxy(url, method')
  assert.ok(proxy > 0 && direct > proxy, 'the direct browser fetch runs after (and only after) the proxy path')
})

test('http_request route: private DNS answer is refused without contacting the host', async () => {
  const originalFetch = globalThis.fetch
  let contacted = false
  globalThis.fetch = async () => {
    contacted = true
    return new Response('secret', { status: 200 })
  }
  try {
    const response = await httpRequestRoute.handleHttpRequestRoute(
      new Request('https://gemo.example/v1/http-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://rebind.example/data' }),
      }),
      { lookupHost: async () => ['127.0.0.1'] },
    )
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error.type, 'url_not_allowed')
    assert.equal(contacted, false, 'no upstream request is made after a private DNS answer')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('http_request route: returns real upstream status/body and refuses non-GET/POST + private IPs', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input) =>
    new Response(JSON.stringify({ id: 7 }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    })
  const lookupHost = async () => ['93.184.216.34']
  try {
    const ok = await httpRequestRoute.handleHttpRequestRoute(
      new Request('https://gemo.example/v1/http-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://api.example.com/items', method: 'POST', body: '{"x":1}' }),
      }),
      { lookupHost },
    )
    assert.equal(ok.status, 200)
    const payload = await ok.json()
    assert.equal(payload.ok, true)
    assert.equal(payload.status, 201)
    assert.equal(payload.contentType, 'application/json')
    assert.equal(payload.body, '{"id":7}')
    const deleteReq = await httpRequestRoute.handleHttpRequestRoute(
      new Request('https://gemo.example/v1/http-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://api.example.com/items', method: 'DELETE' }),
      }),
      { lookupHost },
    )
    assert.equal(deleteReq.status, 400, 'DELETE is refused')
    const literal = await httpRequestRoute.handleHttpRequestRoute(
      new Request('https://gemo.example/v1/http-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'http://10.0.0.5/admin' }),
      }),
      { lookupHost },
    )
    assert.equal(literal.status, 400)
    assert.equal((await literal.json()).error.type, 'url_not_allowed')
  } finally {
    globalThis.fetch = originalFetch
  }
})

/* -------------------------------------------------------------------------- */
/* 9 — Clarify card: open-ended question never leaks as a code block          */
/* -------------------------------------------------------------------------- */

test('clarify card: {kind:"clarify", options:[], allowCustom:true} parses into a free-text card', () => {
  const raw = JSON.stringify({
    kind: 'clarify',
    question: 'What would you like me to explain in more detail?',
    options: [],
    allowCustom: true,
  })
  const spec = interactive.parseInteractiveSpec(raw)
  assert.ok(spec, 'an open-ended clarify card is accepted, not rejected')
  assert.equal(spec.kind, 'clarify')
  assert.equal(spec.question, 'What would you like me to explain in more detail?')
  assert.equal(spec.options.length, 0)
  assert.equal(spec.allowCustom, true)

  const markdown = 'Sure.\n\n```json\n' + raw + '\n```'
  const cards = interactive.interactiveCardsOf(markdown)
  assert.equal(cards.length, 1, 'the card is extracted from the json fence so the dock can show it')
  assert.equal(cards[0].question, spec.question)

  // A non-clarify choice still needs at least two options.
  assert.equal(
    interactive.parseInteractiveSpec(JSON.stringify({ kind: 'choice', question: 'Pick', options: [] })),
    null,
    'an empty choice card is still rejected',
  )
  const single = interactive.parseInteractiveSpec(
    JSON.stringify({ kind: 'clarify', question: 'Proceed?', options: [{ title: 'Yes' }], allowCustom: true }),
  )
  assert.ok(single && single.options.length === 1, 'a clarify card with one option plus custom text is accepted')
})

test('clarify card: prompt documents the open-ended form', () => {
  const modules = read('src/services/policy/prompt/modules.ts')
  assert.ok(modules.includes('open question: options: [], allowCustom: true'), 'the prompt tells the model the free-text clarify form')
})
