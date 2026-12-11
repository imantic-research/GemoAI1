#!/usr/bin/env node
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
  'src/services/tools/jsonRepair.ts',
  'src/services/tools/textToolCall.ts',
  'src/services/tools/contextCompact.ts',
  'src/services/tools/toolContract.ts',
  'src/services/tools/tokenEstimate.ts',
  'src/services/chat/engineRouting.ts',
  'src/services/chat/contextPlan.ts',
  'src/services/policy/responsePolicy.ts',
  'src/services/policy/prompt/modules.ts',
  'src/services/policy/prompt/compose.ts',
  'src/services/policy/prompt/responseShape.ts',
  'src/services/chat/store/streamPhases.ts',
  'src/services/api/retryAfter.ts',
  'src/services/api/compatibility.ts',
  'src/services/api/sse.ts',
  'src/services/tools/toolCallAggregator.ts',
  'src/services/providers/capabilityCache.ts',
  'src/services/providers/fallbackSelection.ts',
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
