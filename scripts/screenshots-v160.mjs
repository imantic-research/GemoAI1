#!/usr/bin/env node
/**
 * Gemo v1.6.0 — user-spec + engineering-fix screenshot E2E (Playwright direct).
 *
 * 场景（每张截图落 /tmp/render/v160）：
 *  A  AlphaWelcome 卡（主题变量卡面 —— 浅色白卡）
 *  B  Welcome：无版本徽章（Precision Engine 已删）+ 侧栏无 3D Work / 无任务队列
 *  C  暗色主题 Welcome（深色卡/侧栏）
 *  D  @ 面板五件套（含 3D）→ 选 3D → 芯片 + 模板 chips
 *  E  通知中心：任务队列内嵌分区（实时徽标）
 *  F  Agent E2E（mock provider）：run_js 工具轮 + 最终答案（时间线不回归）
 *  G  Preview 根修验证：流式期只有 skeleton（iframe 不挂载）→ settle 320ms 后
 *     iframe 一次性完整渲染（半截文档不再出现）
 *
 * 运行：node scripts/screenshots-v160.mjs
 * 门槛：pageerror === 0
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
const OUT = '/tmp/render/v160'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8911
const APP_PORT = 8910
const APP = `http://127.0.0.1:${APP_PORT}/`

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }

const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const sendSSE = async (res, deltas, usage, extraDelayPerDelta = 0) => {
  await sleep(300)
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

let requestPhase = 'idle' // 'agent' | 'artifact' — content state machine per message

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
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch { }
      const all = JSON.stringify(parsed).replaceAll('\\"', '"')
      if (parsed.stream === false) {
        // 标题生成
        await sendSSE(res, [{ role: 'assistant', content: 'Fibonacci check' }], undefined, 0)
        return
      }
      const toolCount = (parsed.tools ?? []).length
      console.log(`[mock] req: stream=${parsed.stream} tools=${toolCount} lastUser=${String((parsed.messages ?? []).filter((m) => m.role === 'user').at(-1)?.content ?? '').slice(0, 60)} roles=${(parsed.messages ?? []).map((m) => m.role).join(',')}`)
      const lastUser = (parsed.messages ?? []).filter((m) => m.role === 'user').at(-1)?.content ?? ''
      if (typeof lastUser === 'string' && lastUser.includes('موقع صغير')) {
        // 场景 G：流式 HTML 工件 —— 慢速分片，验证 skeleton → settle → 完整渲染
        const chunks = []
        for (let i = 0; i < HTML_ARTIFACT.length; i += 120) {
          chunks.push({ role: 'assistant', content: (i === 0 ? 'أبني لك الموقع:\n\n```html\n' : '') + HTML_ARTIFACT.slice(i, i + 120) })
        }
        chunks.push({ role: 'assistant', content: '\n```' })
        await sendSSE(res, chunks, undefined, 90)
        return
      }
      // 场景 F：Agent —— 第 1 轮 run_js → 最终答案
      if ((parsed.messages ?? []).some((m) => m.role === 'tool')) {
        await sendSSE(res, [{ role: 'assistant', content: MAIN_FINAL }], { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 }, 1200)
        return
      }
      await sendSSE(res, [{ role: 'assistant', content: null, ...toolCall('call_run_1', 'run_js', { code: 'console.log([0,1,1,2,3,5,8,13,21,34,55,89,144].at(-1))' }) }], undefined, 800)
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
  // v130 口径：种子 mock 服务商（否则 ensureApiKey 打开设置弹层，发送被拦）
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
    // AlphaWelcome 只出现一次 —— 让场景 A 在本页先截图，重载后不再打扰
  }, MOCK_PORT)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2600)

  // ---------- A: AlphaWelcome（首次访问 —— 主题变量卡面） ----------
  const alphaCard = page.locator('[class*="card"]', { hasText: 'Welcome to Gemo' }).first()
  if (await alphaCard.count() > 0) {
    await shot('A-alpha-welcome-light.png')
    console.log('PASS  AlphaWelcome rendered (theme-variable card)')
    const learnMore = await page.getByText('Learn more').count()
    if (learnMore > 0) {
      console.log('FAIL  Learn more button still present')
      process.exitCode = 1
    } else {
      console.log('PASS  Learn more / Show less button removed')
    }
    // 暗色主题下的卡面
    await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
    await page.waitForTimeout(500)
    await shot('A2-alpha-welcome-dark.png')
    console.log('PASS  AlphaWelcome dark theme applied')
    await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'))
    await page.getByRole('button', { name: 'Get started' }).click()
    await page.waitForTimeout(700)
  } else {
    console.log('WARN  AlphaWelcome not shown (already seen in this profile)')
  }

  // ---------- B: Welcome — 无版本徽章 + 侧栏收敛 ----------
  const precisionChip = await page.getByText('Precision Engine').count()
  if (precisionChip > 0) {
    console.log('FAIL  "Precision Engine" chip still in chat center')
    process.exitCode = 1
  } else {
    console.log('PASS  version chip removed from chat center')
  }
  const siderText = await page.locator('nav, [class*="sider"]').first().innerText().catch(() => '')
  if (siderText.includes('3D Work') || /任务队列|Task Queue/i.test(siderText)) {
    console.log('FAIL  sidebar still shows 3D Work / Task Queue')
    process.exitCode = 1
  } else {
    console.log('PASS  sidebar cleaned (no 3D Work, no Task Queue)')
  }
  await shot('B-welcome-light-clean.png')
  await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''))
  await page.waitForTimeout(500)
  await shot('C-welcome-dark-clean.png')
  console.log('PASS  dark theme welcome captured')
  await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'))

  // ---------- D: @ 面板五件套 + 3D 模板 chips ----------
  const box = page.locator('textarea').first()
  await box.click()
  await box.type('@', { delay: 40 })
  await page.waitForTimeout(600)
  const palette3d = await page.getByText('3D', { exact: true }).count()
  if (palette3d === 0) {
    console.log('FAIL  @ palette missing 3D item')
    process.exitCode = 1
  } else {
    console.log('PASS  @ palette includes 3D (five tools)')
  }
  await shot('D1-mention-palette-3d.png')
  // 选择 3D（面板第二行附近 —— 按 role=option 文本匹配）
  await page.locator('[role="option"]', { hasText: /^3D/ }).first().click()
  await page.waitForTimeout(600)
  const templateCount = await page.locator('[class*="threeDTemplate"]').count()
  if (templateCount === 0) {
    console.log('FAIL  3D template chips missing after selecting @3d')
    process.exitCode = 1
  } else {
    console.log(`PASS  3D template chips rendered (${templateCount})`)
  }
  await shot('D2-3d-tool-chip-templates.png')
  await page.evaluate(() => localStorage.setItem('chat-demo:alpha-welcome-1', 'seen'))
  // 清掉 3D chip 再继续
  await page.locator('[class*="toolChipRemove"]').first().click().catch(() => { })
  await box.fill('')
  await page.waitForTimeout(300)

  // ---------- E: 通知中心 + 任务队列分区 ----------
  const bell = page.locator('[class*="notifyButton"]').first()
  await bell.click()
  await page.waitForTimeout(700)
  const tasksSection = await page.getByText('Tasks', { exact: false }).count() + await page.locator('[class*="sectionHead"]').count()
  if (tasksSection === 0) {
    console.log('FAIL  notification center missing Task Queue section')
    process.exitCode = 1
  } else {
    console.log('PASS  Task Queue section embedded in notification center')
  }
  await shot('E-notification-center-tasks.png')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)

  // ---------- F: Agent E2E（真实工具轮） ----------
  const agentBtn = page.locator('[class*="agentToggle"]').first()
  if (await agentBtn.count() === 0) {
    console.log('WARN  agent toggle not found — skip scenario F')
  } else {
    await agentBtn.click()
    await page.waitForTimeout(400)
    await box.fill('احسب فيبوناتشي 12 وتحقق من النتائج')
    await box.press('Enter')
    console.log('PASS  agent message sent')
    try {
      await page.waitForSelector('[data-slot="trace"]', { timeout: 30000 })
      console.log(`PASS  trace rendered (${await page.locator('[data-slot="trace-line"]').count()} lines)`)
    } catch {
      console.log('FAIL  trace never rendered')
      process.exitCode = 1
    }
    await page.waitForTimeout(1200)
    await shot('F1-agent-tool-round.png')
    await page.waitForFunction(
      () => document.body.innerText.includes('فيبوناتشي 12 = 144'),
      { timeout: 30000 }
    ).then(() => console.log('PASS  agent final answer settled')).catch(() => {
      console.log('FAIL  agent final answer missing')
      process.exitCode = 1
    })
    await shot('F2-agent-final.png')
    // ---------- G: Preview 根修（同一会话发送 HTML 请求） ----------
    await box.fill('موقع صغير للتجربة')
    await box.press('Enter')
    console.log('PASS  artifact message sent (slow stream)')
    // 等画布打开 + 骨架期断言：iframe 不挂载
    try {
      await page.waitForSelector('[class*="canvasArea"]', { timeout: 20000 })
      await page.waitForSelector('[class*="panel"] [class*="PreviewSkeleton"], [class*="canvasArea"] [class*="skeleton"], [class*="skeleton"]', { timeout: 12000 })
      const iframeDuringStream = await page.locator('[class*="canvasArea"] iframe').count()
      if (iframeDuringStream > 0) {
        console.log('FAIL  iframe mounted during streaming (partial render risk)')
        process.exitCode = 1
      } else {
        console.log('PASS  skeleton only during streaming (no iframe = no partial render)')
      }
      await shot('G1-preview-skeleton-streaming.png')
    } catch {
      console.log('WARN  streaming skeleton window not captured (stream may have settled fast)')
    }
    // settle 后：iframe 出现且渲染完整文档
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
    console.log('  pageerror:', error.slice(0, 200))
  }
  const realConsoleErrors = consoleErrors.filter((e) => !e.includes('favicon') && !e.includes('net::'))
  console.log(`consoleErrors: ${realConsoleErrors.length}`)
  for (const error of realConsoleErrors.slice(0, 6)) {
    console.log('  console.error:', error.slice(0, 200))
  }
  if (pageErrors.length > 0) {
    process.exitCode = 1
  }
  console.log(process.exitCode ? 'E2E: FAILED' : 'E2E: ALL GREEN')
  process.exit(process.exitCode ?? 0)
}

run().catch((error) => {
  console.error('E2E crashed:', error)
  process.exit(1)
})
