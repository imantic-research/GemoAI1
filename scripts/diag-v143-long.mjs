#!/usr/bin/env node
/**
 * Phase 1 continued — prove the 12K-per-message theory:
 * simulate a realistic Chat FULL turn (long history, enabled skills, memory)
 * exactly as engine.ts builds it, and measure live prompt_tokens on MiMo.
 * Run: node scripts/diag-v143-long.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BASE_URL = 'https://token-plan-sgp.xiaomimimo.com/v1'
const API_KEY = 'tp-sj8lku75s0zjurem7e669ral1ept25mltvsicebp4e79r7iu'
const MODEL = 'mimo-v2.6-flash'

const estimateTextTokens = (text) => {
  if (!text) return 0
  let ascii = 0, arabic = 0, cjk = 0, other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 128) ascii += 1
    else if (code >= 0x4e00 && code <= 0x9fff) cjk += 1
    else if (code >= 0x0600 && code <= 0x06ff) arabic += 1
    else other += 1
  }
  return Math.ceil(ascii / 4 + arabic * 0.45 + cjk * 0.9 + other * 0.6)
}

const engineSrc = readFileSync(resolve(root, 'src/services/chat/store/engine.ts'), 'utf8')
const tpl = (name) => engineSrc.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\``))?.[1] ?? ''
const GEMO_CORE_EN = tpl('GEMO_CORE_EN')
const KNOWLEDGE = tpl('GEMO_KNOWLEDGE_BOUNDARY_EN')
const RENDER = tpl('GEMO_RENDER_CAPABILITY_EN')
const designMatch = engineSrc.match(/const GEMO_DESIGN_STANDARDS_EN = \[([\s\S]*?)\]\.join\('\\n'\)/)
const DESIGN = designMatch
  ? designMatch[1].split(',\n').map((l) => l.trim().replace(/^'|'$/g, '').replace(/\\'/g, "'")).filter((l) => l.length > 2).join('\n')
  : ''
const INTERACTIVE = tpl('GEMO_INTERACTIVE_EN')
const SHAPE_DETAILED =
  'RESPONSE SHAPE (this turn): give a complete, well-structured explanation - direct answer first, then context and concrete examples; use Markdown headings and lists where they clarify; end with actionable next steps when relevant.'

// user-enabled skills — realistic example: a style skill + two others (each ~500-800 chars)
const SKILL_PACK = `Active skills (3) — the user enabled these; follow them throughout the conversation:

Claude Style
Respond like Claude: warm, direct, well-structured markdown, bold key points, never robotic.

Code Master
When writing code always include runnable examples, error handling, and explain WHY each decision was made.

Arabic First
Always answer in fluent Modern Standard Arabic unless the user switches language.`

const MEMORY = `USER AND PROJECT CONTEXT FACTS (trusted background notes; apply silently when relevant. NEVER mention, quote, or explain these notes in a reply):
- [preference] The user prefers concise Arabic answers.
- [decision] The team uses React 19 + Vite.
- [workflow] Before pushing, always run the test suite.`

const systemFull = [GEMO_CORE_EN, KNOWLEDGE, RENDER, DESIGN, INTERACTIVE, SHAPE_DETAILED, SKILL_PACK, MEMORY].join('\n\n')

// realistic long conversation: 20 rounds of medium-size Arabic messages (the app
// replays history up to 70% of the 131K window in FULL turns — effectively uncapped)
const history = []
for (let i = 0; i < 20; i += 1) {
  history.push({ role: 'user', content: `الرسالة رقم ${i + 1}: ممكن تشرح لي خطوة الخطوة كيف أضيف مكون جديد للمشروع مع أمثلة وتفاصيل أكثر عن الأفضلية في التنفيذ والاختبار؟` })
  history.push({ role: 'assistant', content: `بالطبع. الخطوة ${i + 1}: أولاً أنشئ الملف داخل مجلد components، ثم صدّر المكون، ثم أضف الاختبارات المناسبة له وتأكد من إضافة الأنماط بأسلوب متسق مع باقي المشروع، وأخيراً وثّق الاستخدام في ملف README حتى يفهم بقية الفريق كيف يستهلك المكون الجديد.` })
}
history.push({ role: 'user', content: 'حسناً، الآن لخص لي كل ما اتفقنا عليه في نقاط مرتبة مع خطة التنفيذ القادمة للأسبوع.' })

const messages = [{ role: 'system', content: systemFull }, ...history]

const res = await fetch(`${BASE_URL}/chat/completions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${API_KEY}` },
  body: JSON.stringify({ model: MODEL, messages, max_tokens: 8192, stream: false }),
})
const json = await res.json().catch(() => ({}))
const est = messages.reduce((s, m) => s + estimateTextTokens(m.content), 0)
console.log('=== long-conversation FULL turn (20 rounds + skills + memory) ===')
if (!res.ok) {
  console.log(`ERROR ${res.status} ${JSON.stringify(json).slice(0, 200)}`)
} else {
  console.log(`est(app)=${est}  prompt_tokens(live)=${json.usage?.prompt_tokens}  completion=${json.usage?.completion_tokens}`)
  console.log('system section est:', {
    core: estimateTextTokens(GEMO_CORE_EN),
    skills: estimateTextTokens(SKILL_PACK),
    memory: estimateTextTokens(MEMORY),
    design: estimateTextTokens(DESIGN),
    interactive: estimateTextTokens(INTERACTIVE),
    render: estimateTextTokens(RENDER),
  })
  console.log('history est:', estimateTextTokens(history.map((m) => m.content).join('\n')))
}
