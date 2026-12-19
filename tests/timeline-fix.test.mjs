#!/usr/bin/env node
/**
 * v2.14 timeline ground-truth overhaul tests.
 *
 * Covers: real timestamps only, skipped instead of failed for interrupted work,
 * stable event ids across merges, deep research through the unified SearchRow,
 * liveSub derivation per operation, the compact/full variant, and known
 * operations never falling back to the puzzle icon.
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

const { activity } = await (await import('../scripts/unit-build.mjs')).buildAndGet()

const toolStep = (id, over = {}) => ({
  type: 'tool_step',
  id,
  tool: 'web_search',
  input: { query: 'q' },
  label: 'q',
  status: 'done',
  startedAt: 1000,
  endedAt: 2000,
  ...over,
})

test('timeline-fix: no synthetic timestamps — every event carries real time in real order', () => {
  const source = read('src/services/chat/activity.ts')
  assert.equal(source.includes('events.length + 1'), false, 'sequence indexes are not timestamps')
  assert.equal(source.includes('timestamp: 0'), false, 'zero is not a timestamp')
  const steps = [
    { type: 'tool', key: 't-late', block: toolStep('t-late', { startedAt: 5000, endedAt: 6000 }) },
    {
      type: 'thinking',
      key: 'think-1',
      blocks: [{ type: 'thinking', thinking: 'reason', signature: '', startedAt: 1000, endedAt: 1500 }],
    },
    { type: 'search', key: 's-1', kind: 'search', queries: ['alpha'], results: [], status: 'done' },
  ]
  const model = activity.deriveActivityTimeline(steps, { streaming: false, variant: 'compact' })
  assert.ok(model.items.length >= 3)
  for (const item of model.items) {
    assert.ok(Number.isFinite(item.startedAt) && item.startedAt > 0, 'every item has a real start time')
  }
  const stamps = model.items.map((item) => item.startedAt)
  assert.deepEqual(stamps, [...stamps].sort((a, b) => a - b), 'items are ordered by real time')
  const search = model.items.find((item) => item.operation === 'web.search')
  assert.ok(search.startedAt > 0 && search.startedAt !== 0, 'untimed search inherits a real neighbour clock')
})

test('timeline-fix: stream end during activity is skipped, never failed', () => {
  const tool = activity.deriveActivityTimeline(
    [{ type: 'tool', key: 't1', block: toolStep('t1', { status: 'running', endedAt: undefined }) }],
    { streaming: false, variant: 'compact' }
  )
  assert.equal(tool.items[0].status, 'skipped')
  assert.notEqual(tool.items[0].status, 'failed')

  const search = activity.deriveActivityTimeline(
    [{ type: 'search', key: 's1', kind: 'search', queries: ['q'], results: [], status: 'wip' }],
    { streaming: false, variant: 'compact' }
  )
  assert.equal(search.items[0].status, 'skipped')

  const research = activity.deriveActivityTimeline(
    [
      {
        type: 'research',
        key: 'r1',
        block: {
          type: 'research_progress',
          id: 'r1',
          phase: 'searching',
          queries: ['q'],
          searched: 1,
          read: 0,
          sources: 0,
          startedAt: 100,
        },
      },
    ],
    { streaming: false, variant: 'compact' }
  )
  assert.equal(research.items[0].status, 'skipped')
  assert.equal(research.items[0].label.key, 'actResearchSkipped')
  assert.ok(read('src/i18n/en.ts').includes("actStatusSkipped: 'Not completed'"), 'skipped copy exists')
})

test('timeline-fix: merge keeps the original eventId (no row remount while streaming)', () => {
  const steps = [
    {
      type: 'execution',
      key: 'exec-1',
      items: [
        { stage: { id: 'v1', stage: 'verification', status: 'done', startedAt: 10, endedAt: 20 }, tools: [] },
        { stage: { id: 'v2', stage: 'verification', status: 'done', startedAt: 30, endedAt: 40 }, tools: [] },
        { stage: { id: 'r1', stage: 'error_recovery', status: 'done', detail: 'retry 1', startedAt: 50, endedAt: 60 }, tools: [] },
        { stage: { id: 'r2', stage: 'error_recovery', status: 'failed', detail: 'retry 2', startedAt: 70, endedAt: 80 }, tools: [] },
      ],
    },
  ]
  const model = activity.deriveActivityTimeline(steps, { streaming: true, variant: 'compact' })
  const verification = model.items.filter((item) => item.operation === 'verification')
  assert.equal(verification.length, 1)
  assert.equal(verification[0].id, 'v1', 'verification merge keeps the first real id')
  const recovery = model.items.filter((item) => item.operation === 'recovery')
  assert.equal(recovery.length, 1)
  assert.equal(recovery[0].id, 'r1', 'recovery merge keeps the first real id')
  assert.ok(!read('src/services/chat/activity.ts').includes('verify-merged-'), 'no synthetic merged id')
})

test('timeline-fix: deep research goes through the unified search row, no ResearchRow', () => {
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  const css = read('src/components/messages/timeline/ActivityTimeline.module.css')
  assert.equal(timeline.includes('ResearchRow'), false, 'ResearchRow is deleted')
  assert.equal(timeline.includes('researchRail'), false, 'research rail is deleted')
  assert.equal(timeline.includes('researchPhase'), false, 'five-phase rail code is deleted')
  assert.equal(css.includes('.researchRail'), false, 'rail CSS is deleted')
  assert.equal(css.includes('.researchPhase'), false, 'phase CSS is deleted')
  assert.ok(timeline.includes("step?.type === 'research'"), 'research steps are rendered by SearchRow')
  assert.ok(timeline.includes('CitationStack'), 'research sourceMap uses the same CitationStack')
  assert.ok(timeline.includes('focusCitation(messageId, null)'), 'research rows open the same message citations')
})

test('timeline-fix: liveSub derives the active text per operation', () => {
  const search = activity.deriveActivityLiveSub(
    [{ type: 'search', key: 's1', kind: 'search', queries: ['alpha', 'beta'], results: [], status: 'wip' }],
    { streaming: true }
  )
  assert.ok(search.includes('beta') || search.includes('alpha'), 'search shows the running query')
  assert.ok(/search/i.test(search), 'search text names searching')

  const reading = activity.deriveActivityLiveSub(
    [
      {
        type: 'research',
        key: 'r1',
        block: {
          type: 'research_progress',
          id: 'r1',
          phase: 'reading',
          queries: ['a', 'b', 'c'],
          searched: 3,
          read: 1,
          sources: 4,
          startedAt: 100,
        },
      },
    ],
    { streaming: true }
  )
  assert.ok(reading.includes('1/'), 'reading shows done/total counters')
  assert.ok(/reading/i.test(reading))

  const thinking = activity.deriveActivityLiveSub(
    [
      {
        type: 'thinking',
        key: 't1',
        blocks: [{ type: 'thinking', thinking: 'weighing the options', signature: '', startedAt: 100 }],
      },
    ],
    { streaming: true, thinkingEnabled: true }
  )
  assert.equal(thinking, 'Thinking', 'thinking header shows a short label, never the raw reasoning')
  assert.ok(!thinking.includes('weighing'), 'raw reasoning stays in the Thinking row, not the header')
  const thinkingReason = activity.deriveActivityLiveSub(
    [
      {
        type: 'thinking',
        key: 't1',
        blocks: [{ type: 'thinking', thinking: 'weighing the options', signature: '', startedAt: 100 }],
      },
    ],
    { streaming: true, thinkingEnabled: true, thinkingReason: 'Working through your question' }
  )
  assert.equal(thinkingReason, 'Working through your question', 'short reason label is used when given')

  const fallback = activity.deriveActivityLiveSub([], { streaming: true, liveTitle: 'Responding', thinkingEnabled: false })
  assert.equal(fallback, 'Responding', 'no activity falls back to liveTitle')
  assert.equal(activity.deriveActivityLiveSub([], { streaming: false, liveTitle: 'x' }), undefined, 'no liveSub after settle')
})

test('timeline-fix: variant is compact/full, file groups are file.op, no duplicate brain icon', () => {
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  const activitySource = read('src/services/chat/activity.ts')
  const replyArea = read('src/components/messages/ReplyArea.tsx')
  assert.ok(timeline.includes("'compact' | 'full'"), 'timeline variant contract')
  assert.ok(!timeline.includes("'chat' | 'tools'"), 'old variant names removed')
  assert.ok(replyArea.includes("'compact' | 'full'") && replyArea.includes("? 'full' : 'compact'"), 'reply area passes the new variant')
  assert.ok(read('src/components/messages/timeline/toolLiveStatus.ts').includes("variant: 'full'"))
  assert.ok(activitySource.includes("'file.op'"), 'edit groups use file.op')
  const icons = activitySource.slice(activitySource.indexOf('export type ActivityIcon'), activitySource.indexOf('export type ActivityLabel'))
  assert.equal(icons.includes("'brain'"), false, 'duplicate brain icon removed')
  // v2.19 — لكل عملية أيقونتها المميزة دائماً، والصف الحي ينبض بأيقونته هو؛
  // لا مربعات متحركة في صفوف التايملاين أو رأسه.
  assert.ok(timeline.includes('GLYPH_ICONS'), 'per-operation distinct icon map')
  assert.ok(timeline.includes('const RowGlyph'), 'rows share one glyph component')
  assert.equal(timeline.includes('SquaresLoader'), false, 'no moving squares in the timeline')
  assert.ok(timeline.includes('opIconLive'), 'the live row animates its own glyph')
  assert.ok(timeline.includes('thinkingSticky'), 'the Thinking trigger sticks while scrolling')
  assert.ok(timeline.includes('thinking: BrainIcon'), 'thinking has its own glyph')
  assert.ok(timeline.includes('search: SearchIcon'), 'search has its own glyph')
  assert.equal(timeline.includes('OP_ICONS'), false, 'old per-operation icon map removed')
})

test('timeline-fix: known operations never fall back to PuzzleIcon', () => {
  const known = ['web_search', 'web_open', 'web_download', 'http_request', 'memory_save', 'memory_search', 'compact_context', 'skill_save', 'skill_list']
  for (const tool of known) {
    const mapped = activity.toolActivity(tool, { input: {}, status: 'done' })
    assert.notEqual(mapped.icon, 'puzzle', `${tool} maps to a real icon`)
    assert.ok(mapped.operation !== 'other', `${tool} maps to a real operation`)
  }
  const loader = read('src/components/ui/squares-loader.tsx')
  assert.ok(loader.includes('export function SquaresLoader'), 'one animated loader stays for live rows')
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  assert.ok(timeline.includes('<RowGlyph'), 'every row uses the shared glyph component')
  const glyphMap = timeline.slice(timeline.indexOf('const GLYPH_ICONS'), timeline.indexOf('const RowGlyph'))
  for (const name of ['BrainIcon', 'SearchIcon', 'GlobeIcon', 'FileCodeIcon', 'DatabaseIcon', 'ShieldCheckIcon']) {
    assert.ok(glyphMap.includes(name), `operation glyphs include ${name}`)
  }
  assert.equal(timeline.includes('SquaresMark'), false, 'no repeated resting 9-square glyph on every row')
})

test('timeline-fix: one 9-square loader drives live thinking and responding; old loaders are gone', () => {
  const loader = read('src/components/ui/squares-loader.tsx')
  const loaderCss = read('src/components/ui/SquaresLoader.module.css')
  assert.ok(loader.includes('SquaresLoader'), 'unified loader exists')
  assert.equal((loaderCss.match(/gemo-squares-loader/g) ?? []).length >= 9, true, 'nine squares animate in sequence')
  assert.ok(loaderCss.includes('675ms ease-in-out'), 'supplied 675ms cadence kept')
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  const replyArea = read('src/components/messages/ReplyArea.tsx')
  assert.equal(timeline.includes("from '@/components/ui/squares-loader.js'"), false, 'timeline rows never show the moving squares')
  assert.equal(timeline.includes('<SquaresLoader'), false, 'no SquaresLoader rendered in the timeline')
  assert.ok(replyArea.includes("from '@/components/ui/squares-loader.js'"), 'reply area keeps the one live thinking loader')
  assert.equal(timeline.includes('ThinkingDots'), false, 'old thinking dots removed from timeline')
  assert.equal(replyArea.includes('ThinkingDots'), false, 'old thinking dots removed from reply area')
  assert.equal(timeline.includes('thinking-orb'), false, 'old orb removed from timeline')
  assert.equal(existsSync(resolve(root, 'src/components/ui/ThinkingDots.tsx')), false, 'ThinkingDots deleted')
  assert.equal(existsSync(resolve(root, 'src/components/ui/thinking-orb.tsx')), false, 'thinking-orb deleted')
  assert.ok(timeline.includes('thinkingEnabled && step?.type === \'thinking\' && item.id === firstThinkingId'), 'thinking row is single and gated')
  assert.ok(!timeline.includes('ResearchRow'))
})

test('timeline-fix v2.19: thinking keeps its Brain icon, is live while open, and the list has no scroll line', () => {
  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  const css = read('src/components/messages/timeline/ActivityTimeline.module.css')
  const lead = timeline.slice(timeline.indexOf('const ThinkingRow'), timeline.indexOf('/* ---------------- Unified search row'))
  assert.ok(lead.includes('<BrainIcon'), 'thinking row always rests on its Brain icon')
  assert.equal(lead.includes('SquaresLoader'), false, 'thinking row never swaps its icon for moving squares')
  assert.equal(lead.includes('carryPhase'), false, 'thinking is live only while it is actually thinking')
  assert.ok(lead.includes('thinkingSticky'), 'thinking trigger is sticky')
  assert.ok(css.includes('.thinkingSticky') && css.includes('position: sticky'), 'sticky trigger CSS exists')
  assert.ok(css.includes('scrollbar-width: none'), 'timeline list hides its scrollbar line')
  assert.equal(css.includes('.list::-webkit-scrollbar-thumb'), false, 'no visible scrollbar thumb')
  assert.equal(css.includes('scrollbar-width: thin'), false, 'old thin scrollbar removed')
  assert.ok(css.includes('.opIconLive') && css.includes('@keyframes tl-op-breathe'), 'live glyph breathes')
  assert.ok(css.includes(':global(body.motion-off) .opIconLive'), 'motion switch stops the breathe animation')

  const open = activity.deriveActivityTimeline(
    [
      {
        type: 'thinking',
        key: 't-live',
        blocks: [{ type: 'thinking', thinking: 'working', signature: '', startedAt: 100 }],
      },
    ],
    { streaming: true, variant: 'full' }
  )
  assert.equal(open.items[0].status, 'active', 'an open thinking block is active while streaming')
  assert.equal(open.active?.operation, 'thinking', 'the live thinking row is the active item')
  const closed = activity.deriveActivityTimeline(
    [
      {
        type: 'thinking',
        key: 't-done',
        blocks: [{ type: 'thinking', thinking: 'worked', signature: '', startedAt: 100, endedAt: 200 }],
      },
    ],
    { streaming: true, variant: 'full' }
  )
  assert.equal(closed.items[0].status, 'completed', 'a closed thinking block settles at once')
  assert.equal(closed.active, null, 'settled thinking is no longer the active row')
})

test('timeline-fix v2.19: the docked question card owns the newest reply', () => {
  const sessionView = read('src/components/session/SessionView.tsx')
  assert.ok(sessionView.includes('<QuestionDock'), 'the question dock is mounted in the session view')
  assert.equal(sessionView.includes('DockedQuestionContext'), false, 'the inline copy is deleted; no hide context remains')
  const interactive = read('src/services/chat/interactive.ts')
  assert.ok(interactive.includes('export const interactiveCardsOf'), 'interactive fences are extracted from the answer')
  assert.ok(interactive.includes("record.other === true"), 'the card schema top-level other row is accepted')
  const cards = read('src/components/messages/InteractiveCards.tsx')
  assert.equal(cards.includes('DockedQuestionContext'), false, 'the dock-hide context is gone')
  assert.ok(cards.includes('(!docked && context)'), 'an inline card inside a message is a no-op')
  assert.ok(cards.includes('queuedRef'), 'a send click while streaming is queued, never lost')
  const mermaid = read('src/components/markdown/MermaidBlock.tsx')
  assert.equal(mermaid.includes('CopyLabelButton'), false, 'mermaid copy is icon-only')
  assert.equal(mermaid.includes('<span>{copied'), false, 'mermaid copy no longer prints a text label')
  assert.equal(mermaid.includes('toolButtonLabel'), false, 'no label-button style remains')
  assert.ok(mermaid.includes('CopyIconButton'), 'icon-only copy button exists')
})

test('timeline-fix v2.20: clean replies, one paced owner, one fullscreen body, fence meta, card schema in lean', () => {
  const interactive = read('src/services/chat/interactive.ts')
  const compose = interactive.slice(interactive.indexOf('export const composeInteractiveReply'))
  assert.equal(compose.includes('▸'), false, 'question replies carry no arrow marker')
  assert.equal(compose.includes('“'), false, 'question replies carry no curly quotes')
  assert.ok(!compose.includes('”'), 'question replies carry no closing curly quotes')
  assert.ok(interactive.includes('closeTrailingFence'), 'a trailing open fence is closed for card extraction')
  assert.ok(
    interactive.includes("new Set(['json', 'text', 'txt', 'tool', ''])"),
    'card extraction accepts the same fallback fence languages as the inline renderer'
  )
  const sessionView = read('src/components/session/SessionView.tsx')
  assert.equal(sessionView.includes('hideMessageId'), false, 'the inline card is deleted; no hide-by-context remains')

  const timeline = read('src/components/messages/timeline/ActivityTimeline.tsx')
  const thinking = timeline.slice(
    timeline.indexOf('const ThinkingRow'),
    timeline.indexOf('/* ---------------- Unified search row')
  )
  assert.equal(thinking.includes('usePacedText'), false, 'ThinkingRow does not pace text itself')
  assert.ok(thinking.includes('loading={active}'), 'Markdown owns paced-text with the active state')
  assert.ok(thinking.includes('{rawContent}'), 'raw thinking text passes straight to Markdown')
  assert.equal(timeline.includes('usePacedText'), false, 'the timeline never imports the paced hook')

  const codeBlock = read('src/components/markdown/CodeBlock.tsx')
  assert.ok(
    codeBlock.includes('{fullscreen ? null : <div className={styles.body}>{body}</div>}'),
    'inline body unmounts while fullscreen is open'
  )
  assert.ok(codeBlock.includes("raw.split(/\\s+/)[0]"), 'fence language is the first token only')
  const renderer = read('src/components/markdown/MarkdownAstRenderer.tsx')
  assert.ok(renderer.includes('[node.lang, node.meta]'), 'fence meta reaches CodeBlock')
  const highlight = read('src/services/markdown/highlight.ts')
  assert.ok(highlight.includes("infostring.trim().toLowerCase().split(/\\s+/)[0]"), 'highlighter reads the first token')

  const mermaid = read('src/components/markdown/MermaidBlock.tsx')
  const mermaidCss = read('src/components/markdown/MermaidBlock.module.css')
  assert.equal(mermaid.includes('const Brand'), false, 'the mermaid brand component is removed')
  assert.equal(mermaid.includes('brandName'), false, 'the mermaid word is removed')
  assert.equal(mermaidCss.includes('.brand'), false, 'brand CSS is removed')
  assert.ok(
    mermaid.includes('{expanded ? null : <div className={styles.body}>{canvas}</div>}'),
    'inline canvas unmounts while the fullscreen sheet owns it'
  )
  assert.ok(
    mermaid.indexOf('{viewToggle}') < mermaid.indexOf('<Maximize2'),
    'inline buttons reverse order (toggle first, expand last)'
  )
  assert.ok(
    mermaid.indexOf('<CopyIconButton code={code} />') < mermaid.indexOf('{viewToggleSheet}'),
    'fullscreen Copy takes the old brand spot (leading edge)'
  )

  const lean = read('src/services/policy/prompt/compose.ts')
  assert.ok(lean.includes("'INTERACTIVE_CARDS',"), 'lean prompt keeps the question-card schema')
})

test('timeline-fix v2.21: the dock is the only question surface and never hides itself', () => {
  const renderer = read('src/components/markdown/MarkdownAstRenderer.tsx')
  assert.equal(renderer.includes('<InteractiveCards'), false, 'the inline card copy is deleted from Markdown')
  assert.ok(
    renderer.includes('the live question card is owned by the QuestionDock'),
    'the renderer explains the dock ownership'
  )

  const sessionView = read('src/components/session/SessionView.tsx')
  assert.ok(sessionView.includes('<QuestionDock'), 'the dock renders the pending card')
  assert.equal(sessionView.includes('DockedQuestionContext'), false, 'no hide context wraps the thread')

  const cards = read('src/components/messages/InteractiveCards.tsx')
  assert.ok(
    cards.includes('if ((state.done && !exiting) || (!docked && context))'),
    'v2.22 guard: only the docked card renders; done collapses after the exit fade'
  )
  assert.ok(cards.includes('markCardDone(key'), 'answering marks the card done so the dock unmounts')
  assert.ok(cards.includes('sendMessage(context.sessionId)'), 'the answer leaves as a normal user message')
})

test('timeline-fix v2.22: Mistral Le Chat card — one-click send, exit fade, no choice icons in settings', () => {
  const cards = read('src/components/messages/InteractiveCards.tsx')
  /* بطاقة الخطوة الواحدة أحادية الاختيار: نقرة واحدة تختار وترسل فوراً */
  assert.ok(cards.includes('const clickSends = pageCount === 1 && !isMulti && !step.freeText'), 'single-step single-select sends on first click (Mistral behavior)')
  assert.ok(cards.includes("send(false, false, { [step.id]: { selected: next, custom: stepState.custom } })"), 'the first click passes its selection as the send override')
  /* الإرسال يقرأ دائماً من حالات الخطوات (البطاقة المفردة خطوة main) */
  assert.ok(cards.includes("const stepStates = override ?? state.stepStates"), 'send reads step states with a one-click override')
  /* حزام الأمان أثناء البث: الجواب يُحفظ ويرسل لحظة انتهاء الرد */
  assert.ok(cards.includes('queuedRef.current = true'), 'answering while streaming queues the reply')
  /* لقطة الخروج: البطاقة تتلاشى بختياراتها الأخيرة ثم ينسدل الحوض */
  assert.ok(cards.includes('styles.cardExit'), 'the exiting card renders the exit snapshot')

  const dock = read('src/components/messages/QuestionDock.tsx')
  assert.ok(dock.includes('DOCK_EXIT_MS'), 'the dock owns a timed exit pass')
  assert.ok(dock.includes('setExitHeight(innerRef.current?.offsetHeight ?? 0)'), 'the exit snapshots the measured card height')
  assert.ok(dock.includes("'--exit-h'") || dock.includes('--exit-h'), 'the collapse height feeds the CSS transition')
  assert.ok(dock.includes('exiting={exitHeight !== null}'), 'the docked card is told it is exiting')

  const dockCss = read('src/components/messages/QuestionDock.module.css')
  assert.ok(dockCss.includes('.dockExit'), 'the dock has a dedicated exit class')
  assert.ok(dockCss.includes('--exit-h'), 'the exit class animates from the snapshot height')

  const interactive = read('src/services/chat/interactive.ts')
  assert.ok(
    interactive.includes('updateCard(key, (state) => ({\n    ...state,'),
    'v2.22 markCardDone spreads the live state so the exit snapshot keeps the last choices'
  )
  assert.equal(
    interactive.includes('stepStates: {}, done: true'),
    false,
    'markCardDone no longer wipes the step states'
  )

  /* الإعدادات بنمط Mistral / DeepSeek / OpenAI: نص فقط بلا أيقونات في كل الاختيارات */
  const settingsDialog = read('src/components/settings/SettingsDialog.tsx')
  assert.equal(settingsDialog.includes('rowIcon'), false, 'General setting rows carry no icon box')
  /* update-r6 — الأيقونات الوظيفية فقط: X للإغلاق + أسهم العودة/الدخول في نمط
   * إعدادات iOS على الهاتف (لا أيقونات زخرفية في أي خيار). */
  assert.ok(settingsDialog.includes("import { X, ChevronLeft, ChevronRight } from '../base/lucideMood.js'"), 'lucide carries only functional marks: dialog-close X + mobile back/disclosure chevrons')
  assert.ok(settingsDialog.includes('{ value: \'general\', label: \'settingDialogAsideGeneralOptionLabel\' }'), 'nav items are text-only entries')

  const appearance = read('src/components/settings/AppearanceSettings.tsx')
  assert.equal(appearance.includes('sectionIcon'), false, 'Appearance section headers have no icon chip')
  assert.equal(appearance.includes('lucideMood'), false, 'Appearance imports no lucide icons')

  const themeCards = read('src/components/settings/ThemeCards.tsx')
  assert.equal(themeCards.includes('Icon'), false, 'theme choices are icon-free (palette previews stay)')
  assert.equal(themeCards.includes('lucideMood'), false, 'ThemeCards imports no lucide icons')
})
