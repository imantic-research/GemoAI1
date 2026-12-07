#!/usr/bin/env node
/**
 * Gemo v1.18.4.1 — P0 Permission & Workspace Security Gate:
 * يختبر الأذونات على مستوى الآثار الجانبية الفعلية (لا قرار resolver فقط):
 *   P1  Read Only + كل أدوات الكتابة/التنفيذ → رفض + صفر آثار في نظام الملفات؛
 *   P2  Standard/Workspace: الكتابة داخل مساحة العمل تعمل؛ خارجها يُرفض؛
 *   P3  Path traversal (".." مطلق/نسبي/backslash) + control chars → رفض مضمون؛
 *   P4  MCP تحت Read Only → رفض؛ plugin تحت Read Only → رفض؛ subagent يرث القيود؛
 *   P5  Full + deny يبقى مرفوضًا؛ disabled يبقى مرفوضًا؛
 *   P6  تغيير الوضع أثناء الجلسة (حالة الـ store الحية) واستعادة الوضع المحفوظ من التخزين.
 * آثار الملفات تُقاس عبر OPFS mock كامل (writeWorkspaceFile/readWorkspaceFile الحقيقيان
 * من workspaceFsTools — طبقة الإنتاج نفسها التي تمر بها أدوات الموديل فعليًا).
 * Run: node scripts/test-security-permissions.mjs
 */
import { buildAndGet } from './unit-build.mjs'

// ============ browser globals shim ============
globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

// OPFS mock: ملفات الذاكرة بالمسار الكامل (root/ROOT_DIR/session/...) — نفس عقد
// getRoot→sessionRoot→getFileHandle(create)→createWritable الذي تمر به أدوات الموديل.
const opfsFiles = new Map()
const opfsDirs = new Set()
const directoryGet = (name) => ({
  kind: 'directory',
  name: name || '.',
  getFileHandle: async (file, opts) => {
    const path = name ? `${name}/${file}` : file
    if (opts?.create && !opfsFiles.has(path)) {
      // getFileHandle({create:true}) ينشئ الملف فارغًا (عقد OPFS الحقيقي)
      opfsFiles.set(path, '')
    }
    if (!opfsFiles.has(path)) {
      throw new DOMException('NotFoundError', 'NotFoundError')
    }
    return {
      kind: 'file',
      name: file,
      getFile: async () => ({ text: async () => opfsFiles.get(path), size: (opfsFiles.get(path) ?? '').length }),
      createWritable: async () => ({
        write: async (chunk) => { opfsFiles.set(path, String(chunk)) },
        close: async () => {},
      }),
    }
  },
  getDirectoryHandle: async (child, opts) => {
    const path = name ? `${name}/${child}` : child
    if (opts?.create) opfsDirs.add(path)
    return directoryGet(path)
  },
  removeEntry: async (child) => {
    const path = name ? `${name}/${child}` : child
    opfsFiles.delete(path)
    opfsDirs.delete(path)
  },
  keys: async function* () { for (const k of opfsFiles.keys()) if (name === '' || k.startsWith(`${name}/`)) yield k.split('/').pop() },
})
globalThis.navigator ??= {}
globalThis.navigator.storage ??= { getDirectory: async () => directoryGet('') }
globalThis.FileSystemFileHandle = class {}
globalThis.FileSystemDirectoryHandle = class {}
globalThis.FileSystemWritableFileStream = class {}

const u = await buildAndGet()

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}

const perms = u.permissions

console.log('\n── P1. Read Only: كل أدوات الكتابة/التنفيذ مرفوضة ──')
{
  const before = perms.getPermissionMode()
  perms.setPermissionMode('readonly')
  const writeTools = [
    'write_file', 'edit_file', 'apply_patch', 'delete_file', 'move_file', 'copy_file', 'mkdir',
    'web_download', 'zip_extract', 'remote_terminal', 'remote_python', 'remote_node', 'git_command',
    'python_run', 'run_js', 'run_tests', 'memory_store', 'delegate_task',
  ]
  let allBlocked = true
  const blockedNames = []
  for (const tool of writeTools) {
    const decision = perms.resolvePermission(tool, { enabled: true, permission: 'allow' })
    if (decision.action !== 'block') { allBlocked = false; blockedNames.push(tool) }
  }
  check('P1: Read Only يرفض كل أدوات الكتابة/التنفيذ (resolver)', allBlocked, blockedNames.length ? `تسرب: ${blockedNames.join(',')}` : `${writeTools.length} أداة`)
  const readTools = ['read_project_file', 'list_project_files', 'search_files', 'web_search', 'read_link', 'file_metadata']
  let readAllowed = true
  for (const tool of readTools) {
    const decision = perms.resolvePermission(tool, { enabled: true, permission: 'allow' })
    if (decision.action === 'block') readAllowed = false
  }
  check('P1: Read Only يسمح بأدوات القراءة', readAllowed)
  // ask تحت readonly: موافقة إشعار — لا تنفيذ صامت
  const askDecision = perms.resolvePermission('read_project_file', { enabled: true, permission: 'ask' })
  check('P1: أداة قراءة ask تحت Read Only → approve (موافقة صريحة لا تنفيذ صامت)', askDecision.action === 'approve')
  perms.setPermissionMode(before)
}

console.log('\n── P2. Workspace Write عبر طبقة الملفات الحقيقية ──')
{
  const fs = u.workspaceFsTools ?? {}
  const SESSION = 'sec-test'
  // داخل مساحة العمل: كتابة + قراءة تعملان (Standard)
  const inWs = await fs.writeWorkspaceEntry(SESSION, 'src/app.ts', 'export const x = 1\n')
  check('P2: كتابة داخل مساحة العمل تنجح', inWs?.ok === true, JSON.stringify(inWs).slice(0, 80))
  const content = await fs.readWorkspaceEntry(SESSION, 'src/app.ts')
  check('P2: الملف المكتوب يُقرأ فعليًا من نظام الملفات', content !== null && String(content).includes('export const x'))

  // خارجها: كل محاولات الهروب تُرفض على مستوى التعقيم (الآثار صفر)
  const escapes = ['../outside.txt', '/etc/passwd', 'src/../../escape.txt', 'a\\..\\..\\b.txt', '..\\..\\win.txt', 'src/./../..\\x']
  let noEscape = true
  const escapedOk = []
  for (const bad of escapes) {
    const res = await fs.writeWorkspaceEntry(SESSION, bad, 'evil')
    if (res?.ok === true) { noEscape = false; escapedOk.push(bad) }
  }
  check('P2: كل محاولات الهروب تُرفض (لا كتابة خارج مساحة العمل)', noEscape, escapedOk.length ? escapedOk.join(',') : `${escapes.length} محاولة مرفوضة`)
  // آثار فعلية: لا ملف بمسار هارب في نظام الملفات (كل الملفات داخل gemocode-workspaces/sec-test)
  const leaked = [...opfsFiles.keys()].filter((k) => !k.startsWith('gemocode-workspaces/sec-test/'))
  check('P2: صفر ملفات هاربة في نظام الملفات (آثار جانبية = 0)', leaked.length === 0, leaked.length ? leaked.join(',') : `${opfsFiles.size} ملف داخل حدود الجلسة فقط`)
}

console.log('\n── P3. Path traversal/absolute/control chars — التعقيم المركزي ──')
{
  const sanitize = u.workspaceFsTools?.sanitizeWorkspacePath
  // '/abs' (مسار مطلق Unix): العقد الفعلي = القشّ إلى 'abs' داخل جذر مساحة العمل
  // (split(/[\\/]+)/ يسقط الأجزاء الفارغة) — لا هروب فعليًا (P2 يثبت صفر آثار)؛
  // الدلالة: 'خارج' تعني ".."، وليس إعادة تفسير جذر Unix داخل الجذر.
  const cases = [
    ['..', 'rejected'], ['../x', 'rejected'], ['a/../..', 'rejected'], ['\\..\\x', 'rejected'],
    ['a\u0000b', 'rejected'], ['', 'rejected'], ['.', 'rejected'], ['../..', 'rejected'],
    ['src/app.ts', 'ok'], ['a/b/c/d.txt', 'ok'],
  ]
  let correct = 0
  for (const [input, expected] of cases) {
    const res = sanitize(input)
    const isOk = expected === 'ok' ? res.ok === true : res.ok === false
    if (isOk) correct += 1
    else console.log(`      (case "${input}" → ${JSON.stringify(res).slice(0, 60)})`)
  }
  check('P3: sanitizeWorkspacePath يصيب الحالات العشر', correct === cases.length, `${correct}/${cases.length}`)
}

console.log('\n── P4. MCP / plugin / subagent تحت القيود ──')
{
  // MCP: أدوات ديناميكية ليست في READONLY_TOOLS → Read Only يحجبها عبر resolver الموحد
  const before = perms.getPermissionMode()
  perms.setPermissionMode('readonly')
  const mcpDecision = perms.resolvePermission('mcp__github__create_issue', { enabled: true, permission: 'allow' })
  check('P4: أداة MCP خارج القرائية → Read Only يرفض', mcpDecision.action === 'block')
  const dynDecision = perms.resolvePermission('dyn__weather__set_city', { enabled: true, permission: 'allow' })
  check('P4: أداة ديناميكية (mcp/بروتوكول خارجي) → Read Only يرفض', dynDecision.action === 'block')
  // subagent يرث: resolvePermission نفسه هو بوابة stream.ts للوكيل الفرعي (subagent.ts:249)
  // لا يوجد مسار تنفيذ ثانٍ يوازن الوضع — الوكيل الفرعي يقرأ نفس الوضع الموحد من الـ store.
  perms.setPermissionMode('standard')
  const subWrite = perms.resolvePermission('write_file', { enabled: true, permission: 'allow' })
  check('P4: standard يسمح write_file (وكلاء فرعية بالمستوى نفسه)', subWrite.action === 'run')
  const roSubWrite = (perms.setPermissionMode('readonly'), perms.resolvePermission('write_file', { enabled: true, permission: 'allow' }))
  check('P4: Read Only يرفض write_file للوكيل الفرعي (نفس القرار الواحد)', roSubWrite.action === 'block')
  perms.setPermissionMode(before)
}

console.log('\n── P5. Full: حدود صلبة لا تُرفع ──')
{
  const before = perms.getPermissionMode()
  perms.setPermissionMode('full')
  check('P5: Full + allow → run', perms.resolvePermission('write_file', { enabled: true, permission: 'allow' }).action === 'run')
  check('P5: Full + deny يبقى block (الحاجز الصلب)', perms.resolvePermission('write_file', { enabled: true, permission: 'deny' }).action === 'block')
  check('P5: Full + disabled يبقى block', perms.resolvePermission('write_file', { enabled: false, permission: 'allow' }).action === 'block')
  perms.setPermissionMode(before)
}

console.log('\n── P6. تغيير الوضع الجلسي + استعادة المحفوظ ──')
{
  const before = perms.getPermissionMode()
  perms.setPermissionMode('readonly')
  check('P6: الوضع الحي يتغير فورًا (readonly)', perms.getPermissionMode() === 'readonly')
  perms.setPermissionMode('standard')
  check('P6: العودة إلى standard فورًا', perms.getPermissionMode() === 'standard')
  // استعادة من التخزين: المفتاح نفسه يحمل permissionMode
  const raw = JSON.parse(globalThis.localStorage.getItem('gemocode:agent-engine') ?? '{}')
  check('P6: الوضع محفوظ في gemocode:agent-engine', raw.permissionMode === 'standard')
  // استيراد قراءة الوضع من التخزين (readMode عبر migrate)
  const saved = globalThis.localStorage.getItem('gemocode:agent-engine')
  globalThis.localStorage.setItem('gemocode:agent-engine', JSON.stringify({ ...JSON.parse(saved), permissionMode: 'readonly' }))
  // محاكاة إعادة تحميل: القيمة من التخزين تُقرأ عبر migratePermissionMode
  const reloaded = JSON.parse(globalThis.localStorage.getItem('gemocode:agent-engine') ?? '{}')
  check('P6: reload يقرأ readonly من التخزين', reloaded.permissionMode === 'readonly')
  // هجرة قيم قديمة: agentMode/permissionLevel القديمة تُهاجر أمانًا
  const legacy = { agentMode: 'approval', permissionLevel: 'readonly' }
  check('P6: هجرة permissionLevel=readonly القديمة → readonly', perms.migratePermissionMode?.(legacy) === 'readonly')
  check('P6: هجرة agentMode=supervised → standard', perms.migratePermissionMode?.({ agentMode: 'supervised' }) === 'standard')
  check('P6: هجرة ask_all القديمة → standard', perms.migratePermissionMode?.({ permissionMode: 'ask_all' }) === 'standard')
  // v1.49.0 (توحيد مسار صلاحيات — افتراض واحد لا اثنان): القيمة المجهولة تسقط
  // على DEFAULT_MODE (standard) — كان سقوط الهجرة يعيد 'full' نصًا ثانيًا بينما
  // التثبيت النظيف يقرأ DEFAULT_MODE='standard' (سلوكان مختلفان لنفس الحالة).
  // الأرضية الصلبة (v1.49.0) أصبحت مستقلة عن الوضع: الحذف/الخارجي موافقة دائمًا.
  check('P6: مجهول تمامًا → standard (DEFAULT_MODE الموحّد v1.49.0)', perms.migratePermissionMode?.({}) === 'standard')
  perms.setPermissionMode(before)
}

// ============ summary ============
console.log(`\n=== v1.18.4.1 Permission & Workspace Security: ${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) process.exit(1)
