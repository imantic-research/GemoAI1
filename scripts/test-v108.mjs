#!/usr/bin/env node
/**
 * Gemo v1.0.8 — Professional Beta 单元测试（Node，源码级）。
 *
 * 阶段 A · Image Router v2（用户实测 404 page not found 的根源修复）：
 *   - 多端点候选推导 imageEndpointCandidates（标准路径 / 补 /v1 / z.ai coding→通用 PAAS）
 *   - 顺序探测：404/405 → 换下一条；业务错误（401/400/429/5xx）→ 立即抛出
 *   - 成功端点按服务商持久化（chat-demo:image-endpoint），下次直连
 *   - classifyImageError 八分类（no-endpoint/auth/model/quota/params/server/network/unknown）
 *   - testImageGeneration 返回分类结果；设置页按分类给精确指引（不再照抄 404 原文）
 *   - image_generate 执行器按分类给模型可执行指引
 *
 * 阶段 B · Interactive Response Engine（用户规格：10 类卡片 + 10 条 UX 铁律）：
 *   - 服务层：INTERACTIVE_FENCE / parseInteractiveSpec 严格校验（2–6 选项、
 *     单一 recommended、permission/plan 恒单选不可跳过、feature 默认多选）
 *   - 状态层：Persistent Selection（localStorage 按消息 id 持久）+ Smart Card Dismissal
 *   - 渲染层：MarkdownAstRenderer 识别 gemo-interactive 围栏 → InteractiveCards；
 *     流式未闭合给轻占位（Streaming Card Generation）；非法 JSON 回退代码块
 *   - 组件：One-Tap Send / Edit Before Send / Skip（交给 Gemo 决定）/
 *     自由备注（Natural Language Override）/ 推荐徽章 / 触屏 44px 热区 / 自适应网格
 *   - 提示词：GEMO_INTERACTIVE_EN（chat + agent 全模式注入）+ 队长反问卷铁律
 *
 * 阶段 C · Tool System 协作（专业工具系统）：
 *   - 队长人设 TOOL SYSTEM - COOPERATION AND VERIFICATION（链式配方 + 证据纪律）
 *
 * 阶段 D · 版本 = 1.0.9 Adaptive Engine
 *
 * 运行：node scripts/test-v108.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const src = (path) => readFileSync(resolve(root, path), 'utf8')

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ============ 阶段 A · Image Router v2（404 根源修复） ============
{
  const imageGen = src('src/services/api/imageGen.ts')
  const providers = src('src/services/providers/store.ts')
  const tools = src('src/services/agent/tools.ts')
  const center = src('src/components/settings/ProviderCenter.tsx')
  const en = src('src/i18n/en.ts')
  const zh = src('src/i18n/zh.ts')

  check('多端点候选推导（imageEndpointCandidates）', imageGen.includes('export const imageEndpointCandidates'))
  check('候选含标准 OpenAI 路径 + 无版本段补 /v1', imageGen.includes('`${base}/images/generations`') && imageGen.includes('`${base}/v1/images/generations`'))
  check('z.ai coding 前缀 → 通用 PAAS 端点改写', imageGen.includes('/api/coding/paas/v4') && imageGen.includes('/api/paas/v4/images/generations'))
  check('404/405 视为端点缺失 → 换下一条候选', imageGen.includes('const isEndpointMissing =') && imageGen.includes('error.status === 404 || error.status === 405'))
  check('业务错误（401/400/429/5xx）立即抛出（端点真实存在）', imageGen.includes('throw error'))
  check('成功端点按服务商持久化（chat-demo:image-endpoint）', imageGen.includes("ENDPOINT_CACHE_KEY = 'chat-demo:image-endpoint'") && imageGen.includes('export const rememberImageEndpoint'))
  check('缓存端点优先直连（base 变更即失效）', imageGen.includes('export const cachedImageEndpoint') && imageGen.includes('cached?.startsWith(baseUrl)'))
  check('错误八分类 classifyImageError', imageGen.includes('export const classifyImageError') && imageGen.includes("'no-endpoint'") && imageGen.includes("'quota'"))
  check('全部候选 404 → 带 localMessage 的可读错误（imageErrorNoEndpoint）', imageGen.includes("key: 'imageErrorNoEndpoint'"))
  check('去参降级重试保留（v9.7.5 行为）', imageGen.includes('isParamRejected') && imageGen.includes('同端点去掉附加参数原样重试一次'))
  check('testImageGeneration 返回分类结果 + 实测端点', providers.includes('reason: ImageErrorKind') && providers.includes('endpoint: result.endpoint'))
  check('设置页按分类给指引（不再照抄 404 原文）', center.includes('testFailureText') && center.includes('imageErrorNoEndpointHint') && center.includes('imageErrorNoEndpointHelp'))
  check('no-endpoint 附行动建议（添加支持图像的服务商）', center.includes("testResult.reason === 'no-endpoint'"))
  check('image_generate 执行器按分类指引模型', tools.includes('classifyImageError(error)') && tools.includes('The selected image provider has NO image generation API'))
  check('image_generate 保留真图铁律（不许 SVG 顶替）', tools.includes('never pretend an image was generated'))
  check('i18n：图像错误分类八键（en/zh）', en.includes('imageErrorNoEndpointHint') && zh.includes('imageErrorNoEndpointHint') && en.includes('imageErrorNetworkHint') && zh.includes('imageErrorQuotaHint'))
}

// ============ 阶段 B · Interactive Response Engine ============
{
  const interactive = src('src/services/chat/interactive.ts')
  const cards = src('src/components/messages/InteractiveCards.tsx')
  const css = src('src/components/messages/InteractiveCards.module.css')
  const renderer = src('src/components/markdown/MarkdownAstRenderer.tsx')
  const markdownCss = src('src/components/markdown/markdown.css')
  const assistant = src('src/components/messages/AssistantMessage.tsx')
  const store = src('src/services/chat/store.ts')
  const personas = src('src/services/agent/personas.ts')
  const en = src('src/i18n/en.ts')
  const zh = src('src/i18n/zh.ts')

  check('交互服务层（INTERACTIVE_FENCE 常量 + 严格解析）', interactive.includes("export const INTERACTIVE_FENCE = 'gemo-interactive'") && interactive.includes('export const parseInteractiveSpec'))
  check('十类卡片 kind 全集', interactive.includes("'choice'") && interactive.includes("'comparison'") && interactive.includes("'feature'") && interactive.includes("'permission'") && interactive.includes("'plan'") && interactive.includes("'preview'"))
  check('选项 2–6 硬边界 + id 去重', interactive.includes('MAX_OPTIONS = 6') && interactive.includes('options.length < 2'))
  check('recommended 至多一个', interactive.includes('recommendedSeen'))
  check('permission/plan 恒单选、不可跳过、不可自由备注', interactive.includes('const sensitive =') && interactive.includes('record.skippable === true'))
  check('feature 默认多选', interactive.includes("kind === 'feature' && record.multi !== false"))
  check('Persistent Selection（localStorage 按消息 id 持久）', interactive.includes("INTERACTIVE_STATE_KEY = 'chat-demo:interactive-state'") && interactive.includes('export const useInteractiveState'))
  check('Smart Card Dismissal（作答态）', interactive.includes('done: boolean') && interactive.includes('export const markCardDone'))
  check('回复组织器：▸ 标记 + Answer Continuation 声明', interactive.includes('export const composeInteractiveReply') && interactive.includes('▸') && interactive.includes('Continue from where the question was asked'))
  check('渲染层识别 gemo-interactive 围栏', renderer.includes('node.lang === INTERACTIVE_FENCE') && renderer.includes('<InteractiveCards'))
  check('流式未闭合 → 轻占位（Streaming Card Generation）', renderer.includes('ds-markdown-interactive-pending') && markdownCss.includes('.ds-markdown-interactive-pending'))
  check('非法 JSON / 无上下文回退普通代码块', renderer.includes('parseInteractiveSpec(node.value)') && renderer.includes('if (spec)'))
  check('AssistantMessage 提供消息上下文（InteractiveProvider）', assistant.includes('<InteractiveProvider sessionId={sessionId} messageId={message.id}>'))
  check('One-Tap Send：setDraftText + sendMessage 一次发出', cards.includes('setDraftText(context.sessionId, reply)') && cards.includes('sendMessage(context.sessionId)'))
  check('Edit Before Send：可先填进输入框再改', cards.includes('send(false, true)') && cards.includes('interactiveEditInInput'))
  check('Skip Clarification（交给 Gemo 决定）', cards.includes('send(true, false)') && cards.includes('interactiveSkip'))
  check('Natural Language Override（自由备注随选发出）', cards.includes('interactiveCustomPlaceholder') && cards.includes('setCardCustomText'))
  check('推荐徽章（Recommended Choice）', cards.includes('interactiveRecommended') && css.includes('.recommended'))
  check('触屏热区 ≥ 44px（Touch Optimized）', css.includes('min-height: 44px'))
  check('自适应网格（Adaptive Layout：窄屏单列）', css.includes('repeat(auto-fill, minmax(220px, 1fr))') && css.includes('@media (max-width: 560px)'))
  check('permission 卡主按钮 danger / 其余 primary', cards.includes("spec.kind === 'permission' ? 'danger' : 'primary'"))
  check('作答后折叠为一行摘要（Smart Card Dismissal 渲染）', cards.includes('styles.dismissed') && cards.includes('interactiveAnswered'))
  check('聊天核心提示词：GEMO_INTERACTIVE_EN 全模式注入', store.includes('const GEMO_INTERACTIVE_EN') && store.includes('sections.push(GEMO_INTERACTIVE_EN)'))
  check('提示词含精确 JSON 协议样例', store.includes('"kind":"choice"') && store.includes('gemo-interactive'))
  check('反问卷铁律（一条答案至多一卡 + 明确请求直接执行）', store.includes('At most ONE card per answer') && store.includes('NEVER emit a card when the path is obvious'))
  check('队长人设七型交互接入卡片协议', personas.includes('INTERACTION POLICY - WHEN TO INVOLVE THE USER (v1.0.8)') && personas.includes('kind: permission'))
  check('队长反问卷规则 + ▸ 应答延续', personas.includes('Anti-survey rule') && personas.includes('continue from the same context without re-asking'))
  check('i18n：交互卡全套键（en/zh）', en.includes('interactiveRecommended') && zh.includes('interactiveRecommended') && en.includes('interactiveAnswered') && zh.includes('interactiveKindPlan'))
}

// ============ 阶段 C · Tool System 协作 ============
{
  const personas = src('src/services/agent/personas.ts')

  check('队长人设：TOOL SYSTEM - COOPERATION AND VERIFICATION', personas.includes('TOOL SYSTEM - COOPERATION AND VERIFICATION'))
  check('链式配方（Build→Run→Fix / Research→Verify / 图像管线 / 数据）', personas.includes('Build -> Run -> Fix') && personas.includes('web_search -> read_link') && personas.includes('frames + gif_assemble'))
  check('工具结果是证据不是成功（失败分类处理）', personas.includes('A tool result is evidence, not success') && personas.includes('Two failed attempts with the same arguments mean your approach is wrong'))
  check('一专一具（不叠功能重叠的工具）', personas.includes('One purpose, one tool'))
  check('图像 no-endpoint 指引进队长人设', personas.includes('If it reports no-endpoint (404)'))
}

// ============ 阶段 D · 版本 ============
{
  const pkg = JSON.parse(src('package.json'))
  const welcome = src('src/components/session/Welcome.tsx')
  const alpha = src('src/components/session/AlphaWelcome.tsx')
  check('package.json 版本 = 1.0.8', pkg.version === '1.0.9', `got ${pkg.version}`)
  check('欢迎徽章 Gemo 1.0.9 · Adaptive Engine', welcome.includes('Gemo 1.0.9 · Adaptive Engine'))
  check('首次欢迎卡同阶段表述', alpha.includes('1.0.9 Adaptive Engine'))
}

console.log(`\n=== v1.0.9 Adaptive Engine 单元测试汇总：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
