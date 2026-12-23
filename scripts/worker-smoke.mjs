#!/usr/bin/env node
/**
 * Real Worker runtime smoke test (audit phase 7).
 *
 * Runs worker/src/index.ts inside `wrangler dev` (workerd — the production
 * runtime family) and sends real HTTP requests through the Worker fetch
 * handler: routing, CORS, security headers, auth failure, SSRF guard, admin
 * guard and real provider connectivity via /v1/provider-test.
 *
 * The config file written to a temp dir contains only placeholders. Secrets
 * are loaded by wrangler from the existing `.env.local` (or an env file passed
 * as the first argument) and are never printed by this script.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const envFile = process.argv[2] ?? (existsSync(join(root, '.env.local')) ? join(root, '.env.local') : null)
const port = Number(process.env.GEMO_WORKER_SMOKE_PORT ?? 8791)
const base = `http://127.0.0.1:${port}`
const workDir = mkdtempSync(join(tmpdir(), 'gemo-worker-smoke-'))
const configPath = join(workDir, 'wrangler.jsonc')
const stateDir = join(workDir, 'state')

writeFileSync(
  configPath,
  JSON.stringify(
    {
      name: 'gemo-worker-smoke',
      main: join(root, 'worker/src/index.ts'),
      compatibility_date: '2025-05-01',
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'gemo-worker-smoke-db',
          database_id: '00000000-0000-0000-0000-000000000000',
        },
      ],
      vars: {
        FIREBASE_PROJECT_ID: 'gemo-test',
        FIREBASE_API_KEY: 'invalid-test-key',
        GEMO_BASE_URL: process.env.GEMO_BASE_URL ?? 'https://api-inference.modelscope.ai/v1',
        GEMO_VERSION: '2.26.0',
      },
    },
    null,
    2,
  ),
)

const args = [
  'wrangler',
  'dev',
  '-c',
  configPath,
  '--ip',
  '127.0.0.1',
  '--port',
  String(port),
  '--local',
  '--persist-to',
  stateDir,
  '--show-interactive-dev-session=false',
  '--log-level=error',
]
if (envFile) args.push('--env-file', envFile)

const child = spawn('npx', args, {
  cwd: root,
  detached: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
})
let logs = ''
child.stdout.on('data', (chunk) => {
  logs += String(chunk)
})
child.stderr.on('data', (chunk) => {
  logs += String(chunk)
})

const results = []
const record = (name, ok, detail = '', skipped = false) => {
  results.push({ name, ok, detail, skipped })
  console.log(`${skipped ? 'SKIP' : ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
const check = (name, condition, detail = '') => record(name, Boolean(condition), detail)

const stop = async () => {
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      /* already gone */
    }
  }
  await new Promise((resolveStop) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
      resolveStop()
    }, 2_000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolveStop()
    })
  })
  rmSync(workDir, { recursive: true, force: true })
}

const waitHealthy = async () => {
  const deadline = Date.now() + 45_000
  for (;;) {
    if (child.exitCode !== null) throw new Error(`wrangler exited early:\n${logs.slice(-2000)}`)
    try {
      const response = await fetch(`${base}/healthz`)
      if (response.ok) return
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) throw new Error(`wrangler did not become ready:\n${logs.slice(-2000)}`)
    await new Promise((r) => setTimeout(r, 250))
  }
}

const request = async (path, init = {}) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 25_000)
  try {
    return await fetch(`${base}${path}`, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

const apiKey = process.env.GEMO_API_KEY ?? ''
const providerBaseUrl = process.env.GEMO_BASE_URL ?? 'https://discovery-api.intern-ai.org.cn/v1'

try {
  await waitHealthy()

  const health = await request('/healthz')
  const healthBody = await health.json()
  check('GET /healthz → 200 {ok:true}', health.status === 200 && healthBody.ok === true, String(health.status))
  check(
    'security headers on responses',
    health.headers.get('x-content-type-options') === 'nosniff' &&
      health.headers.get('x-frame-options') === 'DENY' &&
      health.headers.get('cross-origin-resource-policy') === 'same-origin' &&
      Boolean(health.headers.get('x-request-id')),
  )

  const version = await request('/version')
  const versionBody = await version.json()
  check(
    'GET /version → identity from env',
    version.status === 200 &&
      versionBody.name === 'gemo-chat' &&
      versionBody.version === '2.26.0' &&
      versionBody.runtime === 'workers',
    `${versionBody.name}@${versionBody.version}`,
  )

  const modelsNoAuth = await request('/v1/models')
  const modelsNoAuthBody = await modelsNoAuth.json().catch(() => null)
  check(
    'GET /v1/models without auth → 401 auth_session',
    modelsNoAuth.status === 401 && modelsNoAuthBody?.error?.type === 'auth_session',
    String(modelsNoAuth.status),
  )

  const foreignPreflight = await request('/v1/models', {
    method: 'OPTIONS',
    headers: { Origin: 'https://attacker.example', 'Access-Control-Request-Method': 'GET' },
  })
  check('CORS preflight from foreign origin → 403', foreignPreflight.status === 403, String(foreignPreflight.status))
  const samePreflight = await request('/v1/models', {
    method: 'OPTIONS',
    headers: { Origin: base, 'Access-Control-Request-Method': 'GET' },
  })
  check('CORS preflight from same origin → 204', samePreflight.status === 204, String(samePreflight.status))

  const unknown = await request('/v1/does-not-exist')
  const unknownBody = await unknown.json().catch(() => null)
  check(
    'GET /v1/does-not-exist → 404 not_found',
    unknown.status === 404 && unknownBody?.error?.type === 'not_found',
    String(unknown.status),
  )

  const adminNoToken = await request('/v1/admin/flags')
  check('GET /v1/admin/flags without token → 403 forbidden', adminNoToken.status === 403, String(adminNoToken.status))

  const badProvider = await request('/v1/provider-test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base_url: 'https://127.0.0.1', api_key: 'k' }),
  })
  const badProviderBody = await badProvider.json()
  check(
    'POST /v1/provider-test SSRF guard → 400',
    badProvider.status === 400 && /public https/.test(badProviderBody.error),
    String(badProvider.status),
  )

  const badChat = await request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  })
  const badChatBody = await badChat.json().catch(() => null)
  check(
    'POST /v1/chat/completions without auth → 401',
    badChat.status === 401 && badChatBody?.error?.type === 'auth_session',
    String(badChat.status),
  )

  const invalidToken = await request('/v1/models', {
    headers: { Authorization: 'Bearer definitely-not-a-valid-firebase-token' },
  })
  const invalidBody = await invalidToken.json().catch(() => null)
  check(
    'GET /v1/models with invalid token → 401 (real Firebase lookup fails)',
    invalidToken.status === 401 && invalidBody?.error?.type === 'auth_session',
    String(invalidToken.status),
  )

  if (!apiKey) {
    record('POST /v1/provider-test live provider connectivity (real workerd fetch)', true, 'GEMO_API_KEY is not set', true)
  } else {
    const live = await request('/v1/provider-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_url: providerBaseUrl, api_key: apiKey, mode: 'models' }),
    })
    const liveBody = await live.json().catch(() => null)
    check(
      'POST /v1/provider-test live provider connectivity (real workerd fetch)',
      live.status === 200 && liveBody?.ok === true && Array.isArray(liveBody?.models) && liveBody.models.length > 0,
      liveBody?.ok ? `${liveBody.models.length} models` : `status ${liveBody?.status ?? live.status}`,
    )
  }
} catch (error) {
  record('worker runtime smoke', false, error instanceof Error ? error.message : String(error))
} finally {
  await stop()
}

const failed = results.filter((item) => !item.ok)
const skipped = results.filter((item) => item.skipped)
console.log(
  `\n${results.length - failed.length - skipped.length}/${results.length - skipped.length} worker runtime checks passed` +
    (skipped.length > 0 ? ` (${skipped.length} skipped)` : ''),
)
if (failed.length > 0) {
  console.error('Failed:', failed.map((item) => item.name).join('; '))
  process.exitCode = 1
}
