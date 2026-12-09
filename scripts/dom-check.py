#!/usr/bin/env python3
"""Precise DOM verification of the new UI pieces."""
import os
from playwright.sync_api import sync_playwright

BASE = 'http://localhost:4173'
OUT = '/tmp/gemo-shots'
os.makedirs(OUT, exist_ok=True)

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={'width': 1280, 'height': 900}, device_scale_factor=1)

    page.goto(BASE, wait_until='networkidle')
    page.wait_for_timeout(1000)
    dialog = page.locator('[role="dialog"][aria-label="Welcome to Gemo AI"]')
    if dialog.count():
        dialog.locator('button').last.click()
        page.wait_for_timeout(400)

    # --- capsule checks (welcome screen) ---
    r = page.evaluate("""() => {
      const host = document.querySelector('[data-composer-focus], .host')
      const hostEl = document.querySelectorAll('div')
      let layer = null, composer = null
      for (const el of document.querySelectorAll('div')) {
        if (el.className && String(el.className).match(/layer/i) && el.querySelector('svg')) layer ??= el
      }
      // find via the mascot image
      const mascot = document.querySelector('img[src*="gemo-mascot-animated"]')
      if (mascot) layer = mascot.parentElement
      for (const el of document.querySelectorAll('textarea')) {
        composer = el.closest('div[class]')
      }
      const ta = document.querySelector('[data-chat-input]')
      const wrapper = ta ? ta.closest('div[class*="wrapper"], form div[class]') : null
      const capsule = layer ? layer.querySelector('div[class]') : null
      const lr = layer?.getBoundingClientRect()
      const wr = wrapper?.getBoundingClientRect()
      const cr = capsule?.getBoundingClientRect()
      const cs = capsule ? getComputedStyle(capsule) : null
      const lcs = layer ? getComputedStyle(layer) : null
      const wcs = wrapper ? getComputedStyle(wrapper) : null
      return {
        capsuleText: capsule ? capsule.textContent : null,
        capsuleH: cr ? Math.round(cr.height) : null,
        layerZ: lcs ? lcs.zIndex : null,
        layerMarginBottom: lcs ? lcs.marginBottom : null,
        wrapperZ: wcs ? wcs.zIndex : null,
        overlap: (lr && wr) ? Math.round(lr.bottom - wr.top) : null,
        visibleAboveComposer: (lr && wr) ? Math.round(wr.top - lr.top) : null,
        capsuleBg: cs ? cs.backgroundColor : null,
      }
    }""")
    print('CAPSULE:', r)

    page.screenshot(path=f'{OUT}/10-welcome-capsule.png')
    # crop the capsule area for a close look
    page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
    page.wait_for_timeout(300)

    # --- skills page checks ---
    page.goto(f'{BASE}/skills', wait_until='networkidle')
    page.wait_for_timeout(1200)
    r2 = page.evaluate("""() => {
      const rows = [...document.querySelectorAll('div')].filter(d => d.className && String(d.className).includes('row'))
      const row = rows.find(d => d.textContent.includes('Gemo Writer'))
      if (!row) return {found: false}
      const icon = row.querySelector('span[class*="rowIcon"] > span')
      const sw = row.querySelector('[role="switch"]')
      sw.click()
      const cs = getComputedStyle(sw)
      const desc = row.querySelector('span[class*="rowDesc"], [class*="rowDesc"]')
      const back = document.querySelector('button[class*="backButton"]')
      return {
        found: true,
        iconTile: icon ? getComputedStyle(icon).width + '/' + getComputedStyle(icon).height : null,
        switchOnColor: cs.backgroundColor,
        switchRole: sw.getAttribute('role'),
        descClamp: desc ? getComputedStyle(desc).webkitLineClamp : null,
        descText: desc ? desc.textContent.slice(0, 60) : null,
        hasBackButton: Boolean(back),
        title: document.querySelector('h1')?.textContent,
        tabs: [...document.querySelectorAll('[role="tab"]')].map(t => t.textContent),
        rowCount: rows.length,
      }
    }""")
    print('SKILLS:', r2)
    page.screenshot(path=f'{OUT}/11-skills-green.png')

    # --- icon mood check ---
    page.evaluate("localStorage.setItem('chat-demo:icon-mood', 'beta')")
    page.goto(f'{BASE}/skills', wait_until='networkidle')
    page.wait_for_timeout(1200)
    r3 = page.evaluate("""() => {
      // duotone icons have fill="currentColor" opacity 0.22 paths
      const svgs = [...document.querySelectorAll('svg')]
      const duotone = svgs.filter(s => s.querySelector('path[opacity="0.22"]'))
      return { totalSvgs: svgs.length, duotoneCount: duotone.length }
    }""")
    print('BETA ICONS:', r3)
    page.screenshot(path=f'{OUT}/12-skills-beta.png')

    # stable mood back
    page.evaluate("localStorage.setItem('chat-demo:icon-mood', 'stable')")

    browser.close()
print('done')
