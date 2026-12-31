#!/usr/bin/env node
/**
 * v0.8.0 — سكربت bump واحد.
 *
 * يحدّث في خطوة واحدة:
 *   1) package.json            (version)
 *   2) package-lock.json       (version + packages[""].version)
 *   3) CHANGELOG.md            (قسم جديد أعلى الملف، إن لم يكن موجوداً)
 *   3b) README.md + DesignHarness.tsx (سطر الإصدار الظاهر — لا إصدار قديم عالق)
 *   3c) wrangler.jsonc (GEMO_VERSION الافتراضي — يبقى متزامناً كي لا يكذب
 *       /version لو نُشر أحدهم بـ wrangler deploy مباشرة دون deploy-prod)
 *   4) وسم git                 (v<version>، بلا دفع)
 *
 * الاستخدام:
 *   node scripts/bump.mjs 0.8.1 "عنوان القسم"
 *   node scripts/bump.mjs 0.8.1 "عنوان القسم" --no-tag
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const version = args.find((arg) => /^\d+\.\d+\.\d+$/.test(arg))
const title = args.find((arg) => !arg.startsWith('--') && arg !== version) ?? 'Release'
const makeTag = !args.includes('--no-tag')

if (!version) {
  console.error('usage: node scripts/bump.mjs <x.y.z> "<section title>" [--no-tag]')
  process.exit(1)
}

const readJson = (rel) => JSON.parse(readFileSync(resolve(root, rel), 'utf8'))
const writeJson = (rel, value) => writeFileSync(resolve(root, rel), `${JSON.stringify(value, null, 2)}\n`)

// 1) package.json
const pkg = readJson('package.json')
const previous = pkg.version
pkg.version = version
writeJson('package.json', pkg)

// 2) package-lock.json — الإصدار في الجذر وفي حزمة الجذر فقط
const lock = readJson('package-lock.json')
lock.version = version
if (lock.packages?.['']) {
  lock.packages[''].version = version
}
writeJson('package-lock.json', lock)

// 3) CHANGELOG.md — قسم جديد أعلى الملف، مرة واحدة فقط
const changelogPath = resolve(root, 'CHANGELOG.md')
const changelog = readFileSync(changelogPath, 'utf8')
const heading = `## ${version} — ${title}`
if (!changelog.includes(heading)) {
  const date = new Date().toISOString().slice(0, 10)
  const section = `${heading}\n\n_${date}_\n\n`
  const marker = '# Changelog\n\n'
  const next = changelog.startsWith(marker)
    ? `${marker}${section}${changelog.slice(marker.length)}`
    : `${marker}${section}${changelog}`
  writeFileSync(changelogPath, next)
  console.log(`CHANGELOG.md: added "${heading}"`)
} else {
  console.log(`CHANGELOG.md: "${heading}" already present`)
}

// 3b) الإصدار الظاهر للبشر — README ولوحة التصميم، تحديث واحد لا يترك رقماً قديماً
const replaceInFile = (rel, pattern, replacement) => {
  const path = resolve(root, rel)
  const text = readFileSync(path, 'utf8')
  if (!pattern.test(text)) {
    console.log(`${rel}: version line not found (skipped)`)
    return
  }
  writeFileSync(path, text.replace(pattern, replacement))
  console.log(`${rel}: version line updated`)
}
replaceInFile('README.md', /\*\*Current version: \d+\.\d+\.\d+\*\*/g, `**Current version: ${version}**`)
replaceInFile('src/app/DesignHarness.tsx', /Design Harness — v\d+\.\d+\.\d+/g, `Design Harness — v${version}`)
replaceInFile('wrangler.jsonc', /"GEMO_VERSION": "\d+\.\d+\.\d+"/g, `"GEMO_VERSION": "${version}"`)
// v3.4.0 — كان buildId في vite.config.ts يُنسى في كل إصدار (‎/version يقدم ختماً قديماً)
replaceInFile('vite.config.ts', /const buildId = '\d+\.\d+\.\d+'/g, `const buildId = '${version}'`)
replaceInFile('index.html', /name="application-version" content="\d+\.\d+\.\d+"/g, `name="application-version" content="${version}"`)

// 4) وسم git — لا دفع، ولا فشل إن كان الوسم موجوداً
if (makeTag) {
  const tag = `v${version}`
  try {
    execFileSync('git', ['rev-parse', '--verify', `refs/tags/${tag}`], { cwd: root, stdio: 'ignore' })
    console.log(`git: tag ${tag} already exists`)
  } catch {
    execFileSync('git', ['tag', '-a', tag, '-m', `${tag} — ${title}`], { cwd: root })
    console.log(`git: created tag ${tag}`)
  }
}

console.log(`bump: ${previous} → ${version}`)
