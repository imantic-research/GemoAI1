#!/usr/bin/env node
// Skill Registry Contract tests — v0.6.3 (Round 5)
// العقد: أجسام المهارات (prompts) لا تدخل الحزمة الابتدائية — Registry خفيف ثابت،
// أجسام على الطلب (كاش + إعادة محاولة)، ولا تغيير في سلوك الاختيار/الترتيب/النتائج.
// + بوابة selfCheck/acorn: لا استيراد ثابت في البث (acorn خارج main.js).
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
const { BUILTIN_SKILL_SEEDS, loadBuiltinSkillPrompts, applyBuiltinSkillPrompts } = skillLibrary

test('السجل الخفيف: 29 مهارة metadata بلا أجسام (لا prompt في الحزمة الابتدائية)', () => {
  assert.equal(BUILTIN_SKILL_SEEDS.length, 29)
  const ids = BUILTIN_SKILL_SEEDS.map((s) => s.id)
  assert.equal(new Set(ids).size, 29, 'duplicate ids')
  for (const seed of BUILTIN_SKILL_SEEDS) {
    assert.equal('prompt' in seed, false, `seed ${seed.id} carries a prompt body`)
    assert.equal(typeof seed.name, 'string')
    assert.equal(['dev', 'writing', 'analysis', 'learning', 'custom'].includes(seed.category), true)
    assert.equal(seed.builtIn, true)
  }
})

test('الأجسام مؤجلة وتكتمل: كل مهارة لها نص غير فارغ (لا مهارة مفقودة)', async () => {
  const prompts = await loadBuiltinSkillPrompts()
  for (const seed of BUILTIN_SKILL_SEEDS) {
    assert.equal(typeof prompts[seed.id], 'string', `missing body for ${seed.id}`)
    assert.ok(prompts[seed.id].length > 0, `empty body for ${seed.id}`)
  }
})

test('الكاش: الاستدعاءات اللاحقة تعيد نفس الوعد (لا إعادة تحميل)', async () => {
  const first = loadBuiltinSkillPrompts()
  const second = loadBuiltinSkillPrompts()
  assert.equal(first, second, 'cache busted between calls')
  await first
})

test('applyBuiltinSkillPrompts نقية: تملأ المدمجات الفارغة فقط وتحفظ الترتيب', async () => {
  const prompts = await loadBuiltinSkillPrompts()
  const [builtinId, builtinId2] = BUILTIN_SKILL_SEEDS.slice(0, 2).map((s) => s.id)
  const skills = [
    { id: builtinId, name: 'A', prompt: '', enabled: true, builtIn: true, category: 'dev', createdAt: 0 },
    { id: 'custom-user', name: 'Mine', prompt: 'my own', enabled: true, builtIn: false, category: 'custom', createdAt: 99 },
    { id: builtinId2, name: 'B', prompt: 'user edited this', enabled: true, builtIn: true, category: 'dev', createdAt: 0 },
    { id: 'skill-unknown-id', name: 'X', prompt: '', enabled: false, builtIn: true, category: 'dev', createdAt: 0 },
  ]
  const out = applyBuiltinSkillPrompts(skills, prompts)
  // الترتيب والعدد كما هما
  assert.equal(out.length, skills.length)
  assert.deepEqual(out.map((s) => s.id), skills.map((s) => s.id))
  // المدمجة الفارغة امتلأت من الأجسام
  assert.equal(out[0].prompt, prompts[builtinId])
  // المهارة الخاصة وتعديل المستخدم لم يُمسّا
  assert.equal(out[1].prompt, 'my own')
  assert.equal(out[2].prompt, 'user edited this')
  // معرف غير موجود في الأجسام يبقى فارغاً (لا اختلاق)
  assert.equal(out[3].prompt, '')
})

// ---- بوابات بنيوية: ما يمنع الانحدار مستقبلاً ----
test('بوابة: store.ts لا يستورد الأجسام ثابتاً (الRegistry فقط)', () => {
  const storeSrc = read('src/services/integrations/store.ts')
  assert.equal(storeSrc.includes('builtinSkillPromptBodies'), false)
  assert.equal(storeSrc.includes('BUILTIN_SKILL_LIBRARY'), false)
  assert.equal(storeSrc.includes('hydrateBuiltinSkillPrompts'), true)
})

test('بوابة: الRegistry يستورد الأجسام ديناميكياً فقط', () => {
  const registrySrc = read('src/services/integrations/builtinSkillLibrary.ts')
  assert.equal(registrySrc.includes("import('./builtinSkillPromptBodies.js')"), true)
  assert.equal((registrySrc.match(/from '\.\/builtinSkillPromptBodies/g) ?? []).length, 0)
})

test('بوابة: لوحة المهارات وصفحة التفاصيل تستدعيان hydration عند الفتح', () => {
  assert.equal(read('src/components/plugins/PluginCenter.tsx').includes('void hydrateBuiltinSkillPrompts()'), true)
  assert.equal(read('src/components/plugins/SkillDetailPage.tsx').includes('void hydrateBuiltinSkillPrompts()'), true)
})

test('بوابة: بناء الطلب يضمن hydration قبل حقن المهارات في system prompt', () => {
  const engineSrc = read('src/services/chat/store/engine.ts')
  // hydration قبل استدعاء getSystemPrompt في buildOpenAIRequest
  const hydratePos = engineSrc.indexOf('await hydrateBuiltinSkillPrompts()')
  const promptPos = engineSrc.indexOf('getSystemPrompt(injections.persona')
  assert.ok(hydratePos > -1 && promptPos > hydratePos, 'hydrate must precede getSystemPrompt in engine')
  const streamSrc = read('src/services/chat/store/stream/index.ts')
  assert.ok(streamSrc.includes('await hydrateBuiltinSkillPrompts()'), 'stream plan path hydrates')
})

test('بوابة: acorn/selfCheck بلا استيراد ثابت في البث (خارج main.js)', () => {
  const streamSrc = read('src/services/chat/store/stream/index.ts')
  assert.equal((streamSrc.match(/from '\.\.\/\.\.\/\.\.\/agent\/selfCheck/g) ?? []).length, 0, 'static selfCheck import in stream')
  assert.equal(streamSrc.includes("await import('../../../agent/selfCheck.js')"), true, 'dynamic selfCheck import missing')
  // qualityGate وcontext استيراد نوعي فقط (يُمحى وقت الترجمة)
  assert.equal(read('src/services/agent/qualityGate.ts').includes('import type { FileCheck }'), true)
  assert.equal(read('src/services/chat/store/stream/context.ts').includes('import type { SelfCheckResult }'), true)
})
