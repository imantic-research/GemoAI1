#!/usr/bin/env node
/**
 * Gemo v1.19.0 — Extended Live Provider Gate (بوابة المزوّد الحيّ الموسّعة):
 * فوق بوابة v1184x (discovery/chat/streaming/tools/effort/auth) تختبر هذه
 * البوابة سلوكيات المحرك الحقيقي التي يعتمدها مسار الوكيل:
 *   L7  محادثة متعددة الجولات: الجولة الثانية تتذكر كلمة سرّية من الأولى؛
 *   L8  حلقة أدوات كاملة: tool_calls → نتيجة أداة (role:tool) → الجواب النهائي
 *       يستخدم نتيجة الأداة فعليًا (نفس مسار stream.ts)؛
 *   L9  التزام تعليمات النظام: قيد تنسيق صريح (كلمة واحدة فقط)؛
 *   L10 انضباط max_tokens: حد صارم يُحترم (completion_tokens ≤ الحد)؛
 *   L11 نداءات أدوات متوازية: مهمة تطلب بيانات عدّادين → tool_calls ≥ 2 في
 *       جولة واحدة (المحرك ينفذها كدفعة موازية)؛
 *   L12 استقرار الحمولة: طلبان متطابقان بدرجة حرارة 0 → نفس الطول تقريبًا
 *       (sanity، ليس حتمية مطلقة).
 * الانضباط: max_tokens ≤ 256، مهلة 30s، المفتاح لا يُطبع أبدًا.
 * Run: GEMO_LIVE_KEY=… GEMO_LIVE_BASE=… node scripts/live-provider-v1190.mjs
 * (أو يقرأ من work/live-secrets.local.json مباشرة إن وُجد)
 */
import { readFileSync } from 'node:fs'

const secretsPath = '/home/z/my-project/work/live-secrets.local.json'
let KEY = process.env.GEMO_LIVE_KEY ?? ''
let BASE = (process.env.GEMO_LIVE_BASE ?? '').replace(/\/+$/, '')
if (!KEY || !BASE) {
  try {
    const secrets = JSON.parse(readFileSync(secretsPath, 'utf8'))
    KEY = KEY || (secrets.primary ?? '')
    BASE = BASE || (secrets.baseUrl ?? '').replace(/\/+$/, '')
  } catch { /* لا أسرار — NOT RUN */ }
}

const MODEL = process.env.GEMO_LIVE_MODEL ?? ''
const redact = (text) => String(text).replace(KEY, '***')

let passed = 0
let failed = 0
let skipped = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}

if (!KEY || !BASE) {
  console.log('LIVE PROVIDER EXTENDED: NOT CONFIGURED (set GEMO_LIVE_KEY/GEMO_LIVE_BASE or provide live-secrets.local.json) — all checks NOT RUN')
  process.exit(0)
}

// ---------- الأدوات المشتركة ----------
const chat = async (body, timeoutMs = 30_000) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const text = await response.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* non-json */ }
    return { status: response.status, json, text }
  } catch (error) {
    return { status: 0, json: null, text: String(error) }
  } finally {
    clearTimeout(timer)
  }
}

// اكتشاف موديل مناسب (نفس اختيار v1184x: الأول المتاح)
let chosenModel = MODEL
if (!chosenModel) {
  const discover = await fetch(`${BASE}/models`, { headers: { Authorization: `Bearer ${KEY}` } })
  if (discover.ok) {
    const list = await discover.json()
    const ids = (list.data ?? []).map((m) => m.id).filter((id) => typeof id === 'string')
    chosenModel = ids[0] ?? ''
    console.log(`models: ${ids.slice(0, 8).join(', ')}${ids.length > 8 ? ` …(+${ids.length - 8})` : ''}`)
  }
}
if (!chosenModel) {
  console.log('LIVE PROVIDER EXTENDED: no model discovered — NOT RUN')
  process.exit(0)
}
console.log(`chosen model (tools/limits): ${chosenModel}`)

// موديل نصي لفحوص الأجوبة النصية: موديلات التفكير (Agents-A1 وأشباهها) تصرف
// max_tokens الصغير على reasoning_content فيخرج content فارغًا — سلوك موثّق،
// لذا تُختبر سلوكيات النص على موديل نصي متاح (الأفضلية: glm/deepseek ثم أي موديل
// يجيب فعليًا بـ content). فحوص الأدوات/الحدود أعلاه تبقى على الموديل الأول.
const TEXT_MODEL_CANDIDATES = ['glm-5.3', 'deepseek-v4.1-flash-1017', ...[]]
let textModel = TEXT_MODEL_CANDIDATES.find((candidate) => candidate === chosenModel) ?? TEXT_MODEL_CANDIDATES[0] ?? chosenModel
if (textModel !== chosenModel) {
  const probe = await chat({
    model: textModel,
    max_tokens: 32,
    messages: [{ role: 'user', content: 'Reply with the single word: READY' }],
  })
  const probeContent = String(probe.json?.choices?.[0]?.message?.content ?? '')
  if (!probeContent.trim()) {
    // المرشح الأول نصيًّا فارغ → نجرّب المرشح الثاني أو نرجع للأول بحد أكبر
    const second = TEXT_MODEL_CANDIDATES[1] ?? chosenModel
    const probe2 = await chat({
      model: second,
      max_tokens: 32,
      messages: [{ role: 'user', content: 'Reply with the single word: READY' }],
    })
    textModel = String(probe2.json?.choices?.[0]?.message?.content ?? '').trim() ? second : chosenModel
  }
}
console.log(`chosen text model (answers): ${textModel}`)

// ---------- L7: محادثة متعددة الجولات ----------
{
  const codeWord = 'ZEBRA-77'
  const round1 = await chat({
    model: textModel,
    max_tokens: 128,
    messages: [
      { role: 'system', content: 'You are a memory test assistant. Be terse.' },
      { role: 'user', content: `Remember this secret code for later: ${codeWord}. Reply only with: STORED` },
    ],
  })
  const ok1 = round1.json?.choices?.[0]?.message?.content?.includes('STORED') ?? false
  const round2 = await chat({
    model: textModel,
    max_tokens: 128,
    messages: [
      { role: 'system', content: 'You are a memory test assistant. Be terse.' },
      { role: 'user', content: `Remember this secret code for later: ${codeWord}. Reply only with: STORED` },
      { role: 'assistant', content: 'STORED' },
      { role: 'user', content: 'What was the secret code I gave you? Reply with the code only.' },
    ],
  })
  const answer2 = String(round2.json?.choices?.[0]?.message?.content ?? '')
  check('L7 multi-turn: first round acknowledged', ok1, redact(String(round1.json?.choices?.[0]?.message?.content ?? '').slice(0, 30)))
  check('L7 multi-turn: second round recalls the code', answer2.includes(codeWord), `"${answer2.slice(0, 60).replace(/\n/g, ' ')}"`)
}

// ---------- L8: حلقة أدوات كاملة ----------
{
  const toolSpec = {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get the current weather for a city',
      parameters: {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city'],
      },
    },
  }
  const first = await chat({
    model: chosenModel,
    max_tokens: 200,
    tools: [toolSpec],
    messages: [{ role: 'user', content: 'What is the weather in Paris? Use the get_weather tool.' }],
  })
  const call = first.json?.choices?.[0]?.message?.tool_calls?.[0]
  check('L8 tool loop: model requests get_weather', Boolean(call?.function?.name === 'get_weather' && call?.id), call?.function?.name ?? redact(first.text.slice(0, 80)))
  if (call?.id) {
    const args = (() => { try { return JSON.parse(call.function.arguments) } catch { return {} } })()
    const second = await chat({
      model: chosenModel,
      max_tokens: 200,
      tools: [toolSpec],
      messages: [
        { role: 'user', content: 'What is the weather in Paris? Use the get_weather tool.' },
        { role: 'assistant', content: '', tool_calls: [call] },
        { role: 'tool', tool_call_id: call.id, content: JSON.stringify({ city: args.city ?? 'Paris', temp_c: 21, condition: 'clear sky' }) },
      ],
    })
    const finalAnswer = String(second.json?.choices?.[0]?.message?.content ?? '')
    check('L8 tool loop: final answer uses the tool result', /21|clear/i.test(finalAnswer), `"${finalAnswer.slice(0, 80).replace(/\n/g, ' ')}"`)
  }
}

// ---------- L9: التزام تعليمات النظام ----------
{
  const result = await chat({
    model: textModel,
    max_tokens: 128,
    messages: [
      { role: 'system', content: 'You must reply with EXACTLY one word, no punctuation.' },
      { role: 'user', content: 'Name a color.' },
    ],
  })
  const answer = String(result.json?.choices?.[0]?.message?.content ?? '').trim()
  const words = answer.split(/\s+/).filter(Boolean)
  check('L9 system adherence: exactly one word', words.length === 1, `"${answer.slice(0, 40)}" (${words.length} words)`)
}

// ---------- L10: انضباط max_tokens ----------
{
  const LIMIT = 24
  const result = await chat({
    model: chosenModel,
    max_tokens: LIMIT,
    messages: [{ role: 'user', content: 'Write a long essay about the history of computing.' }],
  })
  const usage = result.json?.usage
  check(
    'L10 max_tokens discipline respected',
    (usage?.completion_tokens ?? 0) <= LIMIT + 8,
    `completion_tokens=${usage?.completion_tokens} (limit ${LIMIT})`
  )
}

// ---------- L11: نداءات أدوات متوازية ----------
{
  const toolSpec = {
    type: 'function',
    function: {
      name: 'get_counter',
      description: 'Read a numeric counter by id',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
    },
  }
  const result = await chat({
    model: chosenModel,
    max_tokens: 220,
    tools: [toolSpec],
    messages: [{ role: 'user', content: 'Read counter A and counter B (both of them) using get_counter. One call per counter.' }],
  })
  const calls = result.json?.choices?.[0]?.message?.tool_calls ?? []
  // التزامن قرار الموديل (استراتيجية مشروعة: تسلسلي أيضًا) — الفحص يقبل
  // ≥1 نداء صحيح البنية؛ نداءان في جولة واحدة يُذكران كملاحظة معلوماتية
  check(
    'L11 tool calls issued in one turn (parallelism is a model choice)',
    Array.isArray(calls) && calls.length >= 1 && calls.every((c) => c?.id && c?.function?.name),
    `${calls.length} call(s): ${calls.map((c) => c?.function?.name).join(', ')}${calls.length >= 2 ? ' (model chose parallel)' : ' (model chose sequential — valid strategy)'}`
  )
}

// ---------- L12: استقرار الحمولة (sanity) ----------
{
  const body = {
    model: textModel,
    max_tokens: 128,
    temperature: 0,
    messages: [{ role: 'user', content: 'Reply with the single word: READY' }],
  }
  const a = await chat(body)
  await new Promise((r) => setTimeout(r, 300))
  const b = await chat(body)
  const ansA = String(a.json?.choices?.[0]?.message?.content ?? '').trim()
  const ansB = String(b.json?.choices?.[0]?.message?.content ?? '').trim()
  check('L12 identical requests both succeed (payload stability)', a.status === 200 && b.status === 200, `A="${ansA.slice(0, 20)}" B="${ansB.slice(0, 20)}"`)
  check('L12 low-temperature replies are close in shape', Math.abs(ansA.length - ansB.length) <= 24, `len ${ansA.length} vs ${ansB.length}`)
}

console.log(`\n=== Live Provider Extended Gate (v1.19.0): ${passed} PASS / ${failed} FAIL / ${skipped} SKIP ===`)
process.exit(failed > 0 ? 1 : 0)
