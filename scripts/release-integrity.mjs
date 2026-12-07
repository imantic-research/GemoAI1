#!/usr/bin/env node
/**
 * Release Integrity（v1.20.1 · 用户规格 7 —— 不可变版本化发布工件）：
 *
 * 能力：
 *   1. manifest：构建产物逐文件 SHA-256 + 大小 + 版本快照（dist/manifest.json）；
 *   2. verify：只读校验 —— dist 内容与 manifest 逐字节比对，任何漂移 = 失败；
 *   3. version-consistency：package.json / manifest / CHANGELOG 顶部版本三方一致；
 *   4. protected paths：验证模式绝不写任何发布文件（只读打开）；dist 里的
 *      manifest.json 只在显式 --generate 时写入；
 *   5. source-to-dist traceability：dist/index.html 引用的每个 bundle 都在
 *      manifest 里且有哈希（无孤儿 chunk / 无未登记产物）。
 *
 * 用法：
 *   node scripts/release-integrity.mjs --generate   # 构建后生成 manifest
 *   node scripts/release-integrity.mjs --verify     # 只读验证（发布门）
 *
 * 退出码：0 = 通过；1 = 任何不一致（发布门据此阻断）。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const root = resolve(dirnameOf(import.meta.url), '..')
// GEMO_RELEASE_DIST：测试注入的替代 dist 目录（默认根 dist）。验证模式对该目录
// 仍然只读 —— 测试用它构造「被篡改的发布副本」来锁定篡改检测行为。
const distDir = process.env.GEMO_RELEASE_DIST ? resolve(process.env.GEMO_RELEASE_DIST) : join(root, 'dist')
const manifestPath = join(distDir, 'manifest.json')

function dirnameOf(url) {
  return new URL('.', url).pathname.replace(/^\/([A-Za-z]:\/)/, '$1')
}

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

/** 递归收集 dist 下的全部文件（相对路径，posix 风格） */
const collectFiles = (dir, base = dir) => {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectFiles(full, base))
    } else if (entry.isFile()) {
      files.push(relative(base, full).split('\\').join('/'))
    }
  }
  return files.sort()
}

const readPackageVersion = () => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version

const readChangelogTopVersion = () => {
  if (!existsSync(join(root, 'CHANGELOG.md'))) {
    return null
  }
  const head = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').slice(0, 4000)
  const match = /##\s*\[?v?(\d+\.\d+\.\d+(?:\.\d+)?)\]?/.exec(head)
  return match?.[1] ?? null
}

// ---------- 模式分发 ----------
const mode = process.argv.includes('--generate') ? 'generate' : process.argv.includes('--verify') ? 'verify' : null
if (!mode) {
  console.error('Usage: node scripts/release-integrity.mjs --generate | --verify')
  process.exit(1)
}

if (mode === 'generate') {
  if (!existsSync(distDir)) {
    console.error('dist/ not found — run the production build first (npm run build)')
    process.exit(1)
  }
  const files = collectFiles(distDir).filter((file) => file !== 'manifest.json')
  const entries = {}
  for (const file of files) {
    const buffer = readFileSync(join(distDir, file))
    entries[file] = { sha256: sha256(buffer), bytes: buffer.length }
  }
  const manifest = {
    version: readPackageVersion(),
    generatedAt: new Date().toISOString(),
    algorithm: 'sha256',
    files: entries,
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(`manifest written: ${files.length} file(s) hashed (version ${manifest.version})`)
  process.exit(0)
}

// ---------- verify（只读 —— 绝不写任何发布文件） ----------
const verifyBefore = statSync(distDir, { throwIfNoEntry: false })?.mtimeMs ?? null
const snapshotBefore = collectFiles(distDir)

if (!existsSync(manifestPath)) {
  check('manifest exists', false, `${manifestPath} missing — run --generate after the build`)
  process.exit(1)
}
let manifest
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
} catch (error) {
  check('manifest parses', false, String(error))
  process.exit(1)
}
check('manifest parses', true)

// 1) 版本一致性：package.json ↔ manifest ↔ CHANGELOG 顶部
const pkgVersion = readPackageVersion()
const changelogVersion = readChangelogTopVersion()
check(
  'version consistency (package.json ↔ manifest)',
  manifest.version === pkgVersion,
  `manifest=${manifest.version} package=${pkgVersion}`
)
check(
  'version consistency (package.json ↔ CHANGELOG head)',
  changelogVersion === null || changelogVersion === pkgVersion,
  `changelog=${changelogVersion ?? '(none)'} package=${pkgVersion}`
)

// 2) 逐文件哈希比对（manifest 里登记的每个文件必须原样存在）
let hashMismatches = 0
let missingFiles = 0
for (const [file, entry] of Object.entries(manifest.files ?? {})) {
  const full = join(distDir, file)
  if (!existsSync(full)) {
    missingFiles += 1
    check(`dist/${file} exists`, false, 'listed in manifest but missing on disk')
    continue
  }
  const buffer = readFileSync(full)
  const actual = sha256(buffer)
  if (actual !== entry.sha256) {
    hashMismatches += 1
    check(`dist/${file} sha256`, false, `expected ${entry.sha256}, got ${actual} — release file was modified after manifest generation`)
  } else if (buffer.length !== entry.bytes) {
    hashMismatches += 1
    check(`dist/${file} size`, false, 'hash matches but size differs — manifest is stale')
  } else {
    check(`dist/${file} sha256`, true, `${entry.bytes} B`)
  }
}

// 3) 无孤儿产物：dist 里的每个发布文件都必须在 manifest 里登记
//（manifest.json 自身除外 —— 它是清单本身）
const onDisk = snapshotBefore.filter((file) => file !== 'manifest.json')
const listed = new Set(Object.keys(manifest.files ?? {}))
const orphans = onDisk.filter((file) => !listed.has(file))
check('no orphan release files', orphans.length === 0, orphans.length > 0 ? orphans.join(', ') : `${onDisk.length} file(s) all registered`)

// 4) 溯源完整性：index.html 引用的 bundle 全部有哈希登记
const indexPath = join(distDir, 'index.html')
if (existsSync(indexPath)) {
  const html = readFileSync(indexPath, 'utf8')
  const refs = [...html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)].map((match) => match[1].replace(/^\//, ''))
  const untracked = refs.filter((ref) => !listed.has(ref))
  check('index.html bundles traceable to manifest', untracked.length === 0, untracked.length > 0 ? untracked.join(', ') : `${refs.length} bundle ref(s) hashed`)
}

// 5) 验证模式的只读性：dist 在验证过程中绝不能被修改（mtime + 文件集不变）
const verifyAfter = statSync(distDir, { throwIfNoEntry: false })?.mtimeMs ?? null
const snapshotAfter = collectFiles(distDir)
check(
  'verification is read-only (dist untouched)',
  verifyBefore === verifyAfter &&
    snapshotBefore.length === snapshotAfter.length &&
    snapshotBefore.every((file, index) => file === snapshotAfter[index]),
  'dist mtime + file set unchanged during verify'
)

console.log(`\n=== Release Integrity: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
