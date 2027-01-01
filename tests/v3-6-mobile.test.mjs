#!/usr/bin/env node
// v3.6.0 contract tests — «تخطيط الهاتف مكسور بالكامل» root fixes + «تحسينات تكلم»
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { transformSync } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const loadTs = async (rel) => {
  const { code } = transformSync(read(rel), { loader: 'ts', format: 'esm', target: 'node20' })
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}

test('v3.6.0: tables wrap to the card instead of never wrapping; toolbar is in flow; scroll edge fades', () => {
  const css = read('src/components/markdown/markdown.css')
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')
  const tableRule = strip(css.match(/\.ds-markdown table \{[^}]*\}/s)?.[0] ?? '')
  assert.ok(tableRule.includes('width: auto;'), 'table uses shrink-to-fit auto layout so cells wrap on phones')
  assert.ok(!tableRule.includes('max-content'), 'width: max-content (the root cause of clipped tables) is gone')
  assert.ok(tableRule.includes('min-width: 100%;'), 'small tables still fill the card')
  const card = css.match(/\.markdown-table-card \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(card.includes('flex-direction: column'), 'card is a column: toolbar row above the scroll area')
  const actions = css.match(/\.markdown-table-actions \{[^}]*\}/s)?.[0] ?? ''
  assert.ok(!/position: absolute/.test(actions), 'toolbar no longer overlays the header cells')
  assert.ok(actions.includes('align-self: flex-end'), 'toolbar sits at the inline end above the table')
  const mobile = css.slice(css.indexOf('@media (max-width: 640px)'))
  assert.ok(!mobile.includes('max-width: 72vw'), 'the 72vw mobile cell cap (wider than the screen) is gone')
  assert.ok(css.includes(".markdown-table-wrapper[data-overflow='end']"), 'scrollable trailing edge fades')
  assert.ok(/table code \{[^}]*white-space: nowrap/s.test(css), 'identifiers inside cells stay on one line; the table scrolls instead')
  assert.ok(css.includes('.markdown-table-wrapper:dir(rtl)[data-overflow'), 'fade mirrors for RTL (dir="auto") content')
  assert.ok(/@media \(hover: none\), \(max-width: 640px\) \{\s*\.markdown-table-actions \{\s*opacity: 1/.test(css), 'toolbar is visible on touch')
  const tsx = read('src/components/markdown/MarkdownAstRenderer.tsx')
  assert.ok(tsx.includes('useTableScrollEdges'), 'table tracks its scroll edges')
  assert.ok(tsx.includes('data-overflow={overflow}'), 'edges are published to CSS')
  assert.ok(tsx.includes('Math.abs(el.scrollLeft)'), 'edge detection is direction-agnostic (RTL scrollLeft sign)')
})

test('v3.6.0: thinking-only turn shows one header (no nested "Thought process" trigger)', () => {
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  assert.ok(timeline.includes('bare={isThinkingOnly}'), 'thinking-only rows render bare')
  assert.ok(/if \(bare\) \{[\s\S]*?<Reasoning isStreaming=\{active\} open onOpenChange=\{\(\) => \{\}\}>/.test(timeline), 'bare row keeps the Reasoning provider (cap, fade, tail pinning)')
})

test('v3.6.0: phone touch targets — composer hit slop, 40px message actions, 44px code buttons, distinct auto-send voice label', () => {
  const composer = read('src/components/chatInput/ChatInput.module.css')
  const mobileBlock = composer.slice(composer.indexOf('@media not all and (min-width: 768px)'))
  assert.ok(/\.plusButton::after,\s*\.voiceButton::after,\s*\.sendButton::after \{[^}]*inset: -4px/s.test(mobileBlock), 'composer circle controls get a 44px hit ring')
  const actions = read('src/components/messages/AssistantMessage.module.css')
  assert.ok(/@media \(pointer: coarse\) \{[\s\S]*?\.actions button \{\s*width: 40px;\s*height: 40px;/.test(actions), 'message actions are 40px with 44px centres on touch')
  const code = read('src/components/markdown/CodeBlock.module.css')
  assert.ok(/@media \(max-width: 640px\) \{[\s\S]*?\.actionButton \{\s*width: 44px;\s*height: 44px;/.test(code), 'code block buttons are 44px on phones')
  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  assert.ok(chatInput.includes("aria-label={t('voiceInputAutoSend')}"), 'the auto-send voice button has its own label')
  assert.ok(!/aria-label=\{t\('voiceInput'\)\}/.test(chatInput), 'the auto-send button no longer reuses the mic label')
  assert.ok(read('src/components/chatInput/VoiceButton.tsx').includes(": t('voiceInput')"), 'the dictation mic keeps the plain "Voice input" label')
  assert.ok(read('src/i18n/en.ts').includes("voiceInputAutoSend: 'Voice input — sends automatically'"))
})

test('v3.6.0 «تحسينات تكلم»: read-aloud detects the real content language (Japanese, Korean, Cyrillic, Turkish, …)', async () => {
  const speech = await loadTs('src/services/speech/browserSpeech.ts')
  const detect = speech.detectSpeechLang
  assert.equal(detect('مرحبا بك في تطبيق جيمو، كيف يمكنني مساعدتك اليوم؟'), 'ar-SA')
  assert.equal(detect('これは日本語の文章です。読み上げのテストをしています。'), 'ja-JP')
  assert.equal(detect('안녕하세요, 오늘 날씨가 좋습니다.'), 'ko-KR')
  assert.equal(detect('这是一段中文文本，用于测试朗读功能。'), 'zh-CN')
  assert.equal(detect('Привет, как дела? Это тест озвучки.'), 'ru-RU')
  assert.equal(detect('Merhaba, bugün nasılsın? Bu bir sesli okuma testi.'), 'tr-TR')
  assert.equal(detect('Hola, ¿cómo estás? Mañana será otro día.'), 'es-ES')
  assert.equal(detect('The composer keeps one column on phones.'), 'en-US')
  const src = read('src/services/speech/browserSpeech.ts')
  assert.ok(src.includes('synth.resume()'), 'Chrome paused-after-cancel state is cleared before speaking')
  assert.ok(src.includes('utterance.rate = 2'), 'owner-ordered double speech speed is untouched')
})
