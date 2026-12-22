#!/usr/bin/env node
// Round 11 contract tests — v0.8.0: الخلفية المنقطة في Beta mood، تميمة
// Gemo نهار/ليل بلا تأثيرات، مصدر واحد لمدة التفكير، أسماء مخرجات موحّدة،
// أنيميشن صندوق الكود مع اختبار انحدار أثناء البث، وسكربت bump واحد.
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const exists = (rel) => existsSync(resolve(root, rel))

test('v0.8.0: الخلفية المنقطة دائمة بعد v2.3 (لا مفتاح تفعيل) ومتكاملة مع الثيمات', () => {
  assert.ok(exists('src/components/session/DottedBackground.tsx'), 'DottedBackground component required')
  const tsx = read('src/components/session/DottedBackground.tsx')
  assert.ok(!tsx.includes('useIconMood'), 'v2.3: no icon mood gate — the layer is unconditional')
  assert.ok(tsx.includes('aria-hidden'), 'decorative layer is hidden from assistive tech')

  const css = read('src/components/session/DottedBackground.module.css')
  assert.ok(css.includes('radial-gradient'), 'halftone dots via radial-gradient')
  assert.ok(css.includes('background-size: 11px 11px'), '11px dot grid from the new design')
  assert.ok(css.includes('rgba(29, 31, 32, 0.904)'), 'requested dark pattern fallback')
  assert.ok(css.includes('rgba(255, 255, 255, 0.712)'), 'requested light dot fallback')
  assert.ok(css.includes('--dsw-alias-bg-base') && css.includes('--dsw-alias-label-primary'), 'pattern follows theme tokens')
  assert.ok(css.includes('body.motion-off') && css.includes('.reduceMotion'), 'reduce motion hides the pattern')
  assert.ok(css.includes('display: none'), 'reduce motion removes the decorative layer')
  const dotsRules = css.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.ok(!dotsRules.includes('100vw'), 'dots never use viewport width (they escaped into the sidebar)')
  assert.ok(dotsRules.includes('inset: 0') && css.includes('width: 100%'), 'dots follow the chat column only')

  const welcome = read('src/components/session/Welcome.tsx')
  assert.ok(welcome.includes('<DottedBackground />'), 'welcome screen renders the layer')
  const welcomeCss = read('src/components/session/Welcome.module.css')
  assert.ok(welcomeCss.includes('z-index: 1'), 'content sits above the dotted layer')
})

test('v0.8.0: تميمة Gemo بلا أي تأثير', () => {
  assert.ok(exists('src/components/session/GemoMascot.tsx'), 'GemoMascot component required')
  const mascot = read('src/components/session/GemoMascot.tsx')
  // v-next — «حدّث الأيقونة في كل مكان»: علامة Gemo الجديدة (سكوائر بملامح
  // السحابة) في نسختين لكل ثيم — بلا أي تأثير فوق أي منهما.
  assert.ok(!mascot.includes('night'), 'no hour-based variant, the switch is the app theme')
  assert.ok(mascot.includes('mark-light.png') && mascot.includes('mark-dark.png'), 'theme-precise light+dark art of the same character')
  assert.ok(mascot.includes('<img'), 'rendered as images, not redrawn/re-styled art')
  assert.ok(exists('src/assets/brand/mark-light.png'), 'light art asset exists')
  assert.ok(exists('src/assets/brand/mark-dark.png'), 'dark art asset exists')
  assert.ok(!exists('src/assets/brand/gemo-wizard-light.png') && !exists('src/assets/brand/gemo-wizard-dark.png'), 'old wizard art deleted from the roots')

  const welcome = read('src/components/session/Welcome.tsx')
  assert.ok(!welcome.includes('isNightHour'), 'no hour-based variant switch')
  assert.ok(!welcome.includes('gemo-mascot-animated'), 'animated webp mascot removed')
  assert.ok(!welcome.includes('greetingSparkle'), 'sparkle removed')

  const css = read('src/components/session/Welcome.module.css')
  assert.ok(!css.includes('mascot-float'), 'float animation removed')
  assert.ok(!css.includes('mascot-sparkle'), 'sparkle animation removed')
  assert.ok(!css.includes('drop-shadow'), 'glow/shadow removed from the mascot')
  // v0.8.1 — العلامة الصغيرة تحت التحية أُزيلت (كانت داخل الإطار الأحمر)
  assert.ok(!css.includes('.titleMark'), 'small face mark under the greeting removed')
})

test('v0.8.0: مصدر واحد لمدة التفكير', () => {
  const activity = read('src/services/chat/activity.ts')
  assert.ok(activity.includes('export const thinkingSpanMs'), 'single duration helper exported')
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  assert.ok(timeline.includes('thinkingSpanMs(step.blocks)'), 'thinking row uses the shared helper')
  assert.ok(!timeline.includes('.reverse()\n    .find((block) => block.endedAt'), 'local duplicate calculation removed')
  const shared = read('src/components/messages/timeline/shared.tsx')
  assert.ok(shared.includes('formatDurationMs('), 'shared formatter delegates to the one formatter')
})

test('v0.8.0: أسماء المخرجات موحّدة (output / errorOutput) وبأسلوب أسهل', () => {
  const view = read('src/services/chat/view.ts')
  assert.ok(view.includes('export const executionOutputs'), 'view layer owns the naming')
  assert.ok(view.includes('errorOutput'), 'unified error name')
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  assert.ok(timeline.includes('executionOutputs(detail, errorText)'), 'timeline reads the unified names')
  assert.ok(!timeline.includes('const stdout = redactSecrets'), 'old stdout local removed')
  const i18n = read('src/i18n/en.ts')
  assert.ok(i18n.includes("timelineOutputStdout: 'Output:'"), 'label: Output:')
  assert.ok(i18n.includes("timelineOutputStderr: 'Error:'"), 'label: Error:')
})

test('v0.8.0: صندوق الكود يظهر بأنيميشن مرة واحدة ولا ينحدر أثناء البث', () => {
  const css = read('src/components/markdown/CodeBlock.module.css')
  assert.ok(css.includes('animation: cb-in'), 'mount animation on the block')
  assert.ok(css.includes('@keyframes cb-in'), 'keyframes defined')
  assert.ok(css.includes('body.motion-off'), 'single motion switch disables it')

  // انحدار البث: الصندوق يُركَّب مرة واحدة بمفتاح ثابت (index) ويبقى memo،
  // فلا يُعاد تركيبه مع كل حرف ولا تتكرر الحركة.
  const renderer = read('src/components/markdown/MarkdownAstRenderer.tsx')
  assert.ok(renderer.includes('<CodeBlock\n              key={index}'), 'stable key by node position')
  assert.ok(renderer.includes('loading={loading}'), 'streaming flag passed down')
  const block = read('src/components/markdown/CodeBlock.tsx')
  assert.ok(block.includes('export const CodeBlock = memo('), 'CodeBlock stays memoized')
  assert.ok(block.includes('data-slot="code-block"'), 'stable slot marker for styles and tests')
})

test('v0.8.0: لا console.log في الخدمات + سكربت bump واحد', () => {
  const services = [
    'src/services/chat/view.ts',
    'src/services/chat/activity.ts',
    'src/services/tools/core/executor.ts',
    'src/services/api/client.ts',
  ]
  for (const rel of services) {
    assert.ok(!read(rel).includes('console.log'), `${rel} must not log to the console`)
  }

  assert.ok(exists('scripts/bump.mjs'), 'bump script required')
  const bump = read('scripts/bump.mjs')
  assert.ok(bump.includes("'package.json'") && bump.includes("'package-lock.json'"), 'updates both manifests')
  assert.ok(bump.includes('CHANGELOG.md'), 'updates the changelog')
  assert.ok(bump.includes("'tag'") && bump.includes('v${version}'), 'creates the git tag')
  const pkg = JSON.parse(read('package.json'))
  assert.ok(pkg.scripts.bump === 'node scripts/bump.mjs', 'npm run bump wired')
})
