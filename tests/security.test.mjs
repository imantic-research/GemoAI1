import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadUnit } from './unit-build.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const headersFile = readFileSync(join(root, 'public/_headers'), 'utf8')

const cors = await loadUnit('worker/src/cors')
const rateLimit = await loadUnit('worker/src/rateLimit')
const observability = await loadUnit('worker/src/observability')

/** Parse the `/*` block of a Cloudflare `_headers` file into header pairs. */
const parseHeadersBlock = (text, pattern) => {
  const blocks = text.split(/\n(?=\S)/).filter((block) => block.startsWith(pattern))
  assert.equal(blocks.length, 1, `expected exactly one "${pattern}" block`)
  const map = new Map()
  for (const line of blocks[0].split('\n').slice(1)) {
    const match = /^\s+([A-Za-z-]+):\s*(.+)$/.exec(line)
    if (match) map.set(match[1].toLowerCase(), match[2].trim())
  }
  return map
}

const spa = parseHeadersBlock(headersFile, '/*')
const csp = spa.get('content-security-policy')
assert.ok(csp, 'the SPA must send a Content-Security-Policy')

/** Read one directive out of the CSP string. */
const directive = (name) => {
  const part = csp
    .split(';')
    .map((item) => item.trim())
    .find((item) => item === name || item.startsWith(`${name} `))
  assert.ok(part, `CSP is missing the ${name} directive`)
  return part.slice(name.length).trim().split(/\s+/)
}

const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full)
  }
  return out
}

test('csp: the app shell is locked down (no wildcard, no object/base injection)', () => {
  assert.deepEqual(directive('default-src'), ["'self'"])
  assert.deepEqual(directive('object-src'), ["'none'"])
  assert.deepEqual(directive('base-uri'), ["'self'"])
  for (const name of ['default-src', 'script-src', 'connect-src', 'worker-src', 'frame-src', 'img-src']) {
    assert.ok(!directive(name).includes('*'), `${name} must not allow *`)
  }
})

test('csp: every remote script origin the source loads is allowed', () => {
  const origins = new Set()
  for (const file of walk(join(root, 'src'))) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(/https:\/\/(?:cdn\.[a-z0-9.-]+|unpkg\.com|esm\.sh|cdnjs\.cloudflare\.com)/g)) {
      origins.add(new URL(match[0]).origin)
    }
  }
  // chat-only build: the bundle may reference zero or more script CDNs;
  // every origin it does reference must be allowed by script-src.
  if (origins.size > 0) {
    const scriptSrc = directive('script-src')
    for (const origin of origins) {
      assert.ok(scriptSrc.includes(origin), `script-src must allow ${origin} (referenced in src/)`)
    }
  }
})

test('csp: firebase auth scripts (gapi + gstatic) are allowed in script-src', () => {
  const scriptSrc = directive('script-src')
  assert.ok(scriptSrc.includes('https://apis.google.com'), 'script-src must allow https://apis.google.com (Firebase gapi loader)')
  assert.ok(scriptSrc.includes('https://www.gstatic.com'), 'script-src must allow https://www.gstatic.com (Firebase auth helpers)')
  // The Firebase-only relaxation must not leak into the other directives.
  assert.ok(!directive('connect-src').includes('https://apis.google.com'), 'connect-src stays as-is (already allows https:)')
  assert.ok(!directive('default-src').includes('https://apis.google.com'), 'default-src must stay self-only')
})

test('csp: wasm, blob workers and sandboxed previews are still possible', () => {
  const scriptSrc = directive('script-src')
  // Pyodide + esbuild-wasm need explicit wasm/eval allowances.
  assert.ok(scriptSrc.includes("'wasm-unsafe-eval'"))
  assert.ok(scriptSrc.includes('blob:'))
  // The preview server runs inside a blob worker; the preview itself is a frame.
  assert.ok(directive('worker-src').includes('blob:'))
  assert.ok(directive('child-src').includes('blob:'))
  const frameSrc = directive('frame-src')
  assert.ok(frameSrc.includes('blob:') && frameSrc.includes('data:'))
  // User-configured providers, images and audio are remote by design.
  const connectSrc = directive('connect-src')
  assert.ok(connectSrc.includes("'self'") && connectSrc.includes('https:'))
  assert.ok(directive('img-src').includes('data:') && directive('img-src').includes('blob:'))
  assert.ok(directive('style-src').includes("'unsafe-inline'"), 'instant iframe previews style inline')
})

test('static headers: hardening set and cache rules are present', () => {
  assert.equal(spa.get('x-content-type-options'), 'nosniff')
  assert.equal(spa.get('x-frame-options'), 'DENY')
  assert.equal(spa.get('referrer-policy'), 'strict-origin-when-cross-origin')
  assert.ok(spa.get('permissions-policy')?.includes('camera=(self)'))
  assert.equal(spa.get('cross-origin-opener-policy'), 'same-origin-allow-popups')

  assert.match(parseHeadersBlock(headersFile, '/static/*').get('cache-control'), /immutable/)
  assert.match(parseHeadersBlock(headersFile, '/index.html').get('cache-control'), /no-cache/)
  assert.match(parseHeadersBlock(headersFile, '/sw.js').get('cache-control'), /no-cache/)
})

test('worker api headers: strict, no wildcard, no-store friendly', () => {
  const headers = observability.apiSecurityHeaders()
  assert.equal(headers['X-Content-Type-Options'], 'nosniff')
  assert.equal(headers['Cross-Origin-Resource-Policy'], 'same-origin')
  assert.equal(headers['Referrer-Policy'], 'no-referrer')
  for (const value of Object.values(headers)) {
    assert.notEqual(value, '*')
  }
})

test('worker logs: one JSON line, and never a credential or a prompt', () => {
  const lines = []
  const original = console.log
  console.log = (line) => lines.push(String(line))
  try {
    observability.logRequest({
      requestId: 'abc12345',
      route: '/v1/chat/completions',
      method: 'POST',
      status: 200,
      ms: 42,
      uid: 'user-1',
    })
  } finally {
    console.log = original
  }
  assert.equal(lines.length, 1)
  const entry = JSON.parse(lines[0])
  assert.deepEqual(Object.keys(entry).sort(), ['event', 'method', 'ms', 'requestId', 'route', 'status', 'uid'])
  for (const banned of ['Bearer', 'sk-', 'apiKey', 'Authorization', 'password', 'content']) {
    assert.ok(!lines[0].includes(banned), `access log must not contain ${banned}`)
  }
})

test('cors: a foreign origin is rejected and nothing falls back to a wildcard', () => {
  const same = new Request('https://gemo.example/v1/models', {
    headers: { Origin: 'https://gemo.example' },
  })
  const foreign = new Request('https://gemo.example/v1/models', {
    headers: { Origin: 'https://attacker.example' },
  })
  assert.equal(cors.resolveCorsOrigin(same, []), 'https://gemo.example')
  assert.equal(cors.resolveCorsOrigin(foreign, []), null)
  assert.equal(cors.corsHeaders(null)['Access-Control-Allow-Origin'], undefined)
  assert.equal(cors.preflightResponse(null).status, 403)
  assert.equal(cors.preflightResponse('https://gemo.example').status, 204)
})

test('rate limit: a normal turn is never blocked, and a burst is', () => {
  rateLimit.resetRateLimits()
  const limit = rateLimit.resolveRateLimit(undefined)
  assert.equal(limit, 30)
  const now = 5_000_000
  // One chat turn = a handful of API calls (chat, quota, models, test).
  for (let i = 0; i < 10; i += 1) {
    assert.equal(rateLimit.checkRateLimit('uid:normal', limit, now + i).allowed, true)
  }
  let blocked = null
  for (let i = 0; i < 40 && !blocked; i += 1) {
    const result = rateLimit.checkRateLimit('uid:burst', limit, now + i)
    if (!result.allowed) blocked = result
  }
  assert.ok(blocked, 'a 40-request burst must be limited')
  assert.ok(blocked.retryAfterSeconds > 0 && blocked.retryAfterSeconds <= 60)
})

test('firebase bootstrap: keys stay in Worker secrets and never enter source or wrangler vars', () => {
  const firebase = readFileSync(join(root, 'src/services/auth/firebase.ts'), 'utf8')
  const wrangler = readFileSync(join(root, 'wrangler.jsonc'), 'utf8')
  const main = readFileSync(join(root, 'src/main.tsx'), 'utf8')
  const worker = readFileSync(join(root, 'worker/src/index.ts'), 'utf8')
  assert.ok(firebase.includes("apiKey: ''"), 'the client starts without a committed key')
  assert.ok(!/apiKey\s*:\s*['"][^'"]+['"]/.test(firebase), 'no hardcoded Firebase key remains')
  assert.ok(!/"FIREBASE_API_KEY"\s*:/.test(wrangler), 'wrangler vars must not contain the key')
  assert.ok(firebase.includes("fetch('/v1/firebase-config'"), 'the client fetches the key at runtime')
  assert.ok(main.includes('await initFirebaseConfig()'), 'bootstrap waits for runtime config')
  assert.ok(worker.includes("path === '/v1/firebase-config'"), 'the Worker exposes the runtime config route')
})
