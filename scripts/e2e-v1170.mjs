#!/usr/bin/env node
import http from 'node:http'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const OUT = '/tmp/render/v1170'
mkdirSync(OUT, { recursive: true })

const MOCK_PORT = 8957
const APP_PORT = 8956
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
      if (userText.includes('من أنا')) {
        const factLine = systemText.split('\n').find((line) => line.includes('أنت مالك Imantic Research'))
        if (factLine) {
          return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'أنت مالك Imantic Research.' }])
        }
        return sendSSE(res, [{ role: 'assistant', content: '' }, { content: 'I do not have that information.' }])
      }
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
  localStorage.setItem('gemocode:memory-bank', JSON.stringify([
    { id: 'mem_seed_identity', content: 'أنت مالك Imantic Research ومطور منتج Gemo', category: 'preference', layer: 'procedural', createdAt: Date.now(), lastUsedAt: Date.now(), useCount: 0, baseScore: 0.9, source: 'user', pinned: true },
  ]))
  localStorage.setItem('gemocode:agent-engine', JSON.stringify({ memoryEnabled: true, traceDisplay: 'full' }))
}, MOCK_PORT)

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
  const session = { id: 'perf300', title: 'PERF-300', createdAt: now - 200_000, updatedAt: now, mode: 'chat', messages, rootMessageId: null }
  const summary = { id: 'perf300', title: 'PERF-300', createdAt: now - 200_000, updatedAt: now, mode: 'chat', fileIds: [] }
  await new Promise((resolve, reject) => {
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
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(['sessions', 'sessionSummaries'], 'readwrite')
      tx.objectStore('sessions').put(session)
      tx.objectStore('sessionSummaries').put(summary)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    }
    open.onerror = () => reject(open.error)
  })
})
await page.reload({ waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)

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

{
  const openT0 = Date.now()
  const sessionItem = page.getByText('PERF-300', { exact: true }).first()
  await sessionItem.click()
  await page.waitForSelector('[data-message-column] > *', { timeout: 10000 })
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
console.log(`\n=== E2E 汇总：${failures === 0 ? 'ALL PASS' : `${failures} FAIL`} ===`)
process.exit(failures === 0 ? 0 : 1)
