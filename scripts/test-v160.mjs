#!/usr/bin/env node
/**
 * v1.6.0 单元测试（真实模块断言，与 test-v126-fence 同一口径 —— 测生产代码）：
 * T1  thinkFilter：<think> 增量路由（分片切割 / 未闭合落定 / 正文保持原样）
 * T2  threeD：构建契约注入内容完整（三类 + 强制交付语）
 * 运行：node scripts/test-v160.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = '/tmp/gemo-unit-v160'

if (!existsSync(outDir)) {
  mkdirSync(outDir, { recursive: true })
}
// node_modules 解析符号链接（zustand 裸导入）
const link = resolve(outDir, 'node_modules')
if (!existsSync(link)) {
  symlinkSync(resolve(root, 'node_modules'), link)
}

// env.d.ts 提供 ambient 声明
execFileSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['tsc', '--ignoreConfig', 'src/services/api/thinkFilter.ts', 'src/services/chat/threeD.ts', '--outDir', outDir, '--module', 'esnext', '--target', 'es2022', '--skipLibCheck'],
  { cwd: root, stdio: 'pipe' }
)

const { ThinkTagFilter } = await import(resolve(outDir, 'api/thinkFilter.js'))
const { buildThreeDPrompt, THREE_D_TEMPLATES } = await import(resolve(outDir, 'chat/threeD.js'))

let passed = 0
const test = (name, fn) => {
  try {
    fn()
    passed += 1
    console.log(`  PASS  ${name}`)
  } catch (error) {
    console.error(`  FAIL  ${name}`)
    console.error(error)
    process.exitCode = 1
  }
}

// ---------- T1: ThinkTagFilter ----------
console.log('T1: thinkFilter — inline <think> routing')
test('T1a 单分片完整标签：think 进 thinking，正文净', () => {
  const f = new ThinkTagFilter()
  const r1 = f.feed('前置<think>推理内容</think>后置')
  assert.equal(r1.visible, '前置后置')
  assert.equal(r1.thinking, '推理内容')
  const r2 = f.end()
  assert.equal(r2.visible, '')
  assert.equal(r2.thinking, '')
})
test('T1b 标签被分片切割（跨 chunk）', () => {
  const f = new ThinkTagFilter()
  const parts = ['hi <th', 'ink>sec', 'ret thought', '</thi', 'nk>answer']
  let visible = ''
  let thinking = ''
  for (const part of parts) {
    const r = f.feed(part)
    visible += r.visible
    thinking += r.thinking
  }
  const r = f.end()
  visible += r.visible
  thinking += r.thinking
  assert.equal(visible, 'hi answer')
  assert.equal(thinking, 'secret thought')
})
test('T1c 未闭合 think 到流末尾 → 全部并入思考', () => {
  const f = new ThinkTagFilter()
  const a = f.feed('ok<think>unfinished')
  const b = f.end()
  assert.equal(a.visible, 'ok')
  assert.equal(b.visible, '')
  assert.equal(a.thinking + b.thinking, 'unfinished')
})
test('T1d 无标签文本逐字节原样（含 <script> 等其他尖括号）', () => {
  const f = new ThinkTagFilter()
  const text = 'const el = "<div>"; if (a<b) { warn("<thnot a tag") }'
  let out = ''
  for (let i = 0; i < text.length; i += 3) {
    out += f.feed(text.slice(i, i + 3)).visible
  }
  out += f.end().visible
  assert.equal(out, text)
})
test('T1e 空思考区间 + 多个 think 轮次', () => {
  const f = new ThinkTagFilter()
  const r1 = f.feed('<think></think>A<think>B</think>C')
  assert.equal(r1.visible, 'AC')
  assert.equal(r1.thinking, 'B')
})

// ---------- T2: threeD contract ----------
console.log('T2: threeD — build contract injection')
test('T2a 契约含三类构建指令', () => {
  const prompt = buildThreeDPrompt()
  assert.ok(prompt.includes('[3D Web]'))
  assert.ok(prompt.includes('[3D Modeling]'))
  assert.ok(prompt.includes('[3D Printing]'))
  assert.ok(prompt.includes('write_file'))
})
test('T2b 模板集：每条都有类型 + 非空 prompt', () => {
  assert.ok(THREE_D_TEMPLATES.length >= 6)
  for (const template of THREE_D_TEMPLATES) {
    assert.ok(['web', 'modeling', 'printing'].includes(template.type))
    assert.ok(template.prompt.length > 20)
  }
})

// ---------- T3: queue persistence semantics (restored module) ----------
console.log(`\nv1.6.0 unit tests: ${passed} passed${process.exitCode ? ', FAILED' : ''}, exit=${process.exitCode ?? 0}`)
