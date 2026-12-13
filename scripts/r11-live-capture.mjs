#!/usr/bin/env node
/** R11 — live production screenshots (what the user actually sees). */
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const APP = 'https://gemo-chat.imanticresearch.workers.dev/'
const OUT = '/home/z/my-project/download'
mkdirSync(OUT, { recursive: true })

const run = async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })

  /* dark (default theme of the deployed app) */
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => localStorage.setItem('chat-demo:theme-preference', 'dark'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(3200)
  const darkInfo = await page.evaluate(() => ({
    dark: document.body.hasAttribute('data-ds-dark-theme'),
    mascot: [...document.querySelectorAll('[data-slot="gemo-mascot"] img')].filter((i) => getComputedStyle(i).display !== 'none').map((i) => (i.src.split('/').pop() ?? '').split('.')[0]),
    chip: [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith('Model'))?.textContent?.trim() ?? null,
  }))
  console.log(JSON.stringify(darkInfo))
  await page.screenshot({ path: resolve(OUT, 'live-dark-welcome.png') })

  /* model menu open on production */
  const chip = page.getByRole('button', { name: /^Model/i }).first()
  if (await chip.count()) {
    await chip.click()
    await page.waitForTimeout(700)
    await page.screenshot({ path: resolve(OUT, 'live-dark-model-menu.png') })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(400)
  }

  /* light */
  await page.evaluate(() => localStorage.setItem('chat-demo:theme-preference', 'light'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(3200)
  const lightInfo = await page.evaluate(() => ({
    dark: document.body.hasAttribute('data-ds-dark-theme'),
    mascot: [...document.querySelectorAll('[data-slot="gemo-mascot"] img')].filter((i) => getComputedStyle(i).display !== 'none').map((i) => (i.src.split('/').pop() ?? '').split('.')[0]),
  }))
  console.log(JSON.stringify(lightInfo))
  await page.screenshot({ path: resolve(OUT, 'live-light-welcome.png') })

  await browser.close()
}

run().catch((e) => { console.error(e); process.exit(1) })
