#!/usr/bin/env node
/**
 * Gemo v1.43.0 — acceptance gate (source-level, no build needed):
 *   Token economy (12K/message root fix):
 *     1. LEAN system prompt < 400 tokens (no skills baseline)
 *     2. History hard caps: LEAN 8 / chat FULL 10 / agent 24 + DeepSeek cap
 *     3. Skill budget tiers: compact pack (400/2400) in LEAN, 6000 chat FULL,
 *        engineSettings budget for agent turns
 *     4. max_tokens = 8192 on the main request (>= 4000 bar)
 *     5. No "be concise" short-answer bias in any prompt layer
 *   UI unification (Manus reference):
 *     6. ONE model selector: old settings/ModelSelector.tsx deleted, zero imports
 *     7. Top selector sits inline-start (beside sidebar) in session header + welcome
 *     8. DeepThink + Effort unified inside the top selector menu
 *     9. Welcome page: «Welcome to Gemo» title + lucide capability cards + stagger
 *        entry animation
 *    10. Skills page icons come from lucide-react (no hand-drawn path table)
 * Run: node scripts/test-v143.mjs
 * Optional live check: node scripts/test-v143.mjs --live (measures MiMo prompt_tokens)
 */
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const src = (rel) => readFileSync(resolve(root, rel), 'utf8')
const engine = src('src/services/chat/store/engine.ts')
const integrations = src('src/services/integrations/store.ts')
const stream = src('src/services/chat/store/stream.ts')
const selectorTop = src('src/components/session/ModelSelectorTop.tsx')
const selectorTopCss = src('src/components/session/ModelSelectorTop.module.css')
const sessionView = src('src/components/session/SessionView.tsx')
const welcome = src('src/components/session/Welcome.tsx')
const welcomeCss = src('src/components/session/Welcome.module.css')
const iconTile = src('src/components/plugins/IconTile.tsx')
const en = src('src/i18n/en.ts')
const zh = src('src/i18n/zh.ts')

// ---------- official multilingual estimator (verbatim) ----------
const estimateTextTokens = (text) => {
  if (!text) return 0
  let ascii = 0
  let arabic = 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 128) ascii += 1
    else if (code >= 0x4e00 && code <= 0x9fff) cjk += 1
    else if (code >= 0x0600 && code <= 0x06ff) arabic += 1
    else other += 1
  }
  return Math.ceil(ascii / 4 + arabic * 0.45 + cjk * 0.9 + other * 0.6)
}

const template = (source, name) => source.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\``))?.[1] ?? ''

console.log('=== Gemo v1.43.0 acceptance gate ===')

// 1. LEAN baseline < 400 tokens (core + policy + simple shape, no skills)
const GEMO_CORE_LEAN_EN = template(engine, 'GEMO_CORE_LEAN_EN')
const RESPONSE_POLICY_LEAN_EN = template(engine, 'RESPONSE_POLICY_LEAN_EN')
const SHAPE_SIMPLE =
  engine.match(/simple: '(RESPONSE SHAPE[^']*)'/)?.[1] ?? ''
const leanTotal = estimateTextTokens(GEMO_CORE_LEAN_EN + RESPONSE_POLICY_LEAN_EN + SHAPE_SIMPLE)
check('LEAN system baseline < 400 tokens', leanTotal > 0 && leanTotal < 400, `${leanTotal} tokens`)

// 2. History hard caps
check('LEAN history cap = 8', /LEAN_HISTORY_MESSAGES = 8/.test(engine))
check('chat FULL history cap = 10', /CHAT_FULL_HISTORY_MESSAGES = 10/.test(engine))
check('agent history cap = 24', /AGENT_TURN_HISTORY_MESSAGES = 24/.test(engine))
check(
  'historyCap selected by lean / agent / chat (engine)',
  /const historyCap = lean\s*\?\s*LEAN_HISTORY_MESSAGES\s*:\s*isAgentTurn\s*\?\s*AGENT_TURN_HISTORY_MESSAGES\s*:\s*CHAT_FULL_HISTORY_MESSAGES/.test(
    engine
  )
)
check('DeepSeek path history capped at 10', /prepared\.history\.length > 10 \? prepared\.history\.slice\(-10\)/.test(stream))
check('earlier-rounds extractive summary still injected', /summarizeEarlierRounds\(/.test(engine))

// 3. Skill budget tiers
check('getSkillPromptCompact exists (integrations)', /export const getSkillPromptCompact/.test(integrations))
check('compact pack caps 400 chars/skill', /PER_SKILL_CHARS = 400/.test(integrations))
check('compact pack caps 2400 total', /TOTAL_CHARS = 2_400/.test(integrations))
check('LEAN path injects compact skill pack (not names)', /const compactSkills = getSkillPromptCompact\(\)/.test(engine))
check('LEAN no longer injects name-only list', !/skillNames\.join\(', '\)/.test(engine))
check('getSkillPrompt accepts maxTotalChars', /options\?\.maxTotalChars \?\? getEngineSettings\(\)\.skillPromptBudget/.test(integrations))
check('chat FULL skill budget = 6000', /CHAT_SKILL_PROMPT_BUDGET = 6_000/.test(engine))
check('agent turns keep engineSettings skill budget', /getSkillPrompt\(opts\?\.developmentLoop === true \? undefined : \{ maxTotalChars: CHAT_SKILL_PROMPT_BUDGET \}\)/.test(engine))

// 4. max_tokens
check('main request max_tokens = 8192', /MAX_OUTPUT_TOKENS = 8192/.test(engine))

// 5. no short-answer bias
const promptLayers = [GEMO_CORE_LEAN_EN, RESPONSE_POLICY_LEAN_EN, template(engine, 'GEMO_CORE_EN')]
for (const [i, layer] of promptLayers.entries()) {
  check(`prompt layer ${i + 1} free of "be concise"`, !/be concise/i.test(layer))
}

// 6. ONE selector
check('old settings/ModelSelector.tsx deleted', !existsSync(resolve(root, 'src/components/settings/ModelSelector.tsx')))
check('old selector CSS deleted', !existsSync(resolve(root, 'src/components/settings/ModelSelector.module.css')))

// 7. selector inline-start (beside sidebar)
// v1.45.0（用户命令 «اسم جلسه خليها فقط تضهر لي موجوده في سايد با ر»）：
// 会话标题退出顶栏 —— 头部只挂 selector（+ 专家徽章 / Files），标题只活在侧栏。
check(
  'session header mounts selector inline-start (title removed to sidebar)',
  /<ModelSelectorTop \/>\s*\n\s*\{persona \? \(/.test(sessionView) &&
    !/styles\.titleAfterSelector/.test(sessionView)
)
check('welcome positions selector inline-start', /insetInlineStart: 16/.test(welcome))
check('welcome no longer positions selector inline-end', !/insetInlineEnd: 16/.test(welcome))
check('menu opens align start (left-anchored card)', /align: 'start' as Align/.test(selectorTop))
check('menu transform-origin follows left anchor', /transform-origin: top left/.test(selectorTopCss))

// 8. DeepThink + Effort unified in top selector
check('DeepThink row in top selector (Brain icon + toggle)', /BrainIcon/.test(selectorTop) && /setThinking\(!thinking\)/.test(selectorTop))
check('honest unsupported state for thinking', /modelThinkingUnsupported/.test(selectorTop))
check('Effort panel inside top selector', /setModelEffort\(active\.id, currentId/.test(selectorTop))
check('effort panel only when thinking ON + supported', /thinking && thinkingSupported && supportedEfforts\.length > 0/.test(selectorTop))
check('keyboard nav over unified rows', /const rows: MenuRow\[\]/.test(selectorTop))

// 9. Welcome page (Manus reference)
check('welcome title key = Welcome to Gemo (en)', /welcomeTitleGemo: 'Welcome to Gemo'/.test(en))
check('welcome title key present (zh)', /welcomeTitleGemo: 'Welcome to Gemo'/.test(zh))
check('welcome renders welcomeTitleGemo', /t\('welcomeTitleGemo'\)/.test(welcome))
check('welcome cards import lucide icons', /from 'lucide-react'/.test(welcome) && /Globe, Presentation, Telescope/.test(welcome))
check('welcome card click fills draft (same pipeline)', /setDraftText\(null, draft\)/.test(welcome))
check('staggered entry animation (mascot/title/cards/composer)', /enterMascot/.test(welcome) && /enterTitle/.test(welcome) && /enterCards/.test(welcome) && /enterComposer/.test(welcome))
check('entry animation rise keyframes defined', /@keyframes welcomeRise/.test(welcomeCss))
check('motion-off kills welcome entry animation', /:global\(body\.motion-off\) \.enterTitle/.test(welcomeCss))

// 10. Skills icons from library
check('IconTile imports lucide-react', /from 'lucide-react'/.test(iconTile))
check('no hand-drawn skill path table left', !/d: 'M8\.7 4\.2/.test(iconTile) && !/ellipses\?/.test(iconTile))
check('SkillIconTile renders lucide Icon component', /<Icon size=\{20\}/.test(iconTile))
check('skill brand colors preserved', /'code-review': \{ color: '#22c55e', Icon: Code2 \}/.test(iconTile))

// welcome card i18n keys
for (const key of ['welcomeCardWebsite', 'welcomeCardSlides', 'welcomeCardResearch', 'welcomeCardImage', 'welcomeCardVideo']) {
  check(`i18n ${key} (en + zh)`, new RegExp(`${key}:`).test(en) && new RegExp(`${key}:`).test(zh))
}

console.log('')
console.log(`passed=${passed} failed=${failed}`)

// ---------- optional live measurement ----------
if (process.argv.includes('--live')) {
  const BASE_URL = 'https://token-plan-sgp.xiaomimimo.com/v1'
  const API_KEY = 'tp-sj8lku75s0zjurem7e669ral1ept25mltvsicebp4e79r7iu'
  const MODEL = 'mimo-v2.6-flash'
  const measure = async (label, messages) => {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({ model: MODEL, messages, max_tokens: 8192, stream: false }),
    })
    const json = await res.json().catch(() => ({}))
    const pt = json.usage?.prompt_tokens
    if (pt === undefined) {
      console.log(`LIVE-ERROR ${label} — ${res.status} ${JSON.stringify(json).slice(0, 120)}`)
      return
    }
    console.log(`LIVE  ${label} — prompt_tokens=${pt}`)
  }
  const leanSystem = [GEMO_CORE_LEAN_EN, RESPONSE_POLICY_LEAN_EN, SHAPE_SIMPLE].join('\n\n')
  const longHistory = []
  for (let i = 0; i < 20; i += 1) {
    longHistory.push({ role: 'user', content: `الرسالة رقم ${i + 1}: ممكن تشرح لي خطوة خطوة كيف أضيف مكون جديد مع أمثلة وتفاصيل أكثر؟` })
    longHistory.push({ role: 'assistant', content: `الخطوة ${i + 1}: أنشئ الملف، صدّر المكون، أضف الاختبارات، وثّق الاستخدام في README.` })
  }
  // chat FULL turn with the NEW 10-message cap applied
  const cappedHistory = longHistory.slice(-10)
  await measure('LEAN fresh «هلا» (< 1200 target)', [{ role: 'system', content: leanSystem }, { role: 'user', content: 'هلا' }])
  await measure(
    'chat FULL turn w/ v1.43 cap (20-round convo → last 10 msgs)',
    [{ role: 'system', content: template(engine, 'GEMO_CORE_EN') }, ...cappedHistory, { role: 'user', content: 'اشرح لي كيف أضيف توجيهاً للمكوّن مع مثال كامل' }]
  )
}

process.exit(failed === 0 ? 0 : 1)
