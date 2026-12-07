#!/usr/bin/env node
/**
 * Deploy the Gemo Worker + SPA to the owner's Cloudflare account (the
 * `gemo-ai.<subdomain>.workers.dev` origin).
 *
 * Why this exists: `wrangler.jsonc` deliberately does NOT declare the Workers AI
 * binding, because Freebuff Sites refuses to publish a Worker that declares one.
 * The owner's own Cloudflare account *does* have Workers AI, and the Gemo Lite
 * tier + built-in image generation depend on it — so the deploy needs the same
 * configuration plus `"ai": { "binding": "AI" }`.
 *
 * This script writes that variant to a temporary `.wrangler-prod.jsonc` (never
 * committed), deploys it, and removes it. One source of truth stays in
 * `wrangler.jsonc`.
 *
 * Auth: CLOUDFLARE_API_TOKEN must be present in the environment (store it as a
 * project secret — never in a file, never in the repo). The token needs
 * "Workers Scripts: Edit" (plus D1 read for the binding check).
 *
 * Usage:
 *   npm run deploy            # build the SPA, then deploy
 *   npm run deploy:dry        # build the config and bundle without deploying
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname ?? new URL('..', import.meta.url).pathname, '..')
const baseConfig = resolve(root, 'wrangler.jsonc')
const prodConfig = resolve(root, '.wrangler-prod.jsonc')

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
  console.error('wrangler.jsonc already declares an ai binding — nothing to add')
}

// Textual edit on purpose: wrangler.jsonc is JSON-with-comments and the vars
// contain `//` inside URLs, so a JSON round-trip would be lossy.
const withAi = source.replace(
  /("main"\s*:\s*"[^"]+",)/,
  `$1
  // Injected by scripts/deploy-prod.mjs — the owner's account has Workers AI.
  "ai": { "binding": "AI" },`,
)
writeFileSync(prodConfig, withAi)
console.log(`wrote ${prodConfig}`)

const cleanup = () => rmSync(prodConfig, { force: true })

try {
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
    // migration keeps an existing database consistent before traffic lands.
    try {
      execFileSync('npx', ['wrangler', 'd1', 'execute', 'gemo-db', '--file=./migrations/0001_init.sql', '--remote', '--yes', '--config', prodConfig], {
        stdio: 'inherit',
        cwd: root,
        env: process.env,
      })
    } catch {
      console.warn('migration step failed — continuing, the Worker creates its tables on first use')
    }
  }
  // /version reports the build identity: read it from package.json so a deploy
  // can never claim the wrong version.
  const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version
  const args = ['wrangler', 'deploy', '--config', prodConfig, '--var', `GEMO_VERSION:${version}`]
  if (dryRun) args.push('--dry-run', '--outdir', '/tmp/gemo-prod-out')
  execFileSync('npx', args, { stdio: 'inherit', cwd: root, env: process.env })
} finally {
  cleanup()
}
