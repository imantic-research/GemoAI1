#!/usr/bin/env node
/**
 * v1.18.2 下半区侧栏溢出修复 —— 视觉验证（生产 dist + 多种视口高度）：
 *   1. 顶区（Gemo 品牌 / 批量选择 / 折叠 / 新建对话 / Plugins / My Gemo）原样保留；
 *   2. 会话历史区独立纵向滚动（内容超出可视高度时滚动、不撑爆侧栏）；
 *   3. 底部导航（Join Discord / Notifications / Settings）在矮视口下仍然全部可见；
 *   4. 无横向滚动条（回归防线：overflow-x hidden）。
 * 种子：直接写应用自己的 IndexedDB（chat-demo → sessionSummaries）—— 真实数据通道。
 * 运行：npm run build && node scripts/verify-sider-v1182.mjs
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
const OUT = '/tmp/render/v1182-sider'
mkdirSync(OUT, { recursive: true })

const PORT = 8971
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webp': 'image/webp',
}

const server = http.createServer((req, res) => {
  try {
    let path = req.url?.split('?')[0] ?? '/'
    if (path === '/') path = '/index.html'
    const file = resolve(distDir, `.${path}`)
    if (!file.startsWith(distDir) || !existsSync(file)) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    const ext = path.slice(path.lastIndexOf('.'))
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  } catch {
    res.writeHead(500)
    res.end()
  }
})

let failures = 0
const ok = (cond, label) => {
  if (cond) {
    console.log(`PASS  ${label}`)
  } else {
    console.log(`FAIL  ${label}`)
    failures += 1
  }
}

const run = async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (err) => errors.push(String(err)))

  // ---- 种 25 个会话：直接写应用自己的 IndexedDB（真实数据通道） ----
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' })
  await page.evaluate(async () => {
    const now = Date.now()
    const open = () =>
      new Promise((resolveOpen, rejectOpen) => {
        const req = indexedDB.open('chat-demo')
        req.onsuccess = () => resolveOpen(req.result)
        req.onerror = () => rejectOpen(req.error)
      })
    const db = await open()
    await new Promise((resolveWrite) => {
      const tx = db.transaction('sessionSummaries', 'readwrite')
      const store = tx.objectStore('sessionSummaries')
      for (let i = 1; i <= 25; i += 1) {
        store.put({
          id: `verify-sider-${i}-${now}`,
          title: `验证会话 ${String(i).padStart(2, '0')}`,
          createdAt: now - i * 60000,
          updatedAt: now - i * 60000,
          mode: 'chat',
          plan: false,
          agentId: null,
        })
      }
      tx.oncomplete = () => resolveWrite(true)
      tx.onerror = () => resolveWrite(false)
    })
    db.close()
  })
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(1800) // IndexedDB 读取 + 骨架退场

  // ---- 视口矩阵：正常 / 矮 / 极矮（下半区溢出修复的目标区间） ----
  const viewports = [
    { name: 'normal-900', width: 1440, height: 900 },
    { name: 'short-640', width: 1366, height: 640 },
    { name: 'tiny-520', width: 1280, height: 520 },
  ]
  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height })
    await page.waitForTimeout(450)
    const probe = await page.evaluate(() => {
      // 侧栏：含品牌 wordmark 的最外层（rail 内第一个 flex 列容器）
      const sider = document.querySelector('[class*="sider" i]') ?? document.querySelector('aside')
      if (!sider) return null
      const visible = (el) => {
        if (!el) return false
        const rect = el.getBoundingClientRect()
        return rect.bottom <= window.innerHeight + 1 && rect.top >= -1 && rect.height > 4
      }
      // 会话历史滚动容器：侧栏内 overflow-y:auto 且内容实际溢出的元素
      const scrollers = [...sider.querySelectorAll('div')].filter(
        (el) => getComputedStyle(el).overflowY === 'auto' && el.scrollHeight > el.clientHeight + 1
      )
      const listScroll = scrollers[0] ?? null
      const buttons = [...sider.querySelectorAll('button, a')]
      const byText = (txt) => buttons.filter((b) => (b.textContent ?? '').includes(txt))
      return {
        hasListScroll: Boolean(listScroll),
        listScrollScrollable: listScroll ? listScroll.scrollHeight > listScroll.clientHeight : false,
        listScrollVisibleHeight: listScroll ? Math.round(listScroll.clientHeight) : 0,
        listScrollOverflowX: listScroll ? getComputedStyle(listScroll).overflowX : 'none',
        siderOverflowHidden: getComputedStyle(sider.closest('[class*="siderRail" i]') ?? sider).overflow === 'hidden',
        siderScrollHeight: sider.scrollHeight,
        siderClientHeight: sider.clientHeight,
        discordVisible: byText('Discord').some(visible),
        notificationsVisible: byText('Notifications').some(visible) || byText('通知').some(visible),
        settingsVisible:
          byText('Settings').some(visible) ||
          byText('设置').some(visible) ||
          [...sider.querySelectorAll('button')].filter(visible).some((b) => b.querySelector('img')),
        newChatVisible: [...buttons, ...[...sider.querySelectorAll('button')]].some((b) => visible(b) && /^new\s*chat$|^新对话$|^新建对话$|^开启新对话$/i.test((b.textContent ?? '').trim())),
        text: sider.textContent ?? '',
        horizontalOverflow:
          document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 ||
          sider.scrollWidth > sider.clientWidth + 1,
      }
    })
    ok(probe !== null, `${vp.name}: 侧栏已挂载`)
    if (probe) {
      ok(probe.hasListScroll && probe.listScrollScrollable, `${vp.name}: 会话历史区独立滚动（25 会话超出视口）`)
      ok(probe.listScrollOverflowX === 'hidden', `${vp.name}: 历史区横向不滚动（overflow-x:hidden）`)
      ok(!probe.horizontalOverflow, `${vp.name}: 侧栏无横向溢出`)
      ok(probe.discordVisible, `${vp.name}: Join Discord 恒可见`)
      ok(probe.notificationsVisible, `${vp.name}: Notifications 恒可见`)
      ok(probe.settingsVisible, `${vp.name}: Settings 恒可见`)
      ok(probe.newChatVisible, `${vp.name}: New Chat（顶区）恒可见`)
      ok(probe.siderScrollHeight <= probe.siderClientHeight + 1, `${vp.name}: 侧栏整体不纵向溢出（${probe.siderScrollHeight} ≤ ${probe.siderClientHeight}）`)
    }
    await page.screenshot({ path: `${OUT}/${vp.name}.png` })
  }

  // ---- 顶区保留验证（点结构不重排） ----
  const topProbe = await page.evaluate(() => {
    const sider = document.querySelector('[class*="sider" i]') ?? document.querySelector('aside')
    const text = sider?.textContent ?? ''
    return {
      brand: text.includes('Gemo'),
      plugins: text.includes('Plugins') || text.includes('插件'),
      myGemo: text.includes('My Gemo'),
      today: text.includes('Today') || text.includes('今天'),
    }
  })
  ok(topProbe.brand, '顶区保留：Gemo 品牌 wordmark')
  ok(topProbe.plugins, '顶区保留：Plugins 导航项')
  ok(topProbe.myGemo, '顶区保留：My Gemo 导航项')
  ok(topProbe.today, '会话分组标题（Today）在历史区内呈现')

  ok(errors.length === 0, `全程零页面错误${errors.length > 0 ? `：${errors[0]}` : ''}`)
  await browser.close()
  server.close()
  console.log(`\n=== 侧栏视觉验证：${failures === 0 ? 'ALL PASS' : `${failures} FAIL`}（截图：${OUT}） ===`)
  process.exit(failures > 0 ? 1 : 0)
}

server.listen(PORT, () => {
  run().catch((err) => {
    console.error(err)
    process.exit(1)
  })
})
