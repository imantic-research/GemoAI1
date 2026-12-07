#!/usr/bin/env node
/**
 * Unit-test helper (item 60): compile the pure modules with the project's tsc
 * and import the real output — tests exercise `src/` itself, never a copy.
 *
 * Only dependency-free modules belong here: no React, no zustand, no browser
 * globals. Worker helpers that use Request/Response get `--lib dom`.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const outDir = '/tmp/gemo-unit-tests'

const sources = [
  'worker/src/cors.ts',
  'worker/src/rateLimit.ts',
  'worker/src/observability.ts',
  'src/services/agent/jsonRepair.ts',
  // v1.58.0: text tool-call scanner — fence formats D/E/F (production leak root fix)
  'src/services/agent/textToolCall.ts',
  // v0.6.0 (Issue 1/3 fixes): trail pairing sanitizer + artifact intent classifier
  'src/services/agent/contextCompact.ts',
  'src/services/agent/toolContract.ts',
  'src/services/agent/tokenEstimate.ts',
  // v1.53.0: one engine — the request decides chat vs agent (no mode toggle)
  'src/services/chat/engineRouting.ts',
  // ---------- v1.57.0：streamPhases 纯函数层（watchdog / step budget — Node 可测） ----------
  'src/services/chat/store/streamPhases.ts',
  'src/services/api/retryAfter.ts',
  'src/services/api/compatibility.ts',
  'src/services/api/sse.ts',
  'src/services/agent/toolCallAggregator.ts',
  'src/services/providers/capabilityCache.ts',
  'src/services/providers/fallbackSelection.ts',
  // ambient 声明（__API_ORIGIN__ —— engineRouting 传递依赖 api/client）
  'src/env.d.ts',
]

let built = false

export const buildUnits = () => {
  if (built) return outDir
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    [
      'tsc',
      '--ignoreConfig',
      ...sources,
      '--outDir',
      outDir,
      '--module',
      'esnext',
      '--target',
      'es2022',
      '--moduleResolution',
      'bundler',
      '--lib',
      'es2022,dom',
      '--skipLibCheck',
    ],
    { cwd: root, stdio: 'pipe' },
  )
  built = true
  return outDir
}

export const loadUnit = async (name) => {
  buildUnits()
  const modulePath = resolve(outDir, `${name}.js`)
  if (!existsSync(modulePath)) {
    throw new Error(`compiled module missing: ${modulePath}`)
  }
  return import(`file://${modulePath}`)
}
