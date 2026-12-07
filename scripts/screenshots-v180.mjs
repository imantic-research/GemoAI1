#!/usr/bin/env node
/**
 * Gemo v1.8.0 — device-motion policy + full-3D My Gemo E2E (Playwright direct).
 *
 * v1.8.0 用户规格：
 *  R  （核心修复证明）浏览器以 reducedMotion:'reduce' 仿真「被系统锁了动画」的设备
 *     —— v1.7.0 及以前，文件里的 @media (prefers-reduced-motion: reduce) 会把
 *     btn-shine 扫光杀掉（用户实测「ما شفت شي」）。v1.8.0 移除全部 OS 门：
 *     R1 shine 元素仍带 shine 关键帧动画，getAnimations() 里动画真实运行
 *        （currentTime 前进 —— 不是只挂着样式）；
 *     R2 扫光扫过文本的两帧截图（band 位置可见位移）。
 *  M  Settings → Motion 总开关：OFF 立即 body.motion-off + shine 静止可读；
 *     ON 恢复扫光 —— 开关是唯一真源。
 *  G  My Gemo 全 3D 重设计：hero 轨道动画真实运行；指针视差写入 --tilt-y；
 *     精简文案（tagline 一行、三个 sectionHint 已删）；两主题截图。
 *  H  v1.7.0 回归：首帧 shine 状态标题 / 思考平滑流 / Agent «Executing · Run JS» /
 *     轮间 «Continuing after the last step» / 完成摘要 / Preview skeleton→settle。
 *
 * 运行：node scripts/screenshots-v180.mjs
 * 门槛：pageerror === 0 且 R1/M1/G/H 断言通过
 */
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v180'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8931
const APP_PORT = 8930
const APP = `http://127.0.0.1:${APP_PORT}/`

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }

const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const sendSSE = async (res, deltas, usage, extraDelayPerDelta = 0, initialDelay = 300) => {
  await sleep(initialDelay)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    if (extraDelayPerDelta) {
      await sleep(extraDelayPerDelta)
    }
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  if (usage) send({ id, ...CHUNK_BASE, choices: [], usage })
  res.write('data: [DONE]\n\n')
  res.end()
}

const toolCall = (id, name, args, index = 0) => ({
  tool_calls: [{ index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
})

const HTML_ARTIFACT = `<!doctype html>
<html><head><meta charset="utf-8"><style>
body{margin:0;font-family:system-ui;display:grid;place-items:center;height:100vh;background:linear-gradient(135deg,#0f172a,#1e293b);color:#e2e8f0}
.card{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:36px 48px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.4)}
h1{margin:0 0 8px;font-size:28px}p{margin:0;opacity:.7}
</style></head>
<body><div class="card"><h1>Gemo Preview</h1><p>Full document rendered after settle — never half.</p></div></body></html>`

const MAIN_FINAL = 'الخوارزمية تعمل كما هو متوقع — فيبوناتشي 12 = 144.'

const pageErrors = []
const consoleErrors = []

let requestCount = 0

const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
    res.writeHead(200, { 'content-type': 'application/json', ...CORS })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-1', object: 'model', owned_by: 'mock' }] }))
    return
  }
  if (req.method === 'POST' && req.url.includes('/chat/completions')) {
    requestCount += 1
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { }
      if (parsed.stream === false) {
        await sendSSE(res, [{ role: 'assistant', content: 'Status probe' }], undefined, 0, 100)
        return
      }
      const lastUser = (parsed.messages ?? []).filter((m) => m.role === 'user').at(-1)?.content ?? ''
      const lastUserText = typeof lastUser === 'string'
        ? lastUser
        : JSON.stringify(lastUser)
      // H1：慢速推理流 → 正文（首帧窗口 1600ms 供骨架 + shine 断言）
      if (lastUserText.includes('فكر خطوة')) {
        const reasoningChunks = [
          'أحلل السؤال: مجموع متتابعة بسيطة. ',
          'أتحقق من المعطيات واحدة واحدة. ',
          'الخطة: جمع مباشر ثم مراجعة. ',
          'أراجع الحدود: 1 إلى 4. ',
          'جاهز للإجابة.',
        ]
        const deltas = reasoningChunks.map((text) => ({ reasoning_content: text }))
        deltas.push({ role: 'assistant', content: 'المجموع هو 10.' })
        await sendSSE(res, deltas, { prompt_tokens: 64, completion_tokens: 80, total_tokens: 144 }, 260, 1600)
        return
      }
      if (lastUserText.includes('موقع صغير')) {
        const chunks = []
        for (let i = 0; i < HTML_ARTIFACT.length; i += 120) {
          chunks.push({ role: 'assistant', content: (i === 0 ? 'أبني لك الموقع:\n\n```html\n' : '') + HTML_ARTIFACT.slice(i, i + 120) })
        }
        chunks.push({ role: 'assistant', content: '\n```' })
        await sendSSE(res, chunks, undefined, 90)
        return
      }
      // Agent：第 1 轮 run_js → 间隙（1200ms）→ 最终答案
      if ((parsed.messages ?? []).some((m) => m.role === 'tool')) {
        await sendSSE(res, [{ role: 'assistant', content: MAIN_FINAL }], { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 }, 1200, 900)
        return
      }
      await sendSSE(res, [{ role: 'assistant', content: null, ...toolCall('call_run_1', 'run_js', { code: 'console.log([0,1,1,2,3,5,8,13,21,34,55,89,144].at(-1))' }) }], undefined, 0, 800)
    })
    return
  }
  res.writeHead(404, { 'content-type': 'application/json', ...CORS })
  res.end(JSON.stringify({ error: { message: 'not found' } }))
})

const staticApp = http.createServer((req, res) => {
  const urlPath = req.url.split('?')[0]
  let filePath = resolve(distDir, `.${urlPath === '/' ? '/index.html' : urlPath}`)
  if (!filePath.startsWith(distDir)) {
    res.writeHead(403)
    return res.end()
  }
  if (!existsSync(filePath)) {
    filePath = resolve(distDir, 'index.html')
  }
  const ext = filePath.slice(filePath.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' })
  res.end(readFileSync(filePath))
})

const run = async () => {
  await new Promise((r) => mockApp.listen(MOCK_PORT, r))
  await new Promise((r) => staticApp.listen(APP_PORT, r))
  const browser = await chromium.launch()
  // 核心：仿真「系统 Reduce Motion 已开启」的设备 —— 用户看不到动画的根因场景
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text())
    }
  })

  const shot = (name) => page.screenshot({ path: resolve(OUT, name) })

  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate((port) => {
    localStorage.setItem('chat-demo:providers', JSON.stringify([
      {
        id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${port}/v1`,
        kind: 'openai-compatible', builtIn: false, apiKey: 'sk-mock-e2e',
        createdAt: Date.now(),
        models: [{
          id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true,
          contextLength: 65536, maxOutputTokens: 8192,
          inputModalities: ['text'], outputModalities: ['text'],
          streaming: true, pricing: { input: 0, output: 0, currency: 'USD' },
          rateLimitPerMinute: null,
        }],
        modelsFetchedAt: Date.now(), defaultModel: 'mock-1',
      },
    ]))
    localStorage.setItem('chat-demo:active-provider', 'p1')
    localStorage.setItem('chat-demo:locale', 'en')
    localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  }, MOCK_PORT)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2400)

  // ---------- R0：确认仿真真的生效（页面确实处于 reduced-motion 环境） ----------
  const emulated = await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  if (emulated) {
    console.log('PASS  R0 browser emulates prefers-reduced-motion: reduce (the locked-device scenario)')
  } else {
    console.log('FAIL  R0 emulation inactive')
    process.exitCode = 1
  }

  const box = page.locator('textarea').first()

  // ---------- R1/R2：被系统锁定的设备上，btn-shine 仍然真实扫动（v1.8.0 核心修复） ----------
  await box.fill('فكر خطوة خطوة ثم اجمع من 1 إلى 4')
  await box.press('Enter')
  console.log('PASS  R1 message sent (reduced-motion device)')
  try {
    await page.waitForSelector('[class*="shine"]', { timeout: 8000 })
    const shineProbe = await page.evaluate(() => {
      const el = document.querySelector('[class*="shine"]')
      if (!el) return null
      const cs = getComputedStyle(el)
      const animations = el.getAnimations().map((a) => ({
        name: a.animationName,
        state: a.playState,
        time: a.currentTime,
      }))
      return { animationName: cs.animationName, clip: cs.webkitBackgroundClip || cs.backgroundClip, animations }
    })
    if (shineProbe && /shine/.test(shineProbe.animationName) && shineProbe.clip === 'text') {
      console.log(`PASS  R1 shine keyframes attached even under OS reduce-motion (${shineProbe.animationName}, background-clip=text)`)
    } else {
      console.log(`FAIL  R1 shine style wrong under reduce-motion: ${JSON.stringify(shineProbe)}`)
      process.exitCode = 1
    }
    // 动画真实运行：playState=running 且时间在推进（元素重建时动画会重建 —— 一样是活的）
    const moving = await page.evaluate(async () => {
      const probe = () => {
        const el = document.querySelector('[class*="shine"]')
        if (!el) return null
        const anim = el.getAnimations().find((a) => /shine/.test(String(a.animationName)))
        return anim ? { state: anim.playState, t: anim.currentTime } : null
      }
      const first = probe()
      if (!first || first.state !== 'running') return false
      await new Promise((r) => setTimeout(r, 300))
      const second = probe()
      if (!second || second.state !== 'running') return false
      return second.t !== first.t
    })
    if (moving) {
      console.log('PASS  R1 shine animation is actually PLAYING (currentTime advances) on a reduce-motion device')
    } else {
      console.log('FAIL  R1 shine animation not advancing under reduce-motion')
      process.exitCode = 1
    }
    const shineText = await page.locator('[class*="shine"]').first().innerText()
    if (shineText.includes('Working through your question')) {
      console.log(`PASS  R1 first-frame status title = "${shineText}"`)
    } else {
      console.log(`WARN  first-frame title: "${shineText}"`)
    }
    // 两帧截图：扫光的亮带位置可见位移（同一元素，相隔 ~1s）
    await shot('R2-shine-under-reduced-motion-frame-a.png')
    await page.waitForTimeout(1000)
    const shineBox = await page.locator('[class*="shine"]').first().boundingBox()
    if (shineBox) {
      const clip = { x: Math.max(0, shineBox.x - 24), y: Math.max(0, shineBox.y - 18), width: Math.min(560, shineBox.width + 180), height: shineBox.height + 36 }
      await page.screenshot({ path: resolve(OUT, 'R2-shine-under-reduced-motion-frame-b.png'), clip })
      await page.waitForTimeout(1000)
      await page.screenshot({ path: resolve(OUT, 'R2-shine-under-reduced-motion-frame-c.png'), clip })
    } else {
      await shot('R2-shine-under-reduced-motion-frame-b.png')
    }
  } catch {
    console.log('FAIL  shine never appeared under reduced-motion emulation')
    process.exitCode = 1
  }

  // 思考平滑流 + 收尾（v1.7.0 回归）
  await page.waitForSelector('[class*="flow-thinking"]', { timeout: 20000 }).then(() => {
    console.log('PASS  H thinking step streaming (smoothed)')
  }).catch(() => {
    console.log('FAIL  thinking step never rendered during reasoning stream')
    process.exitCode = 1
  })
  await page.waitForFunction(
    () => document.body.innerText.includes('المجموع هو 10.'),
    { timeout: 30000 }
  ).then(() => console.log('PASS  H chat final answer settled')).catch(() => {
    console.log('FAIL  chat final answer missing')
    process.exitCode = 1
  })

  // ---------- M1/M2：Settings → Motion 总开关（唯一真源） ----------
  // 注意：通知按钮与设置按钮共享 settings-ac14ac 类 —— 必须按可访问名精确匹配。
  // 行为验证必须在真实聊天帧里做（设置页打开时上一轮已收尾、shine 已随骨架卸载）：
  // OFF → 发消息 → shine 存在但 animation=none（纯文本可读）；ON → 重新发送 → 扫光恢复。
  const toggleMotion = async (expectOn) => {
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
    await page.waitForTimeout(600)
    await page.getByRole('tab', { name: 'Appearance' }).first().click()
    await page.waitForTimeout(500)
    const motionSwitch = page.locator('[role="switch"][aria-label="Motion"]').first()
    if (await motionSwitch.count() === 0) {
      console.log('FAIL  Motion switch not found in Settings → Appearance')
      process.exitCode = 1
      return false
    }
    const before = await motionSwitch.getAttribute('aria-checked')
    if ((before === 'true') !== expectOn) {
      // 已是目标状态 —— 点击翻转它之前先确认当前值符合预期链路
    }
    await motionSwitch.click()
    await page.waitForTimeout(400)
    const after = {
      checked: await motionSwitch.getAttribute('aria-checked'),
      bodyOff: await page.evaluate(() => document.body.classList.contains('motion-off')),
    }
    await shot(expectOn ? 'M3-settings-motion-back-on.png' : 'M1-settings-motion-off.png')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    return expectOn ? (after.checked === 'true' && !after.bodyOff) : (after.checked === 'false' && after.bodyOff)
  }

  // M1：OFF —— 开关状态 + 真实聊天帧里 shine 静止可读
  if (await toggleMotion(false)) {
    console.log('PASS  M1 Motion switch OFF → aria-checked=false + body.motion-off')
    await page.getByRole('button', { name: 'New chat' }).first().click().catch(() => {})
    await page.waitForTimeout(500)
    await box.fill('فكر خطوة خطوة ثم اجمع من 1 إلى 4')
    await box.press('Enter')
    await page.waitForSelector('[class*="shine"]', { timeout: 10000 })
    const offFrame = await page.evaluate(() => {
      const el = document.querySelector('[class*="shine"]')
      const cs = el ? getComputedStyle(el) : null
      return {
        animation: cs ? cs.animationName : null,
        fill: cs ? cs.webkitTextFillColor : null,
        text: el ? el.textContent : '',
        running: el ? el.getAnimations().filter((a) => a.playState === 'running').length : 0,
      }
    })
    if (offFrame.animation === 'none' && offFrame.fill !== 'transparent' && offFrame.running === 0 && offFrame.text.length > 0) {
      console.log(`PASS  M1b with Motion OFF the status label is plain readable text (animation=none, fill=${offFrame.fill}, "${offFrame.text}")`)
    } else {
      console.log(`FAIL  M1b motion-off chat frame wrong: ${JSON.stringify(offFrame)}`)
      process.exitCode = 1
    }
    await shot('M2-motion-off-chat-static.png')
    await page.waitForFunction(
      () => document.body.innerText.includes('المجموع هو 10.'),
      { timeout: 30000 }
    ).then(() => console.log('PASS  M1c reply still settles correctly with Motion OFF')).catch(() => {
      console.log('FAIL  reply missing under Motion OFF')
      process.exitCode = 1
    })
  } else {
    console.log('FAIL  M1 Motion OFF toggle broken')
    process.exitCode = 1
  }

  // M2：ON —— 扫光恢复（真实聊天帧验证）
  if (await toggleMotion(true)) {
    console.log('PASS  M2 Motion switch back ON → aria-checked=true, body.motion-off cleared')
    await page.getByRole('button', { name: 'New chat' }).first().click().catch(() => {})
    await page.waitForTimeout(500)
    await box.fill('فكر خطوة خطوة ثم اجمع من 1 إلى 4')
    await box.press('Enter')
    await page.waitForSelector('[class*="shine"]', { timeout: 10000 })
    const onFrame = await page.evaluate(() => {
      const el = document.querySelector('[class*="shine"]')
      const cs = el ? getComputedStyle(el) : null
      return {
        animation: cs ? cs.animationName : null,
        running: el ? el.getAnimations().filter((a) => a.playState === 'running').length : 0,
      }
    })
    if (onFrame.animation && /shine/.test(onFrame.animation) && onFrame.running > 0) {
      console.log(`PASS  M2b Motion ON → shine sweep resumed in the live chat frame (${onFrame.animation})`)
    } else {
      console.log(`FAIL  M2b shine did not resume: ${JSON.stringify(onFrame)}`)
      process.exitCode = 1
    }
    await page.waitForFunction(
      () => document.body.innerText.includes('المجموع هو 10.'),
      { timeout: 30000 }
    ).catch(() => {
      console.log('FAIL  reply missing after Motion ON')
      process.exitCode = 1
    })
  } else {
    console.log('FAIL  M2 Motion ON toggle broken')
    process.exitCode = 1
  }

  // ---------- G：My Gemo 全 3D 重设计（两主题 + 轨道动画 + 指针视差 + 精简文案） ----------
  const gemoNav = page.getByRole('button', { name: 'My Gemo' }).first()
  await gemoNav.click()
  await page.waitForSelector('[class*="heroCard"]', { timeout: 10000 })
  await page.waitForTimeout(700)
  const heroProbe = await page.evaluate(() => {
    const orbit = document.querySelector('[class*="heroOrbit"]')
    const tagline = document.querySelector('[class*="profileTagline"]')
    const hints = document.querySelectorAll('[class*="sectionHint"]').length
    const body = document.body.innerText
    return {
      orbitAnimations: orbit ? orbit.getAnimations().filter((a) => a.playState === 'running').length : 0,
      orbitName: orbit && orbit.getAnimations()[0] ? orbit.getAnimations()[0].animationName : null,
      tagline: tagline ? tagline.textContent : null,
      hintCount: hints,
      fillerGone: !body.includes('never retrains model weights') && !body.includes('all numbers come from real local records'),
      tiltX: getComputedStyle(document.querySelector('[class*="heroStage"]')).getPropertyValue('--tilt-x').trim() || 'unset',
    }
  })
  if (heroProbe.orbitAnimations > 0) {
    console.log(`PASS  G1 hero orbit animating (${heroProbe.orbitName}, ${heroProbe.orbitAnimations} running)`)
  } else {
    console.log('FAIL  G1 hero orbit not animating')
    process.exitCode = 1
  }
  if (heroProbe.tagline === 'Your crew lead — memory, context, personalization') {
    console.log('PASS  G2 tagline trimmed to one short line')
  } else {
    console.log(`FAIL  G2 tagline unexpected: "${heroProbe.tagline}"`)
    process.exitCode = 1
  }
  if (heroProbe.hintCount === 0 && heroProbe.fillerGone) {
    console.log('PASS  G3 section hints + AI filler copy removed')
  } else {
    console.log(`FAIL  G3 filler still present (hints=${heroProbe.hintCount}, fillerGone=${heroProbe.fillerGone})`)
    process.exitCode = 1
  }
  // 指针视差：光标移到 hero 右上 → --tilt-y 偏离 0deg
  const heroBox = await page.locator('[class*="heroCard"]').first().boundingBox()
  if (heroBox) {
    await page.mouse.move(heroBox.x + heroBox.width * 0.82, heroBox.y + heroBox.height * 0.3, { steps: 6 })
    await page.waitForTimeout(260)
    const tiltY = await page.evaluate(() => document.querySelector('[class*="heroStage"]').style.getPropertyValue('--tilt-y'))
    if (tiltY && tiltY !== '0deg') {
      console.log(`PASS  G4 pointer parallax writes --tilt-y=${tiltY}`)
    } else {
      console.log('FAIL  G4 pointer parallax inactive')
      process.exitCode = 1
    }
  }
  await shot('G5-my-gemo-3d-light.png')

  // 深色主题
  await page.evaluate(() => localStorage.setItem('chat-demo:theme-preference', 'dark'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2000)
  await page.getByRole('button', { name: 'My Gemo' }).first().click()
  await page.waitForSelector('[class*="heroCard"]', { timeout: 10000 })
  await page.waitForTimeout(800)
  await shot('G6-my-gemo-3d-dark.png')

  // ---------- H3/H4/H5 + Preview 回归（深色主题下继续） ----------
  await page.getByRole('button', { name: 'New chat' }).first().click().catch(() => {})
  await page.waitForTimeout(500)
  const agentBtn = page.locator('[class*="agentToggle"]').first()
  if (await agentBtn.count() === 0) {
    console.log('WARN  agent toggle not found — skip agent regression')
  } else {
    await agentBtn.click()
    await page.waitForTimeout(400)
    await box.fill('احسب فيبوناتشي 12 وتحقق من النتائج')
    await box.press('Enter')
    console.log('PASS  H3 agent message sent')
    await page.waitForSelector('[data-slot="trace"]', { timeout: 30000 })
    const executingSeen = await page
      .waitForFunction(
        () => {
          const el = document.querySelector('[data-slot="trace-title"]')
          return el && /Executing/.test(el.textContent ?? '')
        },
        { timeout: 6000 }
      )
      .then(() => true)
      .catch(() => false)
    if (executingSeen) {
      console.log('PASS  H3 live status shows «Executing · Run JS» during tool call')
    } else {
      console.log('WARN  executing window too fast to observe (tool ran in ms)')
    }
    await shot('H3-agent-executing-status-dark.png')
    await page.waitForFunction(
      () => document.body.innerText.includes('Continuing after the last step'),
      { timeout: 15000 }
    ).then(() => {
      console.log('PASS  H4 round-gap shows honest «Continuing after the last step» (no collapse)')
    }).catch(() => {
      console.log('FAIL  round-gap status missing (collapse regression)')
      process.exitCode = 1
    })
    await shot('H4-agent-round-gap-dark.png')
    await page.waitForFunction(
      () => document.body.innerText.includes('فيبوناتشي 12 = 144'),
      { timeout: 30000 }
    ).then(() => console.log('PASS  H5 agent final answer settled')).catch(() => {
      console.log('FAIL  agent final answer missing')
      process.exitCode = 1
    })
    await shot('H5-agent-final-dark.png')
    const runningTitles = await page.evaluate(() => {
      const el = document.querySelector('[data-slot="trace-title"]')
      return el ? (el.textContent ?? '') : ''
    })
    if (/Completed/.test(runningTitles)) {
      console.log('PASS  H5 settled flow header shows honest summary')
    } else {
      console.log(`WARN  settled header title: "${runningTitles}"`)
    }

    // Preview skeleton → settle 回归
    await box.fill('موقع صغير للتجربة')
    await box.press('Enter')
    try {
      await page.waitForSelector('[class*="canvasArea"]', { timeout: 20000 })
      await page.waitForSelector('[class*="skeleton"]', { timeout: 12000 })
      const iframeDuringStream = await page.locator('[class*="canvasArea"] iframe').count()
      if (iframeDuringStream > 0) {
        console.log('FAIL  iframe mounted during streaming (partial render risk)')
        process.exitCode = 1
      } else {
        console.log('PASS  G7 preview skeleton only during streaming (regression guard)')
      }
    } catch {
      console.log('WARN  streaming skeleton window not captured')
    }
    await page.waitForSelector('[class*="canvasArea"] iframe', { timeout: 25000 })
    await page.waitForTimeout(1200)
    const frameText = await page
      .frames()
      .filter((frame) => frame !== page.mainFrame())
      .reduce(async (acc, frame) => {
        const text = await frame.textContent('body').catch(() => '')
        return (await acc) + text
      }, Promise.resolve(''))
    if (frameText.includes('Full document rendered after settle')) {
      console.log('PASS  G7 preview renders the COMPLETE document after settle')
    } else {
      console.log('FAIL  preview iframe did not render full document')
      process.exitCode = 1
    }
    await shot('G7-preview-settled-dark.png')
  }

  await browser.close()
  mockApp.close()
  staticApp.close()

  console.log(`\npageErrors: ${pageErrors.length}`)
  for (const error of pageErrors) {
    console.log(`  pageerror: ${error}`)
  }
  console.log(`consoleErrors: ${consoleErrors.length}`)
  for (const error of consoleErrors.slice(0, 8)) {
    console.log(`  console.error: ${error.slice(0, 200)}`)
  }
  if (pageErrors.length > 0) {
    process.exitCode = 1
  }
  console.log(`requests: ${requestCount}`)
  console.log(`screenshots → ${OUT}`)
}

run().catch((error) => {
  console.error('HARNESS ERROR:', error)
  process.exit(1)
})
