#!/usr/bin/env node
/**
 * R5 TTFT live probe — قياس حقيقي لزمن أول كلمة على واجهة OpenAI المتوافقة.
 *
 * يقيس ثلاثة أشياء على مفتاح GEMO_TEST_KEY (من البيئة فقط — لا يُخزَّن ولا يُطبع):
 * 1) TTFT بارد: بادئة prompt مختلفة عن كل ما قبله (لا كاش بادئة).
 * 2) TTFT دافئ: نفس البادئة الثابتة (prompt prefix caching) — الوعد الأساسي
 *    لإعادة ترتيب compose: ثابت أولاً/ديناميكي أخيراً.
 * 3) يعيد استخدام prompt النظام الحقيقي المشكَّل من compose.ts نفسه
 *    (عبر unit-build) — لا prompt مُلفَّق.
 *
 * Usage: GEMO_TEST_KEY=... node scripts/ttft_probe.mjs [--model glm-5.3] [--runs 3]
 */
import { performance } from 'node:perf_hooks'
import { buildAndGet } from './unit-build.mjs'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
  clear() {
    this.store.clear()
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : fallback
}
const MODEL = argOf('--model', 'glm-5.3')
const RUNS = Number(argOf('--runs', '3'))
const BASE_URL = 'https://discovery-api.intern-ai.org.cn/v1'
const KEY = process.env.GEMO_TEST_KEY

if (!KEY) {
  console.error('GEMO_TEST_KEY env var required')
  process.exit(1)
}

const { prompt } = await buildAndGet()
const { composeSystemPrompt } = prompt

const systemPromptFor = (toolCount) =>
  composeSystemPrompt({
    responseShape: 'detailed',
    model: { id: MODEL, contextTokens: 128000, maxOutputTokens: 8192, vision: false },
    toolNames: Array.from({ length: toolCount }, (_, i) => `tool_${i}`),
    toolsEnabled: true,
    injectedContextTokens: 900,
    budgetTokens: 16000,
  }).text

/** زمن أول حدث محتوى في تدفق SSE (ms) */
const ttftOf = async (messages) => {
  const started = performance.now()
  const response = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages,
      stream: true,
      max_tokens: 60,
    }),
  })
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status}: ${await response.text().catch(() => '')}`.slice(0, 200))
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let firstTokenMs = null
  let sawFirstByte = false
  let firstByteMs = null
  outer: while (true) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    if (!sawFirstByte) {
      sawFirstByte = true
      firstByteMs = performance.now() - started
    }
    buffer += decoder.decode(value, { stream: true })
    let nl
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line.startsWith('data:')) {
        continue
      }
      const data = line.slice(5).trim()
      if (data === '[DONE]') {
        break outer
      }
      try {
        const chunk = JSON.parse(data)
        const delta = chunk.choices?.[0]?.delta
        if (delta && (delta.content || delta.reasoning_content)) {
          firstTokenMs ??= performance.now() - started
        }
      } catch {
        // chunks الحفّية تُتجاهل
      }
    }
  }
  await reader.cancel().catch(() => {})
  return { firstByteMs, firstTokenMs }
}

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

const warmPrompt = systemPromptFor(3)
const COLD_PROMPTS = [
  // بادئات مختلفة تماماً عن warm — تحطيم أي كاش بادئة
  `You are a historical archivist. ${'U'.repeat(2000)}`,
  `You are a marine biologist. ${'V'.repeat(2000)}`,
  `You are a railway engineer. ${'W'.repeat(2000)}`,
]

const cold = []
const warm = []
let coldPromptIndex = 0
for (let run = 0; run < RUNS; run += 1) {
  // بارد أولاً (بادئة فريدة لكل جولة) ثم دافئ (نفس بادئة compose الثابتة)
  const coldMessages = [
    { role: 'system', content: COLD_PROMPTS[coldPromptIndex % COLD_PROMPTS.length] },
    { role: 'user', content: 'Reply with the single word: ok' },
  ]
  coldPromptIndex += 1
  const coldResult = await ttftOf(coldMessages)
  cold.push(coldResult.firstTokenMs)

  const warmMessages = [
    { role: 'system', content: warmPrompt },
    { role: 'user', content: 'Reply with the single word: ok' },
  ]
  const warmResult = await ttftOf(warmMessages)
  warm.push(warmResult.firstTokenMs)
  await new Promise((resolve) => setTimeout(resolve, 300))
}

console.log(
  JSON.stringify(
    {
      model: MODEL,
      runs: RUNS,
      promptChars: warmPrompt.length,
      ttftColdMs: { median: median(cold), all: cold.map((ms) => Math.round(ms)) },
      ttftWarmMs: { median: median(warm), all: warm.map((ms) => Math.round(ms)) },
      note: 'cold = unique system prefix per run (no prefix cache); warm = the real composed Gemo system prompt with its stable static prefix, repeated across calls so the provider can reuse the cached prefix. Same network conditions, back to back.',
    },
    null,
    2
  )
)
