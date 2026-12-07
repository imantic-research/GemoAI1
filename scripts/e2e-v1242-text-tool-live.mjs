#!/usr/bin/env node
/**
 * Gemo v1.24.2 E2E — LIVE MiMo provider. يطابق سيناريو لقطة الشاشة الإنتاجية:
 * النموذج (mimo-v2.6-flash) كتب استدعاء أداته نصًا خامًا داخل الردّ
 * (<tool_call><function=list_directory>...) فعرضه التطبيق حرفيًا ولا يُنفَّذ شيء.
 *
 * يثبت بالأدلة (مزوّد حي بلا محاكاة):
 *   E0  الإقلاع بلا أخطاء صفحة.
 *   E-A وضع Chat: طلب صفحة قطة (نفس طلب الصورة) — الردّ الظاهر خالٍ تمامًا من
 *       العلامات الخام (<tool_call> / <function= / <parameter=) — إن أصدرها
 *       النموذج فسيُحلَّل وينظَّف وينفَّذ (v1.24.2)؛ وإن لم يصدرها فالردّ طبيعي.
 *   E-B وضع Work: نفس الطلب في جلسة جديدة — دليل تنفيذ حقيقي (بطاقات أدوات /
 *       ملف مُسلَّم باسمه) ولا علامات خام في المحادثة كلها.
 *
 * Run: npm run build && node scripts/e2e-v1242-text-tool-live.mjs
 * Requires network access to https://token-plan-sgp.xiaomimimo.com
 */
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v1242-live'
mkdirSync(OUT, { recursive: true })

const APP_PORT = 8993
const APP = `http://127.0.0.1:${APP_PORT}/`
const MIMO_BASE = 'https://token-plan-sgp.xiaomimimo.com/v1'
const MIMO_KEY = 'tp-sj8lku75s0zjurem7e669ral1ept25mltvsicebp4e79r7iu'
const MIMO_MODEL = 'mimo-v2.6-flash'

let failures = 0
const ok = (label, cond, detail = '') => {
  if (cond) {
    console.log(`PASS  ${label}${detail ? ` — ${detail}` : ''}`)
  } else {
    console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
    failures += 1
  }
}
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', APP)
  let filePath = resolve(distDir, decodeURIComponent(url.pathname).replace(/^\//, ''))
  if (!existsSync(filePath) || filePath === distDir) {
    filePath = resolve(distDir, 'index.html')
  }
  const ext = filePath.slice(filePath.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' })
  res.end(readFileSync(filePath))
})
await new Promise((r) => server.listen(APP_PORT, r))

const browser = await chromium.launch({ args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
// v1.24.2: أخطاء الإطار الرئيسي فقط — معاينة الأعمال (iframe مُحصَّن allow-scripts
// بلا allow-same-origin) تُلمس localStorage من كود المعاينة نفسه فيرمي SecurityError
// متوقعًا داخل الإطار المُحصَّن؛ سلوك حماية سليم من المتصفح لا علاقة له بالتطبيق الرئيسي.
const mainFrameErrors = []
await page.addInitScript(() => {
  try {
    if (window.top === window) {
      window.__mainErrors = []
      window.addEventListener('error', (e) => window.__mainErrors.push(String(e.error ?? e.message)))
      window.addEventListener('unhandledrejection', (e) => window.__mainErrors.push(`rejection: ${String(e.reason)}`))
    }
  } catch {
    /* إطار مُحصَّن — ليس الإطار الرئيسي */
  }
})
const readMainErrors = () => page.evaluate(() => window.__mainErrors ?? []).catch(() => [])
/** صفر أخطاء في الإطار الرئيسي (ضجيج المعاينة المُحصَّنة مستثنى بشكل صريح) */
const assertNoMainErrors = async (label) => {
  const captured = await readMainErrors()
  const all = [...mainFrameErrors, ...captured.filter((e) => !/sandboxed/i.test(e))]
  ok(label, all.length === 0, all.slice(0, 2).join(' | '))
}
page.on('pageerror', (err) => {
  if (!/localStorage.*sandboxed|sandboxed.*localStorage/i.test(String(err))) {
    mainFrameErrors.push(String(err))
  }
})

await page.addInitScript(([providers, activeId]) => {
  localStorage.setItem('chat-demo:providers', providers)
  localStorage.setItem('chat-demo:active-provider', activeId)
}, [
  JSON.stringify([
    {
      id: 'mimo-live-e2e',
      name: 'MiMo Live E2E',
      baseUrl: MIMO_BASE,
      kind: 'openai',
      builtIn: false,
      apiKey: MIMO_KEY,
      createdAt: Date.now(),
      modelsFetchedAt: Date.now(),
      defaultModel: MIMO_MODEL,
      models: [
        {
          id: MIMO_MODEL, name: MIMO_MODEL, ownedBy: 'xiaomi', ready: true,
          contextLength: 262144, maxOutputTokens: 32768,
          inputModalities: [], outputModalities: [],
          streaming: true, pricing: { input: 0, output: 0, currency: 'USD' }, rateLimitPerMinute: null,
        },
      ],
    },
  ]),
  'mimo-live-e2e',
])

await page.goto(APP, { waitUntil: 'networkidle' })
await sleep(1200)

const welcome = page.locator('div[role="dialog"][aria-label="Welcome to Gemo"]')
if (await welcome.isVisible().catch(() => false)) {
  const start = welcome.locator('button.primary, button:has-text("Get started")').first()
  if (await start.isVisible().catch(() => false)) {
    await start.click()
  } else {
    await page.keyboard.press('Escape')
  }
  await sleep(400)
}
ok('E0: Welcome overlay dismissed', !(await welcome.isVisible().catch(() => false)))
await assertNoMainErrors('E0: app boots with zero page errors')

const RAW_MARKUP = /<tool_call>|<tool_call\s|<\/tool_call>|<function=|<parameter=|<\/function>|<\/parameter>/

const threadText = () =>
  page.evaluate(() => {
    const main = document.querySelector('main') ?? document.body
    return main.textContent ?? ''
  })

const bodyStreaming = () => page.evaluate(() => document.body.textContent?.includes('■') ?? false)

const send = async (text) => {
  const textarea = page.locator('textarea[data-chat-input]').first()
  for (let i = 0; i < 20 && !(await textarea.isVisible().catch(() => false)); i += 1) {
    await sleep(300)
  }
  await textarea.click()
  await textarea.fill(text)
  await textarea.press('Enter')
}

/** انتظار استقرار الردّ (بلا مؤشر بث) ثم ثبات النص */
const settleReply = async (maxMs, minStableMs = 6000) => {
  let lastText = ''
  let stableSince = 0
  const started = Date.now()
  while (Date.now() - started < maxMs) {
    await sleep(2500)
    const streaming = await bodyStreaming()
    const text = await threadText()
    if (!streaming && text === lastText) {
      if (!stableSince) stableSince = Date.now()
      if (Date.now() - stableSince >= minStableMs && text.trim().length > 0) {
        return text
      }
    } else {
      stableSince = 0
      lastText = text
    }
  }
  return lastText
}

// ---------- E-A: وضع Chat (الافتراضي) — طلب صفحة القطة كما في الصورة ----------
await send('اصنع لي صفحة قطة لطيفة بلغة HTML — ملف واحد كامل وجميل.')
const chatText = await settleReply(180_000)
const chatRawMarkup = RAW_MARKUP.test(chatText)
ok('E-A Chat: zero raw tool-call markup visible (screenshot bug covered)', !chatRawMarkup, chatRawMarkup ? chatText.match(RAW_MARKUP)?.join(',') || 'markup found' : '')
ok('E-A Chat: reply is substantive (non-empty)', chatText.trim().length > 40, `len=${chatText.trim().length}`)
await assertNoMainErrors('E-A Chat: zero page errors after reply')
await page.screenshot({ path: resolve(OUT, 'chat-cat-reply.png'), fullPage: true })
writeFileSync(resolve(OUT, 'chat-reply.txt'), chatText)

// ---------- E-B: وضع Work — جلسة جديدة أولًا (الجلسة الجديدة تعيد الوضع إلى
// Chat افتراضيًا، فالترتيب صحيح: جلسة جديدة ← ثم تبديل وضع هذه الجلسة) ----------
const newChat = page.locator('button:has-text("New chat")').first()
if (await newChat.isVisible().catch(() => false)) {
  await newChat.click()
  await sleep(800)
}
await page.locator('button[aria-haspopup="menu"][aria-label*="mode" i]').first().click()
await sleep(700)
// الصفوف role="option" داخل listbox (SiderModeMenu) — الاسم يحوي Work
await page.getByRole('option', { name: /Work/ }).first().click()
await sleep(800)
const pillAfterSwitch = page.locator('button[aria-haspopup="menu"][aria-label*="mode" i]').first()
let pillText = ''
for (let i = 0; i < 10; i += 1) {
  pillText = (await pillAfterSwitch.textContent().catch(() => '')) ?? ''
  if (/work/i.test(pillText)) break
  await sleep(500)
}
ok('E-B Work: mode switched (pill shows Work)', /work/i.test(pillText), pillText.trim().slice(0, 40))

await send('اصنع لي صفحة قطة لطيفة بلغة HTML — ملف واحد كامل في المشروع باسم cat.html.')
let workText = ''
let toolEvidence = ''
let retriesUsed = 0
const workStarted = Date.now()
for (let waited = 0; waited < 300_000; waited += 4000) {
  await sleep(4000)
  workText = await threadText()
  const streaming = await bodyStreaming()
  // دليل تسليم حقيقي (ProjectFiles يُعرض فقط لملفات سلّمتها write_file/web_download فعليًا)
  const deliveryButtons = await page
    .locator('button[aria-label="Download file"], button[aria-label="Preview"]')
    .count()
  const hasToolCard = /list_project_files|read_project_file|write_file|run_js|apply_patch/.test(workText)
  if (!streaming && (deliveryButtons > 0 || hasToolCard) && waited > 20_000) {
    toolEvidence = deliveryButtons > 0 ? `delivery card (${deliveryButtons} btn)` : 'tool cards'
    await sleep(15_000) // مهلة إضافية للجولة الأخيرة
    workText = await threadText()
    break
  }
  // المزوّد الحي أحيانًا يعيد ردًا فارغًا — التطبيق يعرض إعادة المحاولة بصدق؛ نضغطها مرة أو مرتين
  if (!streaming && /empty response|without producing/i.test(workText) && retriesUsed < 2) {
    const retry = page.locator('button:has-text("Retry")').first()
    if (await retry.isVisible().catch(() => false)) {
      retriesUsed += 1
      await retry.click()
      await sleep(1500)
    }
  }
  if (!streaming && waited > 150_000) break
}
const workElapsed = Math.round((Date.now() - workStarted) / 1000)
const workRawMarkup = RAW_MARKUP.test(workText)
ok(`E-B Work: real execution evidence (${toolEvidence || 'none detected'}, ${workElapsed}s, retries=${retriesUsed})`, Boolean(toolEvidence), toolEvidence)
ok('E-B Work: zero raw tool-call markup visible (screenshot bug covered)', !workRawMarkup, workRawMarkup ? (workText.match(RAW_MARKUP) ?? []).slice(0, 3).join(' | ') || 'markup found' : '')
await assertNoMainErrors('E-B Work: zero page errors after agent run')
await page.screenshot({ path: resolve(OUT, 'work-cat-run.png'), fullPage: true })
writeFileSync(resolve(OUT, 'work-reply.txt'), workText)

// ---------- wrap ----------
console.log(`\nchat reply (tail): ${chatText.replace(/\s+/g, ' ').slice(-300)}`)
console.log(`work thread (tail): ${workText.replace(/\s+/g, ' ').slice(-300)}`)
console.log(`\n=== v1.24.2 live text-tool E2E: ${failures === 0 ? 'ALL PASS' : failures + ' FAILURES'} ===`)
console.log('artifacts:', OUT)
await browser.close()
server.close()
process.exit(failures === 0 ? 0 : 1)
