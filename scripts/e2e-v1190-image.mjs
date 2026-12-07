#!/usr/bin/env node
/**
 * Gemo v1.19.0.1 E2E — Image Model settings = image runtime（真实浏览器）:
 * Definition of done 的浏览器级证明 —— 设置页显示的图像配置就是运行时所用配置。
 *   U1 真实 dist 启动，零 page error；
 *   U2 Settings → Providers → Image Model 区渲染；
 *   U3 解析行上屏：显式图像服务商 + 显式图像模型 + 层（explicit model）+ 操作
 *      （image.generation）+ 依据（your selection）；
 *   U4 Test 按钮（真实点击）→ 本地真实图像端点返回真图 → 缩略图渲染 + 诊断面板
 *      （Provider / Model / Operation / Endpoint 全部与所选一致）；
 *   U5 诊断绝不包含 API Key（面板全文不含 sk-image-e2e）。
 * Run: npm run build && node scripts/e2e-v1190-image.mjs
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
const OUT = '/tmp/render/v1190-image'
mkdirSync(OUT, { recursive: true })

const IMG_PORT = 8969
const APP_PORT = 8968
const APP = `http://127.0.0.1:${APP_PORT}/`
const IMAGE_BASE = `http://127.0.0.1:${IMG_PORT}/v1`
const IMAGE_KEY = 'sk-image-e2e-neverdisplayed'

let failures = 0
const ok = (label, cond, detail = '') => {
  if (cond) {
    console.log(`PASS  ${label}${detail ? ` — ${detail}` : ''}`)
  } else {
    console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
    failures += 1
  }
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------- 本地图像服务商：/v1/images/generations 返回真实 1px PNG ----------
// （带 CORS —— 应用源与图像端点跨源，与真实服务商一致）
const PNG_1PX_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
  'access-control-allow-headers': '*',
}
const imageHits = []
const imageServer = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS)
    return res.end()
  }
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    const path = req.url.split('?')[0]
    if (req.method === 'POST' && path === '/v1/images/generations') {
      imageHits.push(raw.slice(0, 400))
      res.writeHead(200, { 'content-type': 'application/json', ...CORS })
      return res.end(JSON.stringify({ data: [{ b64_json: PNG_1PX_B64 }] }))
    }
    res.writeHead(404, { 'content-type': 'text/plain', ...CORS })
    res.end('404 page not found')
  })
})

// ---------- dist 静态服务（与 e2e-v1180 同口径） ----------
const appServer = http.createServer((req, res) => {
  const urlPath = (req.url ?? '/').split('?')[0]
  let file = resolve(distDir, `.${urlPath}`)
  if (!file.startsWith(distDir)) {
    res.writeHead(403)
    return res.end()
  }
  if (!existsSync(file) || file === distDir) {
    file = resolve(distDir, 'index.html')
  }
  const ext = file.slice(file.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' })
  res.end(readFileSync(file))
})

await new Promise((r) => imageServer.listen(IMG_PORT, '127.0.0.1', r))
await new Promise((r) => appServer.listen(APP_PORT, '127.0.0.1', r))

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(String(error)))

try {
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate(({ base, imgKey, imgBase }) => {
    const mk = (id, name, output) => ({
      id, name, ownedBy: 'e2e', ready: true, contextLength: 65536, maxOutputTokens: 8192,
      inputModalities: ['text'], outputModalities: output, streaming: true,
      pricing: { prompt: null, cachedPrompt: null, completion: null }, rateLimitPerMinute: null,
    })
    localStorage.setItem('chat-demo:providers', JSON.stringify([
      { id: 'chat-p1', name: 'Chat Aggregator', baseUrl: 'https://chat.example.test/v1', kind: 'openai', builtIn: false, apiKey: 'sk-chat-e2e', createdAt: Date.now(), models: [mk('fireworks_ai/deepseek-v4p1-flash', 'DeepSeek Chat', ['text'])], modelsFetchedAt: Date.now(), defaultModel: 'fireworks_ai/deepseek-v4p1-flash' },
      { id: 'img-p1', name: 'Image Provider', baseUrl: imgBase, kind: 'openai', builtIn: false, apiKey: imgKey, createdAt: Date.now(), models: [mk('img-model', 'Img Model', ['image'])], modelsFetchedAt: Date.now(), defaultModel: 'img-model' },
    ]))
    localStorage.setItem('chat-demo:active-provider', 'chat-p1')
    localStorage.setItem('chat-demo:image-provider', 'img-p1')
    localStorage.setItem('chat-demo:image-model', 'img-model')
    localStorage.setItem('chat-demo:locale', 'en')
    localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  }, { base: APP, imgKey: IMAGE_KEY, imgBase: IMAGE_BASE })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await sleep(700)

  // U1/U2 — 打开设置 → 服务商中心
  const settingsButton = page.locator('[aria-label*="ettings"], [title*="ettings"], button:has-text("Settings")').first()
  if (await settingsButton.count() > 0) {
    await settingsButton.click()
  } else {
    // 回退：键盘快捷键 / 直接点击侧栏齿轮（按实现回退到 class 探测）
    await page.keyboard.press('Control+,')
  }
  await sleep(600)
  const providersTab = page.getByText('Providers', { exact: false }).first()
  if (await providersTab.count() > 0) {
    await providersTab.click()
    await sleep(500)
  }

  // U3 — Image Model 区：解析行（Active: … on …）+ 层/操作/依据
  const statusText = await page.locator('[class*="imageModelStatus"]').innerText().catch(() => '')
  ok(
    'U3a 解析行 = 显式所选（Active: img-model on Image Provider）',
    /Active:\s*img-model on Image Provider/.test(statusText),
    JSON.stringify(statusText.slice(0, 120))
  )
  const resolutionText = await page.locator('[class*="imageModelResolution"]').innerText().catch(() => '')
  ok(
    'U3b 层/操作/依据上屏（explicit model · image.generation · your selection）',
    /explicit model/i.test(resolutionText) && /image\.generation/.test(resolutionText) && /your selection/i.test(resolutionText),
    JSON.stringify(resolutionText.slice(0, 140))
  )

  // U4 — 真实点击 Test（限定在 Image Model 区内的按钮 —— 页面里还有其它 Test）
  const imageControls = page.locator('[class*="imageModelControls"]')
  const testButton = imageControls.getByRole('button').last()
  ok(
    'U4a Test 按钮可用（resolved 非空）',
    (await testButton.count()) > 0 && (await testButton.isEnabled())
  )
  await testButton.click()
  await sleep(2500)
  const okBlock = page.locator('[class*="imageModelTestOk"]')
  ok('U4b Test 成功（真实图像返回，缩略图渲染）', (await okBlock.count()) > 0 && (await okBlock.locator('img').count()) > 0)
  // [class*=] 会同时命中 imageModelDiag/Title/Row —— 只取第一个（面板容器）
  const diagPanel = page.locator('[class*="imageModelDiag"]').first()
  const diagText = (await diagPanel.innerText().catch(() => '')) || ''
  ok(
    'U4c 诊断面板 = 运行时真实值（Provider/Model/Operation/Endpoint 与所选一致）',
    /Image Provider \(img-p1\)/.test(diagText) && /img-model/.test(diagText) && /image\.generation/.test(diagText) && /\/v1\/images\/generations/.test(diagText),
    JSON.stringify(diagText.replace(/\s+/g, ' ').slice(0, 200))
  )
  ok('U4d 服务商确实收到了图像请求（本地端点命中 ≥1，请求体 model=img-model）', imageHits.length >= 1 && /"model":\s*"img-model"/.test(imageHits[0]))

  // U5 — 诊断绝不包含 API Key
  const pageContent = await page.content()
  ok('U5 诊断/页面全文不含图像 API Key', !pageContent.includes(IMAGE_KEY))

  // U1 — 全程零 page error
  ok('U1 全程零 page error', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))
  await page.screenshot({ path: resolve(OUT, 'image-model-section.png'), fullPage: false })
} finally {
  await browser.close()
  imageServer.close()
  appServer.close()
}

console.log(failures === 0 ? '\n=== E2E Image Model v1.19.0.1: ALL PASS ===' : `\n=== E2E Image Model v1.19.0.1: ${failures} FAIL ===`)
process.exit(failures > 0 ? 1 : 0)
