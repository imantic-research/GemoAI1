#!/usr/bin/env node
// contrast-audit.mjs — WCAG contrast audit of the light and dark theme text
// tokens, computed from the real values in src/app/theme.css.
// Usage: node scripts/contrast-audit.mjs   (exit 1 when a pair fails AA)
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const css = readFileSync(resolve(root, 'src/app/theme.css'), 'utf8')

// Merge every block whose selector matches (theme.css splits `body {` into several blocks).
const collect = (selector) => {
  const vars = {}
  const re = new RegExp(selector + ' \\{', 'g')
  let m
  while ((m = re.exec(css))) {
    const end = css.indexOf('\n}\n', m.index)
    for (const v of css.slice(m.index, end).matchAll(/(--[\w-]+):\s*([^;]+);/g)) vars[v[1]] = v[2].trim()
  }
  return vars
}
const light = collect('body')
const dark = { ...light, ...collect('body\\[data-ds-dark-theme\\]') }

const resolveVar = (theme, value, depth = 0) => {
  if (depth > 8) return value
  const m = value.match(/^var\((--[\w-]+)\)/)
  return m && theme[m[1]] ? resolveVar(theme, theme[m[1]], depth + 1) : value
}
const parseColor = (value) => {
  let m = value.match(/^#([0-9a-f]{6})$/i)
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), 1]
  m = value.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
  m = value.match(/^rgb\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/)
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4].replace('%', '')) / (m[4].includes('%') ? 100 : 1)]
  return null
}
const over = ([r, g, b, a], [br, bg, bb]) => [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)]
const lum = ([r, g, b]) => {
  const f = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
const contrast = (a, b) => { const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x); return (l1 + 0.05) / (l2 + 0.05) }

const PAIRS = [
  ['label-primary', '--dsw-alias-label-primary', ['--dsw-alias-bg-base', '--dsw-alias-bg-elevated', '--dsw-alias-bg-layer-2', '--dsw-alias-bg-layer-3'], 4.5],
  ['label-secondary', '--dsw-alias-label-secondary', ['--dsw-alias-bg-base', '--dsw-alias-bg-elevated', '--dsw-alias-bg-layer-3'], 4.5],
  ['label-tertiary', '--dsw-alias-label-tertiary', ['--dsw-alias-bg-base', '--dsw-alias-bg-elevated'], 4.5],
  ['label-caption', '--dsw-alias-label-caption', ['--dsw-alias-bg-base', '--dsw-alias-bg-elevated'], 4.5],
  ['brand-text (links)', '--dsw-alias-brand-text', ['--dsw-alias-bg-base', '--dsw-alias-bg-elevated'], 4.5],
  ['error text', '--dsw-alias-state-error-primary', ['--dsw-alias-bg-base', '--dsw-alias-bg-elevated'], 4.5],
  ['success text', '--dsw-alias-state-success-primary', ['--dsw-alias-bg-base', '--dsw-alias-bg-elevated'], 4.5],
  ['on brand (button text)', '--dsw-alias-on-accent', ['--dsw-alias-brand-primary'], 4.5],
  ['primary-foreground on brand', '--dsw-alias-label-primary-foreground', ['--dsw-alias-brand-primary'], 4.5],
  ['composer control on primary', '--dsw-alias-label-primary-inverted', ['--dsw-alias-label-primary'], 4.5],
]

let failures = 0
for (const [name, theme] of [['light', light], ['dark', dark]]) {
  console.log(`\n=== ${name} ===`)
  for (const [label, fg, bgs, min] of PAIRS) {
    const fgRaw = resolveVar(theme, theme[fg] ?? '')
    const fgColor = parseColor(fgRaw)
    if (!fgColor) { console.log(`  ?? ${label}: unparseable ${fgRaw}`); failures++; continue }
    for (const bg of bgs) {
      const bgRaw = resolveVar(theme, theme[bg] ?? '')
      const bgColor = parseColor(bgRaw)
      if (!bgColor) { console.log(`  ?? ${label} on ${bg}: unparseable ${bgRaw}`); failures++; continue }
      const ratio = contrast(fgColor[3] < 1 ? over(fgColor, bgColor) : fgColor, bgColor)
      const ok = ratio >= min
      if (!ok) failures++
      console.log(`  ${ok ? 'ok ' : 'FAIL'} ${label.padEnd(28)} on ${bg.replace('--dsw-alias-', '').padEnd(14)} ${ratio.toFixed(2)}:1 (min ${min})`)
    }
  }
}
console.log(failures ? `\n${failures} failing pair(s)` : '\nall pairs pass AA')
process.exit(failures ? 1 : 0)
