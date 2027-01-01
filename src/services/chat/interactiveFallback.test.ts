import test from 'node:test'
import assert from 'node:assert/strict'
import { isAskRequested, analyzeTurnIntent } from '../policy/prompt/responseShape.js'
import {
  extractProseQuestionnaire,
  interactiveCardsOf,
  stripProseQuestionnaire,
} from './interactive.js'

const ARABIC_GEMO_LOOP_PROSE = `تمام! خلني أسألك عشان أفهم بالضبط وش تبي:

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

test('isAskRequested detects English, typos, and Arabic ask-me prompts', () => {
  assert.equal(isAskRequested('Aske me'), true)
  assert.equal(isAskRequested('ask me'), true)
  assert.equal(isAskRequested('Ask me clarifying questions first'), true)
  assert.equal(isAskRequested('اسألني'), true)
  assert.equal(isAskRequested('أسألني أسئلة'), true)
  assert.equal(isAskRequested('وجه لي أسئلة'), true)
  assert.equal(isAskRequested('Explain TCP vs UDP'), false)
  assert.equal(isAskRequested('Write a React hook for debouncing'), false)
})

test('analyzeTurnIntent marks ask-me turns with askRequested and avoids simple shape', () => {
  const profile = analyzeTurnIntent('Aske me')
  assert.equal(profile.askRequested, true)
  assert.notEqual(profile.shape, 'simple')
})

test('extractProseQuestionnaire promotes dumped Arabic/English clarifying questions to multi-step spec', () => {
  const match = extractProseQuestionnaire(ARABIC_GEMO_LOOP_PROSE)
  assert.ok(match, 'expected prose questionnaire to be detected')
  assert.equal(match.spec.kind, 'clarify')
  assert.equal(match.spec.steps?.length, 3)
  assert.equal(match.spec.steps?.[0]?.options.length, 2)
  assert.equal(match.spec.steps?.[1]?.options.length, 3)
  assert.equal(match.spec.steps?.[2]?.options.length, 3)
  assert.equal(match.spec.steps?.[0]?.other, true)
  assert.match(match.strippedMarkdown, /تمام! خلني أسألك/)
  assert.match(match.strippedMarkdown, /جاوبني وأجهزه لك على طول/)
  assert.doesNotMatch(match.strippedMarkdown, /\*\*1\. وش تقصد/)

  const cards = interactiveCardsOf(ARABIC_GEMO_LOOP_PROSE, { allowProseFallback: true })
  assert.equal(cards.length, 1)
  assert.equal(cards[0]?.steps?.length, 3)

  assert.equal(interactiveCardsOf(ARABIC_GEMO_LOOP_PROSE, { allowProseFallback: false }).length, 0)
  assert.equal(stripProseQuestionnaire(ARABIC_GEMO_LOOP_PROSE), match.strippedMarkdown)
})

test('extractProseQuestionnaire avoids false positives on normal numbered guides and code blocks', () => {
  const normalGuide = `Here is how to deploy:

1. Install dependencies
- Run npm install
- Check Node version

2. Build the project
- Run npm run build
- Verify dist output`
  assert.equal(extractProseQuestionnaire(normalGuide), null)

  const insideCodeBlock = `\`\`\`md
**1. Which framework?**
- React
- Vue

**2. Which bundler?**
- Vite
- Webpack
\`\`\``
  assert.equal(extractProseQuestionnaire(insideCodeBlock), null)

  const explicitFence = `${ARABIC_GEMO_LOOP_PROSE}

\`\`\`gemo-interactive
{"kind":"clarify","steps":[{"question":"Pick one?","select":"single","options":[{"id":"a","label":"A"},{"id":"b","label":"B"}],"other":true}]}
\`\`\``
  assert.equal(extractProseQuestionnaire(explicitFence), null)
  const cards = interactiveCardsOf(explicitFence)
  assert.equal(cards.length, 1)
  assert.equal(cards[0]?.steps?.length, 1)
})
