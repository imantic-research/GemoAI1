#!/usr/bin/env node
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAndGet } from './unit-build.mjs'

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
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const { operationRegistry, imageRouter, imageGen, stageGate } = await buildAndGet()
const {
  ingestCatalogMetadata,
  recordOperationPositive,
  recordOperationNegative,
  effectiveOperationRecord,
  imageSelectionClass,
  purgeProviderRecords,
  RECEIPT_TTL_MS,
} = operationRegistry
const { resolveImageTarget } = imageRouter
const { imageEndpointCandidates, classifyImageError } = imageGen
const { shouldEmitAgentStage, AGENT_PIPELINE_STAGES } = stageGate

const settingsModule = await import('file:///tmp/gemo-unit/services/settings.js')
const providersStore = await import('file:///tmp/gemo-unit/services/providers/store.js')
const operationRegistryModule = await import('file:///tmp/gemo-unit/services/providers/operationRegistry.js')
const { ApiError: ApiErrorClass } = await import('file:///tmp/gemo-unit/services/api/client.js')

const NOW = 1_700_000_000_000
const model = (id, output = ['text']) => ({ id, name: id, ready: true, streaming: true, inputModalities: ['text'], outputModalities: output })

{
  let state = {}
  const catalog = [model('chat-1'), model('img-a', ['image']), model('img-b', ['image'])]
  state = ingestCatalogMetadata(state, 'p1', catalog, NOW)
  check(
    '注册表：目录摄取后 img-a/img-b = confirmed（metadata），chat-1 = excluded（明示 text-only）',
    imageSelectionClass(state, 'p1', 'img-a', NOW) === 'confirmed' &&
      imageSelectionClass(state, 'p1', 'img-b', NOW) === 'confirmed' &&
      imageSelectionClass(state, 'p1', 'chat-1', NOW) === 'excluded'
  )
  check(
    '注册表：模态为空 = 无元数据 = unverified（绝不假定支持）',
    imageSelectionClass(ingestCatalogMetadata({}, 'p1', [model('mystery', [])], NOW), 'p1', 'mystery', NOW) === 'unverified'
  )
  const withReceipt = recordOperationNegative(ingestCatalogMetadata({}, 'p1', [model('img-a', ['image'])], NOW), 'p1', 'img-a', 'image.generation', 'provider says no', NOW)
  check(
    '注册表：负面回执（server-receipt）覆盖 metadata 声明（实测观察 > 声明）',
    imageSelectionClass(withReceipt, 'p1', 'img-a', NOW) === 'excluded'
  )
  const afterExpiry = recordOperationNegative({}, 'p1', 'img-x', 'image.generation', 'rejected', NOW)
  check(
    '注册表：回执过期后如实回落 unknown（effectiveOperationRecord → null）',
    effectiveOperationRecord(afterExpiry, 'p1', 'img-x', 'image.generation', NOW + RECEIPT_TTL_MS + 1) === null &&
      imageSelectionClass(afterExpiry, 'p1', 'img-x', NOW + RECEIPT_TTL_MS + 1) === 'unverified'
  )
  const positive = recordOperationPositive({}, 'p1', 'img-y', 'image.generation', 'https://api.example.test/v1/images/generations', NOW)
  check(
    '注册表：正面回执 = supported + server-receipt + 实测端点',
    imageSelectionClass(positive, 'p1', 'img-y', NOW) === 'confirmed' &&
      effectiveOperationRecord(positive, 'p1', 'img-y', 'image.generation', NOW)?.endpoint === 'https://api.example.test/v1/images/generations'
  )
  check(
    '注册表：服务商清除（purgeProviderRecords）删除其全部记录，其它服务商不动',
    Object.keys(purgeProviderRecords({
      'p1::a': { providerId: 'p1', modelId: 'a', operations: {}, updatedAt: NOW },
      'p2::b': { providerId: 'p2', modelId: 'b', operations: {}, updatedAt: NOW },
    }, 'p1')).length === 1
  )
}

{
  const models = [
    ...Array.from({ length: 100 }, (_, i) => model(`chat-model-${i}`)),
    model('image-model-1', ['image']),
    model('image-model-2', ['image']),
    model('image-model-3', ['image']),
  ]
  const state = ingestCatalogMetadata({}, 'prov-a', models, NOW)
  const confirmed = models.filter((m) => imageSelectionClass(state, 'prov-a', m.id, NOW) === 'confirmed')
  const excluded = models.filter((m) => imageSelectionClass(state, 'prov-a', m.id, NOW) === 'excluded')
  check('A: 100 chat + 3 image → confirmed 恰好 3 个', confirmed.length === 3 && confirmed.every((m) => m.id.startsWith('image-model-')), `confirmed=${confirmed.length}`)
  check('A: 100 个明示 text-only 模型全部 excluded（不冒充图像模型）', excluded.length === 100)
  const resolution = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: [{ id: 'prov-a', name: 'A', models }],
    activeProviderId: 'prov-a',
    activeModelId: 'chat-model-0',
    activeModelOutputModalities: ['text'],
    registry: { records: state, now: NOW },
  })
  check(
    'A: 自动层选中 confirmed 图像模型（capability=metadata, status=confirmed）',
    resolution.target?.modelId === 'image-model-1' && resolution.capability === 'metadata' && resolution.capabilityStatus === 'confirmed'
  )
}

{
  let state = ingestCatalogMetadata({}, 'prov-b', [model('old-chat')], NOW)
  const before = imageSelectionClass(state, 'prov-b', 'brand-new-image-model', NOW)
  state = ingestCatalogMetadata(state, 'prov-b', [model('old-chat'), model('brand-new-image-model', ['image'])], NOW + 1000)
  check(
    'B: 新发现的图像模型无需源码变更即成为 confirmed',
    before === 'unverified' && imageSelectionClass(state, 'prov-b', 'brand-new-image-model', NOW + 1000) === 'confirmed'
  )
}

{
  const state = ingestCatalogMetadata({}, 'prov-c', [model('chat-only-x')], NOW)
  const resolution = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: [{ id: 'prov-c', name: 'C', models: [model('chat-only-x')] }],
    activeProviderId: 'prov-c',
    activeModelId: 'chat-only-x',
    activeModelOutputModalities: ['text'],
    registry: { records: state, now: NOW },
  })
  check(
    'C: 纯聊天模型留在聊天目录（注册表不删模型），图像自动解析诚实拒绝',
    resolution.target === null && resolution.reason === 'no-image-model'
  )
}

{
  const visionModel = { ...model('vision-model'), inputModalities: ['text', 'image'] }
  const state = ingestCatalogMetadata({}, 'prov-d', [visionModel], NOW)
  const resolution = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: [{ id: 'prov-d', name: 'D', models: [visionModel] }],
    activeProviderId: 'prov-d',
    activeModelId: 'vision-model',
    activeModelOutputModalities: ['text'],
    registry: { records: state, now: NOW },
  })
  check(
    'D: vision 输入（inputModalities 含 image）绝不被当成图像生成（excluded / 拒绝）',
    imageSelectionClass(state, 'prov-d', 'vision-model', NOW) === 'excluded' && resolution.target === null
  )
}

{
  let state = ingestCatalogMetadata({}, 'prov-e', [model('switchable', ['image'])], NOW)
  const before = imageSelectionClass(state, 'prov-e', 'switchable', NOW + 1000)
  state = ingestCatalogMetadata(state, 'prov-e', [model('switchable', ['text'])], NOW + 2000)
  const after = imageSelectionClass(state, 'prov-e', 'switchable', NOW + 2000)
  let state2 = ingestCatalogMetadata({}, 'prov-e2', [model('promoted', ['text'])], NOW)
  state2 = ingestCatalogMetadata(state2, 'prov-e2', [model('promoted', ['image'])], NOW + 1000)
  check(
    'E: 目录声明变更 → 注册表随之刷新（image→text 变 excluded；text→image 变 confirmed）',
    before === 'confirmed' && after === 'excluded' && imageSelectionClass(state2, 'prov-e2', 'promoted', NOW + 1000) === 'confirmed'
  )
  const state3 = ingestCatalogMetadata(ingestCatalogMetadata({}, 'prov-e3', [model('gone', ['image'])], NOW), 'prov-e3', [model('stays')], NOW + 1000)
  check('E: 目录移除的模型 → 注册表记录清除（不残留陈旧条目）', effectiveOperationRecord(state3, 'prov-e3', 'gone', 'image.generation', NOW + 1000) === null)
}

{
  const geminiCandidates = imageEndpointCandidates('https://generativelanguage.googleapis.com/v1beta/openai', 'any-new-model-id')
  check(
    'F: Gemini 原生服务商（无 OpenAI 图像端点）→ 候选端点解析为 :generateContent/:predict',
    geminiCandidates.length === 2 && geminiCandidates[0].endsWith(':generateContent') && geminiCandidates[1].endsWith(':predict'),
    JSON.stringify(geminiCandidates.map((u) => u.replace('https://generativelanguage.googleapis.com', '')))
  )
  const standardCandidates = imageEndpointCandidates('https://brand-new-image-api.example/v2', 'any-new-model-id')
  check(
    'F: 全新 OpenAI 兼容图像服务商 → 标准 /images/generations 候选（含 /v2 补全）',
    standardCandidates.includes('https://brand-new-image-api.example/v2/images/generations'),
    JSON.stringify(standardCandidates)
  )
}

{
  const state = {}
  const resolution = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: [{ id: 'prov-g', name: 'G', models: [model('unknown-model')] }],
    activeProviderId: 'prov-g',
    activeModelId: 'unknown-model',
    activeModelOutputModalities: [],
    registry: { records: state, now: NOW },
  })
  check(
    'G: 无元数据 → unverified；自动层不假装确认（拒绝而非谎报）',
    resolution.target === null && resolution.reason === 'no-image-model' && imageSelectionClass(state, 'prov-g', 'unknown-model', NOW) === 'unverified'
  )
  const explicit = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: 'prov-g',
    imageModelId: 'unknown-model',
    providers: [{ id: 'prov-g', name: 'G', models: [model('unknown-model')] }],
    activeProviderId: 'prov-g',
    activeModelId: 'unknown-model',
    registry: { records: state, now: NOW },
  })
  check(
    'G: 显式选择未验证模型 → 逐字采用 + 如实标注 unverified（不冒充 confirmed）',
    explicit.target?.modelId === 'unknown-model' && explicit.capability === 'user-selected' && explicit.capabilityStatus === 'unverified'
  )
}

{
  let state = ingestCatalogMetadata({}, 'prov-h1', [model('shared-model-id', ['image'])], NOW)
  state = ingestCatalogMetadata(state, 'prov-h2', [model('shared-model-id', ['text'])], NOW)
  check(
    'H: 同 id 双服务商 → 能力互不串（h1 confirmed / h2 excluded）',
    imageSelectionClass(state, 'prov-h1', 'shared-model-id', NOW) === 'confirmed' &&
      imageSelectionClass(state, 'prov-h2', 'shared-model-id', NOW) === 'excluded'
  )
  const resH1 = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: [
      { id: 'prov-h1', name: 'H1', models: [model('shared-model-id', ['image'])] },
      { id: 'prov-h2', name: 'H2', models: [model('shared-model-id', ['text'])] },
    ],
    activeProviderId: 'prov-h1',
    activeModelId: 'shared-model-id',
    activeModelOutputModalities: ['image'],
    registry: { records: state, now: NOW },
  })
  check(
    'H: 解析层用激活服务商自己的能力记录（h1 的 confirmed 生效，不读 h2）',
    resH1.target?.providerId === 'prov-h1' && resH1.target?.modelId === 'shared-model-id' && resH1.capabilityStatus === 'confirmed'
  )
}

{
  const provider = { id: 'prov-i', name: 'I', models: [model('still-there', ['image'])] }
  const missing = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: 'prov-i',
    imageModelId: 'removed-model',
    providers: [provider],
    activeProviderId: 'prov-i',
    activeModelId: 'still-there',
    registry: { records: {}, now: NOW },
  })
  check(
    'I: 显式选定模型不在目录 → 如实拒绝（explicit-model-missing），绝不静默替换',
    missing.target === null && missing.reason === 'explicit-model-missing'
  )
  const deletedProvider = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: 'prov-deleted',
    imageModelId: 'whatever',
    providers: [provider],
    activeProviderId: 'prov-i',
    activeModelId: 'still-there',
    registry: { records: {}, now: NOW },
  })
  check('I: 显式服务商已删除 → 如实拒绝（explicit-provider-missing）', deletedProvider.target === null && deletedProvider.reason === 'explicit-provider-missing')
}

{
  const FIREWORKS_ID = 'fireworks_ai/accounts/fireworks/routers/deepseek-v4p1-flash-1017-flex'
  const EDEN_ID = 'deepinfra/thinkingmachines/Inkling-2-Mini'
  const AGGREGATOR_ERROR =
    'Model fireworks_ai/accounts/fireworks/routers/deepseek-v4p1-flash-1017-flex supports /chat/completions and /responses, but not /images/generations.'
  const state = ingestCatalogMetadata({}, 'prov-agg', [model(FIREWORKS_ID), model(EDEN_ID), model('real-image-model', ['image'])], NOW)
  check(
    'J: 两个实测故障模型（元数据 text-only）→ excluded；真图像模型 confirmed',
    imageSelectionClass(state, 'prov-agg', FIREWORKS_ID, NOW) === 'excluded' &&
      imageSelectionClass(state, 'prov-agg', EDEN_ID, NOW) === 'excluded' &&
      imageSelectionClass(state, 'prov-agg', 'real-image-model', NOW) === 'confirmed'
  )
  const receiptState = recordOperationNegative(state, 'prov-agg', FIREWORKS_ID, 'image.generation', AGGREGATOR_ERROR, NOW)
  const explicitBlocked = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: 'prov-agg',
    imageModelId: FIREWORKS_ID,
    providers: [{ id: 'prov-agg', name: 'Aggregator', models: [model(FIREWORKS_ID), model(EDEN_ID), model('real-image-model', ['image'])] }],
    activeProviderId: 'prov-agg',
    activeModelId: FIREWORKS_ID,
    registry: { records: receiptState, now: NOW },
  })
  check(
    'J: 负面回执后显式选择该模型 → explicit-model-unsupported 本地拒绝（携带服务商报文细节）',
    explicitBlocked.target === null &&
      explicitBlocked.reason === 'explicit-model-unsupported' &&
      explicitBlocked.capabilityStatus === 'excluded' &&
      explicitBlocked.registryDetail === AGGREGATOR_ERROR
  )
  const classified = classifyImageError(new ApiErrorClass('stream', AGGREGATOR_ERROR, 400))
  check('J: 聚合商「不支持 /images/generations」报文 → model 分类（负面回执的依据）', classified.kind === 'model')
  const quotaModule = operationRegistryModule
  let quotaRecords = quotaModule.useOperationCapabilities.getState().records
  const beforeQuota = JSON.stringify(quotaRecords[`prov-agg::${FIREWORKS_ID}`] ?? null)
  quotaModule.recordImageGenerationOutcome('prov-agg', FIREWORKS_ID, { ok: false, kind: 'quota', detail: 'insufficient balance' })
  quotaModule.recordImageGenerationOutcome('prov-agg', FIREWORKS_ID, { ok: false, kind: 'auth', detail: 'invalid key' })
  quotaModule.recordImageGenerationOutcome('prov-agg', FIREWORKS_ID, { ok: false, kind: 'no-endpoint', detail: '404 page not found' })
  const afterQuota = JSON.stringify(quotaModule.useOperationCapabilities.getState().records[`prov-agg::${FIREWORKS_ID}`] ?? null)
  check(
    'J: quota/auth/no-endpoint 失败绝不写回执（不把账户余额错误当模型兼容性错误）',
    beforeQuota === afterQuota
  )
}

{
  const pipelineStages = [...AGENT_PIPELINE_STAGES]
  const { INTERNAL_ORCHESTRATION_STAGES } = stageGate
  check(
    '闸门：智能体管线阶段 = 用户可见 4 个（planning / delegation / verification / completion）',
    pipelineStages.length === 4 &&
      pipelineStages.includes('planning') &&
      pipelineStages.includes('delegation') &&
      pipelineStages.includes('verification') &&
      pipelineStages.includes('completion')
  )
  const internalStages = [...INTERNAL_ORCHESTRATION_STAGES]
  const internalHidden =
    internalStages.length === 6 &&
    internalStages.every((stage) => shouldEmitAgentStage(stage, { agentPipeline: false }) === false) &&
    internalStages.every((stage) => shouldEmitAgentStage(stage, { agentPipeline: true }) === false)
  check(
    '闸门：6 个内部编排阶段两种模式都永不落盘（v1.21.0 Part 5 契约）',
    internalHidden
  )
  const chatGate = pipelineStages.every((stage) => shouldEmitAgentStage(stage, { agentPipeline: false }) === false)
  const agentGate = pipelineStages.every((stage) => shouldEmitAgentStage(stage, { agentPipeline: true }) === true)
  const repairStagesAlways = ['error_recovery', 'permission_check'].every(
    (stage) => shouldEmitAgentStage(stage, { agentPipeline: false }) === true && shouldEmitAgentStage(stage, { agentPipeline: true }) === true
  )
  check(
    '闸门：普通聊天抑制管线阶段（Final answer · 1s 根除）；Agent 会话全保留；修复/权限阶段永远保留',
    chatGate && agentGate && repairStagesAlways
  )
}

{
  localStorage.removeItem('chat-demo:operation-capabilities')
  const { useOperationCapabilities, ingestCatalogForProvider, recordImageGenerationOutcome } = operationRegistryModule
  const { addProvider, setProviderModels, resolveImageGen, findImageModelId, setActiveProvider, updateProviderInput, removeProvider } = providersStore
  const initialCount = providersStore.useProviders.getState().providers.length
  const provider = addProvider({
    name: 'Capability Provider',
    baseUrl: 'https://cap.example.test/v1',
    kind: 'openai',
    apiKey: 'sk-cap',
    models: [model('cap-chat-1'), model('cap-image-1', ['image'])],
  })
  setActiveProvider(provider.id)
  setProviderModels(provider.id, [model('cap-chat-1'), model('cap-image-1', ['image'])])
  check(
    'store：目录刷新即摄取元数据 → 图像模型 confirmed',
    imageSelectionClass(useOperationCapabilities.getState().records, provider.id, 'cap-image-1', Date.now()) === 'confirmed'
  )
  const resolution = resolveImageGen({ chatModelId: 'cap-chat-1', chatModelOutputModalities: ['text'] })
  check(
    'store：resolveImageGen 自动层解析到 confirmed 图像模型（capabilityStatus=confirmed）',
    resolution.target?.modelId === 'cap-image-1' && resolution.capabilityStatus === 'confirmed'
  )
  check('store：findImageModelId 选中 confirmed 模型', findImageModelId(providersStore.useProviders.getState().providers.find((p) => p.id === provider.id)) === 'cap-image-1')
  recordImageGenerationOutcome(provider.id, 'cap-image-1', { ok: false, kind: 'model', detail: 'aggregator: not /images/generations' })
  const afterReject = resolveImageGen({ chatModelId: 'cap-chat-1', chatModelOutputModalities: ['text'] })
  check(
    'store：实测拒绝回执后 → 自动层诚实拒绝（no-verified-image-model），绝不静默重试',
    afterReject.target === null && afterReject.reason === 'no-verified-image-model'
  )
  recordImageGenerationOutcome(provider.id, 'cap-image-1', { ok: true, endpoint: 'https://cap.example.test/v1/images/generations' })
  const afterSuccess = resolveImageGen({ chatModelId: 'cap-chat-1', chatModelOutputModalities: ['text'] })
  check('store：成功回执后 → confirmed + 实测端点入册', afterSuccess.target?.modelId === 'cap-image-1' && afterSuccess.capability === 'server-receipt')
  updateProviderInput(provider.id, { name: 'Capability Provider', baseUrl: 'https://other.example.test/v1', apiKey: 'sk-cap' })
  check(
    'store：baseUrl 变更 → 注册表失效（回执清除，unverified 起步）',
    effectiveOperationRecord(useOperationCapabilities.getState().records, provider.id, 'cap-image-1', 'image.generation', Date.now()) === null
  )
  removeProvider(provider.id)
  check(
    'store：服务商删除 → 记录清除 + 服务商数量复原',
    Object.keys(useOperationCapabilities.getState().records).every((key) => !key.startsWith(`${provider.id}::`)) &&
      providersStore.useProviders.getState().providers.length === initialCount
  )
  localStorage.removeItem('chat-demo:operation-capabilities')
}

console.log('')
console.log(`=== Capability Intelligence v1.19.0.1: ${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) {
  process.exit(1)
}
