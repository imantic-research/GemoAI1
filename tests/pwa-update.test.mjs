#!/usr/bin/env node
/**
 * pwa-update — v2.25: جذر «حدّثت على الكمبيوتر لكن الهاتف ما زال على
 * التصميم القديم» (أيفون وأندرويد).
 *
 *  1. قرار إعادة التحميل النقي (updatePolicy): حارس {version, at} + إعادة
 *     محاولة مقيدة تمنع العالق الدائم وتحارب حلقات الرeload.
 *  2. تسجيل PWA eager ورادار sw.js: sw.js يُسجَّل عند الإقلاع لا كسولاً داخل
 *     خادم المعاينة، مع فحص تحديث عند visibilitychange/pageshow/online ودوري.
 *  3. كاش محسوب بالإصدار: sw.js يسمي كاشاته بنسخة البناء فتنظف activate
 *     كاشات النشرات القديمة، مع SKIP_WAITING.
 *  4. /version و/healthz بـno-store في الـWorker، ووسوم iOS standalone في
 *     index.html.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const { updatePolicy: policy } = await (await import('../scripts/unit-build.mjs')).buildAndGet()

/* ---------- 1. قرار إعادة التحميل النقي ---------- */

test('updatePolicy: first sight of a new version always reloads (no guard)', () => {
  assert.equal(policy.shouldReloadForVersion(null, '2.25.0', 1_000, 900_000), true)
})

test('updatePolicy: a guard for a different version does not block the new one', () => {
  const guard = { version: '2.24.0', at: 1_000 }
  assert.equal(policy.shouldReloadForVersion(guard, '2.25.0', 1_001, 900_000), true)
})

test('updatePolicy: same version inside the window is blocked (reload-loop guard)', () => {
  const guard = { version: '2.25.0', at: 1_000 }
  assert.equal(policy.shouldReloadForVersion(guard, '2.25.0', 1_000 + 899_999, 900_000), false)
})

test('updatePolicy: same version after the window allows one bounded retry (un-wedges stale devices)', () => {
  const guard = { version: '2.25.0', at: 1_000 }
  assert.equal(policy.shouldReloadForVersion(guard, '2.25.0', 1_000 + 900_000, 900_000), true)
})

test('updatePolicy: guard round-trip and legacy plain-string tolerance', () => {
  const guard = { version: '2.25.0', at: 42 }
  assert.deepEqual(policy.parseReloadGuard(policy.serializeReloadGuard(guard)), guard)
  assert.equal(policy.parseReloadGuard('2.25.0'), null, 'legacy raw string is treated as no guard')
  assert.equal(policy.parseReloadGuard('{broken'), null)
  assert.equal(policy.parseReloadGuard(null), null)
})

/* ---------- 2. تسجيل PWA eager ورادار التحديث ---------- */

test('pwaRegister: sw.js is registered eagerly with updateViaCache none', () => {
  const src = read('src/services/pwaRegister.ts')
  assert.ok(src.includes("navigator.serviceWorker.register(SW_URL"), 'registration happens in the module')
  assert.ok(src.includes("updateViaCache: 'none'"), 'the SW script bypasses the HTTP cache on update checks')
  assert.ok(src.includes("const SW_URL = '/sw.js'"), 'the PWA worker URL is rooted')
})

test('pwaRegister: update checks fire on visibilitychange, pageshow (iOS bfcache) and online', () => {
  const src = read('src/services/pwaRegister.ts')
  assert.ok(src.includes("addEventListener('visibilitychange'"), 'foreground return triggers an update check')
  assert.ok(src.includes("addEventListener('pageshow'"), 'iOS bfcache restore triggers an update check')
  assert.ok(src.includes("addEventListener('online'"), 'network return triggers an update check')
  assert.ok(src.includes('registration?.update()'), 'triggerSWUpdate performs a real update check')
})

test('pwaRegister: main.tsx starts PWA updates at boot (not only inside the preview server)', () => {
  const main = read('src/main.tsx')
  assert.ok(main.includes("from './services/pwaRegister.js'"), 'main imports the PWA register module')
  assert.ok(main.includes('startPwaUpdates()'), 'boot starts eager registration and update radar')
  const preview = read('src/services/preview/previewServer.ts')
  assert.ok(preview.includes('ensurePreviewServer'), 'the preview server keeps its own readiness flow')
})

/* ---------- 3. راصد النسخة: حارس مقيد + pageshow + فحص sw قبل الرeload ---------- */

test('versionCheck: uses the pure updatePolicy guard with a bounded retry window', () => {
  const src = read('src/services/versionCheck.ts')
  assert.ok(src.includes('shouldReloadForVersion'), 'the reload decision is delegated to updatePolicy')
  assert.ok(src.includes('RELOAD_RETRY_WINDOW_MS'), 'a retry window exists instead of a permanent block')
  assert.ok(src.includes('parseReloadGuard'), 'the guard is parsed as {version, at}')
})

test('versionCheck: triggers a SW update before reloading and listens to pageshow/online', () => {
  const src = read('src/services/versionCheck.ts')
  assert.ok(src.includes('triggerSWUpdate()'), 'the fresh worker is requested before the reload')
  assert.ok(src.includes("addEventListener('pageshow'"), 'iOS bfcache restore re-checks the version')
  assert.ok(src.includes("addEventListener('online'"), 'network return re-checks the version')
  assert.ok(src.includes('getBuildVersion'), 'the build version is read lazily (import-safe without DOM)')
})

/* ---------- 4. كاش محسوب بالإصدار ووسوم iOS ---------- */

test('sw.ts: cache names are derived from the build version so activate purges old releases', () => {
  const src = read('src/sw.ts')
  assert.ok(src.includes('__APP_VERSION__'), 'the build version is injected into the worker bundle')
  assert.ok(src.includes('gemo-shell-${BUILD_VERSION}'), 'the shell cache is versioned')
  assert.ok(src.includes('gemo-runtime-${BUILD_VERSION}'), 'the runtime cache is versioned')
  assert.ok(!src.includes("'gemo-shell-v1'"), 'the static v1 cache name is gone')
  assert.ok(src.includes("data?.type === 'SKIP_WAITING'"), 'a waiting worker can be activated on demand')
})

test('rspack.config.ts injects __APP_VERSION__ next to __API_ORIGIN__', () => {
  const src = read('rspack.config.ts')
  assert.ok(src.includes('__APP_VERSION__: JSON.stringify(version)'), 'DefinePlugin injects the package version')
})

test('worker /version and /healthz are no-store so the update radar never reads a stale version', () => {
  const src = read('worker/src/index.ts')
  assert.ok(
    src.includes("path === '/version'") && src.includes("path === '/healthz'"),
    'the no-store branch covers the public version and liveness routes'
  )
})

test('index.html declares iOS standalone meta tags (home-screen PWA mode)', () => {
  const html = read('src/index.html')
  assert.ok(html.includes('apple-mobile-web-app-capable'), 'iOS standalone capability flag exists')
  assert.ok(html.includes('mobile-web-app-capable'), 'the standardized capability flag exists')
  assert.ok(html.includes('application-version') === false, 'the version meta stays plugin-injected, not hand-written')
})
