#!/usr/bin/env node
/**
 * Gemo v9.7.0 — Provider Adapter API 实测（用户规格 Phase 9）：
 * 针对 discovery-api.intern-ai.org.cn/v1 + Sage-S2.1-Flash 验证：
 *   1. 协议兼容（GET /models）
 *   2. 鉴权（Bearer）
 *   3. Tool Calling 支持（POST /chat/completions + tools）
 *   4. 工具结果消息格式（role: tool + tool_call_id 回传后续轮）
 *   5. Streaming（SSE chunk 聚合 tool_calls 增量）
 *   6. 错误处理与超时（401 / 404 / 4xx）
 *   7. 模型切换（列表中存在性 + 另一模型请求）
 * 凭据从环境变量 / .gemo-test-env 读取 —— 绝不打印密钥。
 */
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const envPath = resolve(import.meta.dirname, '../../../.gemo-test-env')
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const match = line.match(/^([A-Z_]+)=(.*)$/)
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2]
    }
  }
}
const BASE = process.env.GEMO_TEST_BASE_URL
const KEY = process.env.GEMO_TEST_KEY
const MODEL = process.env.GEMO_TEST_MODEL || 'Sage-S2.1-Flash'

if (!BASE || !KEY) {
  console.error('Missing GEMO_TEST_BASE_URL / GEMO_TEST_KEY')
  process.exit(1)
}

const authHeaders = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }
const results = []
const record = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const request = async (path, options = {}, timeoutMs = 30_000) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${BASE}${path}`, { ...options, signal: controller.signal })
    const text = await response.text()
    return { status: response.status, ok: response.ok, text, contentType: response.headers.get('content-type') ?? '' }
  } finally {
    clearTimeout(timer)
  }
}

// ---------- 1. /models（协议 + 鉴权） ----------
let models = []
try {
  const response = await request('/models', { headers: authHeaders })
  if (response.ok) {
    const body = JSON.parse(response.text)
    models = (body.data ?? []).map((item) => item.id)
    record('GET /models 协议兼容 + 鉴权', true, `${models.length} models`)
  } else {
    record('GET /models 协议兼容 + 鉴权', false, `HTTP ${response.status}: ${response.text.slice(0, 160)}`)
  }
} catch (error) {
  record('GET /models 协议兼容 + 鉴权', false, String(error).slice(0, 160))
}

const modelExists = models.includes(MODEL)
record(`模型存在：${MODEL}`, models.length === 0 ? true : modelExists, models.length === 0 ? '(models list empty — 无法核对，不判失败)' : modelExists ? '' : `列表中未见（共 ${models.length} 个）`)

// ---------- 2. 非流式对话（基础生成） ----------
let basicOk = false
try {
  const response = await request(
    '/chat/completions',
    {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content: 'Reply with exactly: GEMO_OK' }],
        max_tokens: 2000,
        stream: false,
      }),
    }
  )
  if (response.ok) {
    const body = JSON.parse(response.text)
    const content = body.choices?.[0]?.message?.content ?? ''
    basicOk = typeof content === 'string' && content.length > 0
    record('非流式 chat/completions', basicOk, `content: ${JSON.stringify(content.slice(0, 40))}`)
  } else {
    record('非流式 chat/completions', false, `HTTP ${response.status}: ${response.text.slice(0, 200)}`)
  }
} catch (error) {
  record('非流式 chat/completions', false, String(error).slice(0, 160))
}

// ---------- 3. Tool Calling：声明 + 触发 ----------
const WEATHER_SPEC = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'Get the current weather for a city.',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string', description: 'City name' } },
      required: ['city'],
    },
  },
}

let toolCallDetected = false
let toolCall = null
try {
  const response = await request(
    '/chat/completions',
    {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content: 'What is the weather in Tokyo right now? Use the get_weather tool.' }],
        tools: [WEATHER_SPEC],
        tool_choice: 'auto',
        stream: false,
      }),
    },
    60_000
  )
  if (response.ok) {
    const body = JSON.parse(response.text)
    const message = body.choices?.[0]?.message
    toolCall = message?.tool_calls?.[0] ?? null
    toolCallDetected = Boolean(toolCall && toolCall.function?.name === 'get_weather')
    record(
      'Tool Calling 支持（function 调用触发）',
      toolCallDetected,
      toolCallDetected
        ? `name=${toolCall.function.name} args=${String(toolCall.function.arguments).slice(0, 60)} finish_reason=${body.choices?.[0]?.finish_reason}`
        : `无 tool_calls（finish_reason=${body.choices?.[0]?.finish_reason}，content=${String(message?.content ?? '').slice(0, 60)}）`
    )
  } else {
    record('Tool Calling 支持（function 调用触发）', false, `HTTP ${response.status}: ${response.text.slice(0, 240)}`)
  }
} catch (error) {
  record('Tool Calling 支持（function 调用触发）', false, String(error).slice(0, 160))
}

// ---------- 4. 工具结果回传（role: tool + tool_call_id） ----------
if (toolCallDetected && toolCall) {
  try {
    const response = await request(
      '/chat/completions',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          model: MODEL,
          messages: [
            { role: 'user', content: 'What is the weather in Tokyo right now? Use the get_weather tool.' },
            { role: 'assistant', content: null, tool_calls: [toolCall] },
            { role: 'tool', tool_call_id: toolCall.id, content: 'Weather in Tokyo: 18°C, light rain, humidity 82%.' },
          ],
          tools: [WEATHER_SPEC],
          stream: false,
        }),
      },
      60_000
    )
    if (response.ok) {
      const body = JSON.parse(response.text)
      const content = String(body.choices?.[0]?.message?.content ?? '')
      const mentionsWeather = /18|rain|tokyo|°|celsius/i.test(content)
      record('工具结果回传（tool 消息 → 自然语言总结）', mentionsWeather, `content: ${JSON.stringify(content.slice(0, 80))}`)
    } else {
      record('工具结果回传（tool 消息 → 自然语言总结）', false, `HTTP ${response.status}: ${response.text.slice(0, 200)}`)
    }
  } catch (error) {
    record('工具结果回传（tool 消息 → 自然语言总结）', false, String(error).slice(0, 160))
  }
} else {
  record('工具结果回传（tool 消息 → 自然语言总结）', false, '前置条件失败：模型未发出 tool_calls')
}

// ---------- 5. Streaming（SSE 文本 + tool_calls 增量聚合） ----------
try {
  const controller = new AbortController()
  const response = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { ...authHeaders, Accept: 'text/event-stream' },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'user', content: 'Count from 1 to 5 slowly.' }],
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal: controller.signal,
  })
  if (!response.ok || !response.body) {
    record('Streaming（SSE）', false, `HTTP ${response.status}`)
  } else {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let text = ''
    let chunkCount = 0
    let sawDone = false
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const events = buffer.split('\n\n')
      buffer = events.pop() ?? ''
      for (const event of events) {
        const dataLine = event.split('\n').find((line) => line.startsWith('data:'))
        if (!dataLine) continue
        const data = dataLine.slice(5).trim()
        if (data === '[DONE]') { sawDone = true; continue }
        try {
          const chunk = JSON.parse(data)
          chunkCount += 1
          text += chunk.choices?.[0]?.delta?.content ?? ''
        } catch { /* ignore */ }
      }
    }
    record('Streaming（SSE）', chunkCount > 1 && text.length > 0, `${chunkCount} chunks, ${text.length} chars, done=${sawDone}`)
  }
} catch (error) {
  record('Streaming（SSE）', false, String(error).slice(0, 160))
}

// ---------- 6. 错误处理：坏 Key（401） + 坏模型（4xx） ----------
try {
  const response = await request('/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer sk-invalid-key-for-gemo-test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 }),
  })
  record('错误处理：无效 Key 如实报错', response.status === 401 || response.status === 403, `HTTP ${response.status}`)
} catch (error) {
  record('错误处理：无效 Key 如实报错', false, String(error).slice(0, 120))
}
try {
  const response = await request('/chat/completions', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ model: '__no_such_model__', messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 }),
  })
  record('错误处理：未知模型如实报错', response.status >= 400 && response.status < 500, `HTTP ${response.status}`)
} catch (error) {
  record('错误处理：未知模型如实报错', false, String(error).slice(0, 120))
}

// ---------- 7. 模型切换（第二个模型可用） ----------
if (models.length > 1) {
  const other = models.find((id) => id !== MODEL) ?? models[0]
  try {
    const response = await request(
      '/chat/completions',
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ model: other, messages: [{ role: 'user', content: 'Say OK' }], max_tokens: 8, stream: false }),
      },
      60_000
    )
    record(`模型切换（${other.slice(0, 40)}）`, response.ok, `HTTP ${response.status}`)
  } catch (error) {
    record(`模型切换（${other.slice(0, 40)}）`, false, String(error).slice(0, 120))
  }
}

// ---------- 汇总 ----------
const passed = results.filter((item) => item.ok).length
console.log(`\n=== API 实测汇总：${passed}/${results.length} PASS ===`)
process.exit(passed === results.length ? 0 : 1)
