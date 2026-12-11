#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, symlinkSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = '/tmp/gemo-unit'

const build = async () => {
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true })
  }
  const sources = [
    'src/env.d.ts',
    'src/services/tools/permissions.ts',
    'src/services/memory/store.ts',
    'src/services/memory/extract.ts',
    'src/services/preview/webPreview.ts',
    'src/services/preview/bridgeSource.ts',
    'src/services/preview/previewMime.ts',
    'src/services/preview/moduleBundler.ts',
    'src/services/preview/projectRuntime.ts',
    'src/services/preview/previewServer.ts',
    'src/services/tools/personas.ts',
    'src/services/tools/tokenEstimate.ts',
    'src/services/tools/contextCompact.ts',
    'src/services/chat/store/toolFence.ts',
    'src/services/api/imageGen.ts',
    'src/services/providers/imageRouter.ts',
    'src/services/providers/operationRegistry.ts',
    'src/services/providers/modelModality.ts',
    'src/services/chat/stageGate.ts',
    'src/services/chat/engineRouting.ts',
    'src/services/chat/store/streamPhases.ts',
    'src/services/chat/store/sendQueue.ts',
    'src/i18n/index.ts',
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
    'src/services/chat/intentClassifier.ts',
    'src/services/chat/clarify.ts',
    'src/services/chat/reflect.ts',
    'src/services/tools/toolMetrics.ts',
    'src/services/tools/mcpClient.ts',
    'src/services/tools/toolContract.ts',
    'src/services/tools/toolResult.ts',
    'src/services/tools/executionState.ts',
    'src/services/tools/runtime.ts',
    'src/services/tools/toolDiscovery.ts',
    'src/services/tools/mcpManager.ts',
    'src/services/tools/toolSchema.ts',
    'src/services/tools/toolDiagnostics.ts',
    'src/services/integrations/store.ts',
    'src/services/integrations/appConnections.ts',
    'src/services/tools/toolRegistry.ts',
    'src/services/tools/toolExecution.ts',
    'src/services/integrations/builtinSkillLibrary.ts',
    'src/services/tools/webUrlGuard.ts',
    'src/services/api/thinkFilter.ts',
    'src/services/api/sse.ts',
    'src/services/api/client.ts',
    'src/services/api/openai.ts',
    'src/services/api/errors.ts',
    'src/services/api/riskRejection.ts',
    'src/services/providers/visionProbe.ts',
    'src/services/tools/recovery.ts',
    'src/services/api/speech.ts',
    'src/services/api/voices.ts',
    'src/services/chat/reply.ts',
    'src/services/chat/view.ts',
    'src/services/chat/openaiRequest.ts',
    'src/services/chat/describe.ts',
    'src/services/chat/requestSnapshot.ts',
    'src/services/tools/checkpoints.ts',
    'src/services/providers/capabilityRegistry.ts',
    'src/services/tools/streamingMetrics.ts',
    'src/services/tools/execution/executors.ts',
    'src/services/memory/evaluation.ts',
    'src/services/tools/tools.ts',
    'src/services/tools/pluginTools.ts',
    'src/services/tools/toolExecutors.ts',
    'src/services/tools/engineSettings.ts',
    'src/services/tools/toolResult.ts',
    'src/services/tools/toolAliases.ts',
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
    permissions: await load('services/tools/permissions'),
    memoryStore: await load('services/memory/store'),
    memoryExtract: await load('services/memory/extract'),
    tokenEstimate: await load('services/tools/tokenEstimate'),
    contextCompact: await load('services/tools/contextCompact'),
    toolFence: await load('services/chat/store/toolFence'),
    imageGen: await load('services/api/imageGen'),
    imageRouter: await load('services/providers/imageRouter'),
    operationRegistry: await load('services/providers/operationRegistry'),
    sse: await load('services/api/sse'),
    errors: await load('services/api/errors'),
    riskRejection: await load('services/api/riskRejection'),
    visionProbe: await load('services/providers/visionProbe'),
    client: await load('services/api/client'),
    describe: await load('services/chat/describe'),
    modelModality: await load('services/providers/modelModality'),
    stageGate: await load('services/chat/stageGate'),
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
    promptModules: await load('services/policy/prompt/modules'),
    promptShape: await load('services/policy/prompt/responseShape'),
    personas: await load('services/tools/personas'),
    memoryAdapters: await load('services/memory/adapters/storageAdapter'),
    memoryVectors: await load('services/memory/vectors'),
    memoryKnowledge: await load('services/memory/knowledge'),
    memoryContradictions: await load('services/memory/contradictions'),
    memoryIO: await load('services/memory/memoryIO'),
    intentClassifier: await load('services/chat/intentClassifier'),
    clarify: await load('services/chat/clarify'),
    engineRouting: await load('services/chat/engineRouting'),
    reflect: await load('services/chat/reflect'),
    toolMetrics: await load('services/tools/toolMetrics'),
    toolRegistry: await load('services/tools/toolRegistry'),
    toolExecution: await load('services/tools/toolExecution'),
    skillLibrary: await load('services/integrations/builtinSkillLibrary'),
    toolContract: await load('services/tools/toolContract'),
    executionState: await load('services/tools/executionState'),
    agentRuntime: await load('services/tools/runtime'),
    webUrlGuard: await load('services/tools/webUrlGuard'),
    mcpClient: await load('services/tools/mcpClient'),
    toolDiscovery: await load('services/tools/toolDiscovery'),
    mcpManager: await load('services/tools/mcpManager'),
    toolSchema: await load('services/tools/toolSchema'),
    toolDiagnostics: await load('services/tools/toolDiagnostics'),
    integrationsStore: await load('services/integrations/store'),
    thinkFilter: await load('services/api/thinkFilter'),
    openai: await load('services/api/openai'),
    reply: await load('services/chat/reply'),
    view: await load('services/chat/view'),
    requestSnapshot: await load('services/chat/requestSnapshot'),
    capabilityRegistry: await load('services/providers/capabilityRegistry'),
    streamingMetrics: await load('services/tools/streamingMetrics'),
    executors: await load('services/tools/execution/executors'),
    memoryEvaluation: await load('services/memory/evaluation'),
    tools: await load('services/tools/tools'),
    pluginTools: await load('services/tools/pluginTools'),
    toolExecutors: await load('services/tools/toolExecutors'),
    openaiRequest: await load('services/chat/openaiRequest'),
    checkpoints: await load('services/tools/checkpoints'),
    engineSettings: await load('services/tools/engineSettings'),
    toolResult: await load('services/tools/toolResult'),
    toolAliases: await load('services/tools/toolAliases'),
  }
}

export { build, outDir }
