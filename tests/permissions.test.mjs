#!/usr/bin/env node
// Permissions Contract tests — v0.6.3 (Round 6)
// عقد الصلاحيات الموحد: مصفوفة قرارات كاملة (مود × أداة × سياسة × أصل × وسائط)
// + بوابات بنيوية تمنع عودة تعارضات الجولة 6 (استثناء GET/HEAD مركزي، قوائم النطاقات،
// دليل الاسترداد عند ملف غير موجود، دليل البرومبت للملف الجديد).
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
const { permissions } = await (await import('../scripts/unit-build.mjs')).buildAndGet()
const { resolvePermission, setPermissionMode, HARD_CONFIRM_EVEN_IN_FULL, READONLY_TOOLS } = permissions

const AUTO = { enabled: true, permission: 'auto' }
const ASK = { enabled: true, permission: 'ask' }
const DENY = { enabled: true, permission: 'deny' }

test('Full Access: api_request GET/HEAD تُنفَّذ مباشرة (الوعد المطابق للتعليق)', () => {
  setPermissionMode('full')
  assert.equal(resolvePermission('api_request', AUTO, 'builtin', { method: 'GET' }).action, 'run')
  assert.equal(resolvePermission('api_request', AUTO, 'builtin', { method: 'get' }).action, 'run')
  assert.equal(resolvePermission('api_request', AUTO, 'builtin', { method: 'HEAD' }).action, 'run')
  // بلا method = GET افتراضياً (نفس دلالة المنفّذ) — تنفيذ مباشر
  assert.equal(resolvePermission('api_request', AUTO, 'builtin', {}).action, 'run')
  assert.equal(resolvePermission('api_request', AUTO, 'builtin').action, 'run')
})

test('Full Access: api_request POST يظل بالأرضية الصلبة (كتابة خارجية فعلية)', () => {
  setPermissionMode('full')
  assert.equal(resolvePermission('api_request', AUTO, 'builtin', { method: 'POST' }).action, 'approve')
})

test('الأرضية الصلبة سليمة: الأدوات الثمانية تُعتمد حتى في Full Access', () => {
  setPermissionMode('full')
  for (const name of HARD_CONFIRM_EVEN_IN_FULL) {
    if (name === 'api_request') {
      continue // GET معفى (اختبار مستقل أعلاه) — POST معتمد (اختبار أعلاه)
    }
    assert.equal(resolvePermission(name, AUTO, 'builtin', {}).action, 'approve', name)
  }
  // MCP بأصل خارجي يظل معتمداً حتى لو اسمه api_request
  assert.equal(resolvePermission('api_request', AUTO, 'mcp', { method: 'GET' }).action, 'approve')
})

test('Standard/Full: GET مباشر حتى مع سياسة ask (التصميم الأصلي — ask للPOST فقط)', () => {
  setPermissionMode('standard')
  assert.equal(resolvePermission('api_request', AUTO, 'builtin', { method: 'GET' }).action, 'run')
  // الافتراضي المصنعي لapi_request هو ask — GET يبقى مباشراً كما في مسار البث المشحون سابقاً
  assert.equal(resolvePermission('api_request', ASK, 'builtin', { method: 'GET' }).action, 'run')
  // POST يحترم ask
  assert.equal(resolvePermission('api_request', ASK, 'builtin', { method: 'POST' }).action, 'approve')
  // deny يمنع حتى GET
  assert.equal(resolvePermission('api_request', DENY, 'builtin', { method: 'GET' }).action, 'block')
})

test('Read Only: كل ما ليس قراءة فقط يُحجب — حتى GET', () => {
  setPermissionMode('readonly')
  assert.equal(resolvePermission('api_request', AUTO, 'builtin', { method: 'GET' }).action, 'block')
  assert.equal(resolvePermission('read_project_file', AUTO, 'builtin', {}).action, 'run')
  assert.equal(resolvePermission('write_file', AUTO, 'builtin', {}).action, 'block')
})

test('deny يسبق كل شيء في كل المودات', () => {
  for (const mode of ['readonly', 'standard', 'full']) {
    setPermissionMode(mode)
    assert.equal(resolvePermission('write_file', DENY, 'builtin', {}).action, 'block')
  }
})

test('اتساق القوائم: لا ميتا في READONLY وكل الأسماء حقيقية', () => {
  // عينات قراءة فقط تعمل في readonly، والكتابة محجوبة
  for (const name of ['web_search', 'list_project_files', 'read_project_file', 'search_files', 'tool_list_available']) {
    assert.equal(READONLY_TOOLS.has(name), true, name)
  }
})

test('بوابة: النطاقات متسقة — كل نطاقات الشات بلا أدوات مساحة عمل', () => {
  const src = read('src/services/tools/toolDiscovery.ts')
  for (const domain of ['research', 'coding', 'files', 'data', 'media', 'general']) {
    const list = src.match(new RegExp(`${domain}: \\[([^\\]]+)\\]`))?.[1] ?? ''
    assert.ok(list.length > 0, `domain ${domain} must not be empty`)
    assert.ok(!list.includes("'write_file'") && !list.includes("'edit_file'") && !list.includes("'python_run'"), `domain ${domain} must stay workspace-free`)
  }
})

test('بوابة: استثناء GET/HEAD مركزي في resolvePermission — لا منطق مكرر في المسارات', () => {
  const permSrc = read('src/services/tools/permissions.ts')
  assert.ok(permSrc.includes('apiRequestReadFetch'), 'centralized read-fetch waiver missing')
  // مسار البث: قرار واحد بالوسائط — لا استثناء محلي ولا تجاوز ask
  const streamTools = read('src/services/chat/store/stream/tools.ts')
  assert.equal(streamTools.includes('apiRequestReadMethod'), false, 'local waiver logic still in stream')
  assert.ok(streamTools.includes('resolvePermission(name, policy, toolOrigin, input)'), 'stream must pass args')
})

test('بوابة: لا توجيه لكتابة ملفات مساحة العمل في كود الأدوات (شات فقط)', () => {
  const toolsSrc = read('src/services/tools/tools.ts')
  assert.equal(toolsSrc.includes('create it directly with write_file'), false, 'write_file guidance must be gone')
})

test('بوابة: دليل Work يمنع القراءة قبل إنشاء ملف جديد', () => {
  // v0.9.0 — دليل التنفيذ صار وحدة برومبت مستقلة.
  const modulesSrc = read('src/services/policy/prompt/modules.ts')
  assert.ok(modulesSrc.includes('go straight to write_file with the complete content (never read a path that does not exist yet'))
})
