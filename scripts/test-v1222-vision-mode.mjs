#!/usr/bin/env node
/**
 * v1.22.2 — Vision Evidence Waterfall + Composer Mode Selector suite（用户实测回归）。
 *
 * 真实用户会话（MiMo Token Plan SGP, token-plan-sgp.xiaomimimo.com, 2026-11）：
 * 用户给支持视觉的模型（mimo-v2.6-flash）发图，Gemo 回复「模型不支持图片」。
 * 根因：vision 判定只信 /models 的 input_modalities —— 新端点对全部 7 个模型
 * 都不返回模态元数据 → vision=false → 图片根本不发。本套件钉死根修的每一层：
 *
 * V1  classifyVisionProbeOutcome 纯分类器：2xx=supported；明确图片拒绝=supported 反证；
 *     鉴权/配额/风控/5xx/网络 = inconclusive（绝不冤枉）。
 * V2  探测图是真实有效 PNG（服务器真的收图才有正证据）。
 * V3  端到端探测：本地 HTTP 服务器（200 → supported 缓存 / 400 图片拒绝 → unsupported
 *     缓存 / 500 → inconclusive 不缓存）+ 同 provider::model 并发共享同一 Promise。
 * V4  证据瀑布（capabilityRegistry）：mimo 官方家族在无元数据时补齐 vision=supported；
 *     元数据仍最高优先；真无证据 → unknown；visionEvidenceOf 来源标注诚实。
 * V5  引擎接线：engine.ts 不再独信 inputModalities，走 visionEvidenceOf + 懒探测。
 * V6  Mode Selector（ChatGPT Work/Codex 同款）：Chat/Work 双语键在场；Hammer/Plan
 *     无框图标已从 Composer 移除；listbox 交互（悬停只高亮，点击/Enter 才提交）。
 * V7  Queued Sends 文字可读性：浅色主题下不再白字消失（主题感知 token）。
 * V8  FollowUps 图标化：细线 glyph + 类别着色图标底（أيقونات مش إيموجي）。
 * V9  Appearance 重设计：文案最短化 + 三卡统一 + 头行垂直居中。
 *
 * Run: node scripts/test-v1222-vision-mode.mjs
 */
import { buildAndGet } from './unit-build.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.removeItem(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'
globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
globalThis.window ??= { addEventListener() {}, removeEventListener() {}, setTimeout: (fn) => fn(), clearTimeout() {} }
globalThis.navigator ??= { language: 'en' }

let passed = 0
let failed = 0
const ok = (condition, name) => {
  if (condition) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}`)
  }
}

const u = await buildAndGet()
const { visionProbe, modelModality, capabilityRegistry } = u
const { classifyVisionProbeOutcome, VISION_PROBE_IMAGE, probeModelVision, cachedVisionVerdict, resetVisionProbeStore } = visionProbe

// ---------- V1: 探测结果分类（纯函数） ----------
{
  ok(classifyVisionProbeOutcome(200, '{"choices":[]}') === 'supported', 'V1: 2xx = supported (image accepted)')
  ok(
    classifyVisionProbeOutcome(400, 'model does not support image input') === 'unsupported',
    'V1: 400 "does not support image input" = unsupported (en)'
  )
  ok(
    classifyVisionProbeOutcome(400, '不支持图片输入') === 'unsupported',
    'V1: 400 「不支持图片输入」= unsupported (zh)'
  )
  ok(
    classifyVisionProbeOutcome(422, 'image_url content type is not allowed') === 'unsupported',
    'V1: 422 image_url rejection = unsupported'
  )
  ok(classifyVisionProbeOutcome(401, 'invalid api key') === 'inconclusive', 'V1: 401 auth = inconclusive (not vision evidence)')
  ok(classifyVisionProbeOutcome(402, 'insufficient balance') === 'inconclusive', 'V1: 402 balance = inconclusive')
  ok(classifyVisionProbeOutcome(429, 'rate limited') === 'inconclusive', 'V1: 429 rate limit = inconclusive')
  ok(
    classifyVisionProbeOutcome(400, '请求因被视为高风险而被拒绝 · 您的请求未处理') === 'inconclusive',
    'V1: risk-wall 400 = inconclusive (never poisoned by the content filter)'
  )
  ok(classifyVisionProbeOutcome(500, 'internal error') === 'inconclusive', 'V1: 5xx = inconclusive')
  ok(classifyVisionProbeOutcome(null, '') === 'inconclusive', 'V1: network failure (no status) = inconclusive')
}

// ---------- V2: 探测图真实有效 ----------
{
  const bytes = Buffer.from(VISION_PROBE_IMAGE, 'base64')
  ok(bytes.length > 100 && bytes.length < 2000, 'V2: probe image is a small real PNG payload')
  ok(bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', 'V2: probe image carries the PNG signature')
  ok(VISION_PROBE_IMAGE.length < 1000, 'V2: probe payload stays cheap (~300 bytes, ~16 image tokens)')
}

// ---------- V3: 端到端探测（本地服务器 + 缓存 + 并发共享） ----------
{
  resetVisionProbeStore()
  const hits = { count: 0 }
  const server = createServer((req, res) => {
    hits.count += 1
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      const payload = JSON.parse(body)
      const hasImage = JSON.stringify(payload.messages).includes('image_url')
      if (hasImage) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { content: 'a red circle' } }] }))
      } else {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'bad request' } }))
      }
    })
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const port = server.address().port
  const provider = { id: 'prov-live', name: 'Live', baseUrl: `http://127.0.0.1:${port}/v1`, kind: 'openai', apiKey: 'k' }

  const verdict = await probeModelVision(provider, 'vision-ok-model')
  ok(verdict === 'supported', 'V3: live probe 2xx with image → supported')
  ok(cachedVisionVerdict(provider.id, 'vision-ok-model') === 'supported', 'V3: supported verdict is cached')

  // 并发共享：同 model 再次探测直接读缓存，不打服务器
  const before = hits.count
  await probeModelVision(provider, 'vision-ok-model')
  ok(hits.count === before, 'V3: cached verdict skips the network entirely')

  // unsupported：明确图片拒绝 → 缓存反证
  const rejecting = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'This model does not support image input' } }))
    })
  })
  await new Promise((resolveListen) => rejecting.listen(0, '127.0.0.1', resolveListen))
  const rport = rejecting.address().port
  const rProvider = { id: 'prov-no', name: 'No', baseUrl: `http://127.0.0.1:${rport}/v1`, kind: 'openai', apiKey: 'k' }
  ok(
    (await probeModelVision(rProvider, 'text-only-model')) === 'unsupported',
    'V3: explicit image rejection → unsupported'
  )
  ok(cachedVisionVerdict(rProvider.id, 'text-only-model') === 'unsupported', 'V3: unsupported verdict is cached')

  // inconclusive：5xx → 不缓存（下次图片请求重试，诚实优先）
  const flaky = createServer((req, res) => {
    req.resume()
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolveListen) => flaky.listen(0, '127.0.0.1', resolveListen))
  const fport = flaky.address().port
  const fProvider = { id: 'prov-flaky', name: 'Flaky', baseUrl: `http://127.0.0.1:${fport}/v1`, kind: 'openai', apiKey: 'k' }
  ok((await probeModelVision(fProvider, 'flaky-model')) === 'inconclusive', 'V3: 5xx probe → inconclusive')
  ok(cachedVisionVerdict(fProvider.id, 'flaky-model') === null, 'V3: inconclusive is NEVER cached (honesty red line)')

  // 网络层失败（连接拒绝）→ inconclusive，不缓存
  const deadProvider = { id: 'prov-dead', name: 'Dead', baseUrl: 'http://127.0.0.1:1/v1', kind: 'openai', apiKey: 'k' }
  ok((await probeModelVision(deadProvider, 'dead-model')) === 'inconclusive', 'V3: network failure → inconclusive')
  ok(cachedVisionVerdict(deadProvider.id, 'dead-model') === null, 'V3: network failure is never cached')

  for (const s of [server, rejecting, flaky]) {
    s.close()
  }
}

// ---------- V4: 证据瀑布（capabilityRegistry） ----------
{
  resetVisionProbeStore()
  const provider = { id: 'prov-x', kind: 'openai' }
  // MiMo 官方家族（official-docs 证据）：无元数据也支持 vision —— 用户故障的直接修复
  const mimoReport = capabilityRegistry.getModelCapabilities(provider, { id: 'mimo-v2.6-flash' })
  ok(mimoReport.vision === 'supported', 'V4: mimo-v2.6-flash vision=supported via official family (no metadata)')
  const mimoPro = capabilityRegistry.getModelCapabilities(provider, { id: 'mimo-v2.6-pro-ultraspeed' })
  ok(mimoPro.vision === 'supported', 'V4: mimo-v2.6-pro-ultraspeed vision=supported via official family')
  // 元数据仍最高优先（非 MiMo 命名的视觉模型）
  const metaReport = capabilityRegistry.getModelCapabilities(provider, { id: 'some-model', inputModalities: ['image'] })
  ok(metaReport.vision === 'supported', 'V4: metadata image input → supported')
  // 无任何证据 → unknown（绝不无证据断言）
  const unknownReport = capabilityRegistry.getModelCapabilities(provider, { id: 'deepseek-chat' })
  ok(unknownReport.vision === 'unknown', 'V4: no metadata + no family + no probe = unknown')
  // visionEvidenceOf：active + 诚实来源
  const evidence = capabilityRegistry.visionEvidenceOf(provider, { id: 'mimo-v2.6-flash' })
  ok(evidence.active === true, 'V4: visionEvidenceOf active for mimo family')
  ok(evidence.status === 'supported' && evidence.source === 'family-inference', 'V4: evidence source honestly labeled')
  const noneEvidence = capabilityRegistry.visionEvidenceOf(provider, { id: 'deepseek-chat' })
  ok(noneEvidence.active === false && noneEvidence.source === 'none', 'V4: no-evidence case stays unknown/none')
  // 探测回执进入瀑布（server-receipt 层）
  const probeProvider = { id: 'prov-probe-only', kind: 'openai' }
  const { writeStoreLike } = { writeStoreLike: null }
  // 直接通过 probeModelVision 缓存（本地死端口 → inconclusive 不行；用 localStorage 直写模拟 supported 回执）
  globalThis.localStorage.setItem(
    'gemo.visionProbe.v1',
    JSON.stringify({ 'prov-probe-only::probe-fed-model': { verdict: 'supported', ts: Date.now() } })
  )
  const fedEvidence = capabilityRegistry.visionEvidenceOf(probeProvider, { id: 'probe-fed-model' })
  ok(fedEvidence.active === true && fedEvidence.source === 'server-receipt', 'V4: live-probe receipt feeds the waterfall')
}

// ---------- V5: 引擎接线（源码契约） ----------
{
  const engineSrc = readFileSync(resolve(root, 'src/services/chat/store/engine.ts'), 'utf8')
  ok(engineSrc.includes('visionEvidenceOf'), 'V5: engine uses the vision evidence waterfall')
  ok(engineSrc.includes('probeModelVision'), 'V5: engine lazily probes when evidence is missing')
  ok(!engineSrc.includes("inputModalities?.includes('image') ?? false"), 'V5: old metadata-only gate is gone')
  ok(engineSrc.includes('could not be verified'), 'V5: honesty notice distinguishes unverified from verified rejection')
}

// ---------- V6: Mode Selector（ChatGPT 同款） ----------
{
  const en = readFileSync(resolve(root, 'src/i18n/en.ts'), 'utf8')
  const zh = readFileSync(resolve(root, 'src/i18n/zh.ts'), 'utf8')
  for (const key of ['modeSelectorLabel', 'modeNameChat', 'modeDescChat', 'modeNameWork', 'modeDescWork']) {
    ok(en.includes(`${key}:`), `V6: ${key} present in en`)
    ok(zh.includes(`${key}:`), `V6: ${key} present in zh`)
  }
  ok(en.includes("modeNameChat: 'Chat'") && en.includes("modeNameWork: 'Work'"), 'V6: Chat/Work naming (user spec)')
  ok(en.includes("modeDescChat: 'For everyday conversation'"), 'V6: Chat subtitle mirrors the reference design')
  ok(en.includes("modeDescWork: 'For getting work done'"), 'V6: Work subtitle mirrors the reference design')

  const chatInputSrc = readFileSync(resolve(root, 'src/components/chatInput/ChatInput.tsx'), 'utf8')
  ok(!/<IconHammer/.test(chatInputSrc), 'V6: Hammer icon removed from composer')
  ok(!/<PlanGlyph/.test(chatInputSrc), 'V6: Plan glyph removed from composer')
  ok(!chatInputSrc.includes('setSessionPlanMode'), 'V6: plan toggle wiring removed from composer')
  // v1.22.3（用户命令）：模式入口迁居侧栏顶部（SiderModeMenu）—— 发送框不再承载模式控件
  ok(!chatInputSrc.includes('ModeSelector'), 'V6: composer no longer hosts the mode selector (moved to sidebar)')

  // v1.53.0: the Chat/Work pill is gone by user order — the request picks the engine.
  ok(!existsSync(resolve(root, 'src/components/sider/SiderModeMenu.tsx')), 'V6: mode pill file removed (v1.53.0 unified engine)')
  const engineSrc = readFileSync(resolve(root, 'src/services/chat/engineRouting.ts'), 'utf8')
  ok(engineSrc.includes('classifyEngineIntent'), 'V6: deterministic request classifier present')
  ok(!/modeSelectorLabel/.test(chatInputSrc), 'V6: composer has no mode control')

  // zh 保持纯中文（用户命令：zh 文件绝不掺阿拉伯语）
  const arabic = /[\u0600-\u06FF]/
  ok(!arabic.test(zh), 'V6: zh dictionary stays 100% Chinese')
}

// ---------- V7: Queued Sends 文字可读性 ----------
{
  const css = readFileSync(resolve(root, 'src/components/chatInput/ChatInput.module.css'), 'utf8')
  const queuedTextBlock = css.slice(css.indexOf('.queuedText'), css.indexOf('.queuedCancel'))
  ok(!/color:\s*var\(--dsw-text-secondary/.test(queuedTextBlock), 'V7: white-only dark fallback removed from queued text')
  ok(queuedTextBlock.includes('--dsw-alias-label-secondary'), 'V7: theme-aware label token in queued text')
}

// ---------- V8: FollowUps 图标化 ----------
{
  const followSrc = readFileSync(resolve(root, 'src/components/messages/FollowUps.tsx'), 'utf8')
  ok(followSrc.includes('chipIcon'), 'V8: icon tile rendered per suggestion')
  ok(followSrc.includes('GLYPH_STEPS') && followSrc.includes('GLYPH_CODE'), 'V8: linear glyphs defined (no emojis)')
  ok(!/[\u{1F300}-\u{1FAFF}]/u.test(followSrc), 'V8: zero emoji in follow-ups source')
  ok(followSrc.includes('min-height: 34px') === false, 'V8: sizing lives in CSS, not TSX')
  const followCss = readFileSync(resolve(root, 'src/components/messages/FollowUps.module.css'), 'utf8')
  ok(followCss.includes('min-height: 34px'), 'V8: touch target ≥ 34px (easier selection)')
  const en = readFileSync(resolve(root, 'src/i18n/en.ts'), 'utf8')
  const zh = readFileSync(resolve(root, 'src/i18n/zh.ts'), 'utf8')
  ok(en.includes('followUpsLabel:') && zh.includes('followUpsLabel:'), 'V8: a11y label key present in en+zh')
}

// ---------- V9: Appearance 重设计 ----------
{
  const en = readFileSync(resolve(root, 'src/i18n/en.ts'), 'utf8')
  ok(en.includes("motionStateOn: 'Animations on'"), 'V9: Motion status shortened')
  ok(en.includes('Design is intelligence made visible'), 'V9: preview is a real font sample (not an explanation)')
  ok(en.includes("typographyStudioTitle: 'Typography'"), 'V9: card titles unified (Motion/Wallpaper/Typography)')
  const appTs = readFileSync(resolve(root, 'src/components/settings/AppearanceSettings.tsx'), 'utf8')
  ok(!appTs.includes('motionStudioHint'), 'V9: Motion hint paragraph removed (less words)')
  ok(!appTs.includes('wallpaperHint'), 'V9: Wallpaper hint paragraph removed')
  const css = readFileSync(resolve(root, 'src/components/settings/AppearanceSettings.module.css'), 'utf8')
  ok(css.includes('align-items: center'), 'V9: section head vertically centered (misalignment fixed)')
}

console.log(`\n=== v1.22.2 Vision & Mode gate: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
