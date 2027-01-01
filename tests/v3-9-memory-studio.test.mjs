#!/usr/bin/env node
/**
 * Memory Studio contract — ChatGPT-style Markdown summary view.
 * Verifies Memory renders only the clean Markdown summary surface + master toggle
 * + quiet Copy / Clear all actions, without the removed bank browser clutter.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { transformSync } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const loadTs = async (rel) => {
  const { code } = transformSync(read(rel), {
    loader: 'ts',
    format: 'esm',
    target: 'node20',
  })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}
const summary = await loadTs('src/services/memory/summaryMarkdown.ts')

test('memory studio: renders clean Markdown summary surface without bank browser clutter', () => {
  const tsx = read('src/components/settings/MemoryStudio.tsx')
  assert.ok(tsx.includes('<Markdown'), 'renders Markdown summary')
  assert.ok(tsx.includes('buildMemorySummaryMarkdown'), 'uses pure summaryMarkdown builder')
  assert.ok(tsx.includes('Switch'), 'keeps master Memory toggle')
  assert.ok(tsx.includes('clearAllMemory'), 'keeps Clear all action')
  assert.ok(!tsx.includes('bankSearch'), 'search bar removed')
  assert.ok(!tsx.includes('bankChips'), 'category filter chips removed')
  assert.ok(!tsx.includes('statsBar'), 'stats pills removed')
  assert.ok(!tsx.includes('MemoryActivityLog'), 'activity log clutter removed')
  assert.ok(!tsx.includes('addMemoryDetailed'), 'no manual add form')
})

test('memory studio: stylesheet stays minimal, RTL-safe, and respects motion-off', () => {
  const css = read('src/components/settings/MemoryStudio.module.css')
  assert.ok(css.includes('.summarySurface'), 'summary surface exists')
  assert.ok(css.includes('body.motion-off'), 'respects motion-off switch')
  assert.ok(!css.includes('prefers-reduced-motion: reduce'), 'no OS lock overrides Settings Reduce Motion')
})

test('memory studio: summary builder synthesizes clean paragraphs and filters expired/superseded', () => {
  const md = summary.buildMemorySummaryMarkdown(
    [
      {
        id: 'old',
        content: 'Uses old tool',
        category: 'workflow',
        createdAt: 1,
        lastUsedAt: 1,
        useCount: 1,
        baseScore: 0.5,
        source: 'user',
        supersededBy: 'new',
      },
      {
        id: 'new',
        content: 'Uses Vite and TypeScript',
        category: 'workflow',
        createdAt: 2,
        lastUsedAt: 2,
        useCount: 1,
        baseScore: 0.8,
        source: 'user',
      },
    ],
    [],
    { enabled: true, now: 1000 }
  )
  assert.match(md, /Uses Vite and TypeScript/)
  assert.doesNotMatch(md, /Uses old tool/)
})
