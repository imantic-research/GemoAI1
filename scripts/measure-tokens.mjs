/**
 * v1.42.0 Token Diagnostic — measure the REAL token cost of every prompt layer
 * using the app's own official estimator (estimateTextTokens algorithm, verbatim).
 * Extracts constants from source by parsing template literals (no transpile needed).
 */
import { readFileSync } from 'node:fs'

const ROOT = new URL('../src/', import.meta.url)
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8')

// ---- verbatim copy of estimateTextTokens (src/services/agent/tokenEstimate.ts) ----
const estimateTextTokens = (text) => {
  if (!text) return 0
  let ascii = 0, arabic = 0, cjk = 0, other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 128) ascii += 1
    else if (code >= 0x4e00 && code <= 0x9fff) cjk += 1
    else if (code >= 0x0600 && code <= 0x06ff) arabic += 1
    else if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af) ||
             (code >= 0x3400 && code <= 0x4dbf) || (code >= 0xf900 && code <= 0xfaff)) cjk += 1
    else if ((code >= 0x0750 && code <= 0x077f) || (code >= 0x08a0 && code <= 0x08ff) ||
             (code >= 0xfb50 && code <= 0xfdff) || (code >= 0xfe70 && code <= 0xfeff)) arabic += 1
    else other += 1
  }
  return Math.ceil(ascii / 4 + arabic * 0.45 + cjk * 0.9 + other * 0.6)
}

// ---- extract template literals / joined arrays from source ----
const extractTemplate = (src, name) => {
  const re = new RegExp(`const ${name} = \`([\\s\\S]*?)\``, 'm')
  const m = src.match(re)
  return m ? m[1] : null
}
const extractJoined = (src, name) => {
  const re = new RegExp(`const ${name} = \\[([\\s\\S]*?)\\]\\.join`, 'm')
  const m = src.match(re)
  if (!m) return null
  const items = [...m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((x) => x[1].replace(/\\'/g, "'").replace(/\\n/g, '\n').replace(/\\\\/g, '\\'))
  return items.join('\n')
}

const engine = read('services/chat/store/engine.ts')
const policy = read('services/policy/responsePolicy.ts')

const parts = {
  GEMO_CORE_EN: extractTemplate(engine, 'GEMO_CORE_EN'),
  GEMO_CORE_LEAN_EN: extractTemplate(engine, 'GEMO_CORE_LEAN_EN'),
  GEMO_RENDER_CAPABILITY_EN: extractTemplate(engine, 'GEMO_RENDER_CAPABILITY_EN'),
  GEMO_INTERACTIVE_EN: extractJoined(engine, 'GEMO_INTERACTIVE_EN'),
  GEMO_KNOWLEDGE_BOUNDARY_EN: extractTemplate(engine, 'GEMO_KNOWLEDGE_BOUNDARY_EN'),
  GEMO_DESIGN_STANDARDS_EN: extractJoined(engine, 'GEMO_DESIGN_STANDARDS_EN'),
  GEMO_DEV_LOOP_EN: extractJoined(engine, 'GEMO_DEV_LOOP_EN'),
  RESPONSE_POLICY_EN: extractTemplate(policy, 'RESPONSE_POLICY_EN'),
  RESPONSE_POLICY_LEAN_EN: extractTemplate(engine, 'RESPONSE_POLICY_LEAN_EN'),
}

const t = (s) => (s ? estimateTextTokens(s) : 0)
const total = (list) => list.filter(Boolean).reduce((sum, s) => sum + t(s) + 2, 0) // +2 join separator

console.log('===== PROMPT LAYER TOKENS (app official estimator) =====')
for (const [name, text] of Object.entries(parts)) {
  if (text) console.log(`${name.padEnd(32)} ${t(text).toString().padStart(5)} tokens`)
}
const leanSystem = total([parts.GEMO_CORE_LEAN_EN, parts.RESPONSE_POLICY_LEAN_EN])
const leanShape = extractJoined(engine, 'RESPONSE_SHAPE_EN')
const fullSystem = total([
  parts.GEMO_CORE_EN, parts.RESPONSE_POLICY_EN, parts.GEMO_KNOWLEDGE_BOUNDARY_EN,
  parts.GEMO_RENDER_CAPABILITY_EN, parts.GEMO_DESIGN_STANDARDS_EN, parts.GEMO_INTERACTIVE_EN,
])
console.log('--------------------------------------------------------')
console.log(`LEAN system (casual chat turn):  ${leanSystem + t(leanShape) + 4} tokens (incl. simple SHAPE ${t(leanShape)})  [target < 400]`)
console.log(`FULL system (task turn):         ${fullSystem} tokens`)

// ---- simulate a typical Arabic chat request (last 8 messages) ----
const sampleUser = (i) => ['هلا', 'شخبارك؟', 'وش تعرف تسوي؟', 'طيب اشرح لي شي بسيط', 'كيف أستخدم الكود اللي عطيتني؟',
  'مشكور', 'وين ألصقه بالضبط؟', 'تمام جربت واشتغل'][i]
const sampleReply = (i) => ['أهلاً وسهلاً! كيف أقدر أساعدك اليوم؟',
  'بخير الحمد لله، وأنت؟',
  'أساعدك بالكتابة والبرمجة والتصميم والبحث والإجابة عن أسئلتك.',
  'أكيد، أي موضوع تبي أشرحه لك؟',
  'انسخ الكود، الصقه في جلسة جديدة، وابدأ من الخطوة الأولى ثم بانتظار التقرير.',
  'العفو!',
  'ألصقه في بداية الرسالة مباشرة.',
  'ممتاز، خبرني إذا احتجت شي ثاني.'][i]
let histTokens = 0
for (let i = 0; i < 8; i += 1) {
  histTokens += 8 + t(sampleUser(i)) + 8 + t(sampleReply(i))
}
const questionTokens = 8 + t('وين ألصقه بالضبط؟')
console.log('')
console.log('===== TYPICAL ARABIC CHAT REQUEST =====')
console.log(`8 history messages:              ${histTokens} tokens`)
console.log(`current question:                ${questionTokens} tokens`)
console.log(`LEAN total request:              ${leanSystem + t(leanShape) + 4 + histTokens + questionTokens} tokens  (target < 1200)`)
console.log(`with old 16-message cap:         ${leanSystem + t(leanShape) + 4 + histTokens * 2 + questionTokens} tokens`)
