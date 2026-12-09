#!/usr/bin/env python3
"""Visual check of the Gemo UI on the local build: welcome screen (dark),
skills page, settings general (icon mood), and beta mood toggle."""
import os
from playwright.sync_api import sync_playwright

BASE = 'http://localhost:4173'
OUT = '/tmp/gemo-shots'
os.makedirs(OUT, exist_ok=True)

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={'width': 1280, 'height': 860}, device_scale_factor=1)
    errors = []
    page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)
    page.on('pageerror', lambda err: errors.append(str(err)))

    # 1. Welcome screen (default theme)
    page.goto(BASE, wait_until='networkidle')
    page.wait_for_timeout(1200)
    # dismiss the first-run welcome dialog if present
    dialog = page.locator('[role="dialog"][aria-label="Welcome to Gemo AI"]')
    if dialog.count():
        # any primary button inside the dialog continues the tour
        primary = dialog.locator('button')
        if primary.count():
            primary.last.click()
            page.wait_for_timeout(400)
    page.screenshot(path=f'{OUT}/01-welcome.png')

    has_footer = page.locator('text=Terms').count()
    caveat = page.locator('text=AI-generated').count()
    capsule_text = page.locator('text=Gemo').count()
    print('welcome: footer Terms count =', has_footer, '| caveat =', caveat, '| Gemo texts =', capsule_text)

    # 2. Beta icon mood: set localStorage and reload
    page.evaluate("localStorage.setItem('chat-demo:icon-mood', 'beta')")
    page.reload(wait_until='networkidle')
    page.wait_for_timeout(1200)
    page.screenshot(path=f'{OUT}/02-welcome-beta-icons.png')

    # 3. Skills page
    page.goto(f'{BASE}/skills', wait_until='networkidle')
    page.wait_for_timeout(1500)
    page.screenshot(path=f'{OUT}/03-skills.png', full_page=False)
    rows = page.locator('text=Gemo Writer').count()
    deep = page.locator('text=Deep Research').count()
    challenge = page.locator('text=Challenge my thinking').count()
    print('skills: GemoWriter =', rows, '| DeepResearch =', deep, '| ChallengeMyThinking =', challenge)

    first_toggle = page.locator('[role="switch"]').first
    if first_toggle.count():
        first_toggle.click()
        page.wait_for_timeout(400)
        page.screenshot(path=f'{OUT}/04-skills-toggled.png')

    # 4. Settings general — icon mood button
    page.goto(f'{BASE}/settings', wait_until='networkidle')
    page.wait_for_timeout(1200)
    page.screenshot(path=f'{OUT}/05-settings-general.png', full_page=False)
    has_mood = page.locator('text=Icon style').count()
    stable = page.locator('text=Stable mood UI').count()
    print('settings: Icon style =', has_mood, '| Stable option =', stable)

    # 5. Beta mood in settings (icons already beta from localStorage)
    page.screenshot(path=f'{OUT}/06-settings-general-beta.png')

    # 6. Settings data — chat search
    page.goto(f'{BASE}/settings/data', wait_until='networkidle')
    page.wait_for_timeout(1200)
    page.screenshot(path=f'{OUT}/07-settings-data.png')
    search_title = page.locator('text=Search chats').count()
    legal = page.locator('text=Privacy').count()
    print('data page: Search chats =', search_title, '| legal links =', legal)

    # 7. 404 page still fine
    page.goto(f'{BASE}/nope-404', wait_until='networkidle')
    page.wait_for_timeout(800)
    page.screenshot(path=f'{OUT}/08-notfound.png')

    print('console errors:', len(errors))
    for e in errors[:5]:
        print('  ERR:', e[:200])
    browser.close()
print('done')
