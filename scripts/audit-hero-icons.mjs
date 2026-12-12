#!/usr/bin/env node
/**
 * تدقيق أيقونات Heroicons الرسمية — v2.4.
 *
 * يقرأ HERO_REGISTRY من src/components/base/heroIcons.tsx ويقارنها
 * حرفياً بالمسارات الرسمية المُورّدة من حزمة heroicons@2.2.0 المنشورة
 * (Tailwind Labs، MIT — scripts/heroicons-official.json)، ويتحقق من:
 *  1) كل أيقونة في السجل تطابق الحزمة الرسمية بكسلاً ببكسل (بيانات
 *     المسار نفسها بنفس الترتيب).
 *  2) كل اسم يطلبه الأغلفة (lucideMood / iconMood / icons) يحل إلى أيقونة
 *     رسمية — الاسم الناقص يسقط إلى أيقونة مرئية، لا إلى فراغ.
 *  3) كل إحداثي داخل شبكة 24 الرسمية وبلا NaN وبأوامر SVG صحيحة فقط.
 *  4) لا مسار مرسوم يدوياً: أي إدخال لا يطابق الحزمة الرسمية = فشل فوري.
 *
 * التشغيل: node scripts/audit-hero-icons.mjs [--json]
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ICONS = join(root, 'src/components/base/heroIcons.tsx')
const LUCIDE = join(root, 'src/components/base/lucideMood.tsx')
const WRAPPERS = join(root, 'src/components/base/iconMood.tsx')
const LEGACY = join(root, 'src/components/base/icons.tsx')
const OFFICIAL = join(root, 'scripts/heroicons-official.json')

const json = process.argv.includes('--json')
const problems = []
const notes = []

const source = readFileSync(ICONS, 'utf8')

/** يستخرج السجل: name -> { variant, paths: string[] } */
const parseRegistry = (text) => {
  const registry = new Map()
  const entry = / {2}'([\w-]+)': \{ variant: '(outline|solid)', paths: \[\n((?: {6}\{[^}]+\},\n)+) {2}\] \}/g
  let match
  while ((match = entry.exec(text)) !== null) {
    const [, name, variant, body] = match
    const paths = [...body.matchAll(/d: '([^']+)'/g)].map((m) => m[1])
    registry.set(name, { variant, paths })
  }
  return registry
}

const registry = parseRegistry(source)

/** يستخرج خريطة الأسماء البديلة: { duotoneAliases, lucideAliases } */
const parseAliases = (text) => {
  const section = (key) => {
    const start = text.indexOf(`export const ${key} = {`)
    if (start < 0) return {}
    const end = text.indexOf('\n} as const', start)
    const map = {}
    for (const m of text.slice(start, end).matchAll(/'?([\w-]+)'?: '([\w-]+)',/g)) {
      map[m[1]] = m[2]
    }
    return map
  }
  return { duotone: section('DUOTONE_ALIASES'), lucide: section('LUCIDE_ALIASES') }
}

const aliases = parseAliases(source)
const official = JSON.parse(readFileSync(OFFICIAL, 'utf8'))
const officialPaths = { ...official.outline, ...official.solid }

// 1) المطابقة الحرفية مع الحزمة الرسمية
for (const [name, spec] of registry) {
  const expected = officialPaths[name]
  if (!expected) {
    problems.push(`"${name}" ليست في البيانات الرسمية المُورّدة — اسم غير رسمي`)
    continue
  }
  if (spec.paths.length !== expected.length) {
    problems.push(`"${name}": عدد المسارات ${spec.paths.length} ≠ الرسمي ${expected.length}`)
    continue
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (spec.paths[i] !== expected[i]) {
      problems.push(`"${name}" مسار #${i + 1} لا يطابق الحزمة الرسمية حرفياً`)
      break
    }
  }
  if (spec.variant === 'solid' && !(name in official.solid)) {
    problems.push(`"${name}" موسوم solid لكنه ليس من طقم solid الرسمي`)
  }
}
const officialCount = Object.keys(officialPaths).length
notes.push(`مطابقة حرفية: ${registry.size}/${officialCount} أيقونة رسمية (heroicons@${official._source ? '2.2.0' : '?'} )`)

// 2) سلامة مسارات SVG (تبدأ بـM، بلا NaN، أوامر صحيحة فقط) — حدود الشبكة
//    نفسها مضمونة بالمطابقة الحرفية مع الحزمة الرسمية أعلاه، فلا معنى
//    لفحص حدودي منفصل يفهم أقواس القوس نصوصاً كإحداثيات.
const PATTERN = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/
for (const [name, spec] of registry) {
  for (const d of spec.paths) {
    if (!d.startsWith('M') && !d.startsWith('m')) {
      problems.push(`"${name}": المسار لا يبدأ بأمر حركة (M)`)
    }
    if (!PATTERN.test(d)) {
      problems.push(`"${name}": أوامر غير صالحة في المسار`)
    }
    if (/NaN/.test(d)) {
      problems.push(`"${name}": NaN في المسار`)
    }
  }
}

// 3) كل بديل يحل إلى أيقونة موجودة في السجل
for (const [table, label] of [
  [aliases.duotone, 'duotone'],
  [aliases.lucide, 'lucide'],
]) {
  for (const [from, to] of Object.entries(table)) {
    if (!registry.has(to)) {
      problems.push(`بديل ${label} "${from}" يحل إلى "${to}" وهو غير موجود في السجل`)
    }
  }
}

// 4) كل اسم يستدعيه lucideMood / icons.tsx موجود رسمياً
const lucideSource = readFileSync(LUCIDE, 'utf8')
const heroCalls = [...lucideSource.matchAll(/defineHero\('([\w-]+)'\)/g)].map((m) => m[1])
for (const name of heroCalls) {
  if (!registry.has(name)) {
    problems.push(`lucideMood يصدّر "${name}" وهو غير موجود في السجل الرسمي`)
  }
}
if (heroCalls.length === 0) {
  problems.push('lucideMood لا يصدّر أي أيقونة — غُلاف defineHero مفقود')
}

const wrappersSource = readFileSync(WRAPPERS, 'utf8')
if (!wrappersSource.includes('HeroIcon name={name}')) {
  problems.push('أغلفة iconMood لا ترسم HeroIcon — تحقق من makeMoodIcon')
}

const legacySource = readFileSync(LEGACY, 'utf8')
const legacyCalls = [...legacySource.matchAll(/makeMood(?:Props)?Icon\('([\w-]+)'/g)].map((m) => m[1])
for (const name of legacyCalls) {
  if (!registry.has(name) && !(name in aliases.duotone)) {
    problems.push(`icons.tsx يطلب "${name}" وهو غير موجود في السجل أو البدائل`)
  }
}

// 5) الاسم الناقص يسقط إلى أيقونة مرئية
if (!source.includes("FALLBACK_ICON = 'puzzle-piece'")) {
  problems.push('لا يوجد سقوط مرئي للاسم الناقص (FALLBACK_ICON)')
}

if (json) {
  console.log(JSON.stringify({ ok: problems.length === 0, icons: registry.size, problems }, null, 2))
} else {
  for (const note of notes) {
    console.log(`✓ ${note}`)
  }
  if (problems.length === 0) {
    console.log(`✓ ${registry.size} أيقونة Heroicons رسمية — كلها مطابقة بكسلاً ببكسل للحزمة المنشورة`)
  } else {
    console.error(`✗ ${problems.length} مشكلة:`)
    for (const problem of problems) {
      console.error(`  - ${problem}`)
    }
  }
}
process.exit(problems.length === 0 ? 0 : 1)
