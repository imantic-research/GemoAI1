#!/usr/bin/env node
// v3.8.0 contract tests — motion tokens, draggable Segmented thumb, panel
// choreography, the AI face engine, the fuzzy search kernel and reciprocal
// rank fusion in web search.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const block = (css, selector) => strip(css).match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

const stubApiClient = {
  name: 'stub-api-client',
  setup(buildApi) {
    buildApi.onResolve({ filter: /api\/client\.js$/ }, () => ({ path: 'stub-api-client', namespace: 'stub' }))
    buildApi.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: 'export const API_ORIGIN = ""; export const apiFetch = async () => null;',
      loader: 'js',
    }))
  },
}

const loadModule = async (entry) => {
  const result = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    plugins: [stubApiClient],
  })
  const code = result.outputFiles[0].text
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}

const [fuzzy, webSearch] = await Promise.all([
  loadModule('src/services/search/fuzzyMatch.ts'),
  loadModule('src/services/search/webSearch.ts'),
])

/* -------------------------------------------------------------------------- */
/* Motion tokens                                                              */
/* -------------------------------------------------------------------------- */

test('v3.8.0: the theme defines one motion token layer (spring linear(), open/close curves, durations)', () => {
  const theme = read('src/app/theme.css')
  assert.ok(theme.includes('--ds-ease-spring: linear('), 'spring easing is a real linear() curve')
  assert.ok(theme.includes('--ds-ease-spring-fallback: cubic-bezier('), 'a cubic fallback is named for callers')
  assert.ok(theme.includes('--ds-ease-open: cubic-bezier(0.05, 0.7, 0.1, 1)'), 'open = emphasized decelerate')
  assert.ok(theme.includes('--ds-ease-close: cubic-bezier(0.3, 0, 0.8, 0.15)'), 'close = emphasized accelerate')
  for (const token of ['--ds-dur-fast', '--ds-dur-base', '--ds-dur-open', '--ds-dur-close']) {
    assert.ok(theme.includes(`${token}:`), `${token} exists`)
  }
  // linear() is progressive: every sheet that uses it also declares a bezier first.
  for (const rel of [
    'src/components/base/Segmented.module.css',
    'src/components/session/EffortControl.module.css',
    'src/components/messages/timeline/ActivityTimeline.module.css',
  ]) {
    const css = strip(read(rel))
    const springAt = css.indexOf('var(--ds-ease-spring')
    if (springAt !== -1) {
      assert.ok(css.includes('@supports (transition-timing-function: linear(0, 1))'), `${rel} gates the spring behind @supports`)
    }
  }
})

/* -------------------------------------------------------------------------- */
/* Segmented control                                                          */
/* -------------------------------------------------------------------------- */

test('v3.8.0 «سلايدر»: the thumb is draggable, snaps on release and reports once', () => {
  const tsx = read('src/components/base/Segmented.tsx')
  assert.ok(tsx.includes('const DRAG_SLOP = 4'), 'a press becomes a drag only after a slop')
  assert.ok(tsx.includes('onPointerDown={onPointerDown}'), 'the group listens for the press')
  assert.ok(tsx.includes("'--seg-drag-x'"), 'the dragged thumb is positioned by a pixel custom property')
  assert.ok(tsx.includes('suppressClickRef.current = true'), 'the click after a drag is dropped')
  assert.ok(tsx.includes('onClickCapture={onClickCapture}'), 'the drop happens in the capture phase')
  assert.ok(tsx.includes("getComputedStyle(groupNow).direction === 'rtl'"), 'dragging mirrors in RTL')
  assert.ok(tsx.includes('while (options[target]?.disabled'), 'a drag never lands on a disabled option')
  assert.equal((tsx.match(/className=\{styles\.thumb\}/g) ?? []).length, 1, 'still exactly one thumb')
  assert.ok(tsx.includes('role="radiogroup"') && tsx.includes('role="radio"'), 'radiogroup semantics kept')
  const css = strip(read('src/components/base/Segmented.module.css'))
  assert.ok(block(css, '.group').includes('touch-action: pan-y'), 'vertical page scroll is never captured')
  assert.ok(css.includes('.groupDragging .thumb'), 'a dragging state exists')
  assert.ok(css.includes('transform: translateX(calc(var(--seg-index) * 100%))'), 'rest position derives from the index')
  assert.ok(block(css, '.thumb').includes('will-change: transform'), 'the thumb is composited')
  assert.ok(css.includes('body.motion-off'), 'Reduce Motion still snaps')
})

/* -------------------------------------------------------------------------- */
/* Panels: composer, model picker, effort, timeline                           */
/* -------------------------------------------------------------------------- */

test('v3.8.0 «فتح النموذج/السلايدر»: the composer panel opens decelerating and closes accelerating', () => {
  const css = strip(read('src/components/chatInput/ChatInput.module.css'))
  const closed = block(css, '.inlinePanel')
  const open = block(css, '.inlinePanelOpen')
  assert.ok(closed.includes('var(--ds-ease-close') && closed.includes('var(--ds-dur-close'), 'closing uses the close curve')
  assert.ok(open.includes('var(--ds-ease-open') && open.includes('var(--ds-dur-open'), 'opening uses the open curve')
  assert.ok(closed.includes('grid-template-rows: 0fr') && open.includes('grid-template-rows: 1fr'), 'the grid slide is kept')
  const closeMs = Number(closed.match(/opacity (\d+)ms/)?.[1])
  const openMs = Number(open.match(/opacity (\d+)ms/)?.[1])
  assert.ok(closeMs < 200 && openMs < 200, 'content fades before the height finishes in both directions')
})

test('v3.8.0 «فتح النموذج»: the model panel lands with its rows in one wave, only while entering', () => {
  const tsx = read('src/components/chatInput/ModelPicker.tsx').replace(/\/\*[\s\S]*?\*\//g, '')
  assert.ok(tsx.includes('entering && styles.menuEntering'), 'the wave class is conditional')
  assert.ok(tsx.includes('setEntering(false)'), 'the wave is removed after the first moments')
  assert.ok(tsx.includes('Math.min(index, 8)'), 'the wave is capped at eight steps')
  const css = strip(read('src/components/chatInput/ModelPicker.module.css'))
  assert.ok(css.includes('@keyframes model-panel-in') && css.includes('@keyframes model-row-in'), 'panel and row entry exist')
  assert.ok(css.includes('animation-delay: calc(var(--row-index, 0) * 16ms)'), 'rows follow with a 16ms step')
  assert.ok(css.includes('@keyframes model-check-draw'), 'the check mark is drawn in')
  assert.ok(!block(css, '.menu').includes('box-shadow') && !block(css, '.menu').includes('background'), 'the inline panel still has no floating frame')
  assert.ok(!tsx.includes('document.body'), 'the model list still never portals to document.body')
})

test('v3.8.0 «السلايدر» → v3.10 redesign: the effort panel is level rows on transform-safe motion', () => {
  // v3.10 (owner: «لما أفتح effort زيل انميشين ثلج و تصميمها كامل») — the slider
  // and its frost were replaced by level rows; the motion contract still holds.
  const tsx = read('src/components/session/EffortControl.tsx')
  assert.ok(tsx.includes('role="radio"'), 'levels are a radiogroup of rows')
  assert.ok(!tsx.includes('modelEffortReset'), 'the standalone reset stays retired — the Auto row is the reset')
  const css = strip(read('src/components/session/EffortControl.module.css'))
  assert.ok(!css.includes('filter: blur'), 'no blur filter anywhere in the panel')
  assert.ok(!css.includes('prefers-reduced-motion'), 'no OS lock overrides Settings Reduce Motion')
  assert.ok(css.includes('body.motion-off'), 'the single motion switch is honored')
  assert.ok(css.includes('animation-delay: calc(var(--row-index, 0) * 18ms)'), 'rows follow with a short wave')
  for (const gone of ['frostSheen', 'frostFlakes', 'snow', 'slider', 'knob', 'rail']) {
    assert.ok(!css.toLowerCase().includes(gone.toLowerCase()), `${gone} is gone from the roots`)
  }
})

test('v3.8.0 «فتح تايملين»: the timeline fold uses the shared open/close curves and keeps no per-row stagger', () => {
  const css = strip(read('src/components/messages/timeline/ActivityTimeline.module.css'))
  assert.ok(block(css, '.collapse').includes('var(--ds-ease-close'), 'closing accelerates')
  assert.ok(block(css, '.collapseOpen').includes('var(--ds-ease-open'), 'opening decelerates')
  assert.ok(block(css, '.collapseOpen .list').includes('var(--ds-ease-open'), 'the list reveal shares the open curve')
  assert.ok(css.includes('grid-template-rows: 0fr') && css.includes('grid-template-rows: 1fr'), 'height eases 0fr→1fr')
  assert.ok(!css.includes('tl-row-in'), 'per-row stagger stays removed (v2.2)')
  assert.ok(block(css, '.headerChev').includes('transform'), 'the chevron rotates')
})

/* -------------------------------------------------------------------------- */
/* Sider: Skills Center                                                       */
/* -------------------------------------------------------------------------- */

test('v3.8.0 «زيل هايليت أزرق لما اضغط على Skills Center»: the active nav item is theme-neutral', () => {
  const css = strip(read('src/components/sider/Sider.module.css'))
  const active = css.match(/\.navItemActive,\s*\.navItemActive:hover\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.ok(active.length > 0, 'the active rule exists')
  assert.ok(!active.includes('linear-gradient'), 'no blue gradient block')
  assert.ok(!active.includes('#fff') && !active.includes('brand-primary'), 'no white-on-blue and no brand fill')
  assert.ok(active.includes('var(--dsw-specific-sidebar-nav-item-active-accent)'), 'surface from the sidebar tokens')
  assert.ok(active.includes('var(--dsw-specific-sidebar-nav-item-active-text'), 'ink from the sidebar tokens')
  assert.ok(active.includes('box-shadow: none'), 'no blue glow')
})

/* -------------------------------------------------------------------------- */
/* Command palette                                                            */
/* -------------------------------------------------------------------------- */

test('v3.8.0 «انميشين فتح تبع search»: the palette enters without a blur filter and leaves with a motion', () => {
  const css = strip(read('src/components/palette/CommandPalette.module.css'))
  assert.ok(!css.includes('blur(5px)'), 'the blur filter entry is gone')
  const panelIn = css.slice(css.indexOf('@keyframes palette-in'), css.indexOf('@keyframes palette-out'))
  assert.ok(!panelIn.includes('filter'), 'the entry animates opacity/transform only')
  assert.ok(css.includes('@keyframes palette-out'), 'an exit animation exists')
  assert.ok(css.includes('.overlayClosing'), 'the overlay fades with the panel')
  assert.ok(css.includes('.panelEntering .item'), 'rows enter in a wave after the panel')
  assert.ok(css.includes('body.motion-off'), 'Reduce Motion stops the palette motion')
  const tsx = read('src/components/palette/CommandPalette.tsx')
  assert.ok(tsx.includes('const PALETTE_EXIT_MS = 140'), 'the exit keeps the panel mounted for its animation')
  assert.ok(tsx.includes('closing && styles.panelClosing'), 'the closing class is rendered')
})

/* -------------------------------------------------------------------------- */
/* AI face                                                                    */
/* -------------------------------------------------------------------------- */

test('v3.8.0 «وجه الذكاء الاصطناعي ناقص»: the engine has a spring gaze, a smiling arrival and lit shading', () => {
  const engine = read('src/components/messages/timeline/liveOrb.ts')
  assert.ok(engine.includes('function springGaze'), 'gaze moves on a damped spring')
  assert.ok(engine.includes('const GAZE_ZETA = 0.8') && engine.includes('const GAZE_OMEGA = 20'), 'spring parameters are explicit')
  assert.ok(engine.includes('uniform float u_mood;') && engine.includes('gl.uniform1f(uMood, mood)'), 'mood reaches the shader')
  assert.ok(engine.includes('float happyMask('), 'smiling eyes are drawn')
  assert.ok(engine.includes('const MOOD_HOLD_MS') && engine.includes('const MOOD_TOTAL_MS'), 'the arrival mood is timed')
  assert.ok(engine.includes('doubleBlinkNext'), 'blinks are irregular (double blinks)')
  assert.ok(engine.includes('float spec = pow('), 'the sphere has a specular highlight')
  assert.ok(engine.includes('float under = max('), 'the eyes cast a soft shadow')
  assert.ok(engine.includes("document.body.classList.contains('motion-off')"), 'motion follows Settings → Reduce Motion')
  assert.ok(!engine.includes('prefers-reduced-motion'), 'no OS lock overrides Settings')
  const css = strip(read('src/components/messages/timeline/ThinkingOrb.module.css'))
  assert.ok(css.includes('@keyframes orb-in'), 'the entry keyframe is kept')
  assert.match(css, /55%\s*\{[^}]*scale\(1\.08\)/, 'the arrival pops past 1 and settles (spring)')
  assert.ok(css.includes('body.motion-off'), 'Reduce Motion holds a still face')
})

/* -------------------------------------------------------------------------- */
/* Fuzzy search kernel                                                        */
/* -------------------------------------------------------------------------- */

test('fuzzyMatch: ranks exact > prefix > word start > substring > subsequence and reports nothing for a miss', () => {
  const scores = [
    fuzzy.fuzzyMatch('dark', 'Dark'),
    fuzzy.fuzzyMatch('dark', 'Dark theme'),
    fuzzy.fuzzyMatch('theme', 'Switch theme'),
    fuzzy.fuzzyMatch('heme', 'Theme'),
    fuzzy.fuzzyMatch('dth', 'Dark theme'),
  ]
  for (const score of scores) assert.ok(score, 'every listed query matches')
  for (let i = 1; i < scores.length; i += 1) {
    assert.ok(scores[i - 1].score > scores[i].score, `rank ${i - 1} outranks rank ${i}`)
  }
  assert.equal(fuzzy.fuzzyMatch('xyz', 'Dark theme'), null, 'characters must appear in order')
  assert.equal(fuzzy.fuzzyMatch('kd', 'Dark'), null, 'order matters: k after d is impossible')
  assert.deepEqual(fuzzy.fuzzyMatch('', 'anything'), { score: 0, ranges: [] }, 'an empty query matches everything')
})

test('fuzzyMatch: a word start outranks the same letters hidden inside another word', () => {
  const word = fuzzy.fuzzyMatch('cat', 'Cat pictures')
  const hidden = fuzzy.fuzzyMatch('cat', 'concat')
  assert.ok(word && hidden, 'both are matches')
  assert.ok(word.score > hidden.score, 'the whole word outranks letters inside "concat"')
  assert.ok(fuzzy.fuzzyMatch('search', 'Web searching tips'), 'a long term may start a word')
  assert.ok(fuzzy.fuzzyMatch('set', 'Settings'), 'short terms still match as a prefix or a subsequence')
})

test('fuzzyMatch: camelCase, separators and diacritics are word boundaries', () => {
  const camel = fuzzy.fuzzyMatch('mode', 'paletteSwitchModel')
  assert.ok(camel && camel.score >= 70, 'camelCase boundary scores like a word start')
  const dashed = fuzzy.fuzzyMatch('in', 'Sign-in')
  assert.ok(dashed && dashed.score >= 70, 'a dash starts a word')
  const accented = fuzzy.fuzzyMatch('resume', 'Résumé tips')
  assert.ok(accented, 'é folds to e')
  assert.deepEqual(accented.ranges[0], { start: 0, end: 6 }, 'the range covers the original accented letters')
})

test('fuzzyMatch: Arabic forms users type interchangeably match, and highlights land on the original text', () => {
  const alef = fuzzy.fuzzyMatch('افضل', 'أفضل المطاعم')
  assert.ok(alef, 'أ matches ا')
  const ta = fuzzy.fuzzyMatch('مطعمه', 'أفضل المطعمة')
  assert.ok(ta, 'ة matches ه')
  const ya = fuzzy.fuzzyMatch('كبير', 'كبيرى')
  assert.ok(ya, 'ى matches ي')
  const tashkeel = fuzzy.fuzzyMatch('كتاب', 'كِتَاب')
  assert.ok(tashkeel, 'tashkeel is ignored')
  assert.deepEqual(tashkeel.ranges, [{ start: 0, end: 6 }], 'the range spans the original diacritised letters')
  const kurdish = fuzzy.fuzzyMatch('كتاب', 'کتاب')
  assert.ok(kurdish, 'ک matches ك')
  const parts = fuzzy.highlightParts('أفضل المطاعم', alef.ranges)
  assert.deepEqual(
    parts.map((part) => (part.match ? `[${part.text}]` : part.text)).join(''),
    '[أفضل] المطاعم',
    'the highlight wraps exactly the matched original letters (the folded alef included)'
  )
})

test('fuzzySearch: orders items by score, keeps ties stable, and findNormalizedAll maps back to original indices', () => {
  const items = ['New chat', 'Appearance', 'Chat settings', 'archived chat']
  const ranked = fuzzy.fuzzySearch('chat', items, (item) => item)
  assert.deepEqual(ranked.map((hit) => hit.item), ['Chat settings', 'New chat', 'archived chat'], 'prefix first, then word starts; "Appearance" has no c-h-a-t subsequence and is left out')
  const plain = fuzzy.fuzzySearch('', items, (item) => item)
  assert.deepEqual(plain.map((hit) => hit.item), items, 'no query → original order')
  const hits = fuzzy.findNormalizedAll('البيت الكبير ثم البيت', 'البيت')
  assert.equal(hits.length, 2, 'both occurrences are found')
  assert.deepEqual(hits[1], { start: 16, end: 21 }, 'the second occurrence maps to its real indices')
})

/* -------------------------------------------------------------------------- */
/* Web search fusion                                                          */
/* -------------------------------------------------------------------------- */

test('webSearch: reciprocal rank fusion lifts results that several engines agree on', () => {
  const query = 'react server components'
  const shared = { title: 'React Server Components', url: 'https://react.dev/blog/rsc', snippet: 'React Server Components explained', siteName: 'react.dev' }
  const lone = { title: 'React Server Components', url: 'https://example.com/rsc-guide', snippet: 'React Server Components guide', siteName: 'example.com' }
  const pools = [
    [lone, shared],
    [shared],
    [shared],
  ]
  const merged = webSearch.mergePools(pools, query)
  assert.equal(merged[0].url, shared.url, 'the result three engines rank goes first')
  assert.equal(merged.length, 2, 'both pages survive dedup')
})

test('webSearch: term matching is word-aware for Latin and clitic-aware for Arabic', () => {
  const cat = { title: 'Category theory', url: 'https://example.org/category', snippet: 'Category theory overview', siteName: 'example.org' }
  const real = { title: 'Cat care basics', url: 'https://example.org/cat', snippet: 'How to care for a cat', siteName: 'example.org' }
  const [first] = webSearch.mergePools([[cat], [real]], 'cat care')
  assert.equal(first.url, real.url, 'a real word match outranks letters hidden inside another word')

  const arabic = { title: 'والذكاء الاصطناعي', url: 'https://example.org/ai', snippet: 'حول الذكاء الاصطناعي', siteName: 'example.org' }
  const unrelated = { title: 'الطقس اليوم', url: 'https://example.org/weather', snippet: 'الطقس', siteName: 'example.org' }
  const [top] = webSearch.mergePools([[unrelated], [arabic]], 'الذكاء الاصطناعي')
  assert.equal(top.url, arabic.url, 'Arabic clitics (و الذكاء) still match the term')
})

test('webSearch: canonical URLs fold AMP variants and tracking flags', () => {
  assert.equal(
    webSearch.normalizeCanonicalUrl('https://example.com/news/post/amp?utm_source=x'),
    'https://example.com/news/post',
    'the /amp suffix is the same page'
  )
  assert.equal(
    webSearch.normalizeCanonicalUrl('https://example.com/news/post?amp=1'),
    'https://example.com/news/post',
    'amp=1 is a variant flag'
  )
  assert.equal(
    webSearch.normalizeCanonicalUrl('https://google.com/amp/s/www.example.com/news/post'),
    'https://example.com/news/post',
    'the Google AMP cache unwraps to the original URL'
  )
})

test('webSearch: domain diversity caps one host and the same title on one domain is merged', () => {
  const make = (path, title) => ({ title, url: `https://example.org/${path}`, snippet: `Snippet ${path}`, siteName: 'example.org' })
  const pools = [[make('a', 'React guide'), make('b', 'React guide'), make('c', 'React guide'), make('d', 'React guide')]]
  const merged = webSearch.mergePools(pools, 'react guide')
  assert.ok(merged.length <= 3, 'no more than MAX_PER_DOMAIN pages from one host')
  assert.equal(new Set(merged.map((hit) => hit.title)).size, merged.length, 'the same title on one domain appears once')
})
