#!/usr/bin/env node
/**
 * bench-frame.mjs — v2.9.1 (القياس قبل/بعد لمسار ترجمة إطار SSE).
 *
 * يقيس نفس العمل مرتين على نفس البيانات، بنفس العملية ونفس العتاد:
 *   legacy — النسخة القديمة: JSON.parse + JSON.stringify لكل إطار غير [DONE].
 *   current — النسخة الحالية: مسار سريع بلا تحليل عند غياب "model".
 *
 * ويقيس كذلك كلفة معيد التأطير SSEReframer وحده، وكلفة الوحدة كاملة
 * (reframe + translate) لكل بايت. لا شبكة ولا نموذج ولا مفتاح — قياس
 * CPU صرف قابل للتكرار.
 *
 * التشغيل: node scripts/bench-frame.mjs [numberOfRuns]
 * المخرجات: p50 و p95 بالمللي ثانية، ومتوسط الميكروثانية لكل إطار.
 */
import { performance } from 'node:perf_hooks'

import { loadUnit } from '../tests/unit-build.mjs'

const RUNS = Number(process.argv[2] ?? 15)
const { SSEReframer, translateModelFrame } = await loadUnit('worker/src/sseReframe')
const GEMO = 'Gemo-2.7'
const UPSTREAM = 'deepseek-v4.1-flash-1017'

/** نفس نسخة ما قبل التغيير — تُحفظ هنا كمرجع مقارنة فقط. */
const legacyTranslate = (data) => {
  if (!data || data === '[DONE]') return data
  try {
    const frame = JSON.parse(data)
    if (typeof frame.model === 'string') frame.model = GEMO
    return JSON.stringify(frame)
  } catch {
    return data
  }
}

const text = 'هذه دلتا نص عادية من المزوّد تحاكي بثاً حقيقياً للمحادثة، '.repeat(3)
const frames = []
for (let i = 0; i < 20_000; i += 1) {
  const payload =
    i % 10 === 0
      ? { id: `chunk-${i}`, model: UPSTREAM, choices: [{ index: 0, delta: { content: text.slice(0, 40 + (i % 80)) } }] }
      : { choices: [{ index: 0, delta: { content: text.slice(0, 40 + (i % 80)) } }] }
  frames.push(JSON.stringify(payload))
}
frames.push('[DONE]')
const totalBytes = frames.reduce((sum, frame) => sum + frame.length, 0)

const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[at]
}

const time = (fn) => {
  const start = performance.now()
  const out = fn()
  return { ms: performance.now() - start, out }
}

const runCase = (label, fn) => {
  const samples = []
  let sink = 0
  for (let run = 0; run < RUNS; run += 1) {
    const { ms, out } = time(fn)
    sink = out
    samples.push(ms)
  }
  const p50 = percentile(samples, 50)
  const p95 = percentile(samples, 95)
  return {
    label,
    p50,
    p95,
    usPerFrame: (p50 * 1000) / frames.length,
    mbPerSec: totalBytes / 1024 / 1024 / (p50 / 1000),
    sink,
  }
}

const legacy = runCase('legacy translate (parse+stringify لكل إطار)', () => {
  let n = 0
  for (const frame of frames) {
    n += legacyTranslate(frame).length
  }
  return n
})

const current = runCase('current translate (مسار سريع)', () => {
  let n = 0
  for (const frame of frames) {
    n += translateModelFrame(frame, GEMO).length
  }
  return n
})

const reframerOnly = runCase('SSEReframer فقط (بث خام)', () => {
  const reframer = new SSEReframer()
  const stream = frames.slice(0, -1).map((frame) => `data: ${frame}\n\n`).join('')
  let n = 0
  for (const data of reframer.push(stream)) {
    n += data.length
  }
  return n
})

const pipeline = runCase('الوحدة كاملة (reframe + translate)', () => {
  const reframer = new SSEReframer()
  const stream = frames.slice(0, -1).map((frame) => `data: ${frame}\n\n`).join('')
  let n = 0
  for (const data of reframer.push(stream)) {
    n += translateModelFrame(data, GEMO).length
  }
  return n
})

// تحقق من التكافؤ السلوكي قبل عرض الأرقام: المساران يعطيان نفس المخرجات.
for (const frame of frames) {
  const a = legacyTranslate(frame)
  const b = translateModelFrame(frame, GEMO)
  if (a !== b) {
    console.error('PARITY FAILURE on frame:', frame.slice(0, 120))
    process.exit(1)
  }
}

const rows = [legacy, current, reframerOnly, pipeline]
console.log(`frames=${frames.length} bytes=${totalBytes} runs=${RUNS}`)
console.log('case | p50 ms | p95 ms | µs/frame | MB/s')
for (const row of rows) {
  console.log(
    `${row.label} | ${row.p50.toFixed(2)} | ${row.p95.toFixed(2)} | ${row.usPerFrame.toFixed(2)} | ${row.mbPerSec.toFixed(1)}`
  )
}
const gain = ((legacy.p50 - current.p50) / legacy.p50) * 100
console.log(`saved on translate: ${gain.toFixed(1)}% of p50 (${(legacy.p50 - current.p50).toFixed(2)} ms per run)`)
