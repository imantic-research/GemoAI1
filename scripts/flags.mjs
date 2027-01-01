#!/usr/bin/env node
/**
 * v3.9 — Feature flags CLI (أعلام الميزات من الخادم).
 *
 * The Worker's flag engine (worker/src/flags.ts) is maintained through
 * `GET/POST/DELETE /v1/admin/flags`, guarded by the ADMIN_TOKEN secret. This
 * script is the operator's front end for it. The app reads the evaluated flags
 * through `GET /v1/flags` (src/services/flags/remoteFlags.ts) and treats the
 * server value as an upper bound on each feature.
 *
 * Known flag ids (the ones the app bounds): memory, skills, web_search, auto_compact.
 *
 * Usage (ADMIN_TOKEN comes from the environment, never from the command line):
 *   GEMO_WORKER_URL=https://<worker-host> ADMIN_TOKEN=<secret> node scripts/flags.mjs list
 *   ... node scripts/flags.mjs set web_search --default true --value false --rollout 100
 *   ... node scripts/flags.mjs set memory --enabled false
 *   ... node scripts/flags.mjs set skills --countries IQ,JO --rollout 25
 *   ... node scripts/flags.mjs delete web_search
 *
 * Semantics (see evaluateFlag): everyone gets `value_default`; users matching
 * the targeting (uids / emails / countries) or inside the rollout percentage
 * get `value`. `--enabled false` is a kill switch: everyone gets `value_default`.
 * To turn a feature off for everyone: `set <id> --default false --value false --rollout 100`.
 */
const KNOWN_FLAGS = ['memory', 'skills', 'web_search', 'auto_compact']
const parseValue = (text) => {
  if (text === 'true') return true
  if (text === 'false') return false
  if (text !== '' && !Number.isNaN(Number(text))) return Number(text)
  return text
}

const parseArgs = (argv) => {
  const [command, id, ...rest] = argv
  const options = {}
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = rest[index + 1]
    if (next === undefined || next.startsWith('--')) options[key] = true
    else {
      options[key] = next
      index += 1
    }
  }
  return { command, id, options }
}

const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const main = async () => {
  const workerUrl = (process.env.GEMO_WORKER_URL ?? '').replace(/\/$/, '')
  const adminToken = process.env.ADMIN_TOKEN ?? ''
  if (!workerUrl) fail('GEMO_WORKER_URL is required (the Worker origin, e.g. https://gemo.example)')
  if (!adminToken) fail('ADMIN_TOKEN is required (the Worker secret; set it with `wrangler secret put ADMIN_TOKEN`)')

  const headers = { 'x-admin-token': adminToken, 'Content-Type': 'application/json' }
  const call = async (path, init) => {
    const method = init?.method ?? 'GET'
    const response = await fetch(`${workerUrl}${path}`, { ...init, headers })
    const body = await response.json().catch(() => null)
    if (!response.ok) {
      fail(`${method} ${path} → ${response.status}: ${body?.error?.message ?? response.statusText}`)
    }
    if (!body || typeof body !== 'object') {
      fail(`${method} ${path} → the host did not answer with the Worker API (is GEMO_WORKER_URL the Worker origin?)`)
    }
    return body
  }

  const { command, id, options } = parseArgs(process.argv.slice(2))
  if (command === 'list') {
    const { flags } = await call('/v1/admin/flags')
    if (!Array.isArray(flags) || flags.length === 0) {
      console.log('No flags configured. Every feature is governed by the local settings only.')
      return
    }
    for (const flag of flags) {
      const known = KNOWN_FLAGS.includes(flag.id) ? 'app-bounded' : 'unused by the app'
      console.log(
        `${flag.id}  enabled=${flag.enabled === 1}  default=${flag.value_default}  value=${flag.value ?? '—'}  ` +
          `rollout=${flag.rollout_percent}%  countries=${flag.target_countries ?? 'all'}  [${known}]`,
      )
    }
    return
  }

  if (command === 'set') {
    if (!id) fail('usage: set <id> [--default <json>] [--value <json>] [--enabled <bool>] [--rollout <0-100>] [--uids a,b] [--emails a@b] [--countries IQ,JO]')
    const body = { id }
    if (options.default !== undefined) body.value_default = JSON.stringify(parseValue(String(options.default)))
    if (options.value !== undefined) body.value = JSON.stringify(parseValue(String(options.value)))
    if (options.enabled !== undefined) body.enabled = options.enabled === 'true'
    if (options.rollout !== undefined) body.rollout_percent = Number(options.rollout)
    for (const [option, field] of [['uids', 'target_uids'], ['emails', 'target_emails'], ['countries', 'target_countries']]) {
      if (options[option] !== undefined) body[field] = String(options[option]).split(',').map((item) => item.trim()).filter(Boolean)
    }
    const { flag } = await call('/v1/admin/flags', { method: 'POST', body: JSON.stringify(body) })
    console.log(`updated ${flag.id}: enabled=${flag.enabled === 1} default=${flag.value_default} value=${flag.value ?? '—'} rollout=${flag.rollout_percent}%`)
    if (!KNOWN_FLAGS.includes(flag.id)) console.log(`note: "${flag.id}" is not bounded by the app (known: ${KNOWN_FLAGS.join(', ')})`)
    return
  }

  if (command === 'delete') {
    if (!id) fail('usage: delete <id>')
    const { removed } = await call(`/v1/admin/flags?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
    console.log(removed ? `deleted ${id}` : `${id} did not exist`)
    return
  }

  fail(`unknown command "${command ?? ''}" — use list | set | delete`)
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)))
