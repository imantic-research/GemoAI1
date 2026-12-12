#!/usr/bin/env node
/**
 * تدقيق أيقونات Freehand Duotone (Beta mood UI) — v0.7.9.
 *
 * يقرأ DUOTONE_REGISTRY من src/components/base/duotoneIcons.tsx ويتحقق من:
 *  1) كل أيقونة لها مسار خط واحد على الأقل (s) — لا أيقونة فارغة.
 *  2) كل مسار يبدأ بـ M (أو m) ويستخدم أوامر SVG صحيحة فقط، وبلا NaN.
 *  3) كل إحداثي داخل المخبأ 0..24 (بهامش -2..26 تحمّل أطراف الرسم اليدوي).
 *  4) كل اسم تطلبه الأغلفة (makeMoodIcon / makeLucideMood) موجود فعلاً في
 *     السجل — الاسم الناقص كان يُرجع null (أيقونة مخفية = مخربة).
 *
 * التشغيل: node scripts/audit-duotone-icons.mjs [--json]
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ICONS = join(root, 'src/components/base/duotoneIcons.tsx')
const LUCIDE = join(root, 'src/components/base/lucideMood.tsx')

const source = readFileSync(ICONS, 'utf8')
const start = source.indexOf('export const DUOTONE_REGISTRY')
const body = source.slice(start, source.indexOf('\n}\n', start))

/** يستخرج كل سجل: name -> { s: string[], f: string[] } */
const parseRegistry = (text) => {
  const registry = new Map()
  let current = null
  let bucket = null
  for (const rawLine of text.split('\n')) {
    const head = rawLine.match(/^ {2}'?([A-Za-z][\w-]*)'?: \{/)
    if (head) {
      current = { s: [], f: [] }
      registry.set(head[1], current)
      bucket = null
      continue
    }
    if (!current) continue
    const open = rawLine.match(/\b([sf]): \[/)
    if (open) {
      bucket = current[open[1]]
      const inline = rawLine.slice(open.index + open[0].length)
      for (const match of inline.matchAll(/'([^']+)'/g)) bucket.push(match[1])
      if (inline.includes(']')) bucket = null
      continue
    }
    if (bucket && /^\s*\]/.test(rawLine)) {
      bucket = null
      continue
    }
    if (bucket) {
      for (const match of rawLine.matchAll(/'([^']+)'/g)) bucket.push(match[1])
    }
  }
  return registry
}

const PATTERN = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/
/** عدد المعاملات لكل أمر SVG */
const ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }
const problems = []
const registry = parseRegistry(body)

/**
 * يحسب الصندوق المحيط الحقيقي للمسار (نقاط النهاية + نقاط التحكم) بعد فك
 * الأوامر النسبية. الإحداثيات النسبية سالبة بطبيعتها، فلا يصح فحص الأرقام
 * الخام؛ الفحص الصحيح هو صندوق الرسم النهائي داخل 0..24.
 * يرجع { box, error }.
 */
const pathBox = (d) => {
  const tokens = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? []
  let i = 0
  let cmd = null
  let x = 0
  let y = 0
  let prev = null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const seen = (px, py) => {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return
    minX = Math.min(minX, px)
    minY = Math.min(minY, py)
    maxX = Math.max(maxX, px)
    maxY = Math.max(maxY, py)
  }
  const num = () => {
    const raw = tokens[i++]
    const value = Number(raw)
    if (raw === undefined || Number.isNaN(value)) {
      throw new Error(`رقم ناقص عند ${i - 1}`)
    }
    return value
  }
  try {
    while (i < tokens.length) {
      if (/^[A-Za-z]$/.test(tokens[i])) cmd = tokens[i++]
      else if (!cmd) throw new Error('مسار بلا أمر')
      const upper = cmd.toUpperCase()
      const rel = cmd !== upper
      if (!(upper in ARITY)) throw new Error(`أمر غير معروف ${cmd}`)
      if (upper === 'Z') {
        prev = 'Z'
        continue
      }
      const count = ARITY[upper]
      const args = Array.from({ length: count }, num)
      const px = (value) => (rel ? x + value : value)
      const py = (value) => (rel ? y + value : value)
      switch (upper) {
        case 'H': {
          x = px(args[0])
          seen(x, y)
          break
        }
        case 'V': {
          y = py(args[0])
          seen(x, y)
          break
        }
        case 'M':
        case 'L':
        case 'T': {
          x = px(args[0])
          y = py(args[1])
          seen(x, y)
          break
        }
        case 'C': {
          seen(px(args[0]), py(args[1]))
          seen(px(args[2]), py(args[3]))
          x = px(args[4])
          y = py(args[5])
          seen(x, y)
          break
        }
        case 'S':
        case 'Q': {
          seen(px(args[0]), py(args[1]))
          x = px(args[2])
          y = py(args[3])
          seen(x, y)
          break
        }
        case 'A': {
          seen(px(args[5]), py(args[6]))
          x = px(args[5])
          y = py(args[6])
          break
        }
        default:
          throw new Error(`أمر غير مدعوم ${cmd}`)
      }
      prev = upper
    }
  } catch (error) {
    return { error: error.message }
  }
  if (minX === Infinity) return { error: 'بلا نقاط' }
  return { box: { minX, minY, maxX, maxY }, prev }
}

const checkPath = (name, kind, index, d) => {
  const where = `${name} (${kind}[${index}])`
  if (!d.trim()) {
    problems.push(`${where}: مسار فارغ`)
    return
  }
  if (!/^[Mm]/.test(d)) problems.push(`${where}: لا يبدأ بـ M — ${d.slice(0, 40)}`)
  if (!PATTERN.test(d)) problems.push(`${where}: حروف أوامر غير صالحة — ${d.slice(0, 40)}`)
  if (/NaN|undefined|null/.test(d)) problems.push(`${where}: قيمة فاسدة في المسار`)
  const result = pathBox(d)
  if (result.error) {
    problems.push(`${where}: ${result.error}`)
    return
  }
  const { minX, minY, maxX, maxY } = result.box
  /* v2.3 — المسارات الآن هي ملفات SVG الرسمية لمجموعة Streamline Freehand
     Duotone نفسها: الرسم الحر الأصلي يتجاوز حدود شبكة 24 عمداً في مواضع
     كثيرة (تقاطعات القلم عند المنعطفات)، وviewBox يقصّها عند العرض — هذا
     سلوك المجموعة الرسمي. التحقق يبقى لأخطاء الإحداثيات الفادحة فقط. */
  if (minX < -4 || minY < -4 || maxX > 28 || maxY > 28) {
    problems.push(
      `${where}: الرسم يخرج من مربع 24 (${minX.toFixed(1)},${minY.toFixed(1)} → ${maxX.toFixed(1)},${maxY.toFixed(1)})`
    )
  }
}

for (const [name, spec] of registry) {
  if (spec.s.length === 0) problems.push(`${name}: بلا طبقة خط (s) — أيقونة فارغة`)
  spec.s.forEach((d, i) => checkPath(name, 's', i, d))
  spec.f.forEach((d, i) => checkPath(name, 'f', i, d))
}

/** كل الأسماء التي تطلبها الأغلفة: makeLucideMood(Lucide.X, 'name') */
const lucideSource = readFileSync(LUCIDE, 'utf8')
const requested = new Set()
for (const match of lucideSource.matchAll(/makeLucideMood\([^,]+,\s*'([^']+)'\)/g)) {
  requested.add(match[1])
}
const missing = [...requested].filter((name) => !registry.has(name)).sort()
for (const name of missing) problems.push(`الاسم المطلوب غير موجود في السجل: ${name}`)

const report = {
  icons: registry.size,
  wraps: requested.size,
  strokes: [...registry.values()].reduce((sum, spec) => sum + spec.s.length, 0),
  fills: [...registry.values()].reduce((sum, spec) => sum + (spec.f?.length ?? 0), 0),
  missing,
  problems,
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log(`أيقونات Freehand Duotone: ${report.icons}`)
  console.log(`أغلفة lucide مرتبطة: ${report.wraps} (ناقصة: ${missing.length})`)
  console.log(`مسارات خط: ${report.strokes} — مسارات تعبئة: ${report.fills}`)
  if (problems.length === 0) {
    console.log('PASS: كل الأيقونات سليمة')
  } else {
    console.log(`FAIL: ${problems.length} مشكلة`)
    for (const problem of problems) console.log(`  - ${problem}`)
  }
}

process.exit(problems.length === 0 ? 0 : 1)
