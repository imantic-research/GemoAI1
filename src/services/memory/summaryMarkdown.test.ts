import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMemorySummaryMarkdown } from './summaryMarkdown.js'
import type { MemoryEntry } from './store.js'
import type { SessionRecap } from './sessionMemory.js'

const makeEntry = (overrides: Partial<MemoryEntry>): MemoryEntry => ({
  id: overrides.id ?? 'm1',
  content: overrides.content ?? 'Prefers concise TypeScript answers',
  category: overrides.category ?? 'preference',
  createdAt: overrides.createdAt ?? 1000,
  lastUsedAt: overrides.lastUsedAt ?? 1000,
  useCount: overrides.useCount ?? 1,
  baseScore: overrides.baseScore ?? 0.8,
  source: overrides.source ?? 'user',
  ...overrides,
})

test('buildMemorySummaryMarkdown returns calm empty state when nothing is saved', () => {
  const activeEmpty = buildMemorySummaryMarkdown([], [], { enabled: true })
  assert.match(activeEmpty, /## What I know about you/)
  assert.match(activeEmpty, /Nothing has been saved yet/)

  const pausedEmpty = buildMemorySummaryMarkdown([], [], { enabled: false })
  assert.match(pausedEmpty, /Memory is currently paused/)
})

test('buildMemorySummaryMarkdown excludes expired and superseded entries and deduplicates', () => {
  const now = 10_000
  const entries: MemoryEntry[] = [
    makeEntry({ id: 'old', content: 'Uses Webpack for builds', category: 'workflow', supersededBy: 'new' }),
    makeEntry({ id: 'new', content: 'Uses Vite for builds', category: 'workflow', lastUsedAt: 9000 }),
    makeEntry({ id: 'exp', content: 'Temporary deadline note', category: 'summary', expiresAt: 5000 }),
    makeEntry({ id: 'dup', content: 'uses vite for builds.', category: 'workflow', lastUsedAt: 8000 }),
    makeEntry({ id: 'pref', content: 'Prefers concise explanations', category: 'preference', pinned: true }),
  ]

  const md = buildMemorySummaryMarkdown(entries, [], { now })
  assert.match(md, /Prefers concise explanations\./)
  assert.match(md, /Uses Vite for builds\./)
  assert.doesNotMatch(md, /Webpack/)
  assert.doesNotMatch(md, /Temporary deadline note/)
  assert.equal((md.match(/vite for builds/gi) ?? []).length, 1)
})

test('buildMemorySummaryMarkdown emits natural Arabic summary paragraphs and recent topics', () => {
  const entries: MemoryEntry[] = [
    makeEntry({ id: 'a1', content: 'يفضّل الشرح المختصر باللهجة الطبيعية', category: 'preference' }),
    makeEntry({ id: 'a2', content: 'يعمل على تطوير تطبيق Gemo AI', category: 'project' }),
  ]
  const recaps: SessionRecap[] = [
    {
      sessionId: 's1',
      title: 'تصميم واجهة الأسئلة',
      updatedAt: 5000,
      messageCount: 4,
      questions: ['شلون نحسن واجهة الأسئلة؟'],
      lastAnswer: 'نستخدم بطاقة استبيان تفاعلية.',
    },
  ]

  const md = buildMemorySummaryMarkdown(entries, recaps, { enabled: true })
  assert.match(md, /## ما أعرفه عنك/)
  assert.match(md, /\*\*الأسلوب والتفضيلات:\*\*/)
  assert.match(md, /\*\*المشاريع وطريقة العمل:\*\*/)
  assert.match(md, /تصميم واجهة الأسئلة/)
})
