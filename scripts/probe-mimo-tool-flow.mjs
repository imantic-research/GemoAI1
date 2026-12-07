#!/usr/bin/env node
/**
 * بروكب حي لسلوك بوابة MiMo مع استدعاءات الأدوات النصية — يشخّص من يصدر ماذا:
 *  A) هل تعيد البوابة استدعاء <tool_call> النصي كمحتوى عادي؟
 *  B) هل تفشل في JSON غير المرقأ وتحقن «Invalid input for tool … JSON parsing failed»؟
 *  C) هل تعيد tool_calls منظمة أصلًا في بعض الحالات؟
 * التشغيل: node scripts/probe-mimo-tool-flow.mjs
 */
import { writeFileSync } from 'node:fs'

const BASE = 'https://token-plan-sgp.xiaomimimo.com/v1'
const KEY = 'tp-sj8lku75s0zjurem7e669ral1ept25mltvsicebp4e79r7iu'
const MODEL = 'mimo-v2.6-flash'

const tools = [
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Write content to a file in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to workspace root' },
          content: { type: 'string', description: 'Full file content' },
        },
        required: ['path', 'content'],
      },
    },
  },
]

const run = async (label, userText, maxEvents = 400) => {
  console.log(`\n===== ${label} =====`)
  console.log(`user: ${userText.slice(0, 80)}`)
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'user', content: userText }],
      tools,
      tool_choice: 'auto',
      stream: true,
    }),
  })
  console.log(`HTTP ${res.status}`)
  const raw = await res.text()
  // تفكيك SSE: نجمع content و reasoning_content و tool_calls و finish
  let content = ''
  const toolCalls = {}
  const finishes = []
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    try {
      const json = JSON.parse(payload)
      const choice = json.choices?.[0]
      const delta = choice?.delta ?? {}
      if (typeof delta.content === 'string') content += delta.content
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? 0
        toolCalls[i] = toolCalls[i] ?? { name: '', args: '' }
        if (tc.function?.name) toolCalls[i].name += tc.function.name
        if (tc.function?.arguments) toolCalls[i].args += tc.function.arguments
      }
      if (choice?.finish_reason) finishes.push(choice.finish_reason)
    } catch {
      /* سطر غير JSON */
    }
  }
  console.log(`finish_reason(s): ${finishes.join(',') || 'none'}`)
  const structured = Object.values(toolCalls)
  if (structured.length > 0) {
    console.log(`STRUCTURED tool_calls: ${structured.length}`)
    for (const tc of structured) {
      console.log(`  name=${tc.name}`)
      console.log(`  args(first 220)=${tc.args.slice(0, 220).replace(/\n/g, '\\n')}`)
    }
  } else {
    console.log('STRUCTURED tool_calls: none')
  }
  console.log(`CONTENT length=${content.length}`)
  const marker = /<tool_call>|<function=|Invalid input|JSON parsing/
  if (marker.test(content)) {
    console.log('CONTENT CONTAINS TOOL-CALL TEXT / ERROR ECHO:')
    const idx = content.search(/<tool_call>|<function=|Invalid input/)
    console.log('  ...' + content.slice(Math.max(0, idx - 60), idx + 400).replace(/\n/g, '\\n'))
  }
  writeFileSync(`/tmp/probe-${label}.txt`, raw)
  return { content, structured, finishes }
}

// P1: طلب ملف قطة — نفس طلب المستخدم الفاشل (محتوى HTML بعلامات اقتباس داخلية)
await run('P1-cat-page', 'اصعمل ملف cat page html — ملف كامل وجميل')

// P2: نفس الطلب بالإنجليزية (تكرار السلوك عبر صياغات)
await run('P2-en', 'Create a complete cat page html file in the workspace')

console.log('\nprobe artifacts: /tmp/probe-P1-cat-page.txt /tmp/probe-P2-en.txt')
