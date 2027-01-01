#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * v2.2.0-update (R3) — نفس جذر سباق CI في scripts/unit-build.mjs:
 * `node --test` يشغّل ملفات الاختبار بالتوازي؛ ملفان أو أكثر كانا
 * يمسحان ويعيدان بناء نفس المجلد المشترك `/tmp/gemo-unit-tests`
 * (rmSync كامل ثم إعادة كتابة) — عملية قد تستورد وحدة لحظة مسحها
 * بواسطة العملية الأخرى. مجلد لكل عملية (PID) يلغي المشاركة جذريًا.
 */
export const outDir = `/tmp/gemo-unit-tests-${process.pid}`

process.on('exit', () => {
  try {
    rmSync(outDir, { recursive: true, force: true })
  } catch {
  }
})

const sources = [
  'worker/src/worker-env.d.ts',
  'worker/src/limits.ts',
  'worker/src/abort.ts',
  'worker/src/env.ts',
  'worker/src/rateLimit.ts',
  'worker/src/guestCredential.ts',
  'worker/src/auth.ts',
  'worker/src/http.ts',
  'worker/src/cors.ts',
  'worker/src/upstream.ts',
  'worker/src/observability.ts',
  'worker/src/errors.ts',
  'worker/src/providerTest.ts',
  'worker/src/frames.ts',
  'worker/src/models.ts',
  'worker/src/quota.ts',
  'worker/src/flags.ts',
  'worker/src/browserRun.ts',
  'worker/src/chat.ts',
  'worker/src/index.ts',
  'worker/src/routes/account.ts',
  'worker/src/routes/guest.ts',
  'worker/src/routes/adminFlags.ts',
  'worker/src/routes/browser.ts',
  'worker/src/routes/search.ts',
  'src/services/tools/jsonRepair.ts',
  'src/services/chat/interactive.ts',
  'src/services/tools/contextCompact.ts',
  'src/services/tools/tokenEstimate.ts',
  'src/services/tools/core/types.ts',
  'src/services/tools/core/validation.ts',
  'src/services/tools/core/result.ts',
  'src/services/tools/core/security.ts',
  'src/services/tools/core/stepFactory.ts',
  'src/services/tools/core/registry.ts',
  'src/services/tools/core/executor.ts',
  'src/services/tools/core/prompt.ts',
  'src/services/tools/catalog/web.ts',
  'src/services/tools/catalog/memory.ts',
  'src/services/tools/catalog/skills.ts',
  'src/services/tools/catalog/compact.ts',
  'src/services/chat/contextPlan.ts',
  'src/services/attachments.ts',
  'src/components/files/filePreviewState.ts',
  'src/services/chat/historyDigest.ts',
  'src/services/markdown/parse.ts',
  'src/services/policy/responsePolicy.ts',
  'src/services/policy/prompt/modules.ts',
  'src/services/policy/prompt/compose.ts',
  'src/services/policy/prompt/responseShape.ts',
  'src/services/chat/store/streamPhases.ts',
  'src/services/chat/messageWindow.ts',
  'src/services/chat/streamSnapshot.ts',
  'src/services/api/retryAfter.ts',
  'src/services/api/compatibility.ts',
  'src/services/api/requestPriority.ts',
  'src/services/chat/backgroundWork.ts',
  'src/services/tokens/registry.ts',
  'src/services/tokens/adaptiveBudget.ts',
  'src/services/tokens/requestParams.ts',
  'src/services/tokens/usageTracker.ts',
  'src/services/tokens/concurrency.ts',
  'src/services/tokens/contextWindow.ts',
  'src/services/tokens/requestGuard.ts',
  'src/services/policy/politeness.ts',
  'src/services/memory/sessionMemory.ts',
  'src/services/instructions/userContext.ts',
  'src/services/providers/capabilityCache.ts',
  'src/services/providers/fallbackSelection.ts',
  'src/services/providers/types.ts',
  'src/services/providers/providerRecord.ts',
  'src/services/providers/storageKeys.ts',
  'src/services/providers/core/contracts.ts',
  'src/services/providers/core/protocol.ts',
  'src/services/providers/core/registry.ts',
  'src/services/providers/core/modelCapabilities.ts',
  'src/services/providers/core/probe.ts',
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
  // --moduleResolution bundler preserves extensionless relative imports
  // (worker style); Node ESM at test runtime needs the .js extension.
  // Rewrite each extensionless relative import/export specifier once —
  // specifiers that already carry .js (SPA style) are left untouched.
  for (const file of readdirSync(outDir, { recursive: true })) {
    if (typeof file !== 'string' || !file.endsWith('.js')) continue
    const full = join(outDir, file)
    const text = readFileSync(full, 'utf8')
    const patched = text.replace(
      /(from\s+')(\.\.?\/[^']*)(')/g,
      (whole, pre, spec, post) => (spec.endsWith('.js') ? whole : `${pre}${spec}.js${post}`)
    )
    if (patched !== text) writeFileSync(full, patched)
  }
  built = true
  const link = resolve(outDir, 'node_modules')
  if (!existsSync(link)) {
    try {
      symlinkSync(resolve(root, 'node_modules'), link, 'dir')
    } catch {
      rmSync(link, { force: true })
    }
  }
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
