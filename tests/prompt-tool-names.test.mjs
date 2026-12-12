#!/usr/bin/env node
/**
 * عقد أسماء الأدوات في طبقة البرومبت (prompt-tool-names contract).
 *
 * الجذر: أي اسم أداة يُذكر نصيًا داخل أي ملف تحت src/services/policy/prompt/
 * يجب أن يكون أداة حقيقية مسجلة في src/services/tools/core/registry.ts —
 * يمنع تكرار مشكلة write_file (اسم أداة وهمي داخل تعليمات حية أدت لسلوك
 * غير صادق من النموذج: يَعِد بقدرة تنفيذ لا وجود لها).
 *
 * القاعدة:
 *  - كل رمز snake_case من مقطعين أو أكثر داخل ملفات البرومبت يجب أن يكون
 *    اسم أداة مسجلًا، أو ضمن قائمة «عقود غير أدوات» الموثقة أدناه.
 *  - الأفعال الموحدة الثمانية (search/read/list/create/update/delete/
 *    upload/send_message) تُفحص نصيًا مقابل السجل صفاً صفاً.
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

const promptDir = resolve(root, 'src/services/policy/prompt')
const promptFiles = readdirSync(promptDir).filter((file) => file.endsWith('.ts'))

test('prompt-tool-names: كل اسم أداة snake_case في طبقة البرومبت موجود في core/registry.ts', () => {
  assert.ok(promptFiles.length > 0, 'prompt directory must exist')
  const offenders = []
  for (const file of promptFiles) {
    const src = readFileSync(resolve(promptDir, file), 'utf8')
    const candidates = new Set(src.match(/\b[a-z]+(?:_[a-z0-9]+)+\b/g) ?? [])
    for (const candidate of candidates) {
      if (NON_TOOL_CONTRACT_IDS.has(candidate)) {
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

test('prompt-tool-names: الأفعال الموحدة الثمانية في TOOL_POLICY مطابقة للسجل حرفيًا', () => {
  const modulesSrc = readFileSync(resolve(promptDir, 'modules.ts'), 'utf8')
  const verbs = [
    'search',
    'read',
    'list',
    'create',
    'update',
    'delete',
    'upload',
    'send_message',
  ]
  for (const verb of verbs) {
    assert.ok(registered.has(verb), `unified verb "${verb}" must be a registered tool`)
  }
  assert.ok(
    modulesSrc.includes('(search/read/list/create/update/delete/upload/send_message)'),
    'TOOL_POLICY must list the eight unified verbs exactly as registered'
  )
})
