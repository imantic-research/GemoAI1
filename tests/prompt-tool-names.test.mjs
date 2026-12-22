#!/usr/bin/env node
/**
 * عقد أسماء الأدوات في طبقة البرومبت (prompt-tool-names contract).
 *
 * الجذر: أي اسم أداة يُذكر نصيًا داخل أي ملف تحت src/services/policy/prompt/
 * يجب أن يكون أداة حقيقية مسجلة في src/services/tools/core/registry.ts —
 * يمنع تكرار مشكلة write_file (اسم أداة وهمي داخل تعليمات حية أدت لسلوك
 * غير صادق من النموذج: يَعِد بقدرة تنفيذ لا وجود لها). كما منع هذا العقد
 * بقاء أفعال خدمات متصلة محذوفة داخل TOOL_POLICY بعد إزالة طبقة الاتصالات.
 *
 * القاعدة:
 *  - كل رمز snake_case من مقطعين أو أكثر داخل ملفات البرومبت يجب أن يكون
 *    اسم أداة مسجلًا، أو ضمن قائمة «عقود غير أدوات» الموثقة أدناه.
 *  - القائمة تُبنى من السجل الحي عند كل تشغيل (بلا أي تخزين مؤقت).
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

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
  clear() {
    this.store.clear()
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const { coreRegistry } = await (await import('../scripts/unit-build.mjs')).buildAndGet()

const registered = new Set(coreRegistry.listTools().map((tool) => tool.name))

/** عقود واجهة ليست أدوات تنفيذ (بطاقات/بروتوكولات UI) — موثقة ولا تُعد أدوات */
const NON_TOOL_CONTRACT_IDS = new Set(['ask_user'])

/** وسوم XML لأقسام البرومبت — بنية نصية وليست أسماء أدوات */
const PROMPT_XML_TAGS = new Set([
  'core_identity',
  'personality_and_tone',
  'project_knowledge',
  'injection_defense',
  'operating_rules',
  'reasoning_discipline',
  'effort_calibration',
  'self_correction',
  'verify_before_send',
  'intent_understanding',
  'domain_calibration',
  'ask_policy',
  'calibrated_language',
  'response_policy',
  'language_policy',
  'tool_policy',
  'model_capabilities',
  'knowledge_boundary',
  'context_policy',
  'continuity_memory',
  'safety_policy',
  'writing_quality',
  'output_format',
  'few_shot_anchors',
  'interactive_cards',
  'slide_deck',
  'do_not_list',
])

/** معرّفات أوضاع الاستجابة والنبرة في طبقة Response Intelligence (ليست أدوات) */
const RESPONSE_MODE_IDS = new Set([
  'casual_chat',
  'quick_fact',
  'writing_translation',
  'warm_casual',
  'natural_helpful',
  'editorial_craft',
  'direct_technical',
])

const promptDir = resolve(root, 'src/services/policy/prompt')
const promptFiles = readdirSync(promptDir).filter((file) => file.endsWith('.ts'))

test('prompt-tool-names: كل اسم أداة snake_case في طبقة البرومبت موجود في core/registry.ts', () => {
  assert.ok(promptFiles.length > 0, 'prompt directory must exist')
  const offenders = []
  for (const file of promptFiles) {
    const src = readFileSync(resolve(promptDir, file), 'utf8')
    const candidates = new Set(src.match(/\b[a-z]+(?:_[a-z0-9]+)+\b/g) ?? [])
    for (const candidate of candidates) {
      if (
        NON_TOOL_CONTRACT_IDS.has(candidate) ||
        PROMPT_XML_TAGS.has(candidate) ||
        RESPONSE_MODE_IDS.has(candidate)
      ) {
        continue
      }
      if (!registered.has(candidate)) {
        offenders.push(`${file}: "${candidate}" is not a registered tool`)
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `phantom tool names in prompt layer (must match core/registry.ts):\n  ${offenders.join('\n  ')}`
  )
})

