#!/usr/bin/env node
/**
 * Gemo v1.18.4 — PHASE A · Request & Thinking Integrity Gate:
 * يثبت عقد Request Snapshot الموحّد على مستوى الوحدات الصرفة:
 *   A1  التقاط اللقطة: مزوّد/موديل/تفكير/جهد لحظة الإنشاء — لا قراءة حيّة بعدها؛
 *   A2  Resume Integrity: snapshotFromCheckpoint يعيد الأصليين (providerId/modelId)
 *       من Checkpoint لا من الحالة الحية، وصلاحية Checkpoint تُفحص (منتهي/مكتمل/فارغ يُرفض)؛
 *   A3  سياسة الرسائل القديمة: deriveSnapshotFromMessage تعيّن المزوّد المالك للموديل،
 *       legacy=true صريحة، لا تخمين؛
 *   A4  قصّ الجهد على موديل الرسالة (لا الموديل النشط): جهد موديل آخر لا يمر؛
 *   A5  عقد العزو: requestSnapshot لا يحمل API Keys/Access Tokens إطلاقًا؛
 *   A6  Checkpoint schemaVersion: الجديد يحمل 1 + thinking؛ القديم (v1.18.3) يُقرأ كما هو.
 * Run: node scripts/test-v1184-request.mjs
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

const u = await buildAndGet()

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}

// requestSnapshot.ts مصفوفه بالكود أعلى؛ نحمّله عبر مسار الترجمة
const snapshotModule = await import('file:///tmp/gemo-unit/services/chat/requestSnapshot.js')

console.log('\n── A1. التقاط اللقطة (مزوّد/موديل/تفكير/جهد) ──')
{
  const snap = snapshotModule.captureRequestSnapshot({ thinking: true, effort: 'high' })
  check('A1: providerId من المزوّد الحي لحظة الالتقاط', typeof snap.providerId === 'string' && snap.providerId.length > 0, `→ ${snap.providerId}`)
  check('A1: modelId مسجل', typeof snap.modelId === 'string' && snap.modelId.length > 0, `→ ${snap.modelId}`)
  check('A1: thinking=true محفوظة', snap.thinking === true)
  check('A1: schemaVersion=1', snap.schemaVersion === 1)
  check('A1: createdAt رقم', typeof snap.createdAt === 'number')
  const snapOff = snapshotModule.captureRequestSnapshot({ thinking: false, effort: 'high' })
  check('A1: OFF → لا جهد إطلاقًا', snapOff.thinking === false && snapOff.effort === undefined)
}

console.log('\n── A2. Resume Integrity (Checkpoint هو مصدر الاستئناف) ──')
{
  const cp = {
    providerId: 'prov-original',
    modelId: 'glm-5.3',
    savedAt: Date.now() - 1000,
    thinking: true,
  }
  const target = snapshotModule.snapshotFromCheckpoint(cp)
  check('A2: providerId من Checkpoint (لا الحي)', target.snapshot.providerId === 'prov-original')
  check('A2: modelId من Checkpoint', target.snapshot.modelId === 'glm-5.3')
  check('A2: thinking من Checkpoint', target.snapshot.thinking === true)
  check('A2: legacy=false لـ checkpoint ب thinking موثق', target.legacy === false)

  // checkpoint قديم بلا thinking → legacy=true صريح (لا تخمين)
  const legacyCp = { providerId: 'p2', modelId: 'm2', savedAt: Date.now() }
  const legacyTarget = snapshotModule.snapshotFromCheckpoint(legacyCp)
  check('A2: checkpoint قديم بلا thinking → legacy=true صريح', legacyTarget.legacy === true)
}

console.log('\n── A2b. صلاحية Checkpoint للاستئناف ──')
{
  const base = { taskId: 't1', sessionId: 's1', agentTrail: [{ role: 'user' }], status: 'resumable', savedAt: Date.now() }
  check('A2b: resumable + trail → صالح', snapshotModule.isCheckpointResumableWithSnapshot(base).ok === true)
  check('A2b: status=done → مرفوض', snapshotModule.isCheckpointResumableWithSnapshot({ ...base, status: 'done' }).ok === false)
  check('A2b: status=superseded → مرفوض', snapshotModule.isCheckpointResumableWithSnapshot({ ...base, status: 'superseded' }).ok === false)
  check('A2b: trail فارغ → مرفوض', snapshotModule.isCheckpointResumableWithSnapshot({ ...base, agentTrail: [] }).ok === false)
  const expired = { ...base, savedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 }
  check('A2b: منتهي الصلاحية (7 أيام) → مرفوض', snapshotModule.isCheckpointResumableWithSnapshot(expired).ok === false)
}

console.log('\n── A3. سياسة الرسائل القديمة (لا تخمين) ──')
{
  // رسالة قديمة بموديل مسجل في مزوّد → المالك يملك التفسير
  const providersState = u.integrationsStore ? null : null
  // مشتق من رسالة قديمة: موديلها مسجل في المزوّد النشط (glm-5.3 من snapshot الافتراضي)
  const derived = snapshotModule.deriveSnapshotFromMessage({ model: 'glm-5.3', thinking: true, createdAt: 12345 })
  check('A3: الموديل القديم يُشتق كما هو', derived.snapshot.modelId === 'glm-5.3')
  check('A3: thinking القديمة يُحفظ', derived.snapshot.thinking === true)
  check('A3: createdAt من الرسالة نفسها', derived.snapshot.createdAt === 12345)
  // موديل غير مسجل في أي مزوّد → مزوّد نشط + legacy=true
  const unknown = snapshotModule.deriveSnapshotFromMessage({ model: 'totally-unknown-model-x', thinking: false, createdAt: 99 })
  check('A3: موديل مجهول → مزوّد نشط و legacy=true', unknown.legacy === true && unknown.snapshot.modelId === 'totally-unknown-model-x')
  // رسالة بلا موديل (null) → default مع legacy
  const nullModel = snapshotModule.deriveSnapshotFromMessage({ model: null, thinking: undefined, createdAt: 5 })
  check('A3: model=null → legacy=true (لا ادّعاء أصل)', nullModel.legacy === true)
}

console.log('\n── A4. قصّ الجهد على موديل الرسالة ──')
{
  // المصفوفة الحقيقية (v1.0.4 实测): glm-5.3 = 4档 (minimal..high)؛ sage-s2.1-flash = low/high فقط
  check('A4: high مقبول لموديل يدعمه', snapshotModule.resolveSnapshotEffort('p', 'glm-5.3', 'high') === 'high')
  check('A4: medium مرفوض لموديل لا يدعمه (sage-s2.1-flash)', snapshotModule.resolveSnapshotEffort('p', 'sage-s2.1-flash', 'medium') === undefined)
  check('A4: minimal مرفوض لـ sage-s2.1-flash', snapshotModule.resolveSnapshotEffort('p', 'sage-s2.1-flash', 'minimal') === undefined)
  check('A4: low مقبول لـ sage-s2.1-flash', snapshotModule.resolveSnapshotEffort('p', 'sage-s2.1-flash', 'low') === 'low')
  check('A4: undefined يبقى undefined', snapshotModule.resolveSnapshotEffort('p', 'glm-5.3', undefined) === undefined)
  // موديل صُرِح برفض كل الجهود في المصفوفة (sage-a1.5-taiyi → null)
  check('A4: موديل بلا دعم إطلاقًا → كل الجهود مرفوضة', snapshotModule.resolveSnapshotEffort('p', 'sage-a1.5-taiyi', 'high') === undefined)
}

console.log('\n── A5. عقد العزل: لا أسرار داخل اللقطة ──')
{
  const snap = snapshotModule.captureRequestSnapshot({ thinking: true })
  const serialized = JSON.stringify(snap)
  check('A5: لا apiKey في اللقطة', !/apiKey|access_token|Bearer/i.test(serialized))
  check('A5: لا secrets في مفاتيح اللقطة', !Object.keys(snap).some((k) => /key|token|secret/i.test(k)))
}

console.log('\n── A6. Checkpoint عقد v1.18.4 (عبر الترجمة الحقيقية) ──')
{
  const cpModule = await import('file:///tmp/gemo-unit/services/agent/checkpoints.js')
  check('A6: CHECKPOINT_SCHEMA_VERSION=1', cpModule.CHECKPOINT_SCHEMA_VERSION === 1)
  check('A6: TTL 7 أيام محفوظ', cpModule.CHECKPOINT_TTL_MS === 7 * 24 * 60 * 60 * 1000)
  cpModule.saveCheckpoint({
    taskId: 't-1', sessionId: 'sess-a', goal: 'g', phase: 'agent_loop', completedSteps: 1,
    toolHistory: [], agentTrail: [{ role: 'user', content: 'x' }], filesDelivered: 0,
    providerId: 'p', modelId: 'm', thinking: true, schemaVersion: 1,
    status: 'resumable', savedAt: Date.now(),
  })
  const read = cpModule.getCheckpoint('sess-a')
  check('A6: thinking محفوظ في Checkpoint الجديد', read?.thinking === true)
  check('A6: schemaVersion محفوظ', read?.schemaVersion === 1)
  cpModule.clearCheckpoint('sess-a')
  cpModule.saveCheckpoint({
    taskId: 't-2', sessionId: 'sess-b', goal: 'g', phase: 'agent_loop', completedSteps: 0,
    toolHistory: [], agentTrail: [{ role: 'user', content: 'x' }], filesDelivered: 0,
    providerId: 'p', modelId: 'm', status: 'resumable', savedAt: Date.now(),
  })
  const old = cpModule.getCheckpoint('sess-b')
  check('A6: بيانات 1.18.3 القديمة تُقرأ كما هي (لا انفجار)', old !== null && old.thinking === undefined && old.schemaVersion === undefined)
  check('A6: القديمة ما زالت resumable (سلوك 1.18.3)', cpModule.hasResumableCheckpoint('sess-b') === true)
  cpModule.clearCheckpoint('sess-b')
}

console.log('\n── A7. إصلاح جهد الاستئناف (v1.18.4.1 · effort drift) ──')
{
  const cpModule = await import('file:///tmp/gemo-unit/services/agent/checkpoints.js')
  // المشهد الحقيقي: مهمة بدأت بـ thinking+low؛ المستخدم رفع الجهد الحي إلى high
  // بين البدء والاستئناف. الاستئناف يجب أن يرث جهد المهمة (low) لا الحي (high).
  const cpWithEffort = {
    providerId: 'prov-original',
    modelId: 'glm-5.3',
    savedAt: Date.now() - 1000,
    thinking: true,
    effort: 'low',
  }
  const target = snapshotModule.snapshotFromCheckpoint(cpWithEffort)
  check('A7: effort من Checkpoint (low) لا الجهد الحي', target.snapshot.effort === 'low')
  check('A7: legacy=false لـ checkpoint ب thinking+effort موثقين', target.legacy === false)

  // checkpoint 1.18.4 قديم بلا effort (الجذر نفسه) → لا جهد مُرسل + legacy صريح
  const cpNoEffort = {
    providerId: 'prov-original',
    modelId: 'glm-5.3',
    savedAt: Date.now() - 1000,
    thinking: true,
    // effort: undefined — بيانات 1.18.4 قبل الإصلاح
  }
  const legacyTarget = snapshotModule.snapshotFromCheckpoint(cpNoEffort)
  check('A7: checkpoint قديم بلا effort → لا جهد مُرسل (لا تخمين)', legacyTarget.snapshot.effort === undefined)
  // thinking موثق → ليست legacy كاملة؛ الجهد التاريخي فقط غير متوفر
  check('A7: thinking موثق بلا effort → legacy=false (ليست بيانات ما قبل العقد)', legacyTarget.legacy === false)

  // جهد غير مدعوم لموديل المهمة (بيانات القدرات تحدّثت) → القصّ يرفضه بأمان
  const cpUnsupported = {
    providerId: 'prov-original',
    modelId: 'sage-s2.1-flash',
    savedAt: Date.now() - 1000,
    thinking: true,
    effort: 'medium',
  }
  const unsupportedTarget = snapshotModule.snapshotFromCheckpoint(cpUnsupported)
  check('A7: جهد غير مدعوم لموديل المهمة → undefined (قصّ آمن)', unsupportedTarget.snapshot.effort === undefined)

  // thinking=false → لا جهد إطلاقًا حتى لو effort موجود
  const cpNoThinking = {
    providerId: 'prov-original',
    modelId: 'glm-5.3',
    savedAt: Date.now() - 1000,
    thinking: false,
    effort: 'high',
  }
  const noThinkingTarget = snapshotModule.snapshotFromCheckpoint(cpNoThinking)
  check('A7: thinking=false → لا جهد حتى مع effort محفوظ', noThinkingTarget.snapshot.effort === undefined)

  // Checkpoint يحفظ effort فعليًا (عقد التخزين من stream.ts)
  cpModule.saveCheckpoint({
    taskId: 't-3', sessionId: 'sess-c', goal: 'g', phase: 'agent_loop', completedSteps: 0,
    toolHistory: [], agentTrail: [{ role: 'user', content: 'x' }], filesDelivered: 0,
    providerId: 'p', modelId: 'glm-5.3', thinking: true, effort: 'low', schemaVersion: 1,
    status: 'resumable', savedAt: Date.now(),
  })
  const persisted = cpModule.getCheckpoint('sess-c')
  check('A7: effort يُحفظ في Checkpoint ويُقرأ منها', persisted?.effort === 'low')
  cpModule.clearCheckpoint('sess-c')
}

// ============ summary ============
console.log(`\n=== v1.18.4 Request Integrity: ${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) process.exit(1)
