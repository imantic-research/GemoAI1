#!/usr/bin/env node
/**
 * bench-markdown.mjs — v2.9.1 (R3): كلفة تحليل Markdown أثناء البث.
 *
 * يقيس المسار الحقيقي `toMdAst` (نفس مُحلّل الواجهة) على:
 *   1) مستند مكتمل بأحجام مختلفة (2KB / 10KB / 40KB).
 *   2) محاكاة بث: إعادة تحليل النص المتراكم كل 200 حرف — أي عدد المرات
 *      وقيمة أقصى كلفة لإطار واحد.
 *
 * القياس CPU صرف، بلا شبكة وبلا متصفح. التشغيل:
 *   node scripts/bench-markdown.mjs [runs]
 */
import { performance } from 'node:perf_hooks'

import { loadUnit } from '../tests/unit-build.mjs'

const RUNS = Number(process.argv[2] ?? 20)
const { toMdAst, toMdAstIncremental } = await loadUnit('src/services/markdown/parse')

const block = [
  '## قسم عربي مع عنوان',
  '',
  'فقرة فيها **عريض** و*مائل* و`inline` و[رابط](https://example.com/a) ونص إضافي طويل نسبياً لملء السطر.',
  '',
  '- عنصر أول في القائمة',
  '- عنصر ثانٍ',
  '  - عنصر متداخل',
  '',
  '```ts',
  'export const compute = (input: number) => input * 2',
  'console.log(compute(21))',
  '```',
  '',
  '| العمود أ | العمود ب | العمود ج |',
  '| --- | --- | --- |',
  '| قيمة 1 | قيمة 2 | قيمة 3 |',
  '',
].join('\n')

const makeDoc = (targetBytes) => {
  let doc = ''
  let index = 0
  while (doc.length < targetBytes) {
    doc += `${block}\n<!-- ${(index += 1)} -->\n`
  }
  return doc
}

const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[at]
}

const opts = { sources: undefined, disableLink: false }
const measure = (fn) => {
  const samples = []
  for (let run = 0; run < RUNS; run += 1) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  return { p50: percentile(samples, 50), p95: percentile(samples, 95), samples }
}

console.log(`runs=${RUNS} node=${process.version}`)
for (const size of [2_000, 10_000, 40_000]) {
  const doc = makeDoc(size)
  const { p50, p95 } = measure(() => toMdAst(doc, opts))
  console.log(`full parse ${String(doc.length).padStart(6)} chars | p50 ${p50.toFixed(2)} ms | p95 ${p95.toFixed(2)} ms`)
}

const streamDoc = makeDoc(10_000)
const STEP = 200
const perParse = []
const simStart = performance.now()
for (let end = STEP; end <= streamDoc.length; end += STEP) {
  const start = performance.now()
  toMdAst(streamDoc.slice(0, end), opts)
  perParse.push(performance.now() - start)
}
const simTotal = performance.now() - simStart
const budget24 = perParse.filter((ms) => ms > 24).length
console.log(
  `stream sim ${streamDoc.length} chars step=${STEP} | parses ${perParse.length} | total ${simTotal.toFixed(1)} ms | p50 ${percentile(perParse, 50).toFixed(2)} ms | p95 ${percentile(perParse, 95).toFixed(2)} ms | max ${Math.max(...perParse).toFixed(2)} ms | over 24ms ${budget24}`
)

// ---------------------------------------------------------------------------
// مقارنة صادقة: إعادة تحليل كامل لكل تراكم  vs  تحليل تزايدي (رأس + ذيل).
// التكافؤ يُتحقق أولاً (مواضع مُطبَّعة) — الأرقام بلا معنى إن اختلف الناتج.
// ---------------------------------------------------------------------------
const stripPositions = (node) => {
  const out = { type: node.type }
  if (typeof node.value === 'string') out.value = node.value
  if (typeof node.lang === 'string') out.lang = node.lang
  if (typeof node.checked === 'boolean') out.checked = node.checked
  if (typeof node.ordered === 'boolean') out.ordered = node.ordered
  if (Array.isArray(node.children)) out.children = node.children.map(stripPositions)
  return out
}

const full = []
let cache = null
const incremental = []
for (let end = STEP; end <= streamDoc.length; end += STEP) {
  const prefix = streamDoc.slice(0, end)
  let start = performance.now()
  const reference = toMdAst(prefix, opts)
  full.push(performance.now() - start)

  start = performance.now()
  const result = toMdAstIncremental(prefix, opts, cache)
  cache = result.cache
  incremental.push(performance.now() - start)

  if (JSON.stringify(stripPositions(reference)) !== JSON.stringify(stripPositions(result.ast))) {
    console.error(`PARITY FAILURE at prefix ${end}`)
    process.exit(1)
  }
}
const sum = (list) => list.reduce((total, value) => total + value, 0)
console.log(
  `full reparse      | parses ${full.length} | total ${sum(full).toFixed(1)} ms | p50 ${percentile(full, 50).toFixed(2)} ms | max ${Math.max(...full).toFixed(2)} ms`
)
console.log(
  `incremental       | parses ${incremental.length} | total ${sum(incremental).toFixed(1)} ms | p50 ${percentile(incremental, 50).toFixed(2)} ms | max ${Math.max(...incremental).toFixed(2)} ms`
)
console.log(
  `streaming win     | ${(sum(full) / Math.max(1, sum(incremental))).toFixed(1)}x less CPU across the stream`
)
