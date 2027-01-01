#!/usr/bin/env node
// v3.9 contract tests — remote feature flags (أعلام الميزات من الخادم).
//
// The Worker's flag engine (kill switch, targeting, rollout) behind
// `GET /v1/flags` had no consumer in the app. These tests pin the consumer:
//   1. the server's evaluated value is an upper bound — a feature it turns off
//      is off for the device whatever the local switch says;
//   2. flags the server never configured allow the feature (local settings win);
//   3. the last answer is cached on the device (the bound holds offline);
//   4. the tools registry honours the bound through the injected gate.
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const store = new Map()
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => void store.set(key, String(value)),
  removeItem: (key) => void store.delete(key),
  clear: () => store.clear(),
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const bundle = async (contents, tag) => {
  const result = await build({
    stdin: { contents, resolveDir: root, loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  })
  // A distinct suffix per build gives every bundle its own module instance.
  return import(`data:text/javascript;base64,${Buffer.from(`${result.outputFiles[0].text}\n// ${tag}`).toString('base64')}`)
}

const flagsPath = resolve(root, 'src/services/flags/remoteFlags.ts').replace(/\\/g, '/')
const registryPath = resolve(root, 'src/services/tools/core/registry.ts').replace(/\\/g, '/')
const promptPath = resolve(root, 'src/services/tools/core/prompt.ts').replace(/\\/g, '/')

const serverAnswer = {
  flags: [
    { id: 'memory', value: false, reason: 'kill_switch', rolloutPercent: 100, enabled: false },
    { id: 'web_search', value: true, reason: 'rollout', rolloutPercent: 100, enabled: true },
    { id: 'auto_compact', value: false, reason: 'default', rolloutPercent: 25, enabled: true },
    { id: 'not_a_known_flag', value: false, reason: 'kill_switch' },
  ],
}

const stubFetch = (answer, calls) => {
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} })
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
}

test('v3.9 remote flags: the server value is an upper bound; unknown flags allow', async () => {
  const calls = []
  stubFetch(serverAnswer, calls)
  const flags = await bundle(`export * from '${flagsPath}'`, 'flags-1')
  assert.equal(flags.remoteAllowed('memory'), true, 'before the first answer nothing is bounded')
  await flags.refreshRemoteFlags()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/v1/flags')
  assert.equal(flags.remoteAllowed('memory'), false, 'a server kill switch turns memory off')
  assert.equal(flags.remoteFlagState('memory').reason, 'kill_switch')
  assert.equal(flags.remoteAllowed('web_search'), true)
  assert.equal(flags.remoteAllowed('auto_compact'), false, 'outside the rollout the default value applies')
  assert.equal(flags.remoteAllowed('skills'), true, 'a flag the server never configured allows the feature')
  assert.deepEqual([...flags.REMOTE_FLAG_IDS], ['memory', 'skills', 'web_search', 'auto_compact'], 'only flags with a real consumer are known')
  assert.equal(flags.remoteFlagState('not_a_known_flag'), null, 'unknown ids are ignored')

  // Concurrent refreshes share one request; a failing refresh keeps the last answer.
  await Promise.all([flags.refreshRemoteFlags(), flags.refreshRemoteFlags()])
  assert.equal(calls.length, 2, 'two concurrent calls → one request')
  globalThis.fetch = async () => new Response('nope', { status: 503 })
  await flags.refreshRemoteFlags()
  assert.equal(flags.remoteAllowed('memory'), false, 'a failed refresh keeps the last good answer')
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch')
  }
  await flags.refreshRemoteFlags()
  assert.equal(flags.remoteAllowed('auto_compact'), false)
})

test('v3.9 remote flags: the last answer is cached on the device and read back after a reload', async () => {
  store.clear()
  const first = await bundle(`export * from '${flagsPath}'`, 'flags-2a')
  stubFetch(serverAnswer, [])
  await first.refreshRemoteFlags()
  assert.ok(store.has('chat-demo:remote-flags'), 'persisted')

  // A fresh module instance (what a reload creates) starts from the cache.
  globalThis.fetch = async () => {
    throw new TypeError('offline')
  }
  const reloaded = await bundle(`export * from '${flagsPath}'`, 'flags-2b')
  assert.equal(reloaded.remoteAllowed('memory'), false, 'the bound still holds offline')
  assert.equal(reloaded.remoteAllowed('web_search'), true)
  assert.ok(reloaded.useRemoteFlags.getState().loadedAt > 0)
  // Corrupt storage never throws at load.
  store.set('chat-demo:remote-flags', '{not json')
  const corrupt = await bundle(`export * from '${flagsPath}'`, 'flags-2c')
  assert.equal(corrupt.remoteAllowed('memory'), true)
})

test('v3.9 remote flags: the tools registry honours the bound through the injected gate', async () => {
  const calls = []
  stubFetch(serverAnswer, calls)
  const spa = await bundle(
    `export * from '${registryPath}'; export * from '${promptPath}'; export { refreshRemoteFlags, remoteAllowed, useRemoteFlags } from '${flagsPath}'`,
    'registry-1'
  )
  const names = () => spa.runtimeFacts({}, 'all').available.map((tool) => tool.name)
  assert.ok(names().includes('web_search'), 'web tools are declared before any answer')
  assert.ok(names().includes('memory_save'))

  await spa.refreshRemoteFlags()
  let available = names()
  assert.equal(available.includes('web_search'), true, 'web_search is allowed by the server')
  assert.equal(available.includes('web_open'), true)
  assert.equal(available.includes('memory_save'), false, 'memory tools are not declared under the kill switch')
  assert.equal(available.includes('memory_search'), false)
  assert.equal(spa.runtimeFacts({}, 'web').available.length, 4, 'web scope still declares its four tools')

  // A server that turns web search off hides every web tool from the model.
  spa.useRemoteFlags.setState({
    loadedAt: Date.now(),
    flags: { web_search: { id: 'web_search', allowed: false, reason: 'kill_switch', rolloutPercent: 100 } },
  })
  available = names()
  for (const name of ['web_search', 'web_open', 'web_download', 'http_request']) {
    assert.equal(available.includes(name), false, `${name} is not declared when the server disables web search`)
  }
  assert.equal(spa.runtimeFacts({}, 'web').available.length, 0)
  assert.equal(spa.buildToolUseDirective({}, 'web'), '', 'no web directive without web tools')

  // Removing the gate (another host embedding the registry) restores everything.
  spa.setRemoteFlagGate(null)
  assert.equal(names().includes('memory_save'), true)
})
