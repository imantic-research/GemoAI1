import { readFileSync } from 'node:fs'

const ROOT = new URL('../src/', import.meta.url)
const read = (p) => readFileSync(new URL(p, ROOT), 'utf8')

// ---- verbatim copy of estimateTextTokens (src/services/tools/tokenEstimate.ts) ----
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

const modules = read('services/policy/prompt/modules.ts')
const policy = read('services/policy/responsePolicy.ts')

// v0.9.0 — الوحدات المستقلة في src/services/policy/prompt/modules.ts
const parts = {
  CORE_IDENTITY: extractJoined(modules, 'CORE_IDENTITY'),
  OPERATING_RULES: extractJoined(modules, 'OPERATING_RULES'),
  VERIFY_BEFORE_SEND: extractJoined(modules, 'VERIFY_BEFORE_SEND'),
  INTENT_UNDERSTANDING: extractJoined(modules, 'INTENT_UNDERSTANDING'),
  LANGUAGE_POLICY: extractJoined(modules, 'LANGUAGE_POLICY'),
  TOOL_POLICY: extractJoined(modules, 'TOOL_POLICY'),
  INTERACTIVE_CARDS: extractJoined(modules, 'INTERACTIVE_CARDS'),
  KNOWLEDGE_BOUNDARY: extractJoined(modules, 'KNOWLEDGE_BOUNDARY'),
  MODEL_CAPABILITIES: extractJoined(modules, 'MODEL_CAPABILITIES'),
  CONTEXT_POLICY: extractJoined(modules, 'CONTEXT_POLICY'),
  SAFETY_POLICY: extractJoined(modules, 'SAFETY_POLICY'),
  OUTPUT_FORMAT: extractJoined(modules, 'OUTPUT_FORMAT'),
  DEV_LOOP: extractJoined(modules, 'DEV_LOOP'),
  CLOUD_WORKSPACE: extractJoined(modules, 'CLOUD_WORKSPACE'),
  RESPONSE_POLICY_EN: extractTemplate(policy, 'RESPONSE_POLICY_EN'),
}

const t = (s) => (s ? estimateTextTokens(s) : 0)
const total = (list) => list.filter(Boolean).reduce((sum, s) => sum + t(s) + 2, 0) // +2 join separator

console.log('===== PROMPT LAYER TOKENS (app official estimator) =====')
for (const [name, text] of Object.entries(parts)) {
  if (text) console.log(`${name.padEnd(32)} ${t(text).toString().padStart(5)} tokens`)
}
const leanSystem = total([
  parts.CORE_IDENTITY, parts.OPERATING_RULES, parts.RESPONSE_POLICY_EN, parts.LANGUAGE_POLICY,
  parts.TOOL_POLICY, parts.SAFETY_POLICY, parts.VERIFY_BEFORE_SEND,
])
const leanShape = 60
const fullSystem = total([
  parts.CORE_IDENTITY, parts.OPERATING_RULES, parts.VERIFY_BEFORE_SEND, parts.INTENT_UNDERSTANDING,
  parts.RESPONSE_POLICY_EN, parts.LANGUAGE_POLICY, parts.TOOL_POLICY, parts.INTERACTIVE_CARDS,
  parts.KNOWLEDGE_BOUNDARY, parts.MODEL_CAPABILITIES, parts.CONTEXT_POLICY, parts.SAFETY_POLICY,
  parts.OUTPUT_FORMAT,
])
console.log('--------------------------------------------------------')
console.log(`LEAN system (casual chat turn):  ${leanSystem + leanShape + 4} tokens (incl. simple SHAPE ~${leanShape})`)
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
console.log(`LEAN total request:              ${leanSystem + leanShape + 4 + histTokens + questionTokens} tokens`)
console.log(`budget (default):                ${4000} tokens`)
