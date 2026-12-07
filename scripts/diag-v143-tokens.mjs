#!/usr/bin/env node
/**
 * Gemo v1.43.0 — Phase 1 Diagnostic: REAL token measurement against the live
 * MiMo endpoint (same upstream Gemo Cloud proxies). Replicates the exact
 * message assembly the app performs (engine.ts buildOpenAIRequest + stream.ts
 * injections) for four turn archetypes and reports usage.prompt_tokens.
 *
 * Run: node scripts/diag-v143-tokens.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BASE_URL = 'https://token-plan-sgp.xiaomimimo.com/v1'
const API_KEY = 'tp-sj8lku75s0zjurem7e669ral1ept25mltvsicebp4e79r7iu'
const MODEL = 'mimo-v2.6-flash' // live catalog verified (2026-12): flash / pro / pro-ultraspeed

// ---------- official estimator (verbatim from tokenEstimate.ts) ----------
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
    else if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0xf900 && code <= 0xfaff)) cjk += 1
    else if ((code >= 0x0750 && code <= 0x077f) || (code >= 0x08a0 && code <= 0x08ff) || (code >= 0xfb50 && code <= 0xfdff) || (code >= 0xfe70 && code <= 0xfeff)) arabic += 1
    else other += 1
  }
  return Math.ceil(ascii / 4 + arabic * 0.45 + cjk * 0.9 + other * 0.6)
}

// ---------- extract prompt templates verbatim from engine.ts ----------
const engineSrc = readFileSync(resolve(root, 'src/services/chat/store/engine.ts'), 'utf8')
const extractTemplate = (source, name) => {
  const match = source.match(new RegExp(`const ${name} = \`([\\s\\S]*?)\``))
  return match ? match[1] : null
}
const extractJoined = (source, name) => {
  const match = source.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\]\\.join\\('\\\\n'\\)`))
  return match ? match[1].replace(/^'|',\s*$/gm, '').replace(/',\s*'/g, '\n') : null
}
const extractArrayJoin = (source, name) => {
  const match = source.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\]\\s*\\.join\\('\\\\n'\\)`))
  if (!match) return null
  // parse the array literal items (template strings with ${} left as-is)
  const body = match[1]
  const items = []
  const re = /'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g
  let m
  while ((m = re.exec(body)) !== null) {
    items.push((m[1] ?? m[2] ?? '').replace(/\\n/g, '\n').replace(/\\'/g, "'"))
  }
  return items.join('\n')
}

const GEMO_CORE_LEAN_EN = extractTemplate(engineSrc, 'GEMO_CORE_LEAN_EN')
const RESPONSE_POLICY_LEAN_EN = extractTemplate(engineSrc, 'RESPONSE_POLICY_LEAN_EN')
const GEMO_CORE_EN = extractTemplate(engineSrc, 'GEMO_CORE_EN')
const RESPONSE_POLICY_EN = extractTemplate(engineSrc, 'RESPONSE_POLICY_EN')
const GEMO_KNOWLEDGE_BOUNDARY_EN = extractTemplate(engineSrc, 'GEMO_KNOWLEDGE_BOUNDARY_EN')
const RESPONSE_SHAPE = {
  simple: 'RESPONSE SHAPE (this turn): answer directly in 1-3 sentences. No headings, no lists, no preamble.',
  detailed:
    'RESPONSE SHAPE (this turn): give a complete, well-structured explanation - direct answer first, then context and concrete examples; use Markdown headings and lists where they clarify; end with actionable next steps when relevant.',
  technical:
    'RESPONSE SHAPE (this turn): show the actual working code or configuration (never just describe it), explain why it works, include error handling and edge cases, and keep the prose around the code tight.',
}
// joined-array sections (design standards / interactive / render capability)
const designMatch = engineSrc.match(/const GEMO_DESIGN_STANDARDS_EN = \[([\s\S]*?)\]\.join\('\\n'\)/)
const DESIGN = designMatch
  ? designMatch[1]
      .split(',\n')
      .map((line) => line.trim().replace(/^'|'$/g, '').replace(/\\'/g, "'"))
      .filter((line) => line.length > 2)
      .join('\n')
  : ''
const interactiveMatch = engineSrc.match(/const GEMO_INTERACTIVE_EN = `([\s\S]*?)`/)
const INTERACTIVE = interactiveMatch ? interactiveMatch[1] : ''
const renderMatch = engineSrc.match(/const GEMO_RENDER_CAPABILITY_EN = `([\s\S]*?)`/)
const RENDER = renderMatch ? renderMatch[1] : ''

const leanPrompt = (shape) =>
  [GEMO_CORE_LEAN_EN, RESPONSE_POLICY_LEAN_EN, RESPONSE_SHAPE[shape]].filter(Boolean).join('\n\n')
const fullPrompt = (shape) =>
  [GEMO_CORE_EN, RESPONSE_POLICY_EN, GEMO_KNOWLEDGE_BOUNDARY_EN, RENDER, DESIGN, INTERACTIVE, RESPONSE_SHAPE[shape]]
    .filter(Boolean)
    .join('\n\n')

// ---------- Chat-mode tool schema (CHAT_CORE_TOOLS from toolDiscovery.ts, specs from tools.ts) ----------
const discoverySrc = readFileSync(resolve(root, 'src/services/agent/toolDiscovery.ts'), 'utf8')
const chatCoreMatch = discoverySrc.match(/CHAT_CORE_TOOLS[^=]*= \[([\s\S]*?)\]/)
const chatCoreNames = chatCoreMatch
  ? chatCoreMatch[1].match(/'([a-z_]+)'/g)?.map((s) => s.replaceAll("'", '')) ?? []
  : []
// OpenAI tool specs live in tools.ts (TOOL_SPECS)
const toolsSrc = readFileSync(resolve(root, 'src/services/agent/tools.ts'), 'utf8')

/** crude but honest: extract each named spec block from TOOL_SPECS */
const chatToolSchemas = () => {
  const out = []
  for (const name of chatCoreNames) {
    const re = new RegExp(`name: ['"]${name}['"][\\s\\S]*?(?=name: ['"]|\\]\\))`, 'm')
    const m = toolsSrc.match(re)
    if (m) {
      // keep only the JSON-ish schema portion (parameters)
      const block = m[0]
      const paramMatch = block.match(/parameters:\s*(\{[\s\S]*?\})\s*\n\s*\}/)
      out.push({ name, text: paramMatch ? paramMatch[1] : block.slice(0, 1200) })
    }
  }
  return out
}

// ---------- memory context shape (approximation of buildMemoryContext) ----------
const memoryPrompt =
  'USER MEMORY (from previous conversations):\n- The user prefers replies in Arabic.\n- Uses the name Gemo for the assistant.'

// ---------- build the four archetype requests ----------
const historyTurn = (text) => ({ role: 'user', content: text })

const buildRequest = (label, { system, history, question, tools }) => {
  const messages = [{ role: 'system', content: system }, ...history, { role: 'user', content: question }]
  const body = { model: MODEL, messages, max_tokens: 8192, stream: false }
  if (tools && tools.length > 0) body.tools = tools
  const est = messages.reduce((sum, m) => sum + estimateTextTokens(typeof m.content === 'string' ? m.content : ''), 0)
  return { label, body, est }
}

const scenarios = []
// 1. LEAN turn: «هلا» in a fresh chat (no tools, no memory)
scenarios.push(
  buildRequest('LEAN fresh «هلا» (target < 1200)', {
    system: leanPrompt('simple'),
    history: [],
    question: 'هلا',
  })
)
// 2. LEAN turn with 8-message history + memory block
scenarios.push(
  buildRequest('LEAN 8-msg history + memory', {
    system: leanPrompt('simple'),
    history: Array.from({ length: 8 }, (_, i) =>
      i % 2 === 0 ? historyTurn(`رسالة مستخدم رقم ${i + 1} بسيطة`) : { role: 'assistant', content: `رد المساعد رقم ${i + 1} بجملتين قصيرتين.` }
    ),
    question: 'شكراً',
  })
)
// 3. FULL turn: real task (detailed shape + design standards + skills names)
scenarios.push(
  buildRequest('FULL chat task (detailed + standards)', {
    system: fullPrompt('detailed'),
    history: [],
    question: 'اشرح لي كيف تعمل المكونات في React مع مثال كامل',
  })
)
// 4. Chat with silent tools (chat_augmented): FULL + chat tool schemas + memory
const toolDefs = chatToolSchemas().map(({ name, text }) => {
  try {
    return { type: 'function', function: { name, parameters: JSON.parse(text) } }
  } catch {
    return { type: 'function', function: { name, description: text.slice(0, 400), parameters: { type: 'object', properties: {} } } }
  }
})
scenarios.push(
  buildRequest('CHAT + silent tools (chat_augmented) + memory', {
    system: [fullPrompt('detailed'), memoryPrompt].filter(Boolean).join('\n\n'),
    history: [],
    question: 'ابحث لي عن أحدث إصدار من React وحلل مميزاته',
    tools: toolDefs,
  })
)

// ---------- send to MiMo (non-stream for exact usage) ----------
const measure = async (scenario) => {
  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify(scenario.body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    return { label: scenario.label, error: `${res.status} ${JSON.stringify(json).slice(0, 160)}` }
  }
  const usage = json.usage ?? {}
  return {
    label: scenario.label,
    est: scenario.est,
    promptTokens: usage.prompt_tokens ?? null,
    completionTokens: usage.completion_tokens ?? null,
    totalTokens: usage.total_tokens ?? null,
    model: json.model ?? MODEL,
    replyPreview: (json.choices?.[0]?.message?.content ?? '').slice(0, 100),
  }
}

console.log('=== Gemo v1.43.0 Phase 1 — REAL token diagnostic (MiMo live) ===')
console.log(`chat core tools detected: ${chatCoreNames.join(', ') || '(none found — inspect toolContract)'}`)
console.log(`tool schemas parsed: ${toolDefs.length}`)
console.log('')
for (const scenario of scenarios) {
  const result = await measure(scenario)
  if (result.error) {
    console.log(`ERROR  ${result.label} — ${result.error}`)
    continue
  }
  console.log(
    `RESULT ${result.label}\n  est(app)=${result.est}  prompt_tokens(live)=${result.promptTokens}  completion=${result.completionTokens}  model=${result.model}`
  )
}
console.log('')
console.log('--- static section sizes (estimator) ---')
const sections = {
  GEMO_CORE_LEAN_EN: GEMO_CORE_LEAN_EN,
  RESPONSE_POLICY_LEAN_EN: RESPONSE_POLICY_LEAN_EN,
  GEMO_CORE_EN: GEMO_CORE_EN,
  RESPONSE_POLICY_EN: RESPONSE_POLICY_EN,
  KNOWLEDGE_BOUNDARY: GEMO_KNOWLEDGE_BOUNDARY_EN,
  RENDER_CAPABILITY: RENDER,
  DESIGN_STANDARDS: DESIGN,
  INTERACTIVE: INTERACTIVE,
}
for (const [name, text] of Object.entries(sections)) {
  console.log(`${name}: ${text ? estimateTextTokens(text) : 'MISSING (regex failed)'} tokens`)
}
