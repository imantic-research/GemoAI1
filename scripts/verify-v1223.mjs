#!/usr/bin/env node
/**
 * Gemo v1.22.3 — live browser verification (Playwright · production dist · real provider).
 *
 * 用户最新指令的实机验收（生产构建 + 真实浏览器会话）：
 *  A  侧栏模式胶囊（ChatGPT 同款）：Gemo + 着色模式名 + chevron；下拉在胶囊正下方
 *     6px 处展开（左对齐起边）；内嵌卡两行模式（名称着色 + 灰描述 + 选中深勾）+
 *     Plugins / My Gemo 图标目的地行；浮层无模糊（backdrop-filter = none，底色不透明）。
 *  B  切到 Work：胶囊变色、发送框出现 Work 强调边框；刷新后模式保持（持久化契约）。
 *  C  + Popover：点击 + 按钮后浮层精确悬于按钮上方（左对齐、~8px 间距）——
 *     v1.22.2「开错位置」根修的实机证明；无模糊。
 *  D  模型菜单：无 Eye 徽章、无 "Accepts images" 文案（v1.22.2 徽章退役）。
 *  E  图片理解回归（真实端点）：附件图片 → 模型如实描述（红/蓝双色的测试图），
 *     绝不再说「不支持图片」。
 *  F  全程零页面错误。
 *
 * 运行：npm run build && MIMO_API_KEY=... node scripts/verify-v1223.mjs
 * （Key 只从环境读取，绝不写进本文件或产物；未提供 Key 时 E 步骤自动跳过。）
 */
import http from 'node:http'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v1223'
mkdirSync(OUT, { recursive: true })

const APP_PORT = 8993
const APP = `http://127.0.0.1:${APP_PORT}/`
const BASE_URL = process.env.MIMO_BASE_URL ?? 'https://token-plan-sgp.xiaomimimo.com/v1'
const API_KEY = process.env.MIMO_API_KEY ?? ''
const MODEL_HINT = process.env.MIMO_MODEL ?? ''

let failures = 0
const ok = (cond, label) => {
  if (cond) { console.log(`PASS  ${label}`) } else { console.log(`FAIL  ${label}`); failures += 1 }
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }

// ---------- 测试图：左半纯红 + 右半纯蓝（描述必须同时命中两个颜色） ----------
const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
const makeTestPng = (w = 320, h = 180) => {
  const raw = Buffer.alloc(h * (1 + w * 3))
  let o = 0
  for (let y = 0; y < h; y++) {
    raw[o++] = 0 // filter: none
    for (let x = 0; x < w; x++) {
      const red = x < w / 2
      raw[o++] = red ? 228 : 40
      raw[o++] = red ? 62 : 90
      raw[o++] = red ? 40 : 220
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// ---------- 静态服务 dist ----------
const staticApp = http.createServer((req, res) => {
  const url = (req.url ?? '/').split('?')[0]
  const rel = url === '/' ? '/index.html' : url
  const file = resolve(distDir, '.' + rel)
  if (!file.startsWith(distDir) || !existsSync(file)) {
    res.writeHead(404)
    return res.end('not found')
  }
  res.writeHead(200, { 'content-type': MIME['.' + resolve(file).split('.').pop()] ?? 'application/octet-stream' })
  res.end(readFileSyncSafe(file))
})
const readFileSyncSafe = (p) => require('node:fs').readFileSync(p)

const main = async () => {
  await new Promise((r) => staticApp.listen(APP_PORT, '127.0.0.1', r))

  // 真实端点 /models（可选 —— 失败时用空模型列表，仍可验 UI 契约）
  let models = []
  if (API_KEY) {
    try {
      const res = await fetch(`${BASE_URL}/models`, { headers: { authorization: `Bearer ${API_KEY}` } })
      const json = await res.json()
      models = (json.data ?? []).map((m) => ({
        id: String(m.id),
        name: String(m.id),
        ownedBy: (m.owned_by ?? null),
        ready: true,
        contextLength: null,
        maxOutputTokens: null,
        inputModalities: [],
        outputModalities: [],
      }))
    } catch (error) {
      console.log(`WARN  /models discovery failed (${String(error).slice(0, 80)}) — seeding empty list`)
    }
  }
  const chatModels = models.filter((m) => !/embed|whisper|tts|asr|rerank/i.test(m.id))
  const defaultModel = MODEL_HINT || chatModels.find((m) => /flash/i.test(m.id))?.id || chatModels[0]?.id || null
  const providerId = 'mimo-live-v1223'
  const provider = {
    id: providerId,
    name: 'MiMo Token Plan',
    baseUrl: BASE_URL,
    kind: 'openai',
    builtIn: false,
    apiKey: API_KEY || null,
    createdAt: Date.now(),
    models: chatModels,
    modelsFetchedAt: chatModels.length ? Date.now() : null,
    defaultModel,
  }

  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })
  await context.addInitScript(([prov]) => {
    localStorage.setItem('chat-demo:providers', JSON.stringify([prov]))
    // 注意：active-provider 存的是裸 id 字符串（store 直接 getItem 比较，不走 JSON.parse）
    localStorage.setItem('chat-demo:active-provider', prov.id)
    localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  }, [provider])
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(String(e)))

  await page.goto(APP, { waitUntil: 'networkidle' })
  await page.waitForTimeout(700)

  const pill = page.getByRole('button', { name: 'Chat mode' })
  ok(await pill.count() === 1, 'A: sidebar mode pill rendered (aria-label "Chat mode")')
  const pillText = (await pill.textContent()) ?? ''
  ok(pillText.includes('Gemo') && pillText.includes('Chat'), `A: pill reads "Gemo Chat" (${pillText.trim()})`)
  const pillBox = await pill.boundingBox()

  // ---- A: 下拉 = 参考图同构 + 精确定位 + 无模糊 ----
  await pill.click()
  await page.waitForTimeout(320)
  const sheet = page.locator('[role="menu"][aria-label="Chat mode"]')
  ok(await sheet.count() === 1, 'A: dropdown opens from the pill')
  const sheetBox = await sheet.boundingBox()
  if (pillBox && sheetBox) {
    ok(Math.abs(sheetBox.x - pillBox.x) <= 6, `A: dropdown left-aligned to the pill (Δ=${Math.abs(sheetBox.x - pillBox.x).toFixed(1)}px)`)
    const gap = sheetBox.y - (pillBox.y + pillBox.height)
    ok(gap >= 0 && gap <= 14, `A: dropdown opens just below the pill (gap=${gap.toFixed(1)}px)`)
    ok(sheetBox.y + sheetBox.height <= 900 - 8, 'A: dropdown stays inside the viewport')
  } else {
    ok(false, 'A: dropdown + pill boxes measurable')
  }
  const chatOpt = sheet.getByRole('option', { name: 'Chat', exact: false }).first()
  const workOpt = sheet.getByRole('option', { name: 'Work', exact: false }).first()
  ok(await chatOpt.count() === 1 && await workOpt.count() === 1, 'A: two mode rows (Chat / Work)')
  const sheetText = (await sheet.textContent()) ?? ''
  ok(sheetText.includes('For everyday conversation') && sheetText.includes('For getting work done'), 'A: reference wording descriptions present')
  ok(sheetText.includes('Plugins') && sheetText.includes('My Gemo'), 'A: destination icon rows present (Plugins / My Gemo)')
  const activeRow = sheet.locator('[role="option"][aria-selected="true"]')
  ok(await activeRow.count() === 1 && ((await activeRow.textContent()) ?? '').includes('Chat'), 'A: active mode row is marked (aria-selected)')
  ok(await activeRow.locator('svg').count() >= 1, 'A: draw-in checkmark rendered on the active row')
  const sheetStyle = await sheet.evaluate((el) => {
    const s = getComputedStyle(el)
    return { backdrop: s.backdropFilter || s.webkitBackdropFilter, bg: s.backgroundColor }
  })
  ok(sheetStyle.backdrop === 'none' || sheetStyle.backdrop === '', `A: dropdown is blur-free (backdrop-filter=${sheetStyle.backdrop || 'none'})`)
  ok(!/rgba\([^)]*,\s*0(\.\d+)?\)/.test(sheetStyle.bg), `A: dropdown surface is opaque (${sheetStyle.bg})`)
  await page.screenshot({ path: `${OUT}/mode-open.png` })

  // ---- B: 切到 Work（胶囊变色 + composer 强调边框 + 刷新持久） ----
  await workOpt.click()
  await page.waitForTimeout(360)
  const workText = (await pill.textContent()) ?? ''
  ok(workText.includes('Work'), `B: pill switches to "Gemo Work" (${workText.trim()})`)
  ok(await page.locator('[class*="agentMode"]').count() >= 1, 'B: composer carries the Work accent border (.agentMode)')
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(600)
  const reloadedText = (await page.getByRole('button', { name: 'Chat mode' }).textContent()) ?? ''
  ok(reloadedText.includes('Work'), `B: mode survives reload (${reloadedText.trim()})`)

  // 切回 Chat（键盘路径：打开 → ArrowDown → Enter）
  await page.getByRole('button', { name: 'Chat mode' }).click()
  await page.waitForTimeout(280)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  const backText = (await page.getByRole('button', { name: 'Chat mode' }).textContent()) ?? ''
  ok(backText.includes('Chat'), `B: keyboard commit switches back to Chat (${backText.trim()})`)

  // ---- C: + Popover 精确锚定 ----
  const plusButton = page.locator('button[aria-label="Tools & upload"]')
  ok(await plusButton.count() === 1, 'C: + button present in the composer function row')
  const plusBox = await plusButton.boundingBox()
  await plusButton.click()
  await page.waitForTimeout(340)
  const palette = page.locator('[role="listbox"][aria-label="Tools & upload"]')
  ok(await palette.count() === 1, 'C: + Tools Popover opens')
  const paletteBox = await palette.boundingBox()
  if (plusBox && paletteBox) {
    const dx = Math.abs(paletteBox.x - plusBox.x)
    const gap = plusBox.y - (paletteBox.y + paletteBox.height)
    ok(dx <= 10, `C: popover left-aligned to the + button (Δ=${dx.toFixed(1)}px)`)
    ok(gap >= 0 && gap <= 16, `C: popover floats just above the + button (gap=${gap.toFixed(1)}px)`)
  } else {
    ok(false, 'C: popover + button boxes measurable')
  }
  const paletteStyle = await palette.evaluate((el) => {
    const s = getComputedStyle(el)
    return { backdrop: s.backdropFilter || s.webkitBackdropFilter, bg: s.backgroundColor }
  })
  ok(paletteStyle.backdrop === 'none' || paletteStyle.backdrop === '', `C: popover is blur-free (backdrop-filter=${paletteStyle.backdrop || 'none'})`)
  ok(!/rgba\([^)]*,\s*0(\.\d+)?\)/.test(paletteStyle.bg), `C: popover surface is opaque (${paletteStyle.bg})`)
  await page.screenshot({ path: `${OUT}/plus-open.png` })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(260)

  // ---- D: 模型菜单无 Eye 徽章 ----
  const modelTrigger = page.locator('button[aria-haspopup="menu"]').filter({ hasText: /mimo|flash|pro/i }).first()
  ok(await modelTrigger.count() >= 1, 'D: model selector trigger found (seeded MiMo provider)')
  await modelTrigger.click()
  await page.waitForTimeout(420)
  const eyeCount = await page.locator('svg.lucide-eye, [aria-label="Accepts images"]').count()
  ok(eyeCount === 0, 'D: zero Eye badges in the model menu')
  const menuText = (await page.locator('[data-radix-popper-content-wrapper]').last().textContent().catch(() => '')) ?? ''
  ok(!menuText.includes('Accepts images'), 'D: "Accepts images" copy absent')
  await page.screenshot({ path: `${OUT}/model-menu.png` })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(240)

  // ---- E: 图片理解回归（真实端点） ----
  if (API_KEY && defaultModel) {
    const png = makeTestPng()
    const imgPath = `${OUT}/vision-test.png`
    writeFileSync(imgPath, png)
    await page.locator('input[type="file"]').first().setInputFiles([{ name: 'gemo-vision-test.png', mimeType: 'image/png', buffer: png }])
    await page.waitForTimeout(900)
    const textarea = page.getByPlaceholder('Ask anything')
    await textarea.fill('Describe this image in one short sentence.')
    const send = page.locator('button[aria-label="Send"]')
    for (let i = 0; i < 20 && (await send.getAttribute('aria-disabled')) === 'true'; i++) {
      await page.waitForTimeout(300)
    }
    await send.click({ timeout: 15000 })
    let reply = ''
    for (let i = 0; i < 150; i++) {
      await page.waitForTimeout(1000)
      const bubbles = page.locator('[class*="assistant"], [class*="markdown"]')
      const texts = await bubbles.allTextContents()
      reply = texts.map((t) => t.trim()).filter((t) => t.length > 40).pop() ?? ''
      if (reply.length > 40 && !/Generating response|Generating/i.test(reply)) break
    }
    ok(reply.length > 40, `E: live reply received (${reply.length} chars)`)
    const refusal = /不支持|无法查看|cannot see|can't view|don't support|does not support/i.test(reply)
    ok(!refusal, 'E: no false "cannot see images" refusal')
    ok(/red|blue|红|蓝/i.test(reply), `E: reply references the image colors — "${reply.slice(0, 140).replace(/\s+/g, ' ')}…"`)
    await page.screenshot({ path: `${OUT}/vision-reply.png` })
  } else {
    console.log('SKIP  E: no MIMO_API_KEY provided — live vision regression not run')
  }

  ok(pageErrors.length === 0, `F: zero page errors${pageErrors.length ? ` (${pageErrors[0].slice(0, 120)})` : ''}`)

  await browser.close()
  staticApp.close()
  console.log(failures === 0 ? '\nVERIFY v1.22.3: ALL GREEN' : `\nVERIFY v1.22.3: ${failures} FAIL`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('VERIFY crashed:', error)
  process.exit(1)
})
