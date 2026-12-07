#!/usr/bin/env node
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

{
  const bytes = Buffer.from(VISION_PROBE_IMAGE, 'base64')
  ok(bytes.length > 100 && bytes.length < 2000, 'V2: probe image is a small real PNG payload')
  ok(bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', 'V2: probe image carries the PNG signature')
  ok(VISION_PROBE_IMAGE.length < 1000, 'V2: probe payload stays cheap (~300 bytes, ~16 image tokens)')
}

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

  const before = hits.count
  await probeModelVision(provider, 'vision-ok-model')
  ok(hits.count === before, 'V3: cached verdict skips the network entirely')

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

  const deadProvider = { id: 'prov-dead', name: 'Dead', baseUrl: 'http://127.0.0.1:1/v1', kind: 'openai', apiKey: 'k' }
  ok((await probeModelVision(deadProvider, 'dead-model')) === 'inconclusive', 'V3: network failure → inconclusive')
  ok(cachedVisionVerdict(deadProvider.id, 'dead-model') === null, 'V3: network failure is never cached')

  for (const s of [server, rejecting, flaky]) {
    s.close()
  }
}

{
  resetVisionProbeStore()
  const provider = { id: 'prov-x', kind: 'openai' }
  const mimoReport = capabilityRegistry.getModelCapabilities(provider, { id: 'mimo-v2.6-flash' })
  ok(mimoReport.vision === 'supported', 'V4: mimo-v2.6-flash vision=supported via official family (no metadata)')
  const mimoPro = capabilityRegistry.getModelCapabilities(provider, { id: 'mimo-v2.6-pro-ultraspeed' })
  ok(mimoPro.vision === 'supported', 'V4: mimo-v2.6-pro-ultraspeed vision=supported via official family')
  const metaReport = capabilityRegistry.getModelCapabilities(provider, { id: 'some-model', inputModalities: ['image'] })
  ok(metaReport.vision === 'supported', 'V4: metadata image input → supported')
  const unknownReport = capabilityRegistry.getModelCapabilities(provider, { id: 'deepseek-chat' })
  ok(unknownReport.vision === 'unknown', 'V4: no metadata + no family + no probe = unknown')
  const evidence = capabilityRegistry.visionEvidenceOf(provider, { id: 'mimo-v2.6-flash' })
  ok(evidence.active === true, 'V4: visionEvidenceOf active for mimo family')
  ok(evidence.status === 'supported' && evidence.source === 'family-inference', 'V4: evidence source honestly labeled')
  const noneEvidence = capabilityRegistry.visionEvidenceOf(provider, { id: 'deepseek-chat' })
  ok(noneEvidence.active === false && noneEvidence.source === 'none', 'V4: no-evidence case stays unknown/none')
  const probeProvider = { id: 'prov-probe-only', kind: 'openai' }
  const { writeStoreLike } = { writeStoreLike: null }
  globalThis.localStorage.setItem(
    'gemo.visionProbe.v1',
    JSON.stringify({ 'prov-probe-only::probe-fed-model': { verdict: 'supported', ts: Date.now() } })
  )
  const fedEvidence = capabilityRegistry.visionEvidenceOf(probeProvider, { id: 'probe-fed-model' })
  ok(fedEvidence.active === true && fedEvidence.source === 'server-receipt', 'V4: live-probe receipt feeds the waterfall')
}

{
  const engineSrc = readFileSync(resolve(root, 'src/services/chat/store/engine.ts'), 'utf8')
  ok(engineSrc.includes('visionEvidenceOf'), 'V5: engine uses the vision evidence waterfall')
  ok(engineSrc.includes('probeModelVision'), 'V5: engine lazily probes when evidence is missing')
  ok(!engineSrc.includes("inputModalities?.includes('image') ?? false"), 'V5: old metadata-only gate is gone')
  ok(engineSrc.includes('could not be verified'), 'V5: honesty notice distinguishes unverified from verified rejection')
}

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
  ok(!chatInputSrc.includes('ModeSelector'), 'V6: composer no longer hosts the mode selector (moved to sidebar)')

  ok(!existsSync(resolve(root, 'src/components/sider/SiderModeMenu.tsx')), 'V6: mode pill file removed (v1.53.0 unified engine)')
  const engineSrc = readFileSync(resolve(root, 'src/services/chat/engineRouting.ts'), 'utf8')
  ok(engineSrc.includes('classifyEngineIntent'), 'V6: deterministic request classifier present')
  ok(!/modeSelectorLabel/.test(chatInputSrc), 'V6: composer has no mode control')

  const arabic = /[\u0600-\u06FF]/
  ok(!arabic.test(zh), 'V6: zh dictionary stays 100% Chinese')
}

{
  const css = readFileSync(resolve(root, 'src/components/chatInput/ChatInput.module.css'), 'utf8')
  const queuedTextBlock = css.slice(css.indexOf('.queuedText'), css.indexOf('.queuedCancel'))
  ok(!/color:\s*var\(--dsw-text-secondary/.test(queuedTextBlock), 'V7: white-only dark fallback removed from queued text')
  ok(queuedTextBlock.includes('--dsw-alias-label-secondary'), 'V7: theme-aware label token in queued text')
}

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
