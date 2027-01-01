#!/usr/bin/env node
// v3.10 contract tests — the ask UI (أمر المالك: «اسئلة في عوض يطلع واجه ask
// ui … طلع في شات هيك أكبر مشكلة — صلحها من policy prompt»).
//
// Two layers, both pinned here:
//  1. PROMPT — the ask contract is absolute: ONE gemo-interactive card is the
//     only question surface; prose questions are named as a format violation
//     with a WRONG/RIGHT contrast (research: negative few-shot examples raise
//     format compliance).
//  2. SAFETY NET — when a model still asks in prose, the deterministic
//     prose-ask detector converts the trailing question block into the same
//     docked card (fence cards always win; the reply text drops the questions;
//     content that merely ends in questions — riddles, interview lists — is
//     left alone).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const strip = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const loadModule = async (entry, tag) => {
  const result = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  })
  const code = result.outputFiles[0].text + (tag ? `\n// instance ${tag}` : '')
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}

const interactive = await loadModule('src/services/chat/interactive.ts', 'ask')

/* -------------------------------------------------------------------------- */
/* Layer 1 — the prompt contract                                               */
/* -------------------------------------------------------------------------- */

test('v3.10 ask prompt: the card is the only question surface, with a WRONG/RIGHT contrast', () => {
  const modules = read('src/services/policy/prompt/modules.ts')
  const ask = /export const ASK_POLICY[\s\S]*?\]\)/.exec(modules)?.[0] ?? ''
  assert.ok(ask.includes('ONLY question surface'), 'the policy names the card as the only surface')
  assert.ok(ask.includes('format violation'), 'prose questions are named as a violation')
  const cards = /export const INTERACTIVE_CARDS[\s\S]*?\]\)/.exec(modules)?.[0] ?? ''
  assert.ok(cards.includes('WRONG'), 'the negative example exists')
  assert.ok(cards.includes('RIGHT:'), 'the positive example exists')
  assert.ok(cards.includes('gemo-interactive'), 'the fence format is still taught')
  const doNot = /export const DO_NOT_LIST[\s\S]*?\]\)/.exec(modules)?.[0] ?? ''
  assert.ok(doNot.includes('only question surface'), 'the prohibition list carries the rule')
  const compose = read('src/services/policy/prompt/compose.ts')
  assert.ok(compose.includes("add('INTERACTIVE_CARDS', INTERACTIVE_CARDS, 6, true)"), 'the module stays essential (never dropped)')
})

/* -------------------------------------------------------------------------- */
/* Layer 2 — the deterministic safety net                                      */
/* -------------------------------------------------------------------------- */

const OWNER_ASK = `تمام! خلني أسألك عشان أفهم بالضبط وش تبي:

**1. وش تقصد بـ "Gemo loop"؟**
- حلقة عمل Gemo كذكاء اصطناعي (كيف يستقبل، يفكر، ينفذ، يتحقق)؟
- ولا feature أو concept معين عندك؟

**2. وش تفضل كخروج؟**
- جدول (Table)؟
- مخطط Mermaid (diagram)؟
- ولا الاثنين؟

**3. أي تفاصيل تبغى تكون فيه؟**
- خطوات معينة؟
- شروط أو قرارات؟
- ولا أبسط شكل ممكن؟

جاوبني وأجهزه لك على طول! 🙌`

test('v3.10 safety net: the owner transcript becomes the question card, questions included', () => {
  const prose = interactive.proseAskOf(OWNER_ASK)
  assert.ok(prose, 'the transcript is detected')
  assert.equal(prose.spec.kind, 'clarify')
  assert.equal(prose.spec.questions.length, 3, 'the three numbered questions become the card questions')
  assert.ok(prose.spec.questions[0].includes('Gemo loop'))
  assert.ok(prose.spec.questions[1].includes('جدول'))
  assert.ok(prose.spec.questions[1].includes('Mermaid'), 'sub-options are folded into their question')
  assert.equal(prose.spec.allowCustom, true)
  // The range covers the question block (the lead-in stays in the reply text).
  assert.ok(OWNER_ASK.slice(prose.range[0]).startsWith('**1.'), 'the range starts at the first question')
  assert.ok(OWNER_ASK.slice(0, prose.range[0]).includes('خلني أسألك'), 'the lead-in stays outside')
  // The card is reachable through the pending-specs helper.
  const specs = interactive.pendingQuestionSpecsOf(OWNER_ASK, { allowProse: true })
  assert.equal(specs.length, 1)
  assert.equal(specs[0].questions.length, 3)
})

test('v3.10 safety net: English asks and the single-block shape are detected too', () => {
  const en = `Sure — let me ask a few things first:

1. What exactly do you mean by "Gemo loop"?
2. Do you prefer a table or a diagram?
3. Any details you want included?

Answer and I'll build it right away!`
  const prose = interactive.proseAskOf(en)
  assert.ok(prose, 'detected with the closing line')
  assert.equal(prose.spec.questions.length, 3)
  assert.equal(prose.spec.questions[1], 'Do you prefer a table or a diagram')

  const plain = `وش تبي بالضبط:
- تصميم جديد؟
- ولا تحسين على القديم؟`
  const two = interactive.proseAskOf(plain)
  assert.ok(two, 'a short two-question ask is detected')
  assert.equal(two.spec.questions.length, 2)
})

test('v3.10 safety net: content that merely ends in questions is left alone', () => {
  const negatives = {
    riddles: `Here are 3 riddles:\n\n1. What has keys but can't open locks?\n2. What gets wetter the more it dries?\n3. What has a head and a tail but no body?\n\nGood luck!`,
    interview: `Interview questions for the senior developer role:\n\n1. What is your experience with distributed systems?\n2. How do you handle production incidents?\n3. Describe a system you designed end to end.`,
    single: 'وش تبي بالضبط؟',
    fenced: '```gemo-interactive\n{"kind":"clarify"}\n```\n1. وش تبي؟\n2. ليش؟',
    withCode: 'Here is the code:\n```js\nconsole.log(1)\n```\n1. Does it work for you?\n2. Or should I change it?',
  }
  for (const [name, markdown] of Object.entries(negatives)) {
    assert.equal(interactive.proseAskOf(markdown), null, `${name} is not an ask`)
  }
  // A long substantive answer (even one ending with two questions) is not an ask:
  // its lead-in exceeds the pure-ask budget.
  const long = `${'The refactor touches three modules and each one needs its own pass. '.repeat(12)}

1. Start with the store layer?
2. Or the UI first?`
  assert.equal(interactive.proseAskOf(long), null, 'a substantive answer is not converted')
})

test('v3.10 safety net: the fence always wins over the prose fallback', () => {
  const both = `Pick one:
\`\`\`gemo-interactive
{"kind":"clarify","question":"Table or diagram?","options":[{"title":"Table"},{"title":"Diagram"}],"allowCustom":true}
\`\`\`
1. Or something else?
2. Tell me more?`
  const specs = interactive.pendingQuestionSpecsOf(both, { allowProse: true })
  assert.equal(specs.length, 1)
  assert.equal(specs[0].question, 'Table or diagram?', 'the model fence is preferred')
  assert.equal(interactive.pendingQuestionSpecsOf(OWNER_ASK, { allowProse: false }).length, 0, 'the fallback is disabled on demand')
})

test('v3.10 safety net: the reply view lifts the questions out of the displayed text', () => {
  const view = strip(read('src/services/chat/view.ts'))
  assert.ok(view.includes('proseAskOf(joined)'), 'the view runs the detector on the joined answer')
  assert.ok(view.includes('!streaming && answerText.length > 0'), 'only settled replies are rewritten')
  assert.ok(view.includes('last.text.endsWith(tail)'), 'the strip is anchored to the reply tail')
  assert.ok(read('src/services/chat/view.ts').includes('النص المخزَّن لا يتغير'), 'the stored text is untouched — the model still sees its questions')

  const session = strip(read('src/components/session/SessionView.tsx'))
  assert.ok(session.includes('pendingQuestionSpecsOf(answerMarkdownOf(lastAssistant)'), 'the dock reads the pending specs')
  assert.ok(session.includes("allowProse: lastAssistant.status === 'done'"), 'the fallback runs for settled replies only')
})

test('v3.10 snow removal: the effort snow is gone from the roots', async () => {
  const { existsSync } = await import('node:fs')
  for (const rel of [
    'src/components/chatInput/ComposerSnowOverlay.tsx',
    'src/components/chatInput/ComposerSnowOverlay.module.css',
    'src/components/chatInput/snowMath.ts',
  ]) {
    assert.equal(existsSync(resolve(root, rel)), false, `${rel} deleted`)
  }
  assert.equal(read('src/components/chatInput/ChatInput.tsx').includes('Snow'), false, 'the composer mounts no snow overlay')
})

test('v3.10 effort redesign: level rows replace the slider', () => {
  const tsx = strip(read('src/components/session/EffortControl.tsx'))
  assert.ok(tsx.includes('role="option"'), 'levels are listbox rows')
  assert.ok(tsx.includes("t('modelEffortAutoHint')"), 'each level carries a one-line hint')
  assert.ok(!tsx.includes('modelEffortReset'), 'the standalone reset stays retired — the Auto row is the reset')
  for (const gone of ['frost', 'flake', 'knob', 'slider', 'TRACK_INSET']) {
    assert.equal(tsx.toLowerCase().includes(gone.toLowerCase()), false, `${gone} removed from the component`)
  }
})
