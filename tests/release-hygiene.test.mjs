#!/usr/bin/env node
// v3.4.0 — dependency hygiene guards: the fixes below are easy to undo by a
// careless `npm install` or a version-range edit, so they are pinned by test.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'))

// 0.x packages move breaking changes in the minor slot, so compare (major, minor).
const semverTuple = (range) => {
  const m = range.match(/(\d+)\.(\d+)/) ?? ['0', '0', '0']
  return [Number(m[1]), Number(m[2])]
}
const atLeast = (range, majorAtLeast, minorAtLeast) => {
  const [maj, min] = semverTuple(range)
  return maj > majorAtLeast || (maj === majorAtLeast && min >= minorAtLeast)
}

test('katex override: no vulnerable nested katex@0.16 copy under the LLM-math extension', () => {
  assert.ok(pkg.overrides?.katex, 'package.json pins a tree-wide katex override')
  assert.equal(
    Object.hasOwn(lock.packages, 'node_modules/micromark-extension-llm-math/node_modules/katex'),
    false,
    'lockfile must not contain a second, older katex under micromark-extension-llm-math'
  )
  assert.ok(atLeast(lock.packages['node_modules/katex'].version, 0, 19), 'root katex is 0.19+')
})

test('esbuild satisfies Vite 8 peerOptional range so npm install never hits ERESOLVE', () => {
  const esbuildRange = pkg.devDependencies.esbuild
  assert.ok(atLeast(esbuildRange, 0, 27), `esbuild range ${esbuildRange} is below vite 8's peer range`)
  const viteEntry = lock.packages['node_modules/vite']
  assert.ok(viteEntry, 'vite is in the lockfile')
})

test('vite config is native-loader safe: no __dirname in vite.config.ts', () => {
  const viteConfig = readFileSync(resolve(root, 'vite.config.ts'), 'utf8')
  assert.equal(viteConfig.includes('__dirname'), false, 'use import.meta.dirname (Vite native config loader)')
  assert.ok(viteConfig.includes('import.meta.dirname'))
})
