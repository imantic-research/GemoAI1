#!/usr/bin/env node
// Skill Registry Contract tests — v0.7.0 (P0.2/P0.3)
// العقد الجديد: مكتبة Gemo فقط (7 مهارات شات بلا أدوات ملفات)، الأجسام
// مشمولة في البذور مباشرة (لا ملف أجسام مؤجل)، ولا أثر لمهارات
// Claude/Superpowers في الواجهة أو مخزن المستخدم.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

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
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const { skillLibrary } = await (await import('../scripts/unit-build.mjs')).buildAndGet()
const { BUILTIN_SKILL_SEEDS, LEGACY_CLAUDE_SKILL_IDS } = skillLibrary

test('مكتبة Gemo + المهارات المشهورة: 19 مهارة مدمجة بأجسامها مباشرة (v2.6)', () => {
  // v0.7.1 — 7 مهارات Gemo + 9 مهارات مشهورة تستعملها كل التطبيقات
  // (Deep Research، Challenge my thinking، Doc co-authoring، Document review،
  //  Internal comms، Meeting prep، Refine my writing، Web developer،
  //  Create a presentation) — كلها شات خالص.
  // v2.6 — +3 مهارات بحث احترافية لأهل البحث: Research brief،
  // Source verification، Literature review.
  assert.equal(BUILTIN_SKILL_SEEDS.length, 19)
  const ids = BUILTIN_SKILL_SEEDS.map((s) => s.id)
  assert.equal(new Set(ids).size, 19, 'duplicate ids')
  for (const seed of BUILTIN_SKILL_SEEDS) {
    assert.equal(typeof seed.prompt, 'string', `seed ${seed.id} carries its prompt body`)
    assert.ok(seed.prompt.length > 200, `seed ${seed.id} prompt is suspiciously short`)
    assert.ok(seed.prompt.length <= 4000, `seed ${seed.id} prompt too heavy for the bundle`)
    assert.equal(['dev', 'writing', 'analysis', 'learning', 'custom'].includes(seed.category), true)
    assert.equal(seed.builtIn, true)
    // v0.7.1 — كل مهارة مدمجة تحمل وصفاً من سطراً (يعرض في الصف ويقرأه النموذج)
    assert.equal(typeof seed.description, 'string', `seed ${seed.id} missing one-line description`)
    assert.ok(seed.description.length > 20, `seed ${seed.id} description too thin`)
  }
})

test('مهارات شات بلا أدوات ملفات: لا grep ولا أوامر نظام ولا أدوات ملفات', () => {
  for (const seed of BUILTIN_SKILL_SEEDS) {
    assert.doesNotMatch(seed.prompt, /\bgrep\b|\bbash\b|\bread_file\b|\bwrite_file\b|\bapply_patch\b|\bterminal\b/i, `skill ${seed.id} asks for file tools`)
  }
})

test('قائمة التنظيف: الـ27 مهارة Claude/Superpowers المعروفة للتنقية (بعد استثناء بذرتين مدمجتين تحملان معرفات قديمة)', () => {
  assert.equal(LEGACY_CLAUDE_SKILL_IDS.length, 27)
  // v3.8.1 — هاتان البذرتان مدمجتان حاليتان؛ لا يجوز أن تُنقّى تفعيلاتهما.
  assert.ok(BUILTIN_SKILL_SEEDS.some((seed) => seed.id === 'skill-doc-coauthoring'))
  assert.equal(LEGACY_CLAUDE_SKILL_IDS.includes('skill-doc-coauthoring'), false)
  assert.equal(LEGACY_CLAUDE_SKILL_IDS.includes('skill-internal-comms'), false)
  assert.ok(LEGACY_CLAUDE_SKILL_IDS.includes('skill-claude-api'))
  assert.ok(LEGACY_CLAUDE_SKILL_IDS.includes('skill-docx'))
  assert.ok(LEGACY_CLAUDE_SKILL_IDS.includes('skill-writing-skills'))
})

test('بوابة: لا ملف أجسام مؤجل ولا hydration بعد الآن', () => {
  const storeSrc = read('src/services/integrations/store.ts')
  assert.equal(storeSrc.includes('builtinSkillPromptBodies'), false, 'deferred bodies import still present in store')
  assert.equal(storeSrc.includes('hydrateBuiltinSkillPrompts'), false, 'hydration removed in 0.7.0')
  const registrySrc = read('src/services/integrations/builtinSkillLibrary.ts')
  assert.equal(registrySrc.includes("import('./builtinSkillPromptBodies.js')"), false)
})

test('بوابة: تنظيف مخزن المستخدم من مهارات Claude يعمل مرة واحدة', () => {
  const storeSrc = read('src/services/integrations/store.ts')
  assert.ok(storeSrc.includes('chat-demo:skills-gemo-library-migration'), 'purge migration key missing')
  assert.ok(storeSrc.includes('purgeLegacyClaudeSkills'), 'purge function missing')
})

test('بوابة: تبويب Bank ظاهر في مركز المهارات (نظام واحد)', () => {
  const center = read('src/components/plugins/PluginCenter.tsx')
  assert.ok(center.includes('useSkillBank'), 'Bank store not wired into the skills center')
  assert.ok(center.includes("'bank'"), 'Bank tab missing')
})

test('بوابة: لا selfCheck ولا qualityGate في البث إطلاقاً (شات فقط)', () => {
  const streamSrc = read('src/services/chat/store/stream/index.ts')
  assert.equal(streamSrc.includes('selfCheck'), false, 'selfCheck must be fully gone from the stream')
  assert.equal(streamSrc.includes('qualityGate'), false, 'qualityGate must be fully gone from the stream')
})
