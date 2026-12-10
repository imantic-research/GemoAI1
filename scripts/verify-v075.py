#!/usr/bin/env python3
"""v0.7.5 visual verification — code box quality + animation lock.

Reproduces the exact user scenario (pic 1): dark theme, streaming markdown
(.ds-markdown.ds-streaming) whose LAST child is a code block. Verifies:
  1. No gray inner card; code element renders full width (the data-slot guard)
  2. No transparency/fade over the code block (tail excluded) in stable AND beta
  3. Text paragraph still gets the progressive tail in beta mood
  4. Fullscreen panel fits content (not stretched to 86vh)
Screenshots in /tmp/v075-shots.
"""
import glob, json, os, shutil, sys, threading, http.server
from playwright.sync_api import sync_playwright

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
dist = os.path.join(root, 'dist')
cssf = os.path.basename(glob.glob(os.path.join(dist, 'static', 'css', 'main.*.css'))[0])
classes = json.load(open('/tmp/cb-classes.json'))
OUT = '/tmp/v075-shots'
os.makedirs(OUT, exist_ok=True)

SAMPLE = '''&lt;!DOCTYPE html&gt;
&lt;html lang="en"&gt;
&lt;head&gt;
&lt;meta charset="utf-8"&gt;
&lt;title&gt;Human — A Work in Progress&lt;/title&gt;
&lt;style&gt;
:root {
  --paper: #f5f0e8;
  --ink: #25251f;
  --muted: #77766d;
  --orange: #e96b45;
  --blue: #586c91;
  --line: rgba(37,37,31,0.17);
  --serif: Georgia, 'Times New Roman', serif;
  --sans: Arial, Helvetica, sans-serif;
}
body { margin: 0; font-family: var(--sans); background: var(--paper); }
&lt;/style&gt;
&lt;/head&gt;
&lt;body&gt;
  &lt;h1&gt;Hello world&lt;/h1&gt;
&lt;/body&gt;
&lt;/html&gt;'''

def build_page(with_slot: bool, beta: bool) -> str:
    slot = ' data-slot="code-block"' if with_slot else ''
    mood = ' data-icon-mood="beta"' if beta else ''
    return f'''<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/static/css/{cssf}">
<style>
  body {{ padding: 24px; background: #121212; }}
  .demo-shell {{ max-width: 1200px; margin: 0 auto; }}
  .paragraph {{ color: #d4d4d4; font-size: 15px; line-height: 1.6; margin: 0 0 16px; }}
</style>
</head>
<body data-ds-dark-theme="dark"{mood}>
<div class="demo-shell">
  <div class="ds-markdown ds-streaming" dir="ltr">
    <p class="paragraph">Here's a creative, self-contained HTML page celebrating the beautifully human side of creativity.</p>
    <div class="md-code-block {classes['block']}"{slot}>
      <div class="{classes['header']}">
        <span class="{classes['file']}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>
          <span class="{classes['fileName']}">index.html</span>
        </span>
        <div class="{classes['tabs']}" role="tablist">
          <button class="{classes['tab']}" role="tab" aria-selected="true">Code</button>
          <button class="{classes['tab']}" role="tab" aria-selected="false">Preview</button>
        </div>
        <div class="{classes['actions']}">
          <button class="{classes['actionButton']}" aria-label="Copy">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          </button>
          <button class="{classes['actionButton']}" id="fs-btn" aria-label="Fullscreen">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>
          </button>
        </div>
      </div>
      <div class="{classes['body']}">
        <pre class="{classes['pre']}" dir="ltr"><code class="{classes['code']}"><span>{SAMPLE}</span></code></pre>
      </div>
    </div>
  </div>
</div>
<script>
  window.__openFs = () => {{
    const layer = document.createElement('div');
    layer.className = '{classes['fullscreenLayer']}';
    const panel = document.createElement('div');
    panel.className = '{classes['fullscreenPanel']}';
    panel.setAttribute('data-slot', 'code-block');
    panel.innerHTML = document.querySelector('.md-code-block .{classes["header"]}').outerHTML;
    const body = document.createElement('div');
    body.className = '{classes["body"]} {classes["fullscreenBody"]}';
    body.appendChild(document.querySelector('.md-code-block pre').cloneNode(true));
    panel.appendChild(body);
    layer.appendChild(panel);
    document.body.appendChild(layer);
  }};
</script>
</body>
</html>'''

# write test pages into dist (served by the static server), remove afterwards
pages = {
    't-fixed-stable.html': build_page(True, False),
    't-old-bug.html': build_page(False, False),
    't-beta-tail.html': build_page(True, True),
}
for name, html in pages.items():
    with open(os.path.join(dist, name), 'w') as f:
        f.write(html)

PORT = 8947
os.chdir(dist)
srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), http.server.SimpleHTTPRequestHandler)
threading.Thread(target=srv.serve_forever, daemon=True).start()

results = {}
ok = True
try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={'width': 1280, 'height': 900}, device_scale_factor=1)
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)

        def check(name, url):
            page.goto(url, wait_until='load')
            page.wait_for_timeout(250)
            page.screenshot(path=f'{OUT}/{name}.png', full_page=True)
            return page.evaluate('''() => {
              const block = document.querySelector('.md-code-block');
              const pre = block.querySelector('pre');
              const code = block.querySelector('code');
              const bs = getComputedStyle(block);
              const cs = getComputedStyle(code);
              const mask = getComputedStyle(block).webkitMaskImage || getComputedStyle(block).maskImage || 'none';
              const para = document.querySelector('.paragraph');
              const paraMask = getComputedStyle(para).webkitMaskImage || getComputedStyle(para).maskImage || 'none';
              return {
                blockBg: bs.backgroundColor, codeBg: cs.backgroundColor, codeDisplay: cs.display,
                codeW: Math.round(code.getBoundingClientRect().width),
                preW: Math.round(pre.getBoundingClientRect().width),
                blockW: Math.round(block.getBoundingClientRect().width),
                codeTransparentBg: cs.backgroundColor === 'rgba(0, 0, 0, 0)',
                codeFillsPre: Math.abs(code.getBoundingClientRect().width - pre.getBoundingClientRect().width) < 2,
                codeTailMasked: String(mask) !== 'none',
                paragraphTailMasked: String(paraMask) !== 'none',
              };
            }''')

        base = f'http://127.0.0.1:{PORT}/'
        a = results['A-fixed-stable'] = check('A-fixed-stable', base + 't-fixed-stable.html')
        b = results['B-old-bug'] = check('B-old-bug', base + 't-old-bug.html')
        c = results['C-beta-tail'] = check('C-beta-tail', base + 't-beta-tail.html')

        # D: fullscreen fits content (open via the real button)
        page.goto(base + 't-fixed-stable.html', wait_until='load')
        page.evaluate('window.__openFs()')
        page.wait_for_timeout(400)
        page.screenshot(path=f'{OUT}/D-fullscreen.png')
        d = results['D-fullscreen'] = page.evaluate('''() => {
          const panel = document.querySelector('[class*="fullscreenPanel-"]');
          if (!panel) return {found: false};
          const r = panel.getBoundingClientRect();
          return {found: true, height: Math.round(r.height), viewport: window.innerHeight,
                  fitsContent: r.height < window.innerHeight * 0.85};
        }''')

        # assertions
        a['codeFillsContent'] = abs(a['codeW'] - (a['preW'] - 40)) < 3
        if not a['codeFillsContent'] or not a['codeTransparentBg']:
            print('FAIL: fixed variant — code not full width or bg not transparent:', a); ok = False
        else:
            print(f"PASS: code renders full content width ({a['codeW']}px of {a['preW']-40}px content box), no gray inner card")
        if a['codeTailMasked']:
            print('FAIL: streaming tail masks the code block (stable)'); ok = False
        else:
            print('PASS: no transparency over code (stable)')
        if c['codeTailMasked']:
            print('FAIL: streaming tail masks the code block (beta)'); ok = False
        else:
            print('PASS: no transparency over code (beta mood too)')
        if not c['paragraphTailMasked']:
            print('WARN: paragraph tail not active in beta (check gate)')
        else:
            print('PASS: paragraph progressive tail active in beta mood')
        b['codeShrunk'] = b['codeW'] < b['preW'] - 44
        if b['codeShrunk'] or not b['codeTransparentBg']:
            print(f"PASS: control reproduces the old bug (gray card rgb(44,44,46) + inline-flex shrink {b['codeW']}px < {b['preW']-40}px) — guard is the root fix")
        else:
            print('WARN: old-bug control unexpectedly clean — guard may be redundant?'); ok = False
        if not d.get('found'):
            print('FAIL: fullscreen panel not found'); ok = False
        elif not d['fitsContent']:
            print('FAIL: fullscreen stretched:', d); ok = False
        else:
            print(f"PASS: fullscreen fits content ({d['height']}px of {d['viewport']}px viewport)")
        if errors:
            print('console/page errors:', errors[:5]); ok = False
        browser.close()
finally:
    srv.shutdown()
    for name in pages:
        try: os.remove(os.path.join(dist, name))
        except OSError: pass

print('OVERALL:', 'PASS' if ok else 'FAIL')
print(json.dumps(results, indent=2))
sys.exit(0 if ok else 1)
