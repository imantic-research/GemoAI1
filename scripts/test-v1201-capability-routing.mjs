#!/usr/bin/env node
/**
 * v1.20.1 Capability & Routing — 回归套件（用户规格 1/2/3/4/5/6/7）。
 *
 * 生产故障重放（用户规格开篇）：
 *   Provider: X IA (Xiaomi MiMo Token Plan) · Model: mimo-v2.5-tts-voicedesign ·
 *   Operation: image.generation → /v1/images/generations → "Failed to fetch"。
 *
 * 本套件直接加载 unit-build.mjs 转译出的【生产模块】（modelModality /
 * operationRegistry / imageRouter / speech / errors / client），不是复制品：
 *   A1 MiMo 官方家族分类（TTS/voicedesign/voiceclone/asr/chat —— 文档级证据）
 *   A2 结构化模态分类：TTS/ASR/embedding ≠ 图像模型（incompatible ≠ unverified）
 *   A3 图像选择器：显式 MiMo TTS 选择 → 本地拒绝（model-modality-incompatible，零网络）
 *   A4 自动候选层：TTS/ASR/embedding 绝不进入图像候选
 *   A5 操作预检 validateOperation：模型×操作×端点（MiMo TTS 语音走 chat/completions）
 *   A6 操作注册表：speech.synthesis / speech.recognition / embeddings 元数据摄取
 *   A7 MiMo Token Plan 区域契约：区域识别 + 区域改写拒绝（updateProviderInput）
 *   A8 Failed-to-fetch 诚实诊断（离线 vs 跨域/DNS/TLS —— 绝不报「服务商离线」）
 *   A9 语音选择器：detectAudioModels 识别 MiMo TTS 家族（voicedesign 如实上报）
 *   A10 超时契约：timeout 种类独立分类（可重试 + 与 network 分离）
 *
 * 运行：node scripts/test-v1201-capability-routing.mjs
 */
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

const { modelModality, operationRegistry, imageRouter } = await buildAndGet()
const {
  classifyModelModality,
  imageModalityClass,
  imageIncompatibilityReason,
  validateOperation,
  canonicalOperationEndpoint,
  MIMO_TOKEN_PLAN_REGIONS,
  recognizeMiMoTokenPlanRegion,
  miMoTokenPlanRegionPreserved,
  isSpeechSynthesisModel,
  isSpeechRecognitionModel,
  isEmbeddingModel,
} = modelModality
const {
  ingestCatalogMetadata,
  effectiveOperationRecord,
  imageSelectionClass,
} = operationRegistry
const { resolveImageTarget } = imageRouter

const settingsModule = await import('file:///tmp/gemo-unit/services/settings.js')
const providersStore = await import('file:///tmp/gemo-unit/services/providers/store.js')
const errorsModule = await import('file:///tmp/gemo-unit/services/api/errors.js')
const clientModule = await import('file:///tmp/gemo-unit/services/api/client.js')
const speechModule = await import('file:///tmp/gemo-unit/services/api/speech.js')
const { ApiError: ApiErrorClass } = clientModule

const NOW = 1_700_000_000_000

// ============ A1 · MiMo 官方家族分类（用户规格 2 的官方文档基准） ============
{
  const tts = classifyModelModality({ id: 'mimo-v2.5-tts' })
  check('A1.1 mimo-v2.5-tts → speech_synthesis', tts.outputs.includes('speech-synthesis') && tts.family === 'xiaomi-mimo-tts', tts.outputs.join(','))
  check('A1.1b evidence = official-docs', tts.evidence === 'official-docs')

  const vd = classifyModelModality({ id: 'mimo-v2.5-tts-voicedesign' })
  check('A1.2 voicedesign → speech_synthesis + voice_design', vd.outputs.includes('speech-synthesis') && vd.outputs.includes('voice-design'), vd.outputs.join(','))

  const vc = classifyModelModality({ id: 'mimo-v2.5-tts-voiceclone' })
  check('A1.3 voiceclone → speech_synthesis + voice_cloning', vc.outputs.includes('speech-synthesis') && vc.outputs.includes('voice-cloning'), vc.outputs.join(','))

  const asr = classifyModelModality({ id: 'mimo-v2.5-asr' })
  check('A1.4 mimo-v2.5-asr → speech_recognition', asr.outputs.includes('speech-recognition') && !asr.outputs.includes('speech-synthesis'), asr.outputs.join(','))

  const pro = classifyModelModality({ id: 'mimo-v2.6-pro' })
  check(
    'A1.5 mimo-v2.6-pro → text/reasoning/streaming/tool-calling + multimodal',
    pro.outputs.includes('text-generation') && pro.outputs.includes('reasoning') && pro.outputs.includes('streaming') && pro.outputs.includes('tool-calling') && pro.inputs.includes('multimodal-understanding'),
    `${pro.outputs.join(',')} | in:${pro.inputs.join(',')}`
  )
  const flash = classifyModelModality({ id: 'mimo-v2.6-flash' })
  check('A1.6 mimo-v2.6-flash → same family', flash.family === 'xiaomi-mimo-chat')

  // 铁律：绝不跨模态推断
  check('A1.7 TTS 模型绝不被判为图像生成', !tts.outputs.includes('image-generation'))
  check('A1.8 chat 模型绝不被判为语音合成', !pro.outputs.includes('speech-synthesis'))

  const unknown = classifyModelModality({ id: 'some-unknown-model-x' })
  check('A1.9 无证据模型 = unknown（零输出断言）', unknown.evidence === 'none' && unknown.outputs.length === 0)
}

// ============ A2 · 结构化模态分类（incompatible ≠ unverified） ============
{
  check('A2.1 MiMo TTS → image incompatible', imageModalityClass({ id: 'mimo-v2.5-tts-voicedesign' }) === 'incompatible')
  check('A2.2 whisper → image incompatible', imageModalityClass({ id: 'whisper-large-v3' }) === 'incompatible')
  check('A2.3 text-embedding → image incompatible', imageModalityClass({ id: 'text-embedding-3-large' }) === 'incompatible')
  check('A2.4 cogvideo → image incompatible（视频家族）', imageModalityClass({ id: 'cogvideox-2' }) === 'incompatible')
  check('A2.5 元数据 image 输出 → compatible-declared', imageModalityClass({ id: 'any-model', outputModalities: ['image'] }) === 'compatible-declared')
  check('A2.6 无证据文本模型 → unverified（保留展示）', imageModalityClass({ id: 'generic-chat-model' }) === 'unverified')
  check('A2.7 不兼容原因可读（TTS）', imageIncompatibilityReason({ id: 'mimo-v2.5-tts' }) === 'speech-synthesis')
  check('A2.8 不兼容原因可读（embedding）', imageIncompatibilityReason({ id: 'bge-m3' }) === 'embeddings')
}

// ============ A3 · 图像选择器：显式 MiMo TTS → 本地拒绝（生产故障重放） ============
{
  const provider = {
    id: 'x-ia-mimo',
    name: 'X IA (Xiaomi MiMo Token Plan)',
    models: [
      { id: 'mimo-v2.6-pro', outputModalities: [] },
      { id: 'mimo-v2.5-tts', outputModalities: [] },
      { id: 'mimo-v2.5-tts-voicedesign', outputModalities: [] },
      { id: 'mimo-v2.5-asr', outputModalities: [] },
      { id: 'flux-schnell', outputModalities: ['image'] },
    ],
  }
  const resolution = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: provider.id,
    imageModelId: 'mimo-v2.5-tts-voicedesign',
    providers: [provider],
    activeProviderId: provider.id,
    activeModelId: 'mimo-v2.6-pro',
    registry: { records: {}, now: NOW },
  })
  check('A3.1 显式 MiMo TTS → 拒绝（target null）', resolution.target === null)
  check('A3.2 拒绝原因 = model-modality-incompatible', resolution.reason === 'model-modality-incompatible')
  check('A3.3 拒绝携带完整解释（含冲突模态）', (resolution.incompatibility?.explanation ?? '').includes('speech'))
  check('A3.4 拒绝携带替代建议', (resolution.incompatibility?.recommendation ?? '').length > 10)
  // 显式图像模型仍然可用（用户权威保留）
  const okResolution = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: provider.id,
    imageModelId: 'flux-schnell',
    providers: [provider],
    activeProviderId: provider.id,
    activeModelId: 'mimo-v2.6-pro',
    registry: { records: {}, now: NOW },
  })
  check('A3.5 显式图像模型照常解析', okResolution.target?.modelId === 'flux-schnell')
  // 自动层：挑不出图像模型时如实拒绝（不落到 TTS）—— 纯 TTS+chat 目录（无任何图像模型）
  const ttsOnlyProvider = {
    id: 'x-ia-mimo-tts-only',
    name: 'X IA TTS only',
    models: [
      { id: 'mimo-v2.6-pro', outputModalities: [] },
      { id: 'mimo-v2.5-tts', outputModalities: [] },
      { id: 'mimo-v2.5-asr', outputModalities: [] },
    ],
  }
  const autoResolution = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: [ttsOnlyProvider],
    activeProviderId: ttsOnlyProvider.id,
    activeModelId: 'mimo-v2.6-pro',
    registry: { records: {}, now: NOW },
  })
  check(
    'A3.6 自动层在纯 TTS+chat 服务商上如实拒绝（绝不选 TTS）',
    autoResolution.target === null && (autoResolution.reason === 'no-image-model' || autoResolution.reason === 'explicit-provider-no-image-model'),
    autoResolution.reason ?? ''
  )
}

// ============ A4 · 自动候选层排除（含元数据 audio 输出的模型） ============
{
  const provider = {
    id: 'p-audio',
    name: 'P',
    models: [
      { id: 'tts-1', outputModalities: ['audio'] },
      { id: 'img-model', outputModalities: ['image'] },
    ],
  }
  const resolution = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: provider.id,
    imageModelId: null,
    providers: [provider],
    activeProviderId: provider.id,
    activeModelId: 'img-model',
    registry: { records: {}, now: NOW },
  })
  check('A4.1 自动挑选跳过 audio 输出模型', resolution.target?.modelId === 'img-model')
}

// ============ A5 · 操作预检 validateOperation（模型×操作×端点） ============
{
  const blocked = validateOperation({ operation: 'image.generation', protocol: 'openai', baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1', modelId: 'mimo-v2.5-tts-voicedesign' })
  check('A5.1 MiMo TTS × image.generation → 不兼容', blocked.compatible === false && blocked.reason === 'model-modality-incompatible')
  check('A5.2 拒绝解释含冲突模态名', blocked.explanation.includes('speech-synthesis'))

  const speech = validateOperation({ operation: 'speech.synthesis', protocol: 'openai', baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1', modelId: 'mimo-v2.5-tts' })
  check('A5.3 MiMo TTS × speech.synthesis → 兼容', speech.compatible === true)
  check('A5.4 MiMo TTS 规范端点 = /chat/completions（官方协议形状）', (speech.endpoint ?? '').endsWith('/chat/completions'), speech.endpoint)

  const stdTts = validateOperation({ operation: 'speech.synthesis', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', modelId: 'tts-1' })
  check('A5.5 标准 TTS 规范端点 = /audio/speech', (stdTts.endpoint ?? '').endsWith('/audio/speech'))

  const asr = validateOperation({ operation: 'speech.recognition', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', modelId: 'whisper-1' })
  check('A5.6 ASR 规范端点 = /audio/transcriptions', (asr.endpoint ?? '').endsWith('/audio/transcriptions'))

  const embedding = validateOperation({ operation: 'embeddings', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', modelId: 'text-embedding-3-small' })
  check('A5.7 embeddings 规范端点 = /embeddings', (embedding.endpoint ?? '').endsWith('/embeddings'))

  const asrImage = validateOperation({ operation: 'image.generation', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', modelId: 'whisper-1' })
  check('A5.8 ASR × image.generation → 不兼容', asrImage.compatible === false)

  const deepseekImage = validateOperation({ operation: 'image.generation', protocol: 'deepseek', baseUrl: 'https://api.deepseek.com', modelId: 'deepseek-chat' })
  check('A5.9 deepseek 专有协议 × 图像 → 协议不支持', deepseekImage.compatible === false && deepseekImage.reason === 'protocol-unsupported')

  const chat = validateOperation({ operation: 'chat.completion', protocol: 'openai', baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1', modelId: 'mimo-v2.6-pro' })
  check('A5.10 chat.completion 端点规范', (chat.endpoint ?? '').endsWith('/chat/completions'))

  const chatImage = validateOperation({ operation: 'image.generation', protocol: 'openai', baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1', modelId: 'mimo-v2.6-pro' })
  check('A5.11 chat 模型 × 图像 = unverified（不拒绝也不确认）', chatImage.compatible === true && chatImage.explanation.includes('unverified'))

  check('A5.12 canonicalOperationEndpoint 独立可查', (canonicalOperationEndpoint('image.generation', 'https://x.example/v1', 'm') ?? '').endsWith('/images/generations'))
}

// ============ A6 · 操作注册表：语音/向量元数据摄取 ============
{
  const models = [
    { id: 'mimo-v2.5-tts', outputModalities: ['audio'], inputModalities: ['text'] },
    { id: 'mimo-v2.5-asr', outputModalities: ['text'], inputModalities: ['audio'] },
    { id: 'text-embedding-3', outputModalities: ['embedding'], inputModalities: ['text'] },
    { id: 'chat-model', outputModalities: [], inputModalities: [] },
  ]
  let state = {}
  state = ingestCatalogMetadata(state, 'prov', models, NOW)
  const ttsRec = effectiveOperationRecord(state, 'prov', 'mimo-v2.5-tts', 'speech.synthesis', NOW)
  check('A6.1 audio 输出 → speech.synthesis supported', ttsRec?.status === 'supported' && ttsRec?.evidence === 'metadata')
  const asrRec = effectiveOperationRecord(state, 'prov', 'mimo-v2.5-asr', 'speech.recognition', NOW)
  check('A6.2 audio 输入 → speech.recognition supported', asrRec?.status === 'supported')
  // 能听 ≠ 能说
  const asrTts = effectiveOperationRecord(state, 'prov', 'mimo-v2.5-asr', 'speech.synthesis', NOW)
  check('A6.3 ASR 模型对 speech.synthesis = unsupported（输入/输出独立）', asrTts?.status === 'unsupported')
  const embRec = effectiveOperationRecord(state, 'prov', 'text-embedding-3', 'embeddings', NOW)
  check('A6.4 embedding 元数据 → embeddings supported', embRec?.status === 'supported')
  const chatImage = effectiveOperationRecord(state, 'prov', 'chat-model', 'image.generation', NOW)
  check('A6.5 空模态 → 不写记录（unknown）', chatImage === null)
  // server-receipt 永不被 metadata 覆盖
  let state2 = operationRegistry.recordOperationPositive({}, 'prov', 'mimo-v2.5-tts', 'speech.synthesis', '/chat/completions', NOW)
  state2 = ingestCatalogMetadata(state2, 'prov', models, NOW + 1000)
  const receipt = effectiveOperationRecord(state2, 'prov', 'mimo-v2.5-tts', 'speech.synthesis', NOW + 1000)
  check('A6.6 server-receipt 优先于 metadata', receipt?.evidence === 'server-receipt' && receipt?.endpoint === '/chat/completions')
  // 图像选择分类与注册表联动：audio 元数据明示输出不含 image → 图像口径 excluded
  //（比 unverified 更强 —— 服务商声明了非图像输出，这不是猜测）
  check('A6.7 audio 元数据模型在图像口径 = excluded（声明级排除）', imageSelectionClass(state, 'prov', 'mimo-v2.5-tts', NOW) === 'excluded')
}

// ============ A7 · MiMo Token Plan 区域契约 ============
{
  check('A7.1 三个官方区域端点登记', MIMO_TOKEN_PLAN_REGIONS.length === 3 && MIMO_TOKEN_PLAN_REGIONS.some((r) => r.baseUrl.includes('sgp')) && MIMO_TOKEN_PLAN_REGIONS.some((r) => r.baseUrl.includes('ams')))
  const sg = recognizeMiMoTokenPlanRegion('https://token-plan-sgp.xiaomimimo.com/v1')
  check('A7.2 Singapore 识别', sg?.regionId === 'singapore')
  const cn = recognizeMiMoTokenPlanRegion('https://token-plan-cn.xiaomimimo.com/v1/')
  check('A7.3 China 识别（尾斜杠容忍）', cn?.regionId === 'china')
  const eu = recognizeMiMoTokenPlanRegion('https://token-plan-ams.xiaomimimo.com/v1')
  check('A7.4 Europe 识别', eu?.regionId === 'europe')
  check('A7.5 非 Token Plan → null', recognizeMiMoTokenPlanRegion('https://api.deepseek.com/v1') === null)

  check('A7.6 同区域 baseUrl 变体 → 保持', miMoTokenPlanRegionPreserved('https://token-plan-sgp.xiaomimimo.com/v1', 'https://token-plan-sgp.xiaomimimo.com/v1/') === true)
  check('A7.7 跨区域改写 → 拒绝（sgp→ams）', miMoTokenPlanRegionPreserved('https://token-plan-sgp.xiaomimimo.com/v1', 'https://token-plan-ams.xiaomimimo.com/v1') === false)
  check('A7.8 非双方 Token Plan → 无关（保持）', miMoTokenPlanRegionPreserved('https://a.example/v1', 'https://b.example/v1') === true)

  // updateProviderInput：跨区域改写被拒绝（抛出精确错误），同区域照常保存
  const { useProviders } = providersStore
  const settingsState = settingsModule.useSettings
  const previousKind = settingsState.getState().imageProviderId
  settingsState.setState({ imageProviderId: null, imageModelId: null })
  const withKey = settingsModule.useSettings.getState().apiKey ?? ''
  settingsState.setState({ apiKey: withKey })
  const before = JSON.parse(JSON.stringify(useProviders.getState().providers))
  const testProvider = {
    id: 'mimo-plan',
    name: 'X IA MiMo',
    baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1',
    kind: 'openai',
    builtIn: false,
    apiKey: 'sk-token-plan-test',
    createdAt: NOW,
    models: [],
    modelsFetchedAt: null,
    defaultModel: null,
  }
  useProviders.setState({ providers: [...useProviders.getState().providers, testProvider] })
  let threw = null
  try {
    providersStore.updateProviderInput('mimo-plan', { name: 'X IA MiMo', baseUrl: 'https://token-plan-ams.xiaomimimo.com/v1', apiKey: 'sk-token-plan-test' })
  } catch (error) {
    threw = error
  }
  check('A7.9 跨区域保存被拒绝（显式错误）', threw instanceof Error && /region mismatch/i.test(threw.message))
  check('A7.10 区域原样保留（baseUrl 未被改写）', useProviders.getState().providers.find((p) => p.id === 'mimo-plan')?.baseUrl === 'https://token-plan-sgp.xiaomimimo.com/v1')
  // 同区域照常
  providersStore.updateProviderInput('mimo-plan', { name: 'X IA MiMo SG', baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1', apiKey: 'sk-token-plan-test' })
  check('A7.11 同区域更新照常（名称生效）', useProviders.getState().providers.find((p) => p.id === 'mimo-plan')?.name === 'X IA MiMo SG')
  // 连接测试与推理共用同一 baseUrl（getProviderContext 真源）
  const context = providersStore.getProviderContext(useProviders.getState().providers.find((p) => p.id === 'mimo-plan'))
  check('A7.12 连接上下文使用同区域 baseUrl', context.baseUrl === 'https://token-plan-sgp.xiaomimimo.com/v1')
  // 清理：还原状态
  useProviders.setState({ providers: before })
  settingsState.setState({ imageProviderId: previousKind })
}

// ============ A8 · Failed-to-fetch 诚实诊断 ============
{
  const offlineError = new TypeError('Failed to fetch')
  globalThis.navigator ??= {}
  const realOnLine = globalThis.navigator.onLine
  globalThis.navigator.onLine = false
  const offline = clientModule.classifyNetworkFailure(offlineError)
  check('A8.1 离线 → 明确 offline 说明', offline.message.includes('offline'))
  globalThis.navigator.onLine = true
  const cors = clientModule.classifyNetworkFailure(new TypeError('Failed to fetch'))
  check('A8.2 在线 Failed to fetch → 诚实列举 CORS/DNS/TLS/拒绝', /CORS/.test(cors.message) && /DNS/.test(cors.message) && /TLS/.test(cors.message) && /refused/.test(cors.message))
  check('A8.3 绝不声称「服务商离线」', !cors.message.toLowerCase().includes('provider offline'))
  check('A8.4 绝不泄露 Key（诊断消息无 Bearer）', !cors.message.includes('Bearer') && !cors.message.includes('sk-'))
  globalThis.navigator.onLine = realOnLine
}

// ============ A9 · 语音选择器（speech-generation selector） ============
{
  const provider = {
    name: 'X IA MiMo',
    models: [
      { id: 'mimo-v2.6-pro', inputModalities: ['text'], outputModalities: ['text'] },
      { id: 'mimo-v2.5-tts-voicedesign', inputModalities: ['text'], outputModalities: [] },
      { id: 'mimo-v2.5-tts', inputModalities: ['text'], outputModalities: [] },
      { id: 'mimo-v2.5-asr', inputModalities: [], outputModalities: [] },
    ],
  }
  const models = speechModule.detectAudioModels(provider)
  check('A9.1 MiMo TTS 家族进入语音合成选择器', models.tts === 'mimo-v2.5-tts-voicedesign' || models.tts === 'mimo-v2.5-tts', String(models.tts))
  check('A9.2 MiMo ASR 进入语音识别选择器', models.asr === 'mimo-v2.5-asr', String(models.asr))
  check('A9.3 voicedesign 能力如实上报', models.voiceDesign === 'mimo-v2.5-tts-voicedesign', String(models.voiceDesign))
  check('A9.4 聊天模型绝不进语音选择器', models.tts !== 'mimo-v2.6-pro' && models.asr !== 'mimo-v2.6-pro')
  check('A9.5 结构化判定函数与家族表一致', isSpeechSynthesisModel({ id: 'mimo-v2.5-tts' }) === true && isSpeechRecognitionModel({ id: 'mimo-v2.5-asr' }) === true && isEmbeddingModel({ id: 'nomic-embed-text' }) === true)
}

// ============ A10 · 超时契约 ============
{
  const timeoutError = new ApiErrorClass('timeout', 'connection timeout', undefined)
  check('A10.1 timeout 分类独立（非 network/other）', errorsModule.classifyApiError(timeoutError) === 'timeout')
  check('A10.2 timeout 可重试', errorsModule.isRetryableApiError(timeoutError) === true)
  const networkError = new ApiErrorClass('network', 'Failed to fetch')
  check('A10.3 network 分类保持', errorsModule.classifyApiError(networkError) === 'network')
  const recovery = await import('file:///tmp/gemo-unit/services/agent/recovery.js')
  check('A10.4 timeout 纳入断线恢复', recovery.isRecoverableNetworkError(timeoutError) === true)
  check('A10.5 http 400 不可重试（回归）', errorsModule.isRetryableApiError(new ApiErrorClass('http', 'bad request', 400)) === false)
}

console.log(`\n=== Capability & Routing v1.20.1: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
