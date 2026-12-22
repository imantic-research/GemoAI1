#!/usr/bin/env node
/** v2.7 — live production screenshots (what the user actually sees now):
 *  sora mascot in both themes, flourish under a display name, PWA/SW state. */
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright/index.js')

const APP = 'https://gemo-chat.imanticresearch.workers.dev/'
const OUT = '/home/z/my-project/download/v27-live'
mkdirSync(OUT, { recursive: true })

const run = async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))

  /* dark (default theme of the deployed app) + a display name */
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => {
    localStorage.setItem('chat-demo:theme-preference', 'dark')
    localStorage.setItem('chat-demo:display-name', 'Ahmed Al-Rashid')
    localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(3200)
  const darkInfo = await page.evaluate(() => ({
    dark: document.body.hasAttribute('data-ds-dark-theme'),
    mascot: [...document.querySelectorAll('[data-slot="gemo-mascot"] img')].filter((i) => getComputedStyle(i).display !== 'none').map((i) => (i.src.split('/').pop() ?? '').split('?')[0]),
    flourishUnderName: Boolean(document.querySelector('.nameUnder')),
    sw: navigator.serviceWorker.controller ? 'controlled' : 'not-yet',
  }))
  console.log(JSON.stringify(darkInfo))
  await page.screenshot({ path: resolve(OUT, 'live-v27-dark-welcome.png') })

  /* light */
  await page.goto(APP, { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => {
    localStorage.setItem('chat-demo:theme-preference', 'light')
    localStorage.setItem('chat-demo:display-name', 'Ahmed Al-Rashid')
    localStorage.setItem('chat-demo:alpha-welcome-1', 'seen')
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(3200)
  const lightInfo = await page.evaluate(() => ({
    dark: document.body.hasAttribute('data-ds-dark-theme'),
    mascot: [...document.querySelectorAll('[data-slot="gemo-mascot"] img')].filter((i) => getComputedStyle(i).display !== 'none').map((i) => (i.src.split('/').pop() ?? '').split('?')[0]),
    flourishUnderName: Boolean(document.querySelector('.nameUnder')),
  }))
  console.log(JSON.stringify(lightInfo))
  await page.screenshot({ path: resolve(OUT, 'live-v27-light-welcome.png') })

  console.log('pageErrors:', errors.length ? errors.join(' | ') : 'none')
  await browser.close()
}

run().catch((e) => { console.error(e); process.exit(1) })
