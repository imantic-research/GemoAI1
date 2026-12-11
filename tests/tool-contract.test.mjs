#!/usr/bin/env node
// Gemo Tools v2 — عقد المعمارية الجديدة (مستوحاة من MiniMax AI الموثقة):
// سجل مركزي واحد، أفعال خدمات موحدة، دورة تنفيذ واحدة، لا MCP، لا نظام
// موافقات عام، لا أدوات وهمية، لا إعلان لأداة بلا تنفيذ.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const exists = (rel) => existsSync(resolve(root, rel))

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const { coreRegistry, coreExecutor, catalogServices, catalogServiceAdapters } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()

test('v2: النظام القديم أُزيل بالكامل (registries/MCP/pluginTools/permissions/textToolCall/specs)', () => {
  const removed = [
    'src/services/tools/tools.ts',
    'src/services/tools/toolRegistry.ts',
    'src/services/tools/toolDiscovery.ts',
    'src/services/tools/toolContract.ts',
    'src/services/tools/toolExecutors.ts',
    'src/services/tools/pluginTools.ts',
    'src/services/tools/mcpClient.ts',
    'src/services/tools/mcpManager.ts',
    'src/services/tools/permissions.ts',
    'src/services/tools/textToolCall.ts',
    'src/services/tools/toolAliases.ts',
    'src/services/tools/specTypes.ts',
    'src/services/tools/toolExecution.ts',
    'src/services/tools/toolResult.ts',
    'src/services/tools/toolSchema.ts',
    'src/services/tools/validation.ts',
    'src/services/tools/specs/web.ts',
    'src/services/tools/specs/chat.ts',
    'src/services/tools/specs/media.ts',
    'src/services/tools/execution/executors.ts',
  ]
  for (const file of removed) {
    assert.equal(exists(file), false, `${file} must be deleted by the v2 rebuild`)
  }
})

test('v2: سجل مركزي واحد — كل الأدوات من core/registry حصرًا', () => {
  const registrySrc = read('src/services/tools/core/registry.ts')
  assert.ok(registrySrc.includes('buildToolDeclarations'), 'declarations builder missing')
  assert.ok(registrySrc.includes("from '../catalog/"), 'registry must compose the catalog directly')

  // مسار البث يبني إعلانات الأدوات من السجل فقط
  const streamIndex = read('src/services/chat/store/stream/index.ts')
  assert.ok(streamIndex.includes('buildToolDeclarations(ctx.toolAvailability)'), 'stream must declare tools from the registry')
  assert.equal(streamIndex.includes('buildProgressiveTools'), false, 'progressive discovery is gone')
  assert.equal(streamIndex.includes('syncMcpServers'), false, 'MCP sync is gone')
  assert.equal(streamIndex.includes('scanTextToolCalls'), false, 'text tool-call protocol is gone')
})

test('v2: دورة تنفيذ واحدة — المنفّذ الموحد في core/executor.ts', () => {
  const executorSrc = read('src/services/tools/core/executor.ts')
  assert.ok(executorSrc.includes('runToolCallCycle'), 'unified cycle entry missing')
  assert.ok(executorSrc.includes('partitionBatch'), 'parallel partitioning missing')
  assert.ok(executorSrc.includes('requiresUserConfirmation'), 'sensitive-action confirmation missing')
  assert.ok(executorSrc.includes('runWithTimeoutFence'), 'timeout fence missing')

  // منفّذ البث يستهلك النواة ولا ينفّذ أدوات بنفسه
  const streamTools = read('src/services/chat/store/stream/tools.ts')
  assert.ok(streamTools.includes('runToolCallCycle'), 'stream must use the unified cycle')
  assert.equal(streamTools.includes("from '../../../tools/toolExecution.js'"), false, 'old executor import is gone')
  assert.ok(streamTools.includes('runParallel(parallel, 4'), 'parallel batch execution missing')
})

test('v2: أفعال خدمات موحدة بمعامل source — لا أدوات منفصلة لكل مزود', () => {
  const servicesSrc = read('src/services/tools/catalog/services.ts')
  for (const verb of ['search', 'read', 'list', 'create', 'update', 'delete', 'upload', 'send_message']) {
    assert.ok(
      servicesSrc.includes(`'${verb}'`) || servicesSrc.includes(`'${verb}',`) || servicesSrc.includes(`  '${verb}'`),
      `unified verb ${verb} missing`
    )
  }
  assert.ok(servicesSrc.includes('sourceParam'), 'source parameter factory missing')
  assert.equal(servicesSrc.includes('github_search'), false, 'per-provider tool names are gone from the unified layer')

  const adaptersSrc = read('src/services/tools/catalog/serviceAdapters.ts')
  assert.ok(adaptersSrc.includes('SERVICE_ADAPTERS'), 'adapter table missing')
  assert.ok(adaptersSrc.includes('notConnected'), 'connection gating missing')
})

test('v2: كل أداة مسجلة تملك تنفيذًا فعليًا وعقدًا كاملًا', () => {
  for (const tool of coreRegistry.listTools()) {
    assert.equal(typeof tool.execute, 'function', `${tool.name} must carry a real executor`)
    assert.ok(typeof tool.timeoutMs === 'number' && tool.timeoutMs > 0, `${tool.name} needs a timeout`)
    assert.ok(typeof tool.maxCallsPerTurn === 'number' && tool.maxCallsPerTurn > 0, `${tool.name} needs a usage cap`)
    assert.ok(
      ['readonly', 'generate', 'external-read', 'external-write', 'external-sensitive'].includes(tool.risk),
      `${tool.name} has an invalid risk class`
    )
  }
})

test('v2: لا نظام موافقات عام — تأكيد فقط للإجراءات الخارجية الحساسة', () => {
  const securitySrc = read('src/services/tools/core/security.ts')
  assert.ok(securitySrc.includes('requiresUserConfirmation'), 'confirmation policy missing')
  const settingsDialog = read('src/components/settings/SettingsDialog.tsx')
  assert.equal(settingsDialog.includes('ApprovalPolicySetting'), false, 'approval mode picker is gone')
  assert.equal(settingsDialog.includes('PermissionMode'), false, 'permission modes are gone')
  const engineSettings = read('src/services/tools/engineSettings.ts')
  assert.equal(engineSettings.includes("from './permissions.js'"), false, 'engine settings must not re-export old permissions')
})

test('v2: مسار صور موحد واحد — imagePipeline هو المسار الوحيد للتوليد', () => {
  const pipeline = read('src/services/tools/core/imagePipeline.ts')
  assert.ok(pipeline.includes('generateImage(target.context'), 'pipeline must call the provider API')

  const streamIndex = read('src/services/chat/store/stream/index.ts')
  assert.ok(streamIndex.includes('generateChatImage('), 'direct image requests must run through the pipeline')
  assert.equal(streamIndex.includes("await generateImage("), false, 'no raw generation calls in the stream loop')

  const imageRegen = read('src/services/chat/store/imageRegen.ts')
  assert.ok(imageRegen.includes('generateChatImage('), 'regeneration must run through the pipeline')
  assert.equal(imageRegen.includes('await generateImage('), false, 'no raw generation calls in regen')
})

test('v2: تعليمات الأدوات تتطابق مع الأدوات المعلنة فعلًا', () => {
  const modulesSrc = read('src/services/policy/prompt/modules.ts')
  assert.ok(modulesSrc.includes('Only tools declared in this request exist'), 'registry-first tool policy missing')
  assert.ok(
    modulesSrc.includes('until the matching result confirms it'),
    'no-success-before-result rule missing (anti false-claim)'
  )
  assert.ok(modulesSrc.includes('image_generate'), 'direct image generation guidance missing')
  const promptSrc = read('src/services/tools/core/prompt.ts')
  assert.ok(promptSrc.includes('multiple tool calls in the same turn'), 'multi-call guidance missing')
})

test('v2: المصادر المدعومة لكل فعل مبنية على محولات فعلية فقط', () => {
  const sources = catalogServiceAdapters.sourcesForVerb('send_message')
  assert.ok(sources.includes('gmail') && sources.includes('slack'), 'send_message needs gmail+slack adapters')
  assert.ok(!sources.includes('discord'), 'no discord adapter exists — must not be advertised')
  for (const verb of ['search', 'read', 'list', 'create', 'update', 'delete', 'upload', 'send_message']) {
    const verbSources = catalogServiceAdapters.sourcesForVerb(verb)
    for (const source of verbSources) {
      assert.equal(
        typeof catalogServiceAdapters.SERVICE_ADAPTERS[verb][source],
        'function',
        `${verb}/${source} must be backed by a real adapter`
      )
    }
  }
})

test('v2: الأدوات غير المتاحة لا تُعلن (لا وعد بقدرة غير موجودة)', async () => {
  const nothingConnected = { imageReady: false, connectedSources: new Set() }
  const declared = coreRegistry
    .buildToolDeclarations(nothingConnected)
    .map((spec) => spec.function.name)
  assert.equal(declared.includes('image_generate'), false)
  assert.equal(declared.includes('send_message'), false)
  assert.equal(declared.includes('search'), false)
  const availabilityProbe = coreRegistry.getTool('image_generate')
  assert.equal(
    availabilityProbe.isAvailable({ imageReady: false, connectedSources: new Set() }),
    false
  )
  assert.equal(
    availabilityProbe.isAvailable({ imageReady: true, connectedSources: new Set() }),
    true
  )
  void catalogServices
  void coreExecutor
})
