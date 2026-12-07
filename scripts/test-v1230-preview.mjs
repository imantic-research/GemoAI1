#!/usr/bin/env node
/**
 * Gemo v1.23.0 — بوابة محرك المعاينة الحقيقي (unit):
 * - resolveProjectRef: مسارات نسبية/مطلقة/استعلام/اختراق جذر؛
 * - extractModuleSpecifiers: كل أشكال الاستيراد؛
 * - bundleModuleGraph: حزمة تنفَذ فعليًا في Node (named/default/namespace/
 *   side-effect/dynamic/re-export/دورات) بقيم مُتحقَّق منها؛
 * - assembleProjectDocument: اختيار الدخول + تضمين CSS + الحزمة + تشخيص المفقود؛
 * - previewMime + runBenchmarks (بوابة الانحدار) + ثوابت releaseMetrics.
 * 运行：node scripts/test-v1230-preview.mjs
 */
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAndGet } from './unit-build.mjs'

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

const { projectRuntime, webPreview, moduleBundler, previewMime, benchmarks, releaseMetrics } = await buildAndGet()

let passed = 0
const ok = (name, cond, detail = '') => {
  if (cond) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
    process.exitCode = 1
  }
}

// ---------- 1) resolveProjectRef ----------
const rpr = projectRuntime.resolveProjectRef
ok('ref: simple relative from root', rpr('', 'src/css/style.css') === 'src/css/style.css')
ok('ref: ./ from nested dir', rpr('src/js', './modules/utils.js') === 'src/js/modules/utils.js')
ok('ref: ../ one level', rpr('src/js', '../shared/config.js') === 'src/shared/config.js')
ok('ref: nested ../.. climb', rpr('src/js/modules', '../../shared/c.js') === 'src/shared/c.js')
ok('ref: 4×.. above root rejected', rpr('src/js/modules', '../../../../shared/c.js') === null)
ok('ref: query+fragment stripped', rpr('', 'app.js?v=2#top') === 'app.js')
ok('ref: dot-segments normalized', rpr('src', './css/../css/x.css') === 'src/css/x.css')
ok('ref: root escape rejected', rpr('', '../../etc/passwd') === null)
ok('ref: absolute URL rejected', rpr('', 'https://cdn.example.com/x.js') === null)
ok('ref: protocol-relative rejected', rpr('', '//host/x.js') === null)

// ---------- 2) المجمِّع: التقاط الاستيرادات عبر القناع (لا خطأ داخل السلاسل) ----------
{
  const tricky = {
    'm.js': `import { real } from './real.js';
const s = "import fake from './not-real.js';";
// import commented from './also-fake.js';
import bare from 'node:fs';
const dynamicVar = () => import(packageName);
export const use = () => real() + bare.length;
`,
    'real.js': `export const real = () => 'real-ok';
`,
  }
  const warnings = []
  const bundle = moduleBundler.bundleModuleGraph(['m.js'], {
    resolve: (ref) => (ref === './real.js' ? 'real.js' : null),
    read: (path) => tricky[path] ?? null,
  })
  warnings.push(...(bundle?.warnings ?? []))
  ok('bundler: string/comment imports ignored', bundle && !bundle.warnings.some((w) => w.includes('not-real') || w.includes('also-fake')), JSON.stringify(warnings))
  ok('bundler: bare npm warned honestly (not resolved silently)', bundle && bundle.warnings.some((w) => w.includes('node:fs')), JSON.stringify(warnings))
  ok('bundler: dynamic non-literal warned honestly', bundle && bundle.warnings.some((w) => w.includes('dynamic') || w.includes('packageName') || w.includes('import')), JSON.stringify(warnings))
  try {
    // eslint-disable-next-line no-new-func
    new Function(bundle.code)()
    ok('bundler: tricky module still executes (no syntax breakage)', true)
  } catch (error) {
    ok('bundler: tricky module still executes (no syntax breakage)', false, error.message)
  }
}

// ---------- 3) bundleModuleGraph — تنفيذ فعلي بقيم متحقق منها ----------
globalThis.window = globalThis // الحزمة تربط side-effect عبر var محلي — الشيم للاحتياط
const files = {
  'src/js/main.js': `import { greet } from './modules/utils.js';
import { appLabel } from '../modules/app.js';
import config from '../../shared/config.js';
import './side-effect.js';
import * as nsUtils from './modules/utils.js';
const out = [];
out.push(greet('Gemo') + '/' + appLabel() + '/' + config.env + '/' + nsUtils.greet('ns'));
import('./modules/utils.js').then((m) => { globalThis.__dyn = m.greet('dyn'); });
globalThis.__bundleOut = out.join('|');
`,
  'src/js/modules/utils.js': `import { prefix } from '../../../shared/config.js';
export const greet = (name) => prefix + '-' + name;
export default greet;
`,
  'src/modules/app.js': `export const appLabel = () => 'app-v1.23';
export function describe() { return 'multi-file-ok'; }
`,
  'shared/config.js': `const prefix = 'greet';
const env = 'browser-preview';
export { prefix };
export default { env };
export { env };
`,
  'src/js/side-effect.js': `globalThis.__sideRan = true;
`,
}
const bundle = moduleBundler.bundleModuleGraph(['src/js/main.js'], {
  resolve: (ref, fromPath) => {
    const dir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : ''
    const parts = []
    for (const seg of ref.startsWith('/') ? ref.slice(1).split('/') : [...dir.split('/').filter(Boolean), ...ref.split('/')]) {
      if (!seg || seg === '.') continue
      if (seg === '..') parts.pop()
      else parts.push(seg)
    }
    const path = parts.join('/')
    return files[path] ? path : null
  },
  read: (path) => files[path] ?? null,
})
ok('bundle: no warnings', bundle && bundle.warnings.length === 0, JSON.stringify(bundle?.warnings))
ok('bundle: all 5 modules included', bundle && bundle.modules.length === 5, JSON.stringify(bundle?.modules))
ok('bundle: no raw import statements survive', bundle && !/^\s*import\s/m.test(bundle.code))
ok('bundle: dep declarations emitted', bundle && bundle.code.includes('__gemo_req("src/js/modules/utils.js")'))
try {
  // eslint-disable-next-line no-new-func
  new Function(bundle.code)()
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 30))
  ok('bundle: executes clean', true)
  ok('bundle: named+default+namespace+dynamic values', globalThis.__bundleOut === 'greet-Gemo/app-v1.23/browser-preview/greet-ns', globalThis.__bundleOut)
  ok('bundle: dynamic import resolved', globalThis.__dyn === 'greet-dyn')
  ok('bundle: side-effect ran', globalThis.__sideRan === true)
} catch (error) {
  ok('bundle: executes clean', false, error.message)
}

// ---------- 4) assembleProjectDocument ----------
const projectFiles = [
  { name: 'index.html', content: '<!doctype html><html><head><link rel="stylesheet" href="src/css/style.css"></head><body><h1 id="t">Hi</h1><img src="assets/logo.svg" id="img"><div id="mod"></div><script type="module" src="src/js/main.js"></script></body></html>' },
  { name: 'src/css/style.css', content: '#t { color: red; }' },
  { name: 'src/js/main.js', content: "import { greet } from './modules/utils.js';\nimport { lost } from './nope.js';\ndocument.getElementById('mod').textContent = greet('x');\n" },
  { name: 'src/js/modules/utils.js', content: "export const greet = (n) => 'hi-' + n;\n" },
  { name: 'assets/logo.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>' },
]
const asm = webPreview.assembleProjectDocument(projectFiles, undefined, 'unit-1', { createBlobs: false })
ok('asm: entry resolved', asm && asm.entry === 'index.html')
ok('asm: css inlined', asm && asm.doc.includes('#t { color: red; }'))
ok('asm: module bundle embedded', asm && asm.doc.includes('data-gemo-module-bundle'))
ok('asm: missing import diagnosed', asm && (asm.missing.some((m) => m.includes('nope')) || asm.warnings.some((w) => w.includes('nope'))), JSON.stringify({ missing: asm?.missing, warnings: asm?.warnings }))
ok('asm: diagnostics injected as console.error', asm && asm.doc.includes('[gemo-preview] '))
ok('asm: blob skipped in Node (createBlobs=false)', asm && asm.blobCount === 0)
ok('asm: no-html-entry → null', webPreview.assembleProjectDocument([{ name: 'a.css', content: 'body{}' }], undefined, 'u2') === null)
ok('asm: duplicate basenames across dirs resolved by full path', (() => {
  const dup = [
    { name: 'index.html', content: '<link rel="stylesheet" href="a/style.css">' },
    { name: 'a/style.css', content: '.a{color:red}' },
    { name: 'b/style.css', content: '.b{color:blue}' },
  ]
  const result = webPreview.assembleProjectDocument(dup, undefined, 'u3', { createBlobs: false })
  return result && result.doc.includes('.a{color:red}') && !result.doc.includes('.b{color:blue}')
})())

// ---------- 5) previewMime ----------
ok('mime: html', previewMime.previewContentType('index.html').startsWith('text/html'))
ok('mime: module js', previewMime.previewContentType('app.mjs').startsWith('text/javascript'))
ok('mime: svg', previewMime.previewContentType('i.svg') === 'image/svg+xml')
ok('mime: woff2', previewMime.previewContentType('f.woff2') === 'font/woff2')
ok('mime: unknown octet-stream', previewMime.previewContentType('x.bin') === 'application/octet-stream')

// ---------- 6) runBenchmarks (بوابة الانحدار الرسمية) ----------
{
  const report = await benchmarks.runBenchmarks([
    { label: 'pass-score', kind: 'score', baseline: 0.5, tolerance: 0.2, run: () => 0.6 },
    { label: 'regress-score', kind: 'score', baseline: 0.9, tolerance: 0.1, run: () => 0.5 },
    { label: 'latency-ok', kind: 'latency_ms', baseline: 5, tolerance: 4, run: () => 3 },
    { label: 'latency-regress', kind: 'latency_ms', baseline: 1, tolerance: 1, run: () => 9 },
  ])
  ok('gate: pass/fail per kind', report.results.filter((r) => r.pass).length === 2)
  ok('gate: report fails with regressions', report.pass === false && report.regressions.length === 2)
  ok('gate: deltaPct positive = improvement', report.results[0].deltaPct > 0)
}

// ---------- 7) releaseMetrics ثوابت البيانات ----------
{
  const { RELEASE_METRICS, TOTAL_IMPROVEMENTS, RELEASE_SERIES, CONTEXT_IMPROVEMENTS } = releaseMetrics
  ok('metrics: 18 releases', RELEASE_METRICS.length === 18, String(RELEASE_METRICS.length))
  ok('metrics: total = 258 documented improvements', TOTAL_IMPROVEMENTS === 258, String(TOTAL_IMPROVEMENTS))
  ok('metrics: cumulative monotonic + final = total', (() => {
    let last = 0
    for (const r of RELEASE_SERIES) {
      if (r.cumulative <= last) return false
      last = r.cumulative
    }
    return last === TOTAL_IMPROVEMENTS
  })())
  ok('metrics: current release first', RELEASE_METRICS[0].version === 'v1.22.6')
  ok('metrics: 9 capability contexts', CONTEXT_IMPROVEMENTS.length === 9)
}

console.log(`\nv1230-preview: ${passed} passed`)
