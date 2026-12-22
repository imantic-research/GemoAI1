#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, symlinkSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * v2.2.0-update (R3) — جذر سبب فشل CI المتقطع: `node --test` يشغّل ملفات
 * الاختبار بالتوازي، وكل ملف كان يعيد تشغيل tsc داخل نفس المجلد المشترك
 * `/tmp/gemo-unit`. عمليتان متوازيتان تعنيان أن عملية قد تقرأ ملفًا لحظة
 * اقتطاعه (O_TRUNC) بواسطة tsc أخرى — الملف الفارغ يُحلّل كوحدة ES صحيحة
 * بلا صادرات → «does not provide an export named 'classifyRiskMessage'».
 * خطأ توقيتي: يمر محليًا ويكسر في CI.
 *
 * الإصلاح الجذري: مجلد بناء لكل عملية (PID). لا مشاركة → لا سباق إطلاقًا،
 * والتنظيف عند خروج العملية يمنع تراكم المجلدات محليًا.
 */
const outDir = `/tmp/gemo-unit-${process.pid}`

const cleanup = () => {
  try {
    rmSync(outDir, { recursive: true, force: true })
  } catch {
  }
}
process.on('exit', cleanup)

let built = false

const build = async () => {
  if (built) {
    return
  }
  built = true
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  const sources = [
    'src/env.d.ts',
    'src/services/memory/store.ts',
    'src/services/memory/extract.ts',
    'src/services/memory/sessionMemory.ts',
    'src/services/preview/webPreview.ts',
    'src/services/preview/bridgeSource.ts',
    'src/services/preview/previewMime.ts',
    'src/services/preview/moduleBundler.ts',
    'src/services/preview/projectRuntime.ts',
    'src/services/preview/previewServer.ts',
    'src/services/tools/tokenEstimate.ts',
    'src/services/tools/contextCompact.ts',
    'src/services/chat/store/toolFence.ts',
    'src/services/providers/operationRegistry.ts',
    'src/services/providers/modelModality.ts',
    'src/services/providers/capabilityCache.ts',
    'src/services/reasoning/types.ts',
    'src/services/reasoning/capabilities.ts',
    'src/services/reasoning/adapters.ts',
    'src/services/reasoning/planner.ts',
    'src/services/reasoning/rejection.ts',
    'src/services/chat/stageGate.ts',
    'src/services/chat/mentions.ts',
    'src/services/search/webSearch.ts',
    'src/services/api/client.ts',
    'src/services/api/retryAfter.ts',
    'src/i18n/index.ts',
    'src/services/tools/approval.ts',
    'src/services/chat/store/streamPhases.ts',
    'src/services/chat/store/stream/continueRound.ts',
    'src/services/chat/branches.ts',
    'src/services/chat/pacedText.ts',
    'src/services/chat/replyStyle.ts',
    'src/services/chat/modelRecommendation.ts',
    'src/services/chat/autoCompact.ts',
    'src/services/chat/autoCompactPrefetch.ts',
    'src/services/chat/continuationSeam.ts',
    'src/services/chat/store/sendQueue.ts',
    'src/services/preview/webProjectState.ts',
    'src/services/chat/activity.ts',
    'src/services/policy/responsePolicy.ts',
    'src/services/policy/prompt/modules.ts',
    'src/services/policy/prompt/compose.ts',
    'src/services/policy/prompt/responseShape.ts',
    'src/services/tools/skills.ts',
    'src/services/tools/toolMetrics.ts',
    'src/services/tools/engineSettings.ts',
    'src/services/memory/adapters/storageAdapter.ts',
    'src/services/memory/vectors.ts',
    'src/services/memory/knowledge.ts',
    'src/services/memory/contradictions.ts',
    'src/services/memory/memoryIO.ts',
    'src/services/tools/executionState.ts',
  'src/services/tools/types.ts',
  'src/services/tools/toolRuntime.ts',
  'src/services/tools/legacyCleanup.ts',
    'src/services/tools/toolDiagnostics.ts',
    'src/services/tools/jsonRepair.ts',
    'src/services/tools/webUrlGuard.ts',
    'src/services/tools/fileTracker.ts',
    'src/services/integrations/store.ts',
    'src/services/integrations/builtinSkillLibrary.ts',
    'src/services/tools/core/types.ts',
    'src/services/tools/core/validation.ts',
    'src/services/tools/core/result.ts',
    'src/services/tools/core/security.ts',
    'src/services/tools/core/stepFactory.ts',
    'src/services/tools/core/stepLifecycle.ts',
    'src/services/tools/core/registry.ts',
    'src/services/tools/core/executor.ts',
    'src/services/tools/core/prompt.ts',
    'src/services/tools/catalog/web.ts',
    'src/services/tools/catalog/memory.ts',
    'src/services/tools/catalog/skills.ts',
    'src/services/tools/catalog/compact.ts',
    'src/services/api/openai.ts',
    'src/services/api/patientComplete.ts',
    'src/services/api/requestPriority.ts',
    'src/services/chat/backgroundWork.ts',
    'src/services/api/errors.ts',
    'src/services/api/riskRejection.ts',
    'src/services/providers/visionProbe.ts',
    'src/services/tools/recovery.ts',
    'src/services/api/speech.ts',
    'src/services/api/voices.ts',
    'src/services/uploads/imageCompress.ts',
    'src/services/chat/reply.ts',
    'src/services/chat/view.ts',
    'src/services/chat/openaiRequest.ts',
    'src/services/chat/historyDigest.ts',
    'src/services/chat/describe.ts',
    'src/services/chat/requestSnapshot.ts',
    'src/services/providers/capabilityRegistry.ts',
    'src/services/providers/reachability.ts',
    'src/services/providers/fallbackSelection.ts',
    'src/services/tools/streamingMetrics.ts',
    'src/services/tokens/usageTracker.ts',
    'src/services/tokens/contextWindow.ts',
    'src/services/memory/evaluation.ts',
  ]
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', '--ignoreConfig', ...sources, '--outDir', outDir, '--module', 'esnext', '--target', 'es2022', '--skipLibCheck'],
    { cwd: root, stdio: 'pipe' }
  )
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

const load = (name) => import(`file://${resolve(outDir, `${name}.js`)}`)

export const buildAndGet = async () => {
  await build()
  return {
    memoryStore: await load('services/memory/store'),
    memoryExtract: await load('services/memory/extract'),
    sessionMemory: await load('services/memory/sessionMemory'),
    tokenEstimate: await load('services/tools/tokenEstimate'),
    contextCompact: await load('services/tools/contextCompact'),
    toolFence: await load('services/chat/store/toolFence'),
    operationRegistry: await load('services/providers/operationRegistry'),
    errors: await load('services/api/errors'),
    riskRejection: await load('services/api/riskRejection'),
    visionProbe: await load('services/providers/visionProbe'),
    client: await load('services/api/client'),
    describe: await load('services/chat/describe'),
    modelModality: await load('services/providers/modelModality'),
    stageGate: await load('services/chat/stageGate'),
    mentions: await load('services/chat/mentions'),
    webSearch: await load('services/search/webSearch'),
    approval: await load('services/tools/approval'),
    activity: await load('services/chat/activity'),
    sendQueue: await load('services/chat/store/sendQueue'),
    i18n: await load('i18n/index'),
    webProjectState: await load('services/preview/webProjectState'),
    webPreview: await load('services/preview/webPreview'),
    projectRuntime: await load('services/preview/projectRuntime'),
    moduleBundler: await load('services/preview/moduleBundler'),
    previewMime: await load('services/preview/previewMime'),
    previewServer: await load('services/preview/previewServer'),
    skills: await load('services/tools/skills'),
    policy: await load('services/policy/responsePolicy'),
    prompt: await load('services/policy/prompt/compose'),
    autoCompact: await load('services/chat/autoCompact'),
    autoCompactPrefetch: await load('services/chat/autoCompactPrefetch'),
    continuationSeam: await load('services/chat/continuationSeam'),
    promptModules: await load('services/policy/prompt/modules'),
    promptShape: await load('services/policy/prompt/responseShape'),
    memoryAdapters: await load('services/memory/adapters/storageAdapter'),
    memoryVectors: await load('services/memory/vectors'),
    memoryKnowledge: await load('services/memory/knowledge'),
    memoryContradictions: await load('services/memory/contradictions'),
    memoryIO: await load('services/memory/memoryIO'),
    reasoning: await load('services/reasoning/planner'),
    reasoningCapabilities: await load('services/reasoning/capabilities'),
    reasoningAdapters: await load('services/reasoning/adapters'),
    reasoningRejection: await load('services/reasoning/rejection'),
    toolMetrics: await load('services/tools/toolMetrics'),
    skillLibrary: await load('services/integrations/builtinSkillLibrary'),
    executionState: await load('services/tools/executionState'),
    toolRuntime: await load('services/tools/toolRuntime'),
    toolTypes: await load('services/tools/types'),
    webUrlGuard: await load('services/tools/webUrlGuard'),
    toolDiagnostics: await load('services/tools/toolDiagnostics'),
    jsonRepair: await load('services/tools/jsonRepair'),
    integrationsStore: await load('services/integrations/store'),
    fileTracker: await load('services/tools/fileTracker'),
    engineSettings: await load('services/tools/engineSettings'),
    legacyCleanup: await load('services/tools/legacyCleanup'),
    openai: await load('services/api/openai'),
    patientComplete: await load('services/api/patientComplete'),
    reply: await load('services/chat/reply'),
    view: await load('services/chat/view'),
    requestSnapshot: await load('services/chat/requestSnapshot'),
    capabilityRegistry: await load('services/providers/capabilityRegistry'),
    reachability: await load('services/providers/reachability'),
    fallbackSelection: await load('services/providers/fallbackSelection'),
    capabilityCache: await load('services/providers/capabilityCache'),
    capabilities: await load('services/reasoning/capabilities'),
    streamingMetrics: await load('services/tools/streamingMetrics'),
    usageTracker: await load('services/tokens/usageTracker'),
    contextWindow: await load('services/tokens/contextWindow'),
    memoryEvaluation: await load('services/memory/evaluation'),
    openaiRequest: await load('services/chat/openaiRequest'),
    imageCompress: await load('services/uploads/imageCompress'),
    historyDigest: await load('services/chat/historyDigest'),
    contextPlan: await load('services/chat/contextPlan'),
    tokenEstimate: await load('services/tools/tokenEstimate'),
    coreValidation: await load('services/tools/core/validation'),
    coreResult: await load('services/tools/core/result'),
    coreSecurity: await load('services/tools/core/security'),
    coreStepFactory: await load('services/tools/core/stepFactory'),
    coreStepLifecycle: await load('services/tools/core/stepLifecycle'),
    streamPhases: await load('services/chat/store/streamPhases'),
    continueRound: await load('services/chat/store/stream/continueRound'),
    branches: await load('services/chat/branches'),
    pacedText: await load('services/chat/pacedText'),
    replyStyle: await load('services/chat/replyStyle'),
    modelRecommendation: await load('services/chat/modelRecommendation'),
    autoCompact: await load('services/chat/autoCompact'),
    coreRegistry: await load('services/tools/core/registry'),
    coreExecutor: await load('services/tools/core/executor'),
    corePrompt: await load('services/tools/core/prompt'),
    catalogWeb: await load('services/tools/catalog/web'),
    catalogMemory: await load('services/tools/catalog/memory'),
    catalogSkills: await load('services/tools/catalog/skills'),
    catalogCompact: await load('services/tools/catalog/compact'),
  }
}

export { build, outDir }
