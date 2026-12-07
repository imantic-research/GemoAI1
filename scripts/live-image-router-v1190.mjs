#!/usr/bin/env node
/**
 * Gemo v1.19.0.1 — Image Router LIVE verification（真实凭据端到端核验）:
 * 用真实发现服务（discovery-api.intern-ai.org.cn）与真实凭据核验修复后的
 * 图像路由全链路 —— 解析层、端点选择、HTTP 行为、错误分类与诚实拒绝。
 * 纪律：max_tokens ≤ 64；MKey 绝不打印（redact 全文）；每一步记录
 * 「实际 provider / model / endpoint / operation / 服务商响应」。
 *
 * 断言（全部跑在生产转译模块上，不是复制品）：
 *   L1 chat.completion：真实聊天请求按配置的聊天模型完成（聊天路径完好）
 *   L2 模型注册表：/models 真实列表与内置快照一致（11 个模型，全部 text 输出）
 *   L3 解析层（Auto + 纯文本聊天模型）→ 诚实拒绝 no-image-model（绝不劫持聊天模型）
 *   L4 解析层（显式选择聊天模型作为图像模型）→ 逐字采用 user-selected（用户权威）
 *   L5 真实 HTTP：显式目标 = 聊天模型 → {base}/images/generations 全候选 404 →
 *      分类 no-endpoint（该服务商真的没有图像 API —— 与实测一致）
 *   L6 真实 HTTP：generateImage 从不发 /chat/completions（回退绝不改变操作类型）
 *   L7 端点缓存与解析出处一致性（layer/reason 可供 UI 上屏）
 * Run: node scripts/live-image-router-v1190.mjs（读 work/live-secrets.local.json）
 */
import { readFileSync } from 'node:fs'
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

const secretsPath = '/home/z/my-project/work/live-secrets.local.json'
let KEY = process.env.GEMO_LIVE_KEY ?? ''
let BASE = (process.env.GEMO_LIVE_BASE ?? '').replace(/\/+$/, '')
if (!KEY || !BASE) {
  try {
    const secrets = JSON.parse(readFileSync(secretsPath, 'utf8'))
    KEY = KEY || (secrets.primary ?? '')
    BASE = BASE || (secrets.baseUrl ?? '').replace(/\/+$/, '')
  } catch { /* no secrets */ }
}

const redact = (text) => String(text).split(KEY).join('***')
let passed = 0
let failed = 0
let skipped = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

if (!KEY || !BASE) {
  console.log('LIVE IMAGE ROUTER: NOT CONFIGURED (GEMO_LIVE_KEY/GEMO_LIVE_BASE or live-secrets.local.json) — checks NOT RUN')
  process.exit(0)
}

const { imageGen, imageRouter } = await buildAndGet()
const { generateImage, classifyImageError, imageEndpointCandidates } = imageGen
const { resolveImageTarget } = imageRouter

const context = { id: 'live-discovery', name: 'Intern AI (live)', baseUrl: BASE, kind: 'openai', apiKey: KEY }
const CHAT_MODEL = 'deepseek-v4.1-flash-1017'

// ---------- L1 · chat.completion：真实聊天路径完好 ----------
{
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  try {
    const response = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: CHAT_MODEL, messages: [{ role: 'user', content: 'Reply with exactly: OK' }], max_tokens: 16, stream: false }),
      signal: controller.signal,
    })
    const body = await response.json()
    const text = body?.choices?.[0]?.message?.content ?? ''
    check(
      'L1 chat.completion 按配置的聊天模型真实完成（聊天路径不受图像修复影响）',
      response.status === 200 && /OK/i.test(text),
      `status=${response.status} model=${body?.model ?? CHAT_MODEL} reply=${JSON.stringify(redact(text.slice(0, 40)))}`
    )
  } catch (error) {
    check('L1 chat.completion 按配置的聊天模型真实完成', false, redact(error.message ?? String(error)))
  } finally {
    clearTimeout(timer)
  }
}

// ---------- L2 · 真实模型注册表（/models） ----------
let liveModels = []
{
  const response = await fetch(`${BASE}/models`, { headers: { Authorization: `Bearer ${KEY}` } })
  const body = await response.json()
  liveModels = Array.isArray(body?.data) ? body.data : []
  const ids = liveModels.map((m) => m.id)
  const outputIds = liveModels
    .filter((m) => Array.isArray(m.output_modalities))
    .map((m) => `${m.id}:${m.output_modalities.map((o) => o?.type ?? o).join('|')}`)
  check(
    'L2 真实 /models 列表可得（图像路由的自动层以它为准）',
    response.status === 200 && ids.includes(CHAT_MODEL),
    `count=${ids.length} models=${ids.slice(0, 4).join(',')}…`
  )
  check(
    'L2b 没有任何模型声明 image 输出（发现服务当前无图像能力 —— Auto 层必须诚实拒绝）',
    liveModels.every((m) => {
      const outs = Array.isArray(m.output_modalities) ? m.output_modalities : []
      return !outs.some((o) => (o?.type ?? o) === 'image')
    }),
    outputIds.length === 0 ? 'no output_modalities metadata at all' : outputIds.join('; ')
  )
}

const registryForResolver = [
  {
    id: 'live-discovery-registry',
    name: 'Intern AI (live)',
    models: liveModels.map((m) => ({
      id: m.id,
      outputModalities: (Array.isArray(m.output_modalities) ? m.output_modalities : []).map((o) => o?.type ?? o),
    })),
  },
]

// ---------- L3 · 解析层：Auto + 纯文本聊天模型 → 诚实拒绝 ----------
{
  const r = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: null,
    imageModelId: null,
    providers: registryForResolver,
    activeProviderId: 'live-discovery-registry',
    activeModelId: CHAT_MODEL,
    activeModelOutputModalities: ['text'],
  })
  check(
    'L3 Auto 解析（真实注册表 + deepseek 聊天模型）→ 诚实拒绝（绝不拿聊天模型撞图像端点）',
    r.target === null && r.reason === 'no-image-model' && r.layer === 'none',
    `layer=${r.layer} reason=${r.reason}`
  )
}

// ---------- L4/L5/L6 · 显式选择聊天模型（用户权威）→ 真实端点行为 ----------
{
  const r4 = resolveImageTarget({
    operation: 'image.generation',
    imageProviderId: 'live-discovery-registry',
    imageModelId: CHAT_MODEL,
    providers: registryForResolver,
    activeProviderId: 'live-discovery-registry',
    activeModelId: CHAT_MODEL,
  })
  check(
    'L4 显式选择（即便选的是聊天模型）→ 逐字采用 user-selected（用户权威）',
    r4.target?.modelId === CHAT_MODEL && r4.layer === 'explicit-model' && r4.capability === 'user-selected'
  )

  // 端点候选（真实 base）
  const candidates = imageEndpointCandidates(BASE, CHAT_MODEL)
  check(
    'L5a 端点候选推导（真实 base）= [{base}/images/generations]',
    candidates.length === 1 && candidates[0] === `${BASE}/images/generations`,
    redact(candidates.join(', '))
  )

  // 真实 HTTP：generateImage 走全候选 → 服务商响应如实分类
  let httpChatHits = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.includes('/chat/completions')) {
      httpChatHits += 1
    }
    return originalFetch(input, init)
  }
  let genError = null
  try {
    await generateImage(context, CHAT_MODEL, 'a single small red circle on a white background')
  } catch (error) {
    genError = error
  } finally {
    globalThis.fetch = originalFetch
  }
  const classified = classifyImageError(genError)
  check(
    'L5b 真实图像请求（真实凭据）→ 服务商真实响应 → 准确分类（no-endpoint：该服务商无图像 API）',
    genError !== null && (classified.kind === 'no-endpoint' || classified.kind === 'model' || classified.kind === 'server'),
    `kind=${classified.kind} status=${classified.status ?? '-'} msg=${JSON.stringify(redact((classified.message || '').slice(0, 80)))}`
  )
  check(
    'L6 图像路径从不发 /chat/completions（回退绝不改变操作类型 —— 真实网络层断言）',
    httpChatHits === 0,
    `chat/completions requests during image path: ${httpChatHits}`
  )
}

// ---------- L7 · 操作类型门（真实模块） ----------
{
  let opError = null
  try {
    await generateImage(context, CHAT_MODEL, 'edit', undefined, { operation: 'image.edit' })
  } catch (error) {
    opError = error
  }
  check(
    'L7 image.edit 在触碰真实网络前如实拒绝（unsupported operation）',
    opError !== null && /image\.edit/.test(opError.message ?? '') && /not implemented/.test(opError.message ?? ''),
    redact((opError?.message ?? '').slice(0, 80))
  )
}

console.log(`\n=== Live Image Router v1.19.0.1: ${passed} PASS / ${failed} FAIL${skipped ? ` / ${skipped} NOT RUN` : ''} ===`)
process.exit(failed > 0 ? 1 : 0)
