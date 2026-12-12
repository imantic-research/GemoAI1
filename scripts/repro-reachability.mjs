#!/usr/bin/env node
/**
 * v2.2.0-update (R4) — تحقق حي واحد لطبقة القابلية ضد مزود المستخدم
 * الحقيقي (discovery-api). التكلفة: جس واحد بـ max_tokens=1 (~توكنات قليلة).
 * تشغيل: node scripts/repro-reachability.mjs
 */
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'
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
const BASE_URL = 'https://discovery-api.intern-ai.org.cn/v1'
const API_KEY = process.env.DISCOVERY_API_KEY
if (!API_KEY) {
  console.error('set DISCOVERY_API_KEY first')
  process.exit(1)
}

const { reachability } = await (await import('./unit-build.mjs')).buildAndGet()

console.log('probing', BASE_URL, '…')
const verdict = await reachability.probeProviderReachability(BASE_URL, {
  apiKey: API_KEY,
  model: 'glm-5.3',
})
console.log('verdict:', JSON.stringify(verdict, null, 2))
console.log('cached :', JSON.stringify(reachability.reachabilityVerdict(BASE_URL)))
console.log('cooldown:', JSON.stringify(reachability.reachabilityCooldown(BASE_URL)))
if (!verdict.reachable) {
  process.exit(2)
}
