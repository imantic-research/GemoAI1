#!/usr/bin/env node
// WCAG AA contrast contract for both themes — runs the real audit script so a
// token change that breaks 4.5:1 fails the suite instead of shipping.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('v3.6.0: light and dark theme text tokens meet WCAG AA (4.5:1) — contrast audit passes', () => {
  const run = spawnSync(process.execPath, [resolve(root, 'scripts/contrast-audit.mjs')], { encoding: 'utf8' })
  const out = `${run.stdout}\n${run.stderr}`
  assert.equal(run.status, 0, `contrast audit failed:\n${out}`)
  assert.ok(out.includes('all pairs pass AA'), 'audit reports every pair passing')
  assert.ok(/light/i.test(out), 'light theme was audited')
  assert.ok(/dark/i.test(out), 'dark theme was audited')
})

test('v3.6.0: dark theme accent ink is the dark value that passes AA (not white on light accent)', () => {
  const css = readFileSync(resolve(root, 'src/app/theme.css'), 'utf8')
  // theme.css splits the dark theme into several blocks — merge them all.
  let darkBlock = ''
  for (const m of css.matchAll(/body\[data-ds-dark-theme\] \{/g)) {
    darkBlock += css.slice(m.index, css.indexOf('\n}\n', m.index)) + '\n'
  }
  assert.ok(darkBlock.length > 0, 'dark theme blocks exist')
  assert.ok(/--dsw-alias-on-accent:\s*rgb\(27, 28, 30\);/.test(darkBlock), 'on-accent ink is dark in the dark theme')
  assert.ok(/--dsw-alias-label-primary-foreground:\s*rgb\(27, 28, 30\);/.test(darkBlock), 'label ink on accent is dark in the dark theme')
})
