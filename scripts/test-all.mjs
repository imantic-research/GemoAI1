#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const suites = [
  ['test:v157-contract', 'scripts/test-v157-tool-contract.mjs'],
  ['test:v157-phases', 'scripts/test-v157-stream-phases.mjs'],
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
  ['test:audit', 'scripts/test-v1182-audit.mjs'],
  ['test:thinking', 'scripts/test-v1183-thinking.mjs'],
  ['test:v1184-request', 'scripts/test-v1184-request.mjs'],
  ['test:v1184-providers', 'scripts/test-v1184-providers.mjs'],
  ['test:v1184-streaming', 'scripts/test-v1184-streaming.mjs'],
  ['test:v1184-cloudexec', 'scripts/test-v1184-cloudexec.mjs'],
  ['test:v1184-memory', 'scripts/test-v1184-memory-agent.mjs'],
  ['test:v1184-integration', 'scripts/test-v1184-integration.mjs'],
  ['test:security', 'scripts/test-security-permissions.mjs'],
  ['test:rootfix', 'scripts/test-v1184x-rootfix.mjs'],
  ['test:project', 'scripts/test-v1190-project.mjs'],
  ['test:local-backend', 'scripts/test-local-backend-live.mjs'],
  ['test:image-router', 'scripts/test-v1190-image-router.mjs'],
  ['test:capability', 'scripts/test-v11901-capability-intelligence.mjs'],
  ['test:execution-integrity', 'scripts/test-v1200-execution-integrity.mjs'],
  ['test:v1201-capability', 'scripts/test-v1201-capability-routing.mjs'],
  ['test:v1201-chat', 'scripts/test-v1201-chat-reliability.mjs'],
  ['test:v1201-agent', 'scripts/test-v1201-agent-integrity.mjs'],
  ['test:activity', 'scripts/test-v1210-activity.mjs'],
  ['test:v1220', 'scripts/test-v1220-root-repairs.mjs'],
  ['test:v1221', 'scripts/test-v1221-risk-rejection.mjs'],
  ['test:v1222', 'scripts/test-v1222-vision-mode.mjs'],
  ['test:v1223', 'scripts/test-v1223-sidebar-mode.mjs'],
  ['test:v1224', 'scripts/test-v1224-restore-nav.mjs'],
  ['test:v1230-preview', 'scripts/test-v1230-preview.mjs'],
  ['test:v1230-orchestration', 'scripts/test-v1230-orchestration.mjs'],
  ['test:v1230-evolution', 'scripts/test-v1230-evolution.mjs'],
  ['test:v1240-governance', 'scripts/test-v1240-governance.mjs'],
  ['test:v1241-reliability', 'scripts/test-v1241-reliability.mjs'],
  ['test:v1250-autonomy', 'scripts/test-v1250-autonomy.mjs'],
  ['test:v1260-media', 'scripts/test-v1260-media-quality.mjs'],
  ['test:v142-tokens', 'scripts/test-v142-tokens.mjs'],
  ['test:v143', 'scripts/test-v143.mjs'],
  ['test:v145', 'scripts/test-v145.mjs'],
  ['test:v146', 'scripts/test-v146.mjs'],
  ['test:v147', 'scripts/test-v147.mjs'],
  ['test:v149', 'scripts/test-v149.mjs'],
]

console.log('=== Gemo v1.22.3 acceptance gate — full suite run ===\n')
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
console.log(`ALL ${suites.length} SUITES GREEN — baseline 221 + v1.18.0 suites + golden traces + idb store + v1.18.2 root audit + v1.18.3 thinking enforcement + v1.18.4 request integrity + provider intelligence + streaming reliability + cloud execution foundation + memory & agent intelligence + integration + v1.18.4.1 permission security + root fixes + v1.19.0 project intelligence & dev loop + live local process backend + v1.19.0.1 image router + v1.19.0.1 capability intelligence`)
