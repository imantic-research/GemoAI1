#!/usr/bin/env node
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAndGet } from './unit-build.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

const { memoryStore } = await buildAndGet()
const {
  useMemoryBank,
  addMemory,
  clearAllMemory,
  setMemoryPinned,
  removeMemory,
  retrieveRelevantMemories,
  isIdentityQuery,
  memoryLayerOf,
} = memoryStore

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

const all = () => useMemoryBank.getState().entries
const fresh = () => {
  clearAllMemory()
}

{
  check('层：preference → procedural', memoryLayerOf('preference') === 'procedural')
  check('层：instruction/workflow → procedural', memoryLayerOf('instruction') === 'procedural' && memoryLayerOf('workflow') === 'procedural')
  check('层：project/decision → semantic', memoryLayerOf('project') === 'semantic' && memoryLayerOf('decision') === 'semantic')
  check('层：summary → episodic', memoryLayerOf('summary') === 'episodic')

  fresh()
  const result = addMemory('The project uses React 17 with Vite bundling', 'project', { source: 'user', baseScore: 0.9 })
  const entry = all()[0]
  check('写入：新条目自动带层（semantic）', result === 'added' && entry.layer === 'semantic', entry?.layer)
}

{
  fresh()
  addMemory('Currently refactoring the settings panel', 'project', { sessionId: 'sess_test', baseScore: 0.6 })
  const entry = all()[0]
  check('working：sessionId 写入即 working 层', entry.layer === 'working' && entry.sessionId === 'sess_test')
  check('working：自动带 24h 过期', typeof entry.expiresAt === 'number' && entry.expiresAt > Date.now())
}

{
  fresh()
  addMemory('أنت مالك Imantic Research', 'preference', { source: 'user', baseScore: 0.9 })
  const entry = all()[0]
  setMemoryPinned(entry.id, true)
  check('pin：固化写入', all()[0].pinned === true)

  const hits = retrieveRelevantMemories('complete unrelated query about quantum flux capacitors')
  check('pin：无关查询仍返回固化锚（越过地板、置顶）', hits.some((hit) => hit.id === entry.id))
  setMemoryPinned(entry.id, false)
  const withoutPin = retrieveRelevantMemories('complete unrelated query about quantum flux capacitors')
  check('pin：解除后无关查询不再返回（地板恢复）', withoutPin.length === 0)
}

{
  fresh()
  addMemory('The project uses React 17 with Vite', 'project', { source: 'user', baseScore: 0.9 })
  const second = addMemory('The project uses React 18 with Vite', 'project', { source: 'user', baseScore: 0.9 })
  check('冲突：高重叠不同值 → 新胜旧（conflict-replaced）', second === 'conflict-replaced', second)
  check('冲突：内容已更新为新值', all()[0].content.includes('React 18') && all().length === 1)

  fresh()
  addMemory('The project uses React 17 with Vite', 'project', { source: 'user', baseScore: 0.9 })
  setMemoryPinned(all()[0].id, true)
  const blocked = addMemory('The project uses React 18 with Vite', 'project', { source: 'user', baseScore: 0.9 })
  check('冲突：pinned 恒真事实不被覆盖（conflict-kept-pinned）', blocked === 'conflict-kept-pinned' && all()[0].content.includes('React 17'))
}

{
  fresh()
  addMemory('Some old auto note about a passing idea', 'summary', { source: 'auto', baseScore: 0.55 })
  const stale = Date.now() - 130 * 24 * 3600 * 1000
  useMemoryBank.setState({
    entries: all().map((entry) => ({ ...entry, lastUsedAt: stale, createdAt: stale })),
  })
  addMemory('A brand new fresh memory note', 'project', { source: 'user', baseScore: 0.9 })
  check('衰减：130 天未用 + 低可信条目被清退', !all().some((entry) => entry.content.includes('passing idea')))

  const pinnedEntry = all()[0]
  setMemoryPinned(pinnedEntry.id, true)
  useMemoryBank.setState({
    entries: all().map((entry) => ({ ...entry, lastUsedAt: stale })),
  })
  const mergeAttempt = addMemory('Unrelated completely different content here', 'decision', { source: 'user', baseScore: 0.9 })
  const pinnedAfter = all().find((entry) => entry.id === pinnedEntry.id)
  check('衰减：pinned 条目豁免清退', pinnedAfter !== undefined)
  check(
    '治理：合并/冲突路径都不得改写 pinned 内容',
    pinnedAfter.content === pinnedEntry.content && (mergeAttempt === 'added' || mergeAttempt === 'conflict-kept-pinned'),
    mergeAttempt
  )
}

{
  fresh()
  addMemory('أنت مالك Imantic Research ومطور منتج Gemo', 'preference', { source: 'user', baseScore: 0.9 })
  check('身份：isIdentityQuery 识别阿文/英文/中文', isIdentityQuery('من أنا') && isIdentityQuery('who am I?') && isIdentityQuery('what is my name') && isIdentityQuery('我是谁'))
  check('身份：非身份查询不触发兜底', !isIdentityQuery('how do I parse JSON in python'))
  const hits = retrieveRelevantMemories('من أنا')
  check('身份：「من أنا」命中身份事实（定向兜底）', hits.length > 0 && hits[0].content.includes('أنت مالك Imantic Research'))

  fresh()
  addMemory('The user is the owner of Imantic Research', 'preference', { source: 'user', baseScore: 0.9 })
  const en = retrieveRelevantMemories('who am I?')
  check('身份：英文 who am I 命中', en.length > 0 && en[0].content.includes('owner of Imantic Research'))

  fresh()
  addMemory('The Eiffel Tower is in Paris, France', 'decision', { source: 'auto', baseScore: 0.6 })
  const none = retrieveRelevantMemories('من أنا')
  check('身份：无身份记忆 → 空（不托底凑数）', none.length === 0)
}

{
  fresh()
  check('护栏：API key 被拒', addMemory('my api_key=sk-abcdefghij1234567890 value', 'project') === 'rejected-sensitive')
  check('护栏：过短内容被拒', addMemory('short', 'project') === 'rejected-invalid')
  fresh()
  addMemory('Pinned identity anchor fact for eviction test', 'preference', { source: 'user', baseScore: 0.9 })
  setMemoryPinned(all()[0].id, true)
  removeMemory('mem_does_not_exist')
  check('护栏：removeMemory 对未知 id 安全', all().length === 1)
}

console.log(`\n=== 记忆引擎测试汇总：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
