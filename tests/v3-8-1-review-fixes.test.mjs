#!/usr/bin/env node
// v3.8.1 contract tests — the owner-ordered precision review («قدراته قوية لكن
// انحُدّت وانخربت … راجع بدقة وصلح من الجذور»): every fix here replaces a
// defect that was traced end-to-end before it was changed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const strip = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const defaultExternals = ['react', 'react-dom', 'zustand', 'lucide-react']
const loadModule = async (entry, externals = defaultExternals) => {
  const result = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    // A data: URL module cannot resolve bare specifiers, so anything the entry
    // needs (zustand for the router store) must be bundled in.
    external: externals,
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}

const [errors, nav] = await Promise.all([
  loadModule('src/engine/errors.ts'),
  // nav.ts only needs zustand; bundle it so the data: module is self-contained.
  loadModule('src/services/nav.ts', []),
])

/* -------------------------------------------------------------------------- */
/* Chat pipeline                                                              */
/* -------------------------------------------------------------------------- */

test('review #1: structured provider error bodies reach the store (server type, message, Retry-After)', () => {
  const session = errors.errorFromStatus(
    401,
    JSON.stringify({ error: { message: 'Your session expired. Sign in again.', type: 'auth_session', code: 'unauthorized' } })
  )
  assert.equal(session.code, 'auth')
  assert.equal(session.serverType, 'auth_session', 'the worker type survives the engine')
  assert.equal(session.message, 'Your session expired. Sign in again.', 'the human message replaces the raw JSON')

  const limit = errors.errorFromStatus(429, JSON.stringify({ error: { message: 'Daily limit reached', type: 'daily_limit_reached' } }), new Headers({ 'retry-after': '30' }))
  assert.equal(limit.serverType, 'daily_limit_reached')
  assert.equal(limit.retryAfterMs, 30_000, 'Retry-After seconds become milliseconds')
  assert.equal(limit.retryable, true)

  const keyRejected = errors.errorFromStatus(502, JSON.stringify({ error: { message: 'Upstream key rejected', type: 'provider_auth' } }))
  assert.equal(keyRejected.code, 'provider_unavailable')
  assert.equal(keyRejected.retryable, false, 'an upstream refusal is not retried as an outage')

  const outage = errors.errorFromStatus(502, 'bad gateway')
  assert.equal(outage.retryable, true, 'a plain 5xx stays retryable')
  assert.equal(outage.serverType, undefined)

  const plain = errors.errorFromStatus(400, 'context_length_exceeded')
  assert.equal(plain.message, 'context_length_exceeded', 'plain text bodies are kept verbatim')
  assert.equal(errors.parseRetryAfter(new Headers({ 'retry-after': 'not a date' })), undefined)
})

test('review #2: a rejected fetch is a retryable provider outage, other thrown errors stay internal', () => {
  const offline = errors.normalizeError(new TypeError('Failed to fetch'))
  assert.equal(offline.code, 'provider_unavailable')
  assert.equal(offline.retryable, true, 'the store can reconnect and fall back for it')
  assert.equal(errors.normalizeError(new Error('Load failed')).code, 'provider_unavailable')
  assert.equal(errors.normalizeError(new Error('connection lost')).code, 'internal', 'unrelated errors are not misreported as network failures')
  const controller = new AbortController()
  controller.abort()
  assert.equal(errors.normalizeError(new TypeError('Failed to fetch'), controller.signal).code, 'cancelled', 'a cancelled request is never a network failure')
})

test('review #1: the bridge forwards the server type and Retry-After to ApiError', () => {
  const protocol = strip(read('src/engine/protocol.ts'))
  assert.ok(/type: 'stream\.failed'[\s\S]*?serverType\?: string[\s\S]*?retryAfterMs\?: number/.test(protocol), 'the failure event carries both fields')
  const engine = strip(read('src/engine/chatEngine.ts'))
  assert.ok(engine.includes('serverType: normalized.serverType') && engine.includes('retryAfterMs: normalized.retryAfterMs'), 'the engine emits them')
  const bridge = strip(read('src/services/chat/engineStream.ts'))
  assert.ok(bridge.includes('failure.retryAfterMs, failure.serverType ?? failure.code'), 'toApiError passes them through')
  for (const adapter of ['openai', 'anthropic', 'gemini', 'responses']) {
    assert.ok(strip(read(`src/engine/provider/${adapter}.ts`)).includes('errorFromStatus(response.status, detail, response.headers)'), `${adapter} forwards the headers`)
  }
})

test('review #9: a 413 or an engine context_overflow classification shrinks the window', () => {
  const source = strip(read('src/services/api/errors.ts'))
  assert.ok(source.includes("error.status === 413 || error.serverType === 'context_overflow'"), 'both signals are accepted')
  assert.ok(source.includes('error.status === 400 && CONTEXT_OVERFLOW_PATTERN.test(error.message)'), 'the 400 message heuristic is kept')
})

test('review #3: deleting a session during the continuation gap releases the stream slot', () => {
  const source = strip(read('src/services/chat/store/stream/index.ts'))
  const guard = source.indexOf('deletingSessions.has(ctx.sessionId) ||\n        !getSession(ctx.sessionId)')
  assert.ok(guard !== -1, 'the guard exists')
  const after = source.slice(guard, guard + 260)
  assert.ok(after.includes('cancelScheduledContinuation()'), 'the branch clears the controller instead of returning silently')
})

test('review #4: every tool result is paired with its assistant tool_calls message in the trail', () => {
  const source = strip(read('src/services/chat/store/stream/tools.ts'))
  assert.ok(source.includes("message.role === 'assistant' &&") && source.includes('entry.id === call.id'), 'pairing is checked before pushing the result')
  assert.ok(source.includes("role: 'assistant',") && source.includes('tool_calls: ['), 'a synthetic assistant call is pushed once per call')
})

test('review #6: the auto-resumed flag is raised only when the resume actually runs', () => {
  const source = strip(read('src/services/chat/store/interruptedReply.ts'))
  const timer = source.indexOf('window.setTimeout(() => {')
  const hidden = source.indexOf("document.visibilityState !== 'visible'", timer)
  const flagged = source.indexOf('autoResumed.add(sessionId)', timer)
  assert.ok(timer !== -1 && hidden !== -1 && flagged !== -1, 'the timer, the visibility check and the flag exist')
  assert.ok(flagged > hidden, 'the flag comes after the hidden-tab branch, so a hidden tab can still resume on return')
})

test('review #8: regenerate and edit keep the pinned skill; #10/#11 queued sends are never lost or half-cancelled', () => {
  const send = strip(read('src/services/chat/store/send.ts'))
  assert.equal((send.match(/\.\.\.\(question\.skill \? \{ skill: question\.skill \} : \{\}\)/g) ?? []).length, 2, 'both regenerateReply and editMessage pass the skill')
  assert.ok(send.includes('if (!sendMessage(sessionId, snapshot) && snapshot) {') && send.includes('restoreDraftSnapshot(sessionId, snapshot)'), 'a failed flush restores the draft')
  const queue = strip(read('src/services/chat/store/sendQueue.ts'))
  const discard = queue.slice(queue.indexOf('export const discardQueuedSend'))
  assert.ok(discard.includes('releaseDraftSnapshot(snapshot, true)') && !discard.includes('restoreDraftSnapshot'), 'cancel discards; only edit restores')
})

test('review #8 (skills): learned skills still apply when auto-learn is off; uses count once per turn', () => {
  const source = strip(read('src/services/chat/store/stream/index.ts'))
  assert.ok(!source.includes('ctx.engineSettings.skillEvolution\n              ? getSkillsPrompt'), 'injection is no longer gated by the auto-learn flag')
  assert.ok(source.includes('getSkillsPrompt(prepared.question.content, false)') && source.includes('bumpSkillUses(prepared.question.content)'), 'the prompt is pure and the use is bumped once')
  assert.ok(source.includes('ctx.skillsUseTracked = true'), 'guarded per turn')
  assert.ok(strip(read('src/services/chat/store/stream/context.ts')).includes('skillsUseTracked: false'), 'the turn starts untracked')
  assert.ok(strip(read('src/services/tools/catalog/skills.ts')).includes('skillEvolution'), 'auto-learn still gates skill_save')
})

test('review #12: background memory extraction uses the provider that answered the turn', () => {
  const source = strip(read('src/services/chat/store/stream/index.ts'))
  assert.ok(source.includes('ctx.attemptedContext ?? getProviderContext()') && source.includes('ctx.attemptedModel ?? ctx.requestModel'), 'fallback turns keep their memory')
})

/* -------------------------------------------------------------------------- */
/* Knowledge and tools                                                        */
/* -------------------------------------------------------------------------- */

test('review memory: contradictions supersede older facts and a vaguer text never replaces a richer one', () => {
  const store = strip(read('src/services/memory/store.ts'))
  assert.ok(store.includes("from './contradictions.js'"), 'the contradiction helpers are imported')
  assert.ok(store.includes('for (const contradiction of detectContradictions(entry, next))'), 'every new memory is checked against the bank')
  assert.ok(store.includes('next = applySupersede(next, contradiction)'), 'contradicted memories are superseded')
  assert.ok(store.includes('!entry.supersededBy || !all.some((other) => other.id === entry.supersededBy)'), 'superseded memories are not retrieved')
  assert.ok(store.includes('entry.supersededBy === id ? { ...entry, supersededBy: undefined } : entry'), 'removing the newer memory revives the older one')
  assert.ok(store.includes('text.length >= duplicate.content.length || numbersOf(text) !== numbersOf(duplicate.content)'), 'only richer or number-changing text replaces')
})

test('review search: the client DuckDuckGo Lite engine unwraps result links', () => {
  const source = strip(read('src/services/search/webSearch.ts'))
  assert.ok(source.includes("parsed.searchParams.get('uddg')"), 'uddg links are unwrapped')
  assert.ok(source.includes('unwrapDuckDuckGoHref('), 'the lite parser uses the unwrap')
  assert.ok(source.includes('void executeSearch(trimmed, undefined)'), 'a background refresh outlives its caller')
})

test('review research: corroboration counts distinct researchers', () => {
  const source = strip(read('src/services/tools/research.ts'))
  assert.ok(source.includes("voters: Set<string>") && source.includes('existing.citedBy = existing.voters.size'), 'one vote per researcher')
  assert.ok(source.includes("recordHits(hits, 'seed')") && source.includes('recordHits(hits, `r${researcherIndex}`)'), 'seed and researchers vote separately')
  assert.ok(!source.includes('recordHits(hits, 2)'), 'no hit starts pre-corroborated')
})

test('review prompts: no instruction names a tool that does not exist', () => {
  const guard = strip(read('src/services/tools/webUrlGuard.ts'))
  for (const phantom of ['read_project_file', 'preview_run', 'list_project_files', 'read_link']) {
    assert.equal(guard.includes(phantom), false, `${phantom} is not referenced`)
  }
  assert.ok(guard.includes('web_open and web_download only accept absolute public http(s) URLs'))
  assert.ok(strip(read('src/services/tools/research.ts')).includes('read the page (web_open)'), 'the research writer names the real tool')
})

test('review hardening: the direct http_request fallback is guarded and search results are sanitized', () => {
  const web = strip(read('src/services/tools/catalog/web.ts'))
  assert.ok(web.includes('const directVerdict = validateWebUrl(url)'), 'the direct fetch validates the URL first')
  assert.ok(web.includes("wrapUntrusted(") && web.includes("'web search results'"), 'search output is wrapped as untrusted')
  assert.ok(web.includes('sanitizeSnippetForPrompt(hit.snippet'), 'snippets are neutralized')
  assert.ok(strip(read('src/services/search/webSearch.ts')).includes('export const sanitizeSnippetForPrompt'), 'the sanitizer is shared')
})

test('review skills: the legacy purge no longer collides with two live built-in ids', () => {
  const library = read('src/services/integrations/builtinSkillLibrary.ts')
  const list = library.slice(library.indexOf('export const LEGACY_CLAUDE_SKILL_IDS'))
  assert.equal(list.includes("'skill-doc-coauthoring'"), false)
  assert.equal(list.includes("'skill-internal-comms'"), false)
  assert.ok(library.includes("'skill-doc-coauthoring',") || library.includes("'skill-doc-coauthoring'"), 'the seed itself still exists')
})

/* -------------------------------------------------------------------------- */
/* App shell                                                                  */
/* -------------------------------------------------------------------------- */

test('review auth: signing out keeps chats, settings and memory on the device', () => {
  const store = strip(read('src/services/auth/store.ts'))
  assert.ok(store.includes('export const clearLocalAuthState = async'), 'the scoped routine exists')
  assert.equal(store.includes('wipeLocalAccountData'), false, 'the destructive wipe is gone')
  const routine = store.slice(store.indexOf('export const clearLocalAuthState'))
  assert.equal(routine.includes("'chat-demo'"), false, 'the chat database is never deleted')
  assert.equal(routine.includes("key.startsWith('chat-demo:')"), false, 'settings, skills, prompts and memory keys stay')
  assert.ok(routine.includes("key.startsWith('firebase:')") && routine.includes("'firebaseLocalStorageDb'"), 'only Firebase auth state is cleared')
  assert.equal((store.match(/await clearLocalAuthState\(\)/g) ?? []).length, 2, 'sign-out and account deletion both use it')
})

test('review files: text previews load from the blob URL when no File object is passed', () => {
  const source = strip(read('src/components/files/FilePreview.tsx'))
  assert.ok(source.includes('textKind && (source.file || source.blobUrl)'), 'the effect runs for blob-only sources')
  assert.ok(source.includes('await fetch(source.blobUrl)'), 'the blob is fetched and read as text')
})

test('review nav: a malformed percent-encoded path no longer blanks the app', () => {
  assert.doesNotThrow(() => nav.parsePath('/chat/%'), 'URIError is contained')
  assert.doesNotThrow(() => nav.parsePath('/chat/%E0%A4%A'), 'a truncated sequence is contained')
  assert.equal(nav.parsePath('/chat/abc%20def').sessionId, 'abc def', 'valid escapes still decode')
})

test('review shell: Settings is reachable without an account, the API-key action opens Providers, the hidden rail is inert', () => {
  for (const rel of ['src/components/sider/Sider.tsx', 'src/components/sider/CollapsedSider.tsx']) {
    const source = strip(read(rel))
    assert.ok(source.includes("openSettings('general')"), `${rel} has a Settings entry`)
    assert.ok(source.includes("t('settings')"), `${rel} labels it`)
  }
  assert.ok(strip(read('src/components/messages/AssistantMessage.tsx')).includes("onClick={() => openSettings('providers')}"), 'Change API Key opens the key field')
  const app = strip(read('src/app/App.tsx'))
  assert.ok(app.includes('inert={collapsed}') && app.includes('inert={!collapsed}'), 'the inactive rail leaves the tab order')
})

test('review copy: the Help page and the Usage button describe the real product', () => {
  const i18n = read('src/i18n/en.ts')
  assert.equal(i18n.includes('5 images per day'), false, 'image quota copy removed')
  assert.equal(i18n.includes('community Discord'), false, 'no Discord reference')
  assert.ok(i18n.includes('chats are stored on this device'), 'local-only chats are stated')
  const usage = strip(read('src/components/settings/UsageIntelligence.tsx'))
  assert.ok(usage.includes("daily.plan !== 'free' ? ("), 'Upgrade only shows when a higher plan exists')
})

test('review pwa: manifest icons and the service-worker precache point at real files', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'))
  assert.equal(manifest.icons.length, 3)
  for (const icon of manifest.icons) {
    assert.match(icon.src, /^\/src\/assets\/appicon-/, `${icon.src} is an absolute built asset path`)
    assert.ok(readFileSync(resolve(root, icon.src.slice(1))).length > 0, `${icon.src} exists in the source tree`)
  }
  const sw = strip(read('src/sw.ts'))
  assert.ok(sw.includes("'/src/assets/appicon-192.png'") && !sw.includes("'favicon.png'"), 'the precache list matches the build output')
})

test('review dev: the dev server stamps /version from package.json', () => {
  const source = strip(read('server.ts'))
  assert.equal(source.includes("APP_VERSION = '2.25.0-studio'"), false, 'the stale hard-coded stamp is gone')
  assert.ok(source.includes("readFileSync(path.join(__dirname, 'package.json')"), 'the version is read from the package')
})

/* -------------------------------------------------------------------------- */
/* Owner reference: the luminous lower edge («شفت هايليت تحت الصورة»)          */
/* -------------------------------------------------------------------------- */

test('v3.8.1 glow → v3.9 reference: image cards dissolve at the lower edge and bloom light beneath', () => {
  const theme = strip(read('src/app/theme.css'))
  assert.ok(theme.includes('--gemo-glow-rgb: 26 115 232') && theme.includes('--gemo-glow-bloom:'), 'light tokens')
  assert.ok(
    theme.includes('--gemo-glow-rgb: 255 255 255') && theme.includes('--gemo-glow-bloom: 0.42'),
    'dark tokens (white light like the reference frame)'
  )
  const reply = strip(read('src/components/messages/ReplyArea.module.css'))
  assert.ok(reply.includes('.imageCard::before') && reply.includes('rgb(var(--gemo-glow-rgb) / var(--gemo-glow-bloom))'), 'the bloom under generated images')
  assert.ok(reply.includes('mask-image: linear-gradient(to top, transparent 0%'), 'the lower edge of the picture dissolves into the surface')
  assert.equal(reply.includes('filter: blur(3px)'), false, 'no blur filter in the image entry animation')
  const files = strip(read('src/components/messages/MessageFile.module.css'))
  assert.ok(files.includes('mask-image: linear-gradient(to top, transparent 0%'), 'attached image thumbnails dissolve too')
  assert.ok(files.includes('drop-shadow(') && files.includes('var(--gemo-glow-bloom'), 'the light follows the remaining shape')
  assert.equal(files.includes('--gemo-glow-fade'), false, 'the old white overlay is gone')
})
