#!/usr/bin/env node
/**
 * Compile the new engine (src/engine) to plain ESM so node:test can import it.
 * Each process gets its own output directory, so parallel test files never
 * delete each other's build.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const outDir = `/tmp/gemo-engine-${process.pid}`

process.on('exit', () => {
  try {
    rmSync(outDir, { recursive: true, force: true })
  } catch {
    // best effort
  }
})

let built = false

export const buildEngine = () => {
  if (built) return outDir
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    [
      'tsc',
      '--ignoreConfig',
      'src/engine/index.ts',
      '--outDir',
      outDir,
      '--rootDir',
      'src',
      '--module',
      'esnext',
      '--target',
      'es2022',
      '--moduleResolution',
      'bundler',
      '--lib',
      'es2022,dom',
      '--strict',
      '--skipLibCheck',
    ],
    { cwd: root, stdio: 'pipe' },
  )
  for (const file of readdirSync(outDir, { recursive: true })) {
    if (typeof file !== 'string' || !file.endsWith('.js')) continue
    const full = join(outDir, file)
    const text = readFileSync(full, 'utf8')
    const patched = text.replace(/(from\s+')(\.\.?\/[^']*)(')/g, (whole, pre, spec, post) =>
      spec.endsWith('.js') ? whole : `${pre}${spec}.js${post}`,
    )
    if (patched !== text) writeFileSync(full, patched)
  }
  const link = resolve(outDir, 'node_modules')
  if (!existsSync(link)) {
    try {
      symlinkSync(resolve(root, 'node_modules'), link, 'dir')
    } catch {
      rmSync(link, { force: true })
    }
  }
  built = true
  return outDir
}

export const loadEngine = async () => {
  buildEngine()
  const primary = resolve(outDir, 'engine/index.js')
  return import(`file://${existsSync(primary) ? primary : resolve(outDir, 'index.js')}`)
}

/** Compile the pure frontend event mapper on its own. */
export const mapperOutDir = `/tmp/gemo-mapper-${process.pid}`
let mapperBuilt = false

export const loadMapper = async () => {
  if (!mapperBuilt) {
    rmSync(mapperOutDir, { recursive: true, force: true })
    mkdirSync(mapperOutDir, { recursive: true })
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      [
        'tsc',
        '--ignoreConfig',
        'src/services/chat/engineEventMap.ts',
        '--outDir',
        mapperOutDir,
        '--rootDir',
        'src',
        '--module',
        'esnext',
        '--target',
        'es2022',
        '--moduleResolution',
        'bundler',
        '--lib',
        'es2022,dom',
        '--strict',
        '--skipLibCheck',
      ],
      { cwd: root, stdio: 'pipe' },
    )
    mapperBuilt = true
  }
  return import(`file://${resolve(mapperOutDir, 'services/chat/engineEventMap.js')}`)
}
