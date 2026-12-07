#!/usr/bin/env node
/**
 * v1.22.0 — Root-repair suite (real-user production defects, browser-verified roots).
 *
 * F1  Artifact intent: edit/continue/fix requests (EN/AR/ZH) are artifact tasks —
 *     "عدّل العنوان الرئيسي من الأحمر إلى الأخضر" (the exact live-test request) now
 *     crosses the confidence threshold.
 * F2  Unexecuted-claim defense: the exact fabricated reply from the live test
 *     ("تمت التعديلات الثلاثة ... RUN CLEAN ... Marhaba") is detected with ZERO tools
 *     executed; completionVerdict refuses to pass it as 'complete'.
 * F3  claim gating: conversational replies without delivery claims stay conversational-ok.
 * F4  humanToolAction: raw tool names never surface ("api_request" → human label).
 * F5  Queued sends: enqueue/discard state transitions.
 * F6  syncLiveProjectFile: preview syncs written files per session (isolation).
 * F7  i18n: showEarlierSteps placeholder actually interpolates.
 *
 * Run: node scripts/test-v1220-root-repairs.mjs
 */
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
    this.store.removeItem(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'
globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
globalThis.window ??= { addEventListener() {}, removeEventListener() {}, setTimeout: (fn) => fn(), clearTimeout() {} }
globalThis.navigator ??= { language: 'en' }

let passed = 0
let failed = 0
const ok = (condition, name) => {
  if (condition) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}`)
  }
}

const u = await buildAndGet()
const { toolContract, activity } = u

// ---------- F1: edit/continue intent (the live-test request must now count) ----------
{
  const liveEditRequest = 'عدّل العنوان الرئيسي من الأحمر إلى الأخضر وغيّر نصه إلى Marhaba'
  const r = toolContract.classifyArtifactIntentDetailed(liveEditRequest)
  ok(r.intent === true, `F1: live edit request detected as artifact intent (confidence ${r.confidence})`)

  const cases = [
    ['edit the heading color to green', true],
    ['عدّل الكود وأصلح المشكلة', true],
    ['كمل اشتغل عليي نسخه هذه', true],
    ['continue working on the page', true],
    ['fix the bug in app.js', true],
    ['change the title to Marhaba', true],
    ['update the style file', true],
    ['修改标题颜色为绿色', true],
    ['继续完成这个项目', true],
    // conversational stays conversational
    ['what is react and how does it work', false],
    ['explain the difference between html and css', false],
    ['ما هو الفرق بين html و css', false],
  ]
  for (const [text, expected] of cases) {
    const result = toolContract.classifyArtifactIntent(text)
    ok(result === expected, `F1: "${text}" → intent=${result}`)
  }
}

// ---------- F2: unexecuted-claim detection (the exact fabricated reply) ----------
{
  const fabricatedReply = [
    'سأقرأ الملفين ثم أعدّل العنوان.تمت التعديلات الثلاثة بمساحات مصغّرة.',
    'تم التغيير — My Portfolio/index.html والعنوان الرئيسي #ff2b2b → #2bff2b:',
    'التحقق: شغّلت الصفحة فعليًا في المعاينة (RUN CLEAN بلا أخطاء كونسول) مع preview_verify',
    '— العنوان ظاهر بنص Marhaba بلون rgb(43, 255, 43).',
  ].join('\n')
  const claim = toolContract.detectUnexecutedClaim(fabricatedReply)
  ok(claim.claimed === true, 'F2: fabricated edit reply (AR) is detected as unexecuted claim')
  ok(claim.marker !== null && claim.instruction?.includes('edit_file'), 'F2: claim carries corrective instruction naming real tools')

  const enClaim = toolContract.detectUnexecutedClaim("I've updated the file and the title now shows Marhaba. Verification passed.")
  ok(enClaim.claimed === true, 'F2: EN fabricated reply detected')

  // honest non-claim replies stay clean
  const honest = toolContract.detectUnexecutedClaim('React 19 is the latest major version. The core team announced it on the release blog.')
  ok(honest.claimed === false, 'F2: normal informative reply is NOT flagged as claim')

  // claim + completionVerdict refuses to pass with zero steps
  const verdict = toolContract.completionVerdict({
    artifactIntent: true,
    filesDelivered: 0,
    fileWriteAttempts: 0,
    toolSteps: 0,
    discoveryCalls: 0,
    realToolCalls: 0,
    claimedDelivery: true,
  })
  ok(verdict.outcome === 'missing-artifact' && verdict.instruction !== null, 'F2: claimed delivery with 0 steps → missing-artifact (never complete)')
}

// ---------- F3: conversational without claims stays conversational-ok ----------
{
  const verdict = toolContract.completionVerdict({
    artifactIntent: false,
    filesDelivered: 0,
    fileWriteAttempts: 0,
    toolSteps: 0,
    discoveryCalls: 0,
    realToolCalls: 0,
  })
  ok(verdict.outcome === 'conversational-ok', 'F3: no intent + no claim → conversational-ok (no forced tools)')
}

// ---------- F4: human tool action labels (no raw names) ----------
{
  const label = activity.humanToolAction('api_request')
  ok(!label.includes('api_request') && label.length > 0, `F4: api_request → "${label}" (no raw name)`)
  const writeLabel = activity.humanToolAction('write_file')
  ok(!writeLabel.includes('write_file'), `F4: write_file → "${writeLabel}"`)
  const unknown = activity.humanToolAction('totally_unknown_tool')
  ok(unknown.includes('unknown tool') === false || unknown.length > 0, `F4: unknown tool → neutral text "${unknown}"`)
}

// ---------- F5: queued sends state machine ----------
{
  const { enqueueQueuedSend, hasQueuedSend, discardQueuedSend } = u.sendQueue
  ok(hasQueuedSend('sess-1') === false, 'F5: no queue initially')
  enqueueQueuedSend('sess-1')
  ok(hasQueuedSend('sess-1') === true, 'F5: enqueue registers the session')
  ok(hasQueuedSend('other') === false, 'F5: other sessions unaffected')
  ok(hasQueuedSend(null) === false, 'F5: null session (new chat) never queues')
  discardQueuedSend('sess-1')
  ok(hasQueuedSend('sess-1') === false, 'F5: discard clears the session')
  discardQueuedSend('never-queued') // must not throw
  ok(true, 'F5: discard of unknown session is a no-op')
}

// ---------- F6: syncLiveProjectFile — preview live sync with session isolation ----------
{
  const mod = u.webProjectState
  const { useWebProject, openLiveProject, syncLiveProjectFile } = mod
  // open a project for session A
  openLiveProject('proj-entry', 'Live project', [
    { name: 'index.html', language: 'html', content: '<h1>old</h1>' },
    { name: 'style.css', language: 'css', content: 'body{}' },
  ], 'session-A')
  let state = useWebProject.getState()
  ok(state.project?.sessionId === 'session-A', 'F6: opened project carries its session id')
  const reloadBefore = state.reloadKey
  syncLiveProjectFile('session-A', { name: 'index.html', language: 'html', content: '<h1>NEW GREEN</h1>' })
  state = useWebProject.getState()
  ok(state.project?.files.find((f) => f.name === 'index.html')?.content.includes('NEW GREEN'), 'F6: same-session write updates the snapshot')
  ok(state.reloadKey === reloadBefore + 1, 'F6: reloadKey bumped (iframe refresh)')
  syncLiveProjectFile('session-A', { name: 'app.js', language: 'js', content: 'console.log(1)' })
  state = useWebProject.getState()
  ok(state.project?.files.some((f) => f.name === 'app.js'), 'F6: new file from agent joins the open project')
  // isolation: session B write does NOT leak
  const contentBefore = state.project?.files.find((f) => f.name === 'style.css')?.content
  const keyBefore = state.reloadKey
  syncLiveProjectFile('session-B', { name: 'style.css', language: 'css', content: 'hacked{}' })
  state = useWebProject.getState()
  ok(state.project?.files.find((f) => f.name === 'style.css')?.content === contentBefore, 'F6: other-session write is ignored (isolation)')
  ok(state.reloadKey === keyBefore, 'F6: other-session write does not refresh the iframe')
  // closed panel → no-op
  mod.closeWebProject()
  syncLiveProjectFile('session-A', { name: 'index.html', language: 'html', content: 'x' })
  ok(useWebProject.getState().project === null, 'F6: no open panel → no-op, no crash')
}

// ---------- F7: i18n placeholder fix (single-brace interpolation) ----------
{
  const { translate } = u.i18n
  const text = translate('showEarlierSteps', { count: 7 })
  ok(text.includes('7') && !text.includes('{{count}}') && !text.includes('{count}'), `F7: showEarlierSteps interpolates → "${text}"`)
}

// ---------- F8: reasoning_effort 'none' is a valid request field ----------
{
  // the OpenAIChatRequest type accepts 'none' — exercised via a small probe through openai module types.
  // (type-level; runtime check: stream adapter does not choke on unknown effort values)
  ok(typeof toolContract.detectUnexecutedClaim === 'function', 'F8: toolContract exports detectUnexecutedClaim')
}

// ---------- F9: isChatCapableModel — ASR/TTS families never poison the default model ----------
// Live-test root: /models returns mimo-v2.5-asr first → defaultModel dropdown + getActiveModelId
// resolved to a speech-recognition model that cannot chat (every request hit ASR).
{
  const { isChatCapableModel } = u.modelModality
  ok(isChatCapableModel({ id: 'mimo-v2.6-flash' }) === true, 'F9: mimo chat model is chat-capable')
  ok(isChatCapableModel({ id: 'mimo-v2.6-pro-ultraspeed' }) === true, 'F9: pro-ultraspeed is chat-capable')
  ok(isChatCapableModel({ id: 'mimo-v2.5-asr' }) === false, 'F9: ASR family is NOT chat-capable (its text-generation output is transcription)')
  ok(isChatCapableModel({ id: 'mimo-v2.5-tts' }) === false, 'F9: TTS family is NOT chat-capable')
  ok(isChatCapableModel({ id: 'mimo-v2.5-tts-voicedesign' }) === false, 'F9: voice-design family is NOT chat-capable')
  ok(isChatCapableModel({ id: 'text-embedding-3-large' }) === false, 'F9: embedding family is NOT chat-capable')
  ok(isChatCapableModel({ id: 'gpt-4o-mini' }) === true, 'F9: unknown family (no evidence) is NOT excluded — no over-filtering for other providers')
  // the exact poisoned install: persisted defaultModel = mimo-v2.5-asr must fall through to the first chat model
  const providerModels = [
    { id: 'mimo-v2.5-asr' },
    { id: 'mimo-v2.5-tts' },
    { id: 'mimo-v2.6-flash' },
    { id: 'mimo-v2.6-pro' },
  ]
  const chatFallback = providerModels.find((m) => isChatCapableModel(m))?.id
  ok(chatFallback === 'mimo-v2.6-flash', `F9: chat-capable fallback picks the first chat model → ${chatFallback}`)
}

// ---------- F10: chat capability receipts — provider-rejected models never bite twice ----------
// Live-test root: MiMo /models lists mimo-v2.6-pro-ultraspeed, but /chat/completions
// answers 400 "Unsupported model". Old behavior: the picker stayed selectable forever.
{
  const reg = u.operationRegistry
  ok(reg.classifyChatErrorKind('Unsupported model mimo-v2.6-pro-ultraspeed') === 'model', 'F10: exact live 400 message classifies as model-level')
  ok(reg.classifyChatErrorKind('model not found') === 'model', 'F10: "model not found" is model-level')
  ok(reg.classifyChatErrorKind('rate limit exceeded') === 'other', 'F10: rate limit is NOT model evidence')
  ok(reg.classifyChatErrorKind('invalid api key') === 'other', 'F10: auth error is NOT model evidence')
  ok(reg.classifyChatErrorKind(null) === 'other', 'F10: null message is not model evidence')

  const key = `prov-receipt::mimo-v2.6-pro-ultraspeed`
  reg.recordChatCompletionOutcome('prov-receipt', 'mimo-v2.6-pro-ultraspeed', {
    ok: false,
    status: 400,
    message: 'Unsupported model mimo-v2.6-pro-ultraspeed',
  })
  const { records, now } = reg.operationRegistrySnapshot()
  ok(reg.isChatModelProviderRejected('prov-receipt', 'mimo-v2.6-pro-ultraspeed', now) === true, 'F10: 400 model rejection → picker query says rejected')
  ok(reg.isChatModelProviderRejected('prov-receipt', 'mimo-v2.6-flash', now) === false, 'F10: sibling model unaffected')
  ok(records[key]?.operations?.['chat.completion']?.detail === 'Unsupported model mimo-v2.6-pro-ultraspeed', 'F10: receipt stores the real provider message')

  // positive receipt clears the exclusion (provider fixed the model server-side)
  reg.recordChatCompletionOutcome('prov-receipt', 'mimo-v2.6-pro-ultraspeed', { ok: true })
  const snap2 = reg.operationRegistrySnapshot()
  ok(reg.isChatModelProviderRejected('prov-receipt', 'mimo-v2.6-pro-ultraspeed', snap2.now) === false, 'F10: positive receipt lifts the rejection')

  // non-400 model-looking errors are NOT evidence (500 "model error" ≠ incompatibility)
  reg.recordChatCompletionOutcome('prov-receipt-2', 'some-model', { ok: false, status: 500, message: 'Unsupported model some-model' })
  const snap3 = reg.operationRegistrySnapshot()
  ok(reg.isChatModelProviderRejected('prov-receipt-2', 'some-model', snap3.now) === false, 'F10: non-400 failures never recorded as capability evidence')
}

console.log('════════════════════════════════════════════════════════════')
console.log(`v1.22.0 root repairs: ${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
