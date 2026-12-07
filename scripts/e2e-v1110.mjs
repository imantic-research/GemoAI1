// v1.11.0 设计修复 E2E 可视化验证：
// S1  Welcome 卡 Get started 居中（深/浅主题，文字中心 vs 按钮中心 < 8px）
// S2  Provider 目录：名称行整宽、徽章在 URL 行、底部渐隐、右上关闭钮（深色）
// S3  Provider 目录浅色主题 + 底部滚动可达
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs'
import { join, extname } from 'node:path'

const ROOT = '/home/z/my-project/gemo/gemo-v1.9.0/dist'
const OUT = '/tmp/render/v1110'
mkdirSync(OUT, { recursive: true })
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const server = createServer((req, res) => {
  let p = join(ROOT, decodeURIComponent(req.url.split('?')[0]))
  if (!existsSync(p) || statSync(p).isDirectory()) p = join(ROOT, 'index.html')
  res.setHeader('Content-Type', MIME[extname(p)] ?? 'application/octet-stream')
  res.end(readFileSync(p))
})
await new Promise((r) => server.listen(18941, r))

const browser = await chromium.launch()
const errors = []

/** mode: 'welcome-dark' | 'welcome-light' | 'catalog-dark' | 'catalog-light' */
async function newPage(mode) {
  const theme = mode.endsWith('dark') ? 'dark' : 'light'
  const showWelcome = mode.startsWith('welcome')
  const ctx = await browser.newContext({ viewport: { width: 1472, height: 920 }, deviceScaleFactor: 2, hasTouch: true })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()) })
  await page.goto('http://localhost:18941', { waitUntil: 'networkidle' })
  await page.evaluate(([seen, th]) => {
    if (seen) localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
    // 应用自身的持久化格式：themePreference 是纯字符串（settings.ts read 原样比较）
    localStorage.setItem('chat-demo:theme-preference', th)
  }, [!showWelcome, theme])
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(2400)
  return { ctx, page }
}

async function textOffset(page, selector) {
  return page.locator(selector).first().evaluate((el) => {
    const r = el.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(el)
    const t = range.getBoundingClientRect()
    return Math.abs(r.left + r.width / 2 - (t.left + t.width / 2))
  })
}

// ---------- S1: Welcome 卡（深色） ----------
{
  const { ctx, page } = await newPage('welcome-dark')
  const card = page.locator('[role="dialog"][aria-label="Welcome to Gemo"]')
  await card.waitFor({ timeout: 8000 })
  const off = await textOffset(page, 'button:has-text("Get started")')
  console.log('S1 dark text-center offset:', off.toFixed(1) + 'px', off < 8 ? 'PASS' : 'FAIL')
  await page.screenshot({ path: OUT + '/welcome-dark.png' })
  await ctx.close()
}

// ---------- S1b: Welcome 卡（浅色） ----------
{
  const { ctx, page } = await newPage('welcome-light')
  const card = page.locator('[role="dialog"][aria-label="Welcome to Gemo"]')
  await card.waitFor({ timeout: 8000 })
  const off = await textOffset(page, 'button:has-text("Get started")')
  console.log('S1b light text-center offset:', off.toFixed(1) + 'px', off < 8 ? 'PASS' : 'FAIL')
  await page.screenshot({ path: OUT + '/welcome-light.png' })
  await ctx.close()
}

// ---------- 打开 Provider 目录 ----------
async function openCatalog(page) {
  const welcomeBtn = page.locator('button:has-text("Get started")')
  if (await welcomeBtn.count()) await welcomeBtn.click().catch(() => {})
  await page.waitForTimeout(500)
  await page.locator('button:has-text("Settings")').first().click()
  await page.waitForTimeout(800)
  // 设置弹窗左侧导航 → 服务商分组
  await page.locator('[role="dialog"] button:has-text("Providers"), [role="dialog"] [class*="aside"] button:has-text("Providers")').first().click()
  await page.waitForTimeout(700)
  await page.locator('button:has-text("Add provider")').first().click()
  await page.waitForTimeout(800)
}

// ---------- S2: 目录（深色） ----------
{
  const { ctx, page } = await newPage('catalog-dark')
  await openCatalog(page)
  const dlg = page.locator('[role="dialog"]:has-text("Add provider")').last()
  const visible = await dlg.count()
  console.log('S2 catalog dialog visible:', visible > 0 ? 'YES' : 'NO')
  if (visible) {
    const info = await dlg.locator('button:has-text("Anthropic Claude")').first().evaluate((el) => {
      const name = el.querySelector('span[class*="catalogCardName"]')
      const chip = el.querySelector('span[class*="catalogCardRegion"]')
      const urlText = el.querySelector('span[class*="catalogCardUrlText"]')
      const head = el.querySelector('span[class*="catalogCardHead"]')
      const nr = name.getBoundingClientRect()
      const rg = document.createRange()
      rg.selectNodeContents(name)
      const tr = rg.getBoundingClientRect()
      return {
        nameFullVisible: tr.right <= nr.right + 0.5,
        chipInUrlRow: chip && urlText ? Math.abs(chip.getBoundingClientRect().top - urlText.getBoundingClientRect().top) < 8 : false,
        headChipRemoved: head ? head.querySelector('span[class*="catalogCardRegion"]') === null : null,
        urlEllipsis: urlText ? getComputedStyle(urlText).textOverflow === 'ellipsis' : null,
      }
    })
    console.log('S2 Anthropic card:', JSON.stringify(info))
    const hasX = await dlg.locator('[class*="header"] button').count()
    console.log('S2 closable X present:', hasX > 0 ? 'PASS' : 'FAIL')
    const fade = await dlg.evaluate((el) => {
      const sc = el.querySelector('[class*="catalogScroll"]')
      if (!sc) return 'NO WRAPPER'
      const after = getComputedStyle(sc, '::after')
      return after.content !== 'none' && after.backgroundImage.includes('gradient') ? 'PASS' : 'FAIL'
    })
    console.log('S2 bottom fade:', fade)
    // 名称截断普查：所有卡片名称文字必须完整落在自身盒内（title 属性除外）
    const truncated = await dlg.evaluate((el) => {
      const names = [...el.querySelectorAll('[class*="catalogCardName"]')]
      let bad = 0
      for (const n of names) {
        const box = n.getBoundingClientRect()
        const rg = document.createRange()
        rg.selectNodeContents(n)
        const t = rg.getBoundingClientRect()
        if (t.right > box.right + 1) bad++
      }
      return { total: names.length, truncated: bad }
    })
    console.log('S2 name truncation census:', JSON.stringify(truncated), truncated.truncated === 0 ? 'PASS' : 'FAIL')
    await page.screenshot({ path: OUT + '/catalog-dark.png' })
    await dlg.locator('[class*="catalogGrid"]').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(500)
    await page.screenshot({ path: OUT + '/catalog-dark-bottom.png' })
  }
  await ctx.close()
}

// ---------- S3: 目录（浅色） ----------
{
  const { ctx, page } = await newPage('catalog-light')
  await openCatalog(page)
  const dlg = page.locator('[role="dialog"]:has-text("Add provider")').last()
  if (await dlg.count()) {
    await page.screenshot({ path: OUT + '/catalog-light.png' })
    console.log('S3 light catalog: screenshot taken')
  } else {
    console.log('S3 FAIL: dialog not visible')
  }
  await ctx.close()
}

console.log('page errors:', errors.length ? errors.join('\n') : 'NONE')
await browser.close()
server.close()
console.log('DONE')
