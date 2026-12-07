#!/usr/bin/env node
/**
 * v1.19.0.1 — Image Router 根因修复回归套件（用户需求 8 的十个案例 + 根因锁定）。
 * 直接加载 unit-build.mjs 转译出的生产模块（imageRouter / imageGen / store /
 * settings），不是复制品；HTTP 层用本地真实 fetch 服务器验证端点选择、请求体、
 * 解析与「回退绝不改操作类型」。
 *
 * 覆盖（编号对应用户需求 8 的清单）：
 *   R1 聊天使用其配置的聊天服务商与模型（resolver 不碰聊天目标）
 *   R2 图像生成使用其配置的图像服务商与模型（显式逐字采用）
 *   R3 改聊天模型不改图像模型
 *   R4 改图像模型不改聊天模型
 *   R5 Image Test 使用正确的图像端点（端点候选推导）
 *   R6 重载后两份配置独立保留（localStorage + 模块重载模拟刷新）
 *   R7 不支持的模型给出准确错误（fireworks 风格报文 → model 分类）
 *   R8 支持的图像模型到达正确端点（真实 HTTP + 请求体断言）
 *   R9 真实生成的图像被解析并展示（b64 → data URL）
 *   R10 服务商回退绝不改变操作类型（聊天端点零请求 + operation 门）
 *
 * 根因锁定（实测故障回放）：
 *   X1 纯文本聊天模型（deepseek 形 id，仅视觉输入元数据）在自动层绝不进入图像路由
 *   X2 显式服务商挑不出图像模型 → 如实拒绝（绝不静默改用聊天服务商）
 *   X3 显式服务商已删除 → 如实拒绝
 *   X4 图像编辑操作在触碰网络前如实拒绝（unsupported operation）
 *
 * 运行：node scripts/test-v1190-image-router.mjs
 */
import http from 'node:http'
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

const { imageRouter, imageGen } = await buildAndGet()
const { resolveImageTarget } = imageRouter
const { isImageModel, imageEndpointCandidates, generateImage, classifyImageError } = imageGen
// 分类逻辑用 instanceof 判别 —— 必须拿转译产物里「同一个」ApiError 类
const { ApiError: ApiErrorClass } = await import('file:///tmp/gemo-unit/services/api/client.js')
// store / settings（zustand 层 —— Node 跑得动的转译产物）
const providersStore = await import('file:///tmp/gemo-unit/services/providers/store.js')
const settingsModule = await import('file:///tmp/gemo-unit/services/settings.js')

// ---------- 测试夹具：两个服务商 + 一个纯文本聊天模型（实测故障形状） ----------
const CHAT_TEXT_MODEL = 'fireworks_ai/accounts/fireworks/routers/deepseek-v4p1-flash-1017-flex'
const providersFixture = [
  {
    id: 'prov-chat',
    name: 'Chat Aggregator',
    models: [
      { id: CHAT_TEXT_MODEL, outputModalities: ['text'] },
      { id: 'glm-5.3', outputModalities: ['text'] },
    ],
  },
  {
    id: 'prov-chat-img',
    name: 'Chat Aggregator With Image Model',
    models: [
      { id: CHAT_TEXT_MODEL, outputModalities: ['text'] },
      { id: 'chat-provider-img-model', outputModalities: ['image'] },
    ],
  },
  {
    id: 'prov-pattern',
    name: 'Pattern Provider',
    models: [{ id: 'flux-1.1-pro', outputModalities: ['text'] }], // 无元数据，仅 id 特征
  },
  {
    id: 'prov-img',
    name: 'Image Provider',
    models: [
      { id: 'img-model', outputModalities: ['image'] },
      { id: 'flux-1.1-pro', outputModalities: ['text'] }, // 无元数据但 id 特征可识别
      { id: 'chat-only-in-img-provider', outputModalities: ['text'] },
    ],
  },
]

// ============ Part A · 权威解析层（imageRouter 纯函数） ============
{
  // R2 — 显式服务商 + 显式模型：逐字采用（即便元数据不认识它 —— 用户权威）
  const r2 = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: 'prov-img',
    imageModelId: 'img-model',
    providers: providersFixture,
    activeProviderId: 'prov-chat',
    activeModelId: CHAT_TEXT_MODEL,
    activeModelOutputModalities: ['text'],
  })
  check(
    'R2 显式图像配置逐字采用（provider+model 精确命中，layer=explicit-model）',
    r2.target?.providerId === 'prov-img' && r2.target?.modelId === 'img-model' && r2.layer === 'explicit-model' && r2.target.source === 'explicit',
    JSON.stringify(r2)
  )
  check(
    'R2 能力依据 = user-selected（不二次猜疑用户选择）',
    r2.capability === 'user-selected'
  )

  // R2b — 显式服务商 + 未选模型：仅在该服务商内部自动挑选
  const r2b = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: 'prov-img',
    imageModelId: null,
    providers: providersFixture,
    activeProviderId: 'prov-chat',
    activeModelId: CHAT_TEXT_MODEL,
  })
  check(
    'R2b 显式服务商内自动挑选图像模型（不跨服务商）',
    r2b.target?.providerId === 'prov-img' && r2b.target?.modelId === 'img-model' && r2b.layer === 'explicit-provider'
  )

  // X2 — 显式服务商挑不出图像模型：如实拒绝（旧行为会静默改用聊天服务商）
  const x2 = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: 'prov-chat',
    imageModelId: null,
    providers: providersFixture,
    activeProviderId: 'prov-chat',
    activeModelId: CHAT_TEXT_MODEL,
  })
  check(
    'X2 显式服务商无图像模型 → 如实拒绝（绝不静默落到聊天服务商）',
    x2.target === null && x2.reason === 'explicit-provider-no-image-model' && x2.layer === 'none',
    JSON.stringify(x2)
  )

  // X3 — 显式服务商已被删除：如实拒绝
  const x3 = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: 'deleted-provider',
    imageModelId: 'whatever',
    providers: providersFixture,
    activeProviderId: 'prov-chat',
    activeModelId: CHAT_TEXT_MODEL,
  })
  check(
    'X3 显式服务商已删除 → 如实拒绝（explicit-provider-missing）',
    x3.target === null && x3.reason === 'explicit-provider-missing'
  )

  // X1 — 实测故障回放：纯文本聊天模型（仅视觉输入元数据）在自动层绝不进入图像路由
  const x1 = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: providersFixture,
    activeProviderId: 'prov-chat',
    activeModelId: CHAT_TEXT_MODEL,
    activeModelOutputModalities: ['text'],
  })
  check(
    'X1a 纯文本聊天模型不被当作图像模型（服务商无图像模型 → 诚实拒绝，绝不劫持）',
    x1.target === null && x1.reason === 'no-image-model' && x1.target !== CHAT_TEXT_MODEL,
    JSON.stringify(x1)
  )
  const x1b = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: providersFixture,
    activeProviderId: 'prov-chat-img',
    activeModelId: CHAT_TEXT_MODEL,
    activeModelOutputModalities: ['text'],
  })
  check(
    'X1b 聊天服务商注册表里有真图像模型 → 自动层挑它（而非聊天模型）',
    x1b.layer === 'provider-auto' && x1b.target?.modelId === 'chat-provider-img-model',
    JSON.stringify(x1b)
  )
  // id 特征证据仅在自动层标注：仅凭 id 识别的图像模型被如实标注
  const patternPick = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: 'prov-pattern',
    imageModelId: null,
    providers: providersFixture,
    activeProviderId: 'prov-chat',
    activeModelId: CHAT_TEXT_MODEL,
  })
  check(
    'R4b 仅凭 id 特征自动挑选的图像模型被如实标注（capability=id-pattern）',
    patternPick.layer === 'explicit-provider' && patternPick.target?.modelId === 'flux-1.1-pro' && patternPick.capability === 'id-pattern',
    JSON.stringify(patternPick)
  )

  // 视觉输入 ≠ 图像输出：inputModalities 含 image 但 outputModalities 只有 text 的模型
  check(
    '视觉输入 ≠ 图像生成（vision 输入模型在自动层不算图像模型）',
    !isImageModel({ id: 'deepseek-v4.1-flash-1017', outputModalities: ['text'] }) &&
      !isImageModel({ id: 'fireworks_ai/accounts/fireworks/routers/deepseek-v4p1-flash-1017-flex' })
  )

  // A5 — 无显式配置 + 聊天模型真具备图像输出：聊天模型层保留（真实图像聊天模型）
  const a5 = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: providersFixture,
    activeProviderId: 'prov-chat',
    activeModelId: 'google-gemini-image',
    activeModelOutputModalities: ['text', 'image'],
  })
  check(
    'A5 真图像聊天模型 + 无显式配置 → chat-model 层用它（既有行为保留）',
    a5.layer === 'chat-model' && a5.target?.modelId === 'google-gemini-image' && a5.target?.providerId === 'prov-chat'
  )

  // A8 — 谁都没有 → 诚实拒绝
  const a8 = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: [{ id: 'p', name: 'P', models: [{ id: 'text-only', outputModalities: ['text'] }] }],
    activeProviderId: 'p',
    activeModelId: 'text-only',
    activeModelOutputModalities: ['text'],
  })
  check(
    'A8 全部服务商无图像模型 → null + no-image-model（诚实告知路径）',
    a8.target === null && a8.reason === 'no-image-model'
  )

  // X4 / 操作类型门 —— 解析器层面
  const opEdit = resolveImageTarget({
    operation: 'image.edit',
    imageProviderId: 'prov-img',
    imageModelId: 'img-model',
    providers: providersFixture,
    activeProviderId: 'prov-chat',
    activeModelId: CHAT_TEXT_MODEL,
  })
  const opChat = resolveImageTarget({
    operation: 'chat.completion',
    imageProviderId: 'prov-img',
    imageModelId: 'img-model',
    providers: providersFixture,
    activeProviderId: 'prov-chat',
    activeModelId: CHAT_TEXT_MODEL,
  })
  check(
    'X4 操作类型显式贯穿：image.edit / chat.completion 在解析层即拒绝',
    opEdit.reason === 'operation-unsupported' && opChat.reason === 'operation-unsupported' &&
      opEdit.target === null && opChat.target === null
  )
}

// ============ Part B · store / settings 集成（配置隔离 + 持久化） ============
{
  const { useProviders, resolveImageGen, addProvider, setProviderDefaultModel, setActiveProvider } = providersStore
  const { useSettings, setImageGenTarget, setApiKey } = settingsModule

  // 干净起点：清盘后重建注册表（官方服务商由 addProvider 之外的内建合并负责）
  localStorage.store.delete('chat-demo:providers')
  localStorage.store.delete('chat-demo:active-provider')
  localStorage.store.delete('chat-demo:image-provider')
  localStorage.store.delete('chat-demo:image-model')
  localStorage.store.delete('chat-demo:api-key')
  useProviders.setState({ providers: [], activeId: '' })
  const chatProvider = addProvider({
    name: 'Chat Aggregator',
    baseUrl: 'https://chat.example.test/v1',
    kind: 'openai',
    apiKey: 'sk-chat-key',
    models: [
      { id: CHAT_TEXT_MODEL, name: CHAT_TEXT_MODEL, ready: true, streaming: true, inputModalities: ['text'], outputModalities: ['text'] },
      { id: 'glm-5.3', name: 'GLM', ready: true, streaming: true, inputModalities: ['text'], outputModalities: ['text'] },
    ],
  })
  const imgProvider = addProvider({
    name: 'Image Provider',
    baseUrl: 'https://img.example.test/v1',
    kind: 'openai',
    apiKey: 'sk-image-key',
    models: providersFixture.find((p) => p.id === 'prov-img').models.map((m) => ({ id: m.id, name: m.id, ready: true, streaming: true, inputModalities: ['text'], outputModalities: m.outputModalities })),
  })
  setProviderDefaultModel(chatProvider.id, CHAT_TEXT_MODEL)
  setActiveProvider(chatProvider.id)

  // R2 + R1 — 显式图像配置生效；聊天配置独立
  setImageGenTarget(imgProvider.id, 'img-model')
  const r = resolveImageGen({ chatModelId: CHAT_TEXT_MODEL, chatModelOutputModalities: ['text'] })
  check(
    'B-R2 store 解析：图像目标 = 显式图像服务商 + 显式图像模型',
    r.target?.provider.id === imgProvider.id && r.target?.modelId === 'img-model' && r.layer === 'explicit-model'
  )
  check(
    'B-R1 聊天上下文独立：图像解析不改变激活服务商 / 聊天模型',
    useProviders.getState().activeId === chatProvider.id && useProviders.getState().providers.find((p) => p.id === chatProvider.id).defaultModel === CHAT_TEXT_MODEL
  )
  check(
    'B-R2 请求上下文来自图像服务商（baseUrl + 专属 Key，绝无聊天 Key 混入）',
    r.target?.context.baseUrl === 'https://img.example.test/v1' && r.target?.context.apiKey === 'sk-image-key'
  )

  // R3 — 改聊天模型不改图像模型
  setProviderDefaultModel(chatProvider.id, 'glm-5.3')
  const r3 = resolveImageGen({ chatModelId: 'glm-5.3', chatModelOutputModalities: ['text'] })
  check(
    'R3 改聊天模型后图像目标不变（仍是显式 img-model）',
    r3.target?.modelId === 'img-model' && r3.target?.provider.id === imgProvider.id
  )

  // R4 — 改图像模型不改聊天模型
  setImageGenTarget(imgProvider.id, 'flux-1.1-pro')
  const r4 = resolveImageGen({ chatModelId: 'glm-5.3', chatModelOutputModalities: ['text'] })
  check(
    'R4 改图像模型后聊天配置不变（defaultModel / apiKey 不动）',
    r4.target?.modelId === 'flux-1.1-pro' &&
      useProviders.getState().providers.find((p) => p.id === chatProvider.id).defaultModel === 'glm-5.3'
  )
  // 显式模型逐字采用 → 依据 = user-selected（不二次猜疑用户选择）
  check(
    'R4c 显式所选模型如实标注（capability=user-selected）',
    r4.target?.resolution.capability === 'user-selected'
  )

  // R6 — 持久化：settings 键与 providers 记录都已写盘；模块重载（模拟刷新）后原样恢复
  check(
    'R6a 图像配置独立持久化（chat-demo:image-provider / image-model 两键）',
    localStorage.getItem('chat-demo:image-provider') === imgProvider.id &&
      localStorage.getItem('chat-demo:image-model') === 'flux-1.1-pro'
  )
  const freshSettings = await import('file:///tmp/gemo-unit/services/settings.js?reload=1')
  const freshProviders = await import('file:///tmp/gemo-unit/services/providers/store.js?reload=1')
  check(
    'R6b 刷新后两份配置独立恢复（图像 = flux-1.1-pro；聊天 = glm-5.3）',
    freshSettings.useSettings.getState().imageProviderId === imgProvider.id &&
      freshSettings.useSettings.getState().imageModelId === 'flux-1.1-pro' &&
      freshProviders.useProviders.getState().providers.find((p) => p.id === chatProvider.id)?.defaultModel === 'glm-5.3'
  )
  check(
    'R6c 刷新后解析结果与刷新前一致（显示即所用跨刷新成立）',
    freshProviders.resolveImageGen({ chatModelId: 'glm-5.3', chatModelOutputModalities: ['text'] }).target?.modelId === 'flux-1.1-pro'
  )

  // 聊天 Key 与图像 Key 完全隔离（settings.apiKey 只服务 deepseek 形服务商）
  setApiKey('sk-chat-global')
  check(
    'R1b 聊天全局 Key 不混入图像上下文（图像服务商仍用自身 Key）',
    freshProviders.resolveImageGen({ chatModelId: 'glm-5.3', chatModelOutputModalities: ['text'] }).target?.context.apiKey === 'sk-image-key'
  )
}

// ============ Part C · 端点选择 / 请求体 / 解析 / 回退（本地真实 HTTP） ============
{
  const PNG_1PX_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const hits = { imageGeneration: 0, imageGenerationV1: 0, chatCompletions: 0 }
  const seenModels = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      let body = {}
      try {
        body = JSON.parse(raw || '{}')
      } catch {}
      const path = req.url.split('?')[0]
      if (req.method === 'POST' && (path === '/images/generations' || path === '/v1/images/generations')) {
        if (path === '/images/generations') {
          hits.imageGeneration += 1
        } else {
          hits.imageGenerationV1 += 1
        }
        seenModels.push({ path, model: body.model })
        if (body.model === 'chat-only-model') {
          // 实测故障原文形状（聚合网关回传上游报文）—— 两个图像端点路径都拒绝
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            error: {
              message: 'Model accounts/fireworks/routers/deepseek-v4p1-flash-1017-flex supports /chat/completions and /responses, but not /images/generations.',
            },
          }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: [{ b64_json: PNG_1PX_B64 }] }))
        return
      }
      if (req.method === 'POST' && path === '/chat/completions') {
        hits.chatCompletions += 1
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }))
        return
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('404 page not found')
    })
  })
  await new Promise((resolveWait) => server.listen(0, '127.0.0.1', resolveWait))
  const port = server.address().port
  const base = `http://127.0.0.1:${port}/v1`

  try {
    // R5 — 端点候选推导：base 已带 /v1 → 标准路径即正确端点
    const candidates = imageEndpointCandidates(base, 'img-model')
    check(
      'R5 带版本段的 base 推导出正确图像端点',
      candidates.length === 1 && candidates[0] === `${base}/images/generations`,
      JSON.stringify(candidates)
    )

    // R8 + R9 — 支持的图像模型到达正确端点；请求体 model = 显式所选；b64 → data URL
    const context = { id: 'http-test', name: 'HTTP Test', baseUrl: base, kind: 'openai', apiKey: 'sk-test' }
    const gen = await generateImage(context, 'img-model', 'a red circle')
    check(
      'R8 图像模型到达正确端点（/v1/images/generations，请求体 model=img-model）',
      gen.endpoint === `${base}/images/generations` && seenModels.some((m) => m.path === '/v1/images/generations' && m.model === 'img-model')
    )
    check(
      'R9 真实生成图像被解析（b64_json → data:image/png;base64）',
      gen.src === `data:image/png;base64,${PNG_1PX_B64}`
    )

    // R7 — 不支持的模型：准确错误（fireworks 风格报文 → model 分类，绝不换操作重试）
    let modelError = null
    try {
      await generateImage({ ...context, id: 'http-test-2' }, 'chat-only-model', 'a red circle')
    } catch (error) {
      modelError = error
    }
    const classified = classifyImageError(modelError)
    check(
      'R7 不支持的模型 → 准确的 model 分类（实测故障原文形状）',
      modelError instanceof ApiErrorClass && classified.kind === 'model' &&
        /images\/generations/.test(classified.message) && /chat\/completions/.test(classified.message),
      `kind=${classified.kind}`
    )
    check(
      'R7b 该失败不触发聊天端点回退（chat/completions 零请求）',
      hits.chatCompletions === 0
    )

    // X4 — 图像编辑操作：触碰网络前如实拒绝
    let editError = null
    let editHttpHits = hits.imageGeneration + hits.imageGenerationV1
    try {
      await generateImage({ ...context, id: 'http-test-3' }, 'img-model', 'edit this', undefined, { operation: 'image.edit' })
    } catch (error) {
      editError = error
    }
    check(
      'X4 image.edit 在适配器层被拒（未发任何 HTTP 请求）',
      editError instanceof ApiErrorClass && /image.edit/.test(editError.message) &&
        hits.imageGeneration + hits.imageGenerationV1 === editHttpHits
    )

    // R10 — 全部端点 404 的服务商：错误如实分类为 no-endpoint，绝不改发聊天请求
    const deadBase = `http://127.0.0.1:${port}/nonexistent-v1`
    let noEndpointError = null
    try {
      await generateImage({ ...context, id: 'http-test-4', baseUrl: deadBase }, 'img-model', 'a red circle')
    } catch (error) {
      noEndpointError = error
    }
    const deadClassified = classifyImageError(noEndpointError)
    check(
      'R10 全端点 404 → no-endpoint（诚实「无图像 API」），聊天端点零请求',
      deadClassified.kind === 'no-endpoint' && hits.chatCompletions === 0,
      `kind=${deadClassified.kind}`
    )
  } finally {
    server.close()
  }
}

console.log(`\n=== Image Router v1.19.0.1: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
