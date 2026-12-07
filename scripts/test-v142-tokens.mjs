#!/usr/bin/env node
/**
 * Gemo v1.42.0 — Token economy & response quality gate (Node, source-level):
 *   1. LEAN system prompt (casual chat turn) < 400 tokens (user acceptance bar)
 *   2. LEAN history hard cap = 8 messages + condensed earlier-context summary
 *   3. Main chat request carries max_tokens = 8192 (>= 4000 bar) + strip-retry
 *   4. Every content-generation side request >= 3000 tokens (probes exempt, documented)
 *   5. No "concise" wording left in prompt layers (short-answer bias removed)
 *   6. RESPONSE SHAPE adaptive tiers (simple / detailed / technical) present
 *   7. Gemo Cloud image models registered + Worker image route + AI binding
 *   8. Prose-fence markdown unwrap (## / ** no longer leak as raw text)
 *   9. Anthropic-compat headers for the featured Claude preset
 * Run: node scripts/test-v142-tokens.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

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

const src = (rel) => readFileSync(resolve(root, rel), 'utf8')

// ---- official multilingual estimator (verbatim from tokenEstimate.ts) ----
const estimateTextTokens = (text) => {
  if (!text) return 0
  let ascii = 0
  let arabic = 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 128) ascii += 1
    else if (code >= 0x4e00 && code <= 0x9fff) cjk += 1
    else if (code >= 0x0600 && code <= 0x06ff) arabic += 1
    else if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0xf900 && code <= 0xfaff)) cjk += 1
    else if ((code >= 0x0750 && code <= 0x077f) || (code >= 0x08a0 && code <= 0x08ff) || (code >= 0xfb50 && code <= 0xfdff) || (code >= 0xfe70 && code <= 0xfeff)) arabic += 1
    else other += 1
  }
  return Math.ceil(ascii / 4 + arabic * 0.45 + cjk * 0.9 + other * 0.6)
}

const extractTemplate = (source, name) => {
  const match = source.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\``), 'm')
  return match ? match[1] : null
}
const extractJoined = (source, name) => {
  const match = source.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\]\\.join`, 'm'))
  if (!match) return null
  const items = [...match[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((x) =>
    x[1].replace(/\\'/g, "'").replace(/\\n/g, '\n').replace(/\\\\/g, '\\')
  )
  return items.join('\n')
}

const engineSrc = src('src/services/chat/store/engine.ts')
const policySrc = src('src/services/policy/responsePolicy.ts')
const streamSrc = src('src/services/chat/store/stream.ts')
const openaiApiSrc = src('src/services/api/openai.ts')
const parseSrc = src('src/services/markdown/parse.ts')
const workerSrc = src('worker/src/index.ts')
const wranglerSrc = src('wrangler.jsonc')
const providersSrc = src('src/services/providers/store.ts')

const leanCore = extractTemplate(engineSrc, 'GEMO_CORE_LEAN_EN')
const leanPolicy = extractTemplate(engineSrc, 'RESPONSE_POLICY_LEAN_EN')
const shapeJoined = engineSrc.match(/const RESPONSE_SHAPE_EN[^=]*= \{([\s\S]*?)\}/)
const simpleShape = shapeJoined ? (shapeJoined[1].match(/simple:\s*'([^']+)'/)?.[1] ?? '') : ''
const leanSystemTokens =
  estimateTextTokens(leanCore ?? '') + estimateTextTokens(leanPolicy ?? '') + estimateTextTokens(simpleShape) + 6

// ============ 1. LEAN system prompt < 400 tokens ============
check('LEAN: 核心提示存在且非空', Boolean(leanCore && leanCore.length > 200))
check('LEAN: 压缩版机制沉默契约存在', Boolean(leanPolicy && leanPolicy.includes('Mechanism silence (absolute)')))
check('LEAN: LEAN 档不再携带完整政策（428 tokens）', engineSrc.includes('[GEMO_CORE_LEAN_EN, RESPONSE_POLICY_LEAN_EN]'))
check(
  'LEAN: 闲聊轮 system prompt < 400 tokens（验收标准）',
  leanSystemTokens < 400,
  `${leanSystemTokens} tokens (core ${estimateTextTokens(leanCore ?? '')} + policy ${estimateTextTokens(leanPolicy ?? '')} + shape ${estimateTextTokens(simpleShape)})`
)

// ============ 2. 8-message cap + condensed summary ============
check('历史：LEAN 档硬上限 = 8 条消息', /LEAN_HISTORY_MESSAGES = 8/.test(engineSrc))
check('历史：被裁轮次以抽取式摘要注入', engineSrc.includes('summarizeEarlierRounds') && engineSrc.includes('[Earlier conversation, condensed]'))
check('历史：摘要注入位于 system 通道首位（injectedSystem）', /const injectedSystem = \[\s*\n\s*\/\/ v1\.42\.0[^\n]*\n\s*earlierContext,/.test(engineSrc))

// ============ 3. Main request max_tokens ============
// v1.48.1（用户命令 «اربط حد الشات بـ Context Window»）：8192 硬编码退役 →
// 动态分配（25% 窗口，尊重模型声明 maxOutputTokens，全局 32K 封顶，4096 地板）。
// 本门保留原验收精神：主请求必须携带动态输出的 max_tokens（≥ 4000 地板保持）。
check('主请求：max_tokens 动态挂钩窗口（v1.48.1 ≥ 4000 验收标准保留）', /MAX_OUTPUT_TOKENS = Math\.max\(\s*4096,/.test(engineSrc) && !/MAX_OUTPUT_TOKENS = 8192/.test(engineSrc))
check('主请求：两个 return 路径都携带 max_tokens', (engineSrc.match(/max_tokens: MAX_OUTPUT_TOKENS/g) ?? []).length === 2)
check('主请求：服务商拒绝 max_tokens → 剥离重发一次', streamSrc.includes('isMaxTokensRejected') && streamSrc.includes('maxTokensStripped = true'))
check('主请求：重发时真正剥离参数', /delete \(openAIRequest as \{ max_tokens\?: number \}\)\.max_tokens/.test(streamSrc))

// ============ 4. Side-request floors ============
const sideFiles = [
  'src/services/chat/store/engine.ts',
  'src/services/chat/store/stream.ts',
  'src/services/agent/research.ts',
  'src/services/memory/extract.ts',
  'src/services/preview/webPreview.ts',
]
const floors = sideFiles.flatMap((rel) => {
  const text = src(rel)
  return [...text.matchAll(/max_tokens:\s*(\d+)/g)].map((m) => ({ rel, value: Number(m[1]) }))
})
const smallFloors = floors.filter((f) => f.value < 3000)
check('侧请求：正文生成类 max_tokens 全部 ≥ 3000', smallFloors.length === 0, smallFloors.map((f) => `${f.rel}:${f.value}`).join(', ') || `checked ${floors.length} sites`)
check('探针豁免：能力探针保持极小（vision 24 / key-verify 1，非正文生成）', /max_tokens: 24/.test(src('src/services/providers/visionProbe.ts')))

// ============ 5. No short-answer bias wording ============
const promptLayers = engineSrc + policySrc
check('措辞：提示词层不再出现 "be concise"', !/be concise/i.test(promptLayers))
check('措辞：完整档写作标准要求完整回答', engineSrc.includes('A real question gets a COMPLETE answer'))
check('措辞：列表限制条款已移除（不再压制细节）', !engineSrc.includes('Bullet lists are a last resort'))

// ============ 6. Adaptive response shape ============
check('SHAPE：detectResponseShape 三档齐全', ["return 'technical'", "return 'detailed'", "return 'simple'"].every((s) => engineSrc.includes(s)))
check('SHAPE：simple = 1-3 句直答', /answer directly in 1-3 sentences/.test(engineSrc))
check('SHAPE：technical = 可运行代码 + 错误处理', /working code or configuration/.test(engineSrc) && /error handling and edge cases/.test(engineSrc))
check('SHAPE：LEAN 与完整档都注入 SHAPE', (engineSrc.match(/RESPONSE_SHAPE_EN\[/g) ?? []).length >= 2)

// ============ 7. Cloud image models + Worker route ============
check('图像：Gemo Cloud 快照含 gemo-image / gemo-image-pro（outputModalities: image）', providersSrc.includes("id: 'gemo-image'") && providersSrc.includes("id: 'gemo-image-pro'"))
check('图像：Worker 提供 /v1/images/generations', workerSrc.includes("path === '/v1/images/generations'"))
check('图像：Workers AI 白名单（flux-1-schnell + phoenix-1.0，2026-12 实测编目）', workerSrc.includes('@cf/black-forest-labs/flux-1-schnell') && workerSrc.includes('@cf/leonardo/phoenix-1.0'))
check('图像：wrangler 绑定 AI', wranglerSrc.includes('"ai"') && wranglerSrc.includes('"binding": "AI"'))
check('图像：每张图片计入每日配额（防滥用）', /IMAGE_COST_TOKENS = 2_000/.test(workerSrc) && workerSrc.includes('ensureWithinQuota(env.DB, user.uid, limit, IMAGE_COST_TOKENS)'))

// ============ 8. Prose-fence markdown unwrap ============
check('Markdown：散文围栏语言表存在', parseSrc.includes("new Set(['text', 'txt', 'plain', 'markdown', 'md'])"))
check('Markdown：code 节点按散文展开', /case 'code': \{[\s\S]*unwrapProseFence\(node\.value, 0\)/.test(parseSrc))
check('Markdown：无标注围栏仅散文判定才展开（真代码不冒险）', parseSrc.includes('looksLikeProse') && /!lang && looksLikeProse/.test(parseSrc))

// ============ 9. Anthropic compat ============
check('Claude 预设：anthropic 主机携带 x-api-key', openaiApiSrc.includes("requestHeaders['x-api-key'] = context.apiKey"))
check('Claude 预设：anthropic 主机剥离 stream_options', /if \(!isAnthropicHost\) \{\s*\n\s*payload\.stream_options/.test(openaiApiSrc))
check('Claude 预设：Provider Center 提供 Anthropic Claude 预设卡', src('src/components/settings/ProviderCenter.tsx').includes('api.anthropic.com'))

// ============ 10. FULL system prompt documented size ============
{
  const core = extractTemplate(engineSrc, 'GEMO_CORE_EN')
  const fullPolicy = extractTemplate(policySrc, 'RESPONSE_POLICY_EN')
  const boundary = extractTemplate(engineSrc, 'GEMO_KNOWLEDGE_BOUNDARY_EN')
  const render = extractTemplate(engineSrc, 'GEMO_RENDER_CAPABILITY_EN')
  const interactive = extractJoined(engineSrc, 'GEMO_INTERACTIVE_EN')
  const design = extractJoined(engineSrc, 'GEMO_DESIGN_STANDARDS_EN')
  const fullTokens =
    [core, fullPolicy, boundary, render, interactive, design, simpleShape].reduce(
      (sum, part) => sum + estimateTextTokens(part ?? '') + 2,
      0
    )
  check('任务档：完整契约仅在真实任务轮注入（含 SHAPE）', fullTokens > 3000, `${fullTokens} tokens（真实任务轮，闲聊轮不携带）`)
}

console.log(`\n===== v1.42.0 token & quality gate: ${passed} passed, ${failed} failed =====`)
process.exit(failed === 0 ? 0 : 1)
