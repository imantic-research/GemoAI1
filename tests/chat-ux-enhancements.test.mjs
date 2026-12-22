import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('messageEnhancements: turn scrubber extraction ignores assistant messages and truncates cleanly', async () => {
  const mod = await import('../src/components/messages/messageEnhancements.ts')
  const turns = mod.extractUserTurns([
    { id: 'u1', role: 'user', content: '  First   question   here  ' },
    { id: 'a1', role: 'assistant', content: 'Answer 1' },
    { id: 'u2', role: 'user', content: '', files: [{ name: 'notes.pdf' }] },
    { id: 'u3', role: 'user', content: 'A'.repeat(120) },
  ])
  assert.equal(turns.length, 3)
  assert.equal(turns[0].label, 'First question here')
  assert.equal(turns[1].label, 'notes.pdf')
  assert.ok(turns[2].label.endsWith('…'))
  assert.ok(turns[2].label.length <= mod.TURN_PREVIEW_MAX_CHARS)
})

test('messageEnhancements: long user message fold triggers on line count or character count', async () => {
  const mod = await import('../src/components/messages/messageEnhancements.ts')
  assert.equal(mod.shouldFoldUserMessage('Short question'), false)
  assert.equal(mod.shouldFoldUserMessage('line\n'.repeat(11).trim()), false)
  assert.equal(mod.shouldFoldUserMessage('line\n'.repeat(12)), true)
  assert.equal(mod.shouldFoldUserMessage('x'.repeat(720)), true)
})

test('messageEnhancements: huge paste converts to file with smart extension detection', async () => {
  const mod = await import('../src/components/messages/messageEnhancements.ts')
  assert.equal(mod.shouldConvertPasteToFile('small text'), false)
  const longLines = Array.from({ length: 160 }, (_, i) => `row ${i}`).join('\n')
  assert.equal(mod.shouldConvertPasteToFile(longLines), true)

  assert.equal(mod.detectPastedFileMeta('{"a": 1, "b": 2}').ext, 'json')
  assert.equal(mod.detectPastedFileMeta('<!doctype html><html></html>').ext, 'html')
  assert.equal(mod.detectPastedFileMeta('def hello(x):\n  return x').ext, 'py')
  assert.equal(mod.detectPastedFileMeta('interface Foo { id: string }').ext, 'ts')
  assert.equal(mod.detectPastedFileMeta('# Title\n\nBody paragraph').ext, 'md')
  assert.equal(mod.detectPastedFileMeta('plain log line\nanother line').ext, 'txt')

  const created = mod.createPastedTextFile('{"ok":true}\n', 1700000000000)
  assert.ok(created.name.endsWith('.json'))
  assert.equal(created.lines, 2)
  assert.equal(created.file.size, 12)
})

test('messageEnhancements: queued draft preview combines text and attachment count', async () => {
  const mod = await import('../src/components/messages/messageEnhancements.ts')
  assert.equal(mod.previewQueuedDraft('  Follow   up  ', 0), 'Follow up')
  assert.equal(mod.previewQueuedDraft('Check this', 2), 'Check this · +2')
  assert.equal(mod.previewQueuedDraft('', 1), '1 attachment')
  assert.equal(mod.previewQueuedDraft('', 3), '3 attachments')
  assert.equal(mod.previewQueuedDraft('', 0), '')
})

test('UI wiring: all 5 Google AI 2026 upgrades respect motion-off and preserve existing contracts', () => {
  const msgList = read('src/components/messages/MessageList.tsx')
  const userMsg = read('src/components/messages/UserMessage.tsx')
  const userCss = read('src/components/messages/UserMessage.module.css')
  const scrubberCss = read('src/components/messages/TurnScrubber.module.css')
  const sessionCss = read('src/components/session/SessionView.module.css')
  const welcomeCss = read('src/components/session/Welcome.module.css')
  const chatInput = read('src/components/chatInput/ChatInput.tsx')
  const chatInputCss = read('src/components/chatInput/ChatInput.module.css')

  assert.ok(msgList.includes('<TurnScrubber'), 'TurnScrubber mounted in MessageList')
  assert.ok(scrubberCss.includes('body.motion-off'), 'TurnScrubber obeys motion-off')
  assert.ok(userMsg.includes('data-turn-id={message.id}'), 'UserMessage exposes turn anchor')
  assert.ok(userMsg.includes('shouldFoldUserMessage'), 'UserMessage auto-folds long prompts')
  assert.ok(userCss.includes('var(--dsw-specific-bubble)'), 'Fold mask blends into active bubble token')
  assert.ok(sessionCss.includes('overflow: hidden'), 'SessionView keeps overflow: hidden')
  assert.ok(sessionCss.includes('sessionViewEnter') && sessionCss.includes('body.motion-off'), 'SessionView has motion-safe transition')
  assert.ok(welcomeCss.includes('var(--message-list-max-width)'), 'Welcome composer width matches SessionView')
  assert.ok(chatInput.includes('createPastedTextFile'), 'ChatInput converts huge pastes to file attachments')
  assert.ok(chatInput.includes('previewQueuedDraft') && chatInput.includes('queuedSendNow'), 'Queued send bar supports live preview and Send now')
  assert.ok(chatInputCss.includes('body.motion-off') && chatInputCss.includes('.queuedBtn'), 'Queue buttons obey motion-off')
})
