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

test('vite config is native-loader safe and Node-version independent: no __dirname', () => {
  const viteConfig = readFileSync(resolve(root, 'vite.config.ts'), 'utf8')
  // Code usage only — the explanatory comment may name both identifiers.
  const code = viteConfig.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  assert.equal(/\b__dirname\b/.test(code), false, '__dirname is rejected by the native config loader')
  assert.equal(/import\.meta\.dirname/.test(code), false, 'import.meta.dirname needs Node >= 20.11; derive the path from import.meta.url instead')
  assert.ok(viteConfig.includes('fileURLToPath(new URL(\'.\', import.meta.url))'), 'project dir derives from import.meta.url')
})

test('bun.lock is in sync with package.json so Workers Builds (bun, frozen lockfile in CI) cannot fail at install', () => {
  // v3.5.0 root cause of the failing Cloudflare builds: the repo ships both
  // package-lock.json and bun.lock; Workers Builds picks Bun because bun.lock
  // exists and freezes the lockfile in CI. A stale bun.lock then fails in
  // seconds with "lockfile had changes, but lockfile is frozen".
  // bun.lock is Bun's text lockfile (JSON with trailing commas) — parse tolerantly.
  const bunLockText = readFileSync(resolve(root, 'bun.lock'), 'utf8')
  const bunLock = JSON.parse(bunLockText.replace(/,(\s*[}\]])/g, '$1'))
  const rootPkg = bunLock.workspaces?.[''] ?? {}
  for (const field of ['dependencies', 'devDependencies']) {
    assert.deepEqual(rootPkg[field], pkg[field], `bun.lock ${field} differs from package.json — run: bun install`)
  }
  assert.deepEqual(bunLock.overrides, pkg.overrides, 'bun.lock overrides differ from package.json — run: bun install')
})
