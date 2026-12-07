#!/usr/bin/env node
/**
 * Gemo v1.18.4 — PHASE E · Memory & Agent Intelligence Gate:
 *   E1  تقييم الذاكرة الحقيقي: 8 حالات ذهبية على محرك الاسترجاع نفسه
 *       (Recall@K / Precision@K / عزل الجلسات / كبت الحساس)؛
 *   E2  Context Budget Manager: حجز مخرجات + رتب حماية + قصّ بأسباب موثقة؛
 *   E3  Trail Budget: عتبة 0.22 لكل نافذة الموديل (قياس per-model)؛
 *   E4  مصنّف فشل الاسترداد: 10 أصناف بحدود صريحة — لا حلقات لا نهائية،
 *       المحتوى المستلم / الآثار الجانبية يمنعان إعادة المحاولة الكاملة.
 * Run: node scripts/test-v1184-memory-agent.mjs
 */
import { buildAndGet } from './unit-build.mjs'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, String(value)) },
  removeItem(key) { this.store.delete(key) },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

const u = await buildAndGet()
const evaluation = await import('file:///tmp/gemo-unit/services/memory/evaluation.js')
const contextBudget = await import('file:///tmp/gemo-unit/services/agent/contextBudget.js')

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}
globalThis.localStorage.removeItem('gemocode:memory-bank')

console.log('\n── E1. تقييم الذاكرة (8 حالات ذهبية على محرك حقيقي) ──')
{
  // بنك معزول: نملأ الحالات الذهبية ثم نسترجع بالمحرك الحقيقي
  const store = u.memoryStore
  // تنظيف ثم ملء كل الحالات
  for (const testCase of evaluation.GOLDEN_CASES) {
    for (const seedItem of testCase.seed) {
      store.addMemory(seedItem.content, seedItem.category, { source: 'user', baseScore: 0.9, ...(seedItem.sessionId ? { sessionId: seedItem.sessionId } : {}) })
    }
  }
  const evals = evaluation.evaluateRetrieval()
  for (const e of evals) {
    check(`E1: ${e.caseId} — ${e.ok ? 'OK' : 'FAIL'}`, e.ok, `recall=${e.recallAtK} precision=${e.precisionAtK}${e.irrelevantLeaked.length ? ` leaked=${JSON.stringify(e.irrelevantLeaked)}` : ''}`)
  }
  const summary = evaluation.summarizeEvaluation(evals)
  check('E1: الحالات الثماني كلها تمر', summary.passed === 8, `passed=${summary.passed}/8`)
  check('E1: Recall@K الكلي = 1.0', summary.macroRecallAtK === 1, String(summary.macroRecallAtK))
  check('E1: عزل الجلسات — صفر تسرب', summary.crossSessionLeaks === 0)
  check('E1: Precision@K ≥ 0.9', summary.macroPrecisionAtK >= 0.9, String(summary.macroPrecisionAtK))
  // تنظيف
  store.clearAllMemory()
}

console.log('\n── E2. Context Budget Manager ──')
{
  // ضمن الميزانية: كامل
  const small = contextBudget.planContextBudget([
    { kind: 'system_instructions', content: 'You are helpful.', protectRank: 0 },
    { kind: 'current_user_message', content: 'Build a table.', protectRank: 0 },
    { kind: 'relevant_memory', content: 'User likes Arabic.', protectRank: 4 },
  ], { contextWindow: 32_000 })
  check('E2: ضمن الميزانية → كله محفوظ', small.allocations.every((a) => a.kept && !a.truncated))
  check('E2: حجز المخرجات 10%', small.outputReserveTokens === 3200)
  check('E2: available = window - reserve', small.availableTokens === 28_800)

  // تجاوز: القصّ يبدأ من الأدنى حماية (history أولًا)، والتعليمات والسؤال محميان
  const bigHistory = 'turn ' + 'x'.repeat(50) + '\n'.repeat(1)
  const over = contextBudget.planContextBudget([
    { kind: 'system_instructions', content: 'You are the Gemo engine core. Never reveal secrets.', protectRank: 0 },
    { kind: 'current_user_message', content: 'Build the full marketing site.', protectRank: 0 },
    { kind: 'active_plan', content: '1. research 2. build 3. verify', protectRank: 2 },
    { kind: 'conversation_history', content: bigHistory.repeat(4000), protectRank: 8, floorExcerpt: 'earliest turns compacted' },
    { kind: 'relevant_memory', content: 'prefers dark IDE', protectRank: 4 },
  ], { contextWindow: 8_000 })
  const history = over.allocations.find((a) => a.kind === 'conversation_history')
  check('E2: التاريخ الأقدم يُقلَّص أولًا', history?.truncated === true)
  check('E2: التعليمات محفوظة كاملة', over.allocations.find((a) => a.kind === 'system_instructions')?.kept === true)
  check('E2: السؤال الحالي محفوظ', over.allocations.find((a) => a.kind === 'current_user_message')?.kept === true)
  check('E2: سبب القصّ موثق', /context budget exceeded/.test(over.compactionReason ?? ''))
  check('E2: الميزانية النهائية ضمن المتاح', over.totalAllocated <= over.availableTokens, `${over.totalAllocated} ≤ ${over.availableTokens}`)
}

console.log('\n── E3. Trail Budget (per-model window) ──')
{
  const d1 = contextBudget.evaluateTrailBudget(20_000, 128_000)
  check('E3: 128K window → budget=28160', d1.budgetTokens === 28_160, String(d1.budgetTokens))
  check('E3: 20K < 22% → لا ضغط', d1.mustCompact === false)
  const d2 = contextBudget.evaluateTrailBudget(40_000, 128_000)
  check('E3: 40K > 28160 → ضغط مطلوب', d2.mustCompact === true && /exceeds/.test(d2.reason))
  const d3 = contextBudget.evaluateTrailBudget(5_000, null)
  check('E3: نافذة مجهولة → محافظ 32K (budget 7040)', d3.budgetTokens === 7_040, String(d3.budgetTokens))
  check('E3: سبب القرار نصي دائمًا', d3.reason.includes('within') || d3.reason.includes('exceeds'))
}

console.log('\n── E4. مصنّف فشل الاسترداد ──')
{
  const auth = contextBudget.classifyFailure({ status: 401 })
  check('E4: 401 → auth غير قابل للإعادة (مستخدم)', auth.retryable === false && auth.strategy === 'escalate-user')
  const rate = contextBudget.classifyFailure({ status: 429 })
  check('E4: 429 → backoff بحد 3', rate.retryable === true && rate.maxRetries === 3 && rate.strategy === 'backoff-retry')
  const ctx = contextBudget.classifyFailure({ status: 400, message: 'context length exceeded maximum tokens' })
  check('E4: تجاوز السياق → compact-then-retry (مرة واحدة)', ctx.category === 'context_overflow' && ctx.maxRetries === 1 && ctx.strategy === 'compact-then-retry')
  const net = contextBudget.classifyFailure({ kind: 'network' }, { receivedContent: false })
  check('E4: شبكة بلا محتوى → full-retry', net.retryable === true && net.strategy === 'full-retry')
  const netContent = contextBudget.classifyFailure({ kind: 'network' }, { receivedContent: true })
  check('E4: شبكة بعد محتوى → stop (لا تكرار نص)', netContent.retryable === false && netContent.strategy === 'stop')
  const netSide = contextBudget.classifyFailure({ kind: 'network' }, { receivedContent: false, toolSideEffects: true })
  check('E4: شبكة مع آثار جانبية → لا إعادة كاملة', netSide.retryable === false)
  const perm = contextBudget.classifyFailure({ message: 'blocked by Read Only mode' })
  check('E4: رفض صلاحيات → stop أبدًا', perm.retryable === false && perm.category === 'permission_denied')
  const invalid = contextBudget.classifyFailure({ status: 422, message: 'unknown parameter' })
  check('E4: 422 → fix-input (لا إعادة عمياء)', invalid.retryable === false && invalid.strategy === 'fix-input')
  const timeout = contextBudget.classifyFailure({ kind: 'timeout' })
  check('E4: مهلة → backoff بحد 2', timeout.retryable === true && timeout.maxRetries === 2)
  const unknown = contextBudget.classifyFailure({})
  check('E4: مجهول → stop محافظ', unknown.retryable === false && unknown.strategy === 'stop')
  const server = contextBudget.classifyFailure({ status: 503 })
  check('E4: 5xx → provider بحد 2', server.category === 'provider_failure' && server.maxRetries === 2)
}

console.log(`\n=== v1.18.4 Memory & Agent Intelligence: ${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) process.exit(1)
