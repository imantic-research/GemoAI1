#!/usr/bin/env node
// verify-release.mjs — P0.5 (v0.7.0): سكربت تحقق النسخة.
//
// يفحص أن النسخة الرسمية (EXPECTED_VERSION) متطابقة في كل مكان يذكر النسخة،
// وأن ملفات الإصدارات القديمة المستبعدة غير موجودة. يخرج برمز غير صفري عند
// أول عدم تطابق، فيصلح للحوسبة المستمرة (CI) وللجذر المحلي.
//
//   node scripts/verify-release.mjs            # تحقق
//   EXPECTED_VERSION=0.7.1 node scripts/verify-release.mjs   # عند إصدار جديد

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// v0.9.0: the expected version comes from package.json, so the check can never
// drift behind the package (it was pinned to 0.7.0 while the package moved on).
const EXPECTED_VERSION =
  process.env.EXPECTED_VERSION ?? JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version

const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

let failures = 0
const check = (name, fn) => {
  try {
    fn()
    console.log(`  ok    ${name}`)
  } catch (error) {
    failures += 1
    console.error(`  FAIL  ${name}: ${error.message}`)
  }
}

console.log(`verify-release: expecting version ${EXPECTED_VERSION}\n`)

check('package.json version', () => {
  assert.equal(JSON.parse(read('package.json')).version, EXPECTED_VERSION)
})

check('package-lock.json version', () => {
  assert.equal(JSON.parse(read('package-lock.json')).version, EXPECTED_VERSION)
})

check('vite build id and shell meta match the package version', () => {
  // v3.4.0 — /version serves the Vite build stamp and the SPA compares it with
  // meta[name=application-version]; a stale pair shows a false update banner.
  assert.ok(
    read('vite.config.ts').includes(`const buildId = '${EXPECTED_VERSION}'`),
    'vite.config.ts buildId is stale'
  )
  assert.ok(
    read('index.html').includes(`name="application-version" content="${EXPECTED_VERSION}"`),
    'index.html application-version meta is stale'
  )
  assert.ok(read('wrangler.jsonc').includes(`"GEMO_VERSION": "${EXPECTED_VERSION}"`), 'wrangler.jsonc GEMO_VERSION is stale')
})

check('CHANGELOG.md has a current entry', () => {
  const changelog = read('CHANGELOG.md')
  const heading = new RegExp(`(^|\\n)#+[ #]*${EXPECTED_VERSION.replace(/\./g, '\\.')}[^0-9]`)
  assert.match(changelog, heading, `CHANGELOG.md has no entry for ${EXPECTED_VERSION}`)
})

check('README states the current version', () => {
  assert.ok(
    read('README.md').includes(`**Current version: ${EXPECTED_VERSION}**`),
    'README.md is missing the current-version line'
  )
})

check('README version claim matches the deployed worker route', () => {
  // worker /version reports GEMO_VERSION which deploy-prod.mjs reads from package.json
  const deployScript = read('scripts/deploy-prod.mjs')
  assert.ok(
    deployScript.includes("JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version"),
    'deploy-prod.mjs must keep reading the version from package.json'
  )
})

check('no stale release notes for old versions in docs/releases', () => {
  assert.equal(
    existsSync(resolve(root, 'docs/releases/README-v1.50.0.md')),
    false,
    'docs/releases/README-v1.50.0.md still exists (deleted in 0.7.0)'
  )
})

check('manifest and shell are renamed to Gemo AI', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'))
  assert.equal(manifest.name, 'Gemo AI')
  // v3.4.0 — was reading the stale duplicate src/index.html (deleted); Vite's shell is the root one.
  assert.ok(read('index.html').includes('<title>Gemo AI</title>'))
})

check('provider renamed: no "Claude Gemo IA" anywhere in src', () => {
  // v2.10 — the built-in provider name lives in providerRecord.ts since the
  // v2.9 provider-core refactor; the check follows the name, not the old file.
  const record = read('src/services/providers/providerRecord.ts')
  assert.ok(!record.includes("'Claude Gemo IA'"), 'the built-in provider still carries the old name')
  assert.ok(record.includes("'Gemo Cloud'"), 'the built-in provider is not named Gemo Cloud')
  const store = read('src/services/providers/store.ts')
  assert.ok(!store.includes("'Claude Gemo IA'"), 'the provider store still carries the old name')
})

check('skills: the 29 Claude/Superpowers seeds are gone', () => {
  const library = read('src/services/integrations/builtinSkillLibrary.ts')
  // LEGACY_CLAUDE_SKILL_IDS (purge list) يحتويها عمداً؛ البذور القديمة كانت
  // بصيغة {"id":"skill-…","name":"Claude API"} — نفحص أسماءها فقط.
  assert.ok(!/"name":"Claude API"/.test(library), 'Claude skill seeds still present')
  assert.ok(!library.includes('skill-mcp-builder"'), 'Superpowers skill seeds still present')
  const store = read('src/services/integrations/store.ts')
  assert.ok(!store.includes('anthropics/skills'), 'catalog comment still references Claude skills repos')
})

check('no leftover 1.x version strings in active config', () => {
  const wrangler = read('wrangler.jsonc')
  assert.doesNotMatch(wrangler, /"version"\s*:\s*"1\./, 'wrangler.jsonc declares a 1.x version')
  const manifest = read('public/manifest.webmanifest')
  assert.doesNotMatch(manifest, /"version"\s*:\s*"1\./, 'manifest declares a 1.x version')
})

if (failures > 0) {
  console.error(`\nverify-release: FAILED (${failures} check(s))`)
  process.exit(1)
}
console.log('\nverify-release: all checks passed')
