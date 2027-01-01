import { memo, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  BookOpenIcon,
  BrainIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleXIcon,
  CopyIcon,
  DatabaseIcon,
  DownloadIcon,
  FileCodeIcon,
  FileImageIcon,
  FileQuestionIcon,
  FileTextIcon,
  FlaskConicalIcon,
  FolderIcon,
  FolderPlusIcon,
  GlobeIcon,
  ImageIcon,
  LifeBuoyIcon,
  ListChecksIcon,
  LockIcon,
  MonitorIcon,
  PuzzleIcon,
  SearchIcon,
  SearchXIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TerminalSquareIcon,
  UsersIcon,
  Wand2Icon,
  type LucideIcon,
  type LucideProps,
} from '../../base/lucideMood.js'

import { useTranslate } from '../../../i18n/index.js'
import type { Step } from '../../../services/chat/view.js'
import type { ActivityIcon } from '../../../services/chat/activity.js'
import { TextShimmer } from '@/components/ui/TextShimmer.js'
import { LivePhaseLoader } from '@/components/ui/LivePhaseLoader.js'
import { Reasoning, ReasoningTrigger, ReasoningContent } from './Reasoning.js'
import { StackTrace } from '@/components/ai-elements/stack-trace.js'
import { CitationStack, faviconUrl, type CitationItem } from '../../search/Citations.js'
import { focusCitation } from '../../search/citationsState.js'
import { copyText } from '../../../utils/clipboard.js'
import { showToast } from '../../base/toastState.js'
import {
  commandOfStep,
  deriveActivityGroupSummary,
  deriveActivityHeader,
  deriveActivityLiveSub,
  deriveActivityTimeline,
  executionStatusOf,
  exitCodeOf,
  formatDurationMs,
  redactSecrets,
  thinkingSpanMs,
  type ActivityItem,
  type ActivityTimeline as TimelineModel,
} from '../../../services/chat/activity.js'
import { executionOutputs } from '../../../services/chat/view.js'
import { DiffDetail } from './shared.js'
import { ThinkingOrb } from './ThinkingOrb.js'

import styles from './ActivityTimeline.module.css'

/**
 * Unified activity timeline — transcript.rs tree-rail architecture:
 * - leading chevron header aligned directly over the trunk (12.5px) with live
 *   3.4s shimmer and derived work summary before and after settling;
 * - solid opaque SVG RowRail on EVERY row (including thinking-only turns),
 *   connecting straight out of the header chevron on the first row;
 * - BrainIcon Thought chip with live ticking tabular mono timer (0.0s),
 *   184px capped fading viewport, tail-pinned live while streaming, and clean
 *   rail-free indent on the thought body;
 * - compact h22 r5 file badge & mono command pills, hover-reveal trailing
 *   chevron sitting directly after chip content, 140ms grid fold;
 * - single motion switch via body.motion-off.
 */

type Translate = ReturnType<typeof useTranslate>

/* ═══════════════ transcript.rs geometry constants ═══════════════ */
const TOOL_GROUP_HEADER_HEIGHT = 26
const TOOL_TREE_ROW_HEIGHT = 32
const ACTIVITY_TRUNK_X = 12.5
const ACTIVITY_BEND_RADIUS = 6
const ACTIVITY_BRANCH_END_X = 28
const ACTIVITY_ICON_LEFT = 32
const ACTIVITY_ICON_SIZE = 16
const ACTIVITY_GUTTER_WIDTH = 48
const ACTIVITY_TEXT_GAP = 8

const GLYPH_ICONS: Record<ActivityIcon, ComponentType<LucideProps>> = {
  thinking: BrainIcon,
  plan: ListChecksIcon,
  search: SearchIcon,
  'search-x': SearchXIcon,
  globe: GlobeIcon,
  book: BookOpenIcon,
  monitor: MonitorIcon,
  'file-code': FileCodeIcon,
  'file-image': FileImageIcon,
  'file-text': FileTextIcon,
  'file-question': FileQuestionIcon,
  'folder-plus': FolderPlusIcon,
  folder: FolderIcon,
  terminal: TerminalSquareIcon,
  flask: FlaskConicalIcon,
  image: ImageIcon,
  users: UsersIcon,
  shield: ShieldCheckIcon,
  wand: Wand2Icon,
  'life-buoy': LifeBuoyIcon,
  lock: LockIcon,
  download: DownloadIcon,
  database: DatabaseIcon,
  compress: SparklesIcon,
  sparkles: SparklesIcon,
  puzzle: PuzzleIcon,
} satisfies Record<ActivityIcon, LucideIcon>

const RowGlyph = ({
  icon,
  active,
  failed,
  className,
}: {
  icon: ActivityIcon
  active?: boolean
  failed?: boolean
  className?: string
}) => {
  const Glyph = GLYPH_ICONS[icon] ?? TerminalSquareIcon
  return (
    <Glyph
      size={ACTIVITY_ICON_SIZE}
      strokeWidth={1.75}
      aria-hidden
      className={clsx(styles.opIcon, active && styles.opIconLive, failed && styles.opIconFailed, className)}
    />
  )
}

/* Tree rail (transcript.rs geometry): single SVG per row so trunk + elbow +
   branch share one coordinate space. Solid opaque stroke prevents darker
   alpha double-blending where segments overlap at the bend. */
const RowRail = ({ first, last, failed }: { first: boolean; last: boolean; failed: boolean }) => {
  const branchY = TOOL_TREE_ROW_HEIGHT / 2
  const bendY = branchY - ACTIVITY_BEND_RADIUS
  return (
    <svg
      aria-hidden
      className={clsx(styles.rowRail, failed && styles.rowRailFailed)}
      width={ACTIVITY_BRANCH_END_X}
      height={TOOL_TREE_ROW_HEIGHT}
    >
      <line x1={ACTIVITY_TRUNK_X} y1={first ? -10 : 0} x2={ACTIVITY_TRUNK_X} y2={bendY} strokeWidth={1} />
      <path
        d={`M${ACTIVITY_TRUNK_X} ${bendY} Q${ACTIVITY_TRUNK_X} ${branchY} ${ACTIVITY_TRUNK_X + ACTIVITY_BEND_RADIUS} ${branchY} H${ACTIVITY_BRANCH_END_X}`}
        fill="none"
        strokeWidth={1}
      />
      {!last ? <line x1={ACTIVITY_TRUNK_X} y1={bendY} x2={ACTIVITY_TRUNK_X} y2="100%" strokeWidth={1} /> : null}
    </svg>
  )
}

const singleLine = (text: string): string => text.split(/\s+/).filter(Boolean).join(' ')

const basenameOf = (path: string): string => path.split(/[/\\]/).filter(Boolean).pop() ?? path

const interpolate = (template: string, params?: Record<string, string>): string =>
  params ? template.replace(/\{(\w+)\}/g, (_, key) => params[key] ?? `{${key}}`) : template

const labelOf = (item: ActivityItem, t: Translate): string => {
  if (item.label.kind === 'text') {
    return item.label.text
  }
  return interpolate(t(item.label.key), item.label.params ?? item.params)
}

/** Long timelines mount a window of rows instead of every step at once. */
const TIMELINE_PAGE_SIZE = 60

/** One-second tick while streaming only — one time rule for header and live rows. */
const useNowTick = (active: boolean): number => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) {
      return
    }
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

/* ---------------- Command / Output tabs ---------------- */

const highlightCommand = (command: string): ReactNode => {
  const tokens = command.split(/(\s+)/)
  let commandBoundary = true
  return tokens.map((token, index) => {
    if (/^\s+$/.test(token)) {
      return token
    }
    const boundary = commandBoundary
    commandBoundary = /[;|&]$/.test(token)
    if (/^(2>|&>|>>?|<)$/.test(token)) {
      return (
        <span key={index} className={styles.tokRedirect}>
          {token}
        </span>
      )
    }
    if (/^--?[A-Za-z][\w-]*$/.test(token)) {
      return (
        <span key={index} className={styles.tokFlag}>
          {token}
        </span>
      )
    }
    if (boundary) {
      return (
        <span key={index} className={styles.tokCommand}>
          {token}
        </span>
      )
    }
    return token
  })
}

const CommandOutput = ({
  command,
  detail,
  errorText,
  status,
  idPrefix,
}: {
  command: string
  detail: string
  errorText: string
  status: 'exited' | 'running' | 'failed' | 'cancelled'
  idPrefix: string
}) => {
  const t = useTranslate()
  const { output, errorOutput } = executionOutputs(detail, errorText)
  const hasOutput = Boolean(output || errorOutput)
  const [tab, setTab] = useState<'command' | 'output'>(hasOutput && !command ? 'output' : 'command')
  const exitCode = exitCodeOf(output, status === 'running' ? 'active' : status === 'failed' ? 'failed' : 'completed')
  const outputText = redactSecrets(output)
  const errorOutputText = redactSecrets(errorOutput)
  const tabs: Array<{ id: 'command' | 'output'; label: string; enabled: boolean }> = [
    { id: 'command', label: t('timelineTabCommand'), enabled: Boolean(command) },
    { id: 'output', label: t('timelineTabOutput'), enabled: true },
  ]
  const moveTab = (from: 'command' | 'output', direction: 1 | -1) => {
    const enabled = tabs.filter((entry) => entry.enabled)
    const index = enabled.findIndex((entry) => entry.id === from)
    const next = enabled[(index + direction + enabled.length) % enabled.length]
    setTab(next.id)
    document.getElementById(`${idPrefix}-${next.id}`)?.focus()
  }
  return (
    <div className={styles.execCard}>
      <div className={styles.execTabsRow}>
        <div
          className={styles.execTabs}
          role="tablist"
          aria-label={t('actDetailsAria')}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              event.preventDefault()
              moveTab(tab, event.key === 'ArrowRight' ? 1 : -1)
            }
          }}
        >
          {tabs
            .filter((entry) => entry.enabled)
            .map((entry) => (
              <button
                key={entry.id}
                id={`${idPrefix}-${entry.id}`}
                type="button"
                role="tab"
                className={clsx(styles.execTab, tab === entry.id && styles.execTabActive)}
                aria-selected={tab === entry.id}
                aria-controls={`${idPrefix}-${entry.id}-panel`}
                tabIndex={tab === entry.id ? 0 : -1}
                onClick={() => setTab(entry.id)}
              >
                {entry.label}
              </button>
            ))}
        </div>
        {tab === 'command' && command ? (
          <button
            type="button"
            className={styles.execCopy}
            onClick={async () => {
              const ok = await copyText(command)
              showToast({ key: ok ? 'copied' : 'copyFailed' })
            }}
          >
            <CopyIcon aria-hidden />
            {t('copy')}
          </button>
        ) : null}
      </div>
      {tab === 'command' ? (
        <div
          role="tabpanel"
          id={`${idPrefix}-command-panel`}
          aria-labelledby={`${idPrefix}-command`}
          className={styles.execPanel}
        >
          <pre className={clsx(styles.execCode, styles.execCommand)}>
            {highlightCommand(redactSecrets(command))}
          </pre>
        </div>
      ) : (
        <div
          role="tabpanel"
          id={`${idPrefix}-output-panel`}
          aria-labelledby={`${idPrefix}-output`}
          className={clsx(styles.execPanel, styles.execOut)}
        >
          <div className={styles.execOutLine}>
            <span className={styles.execOutKey}>{t('timelineOutputStatus')}</span>
            <span className={clsx(status === 'failed' && styles.execOutFailed)}>
              {status === 'running'
                ? t('timelineOutputRunning')
                : status === 'exited'
                  ? t('timelineOutputExited')
                  : status === 'failed'
                    ? t('actStatusFailed')
                    : t('actStatusCancelled')}
            </span>
          </div>
          {exitCode !== null ? (
            <div className={styles.execOutLine}>
              <span className={styles.execOutKey}>{t('timelineOutputExit')}</span>
              <span className={clsx(exitCode !== 0 && styles.execOutFailed)}>{exitCode}</span>
            </div>
          ) : null}
          {outputText ? (
            <>
              <div className={styles.execOutKey}>{t('timelineOutputStdout')}</div>
              <pre className={styles.execStd}>{outputText}</pre>
            </>
          ) : null}
          {errorOutputText ? (
            <>
              <div className={styles.execOutKey}>{t('timelineOutputStderr')}</div>
              <pre className={clsx(styles.execStd, styles.execStdErr)}>{errorOutputText}</pre>
            </>
          ) : null}
        </div>
      )}
    </div>
  )
}

/* ---------------- Shared detail body ---------------- */

const DetailBody = ({ item, failed }: { item: ActivityItem; failed: boolean }) => {
  const t = useTranslate()
  const event = item.event
  if (!event) {
    return null
  }
  const result = event.result
  const errorText = event.error || (failed ? result?.summary : undefined)
  const copyError = async () => {
    const ok = await copyText(result?.detail || errorText || '')
    showToast({ key: ok ? 'copied' : 'copyFailed' })
  }
  return (
    <div className={styles.detail}>
      {result?.summary && !failed ? <div className={styles.detailSummary}>{result.summary}</div> : null}
      {failed && errorText ? (
        <div className={styles.detailError}>
          <StackTrace stack={result?.detail || errorText} />
          <button type="button" className={styles.detailAction} onClick={() => void copyError()}>
            {t('actCopyError')}
          </button>
        </div>
      ) : result?.detail ? (
        <DiffDetail text={result.detail} />
      ) : null}
      {result?.file ? (
        <div className={styles.filePreview}>
          <div className={styles.filePreviewHead}>
            <span className={styles.fileName} title={result.file.name}>
              {result.file.name}
            </span>
            <span className={styles.fileLang}>{result.file.language}</span>
          </div>
          <pre className={styles.fileCode}>{redactSecrets(result.file.content)}</pre>
          {result.file.truncated ? (
            <div className={styles.detailNote}>{t('toolFilePreviewTruncated')}</div>
          ) : null}
        </div>
      ) : null}
      {!failed && (event.stage === 'error_recovery' || event.stage === 'verification') && event.resource ? (
        <div className={styles.detailSummary}>{event.resource}</div>
      ) : null}
    </div>
  )
}

/* ---------------- Generic tool row (compact chip + h22 r5 pill) ---------------- */

const RowTitle = ({ item, t, commandPill }: { item: ActivityItem; t: Translate; commandPill?: string }) => {
  const label = labelOf(item, t)
  const resource = item.description ?? ''
  if (commandPill) {
    return (
      <>
        <span className={styles.rowTitleText}>{label}</span>
        <span className={styles.commandPill} title={commandPill}>
          <span className={styles.commandPillText}>{commandPill}</span>
        </span>
      </>
    )
  }
  if (resource) {
    const base = label.includes(resource) ? label.replace(resource, '').trim() : label
    const isFileBadge = item.operation === 'file.op' || item.operation === 'file.download' || /[./\\]/.test(resource)
    if (isFileBadge) {
      return (
        <>
          {base ? <span className={styles.rowTitleText}>{base}</span> : null}
          <span className={styles.fileBadge} title={resource}>
            <span className={styles.fileBadgeIconWell} aria-hidden>
              <FileTextIcon size={12} strokeWidth={1.8} />
            </span>
            <span className={styles.fileBadgeName}>{basenameOf(resource)}</span>
          </span>
        </>
      )
    }
    if (label.includes(resource)) {
      const [before, after] = label.split(resource)
      return (
        <span className={styles.rowTitleText}>
          {before}
          <b className={styles.rowFile}>{resource}</b>
          {after}
        </span>
      )
    }
  }
  return <span className={styles.rowTitleText}>{label}</span>
}

const statusTextOf = (item: ActivityItem, now: number | undefined, t: Translate): string | undefined => {
  if (item.status === 'failed') {
    return t('actStatusFailed')
  }
  if (item.status === 'cancelled') {
    return t('actStatusCancelled')
  }
  /* skipped: the row label already says "Not completed" — never repeat it */
  if (item.status === 'skipped') {
    return undefined
  }
  if (item.status === 'active' && item.startedAt && now) {
    return formatDurationMs(Math.max(0, now - item.startedAt))
  }
  return undefined
}

const ToolRow = ({ item, now, nested = false }: { item: ActivityItem; now?: number; nested?: boolean }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const active = item.status === 'active'
  const failed = item.status === 'failed'
  const cancelled = item.status === 'cancelled' || item.status === 'skipped'
  const event = item.event
  const command = commandOfStep(event?.step)
  const commandPill = command ? singleLine(command.split('\n')[0] ?? '') : undefined
  const hasCommandOutput = Boolean(command)
  const expandable =
    Boolean(command) ||
    (event !== undefined && (event.result !== undefined || event.error !== undefined || event.stage !== undefined))
  const statusText = statusTextOf(item, now, t)
  const detail = event?.result?.detail ?? ''
  const errorText = event?.error ?? ''
  const executionStatus = executionStatusOf(item.status)
  const RowTag = nested ? 'li' : 'div'
  return (
    <RowTag
      className={clsx(styles.row, active && styles.rowActive, failed && styles.rowFailed)}
      {...(nested ? { role: 'listitem' } : {})}
    >
      <span className={styles.rowIconTip} aria-hidden>
        <RowGlyph icon={item.icon} active={active} failed={failed} />
      </span>
      <div className={styles.rowContent}>
        <button
          type="button"
          className={clsx(styles.rowMain, expandable && styles.rowClickable)}
          disabled={!expandable}
          onClick={expandable ? () => setOpen((value) => !value) : undefined}
          aria-expanded={expandable ? open : undefined}
          aria-label={expandable ? t('actDetailsAria') : undefined}
        >
          <RowTitle item={item} t={t} commandPill={commandPill} />
          {statusText ? (
            <span className={clsx(styles.rowMeta, failed && styles.rowMetaFailed, cancelled && styles.rowMetaFailed)}>
              {statusText}
            </span>
          ) : null}
          {expandable ? (
            <span className={clsx(styles.chevWrap, open && styles.chevWrapOpen)} aria-hidden>
              <ChevronRightIcon className={styles.chev} />
            </span>
          ) : null}
        </button>
      </div>
      {expandable ? (
        <div className={clsx(styles.rowFold, open && styles.rowFoldOpen)} aria-hidden={!open}>
          <div className={styles.rowFoldInner}>
            <div className={styles.rowFoldPad}>
              {hasCommandOutput ? (
                <CommandOutput
                  command={command ?? ''}
                  detail={detail}
                  errorText={errorText}
                  status={executionStatus}
                  idPrefix={`exec-${item.id}`}
                />
              ) : (
                <DetailBody item={item} failed={failed} />
              )}
            </div>
          </div>
        </div>
      ) : null}
    </RowTag>
  )
}

/** Consecutive file operations collapse into one real group row. */
const GroupRow = ({ item, now }: { item: ActivityItem; now?: number }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const children = item.children ?? []
  return (
    <div className={styles.row}>
      <span className={styles.rowIconTip} aria-hidden>
        <RowGlyph icon={item.icon} active={item.status === 'active'} failed={item.status === 'failed'} />
      </span>
      <div className={styles.rowContent}>
        <button
          type="button"
          className={clsx(styles.rowMain, styles.rowClickable)}
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-label={t('actDetailsAria')}
        >
          <RowTitle item={item} t={t} />
          <span className={clsx(styles.chevWrap, open && styles.chevWrapOpen)} aria-hidden>
            <ChevronRightIcon className={styles.chev} />
          </span>
        </button>
      </div>
      <div className={clsx(styles.rowFold, open && styles.rowFoldOpen)} aria-hidden={!open}>
        <div className={styles.rowFoldInner}>
          <div className={styles.rowFoldPad}>
            <ol className={styles.group}>
              {children.map((child) => (
                <ToolRow key={child.id} item={child} now={now} nested />
              ))}
            </ol>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ---------------- Thinking row — one per reply, transcript.rs Thought chip ---------------- */

const ThinkingRow = ({
  step,
  streaming,
  messageId,
  defaultOpenSettled = false,
  bare = false,
}: {
  step: Extract<Step, { type: 'thinking' }>
  streaming: boolean
  messageId: string
  defaultOpenSettled?: boolean
  /** v3.6.0 — thinking-only turn: the group header is the one toggle, so the
   * row renders the prose directly without a second "Thought process" trigger
   * (ChatGPT/Claude show a single header for a single piece of reasoning). */
  bare?: boolean
}) => {
  const t = useTranslate()
  const active = streaming && step.blocks.some((block) => block.startedAt !== undefined && block.endedAt === undefined)
  /* v2.20 — the Markdown renderer owns paced-text pacing internally. Pacing
     here too revealed the same text through two machines and slowed Thinking. */
  const rawContent = step.blocks.map((block) => block.thinking).join('\n\n')
  const live = active
  const durationMs = thinkingSpanMs(step.blocks)

  // Live 100ms timer while thought streams — freezes at live elapsed on settle
  // without jumping backwards. Depends only on primitive start timestamp so
  // streamed token deltas never tear down and restart the interval.
  const firstThinkingStart =
    step.blocks.find((block) => typeof block.startedAt === 'number' && block.startedAt > 0)?.startedAt ?? null
  const [liveSecs, setLiveSecs] = useState(0)
  const startedAtRef = useRef<number | null>(null)
  useEffect(() => {
    if (!active) {
      return
    }
    startedAtRef.current = firstThinkingStart ?? startedAtRef.current ?? Date.now()
    setLiveSecs(Math.max(0, (Date.now() - startedAtRef.current) / 1000))
    const timer = setInterval(() => {
      if (startedAtRef.current !== null) {
        setLiveSecs(Math.max(0, (Date.now() - startedAtRef.current) / 1000))
      }
    }, 100)
    return () => clearInterval(timer)
  }, [active, firstThinkingStart])

  const shownSecs = active
    ? liveSecs
    : liveSecs > 0
      ? liveSecs
      : durationMs !== undefined
        ? durationMs / 1000
        : undefined
  const timerLabel = shownSecs !== undefined ? `${shownSecs.toFixed(1)}s` : undefined
  const chipLabel = t('actThoughtProcess')
  const triggerAria = timerLabel
    ? `${t('messageThinking')} · ${timerLabel}`
    : t('messageThinking')

  // On thinking-only turns, opening the group header reveals the prose in one
  // click; on multi-step tool turns, settled thoughts wait for a chip toggle.
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const prevActiveRef = useRef(active)
  useEffect(() => {
    if (active && !prevActiveRef.current) {
      setUserOpen(null)
    }
    prevActiveRef.current = active
  }, [active])
  const open = userOpen !== null ? userOpen : active ? true : defaultOpenSettled

  if (bare) {
    return (
      <div className={clsx(styles.row, styles.thinkingRow, live && styles.rowActive)}>
        <div className={styles.thinkingBody}>
          {/* Always-open provider: ReasoningContent keeps its height cap,
              fade and live-tail pinning; the group header above is the toggle. */}
          <Reasoning isStreaming={active} open onOpenChange={() => {}}>
            <div className={styles.thoughtBodyIndent}>
              <ReasoningContent markdown cacheKey={`${messageId}-${step.key}`} loading={active}>
                {rawContent}
              </ReasoningContent>
            </div>
          </Reasoning>
        </div>
      </div>
    )
  }

  return (
    <div className={clsx(styles.row, styles.thinkingRow, live && styles.rowActive)}>
      <div className={styles.thinkingBody}>
        <Reasoning isStreaming={active} open={open} onOpenChange={setUserOpen}>
          <div className={styles.thinkingSticky}>
            <span className={styles.thinkingIconTip} aria-hidden>
              <BrainIcon
                size={ACTIVITY_ICON_SIZE}
                strokeWidth={1.75}
                className={clsx(styles.opIcon, live && styles.opIconLive)}
              />
            </span>
            <ReasoningTrigger className={styles.thinkingTrigger} aria-label={triggerAria}>
              {live ? (
                <TextShimmer text={chipLabel} active />
              ) : (
                <span>{chipLabel}</span>
              )}
              {timerLabel ? <span className={styles.thoughtTimer}>{timerLabel}</span> : null}
            </ReasoningTrigger>
          </div>
          <div className={styles.thoughtBodyIndent}>
            <ReasoningContent markdown cacheKey={`${messageId}-${step.key}`} loading={active}>
              {rawContent}
            </ReasoningContent>
          </div>
        </Reasoning>
      </div>
    </div>
  )
}

/* ---------------- Unified search row — quick search and deep research ---------------- */

const useQueryTicker = (active: boolean) => {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!active) {
      return
    }
    const timer = setInterval(() => setTick((value) => value + 1), 2000)
    return () => clearInterval(timer)
  }, [active])
  return tick
}

type SearchFilter = 'all' | 'web' | 'news'

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

const isNewsSource = (source: { title: string; siteName: string; publishedAt?: string | null }): boolean =>
  Boolean(source.publishedAt) ||
  /news|breaking|headline|daily|times|post|guardian|bbc|reuters|cnn|aljazeera/i.test(
    `${source.siteName} ${source.title}`
  )

const SearchFavicon = ({ source }: { source: { url: string; siteIcon: string | null } }) => {
  const [failed, setFailed] = useState(false)
  const src = source.siteIcon?.trim() ? source.siteIcon : faviconUrl(source.url)
  if (failed) {
    return <GlobeIcon className={styles.searchFaviconFallback} aria-hidden />
  }
  return (
    <img
      className={styles.searchFavicon}
      src={src}
      alt=""
      width={16}
      height={16}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  )
}

type SearchResultRow = {
  title: string
  url: string
  siteName: string
  siteIcon: string | null
  publishedAt?: string | null
}

const SearchResultsCard = ({ query, results }: { query: string; results: SearchResultRow[] }) => {
  const t = useTranslate()
  const [filter, setFilter] = useState<SearchFilter>('all')
  const news = results.filter(isNewsSource)
  const web = results.filter((source) => !isNewsSource(source))
  const shown = filter === 'news' ? news : filter === 'web' ? web : results
  const hasSplit = news.length > 0 && web.length > 0
  const filters: Array<{ id: SearchFilter; label: string }> = [
    { id: 'all', label: t('searchFilterAll', { count: String(results.length) }) },
  ]
  if (hasSplit) {
    filters.push({ id: 'web', label: t('searchFilterWeb', { count: String(web.length) }) })
    filters.push({ id: 'news', label: t('searchFilterNews', { count: String(news.length) }) })
  }
  return (
    <div className={styles.searchCard}>
      <div className={styles.searchCardHead}>
        <SearchIcon className={styles.searchCardIcon} aria-hidden />
        <span className={styles.searchCardQuery}>{query}</span>
        <span className={styles.searchCardCount}>{t('searchResultsCount', { count: String(results.length) })}</span>
      </div>
      {filters.length > 1 ? (
        <div className={styles.searchFilters} role="tablist" aria-label={t('searchResult')}>
          {filters.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={filter === entry.id}
              className={clsx(styles.searchFilter, filter === entry.id && styles.searchFilterOn)}
              onClick={() => setFilter(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
      ) : null}
      <div className={styles.searchList}>
        {shown.map((source) => {
          const newsItem = isNewsSource(source)
          return (
            <a
              key={source.url}
              className={styles.searchItem}
              href={source.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              <SearchFavicon source={source} />
              <span className={styles.searchItemTitle}>{source.title}</span>
              <span className={clsx(styles.searchItemMeta, newsItem && styles.searchItemNews)}>
                {newsItem ? t('searchNewsBadge') : hostOf(source.url)}
              </span>
            </a>
          )
        })}
      </div>
    </div>
  )
}

const SearchRow = ({ item, messageId, now }: { item: ActivityItem; messageId: string; now?: number }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(true)
  const step = item.event?.step
  const isSearch = step?.type === 'search'
  const isResearch = step?.type === 'research'
  const queries = isSearch
    ? step.queries
    : isResearch
      ? step.block.queries
      : []
  const live = item.status === 'active'
  const tick = useQueryTicker(live && queries.length > 1)
  if (!step || (!isSearch && !isResearch)) {
    return null
  }
  const sourceItems: CitationItem[] = isSearch
    ? step.results.map((source, index) => ({
        id: source.url,
        index: index + 1,
        title: source.title,
        domain: source.siteName || hostOf(source.url),
        url: source.url,
      }))
    : (step.block.sourceMap ?? []).map((source, index) => ({
        id: source.url,
        index: index + 1,
        title: source.title,
        domain: source.site || hostOf(source.url),
        url: source.url,
      }))
  const count = isSearch ? step.results.length : step.block.sourceMap?.length ?? step.block.sources
  const failed = item.status === 'failed'
  const skipped = item.status === 'skipped'
  const label = labelOf(item, t)
  const query = queries.length > 0 ? queries[tick % queries.length] : ''
  const cardResults: SearchResultRow[] = isSearch
    ? step.results
    : (step.block.sourceMap ?? []).map((source) => ({
        title: source.title,
        url: source.url,
        siteName: source.site || hostOf(source.url),
        siteIcon: null,
        publishedAt: null,
      }))
  const expandable = !live && cardResults.length > 0
  const openCitations = () => focusCitation(messageId, null)
  const toggle = () => {
    if (expandable) {
      setOpen((value) => !value)
    }
  }
  const statusText = statusTextOf(item, now, t)
  return (
    <div className={clsx(styles.row, live && styles.rowActive, failed && styles.rowFailed)}>
      <span className={styles.rowIconTip} aria-hidden>
        <RowGlyph icon={item.icon} active={live} failed={failed} />
      </span>
      <div className={styles.rowContent}>
        <button
          type="button"
          className={clsx(styles.rowMain, expandable && styles.rowClickable)}
          disabled={!expandable}
          onClick={toggle}
          aria-expanded={expandable ? open : undefined}
          aria-label={expandable ? t('searchResult') : undefined}
          onDoubleClick={expandable ? openCitations : undefined}
        >
          <span className={styles.rowTitleText}>
            {live ? (
              <span className={styles.searchLive}>
                <span className={styles.searchIntro}>{label}</span>
                {query ? (
                  <span key={tick} className={styles.searchQuery}>
                    {query}
                  </span>
                ) : null}
              </span>
            ) : skipped ? (
              t('actStatusSkipped')
            ) : (
              interpolate(label, { count: String(count) })
            )}
          </span>
          {statusText ? (
            <span className={clsx(styles.rowMeta, failed && styles.rowMetaFailed)}>
              {statusText}
            </span>
          ) : null}
          {sourceItems.length > 0 ? <CitationStack citations={sourceItems} /> : null}
          {expandable ? (
            <span className={clsx(styles.chevWrap, open && styles.chevWrapOpen)} aria-hidden>
              <ChevronRightIcon className={styles.chev} />
            </span>
          ) : null}
        </button>
      </div>
      {expandable ? (
        <div className={clsx(styles.rowFold, open && styles.rowFoldOpen)} aria-hidden={!open}>
          <div className={styles.rowFoldInner}>
            <div className={styles.rowFoldPad}>
              <SearchResultsCard query={queries[0] ?? ''} results={cardResults} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/* ---------------- Pages row ---------------- */

const PageLink = ({
  page,
  failedTip,
}: {
  page: import('../../../services/chat/view.js').PageItem
  failedTip?: string
}) => (
  <span className={styles.pageLine}>
    {page.status === 'failed' ? (
      <span className={styles.pageFailed} title={failedTip}>
        {page.title}
      </span>
    ) : (
      <a className={styles.pageLink} href={page.url} target="_blank" rel="noreferrer">
        <span className={styles.pageLinkText}>{page.title}</span>
        <svg viewBox="0 0 24 24" className={styles.externalIcon} aria-hidden>
          <path
            d="M15 3h6v6M21 3l-9 9M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </a>
    )}
  </span>
)

const PagesRow = ({ item, failedTip, now }: { item: ActivityItem; failedTip?: string; now?: number }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const step = item.event?.step
  if (!step || (step.type !== 'open' && step.type !== 'read_link' && step.type !== 'find')) {
    return null
  }
  const pages = step.type === 'open' ? step.pages : step.type === 'read_link' ? step.links : undefined
  const patterns = step.type === 'find' ? step.patterns : undefined
  const failed = item.status === 'failed'
  const skipped = item.status === 'skipped'
  const count = pages?.length ?? patterns?.length ?? 0
  const label = failed
    ? t('actPagesFailed')
    : skipped
      ? t('actStatusSkipped')
      : step.type === 'open'
        ? t(count === 1 ? 'toolOpenOneIntro' : 'toolOpensIntro', { count: String(count) })
        : step.type === 'read_link'
          ? item.status === 'active'
            ? t('readingLink')
            : t(count === 1 ? 'toolOpenOneIntro' : 'toolOpensIntro', { count: String(count) })
          : t('toolFindIntro')
  const statusText = statusTextOf(item, now, t)
  return (
    <div className={clsx(styles.row, failed && styles.rowFailed)}>
      <span className={styles.rowIconTip} aria-hidden>
        <RowGlyph icon={item.icon} active={item.status === 'active'} failed={failed} />
      </span>
      <div className={styles.rowContent}>
        <button
          type="button"
          className={clsx(styles.rowMain, styles.rowClickable)}
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-label={t('actDetailsAria')}
        >
          <span className={styles.rowTitleText}>{label}</span>
          {statusText ? (
            <span className={clsx(styles.rowMeta, failed && styles.rowMetaFailed)}>{statusText}</span>
          ) : null}
          <span className={clsx(styles.chevWrap, open && styles.chevWrapOpen)} aria-hidden>
            <ChevronRightIcon className={styles.chev} />
          </span>
        </button>
      </div>
      <div className={clsx(styles.rowFold, open && styles.rowFoldOpen)} aria-hidden={!open}>
        <div className={styles.rowFoldInner}>
          <div className={styles.rowFoldPad}>
            <div className={clsx(styles.detail, styles.pagesList)}>
              {(pages ?? []).map((page) => (
                <PageLink key={page.id} page={page} failedTip={failedTip} />
              ))}
              {(patterns ?? []).map((pattern) => (
                <span key={pattern.id} className={clsx(styles.findChip, pattern.status === 'failed' && styles.findChipFailed)}>
                  {pattern.status === 'failed' ? <CircleXIcon className={styles.chipFailIcon} /> : null}
                  <span className={styles.pageLinkText}>{pattern.pattern}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ---------------- Live sub-status (crossfade 220 ms) ---------------- */

const LiveSub = ({ text }: { text?: string }) => {
  const [previous, setPrevious] = useState<string | undefined>(undefined)
  const [current, setCurrent] = useState(text)
  const [changing, setChanging] = useState(false)
  useEffect(() => {
    if (text === current) {
      return
    }
    setPrevious(current)
    setCurrent(text)
    setChanging(true)
    const timer = setTimeout(() => {
      setPrevious(undefined)
      setChanging(false)
    }, 220)
    return () => clearTimeout(timer)
  }, [text, current])
  if (!text) {
    return null
  }
  return (
    <span className={styles.liveSub} aria-live="polite">
      <span className={styles.liveSep} aria-hidden>
        ·
      </span>
      <span className={styles.liveSubStack}>
        {changing && previous ? (
          <span key={`out-${previous}`} className={clsx(styles.liveSubText, styles.liveSubOut)}>
            {previous}
          </span>
        ) : null}
        <span key={`in-${text}`} className={clsx(styles.liveSubText, changing && styles.liveSubIn)}>
          {text}
        </span>
      </span>
    </span>
  )
}

/* ---------------- Main timeline ---------------- */

export const ActivityTimeline = memo(function ActivityTimeline({
  steps,
  streaming,
  variant,
  liveTitle,
  thinkingEnabled = false,
  thinkingActive = false,
  thinkingReason,
  messageId,
  outcome,
  renderPassThrough,
}: {
  steps: Step[]
  streaming: boolean
  /** display mode: compact (no rail) or full (rail + grouped file operations) */
  variant: 'compact' | 'full'
  liveTitle?: string
  thinkingEnabled?: boolean
  /** true while the active step is reasoning — drives the red swirl loader */
  thinkingActive?: boolean
  thinkingReason?: string
  messageId: string
  outcome?: 'failed' | 'cancelled'
  renderPassThrough: (step: Step) => ReactNode
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(streaming)
  const userToggledRef = useRef(false)
  const wasAutoOpenedRef = useRef(streaming)
  const prevStreamingRef = useRef(streaming)
  const autoCollapseTimerRef = useRef<number | null>(null)
  const clearAutoCollapseTimer = () => {
    if (autoCollapseTimerRef.current !== null) {
      window.clearTimeout(autoCollapseTimerRef.current)
      autoCollapseTimerRef.current = null
    }
  }
  const [visibleCount, setVisibleCount] = useState(TIMELINE_PAGE_SIZE)
  useEffect(() => clearAutoCollapseTimer, [])
  useEffect(() => {
    clearAutoCollapseTimer()
    setVisibleCount(TIMELINE_PAGE_SIZE)
    userToggledRef.current = false
    wasAutoOpenedRef.current = streaming
    prevStreamingRef.current = streaming
    setOpen(streaming)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageId])
  // Auto-open live while streaming so thinking/tool steps appear step-by-step
  // in real time; pause briefly on settle before folding smoothly unless toggled.
  useEffect(() => {
    const rising = streaming && !prevStreamingRef.current
    const falling = !streaming && prevStreamingRef.current
    if (rising) {
      clearAutoCollapseTimer()
      userToggledRef.current = false
      wasAutoOpenedRef.current = true
      setOpen(true)
    } else if (falling && wasAutoOpenedRef.current && !userToggledRef.current) {
      clearAutoCollapseTimer()
      autoCollapseTimerRef.current = window.setTimeout(() => {
        autoCollapseTimerRef.current = null
        if (!userToggledRef.current) {
          wasAutoOpenedRef.current = false
          setOpen(false)
        }
      }, 420)
    }
    prevStreamingRef.current = streaming
  }, [streaming])
  const toggleOpen = () => {
    clearAutoCollapseTimer()
    userToggledRef.current = true
    setOpen((value) => !value)
  }
  const now = useNowTick(streaming)
  const listRef = useRef<HTMLOListElement>(null)
  const model: TimelineModel = useMemo(
    () => deriveActivityTimeline(steps, { streaming, variant }),
    [steps, streaming, variant]
  )
  const header = useMemo(
    () => deriveActivityHeader(steps, { streaming, outcome, now }),
    [steps, streaming, outcome, now]
  )
  const groupSummary = useMemo(() => deriveActivityGroupSummary(model.items), [model.items])
  const liveSubRaw = useMemo(
    () => deriveActivityLiveSub(steps, { streaming, liveTitle, thinkingReason, thinkingEnabled }),
    [steps, streaming, liveTitle, thinkingReason, thinkingEnabled]
  )
  const thinkingItems = useMemo(
    () => model.items.filter((entry) => entry.operation === 'thinking'),
    [model.items]
  )
  const firstThinkingId = thinkingItems[0]?.id
  const activeId = model.active?.id ?? null
  const headerTime = header.durationMs > 0 ? formatDurationMs(header.durationMs) : undefined
  const isThinkingOnly = Boolean(header.thinkingOnly)
  const headerLabel = (() => {
    if (header.phase === 'failed') {
      return groupSummary || t('actStatusFailed')
    }
    if (header.phase === 'cancelled') {
      return groupSummary || t('actStatusCancelled')
    }
    if (groupSummary) {
      return groupSummary
    }
    if (header.phase === 'working') {
      return isThinkingOnly ? `${t('messageThinking')}…` : t('actWorkingNow')
    }
    if (isThinkingOnly) {
      return headerTime ? t('reasoningThoughtFor', { time: headerTime }) : t('actThoughtItThrough')
    }
    return t('actWorked')
  })()
  // Never echo the header label or redundant generic thinking words beside it.
  const liveSub = (() => {
    if (!liveSubRaw || !streaming) return undefined
    const normSub = liveSubRaw.trim().toLowerCase()
    const normHead = headerLabel.trim().toLowerCase()
    if (normSub === normHead || normHead.startsWith(normSub)) return undefined
    if (isThinkingOnly) {
      const parts = liveSubRaw.split('·').map((part) => part.trim()).filter(Boolean)
      const extra = parts.filter(
        (part) => part.toLowerCase() !== 'reasoning' && part.toLowerCase() !== 'thinking'
      )
      return extra.length > 0 ? extra.join(' · ') : undefined
    }
    return liveSubRaw
  })()

  // Follow the live output inside the capped list while the user stays near bottom.
  const followRef = useRef(true)
  useEffect(() => {
    if (!streaming) {
      followRef.current = true
    }
  }, [streaming])
  useEffect(() => {
    if (!streaming || !open) {
      return
    }
    const list = listRef.current
    if (!list) {
      return
    }
    const apply = () => {
      if (followRef.current) {
        list.scrollTop = list.scrollHeight
      }
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(list)
    for (const child of Array.from(list.children)) {
      observer.observe(child)
    }
    return () => observer.disconnect()
  }, [streaming, open, model.items.length])

  useEffect(() => {
    if (!streaming || !activeId || !open) {
      return
    }
    const list = listRef.current
    const row = list?.querySelector<HTMLElement>(`[data-row-id="${activeId}"]`)
    if (!list || !row) {
      return
    }
    if (list.scrollHeight <= list.clientHeight) {
      return
    }
    const top = row.offsetTop
    const bottom = top + row.offsetHeight
    let next: number | null = null
    if (top < list.scrollTop) {
      next = Math.max(0, top - 4)
    } else if (bottom > list.scrollTop + list.clientHeight) {
      next = bottom - list.clientHeight + 4
    }
    if (next === null) {
      return
    }
    const reduce = document.body.classList.contains('motion-off')
    list.scrollTo({ top: next, behavior: reduce ? 'auto' : 'smooth' })
  }, [activeId, streaming, open])

  if (steps.length === 0) {
    return null
  }

  const isPassThrough = (step: Step) => step.type === 'image'
  const passThroughSteps = steps.filter(isPassThrough)

  const entries: Array<{ id: string; node: ReactNode; failed: boolean }> = []
  for (const item of model.items) {
    const step = item.event?.step
    let row: ReactNode = null
    switch (item.operation) {
      case 'thinking':
        row =
          thinkingEnabled && step?.type === 'thinking' && item.id === firstThinkingId ? (
            <ThinkingRow
              step={step}
              streaming={streaming}
              messageId={messageId}
              defaultOpenSettled={isThinkingOnly}
              bare={isThinkingOnly}
            />
          ) : null
        break
      case 'web.search':
        row = step?.type === 'search' ? (
          <SearchRow item={item} messageId={messageId} now={now} />
        ) : (
          <ToolRow item={item} now={now} />
        )
        break
      case 'research':
        row = step?.type === 'research' ? (
          <SearchRow item={item} messageId={messageId} now={now} />
        ) : (
          <ToolRow item={item} now={now} />
        )
        break
      case 'web.read':
        row = step && (step.type === 'open' || step.type === 'read_link' || step.type === 'find') ? (
          <PagesRow item={item} failedTip={t('toolOpenFailTooltip')} now={now} />
        ) : (
          <ToolRow item={item} now={now} />
        )
        break
      case 'image.generate':
        row = step?.type === 'image' ? null : <ToolRow item={item} now={now} />
        break
      default:
        row = item.children ? <GroupRow item={item} now={now} /> : <ToolRow item={item} now={now} />
    }
    if (row) {
      entries.push({ id: item.id, node: row, failed: item.status === 'failed' })
    }
  }
  const hiddenEntries = Math.max(0, entries.length - visibleCount)
  const shownEntries = hiddenEntries > 0 ? entries.slice(hiddenEntries) : entries
  const rows = shownEntries.map((entry, index) => (
    <li key={entry.id} className={styles.rowSlot} data-row-id={entry.id} role="listitem">
      <RowRail
        first={hiddenEntries === 0 && index === 0}
        last={index === shownEntries.length - 1}
        failed={entry.failed}
      />
      {entry.node}
    </li>
  ))

  return (
    <div
      className={clsx(styles.timeline, variant === 'compact' && styles.chat)}
      aria-label={t('actTimelineAria')}
      style={
        {
          '--tl-header-h': `${TOOL_GROUP_HEADER_HEIGHT}px`,
          '--tl-row-h': `${TOOL_TREE_ROW_HEIGHT}px`,
          '--tl-trunk-x': `${ACTIVITY_TRUNK_X}px`,
          '--tl-icon-left': `${ACTIVITY_ICON_LEFT}px`,
          '--tl-icon-size': `${ACTIVITY_ICON_SIZE}px`,
          '--tl-gutter-w': `${ACTIVITY_GUTTER_WIDTH}px`,
          '--tl-text-gap': `${ACTIVITY_TEXT_GAP}px`,
        } as React.CSSProperties
      }
    >
      <section className={styles.block}>
        <button
          type="button"
          className={clsx(styles.header, styles.headerButton)}
          onClick={toggleOpen}
          aria-expanded={open}
          aria-label={t('actDetailsAria')}
        >
          {/* v3.7.0 — وجه الـ AI (ThinkingOrb) يجلس كعقدة على جذع الخط الزمني
              (نقطة ACTIVITY_TRUNK_X نفسها) ويظهر متلاشياً عند اكتمال التفكير؛
              أثناء العمل تشغل الفتحة نفسها أداة الطور الحي فلا يقفز الرأس. */}
          <span
            className={clsx(
              styles.headerOrbSlot,
              open && variant === 'full' && shownEntries.length > 0 && styles.headerOrbConnected
            )}
            aria-hidden
          >
            {header.phase === 'working' ? (
              streaming ? (
                <LivePhaseLoader
                  phase={thinkingActive ? 'thinking' : 'responding'}
                  size={20}
                  className={styles.headerLoader}
                />
              ) : null
            ) : (
              <ThinkingOrb size={24} />
            )}
          </span>
          <span className={styles.headerChevSlot} aria-hidden>
            <ChevronDownIcon className={clsx(styles.headerChev, open && styles.headerChevOpen)} />
          </span>
          <span className={styles.headerTextWrap}>
            {header.phase === 'working' ? (
              <TextShimmer
                className={clsx(styles.headerLabel, styles.headerLive)}
                text={headerLabel}
                active
              />
            ) : (
              <span className={styles.headerLabel}>{headerLabel}</span>
            )}
          </span>
          <LiveSub text={liveSub} />
        </button>
        <div className={clsx(styles.collapse, open && styles.collapseOpen)} aria-hidden={!open}>
          <div className={styles.collapseInner}>
            <ol
              ref={listRef}
              className={styles.list}
              role="list"
              onScroll={(event) => {
                const el = event.currentTarget
                followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
              }}
            >
              {hiddenEntries > 0 ? (
                <li className={styles.showEarlierItem}>
                  <button
                    type="button"
                    className={styles.showEarlier}
                    onClick={() => setVisibleCount((count) => count + TIMELINE_PAGE_SIZE)}
                  >
                    {t('timelineShowEarlier', { count: String(hiddenEntries) })}
                  </button>
                </li>
              ) : null}
              {rows}
            </ol>
          </div>
        </div>
      </section>
      {passThroughSteps.map((step) => (
        <div key={step.key}>{renderPassThrough(step)}</div>
      ))}
    </div>
  )
})
