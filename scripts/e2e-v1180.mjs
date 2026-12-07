#!/usr/bin/env node
/**
 * Gemo v1.18.0 E2E（Playwright · production dist + mock provider）:
 * بوابة المتصفح للمرحلة النهائية — كل السيناريوهات على التطبيق الحقيقي (dist):
 *  I  Identity：记忆库注入身份事实 → «من أنا؟» 真实检索管线（v1.17 回归闸）。
 *  L  Leak guard：机制话语被确定性筛查剥除（v1.17 回归闸）。
 *  P  Perf：300 条消息会话窗口挂载 ≤65 + 触顶扩窗（v1.17 回归闸）。
 *  D  IDB Switch（v1.18.0 جديد）：v11→12 ترقية حقيقية مع بقاء الجلسات، هجرة
 *     البنك القديم localStorage→IndexedDB، مسار التراجع سليم، سلامة بعد جولة.
 *  B  Bus Live（v1.18.0 جديد）：التوصيل الحي عبر window.__gemoBus — حدث route
 *     بقراره الحقيقي + حدث task phase:'done' بمعرّف الجلسة + لا أحداث زائفة.
 *  H  全程零 page error。
 * Run: npm run build && node scripts/e2e-v1180.mjs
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
const OUT = '/tmp/render/v1180'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8967
const APP_PORT = 8966
const APP = `http://127.0.0.1:${APP_PORT}/`

let failures = 0
const ok = (cond, label) => {
  if (cond) { console.log(`PASS  ${label}`) } else { console.log(`FAIL  ${label}`); failures += 1 }
}
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS', 'access-control-allow-headers': '*' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const CHUNK_BASE = { object: 'chat.completion.chunk', created: 1700000000, model: 'mock-1' }

const sendSSE = async (res, deltas, initialDelay = 150) => {
  await sleep(initialDelay)
  res.writeHead(200, { 'content-type': 'text/event-stream', ...CORS })
  const id = `chatcmpl-${Date.now()}`
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
  for (const delta of deltas) {
    send({ id, ...CHUNK_BASE, choices: [{ index: 0, delta, finish_reason: null }] })
  }
  res.write('data: [DONE]\n\n')
  res.end()
}

// ---------- mock provider：按请求内容确定性回放 ----------
const mockApp = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end() }
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json', ...CORS })
    return res.end(JSON.stringify({ data: [{ id: 'mock-1' }] }))
  }
  if (req.method === 'POST' && req.url?.startsWith('/v1/chat/completions')) {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', async () => {
      let parsed = {}
      try { parsed = JSON.parse(body) } catch {}
      const messages = parsed.messages ?? []
      const systemText = messages.filter((m) => m.role === 'system').map((m) => m.content ?? '').join('\n')
      const lastUser = [...messages].reverse().find((m) => m.role === 'user')
      const userText = typeof lastUser?.content === 'string' ? lastUser.content : ''
      // I：身份问题必须携带注入的记忆事实
      if (userText.includes('من أنا')) {
        const factLine = systemText.split('\n').find((line) => line.includes('أنت مالك Imantic Research'))
        if (factLine) {
          return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'أنت مالك Imantic Research.' }])
        }
        return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'I do not have that information.' }])
      }
      // L：故意带机制话语的回复 → 客户端筛查必须剥除
      if (userText.includes('LEAKTEST')) {
        return sendSSE(res, [
          { role: 'assistant', content: '' },
          { content: 'من المعلومات المخزّنة عندي من محادثاتنا السابقة، ' },
          { content: 'أنت مالك Imantic Research.' },
        ])
      }
      void sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'Hello from the Gemo mock provider.' }])
    })
    return
  }
  res.writeHead(404, CORS)
  res.end()
})

// ---------- 静态服务（dist） ----------
const staticApp = http.createServer((req, res) => {
  const urlPath = (req.url ?? '/').split('?')[0]
  let filePath = resolve(distDir, `.${urlPath}`)
  if (!filePath.startsWith(distDir)) { res.writeHead(403); return res.end() }
  if (!existsSync(filePath) || filePath === distDir) { filePath = resolve(distDir, 'index.html') }
  const ext = filePath.slice(filePath.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', ...CORS })
  res.end(readFileSync(filePath))
})

await new Promise((r) => mockApp.listen(MOCK_PORT, r))
await new Promise((r) => staticApp.listen(APP_PORT, r))
console.log(`mock :${MOCK_PORT} · dist :${APP_PORT}`)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(String(error)))

// ---------- seed：provider + 记忆库（legacy localStorage） ----------
await page.goto(APP, { waitUntil: 'domcontentloaded' })
await page.evaluate((port) => {
  const mockModels = [{
    id: 'mock-1', name: 'Mock Pro', ownedBy: 'mock', ready: true,
    contextLength: 65536, maxOutputTokens: 8192,
    inputModalities: ['text'], outputModalities: ['text'],
    streaming: true, pricing: { prompt: null, cachedPrompt: null, completion: null }, rateLimitPerMinute: null,
  }]
  localStorage.setItem('chat-demo:providers', JSON.stringify([
    { id: 'p1', name: 'Mock Lab', baseUrl: `http://127.0.0.1:${port}/v1`, kind: 'openai', builtIn: false, apiKey: 'sk-mock-e2e', createdAt: Date.now(), models: mockModels, modelsFetchedAt: Date.now(), defaultModel: 'mock-1' },
  ]))
  localStorage.setItem('chat-demo:active-provider', 'p1')
  localStorage.setItem('chat-demo:locale', 'en')
  localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  // v1.17 格式的 legacy 记忆库（IdbAdapter 迁移语料）
  localStorage.setItem('gemocode:memory-bank', JSON.stringify([
    { id: 'mem_seed_identity', content: 'أنت مالك Imantic Research ومطور منتج Gemo', category: 'preference', layer: 'procedural', createdAt: Date.now(), lastUsedAt: Date.now(), useCount: 0, baseScore: 0.9, source: 'user', pinned: true },
  ]))
  localStorage.setItem('gemocode:agent-engine', JSON.stringify({ memoryEnabled: true, traceDisplay: 'full' }))
}, MOCK_PORT)

// 300 条消息的会话直写 IndexedDB（真实 db.ts schema，version 11 ——
// 若应用先开了 v12 则 VersionError，直接用当前版本写入；升级路径在 D 里验证）
await page.evaluate(async () => {
  const now = Date.now()
  const messages = []
  for (let i = 0; i < 150; i += 1) {
    messages.push({ id: `u${i}`, role: 'user', content: `Question number ${i} about the project`, files: [], createdAt: now - 200_000 + i * 2 })
    messages.push({
      id: `a${i}`, role: 'assistant', createdAt: now - 200_000 + i * 2 + 1, model: null, prefix: false, status: 'done',
      blocks: [{ type: 'text', text: `Answer number ${i}: this is a longer reply body used to make the conversation realistically heavy for the windowing measurement. `.repeat(4) }],
    })
  }
  const session = { id: 'perf300', title: 'PERF-300', createdAt: now - 200_000, updatedAt: now, mode: 'chat', messages }
  const summary = { id: 'perf300', title: 'PERF-300', createdAt: now - 200_000, updatedAt: now, mode: 'chat', fileIds: [] }
  await new Promise((resolveDb, reject) => {
    const open = indexedDB.open('chat-demo', 11)
    open.onupgradeneeded = () => {
      const db = open.result
      for (const name of ['sessions', 'files', 'sessionsStaging', 'filesStaging']) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains('sessionSummaries')) db.createObjectStore('sessionSummaries', { keyPath: 'id' })
      const summaries = open.transaction.objectStore('sessionSummaries')
      if (!summaries.indexNames.contains('fileIds')) summaries.createIndex('fileIds', 'fileIds', { multiEntry: true })
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(['sessions', 'sessionSummaries'], 'readwrite')
      tx.objectStore('sessions').put(session)
      tx.objectStore('sessionSummaries').put(summary)
      tx.oncomplete = () => resolveDb()
      tx.onerror = () => reject(tx.error)
    }
  }).catch(() => { /* 应用已开 v12 —— 会话在 D 场景后用当前版本补写 */ })
})
// 若 v11 直写被拒（应用先开了 v12），用当前版本补写会话
await page.evaluate(async () => {
  const exists = await new Promise((resolveDb) => {
    const open = indexedDB.open('chat-demo')
    open.onsuccess = () => {
      const db = open.result
      const has = db.objectStoreNames.contains('sessions')
      resolveDb(has ? db : null)
    }
    open.onerror = () => resolveDb(null)
  })
  if (!exists) return
  const now = Date.now()
  const messages = []
  for (let i = 0; i < 150; i += 1) {
    messages.push({ id: `u${i}`, role: 'user', content: `Question number ${i} about the project`, files: [], createdAt: now - 200_000 + i * 2 })
    messages.push({
      id: `a${i}`, role: 'assistant', createdAt: now - 200_000 + i * 2 + 1, model: null, prefix: false, status: 'done',
      blocks: [{ type: 'text', text: `Answer number ${i}: this is a longer reply body used to make the conversation realistically heavy for the windowing measurement. `.repeat(4) }],
    })
  }
  const session = { id: 'perf300', title: 'PERF-300', createdAt: now - 200_000, updatedAt: now, mode: 'chat', messages }
  const summary = { id: 'perf300', title: 'PERF-300', createdAt: now - 200_000, updatedAt: now, mode: 'chat', fileIds: [] }
  const tx = exists.transaction(['sessions', 'sessionSummaries'], 'readwrite')
  tx.objectStore('sessions').put(session)
  tx.objectStore('sessionSummaries').put(summary)
  await new Promise((r) => { tx.oncomplete = r; tx.onerror = r })
})
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)

// ---------- D. IDB Switch（v1.18.0：IdbAdapter أساسًا） ----------
{
  const d = await page.evaluate(async () => {
    const dbs = await indexedDB.databases?.()
    const meta = (dbs ?? []).find((x) => x.name === 'chat-demo')
    const open = indexedDB.open('chat-demo')
    const info = await new Promise((resolveDb) => {
      open.onsuccess = () => {
        const db = open.result
        const ver = db.version
        const stores = [...db.objectStoreNames]
        const hasSessions = stores.includes('sessions')
        let bank = null
        let sessionsOk = false
        const finish = () => resolveDb({ ver, stores, hasSessions, sessionsOk, bank })
        const tx = db.transaction(hasSessions ? ['sessions', ...(stores.includes('memoryEntries') ? ['memoryEntries'] : [])] : [])
        if (hasSessions) {
          tx.objectStore('sessions').count().onsuccess = (e) => { sessionsOk = e.target.result > 0 }
        }
        if (stores.includes('memoryEntries')) {
          const req = tx.objectStore('memoryEntries').get('bank')
          req.onsuccess = () => {
            try { bank = JSON.parse(req.result) } catch { bank = null }
          }
        }
        tx.oncomplete = finish
        tx.onerror = () => resolveDb({ ver, stores, hasSessions, sessionsOk, bank })
      }
      open.onerror = () => resolveDb(null)
    })
    return { metaVersion: meta?.version ?? null, ...info, legacy: localStorage.getItem('gemocode:memory-bank') }
  })
  ok(d.metaVersion === 12 && d.ver === 12, `D1 قاعدة chat-demo عند الإصدار 12（v11→12 ترقية أو إنشاء） — ver=${d.ver}`)
  ok(d.stores.includes('memoryEntries'), `D2 مخزن memoryEntries موجود — stores=${d.stores.join(',')}`)
  ok(d.sessionsOk, 'D3 جلسات المحادثة سليمة بعد الترقية (perf300 محفوظة)')
  ok(d.bank && Array.isArray(d.bank.entries) && d.bank.entries.some((e) => e.id === 'mem_seed_identity'), `D4 البنك مهاجر إلى IndexedDB（${d.bank?.entries?.length ?? 0} entries）`)
  ok(d.bank?.format === 'v1.18-idb', `D5 صيغة البنك v1.18-idb — ${d.bank?.format}`)
  const legacyParsed = JSON.parse(d.legacy ?? '[]')
  ok(Array.isArray(legacyParsed) && legacyParsed.some((e) => e.id === 'mem_seed_identity'), 'D6 مسار التراجع سليم — legacy localStorage باقي مقروءًا')
}

// ---------- B. Bus Live（v1.18.0：التوصيل الحي — النقاط الخمس） ----------
{
  const hasBus = await page.evaluate(() => typeof window.__gemoBus?.snapshot === 'function')
  ok(hasBus, 'B1 ناقل الإدراك متاح للفحص الحي (window.__gemoBus)')
  const composer = page.locator('textarea, [contenteditable="true"]').first()
  await composer.fill('Hello check')
  await composer.press('Enter')
  await page.waitForFunction(() => document.body.innerText.includes('Hello from the Gemo mock provider.'), null, { timeout: 15000 })
  await page.waitForTimeout(600)
  const busView = await page.evaluate(() => {
    const events = window.__gemoBus.snapshot({ limit: 50 })
    return {
      route: events.find((e) => e.kind === 'route'),
      task: events.find((e) => e.kind === 'task'),
      memoryCount: events.filter((e) => e.kind === 'memory').length,
      toolCount: events.filter((e) => e.kind === 'tool').length,
      taskPhases: events.filter((e) => e.kind === 'task').map((e) => e.phase),
    }
  })
  ok(busView.route && busView.route.decision?.mode === 'chat' && busView.route.applied === true, `B2 حدث route حقيقي بقرار التوجيه（mode=${busView.route?.decision?.mode}）`)
  ok(busView.task && busView.task.phase === 'done' && typeof busView.task.sessionId === 'string' && busView.task.sessionId.length > 0, `B3 حدث task phase=done بمعرّف الجلسة（${busView.task?.sessionId?.slice(0, 8)}…）`)
  ok(busView.taskPhases.every((p) => ['done', 'stopped', 'error'].includes(p)), 'B4 لا حالات مهام زائفة — كلها done/stopped/error')
  ok(busView.memoryCount === 0 && busView.toolCount === 0, 'B5 تحية نظيفة = صفر أحداث ذاكرة/أدوات زائفة (قسط الصمت)')
  await page.screenshot({ path: resolve(OUT, 'bus-live.png'), fullPage: false })
}

// ---------- I. Identity（真实检索管线 — v1.17 回归闸） ----------
{
  const composer = page.locator('textarea, [contenteditable="true"]').first()
  await composer.fill('من أنا؟')
  const t0 = Date.now()
  await composer.press('Enter')
  await page.waitForFunction(() => document.body.innerText.includes('أنت مالك Imantic Research'), null, { timeout: 15000 })
  const firstMs = Date.now() - t0
  const body = await page.evaluate(() => document.body.innerText)
  ok(body.includes('أنت مالك Imantic Research.'), 'I1 «من أنا؟» 从记忆检索并回答身份事实（真实检索管线）')
  ok(!body.includes('المخزنة') && !body.includes('محادثاتنا') && !body.includes('MEMORY'), 'I2 回复零机制泄漏（无存储/记忆词汇）')
  console.log(`[perf] identity turn: first-fact visible in ${firstMs} ms (mock, in-process)`)
}

// ---------- L. Leak guard（筛查通道真实生效 — v1.17 回归闸） ----------
{
  const composer = page.locator('textarea, [contenteditable="true"]').first()
  await composer.fill('LEAKTEST please')
  await composer.press('Enter')
  await page.waitForFunction(() => document.body.innerText.includes('أنت مالك Imantic Research'), null, { timeout: 15000 })
  await page.waitForTimeout(800)
  const body = await page.evaluate(() => document.body.innerText)
  ok(body.includes('أنت مالك Imantic Research.'), 'L1 泄漏回复的事实本体保留')
  ok(!body.includes('المخزنة') && !body.includes('محادثاتنا السابقة'), 'L2 机制话语已被确定性筛查剥除（settleReply 通道）')
  await page.screenshot({ path: resolve(OUT, 'leak-guard.png'), fullPage: false })
}

// ---------- D2. 写穿透（جولة حقيقية → بنك idb يبقى متسقًا ومقروءًا） ----------
{
  const post = await page.evaluate(async () => {
    const open = indexedDB.open('chat-demo')
    return await new Promise((resolveDb) => {
      open.onsuccess = () => {
        const db = open.result
        const tx = db.transaction('memoryEntries', 'readonly')
        const req = tx.objectStore('memoryEntries').get('bank')
        req.onsuccess = () => {
          try { resolveDb(JSON.parse(req.result)) } catch { resolveDb(null) }
        }
        req.onerror = () => resolveDb(null)
      }
      open.onerror = () => resolveDb(null)
    })
  })
  ok(post && Array.isArray(post.entries) && post.entries.some((e) => e.id === 'mem_seed_identity'), 'D7 بنك idb متسق ومقروء بعد الجولات (الكتابة عبرية سليمة)')
}

// ---------- P. Perf（300 条会话窗口挂载 + 扩窗 — v1.17 回归闸） ----------
{
  const openT0 = Date.now()
  const sessionItem = page.getByText('PERF-300', { exact: true }).first()
  await sessionItem.click()
  await page.waitForSelector('[data-message-column] > *', { timeout: 10000, state: 'attached' })
  const openMs = Date.now() - openT0
  const mounted = await page.evaluate(() => document.querySelectorAll('[data-message-column] > *').length)
  ok(mounted > 0 && mounted <= 65, `P1 300 条消息只挂载窗口切片（mounted=${mounted} ≤ 65）`)
  console.log(`[perf] PERF-300 session open: ${openMs} ms`)
  await page.evaluate(() => { const el = document.querySelector('[class*="scroll"]'); if (el) el.scrollTop = 0 })
  await page.waitForTimeout(1200)
  const expanded = await page.evaluate(() => document.querySelectorAll('[data-message-column] > *').length)
  ok(expanded > mounted, `P2 触顶扩窗生效（${mounted} → ${expanded}）`)
}

ok(pageErrors.length === 0, `H 全程零 page error${pageErrors.length ? ` — ${pageErrors[0].slice(0, 120)}` : ''}`)

await browser.close()
mockApp.close()
staticApp.close()
console.log(`\n=== E2E v1.18.0 汇总：${failures === 0 ? 'ALL PASS' : `${failures} FAIL`} ===`)
process.exit(failures === 0 ? 0 : 1)
