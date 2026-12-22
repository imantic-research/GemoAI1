#!/usr/bin/env node
/**
 * Phases 1-4 regression tests: durable turn intent, mentions contract,
 * timeline de-duplication, unified tool fence, search modes, citations,
 * persisted tool trace and the approval gate.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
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
  clear() {
    this.store.clear()
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const exists = (rel) => existsSync(resolve(root, rel))

const { mentions, approval, view, activity, reply, openaiRequest, coreRegistry, coreExecutor } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()

/* -------------------------------------------------------------------------- */
/* Phase 1 — Intent and mentions                                              */
/* -------------------------------------------------------------------------- */

test('mentions: one parser for tools, quick search and deep research', () => {
  const web = mentions.parseTurnMentions('@web weather in baghdad')
  assert.equal(web.searchMode, 'quick')
  assert.equal(web.toolsRequested, false)
  assert.equal(web.messageText, 'weather in baghdad')

  const research = mentions.parseTurnMentions('@research latest ai news')
  assert.equal(research.searchMode, 'quick', '@research is a quick search')

  const deep = mentions.parseTurnMentions('@deepresearch quantum computing')
  assert.equal(deep.searchMode, 'deep')
  assert.equal(deep.messageText, 'quantum computing')

  // v2.14 — the composer chip parameter is retired with the @-palette itself:
  // an explicit natural-language deep request is the deep path now.
  const deepPhrase = mentions.parseTurnMentions('do a deep research on browser engines')
  assert.equal(deepPhrase.searchMode, 'deep', 'explicit deep-research phrase sets deep mode')

  const tools = mentions.parseTurnMentions('@tools use tool')
  assert.equal(tools.toolsRequested, true)
  assert.equal(tools.searchMode, null)
  assert.equal(tools.messageText, 'use tool')

  const both = mentions.parseTurnMentions('@tools @web find and save it')
  assert.equal(both.toolsRequested, true)
  assert.equal(both.searchMode, 'quick')
  assert.equal(both.messageText, 'find and save it')
})

test('mentions: removed @3d and @plugin tokens are plain text, never stripped', () => {
  for (const token of ['@3d make a cube', '@plugin do something']) {
    const parsed = mentions.parseTurnMentions(token)
    assert.equal(parsed.messageText, token, `${token} must stay in the message text`)
    assert.equal(parsed.toolsRequested, false)
    assert.equal(parsed.searchMode, null)
  }
  assert.equal(exists('src/services/chat/threeD.ts'), false, 'removed 3D prompt module is deleted')
  const send = read('src/services/chat/store/send.ts')
  assert.equal(send.includes('3d|plugin'), false, 'send no longer strips @3d/@plugin')
  assert.equal(send.includes('threeD'), false, 'threeD plumbing is removed from send')
  const streamSrc = read('src/services/chat/store/stream/index.ts')
  assert.equal(streamSrc.includes('threeD'), false, 'threeD plumbing is removed from the stream')
  const types = read('src/services/chat/types.ts')
  assert.equal(types.includes('threeD'), false, 'threeD is removed from message types')
})

test('intent: explicit edit tokens win, otherwise the previous turn intent is kept', () => {
  const noMentions = mentions.parseTurnMentions('edited text')
  const kept = mentions.inheritTurnIntent({
    parsed: noMentions,
    previousTools: true,
    previousSearchMode: 'deep',
  })
  assert.deepEqual(kept, { tools: true, searchMode: 'deep' }, 'plain edit keeps tools + search')

  const quick = mentions.parseTurnMentions('edited @web text')
  const changed = mentions.inheritTurnIntent({
    parsed: quick,
    previousTools: true,
    previousSearchMode: 'deep',
  })
  assert.deepEqual(changed, { tools: false, searchMode: 'quick' }, 'new mention tokens replace the flags')

  const tools = mentions.parseTurnMentions('edited @tools text')
  assert.deepEqual(
    mentions.inheritTurnIntent({ parsed: tools, previousTools: false, previousSearchMode: 'quick' }),
    { tools: true, searchMode: null },
    'explicit @tools sets the full new intent'
  )

  assert.equal(mentions.searchModeOfReply({ search: true }), 'quick', 'legacy search reply is quick')
  assert.equal(mentions.searchModeOfReply({ search: true, searchMode: 'deep' }), 'deep')
  assert.equal(mentions.searchModeOfReply({ search: false }), null)
})

test('intent: send/regenerate/edit/retry all carry the flags and mode', () => {
  const send = read('src/services/chat/store/send.ts')
  // v2.14 — the composer chip parameter is retired with the @-palette; the
  // parser is text-only now (draftState still feeds the skill chip).
  assert.ok(send.includes('parseTurnMentions(text)'), 'send uses the shared text parser')
  assert.ok(send.includes('searchModeOfReply(previousAssistant)'), 'regenerate reads the previous search mode')
  assert.ok(send.includes('searchModeOfReply(previousReply)'), 'edit reads the previous reply search mode')
  assert.ok(send.includes('inheritTurnIntent('), 'edit inherits tools/search when no token is present')
  assert.ok(send.includes('...(flags.searchMode ? { search: true, searchMode: flags.searchMode } : {}),'))
  assert.ok(send.includes('tools: flags.tools,'), 'edit passes tools to the stream')
  const regenerate = send.slice(send.indexOf('export const regenerateReply'), send.indexOf('export const editMessage'))
  assert.ok(regenerate.includes('previousSearchMode ? { search: true, searchMode: previousSearchMode }'), 'regenerate copies search')
  const retry = send.slice(send.indexOf('export const retryUpload'))
  assert.ok(retry.includes('question.tools?.length'), 'retryUpload also honors the user message tools')
})

test('search: @web/@research run the quick single search, only @deepresearch runs deep research', () => {
  const research = read('src/services/chat/store/stream/research.ts')
  assert.ok(research.includes("ctx.initial.searchMode === 'deep'"), 'research phase checks the explicit deep mode')
  // v2.13 — البوابة الموحدة: خط البحث العميق يعمل كلما طُلب (لا مفتاح أداة
  // منفصل كان يحوّل الطلب العميق إلى بحث سريع بصمت — تناقض أُزيل من الجذر).
  assert.ok(research.includes('if (deepRequested) {'), 'deep pipeline runs whenever deep mode is requested')
  const quickBranch = research.slice(research.indexOf('if (deepRequested) {'))
  assert.ok(quickBranch.includes('const hits = await searchWeb(query'), 'quick search branch still exists')
})

/* -------------------------------------------------------------------------- */
/* Phase 2 — Timeline dedupe, duration and tool execution                     */
/* -------------------------------------------------------------------------- */

const thinking = (text, start, end) => ({
  type: 'thinking',
  thinking: text,
  signature: '',
  startedAt: start,
  endedAt: end,
})

test('view: one Thinking row per reply across tool rounds', () => {
  const built = view.buildReplyView(
    {
      id: 'a1',
      role: 'assistant',
      createdAt: 1,
      model: null,
      thinking: true,
      status: 'done',
      blocks: [
        thinking('round one', 100, 150),
        { type: 'tool_step', id: 't1', tool: 'memory_save', input: { content: 'x' }, label: 'x', status: 'done', startedAt: 160, endedAt: 200 },
        { type: 'text', text: 'between', citations: [] },
        thinking('round two', 210, 260),
        { type: 'text', text: 'final', citations: [] },
      ],
    },
    false
  )
  const thinkingSteps = built.steps.filter((step) => step.type === 'thinking')
  assert.equal(thinkingSteps.length, 1, 'reasoning around tool rounds merges into one row')
  assert.equal(thinkingSteps[0].blocks.length, 2, 'both reasoning blocks stay in that row')
  assert.equal(built.answer.text, 'betweenfinal')
})

test('view: tool sources feed the same Sources list as deep-research citations', () => {
  const built = view.buildReplyView(
    {
      id: 'a1',
      role: 'assistant',
      createdAt: 1,
      model: null,
      status: 'done',
      blocks: [
        {
          type: 'tool_step',
          id: 't1',
          tool: 'web_search',
          input: { query: 'q' },
          label: 'q',
          status: 'done',
          startedAt: 1,
          endedAt: 2,
          result: {
            summary: 'Found 2 results',
            sources: [
              { url: 'https://example.com/a', title: 'A', snippet: 's1', siteName: 'example.com' },
              { url: 'https://example.com/b', title: 'B', snippet: 's2', siteName: 'example.com' },
            ],
          },
        },
        { type: 'text', text: 'Answer', citations: [] },
      ],
    },
    false
  )
  assert.deepEqual(
    built.sources.map((source) => source.url),
    ['https://example.com/a', 'https://example.com/b']
  )
  assert.equal(built.searchResults.length, 2)
})

test('activity: consecutive error_recovery attempts collapse into one row', () => {
  const steps = [
    {
      type: 'execution',
      key: 'exec-1',
      items: [
        { stage: { id: 'r1', stage: 'error_recovery', status: 'done', detail: 'connection lost — retrying 1/3', startedAt: 10, endedAt: 20 }, tools: [] },
        { stage: { id: 'r2', stage: 'error_recovery', status: 'failed', detail: 'connection lost — retrying 2/3', startedAt: 30, endedAt: 40 }, tools: [] },
        { stage: { id: 'r3', stage: 'error_recovery', status: 'failed', detail: 'connection lost — retrying 3/3', startedAt: 50, endedAt: 60 }, tools: [] },
      ],
    },
  ]
  const model = activity.deriveActivityTimeline(steps, { streaming: false, variant: 'chat' })
  const rows = model.items.filter((item) => item.operation === 'recovery')
  assert.equal(rows.length, 1, 'one recovery episode = one row')
  assert.equal(rows[0].status, 'failed', 'merged row keeps the final status')
  assert.equal(rows[0].startedAt, 10, 'merged row keeps the first start time')
  assert.equal(rows[0].endedAt, 60, 'merged row ends at the latest attempt')
  assert.equal(model.doneCount, 0, 'absorbed attempts are not double counted')
})

test('activity: sub-second reasoning shows 1s, never 0s', () => {
  assert.equal(activity.formatDurationMs(120), '1s')
  assert.equal(activity.formatDurationMs(0), '1s')
  assert.equal(activity.formatDurationMs(2400), '2s')
  assert.equal(activity.formatDurationMs(65_000), '1m 5s')
})

test('tools: one timeout policy (catalog timeout × 1.5) shared by engine and cycle', () => {
  const executor = read('src/services/tools/core/executor.ts')
  assert.ok(executor.includes('TOOL_FENCE_FACTOR = 1.5'))
  assert.ok(executor.includes('const fenceMs = fenceMsFor(tool)'))
  const engineStream = read('src/services/chat/engineStream.ts')
  assert.ok(engineStream.includes('fenceMsFor(catalogTool)'), 'engine uses the same fence helper')
  assert.equal(engineStream.includes('600_000'), false, 'the stale 600s timeout is gone')
  assert.equal(coreExecutor.fenceMsFor({ timeoutMs: 30_000 }), 45_000)
})

test('timeline: tool runtime phase is only read while the reply is streaming', () => {
  const live = read('src/components/messages/timeline/toolLiveStatus.ts')
  assert.ok(live.includes('const runtimePhase = streaming ? rawRuntimePhase : undefined'), 'stale runtime phase cannot leak after settle')
})

/* -------------------------------------------------------------------------- */
/* Phase 3 — Trace persistence                                                */
/* -------------------------------------------------------------------------- */

test('reply: settleReply persists a compact tool trace', () => {
  const settled = reply.settleReply(
    {
      id: 'a1',
      role: 'assistant',
      createdAt: 1,
      model: null,
      prefix: true,
      status: 'streaming',
      blocks: [
        { type: 'tool_step', id: 't1', tool: 'web_search', input: {}, label: 'q', status: 'done', startedAt: 100, endedAt: 450, result: { summary: 'Found 3 results' } },
        { type: 'tool_step', id: 't2', tool: 'memory_save', input: {}, label: 'x', status: 'aborted', startedAt: 500 },
        { type: 'text', text: 'Final answer' },
      ],
    },
    'done',
    1000
  )
  assert.deepEqual(settled.toolTrace, [
    { tool: 'web_search', status: 'done', summary: 'Found 3 results', startedAt: 100, durationMs: 350 },
    { tool: 'memory_save', status: 'cancelled', summary: '', startedAt: 500 },
  ])
})

test('context: later turns replay the persisted tool trace with the assistant message', () => {
  const history = [
    { id: 'u1', role: 'user', content: 'search it', files: [], createdAt: 0 },
    {
      id: 'a1',
      role: 'assistant',
      createdAt: 1,
      model: null,
      prefix: true,
      status: 'done',
      blocks: [{ type: 'text', text: 'Done.' }],
      toolTrace: [{ tool: 'web_search', status: 'done', summary: 'Found 3 results', startedAt: 1, durationMs: 10 }],
    },
  ]
  const question = { id: 'u2', role: 'user', content: 'what did you find?', files: [], createdAt: 2 }
  const messages = openaiRequest.toOpenAIMessages('system', history, question, new Map())
  const assistant = messages.find((message) => message.role === 'assistant')
  assert.ok(assistant, 'assistant turn kept')
  assert.ok(assistant.content.includes('[Tool activity in this turn]'), 'tool trace is replayed')
  assert.ok(assistant.content.includes('- web_search: done — Found 3 results'))
})

test('context: a tool-only reply is usable in history (trace carries the work)', () => {
  const rounds = reply.getContextRounds([
    { id: 'u1', role: 'user', content: 'save it', files: [], createdAt: 0 },
    {
      id: 'a1',
      role: 'assistant',
      createdAt: 1,
      model: null,
      prefix: false,
      status: 'done',
      blocks: [],
      toolTrace: [{ tool: 'memory_save', status: 'done', summary: 'Saved', startedAt: 1 }],
    },
  ])
  assert.equal(rounds.length, 1)
})

/* -------------------------------------------------------------------------- */
/* Phase 4 — Approval gate                                                    */
/* -------------------------------------------------------------------------- */

test('approval: read-only tools run directly; POST http_request needs approval', () => {
  const webSearch = { name: 'web_search', risk: 'readonly' }
  const http = { name: 'http_request', risk: 'readonly' }
  const external = { name: 'custom_write', risk: 'external-write' }

  assert.equal(approval.approvalActionFor(webSearch, { query: 'x' }), null)
  assert.equal(approval.approvalActionFor(http, { url: 'https://example.com', method: 'GET' }), null)
  const post = approval.approvalActionFor(http, { url: 'https://example.com/hook', method: 'POST', body: '{"a":1}' })
  assert.ok(post, 'POST asks for approval')
  assert.equal(post.risk, 'external-write')
  assert.ok(post.action.startsWith('POST https://example.com/hook'))
  assert.ok(post.action.includes('request body'))

  const write = approval.approvalActionFor(external, { url: 'https://example.com/delete' })
  assert.equal(write.risk, 'external-write')
  assert.equal(write.action, 'https://example.com/delete')
})

test('approval: the dialog and the gate are wired into the app', () => {
  const tools = read('src/services/chat/store/stream/tools.ts')
  assert.ok(tools.includes("import { approvalActionFor, requestToolApproval } from '../../../tools/approval.js'"))
  assert.ok(tools.includes('Denied by the user'), 'denial is reported honestly to the model')
  const app = read('src/app/App.tsx')
  assert.ok(app.includes('<ToolApprovalDialog />'), 'approval dialog is mounted')
  const dialog = read('src/components/tools/ToolApprovalDialog.tsx')
  assert.ok(dialog.includes('role="alertdialog"'))
  assert.ok(dialog.includes('toolApprovalAllow'))
  assert.ok(dialog.includes('toolApprovalDeny'))
})

test('provider keys: storage is sanitized once the device vault is ready', () => {
  const vault = read('src/services/providers/keyVault.ts')
  assert.ok(vault.includes("generateKey({ name: 'AES-GCM', length: 256 }, false"), 'non-extractable AES-GCM device key')
  assert.ok(vault.includes('AES-GCM'), 'encrypted at rest')
  const store = read('src/services/providers/store.ts')
  assert.ok(store.includes('hydrateProviderSecrets'), 'boot unlock/migration export')
  assert.ok(store.includes('isVaultReady()'), 'writes strip keys only when vault is usable')
  assert.ok(store.includes('apiKey: null }'), 'persisted providers carry no plaintext key')
  const main = read('src/main.tsx')
  assert.ok(main.includes('await hydrateProviderSecrets()'), 'vault unlocks before the first render')
  const registry = coreRegistry
  assert.equal(registry.getTool('http_request').parallelSafe, false, 'external-write-capable tool is sequential')
})

/* -------------------------------------------------------------------------- */
/* Phase 6 — independent verification hardening                               */
/* -------------------------------------------------------------------------- */

test('approval: every registered tool is classified; only http_request POST is an external write', () => {
  const tools = coreRegistry.listTools()
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    [
      'compact_context',
      'http_request',
      'memory_save',
      'memory_search',
      'skill_list',
      'skill_save',
      'web_download',
      'web_open',
      'web_search',
    ],
    'registered tool set changed — review the approval classification for the new tool'
  )
  for (const tool of tools) {
    if (tool.name === 'http_request') {
      assert.ok(approval.approvalActionFor(tool, { url: 'https://example.com/x', method: 'GET' }) === null)
      assert.ok(approval.approvalActionFor(tool, { url: 'https://example.com/x' }) === null)
      const post = approval.approvalActionFor(tool, { url: 'https://example.com/x', method: 'post', body: '{}' })
      assert.ok(post, 'http_request POST must require approval')
      assert.equal(post.risk, 'external-write')
      continue
    }
    assert.equal(tool.risk, 'readonly', `${tool.name} must stay read-only or get an explicit approval rule`)
    assert.equal(
      approval.approvalActionFor(tool, { url: 'https://example.com', path: 'x', method: 'POST', query: 'q' }),
      null,
      `${tool.name} is local/read-only and must not trigger the approval dialog`
    )
  }
  const http = tools.find((tool) => tool.name === 'http_request')
  assert.equal(http.parallelSafe, false, 'the only external-write-capable tool never runs in a parallel batch')
})

test('tool trace: bounded, secret-free and replayed in later turns only as a compact note', () => {
  const blocks = []
  for (let index = 0; index < 10; index += 1) {
    blocks.push({
      type: 'tool_step',
      id: `t${index}`,
      tool: 'http_request',
      input: {},
      label: 'x',
      status: 'done',
      startedAt: 100 + index,
      endedAt: 150 + index,
      result: {
        summary:
          index === 0
            ? 'HTTP 200 https://api.example.com/?api_key=supersecret123&x=1 sk-abcdefghijklmnopqrstuvwxyz0123456789 Bearer abcdefghijklmno'
            : `step ${index} ` + 'x'.repeat(300),
      },
    })
  }
  const trace = reply.toolTraceOf({ blocks })
  assert.equal(trace.length, 8, 'trace keeps at most 8 entries')
  for (const entry of trace) {
    assert.ok(entry.summary.length <= 160, 'every trace summary is capped at 160 chars')
    assert.equal(/sk-abc|supersecret123|Bearer abc/.test(entry.summary), false, 'secrets never enter the persisted trace')
  }
  assert.ok(trace[0].summary.includes('api_key=[redacted]'), 'query-string secrets are redacted')
  const note = reply.formatToolTraceForContext(trace)
  assert.ok(note.length < 2500, 'replayed note stays small')
  assert.equal(note.split('\n').length, 9, 'one header line plus at most 8 tool lines')
  assert.ok(note.startsWith('[Tool activity in this turn]'))
  assert.equal(reply.formatToolTraceForContext(undefined), '')
  assert.equal(reply.redactTraceSummary('api_key=abc12345&x=1'), 'api_key=[redacted]&x=1')
  assert.equal(reply.redactTraceSummary('Bearer abcdefgh12345'), '[redacted]')
})

test('key vault: failed IndexedDB opens do not poison later retries and debug globals never expose providers', () => {
  const vault = read('src/services/providers/keyVault.ts')
  assert.ok(vault.includes('dbPromise.catch(() => {'), 'open failure resets the cached DB promise')
  assert.ok(vault.includes('void dbPromise.catch'), 'reset is attached to the open promise')
  assert.ok(vault.includes("request.onblocked = () => reject("), 'blocked upgrade rejects cleanly')
  const main = read('src/main.tsx')
  assert.equal(main.includes('__gemoDesignState'), false, 'no window global exposes the provider store')
  assert.equal(main.includes('useProviders'), false, 'provider store is not imported for debugging')
  const store = read('src/services/providers/store.ts')
  assert.ok(store.includes('vaultKeyOf(provider.id)'), 'keys are re-read from the vault after unlock')
  assert.ok(store.includes('setVaultKey(id, null)'), 'removing a provider deletes its vault secret')
})

test('3D viewer removal: no viewer, preview kind, translations, or Three.js config remains', () => {
  const preview = read('src/components/files/FilePreview.tsx')
  assert.equal(preview.includes('ModelViewer3D'), false)
  assert.equal(preview.includes('model3d'), false)
  const state = read('src/components/files/filePreviewState.ts')
  assert.equal(state.includes('model3d'), false)
  assert.equal(state.includes('PREVIEW_MODEL_LIMIT'), false)
  const i18n = read('src/i18n/en.ts')
  assert.equal(i18n.includes('viewer3d'), false)
  assert.equal(i18n.includes('toolName3D'), false)
  assert.equal(i18n.includes('toolDesc3D'), false)
  assert.equal(exists('src/components/three/ModelViewer3D.tsx'), false)
  assert.equal(exists('src/components/three/ModelViewer3D.module.css'), false)
  const pkg = read('package.json')
  assert.equal(pkg.includes('"three":'), false)
  assert.equal(pkg.includes('@types/three'), false)
  const rspack = read('rspack.config.ts')
  assert.equal(rspack.includes('static/three'), false)
  assert.equal(rspack.includes('node_modules/three'), false)
})

test('approval: waiting for the user does not count as tool execution time', () => {
  const approvalSrc = read('src/services/tools/approval.ts')
  assert.ok(approvalSrc.includes('mayRequestApproval'), 'approval-capable tools are identified by one helper')
  assert.ok(approval.approvalActionFor({ name: 'http_request', risk: 'readonly' }, { url: 'https://e.com', method: 'GET' }) === null)
  assert.equal(approval.mayRequestApproval({ name: 'http_request', risk: 'readonly' }), true)
  assert.equal(approval.mayRequestApproval({ name: 'web_search', risk: 'readonly' }), false)
  assert.equal(approval.mayRequestApproval({ name: 'x', risk: 'external-write' }), true)
  const engineStream = read('src/services/chat/engineStream.ts')
  assert.ok(engineStream.includes('APPROVAL_WAIT_BUDGET_MS'), 'engine timeout adds a human approval wait budget')
  assert.ok(engineStream.includes('mayRequestApproval(catalogTool) ? APPROVAL_WAIT_BUDGET_MS : 0'))
  assert.ok(engineStream.includes('fenceMsFor(catalogTool) +'), 'tool fence stays the base timeout')
})

test('chat UI: pattern dots follow themes and reduce-motion hides them', () => {
  const tsx = read('src/components/session/DottedBackground.tsx')
  const css = read('src/components/session/DottedBackground.module.css')
  assert.ok(tsx.includes('useSettings'), 'background reads the shared motion preference')
  assert.ok(tsx.includes('reduceMotion'), 'background exposes the reduce-motion state')
  assert.ok(tsx.includes('data-reduce-motion'), 'background exposes a static-state hook')
  assert.ok(css.includes('.reduceMotion'), 'reduce-motion class exists')
  assert.ok(css.includes('display: none'), 'reduce-motion hides the dots')
  assert.ok(css.includes('background-size: 11px 11px'), 'new dot grid is used')
  assert.ok(css.includes('@keyframes dots-reveal') && css.includes('translateY(12px)'), 'bottom reveal is restored')
  assert.ok(css.includes('mask-image: linear-gradient(to bottom'), 'the mask has a deliberate vertical direction')
  assert.ok(css.includes('rgba(0, 0, 0, 0.58) 0%') && css.includes('transparent 100%'), 'the top stays faint while the bottom fades out')
  assert.ok(css.includes('body.motion-off'), 'global motion switch hides the dots')
  assert.ok(read('src/components/session/MobileHeader.module.css').includes('z-index: 1'), 'mobile header stays above the pattern')
  assert.equal(tsx.includes('framer-motion'), false, 'no new animation dependency is required')
  assert.equal(tsx.includes('styled-components'), false, 'no new styling dependency is required')
})

test('chat stream: cancelled scheduled continuation releases the active stream', () => {
  const source = read('src/services/chat/store/stream/index.ts')
  assert.ok(source.includes('const cancelScheduledContinuation'), 'scheduled cancellation has one cleanup path')
  assert.ok(source.includes('if (!liveRound) {\n        cancelScheduledContinuation()'), 'missing live question cannot leave streaming stuck')
  assert.ok(source.includes("ctx.controller.signal.aborted ? 'user_cancelled' : 'interrupted'"), 'tool phase is settled on cancellation')
})

test('chat UI: deleting the active session replaces the stale chat route', () => {
  const sessions = read('src/services/chat/store/sessions.ts')
  const backup = read('src/services/chat/backup.ts')
  assert.ok(sessions.includes('const activeRemoved = get().activeId === id'), 'active deletion is detected before state replacement')
  assert.ok(sessions.includes("replacePath('/')"), 'active deletion returns to the new-chat route')
  assert.ok(sessions.includes('get().sessions.length === 0'), 'bulk deletion handles the last chat even without an active id')
  assert.ok(backup.includes("replacePath('/')"), 'clear-all also returns to the new-chat route')
})

test('chat UI: account menu scrolls instead of clipping and usage motion is reducible', () => {
  const tsx = read('src/components/auth/AccountMenu.tsx')
  const css = read('src/components/auth/AccountMenu.module.css')
  const anchored = read('src/components/base/anchored.ts')
  assert.ok(anchored.includes('Math.max(0, available)'), 'anchored panels never exceed available space')
  assert.ok(tsx.includes('maxHeight: 380'), 'account menu uses the compact height budget')
  assert.ok(css.includes('overflow-y: auto'), 'overflowing account actions remain reachable')
  assert.ok(css.includes('overflow-x: hidden'), 'account content cannot overflow horizontally')
  assert.ok(css.includes('account-usage-fade'), 'usage bar uses a non-distorting fade')
  assert.ok(css.includes('body.motion-off') && css.includes('.usageFill'), 'usage animation follows Reduce Motion')
})
