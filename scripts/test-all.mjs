#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Live suites only. The per-release historical scripts (test-v*, e2e-v*,
// diag-v*, screenshots-v*, probe-v*, verify-v*) were deleted in the test
// cleanup round; every entry here is version-independent.
const suites = [
  ['test:tools', 'scripts/test-tools.mjs'],
  ['test:prompts', 'scripts/test-prompts.mjs'],
  ['test:policy', 'scripts/test-policy.mjs'],
  ['test:memory', 'scripts/test-memory.mjs'],
  ['test:core', 'scripts/test-core.mjs'],
  ['test:memory2', 'scripts/test-memory2.mjs'],
  ['test:chat-intel', 'scripts/test-chat-intel.mjs'],
  ['test:agent2', 'scripts/test-agent2.mjs'],
  ['test:tools2', 'scripts/test-tools2.mjs'],
  ['test:evolution', 'scripts/test-evolution.mjs'],
  ['test:golden', 'scripts/test-golden-traces.mjs'],
  ['test:idb', 'scripts/test-idb.mjs'],
  ['test:security', 'scripts/test-security-permissions.mjs'],
  ['test:local-backend', 'scripts/test-local-backend-live.mjs'],
]

console.log('=== Gemo acceptance gate — live suite run ===\n')
const failed = []
for (const [name, script] of suites) {
  process.stdout.write(`▶ ${name.padEnd(16)}`)
  try {
    const out = execFileSync('node', [resolve(root, script)], { cwd: root, encoding: 'utf8', timeout: 300_000 })
    const summary = out.split('\n').filter((l) => /PASS\s*\/|PASS \//.test(l) && /===/.test(l)).pop() ?? 'ok'
    console.log(`OK  ${summary.trim()}`)
  } catch (err) {
    const out = `${err.stdout ?? ''}${err.stderr ?? ''}`
    console.log('FAILED')
    console.log(out.split('\n').filter((l) => l.startsWith('FAIL')).slice(0, 5).join('\n'))
    failed.push(name)
  }
}

console.log('\n=== GATE RESULT ===')
if (failed.length > 0) {
  console.log(`FAILED suites: ${failed.join(', ')}`)
  process.exit(1)
}
console.log(`ALL ${suites.length} LIVE SUITES GREEN`)
