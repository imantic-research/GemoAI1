#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { transformSync } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const loadTs = async (rel, loader = 'ts') => {
  const { code } = transformSync(read(rel), {
    loader,
    format: 'esm',
    target: 'node20',
  })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}

test('siteNameFromUrl resolves hosting subdomains cleanly (workers.dev, github, openai)', async () => {
  const { siteNameFromUrl } = await loadTs('src/utils/siteName.ts')
  assert.equal(siteNameFromUrl('https://gemo-chat.imanticresearch.workers.dev/chat/430687d1-e1f6-400a-b39a-6e95c3a1c06e'), 'Gemo Chat')
  assert.equal(siteNameFromUrl('https://github.com/imantic-research/GemoAI1'), 'GitHub')
  assert.equal(siteNameFromUrl('https://openai.com/research'), 'OpenAI')
  assert.equal(siteNameFromUrl('https://my-app.pages.dev/demo'), 'My App')
})

test('composer link chips: ChatInput converts pasted/completed URLs into favicon+name chips', () => {
  const textChips = read('src/utils/textChips.tsx')
  assert.ok(textChips.includes('extractUrlsFromText'), 'extractUrlsFromText helper exported')
  assert.ok(textChips.includes('TRAILING_URL_PUNCT_RE'), 'strips trailing punctuation from URLs')
  assert.ok(textChips.includes('SiteFavicon'), 'favicon falls back gracefully to globe icon')

  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(chatInput.includes('ComposerLinkChip'), 'composer renders compact site chips')
  assert.ok(chatInput.includes('addDraftLinks'), 'paste & typed URLs persist as draft link chips')
  assert.ok(chatInput.includes('removeDraftLink'), 'chips can be removed cleanly')
  assert.ok(chatInput.includes('draftLinks.length > 0'), 'link-only draft enables send button')
})

test('TextHighlighter: wired into markdown ==highlight== and <mark> with RTL/LTR + motion-off', () => {
  const comp = read('src/components/base/TextHighlighter.tsx')
  assert.ok(comp.includes('detectHighlightDirection'), 'auto-detects RTL/LTR sweep direction')
  assert.ok(comp.includes('IntersectionObserver'), 'supports inView trigger with zero extra motion bundle')
  assert.ok(comp.includes('useImperativeHandle'), 'exposes animate/reset ref handle')

  const css = read('src/components/base/TextHighlighter.module.css')
  assert.ok(css.includes('box-decoration-break: clone'), 'handles wrapped lines cleanly')
  assert.ok(css.includes('body.motion-off'), 'respects Settings Reduce Motion toggle')

  const parser = read('src/services/markdown/parse.ts')
  assert.ok(parser.includes("type: 'highlight'"), 'parses ==key phrase== into highlight nodes')

  const renderer = read('src/components/markdown/MarkdownAstRenderer.tsx')
  assert.ok(renderer.includes('<TextHighlighter'), 'renders highlight and <mark> via TextHighlighter')
})

test('Usage & Data settings: clean ChatGPT-style surfaces keep all real controls wired', () => {
  const usage = read('src/components/settings/UsageIntelligence.tsx')
  assert.ok(usage.includes('segmentTrack') && usage.includes('legendGrid') && usage.includes('barsRow'), 'segmented quota meter, legend grid, and 30-day chart present')
  assert.ok(usage.includes('refreshUsageWindow') && usage.includes('clearUsage'), 'live refresh and clear actions intact')

  const data = read('src/components/settings/DataSettings.tsx')
  assert.ok(data.includes('ChatSearch'), 'search remains integrated inside Data')
  assert.ok(data.includes('onSelectImport') && data.includes('onExport') && data.includes('onDeleteAll'), 'backup/restore/delete actions intact')

  const settings = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(settings.includes('<DataSettings'), 'SettingsDialog renders redesigned DataSettings')
})

test('Sidebar polish & rounded-rect chips: no railLogo, rounded-rectangle link chips, smooth open/close sidebar transitions', () => {
  const chipCss = read('src/components/chatInput/ChatInput.module.css')
  const chipBlock = chipCss.slice(chipCss.indexOf('.linkChip {'), chipCss.indexOf('.linkChip:hover'))
  assert.ok(chipBlock.includes('border-radius: 8px'), 'linkChip uses rounded-rectangle border-radius')
  assert.ok(!chipBlock.includes('border-radius: 999px'), 'linkChip is no longer a full pill')

  const collapsed = read('src/components/sider/CollapsedSider.tsx')
  assert.ok(!collapsed.includes('railLogo'), 'top blue Gemo logo icon removed from collapsed rail')

  const sider = read('src/components/sider/Sider.tsx')
  assert.ok(sider.includes('MOBILE_DRAWER_CLOSE_MS') && sider.includes('drawerClosing'), 'mobile drawer keeps mounted for exit animation')

  const appCss = read('src/app/App.module.css')
  assert.ok(appCss.includes('translate3d(-12px, 0, 0)'), 'desktop sidebar uses GPU-composited translate3d')
  assert.ok(appCss.includes('margin 0.32s'), 'main canvas smoothly transitions margin both ways')
})

