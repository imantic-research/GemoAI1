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

const { coreRegistry, coreExecutor } = await (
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
  assert.ok(streamIndex.includes('buildToolDeclarations(ctx.toolAvailability, ctx.toolScope)'), 'stream must declare tools from the registry (scoped for the v2.13 search toggle)')
  assert.equal(streamIndex.includes('buildProgressiveTools'), false, 'progressive discovery is gone')
  assert.equal(streamIndex.includes('syncMcpServers'), false, 'MCP sync is gone')
  assert.equal(streamIndex.includes('scanTextToolCalls'), false, 'text tool-call protocol is gone')
})

test('v2: دورة تنفيذ واحدة — المنفّذ الموحد في core/executor.ts', () => {
  const executorSrc = read('src/services/tools/core/executor.ts')
  assert.ok(executorSrc.includes('runToolCallCycle'), 'unified cycle entry missing')
  assert.equal(executorSrc.includes('requiresUserConfirmation'), false, 'no confirmation gate in the executor')
  assert.equal(executorSrc.includes('confirmWithUser'), false, 'no confirmation callback in the executor')
  assert.equal(executorSrc.includes('declined'), false, 'no declined outcome in the executor')
  assert.ok(executorSrc.includes('partitionBatch'), 'parallel partitioning missing')
  assert.ok(executorSrc.includes('runWithTimeoutFence'), 'timeout fence missing')

  // منفّذ البث يستهلك النواة ولا ينفّذ أدوات بنفسه
  const streamTools = read('src/services/chat/store/stream/tools.ts')
  assert.ok(streamTools.includes('runToolCallCycle'), 'stream must use the unified cycle')
  assert.equal(streamTools.includes("from '../../../tools/toolExecution.js'"), false, 'old executor import is gone')
  assert.equal(streamTools.includes('runToolBatches'), false, 'batch orchestration moved to the engine')
  const engineExecutor = read('src/engine/tools/executor.ts')
  assert.ok(engineExecutor.includes('executeToolCalls'), 'engine tool executor missing')
  assert.ok(engineExecutor.includes('parallelSafe'), 'engine parallel-safety gate missing')
})

test('v2: أفعال الخدمات الموحدة أُزيلت بالكامل من السجل (طبقة الاتصالات المحذوفة)', () => {
  const names = coreRegistry.listTools().map((tool) => tool.name)
  for (const verb of ['search', 'read', 'list', 'create', 'update', 'delete', 'upload', 'send_message']) {
    assert.ok(!names.includes(verb), `unified verb ${verb} must be gone from the registry`)
  }
  assert.equal(
    exists('src/services/tools/catalog/serviceAdapters.ts'),
    false,
    'service adapters file must be deleted with the connections layer'
  )
  assert.equal(
    exists('src/services/tools/catalog/services.ts'),
    false,
    'unified service tools catalog must be deleted with the connections layer'
  )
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

test('v2.9.2: approval gate exists only for side-effecting tools (one gate in services/tools/approval.ts)', () => {
  const approvalSrc = read('src/services/tools/approval.ts')
  assert.ok(approvalSrc.includes('requestToolApproval'), 'approval gate entry missing')
  assert.ok(approvalSrc.includes('approvalActionFor'), 'approval policy predicate missing')
  const streamTools = read('src/services/chat/store/stream/tools.ts')
  assert.ok(streamTools.includes('requestToolApproval('), 'stream runtime must wait for approval before executing')
  assert.ok(streamTools.includes('approvalActionFor('), 'stream runtime must use the shared predicate')
  // No global permission picker: the old settings controls stay gone.
  const settingsDialog = read('src/components/settings/SettingsDialog.tsx')
  assert.equal(settingsDialog.includes('ApprovalPolicySetting'), false, 'approval mode picker is gone')
  assert.equal(settingsDialog.includes('PermissionMode'), false, 'permission modes are gone')
  const engineSettings = read('src/services/tools/engineSettings.ts')
  assert.equal(engineSettings.includes("from './permissions.js'"), false, 'engine settings must not re-export old permissions')
})

test('v2.9: ميزة توليد الصور أُزيلت من الجذور — لا pipeline ولا أدوات ولا مسار', () => {
  // الملفات الثلاثة القديمة لم تعد موجودة إطلاقاً في المستودع
  assert.equal(exists('src/services/tools/core/imagePipeline.ts'), false)
  assert.equal(exists('src/services/chat/store/imageRegen.ts'), false)
  assert.equal(exists('src/services/api/imageGen.ts'), false)
  // ولا أي تلميح توليد في مسار البث
  const streamIndex = read('src/services/chat/store/stream/index.ts')
  assert.equal(streamIndex.includes('generateChatImage'), false)
})

test('v2: تعليمات الأدوات تتطابق مع الأدوات المعلنة فعلًا', () => {
  const modulesSrc = read('src/services/policy/prompt/modules.ts')
  assert.ok(modulesSrc.includes('Only declared tools exist'), 'registry-first tool policy missing')
  assert.ok(
    modulesSrc.includes('success is what the result says'),
    'no-success-before-result rule missing (anti false-claim)'
  )
  const promptSrc = read('src/services/tools/core/prompt.ts')
  assert.ok(promptSrc.includes('multiple tool calls in the same turn'), 'multi-call guidance missing')
})

test('v2.9: الأدوات المتقاعدة لا وجود لها في السجل (لا وعد بقدرة غير موجودة)', async () => {
  const declared = coreRegistry
    .buildToolDeclarations({})
    .map((spec) => spec.function.name)
  assert.equal(declared.includes('image_generate'), false)
  assert.equal(declared.includes('send_message'), false)
  assert.equal(declared.includes('search'), false)
  assert.equal(coreRegistry.getTool('image_generate'), undefined, 'retired image tool must not exist at all')
  void coreExecutor
})
