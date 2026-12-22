#!/usr/bin/env node
/**
 * Gemo — production deploy (v2.9 rewrite).
 *
 * v2.9 root changes (user orders: «كل شي قديم زيله من جذور»):
 *  - لا حَقن ربط `ai` (Workers AI) بعد الآن — ميزات gemo-lite وتوليد الصور
 *    أُزيلت؛ الحقن القديم كان يضيف الربط من هذا السكربت خفيةً.
 *  - ترحيلات D1 تشمل الآن 0002 (نافذة الـ5 ساعات اليومية usage_windows).
 *  - النشر يقرأ GEMO_VERSION من package.json كما هو.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname ?? new URL('..', import.meta.url).pathname, '..')
const baseConfig = resolve(root, 'wrangler.jsonc')
const dryRun = process.argv.includes('--dry-run')

if (!existsSync(baseConfig)) {
  console.error('wrangler.jsonc not found')
  process.exit(1)
}
const source = readFileSync(baseConfig, 'utf8')
if (!/"main"\s*:/.test(source)) {
  console.error('wrangler.jsonc has no "main" entry — refusing to guess')
  process.exit(1)
}
if (/"ai"\s*:/.test(source)) {
  console.error('v2.9: wrangler.jsonc declares an `ai` binding — the Workers AI feature is retired; remove it from the config.')
  process.exit(1)
}

if (!process.env.CLOUDFLARE_API_TOKEN && !dryRun) {
  console.error(
    'CLOUDFLARE_API_TOKEN is not set. Add it under Settings → Project settings → Secrets ' +
      '(name: CLOUDFLARE_API_TOKEN), then run this again. Use `npm run deploy:dry` to verify ' +
      'the bundle without credentials.',
  )
  process.exit(2)
}

if (!dryRun) {
  // D1 schema first: the Worker also creates it lazily, but applying the
  // migrations keeps an existing database consistent before traffic lands.
  for (const migration of ['0001_init.sql', '0002_usage_windows.sql']) {
    try {
      execFileSync(
        'npx',
        ['wrangler', 'd1', 'execute', 'gemo-db', `--file=./migrations/${migration}`, '--remote', '--yes'],
        { stdio: 'inherit', cwd: root, env: process.env },
      )
    } catch {
      console.warn(`migration ${migration} failed — continuing, the Worker creates its tables on first use`)
    }
  }
}

// /version reports the build identity: read it from package.json so a deploy
// can never claim the wrong version.
const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version
const args = ['wrangler', 'deploy', '--var', `GEMO_VERSION:${version}`]
if (dryRun) args.push('--dry-run', '--outdir', '/tmp/gemo-prod-out')
execFileSync('npx', args, { stdio: 'inherit', cwd: root, env: process.env })
