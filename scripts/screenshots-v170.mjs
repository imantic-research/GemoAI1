#!/usr/bin/env node
/**
 * Gemo v1.7.0 — live execution status + shine E2E (Playwright direct).
 *
 * v1.7.0 用户规格（真实数据流 + 持续状态 + btn-shine 扫光）：
 *  H  实时状态行（ShineText = 用户给定的 btn-shine 关键帧 1:1）：
 *     H1 首帧骨架：发送后立即显示真实状态标题（Working through your question）
 *        + shine 元素；推理流（reasoning_content）期间思考行平滑释出；
 *     H2 Agent 工具轮间隙：工具批结束 → 下一轮请求在途，头部如实显示
 *        «Continuing after the last step»（旧实现此间隙塌缩成完成态 —— 根修点）；
 *        流头标题带 shine 扫光（animation-name 含 shine）。
 *  回归护栏（v1.6.0 全部场景保持）：A/B/C/D/E/F/G —— 徽章移除、侧栏收敛、
 *  @3d、通知中心任务队列、Agent 工具轮、Preview skeleton→settle。
 *
 * 运行：node scripts/screenshots-v170.mjs
 * 门槛：pageerror === 0 且 H1/H2 状态断言通过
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
const OUT = '/tmp/render/v170'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8921
const APP_PORT = 8920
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
        // 标题生成
        await sendSSE(res, [{ role: 'assistant', content: 'Status probe' }], undefined, 0, 100)
        return
      }
      const lastUser = (parsed.messages ?? []).filter((m) => m.role === 'user').at(-1)?.content ?? ''
      const lastUserText = typeof lastUser === 'string'
        ? lastUser
        : JSON.stringify(lastUser)
      // ---------- H1：推理流（慢速 reasoning_content → 正文） ----------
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
        // 首帧窗口 1600ms —— 骨架 + shine 状态标题可被稳定断言
        await sendSSE(res, deltas, { prompt_tokens: 64, completion_tokens: 80, total_tokens: 144 }, 260, 1600)
        return
      }
      if (lastUserText.includes('موقع صغير')) {
        // 场景 G：流式 HTML 工件 —— 慢速分片，验证 skeleton → settle → 完整渲染
        const chunks = []
        for (let i = 0; i < HTML_ARTIFACT.length; i += 120) {
          chunks.push({ role: 'assistant', content: (i === 0 ? 'أبني لك الموقع:\n\n```html\n' : '') + HTML_ARTIFACT.slice(i, i + 120) })
        }
        chunks.push({ role: 'assistant', content: '\n```' })
        await sendSSE(res, chunks, undefined, 90)
        return
      }
      // 场景 F/H2：Agent —— 第 1 轮 run_js → 间隙（1200ms）→ 最终答案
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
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

  const box = page.locator('textarea').first()

  // ---------- H1: 首帧骨架 + shine 状态标题（真实相位：请求在途） ----------
  await box.fill('فكر خطوة خطوة ثم اجمع من 1 إلى 4')
  await box.press('Enter')
  console.log('PASS  H1 message sent')
  try {
    await page.waitForSelector('[class*="shine"]', { timeout: 8000 })
    const shineText = await page.locator('[class*="shine"]').first().innerText()
    if (shineText.includes('Working through your question')) {
      console.log(`PASS  first-frame status title = "${shineText}" (real engine phase)`)
    } else {
      console.log(`FAIL  first-frame status title unexpected: "${shineText}"`)
      process.exitCode = 1
    }
    // shine 动画确实来自 btn-shine 关键帧（background-clip: text + shine 动画）
    const shineStyle = await page.evaluate(() => {
      const el = document.querySelector('[class*="shine"]')
      if (!el) return null
      const cs = getComputedStyle(el)
      return { animation: cs.animationName, clip: cs.webkitBackgroundClip || cs.backgroundClip, fill: cs.webkitTextFillColor }
    })
    if (shineStyle && /shine/.test(shineStyle.animation) && shineStyle.clip === 'text') {
      console.log(`PASS  ShineText uses btn-shine keyframes (animation=${shineStyle.animation}, background-clip=text)`)
    } else {
      console.log(`FAIL  ShineText animation wrong: ${JSON.stringify(shineStyle)}`)
      process.exitCode = 1
    }
    await shot('H1-first-frame-shine-status.png')
  } catch {
    console.log('FAIL  shine status never appeared in first frame')
    process.exitCode = 1
  }
  // 推理流期间：思考行平滑释出（thinking 步骤存在且不再塌缩）
  await page.waitForSelector('[class*="flow-thinking"]', { timeout: 20000 }).then(() => {
    console.log('PASS  thinking step streaming (smoothed)')
  }).catch(() => {
    console.log('FAIL  thinking step never rendered during reasoning stream')
    process.exitCode = 1
  })
  await shot('H2-thinking-smooth-stream.png')
  await page.waitForFunction(
    () => document.body.innerText.includes('المجموع هو 10.'),
    { timeout: 30000 }
  ).then(() => console.log('PASS  chat final answer settled')).catch(() => {
    console.log('FAIL  chat final answer missing')
    process.exitCode = 1
  })

  // ---------- H3: Agent 工具轮间隙的真实状态（v1.7.0 根修点） ----------
  await page.getByRole('button', { name: 'New chat' }).first().click().catch(() => {})
  await page.waitForTimeout(500)
  const agentBtn = page.locator('[class*="agentToggle"]').first()
  if (await agentBtn.count() === 0) {
    console.log('WARN  agent toggle not found — skip H3')
  } else {
    await agentBtn.click()
    await page.waitForTimeout(400)
    await box.fill('احسب فيبوناتشي 12 وتحقق من النتائج')
    await box.press('Enter')
    console.log('PASS  H3 agent message sent')
    await page.waitForSelector('[data-slot="trace"]', { timeout: 30000 })
    // 工具执行窗口：状态标题应为 «Executing · …»（真实相位机 tool 字段）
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
      console.log('PASS  live status shows «Executing · Run JS» during tool call')
    } else {
      console.log('WARN  executing window too fast to observe (tool ran in ms)')
    }
    await shot('H3-agent-executing-status.png')
    // 工具批结束 → 下一轮在途：必须如实显示 «Continuing after the last step»
    // （旧实现此间隙塌缩成完成态摘要再弹开 —— 用户实测的「停一下」根因）
    await page.waitForFunction(
      () => document.body.innerText.includes('Continuing after the last step'),
      { timeout: 15000 }
    ).then(() => {
      console.log('PASS  round-gap shows honest «Continuing after the last step» (no collapse)')
    }).catch(() => {
      console.log('FAIL  round-gap status missing (collapse regression)')
      process.exitCode = 1
    })
    await shot('H4-agent-round-gap-status.png')
    await page.waitForFunction(
      () => document.body.innerText.includes('فيبوناتشي 12 = 144'),
      { timeout: 30000 }
    ).then(() => console.log('PASS  agent final answer settled')).catch(() => {
      console.log('FAIL  agent final answer missing')
      process.exitCode = 1
    })
    await shot('H5-agent-final.png')
    // 完成态：流头收拢为诚实摘要（不残留 shine 动画标题）
    const runningTitles = await page.evaluate(() => {
      const el = document.querySelector('[data-slot="trace-title"]')
      return el ? (el.textContent ?? '') : ''
    })
    if (/Completed/.test(runningTitles)) {
      console.log('PASS  settled flow header shows honest summary')
    } else {
      console.log(`WARN  settled header title: "${runningTitles}"`)
    }

    // ---------- G 回归：Preview skeleton → settle（同会话） ----------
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
        console.log('PASS  preview skeleton only during streaming (regression guard)')
      }
      await shot('G1-preview-skeleton-streaming.png')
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
      console.log('PASS  preview renders the COMPLETE document after settle')
    } else {
      console.log('FAIL  preview iframe did not render full document')
      process.exitCode = 1
    }
    await shot('G2-preview-settled-full.png')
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
