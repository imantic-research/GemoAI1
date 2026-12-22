#!/usr/bin/env node
/**
 * Icon audit — v2.5, Lucide Icons for React from the roots.
 *
 * Verifies that:
 *  1) every icon name in `heroIcons.tsx` resolves to a real component that the
 *     installed `lucide-react` package exports;
 *  2) every `defineHero('…')` name used by `lucideMood.tsx` exists in the
 *     registry (so no call site silently renders a fallback);
 *  3) every `makeMoodIcon` / `makeMoodPropsIcon` name in `icons.tsx` exists;
 *  4) the icon core contains no hand-drawn path data (`<path d="…">`) — the
 *     only artwork is the official Lucide package.
 *
 * Run: node scripts/audit-hero-icons.mjs [--json]
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import * as Lucide from 'lucide-react'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const CORE = join(root, 'src/components/base/heroIcons.tsx')
const LUCIDE = join(root, 'src/components/base/lucideMood.tsx')
const WRAPPERS = join(root, 'src/components/base/iconMood.tsx')
const LEGACY = join(root, 'src/components/base/icons.tsx')

const json = process.argv.includes('--json')
const problems = []
const notes = []

const core = readFileSync(CORE, 'utf8')

// 1) hand-drawn artwork must not exist in the icon core
if (/<path\s+d=/.test(core)) {
  problems.push('heroIcons.tsx يحتوي مساراً مرسوماً يدوياً — يجب أن يبقى Lucide فقط')
}
if (!core.includes("from 'lucide-react'")) {
  problems.push('heroIcons.tsx لا يستورد من lucide-react')
}

// 2) every registry entry must resolve to a real Lucide export
const registryBlock = core.slice(core.indexOf('export const HERO_REGISTRY'), core.indexOf('/** Older saved names'))
const entries = [...registryBlock.matchAll(/'?([\w-]+)'?:\s*pick\(([^)]*)\)/g)]
for (const [, internal, args] of entries) {
  const candidates = [...args.matchAll(/'([^']+)'/g)].map((m) => m[1])
  if (candidates.length === 0) {
    problems.push(`"${internal}": لا أسماء Lucide مرشحة`)
    continue
  }
  if (!candidates.some((name) => typeof Lucide[name] !== 'undefined')) {
    problems.push(`"${internal}": لا يوجد أي مرشح في lucide-react (${candidates.join(', ')})`)
  }
}
if (entries.length < 80) {
  problems.push(`السجل يحوي ${entries.length} أيقونة فقط — أقل من المتوقع`)
}
notes.push(`Lucide: ${entries.length} اسم داخلي → مكوّن رسمي من lucide-react@${JSON.parse(readFileSync(join(root, 'node_modules/lucide-react/package.json'), 'utf8')).version}`)

const names = new Set(entries.map(([, internal]) => internal))

// 3) every name the wrappers ask for resolves
const lucideSource = readFileSync(LUCIDE, 'utf8')
const heroCalls = [...lucideSource.matchAll(/defineHero\('([\w-]+)'\)/g)].map((m) => m[1])
for (const name of heroCalls) {
  if (!names.has(name)) {
    problems.push(`lucideMood يطلب "${name}" وهو غير موجود في سجل Lucide`)
  }
}
if (heroCalls.length === 0) {
  problems.push('lucideMood لا يصدّر أي أيقونة')
}

const wrappersSource = readFileSync(WRAPPERS, 'utf8')
if (!wrappersSource.includes('HeroIcon name={name}')) {
  problems.push('أغلفة iconMood لا ترسم HeroIcon')
}

const aliasesBlock = core.slice(core.indexOf('export const DUOTONE_ALIASES'), core.indexOf('export const FALLBACK_ICON'))
const aliasNames = new Set([...aliasesBlock.matchAll(/'?([\w-]+)'?:\s*'?([\w-]+)'?/g)].flatMap((m) => [m[1], m[2]]))
const legacySource = readFileSync(LEGACY, 'utf8')
const legacyCalls = [...legacySource.matchAll(/makeMood(?:Props)?Icon\('([\w-]+)'/g)].map((m) => m[1])
for (const name of legacyCalls) {
  if (!names.has(name) && !aliasNames.has(name)) {
    problems.push(`icons.tsx يطلب "${name}" وهو غير موجود في سجل Lucide`)
  }
}

// 4) the call contract keeps a visible fallback and the 24px grid
if (!core.includes("FALLBACK_ICON = 'puzzle-piece'")) {
  problems.push('لا يوجد سقوط مرئي للاسم الناقص (FALLBACK_ICON)')
}
if (!core.includes('viewBox="0 0 24 24"')) {
  problems.push('شبكة Lucide الرسمية 24px غير محفوظة')
}

if (json) {
  console.log(JSON.stringify({ ok: problems.length === 0, icons: entries.length, problems }, null, 2))
} else {
  for (const note of notes) {
    console.log(`✓ ${note}`)
  }
  if (problems.length === 0) {
    console.log(`✓ ${entries.length} أيقونة Lucide رسمية — كلها من lucide-react المنشورة، بلا أي رسم يدوي`)
  } else {
    console.error(`✗ ${problems.length} مشكلة:`)
    for (const problem of problems) {
      console.error(`  - ${problem}`)
    }
  }
}
process.exit(problems.length === 0 ? 0 : 1)
