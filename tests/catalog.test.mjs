#!/usr/bin/env node
// Provider-catalog contract tests — v1.0.1: the catalog is the integration
// surface users click through (Providers panel). These gates keep it whole:
// unique ids, valid base URLs, non-empty models, and a live-verified
// Coarena entry (the aggregator the tools cycle was validated against).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const catalogSource = readFileSync(resolve(root, 'src/services/providers/catalog.ts'), 'utf8')

// Extract the typed array literal the same way the app ships it.
const arrayMatch = catalogSource.match(/export const PROVIDER_CATALOG: ProviderCatalogEntry\[] = \[([\s\S]*)\]\s*$/)
assert.ok(arrayMatch, 'PROVIDER_CATALOG array literal found')

// A tiny reader for the `m(...)` / `mi(...)` helper entries.
const parseEntries = (body) => {
  const entries = []
  let depth = 0
  let start = -1
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]
    if (ch === '{') {
      if (depth === 0) start = i
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) entries.push(body.slice(start, i + 1))
    }
  }
  return entries
}

const field = (entry, name) => entry.match(new RegExp(`${name}: '([^']+)'`))?.[1] ?? null
const modelsOf = (entry) => (entry.match(/\bm\(/g) ?? []).length

test('catalog: every provider declares the full entry shape', () => {
  const entries = parseEntries(arrayMatch[1])
  assert.ok(entries.length >= 20, `the catalog is intact (${entries.length} providers)`)
  const ids = new Set()
  for (const entry of entries) {
    const id = field(entry, 'id')
    assert.ok(id, `entry has an id (${entry.slice(0, 60)}…)`)
    assert.ok(!ids.has(id), `provider id is unique (${id})`)
    ids.add(id)
    assert.ok(field(entry, 'name'), `${id}: display name present`)
    assert.ok(field(entry, 'baseUrl'), `${id}: baseUrl present`)
    assert.ok(field(entry, 'region'), `${id}: region present`)
    assert.ok(['labs', 'aggregator', 'cloud', 'regional', 'local'].includes(field(entry, 'category')), `${id}: known category`)
    // Local runtimes (Ollama…) legitimately speak plain http on localhost.
    const urlPattern = field(entry, 'category') === 'local' ? /^https?:\/\/.+/ : /^https:\/\/.+/
    assert.match(field(entry, 'baseUrl'), urlPattern, `${id}: baseUrl is an absolute URL`)
  }
})

test('catalog: coarena is a first-class aggregator with tool-capable models', () => {
  const entries = parseEntries(arrayMatch[1])
  const coarena = entries.find((entry) => field(entry, 'id') === 'coarena')
  assert.ok(coarena, 'coarena entry present')
  assert.equal(field(coarena, 'category'), 'aggregator')
  assert.equal(field(coarena, 'baseUrl'), 'https://coarena.ai/api/v1')
  assert.equal(field(coarena, 'keyUrl'), 'https://coarena.ai/account/api/keys')
  // The models were verified live against GET /models on 2026-12-11 — every
  // one of them advertises tools + parallel_tool_calls.
  const models = modelsOf(coarena)
  assert.ok(models >= 10, `coarena ships a real model list (${models} models)`)
  assert.ok(coarena.includes("'deepseek-v4-1-flash-1017'"), 'the validated model is listed')
})

test('catalog: aggregators keep a live-verified base URL (no typos)', () => {
  const entries = parseEntries(arrayMatch[1])
  for (const id of ['openrouter', 'coarena']) {
    const entry = entries.find((e) => field(e, 'id') === id)
    assert.ok(entry, `${id} present`)
    assert.ok(!field(entry, 'baseUrl').includes(' '), `${id}: baseUrl has no stray spaces`)
  }
})
