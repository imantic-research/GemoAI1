import { memo, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  BookOpenIcon,
  BrainIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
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
  Image as ImageIcon,
  ListChecksIcon,
  LockIcon,
  LifeBuoyIcon,
  Minimize2Icon,
  MonitorIcon,
  PuzzleIcon,
  SearchIcon,
  SearchXIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TerminalSquareIcon,
  UsersIcon,
  Wand2Icon,
} from '../../base/lucideMood.js'

import { useTranslate } from '../../../i18n/index.js'
import type { Step } from '../../../services/chat/view.js'
import type { ResearchProgressPart } from '../../../services/tools/types.js'

import { SquaresLoader } from '@/components/ui/squares-loader.js'
import { ThinkingDots } from '@/components/ui/ThinkingDots.js'
import { TextShimmer } from '@/components/ui/TextShimmer.js'
import { Reasoning, ReasoningTrigger, ReasoningContent } from './Reasoning.js'
import { StackTrace } from '@/components/ai-elements/stack-trace.js'
import { usePacedText } from '../../markdown/usePacedText.js'
import { CitationStack, faviconUrl, type CitationItem } from '../../search/Citations.js'
import { focusCitation } from '../../search/citationsState.js'
import { copyText } from '../../../utils/clipboard.js'
import { showToast } from '../../base/toastState.js'
import {
  commandOfStep,
  deriveActivityHeader,
  deriveActivityTimeline,
  executionStatusOf,
  exitCodeOf,
  formatActivityDuration,
  formatDurationMs,
  redactSecrets,
  thinkingSpanMs,
  type ActivityIcon,
  type ActivityItem,
  type ActivityTimeline as TimelineModel,
} from '../../../services/chat/activity.js'
import { executionOutputs } from '../../../services/chat/view.js'
import { DiffDetail } from './shared.js'

import styles from './ActivityTimeline.module.css'

/**
 * الجولة 15 — نظام النشاط الموحّد (استبدال كامل لـ GemoActivityTimeline):
 * لغة مرجعية واحدة من اللقطات — رأس مدة قابل للطي («Working for 1m 22s ⌄» /
 * «Worked for 24s ⌄»)، سكة عمودية رفيعة متصلة، صفوف مضغوطة بأيقونات Lucide
 * متسقة (15px / خط 1.8)، عنوان قصير مفهوم + اسم الملف عريض، سهم طيّ يتبع
 * العنوان، وحاوية Command/Output مستديرة بتبويبين حقيقيين. كل الحالات من
 * أحداث التنفيذ الفعلية — لا بيانات استعراضية ولا نجاح قبل نجاح حقيقي.
 */

type Translate = ReturnType<typeof useTranslate>

/* أيقونات العمليات — مكتبة واحدة (Lucide) بوزن ومقاس موحّدين عبر CSS */
const OP_ICONS: Record<ActivityIcon, ComponentType<{ className?: string }>> = {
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
  brain: BrainIcon,
  database: DatabaseIcon,
  compress: Minimize2Icon,
  sparkles: SparklesIcon,
  puzzle: PuzzleIcon,
}

const OpIcon = ({ icon, className }: { icon: ActivityIcon; className?: string }) => {
  const Component = OP_ICONS[icon] ?? PuzzleIcon
  return <Component className={className} />
}

/** interpolate('Created {file}', {file:'index.html'}) — بلا أي HTML */
const interpolate = (template: string, params?: Record<string, string>): string =>
  params ? template.replace(/\{(\w+)\}/g, (_, key) => params[key] ?? `{${key}}`) : template

const labelOf = (item: ActivityItem, t: Translate): string => {
  if (item.label.kind === 'text') {
    return item.label.text
  }
  return interpolate(t(item.label.key), item.label.params ?? item.params)
}

/** نبضة ثانية واحدة أثناء البث فقط — قاعدة زمنية واحدة للرأس (بلا إعادة رسم مستمرة) */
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

/* ---------------- حاوية Command / Output — التبويبان الحقيقيان ---------------- */

/** تلوين هيكلية الأمر بدرجة هادئة: الأمر ← لون العلامة، الرايات والتحويلات ← درجات رمادية/دافئة */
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
  /** المخرجات الحقيقية كما كتبها المحرك (stdout) */
  detail: string
  /** الخطأ الحقيقي (stderr) إن وُجد */
  errorText: string
  status: 'exited' | 'running' | 'failed' | 'cancelled'
  idPrefix: string
}) => {
  const t = useTranslate()
  // v0.8.0 — اسمان موحّدان للمخرجات (view.ts): output / errorOutput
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

/* ---------------- جسم التفاصيل العام (ملخص / diff / خطأ / معاينة ملف) ---------------- */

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

/* ---------------- صف الأداة العام — العنوان + اسم الملف عريض + السهم ---------------- */

/** يبرز اسم الملف داخل التسمية («Viewed fix2.png») كما في المرجع */
const RowTitle = ({ item, t }: { item: ActivityItem; t: Translate }) => {
  const label = labelOf(item, t)
  const resource = item.description ?? ''
  if (resource && label.includes(resource)) {
    const [before, after] = label.split(resource)
    return (
      <span className={styles.rowTitleText}>
        {before}
        <b className={styles.rowFile}>{resource}</b>
        {after}
      </span>
    )
  }
  return <span className={styles.rowTitleText}>{label}</span>
}

const ToolRow = ({ item, now }: { item: ActivityItem; now?: number }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const active = item.status === 'active'
  const failed = item.status === 'failed'
  const cancelled = item.status === 'cancelled'
  const event = item.event
  const command = commandOfStep(event?.step)
  const hasCommandOutput = Boolean(command)
  const expandable =
    Boolean(command) || (event !== undefined && (event.result !== undefined || event.error !== undefined || event.stage !== undefined))
  const statusText = failed
    ? t('actStatusFailed')
    : cancelled
      ? t('actStatusCancelled')
      : active && item.startedAt && now
        ? formatActivityDuration(item.startedAt, now)
        : undefined
  const detail = event?.result?.detail ?? ''
  const errorText = event?.error ?? ''
  const executionStatus = executionStatusOf(item.status)
  return (
    <li className={clsx(styles.row, active && styles.rowActive, failed && styles.rowFailed)} role="listitem">
      <div
        className={clsx(styles.rowMain, expandable && styles.rowClickable)}
        onClick={expandable ? () => setOpen((value) => !value) : undefined}
        onKeyDown={
          expandable
            ? (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setOpen((value) => !value)
                }
              }
            : undefined
        }
        role={expandable ? 'button' : undefined}
        tabIndex={expandable ? 0 : undefined}
        aria-expanded={expandable ? open : undefined}
        aria-label={expandable ? t('actDetailsAria') : undefined}
      >
        <OpIcon icon={item.icon} className={clsx(styles.opIcon, active && styles.opIconActive, failed && styles.opIconFailed)} />
        <RowTitle item={item} t={t} />
        {expandable ? (
          open ? (
            <ChevronDownIcon className={styles.chev} aria-hidden />
          ) : (
            <ChevronRightIcon className={styles.chev} aria-hidden />
          )
        ) : null}
        {statusText ? (
          <span className={clsx(styles.rowMeta, failed && styles.rowMetaFailed, cancelled && styles.rowMetaFailed)}>
            {statusText}
          </span>
        ) : null}
      </div>
      {open && expandable ? (
        hasCommandOutput ? (
          <CommandOutput
            command={command ?? ''}
            detail={detail}
            errorText={errorText}
            status={executionStatus}
            idPrefix={`exec-${item.id}`}
          />
        ) : (
          <DetailBody item={item} failed={failed} />
        )
      ) : null}
    </li>
  )
}

/** مجموعة عمليات الملفات المتتالية — تتوسع لأعضائها الحقيقيين */
const GroupRow = ({ item, now }: { item: ActivityItem; now?: number }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const children = item.children ?? []
  return (
    <li className={styles.row} role="listitem">
      <div
        className={clsx(styles.rowMain, styles.rowClickable)}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setOpen((value) => !value)
          }
        }}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-label={t('actDetailsAria')}
      >
        <OpIcon icon={item.icon} className={styles.opIcon} />
        <RowTitle item={item} t={t} />
        {open ? (
          <ChevronDownIcon className={styles.chev} aria-hidden />
        ) : (
          <ChevronRightIcon className={styles.chev} aria-hidden />
        )}
      </div>
      {open ? (
        <ol className={styles.group}>
          {children.map((child) => (
            <ToolRow key={child.id} item={child} now={now} />
          ))}
        </ol>
      ) : null}
    </li>
  )
}

/* ---------------- صف التفكير — Reasoning من الجذور (prompt-kit) ---------------- */

const ThinkingRow = ({
  step,
  streaming,
  reason,
  messageId,
  carryPhase = false,
}: {
  step: Extract<Step, { type: 'thinking' }>
  streaming: boolean
  reason?: string
  messageId: string
  carryPhase?: boolean
}) => {
  const t = useTranslate()
  const lastBlock = step.blocks.at(-1)
  const active = streaming && lastBlock?.startedAt !== undefined && lastBlock.endedAt === undefined
  const rawContent = step.blocks.map((block) => block.thinking).join('\n\n')
  // v2.2 — كشف OpenCode المُوقّت لمتن التفكير: الدفعات فورية والتراكم
  // الكبير يُكشف بشرائح مقيّدة — لا typewriter ولا ولادة كلمات.
  const paced = usePacedText(rawContent, active)
  const generatingPhase = carryPhase && !active && streaming
  const live = active || generatingPhase
  // v0.8.0 — «Thought for Xs» من المصدر الواحد (activity.ts): لا حساب محلي
  // مكرر، فالرقم هنا يطابق رقم رأس الجدول دائماً.
  const durationMs = thinkingSpanMs(step.blocks)
  const duration = durationMs !== undefined ? formatDurationMs(durationMs) : undefined
  // Vibe-style row: animated dot grid while live, check mark when settled.
  const triggerLabel = live ? (
    <TextShimmer text={t('messageThinking')} active />
  ) : duration ? (
    t('reasoningThoughtFor', { time: duration })
  ) : (
    t('messageThinking')
  )
  return (
    <li className={clsx(styles.row, styles.thinkingRow, live && styles.rowActive)} role="listitem">
      <span className={styles.rowLead} aria-hidden>
        {live ? <ThinkingDots size={15} /> : <CircleCheckIcon className={styles.leadIcon} />}
      </span>
      <div className={styles.thinkingBody}>
        {/* prompt-kit Reasoning: auto-opens while streaming, stays open after
            completion; content height animates through ResizeObserver. */}
        <Reasoning isStreaming={active}>
          <ReasoningTrigger>
            {triggerLabel}
            {reason && !live ? <span className={styles.rowReason}>{reason}</span> : null}
          </ReasoningTrigger>
          {/* v2.2 — no blur layer and no word birth: usePacedText is the only
              text motion inside the thinking box. */}
          <ReasoningContent
            markdown
            cacheKey={`${messageId}-${step.key}`}
            loading={active || paced.catching}
          >
            {paced.display}
          </ReasoningContent>
        </Reasoning>
      </div>
    </li>
  )
}

/** استعلام بحث دوّار أثناء العمل (سلوك حي محفوظ) */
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

/**
 * صف البحث السريع — v2.14 (تصميم beUI 2026 «Citations»):
 * استعلام حي أثناء العمل («Searching… <query>» دوّار)، وعند الاكتمال
 * «Found N sources» + رصة فافيكونات المصادر (CitationStack) — والنقرة
 * تفتح مجموعة Citations الخاصة بنفس الرسالة أسفل الرد (لا لوحة جانبية
 * بعد اليوم: المصادر صارت ملك الرد نفسه).
 */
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

/** Vibe-style search results card: query header, filter chips, source rows. */
const SearchResultsCard = ({ step }: { step: Extract<Step, { type: 'search' }> }) => {
  const t = useTranslate()
  const [filter, setFilter] = useState<SearchFilter>('all')
  const results = step.results
  const news = results.filter(isNewsSource)
  const web = results.filter((source) => !isNewsSource(source))
  const shown = filter === 'news' ? news : filter === 'web' ? web : results
  const query = step.queries[0] ?? ''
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
        <span className={styles.searchCardCount}>
          {t('searchResultsCount', { count: String(results.length) })}
        </span>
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

const SearchRow = ({ item, messageId }: { item: ActivityItem; messageId: string }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(true)
  const step = item.event?.step
  if (!step || step.type !== 'search') {
    return null
  }
  const wip = step.status === 'wip'
  const tick = useQueryTicker(wip && step.queries.length > 1)
  const count = step.results.length
  const clickable = !wip && count > 0
  const failed = step.status === 'failed'
  const label = labelOf(item, t)
  const openMessageCitations = () => focusCitation(messageId, null)
  const toggle = () => {
    if (clickable) {
      setOpen((value) => !value)
    }
  }
  return (
    <li className={clsx(styles.row, wip && styles.rowActive, failed && styles.rowFailed)} role="listitem">
      <div
        className={clsx(styles.rowMain, clickable && styles.rowClickable)}
        onClick={toggle}
        onKeyDown={
          clickable
            ? (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  toggle()
                }
              }
            : undefined
        }
        role={clickable ? 'button' : undefined}
        tabIndex={clickable ? 0 : undefined}
        aria-expanded={clickable ? open : undefined}
        aria-label={clickable ? t('searchResult') : undefined}
        onDoubleClick={clickable ? openMessageCitations : undefined}
      >
        {wip ? (
          <ThinkingDots size={15} className={styles.opIcon} />
        ) : (
          <OpIcon icon={item.icon} className={clsx(styles.opIcon, failed && styles.opIconFailed)} />
        )}
        <span className={styles.rowTitleText}>
          {wip ? (
            <span className={styles.searchLive}>
              <span className={styles.searchIntro}>{label}</span>
              {step.queries[tick % Math.max(1, step.queries.length)] ? (
                <span key={tick} className={styles.searchQuery}>
                  {step.queries[tick % Math.max(1, step.queries.length)]}
                </span>
              ) : null}
            </span>
          ) : (
            interpolate(label, { count: String(count) })
          )}
        </span>
        {clickable ? (
          <ChevronDownIcon className={clsx(styles.chev, open && styles.chevOpen)} aria-hidden />
        ) : null}
      </div>
      {clickable && open ? <SearchResultsCard step={step} /> : null}
    </li>
  )
}

/** رابط صفحة: فشل = رمادي + tooltip؛ نجاح = رابط حقيقي */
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

/** صف فتح/قراءة الصفحات/البحث داخلها: توسيع inline بلا صناديق */
const PagesRow = ({ item, failedTip }: { item: ActivityItem; failedTip?: string }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const step = item.event?.step
  if (!step || (step.type !== 'open' && step.type !== 'read_link' && step.type !== 'find')) {
    return null
  }
  const pages = step.type === 'open' ? step.pages : step.type === 'read_link' ? step.links : undefined
  const patterns = step.type === 'find' ? step.patterns : undefined
  const failed = item.status === 'failed'
  const count = pages?.length ?? patterns?.length ?? 0
  const label = failed
    ? t('actPagesFailed')
    : step.type === 'open'
      ? t(count === 1 ? 'toolOpenOneIntro' : 'toolOpensIntro', { count: String(count) })
      : step.type === 'read_link'
        ? item.status === 'active'
          ? t('readingLink')
          : t(count === 1 ? 'toolOpenOneIntro' : 'toolOpensIntro', { count: String(count) })
        : t('toolFindIntro')
  return (
    <li className={clsx(styles.row, failed && styles.rowFailed)} role="listitem">
      <div
        className={clsx(styles.rowMain, styles.rowClickable)}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setOpen((value) => !value)
          }
        }}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-label={t('actDetailsAria')}
      >
        <OpIcon icon={item.icon} className={clsx(styles.opIcon, failed && styles.opIconFailed)} />
        <span className={styles.rowTitleText}>{label}</span>
        {open ? (
          <ChevronDownIcon className={styles.chev} aria-hidden />
        ) : (
          <ChevronRightIcon className={styles.chev} aria-hidden />
        )}
      </div>
      {open ? (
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
      ) : null}
    </li>
  )
}

/**
 * صف البحث العميق — v2.14: سكة أطوار 2026 من الجذور (نمط Claude Deep Research):
 * رأس واحد «Deep Research» بحالة حية + رصة فافيكونات المصادر (النقرة تفتح
 * مجموعة Citations تبع نفس الرسالة)، وتحته سكة الأطوار الخمسة:
 * Planning → Searching (باستعلام دوّار حي) → Reading → Cross-verifying →
 * Writing — كل طور أيقونته وحالته (منجز ✓ / نشط ◆ دوّار / قادم خافت)،
 * وبطاقات النتائج (sources / corroborated / conflicts / gaps) تحته.
 */
const RESEARCH_PHASES = ['planning', 'searching', 'reading', 'analyzing', 'writing'] as const

const phaseStateOf = (phase: string, blockPhase: string): 'done' | 'active' | 'pending' => {
  if (blockPhase === 'done') {
    return 'done'
  }
  if (blockPhase === 'failed') {
    // A failed run settles everything it actually finished before the drop.
    const current = RESEARCH_PHASES.indexOf(phase as (typeof RESEARCH_PHASES)[number])
    const reached = RESEARCH_PHASES.indexOf(blockPhase as (typeof RESEARCH_PHASES)[number])
    return reached === -1 || current < reached ? 'pending' : 'done'
  }
  const current = RESEARCH_PHASES.indexOf(phase as (typeof RESEARCH_PHASES)[number])
  const reached = RESEARCH_PHASES.indexOf(blockPhase as (typeof RESEARCH_PHASES)[number])
  if (current < reached) {
    return 'done'
  }
  if (current === reached) {
    return 'active'
  }
  return 'pending'
}

const ResearchRow = ({
  item,
  streaming,
  messageId,
}: {
  item: ActivityItem
  streaming: boolean
  messageId: string
}) => {
  const t = useTranslate()
  const step = item.event?.step
  if (!step || step.type !== 'research') {
    return null
  }
  const block: ResearchProgressPart = step.block
  const active = streaming && block.phase !== 'done' && block.phase !== 'failed'
  const failed = block.phase === 'failed'
  const tick = useQueryTicker(active && block.phase === 'searching' && block.queries.length > 0)
  const sourceItems: CitationItem[] = (block.sourceMap ?? []).map((source, index) => ({
    id: source.url,
    index: index + 1,
    title: source.title,
    domain: source.site,
    url: source.url,
  }))
  const openMessageCitations = () => {
    if (sourceItems.length > 0) {
      focusCitation(messageId, null)
    }
  }
  const phaseMeta: Record<string, string | undefined> = {
    planning: block.queries.length > 0 ? t('researchQueriesCount', { count: String(block.queries.length) }) : undefined,
    searching:
      active && block.queries.length > 0
        ? block.queries[tick % block.queries.length]
        : block.searched > 0
          ? t('researchQueriesProgress', {
              done: String(block.searched),
              total: String(block.queries.length),
              sources: String(block.sources),
            })
          : undefined,
    reading: block.read > 0 ? t('researchReadCount', { count: String(block.read) }) : undefined,
    analyzing:
      block.verification && (block.verification.corroborated.length > 0 || block.verification.conflicts.length > 0)
        ? t('researchVerificationSummary', {
            corroborated: String(block.verification.corroborated.length),
            conflicts: String(block.verification.conflicts.length),
          })
        : undefined,
    writing: undefined,
  }
  const headerMeta = active
    ? `${block.searched}/${block.queries.length}`
    : `${block.sources}`
  return (
    <li className={clsx(styles.row, active && styles.rowActive, failed && styles.rowFailed)} role="listitem">
      <div
        className={clsx(styles.rowMain, sourceItems.length > 0 && styles.rowClickable)}
        onClick={sourceItems.length > 0 ? openMessageCitations : undefined}
        onKeyDown={
          sourceItems.length > 0
            ? (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  openMessageCitations()
                }
              }
            : undefined
        }
        role={sourceItems.length > 0 ? 'button' : undefined}
        tabIndex={sourceItems.length > 0 ? 0 : undefined}
        aria-label={t('researchCardTitle')}
      >
        <OpIcon icon="book" className={clsx(styles.opIcon, active && styles.opIconActive, failed && styles.opIconFailed)} />
        <span className={styles.rowTitleText}>{t('researchCardTitle')}</span>
        {failed ? <span className={styles.rowMetaFailed}>{t('researchStatusFailed')}</span> : null}
        {!failed ? <span className={styles.rowMeta}>{headerMeta}</span> : null}
        {sourceItems.length > 0 ? <CitationStack citations={sourceItems} /> : null}
        {sourceItems.length > 0 ? (
          <ChevronRightIcon className={styles.chev} aria-hidden />
        ) : null}
      </div>
      {/* سكة الأطوار الخمسة — تقدم حي دقيق بدل عنوان طور واحد يتغير */}
      <div className={styles.researchRail} aria-hidden={!active && !failed}>
        {RESEARCH_PHASES.map((phase) => {
          const state = phaseStateOf(phase, block.phase)
          return (
            <span
              key={phase}
              className={clsx(
                styles.researchPhase,
                state === 'active' && styles.researchPhaseActive,
                state === 'done' && styles.researchPhaseDone,
                failed && state === 'pending' && styles.researchPhaseMuted
              )}
            >
              <span className={styles.researchPhaseIcon}>
                {state === 'done' ? (
                  <CircleCheckIcon />
                ) : state === 'active' ? (
                  <SquaresLoader />
                ) : (
                  <span className={styles.researchPhaseDot} />
                )}
              </span>
              <span className={styles.researchPhaseLabel}>
                {t(
                  phase === 'planning'
                    ? 'researchPhasePlanning'
                    : phase === 'searching'
                      ? 'researchPhaseSearching'
                      : phase === 'reading'
                        ? 'researchPhaseReading'
                        : phase === 'analyzing'
                          ? 'researchPhaseVerifying'
                          : 'researchPhaseWriting'
                )}
              </span>
              {phaseMeta[phase] ? <span className={styles.researchPhaseMeta}>{phaseMeta[phase]}</span> : null}
            </span>
          )
        })}
      </div>
      {(block.verification || (block.sourceMap?.length ?? 0) > 0) && !failed ? (
        <div className={styles.researchChips}>
          <span className={styles.researchChip}>
            {t('researchSourcesChip', { count: String(block.sourceMap?.length ?? block.sources) })}
          </span>
          {(block.verification?.corroborated.length ?? 0) > 0 ? (
            <span className={clsx(styles.researchChip, styles.researchChipOk)}>
              {t('researchVerifiedChip', { count: String(block.verification?.corroborated.length ?? 0) })}
            </span>
          ) : null}
          {(block.verification?.conflicts.length ?? 0) > 0 ? (
            <span className={clsx(styles.researchChip, styles.researchChipWarn)}>
              {t('researchConflictsChip', { count: String(block.verification?.conflicts.length ?? 0) })}
            </span>
          ) : null}
          {(block.verification?.gaps.length ?? 0) > 0 ? (
            <span className={styles.researchChip}>
              {t('researchGapsChip', { count: String(block.verification?.gaps.length ?? 0) })}
            </span>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

/* ---------------- المكوّن الرئيسي — رأس واحد + سكة واحدة + صفوف موحّدة ---------------- */

export const ActivityTimeline = memo(function ActivityTimeline({
  steps,
  streaming,
  variant,
  liveTitle,
  thinkingEnabled = true,
  thinkingReason,
  messageId,
  outcome,
  renderPassThrough,
}: {
  steps: Step[]
  streaming: boolean
  /** نمط العرض: chat = بلا سكة؛ agent = السكة الكاملة المتصلة */
  variant: 'chat' | 'tools'
  /** عنوان الحالة عندما لا عملية ملموسة نشطة («Generating response…») */
  liveTitle?: string
  thinkingEnabled?: boolean
  thinkingReason?: string
  messageId: string
  /** نتيجة الرسالة الفعلية (خطأ/إيقاف مستخدم) — تصحو رأس «Failed/Cancelled» */
  outcome?: 'failed' | 'cancelled'
  renderPassThrough: (step: Step) => ReactNode
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(true)
  const now = useNowTick(streaming)
  const model: TimelineModel = useMemo(
    () => deriveActivityTimeline(steps, { streaming, variant }),
    [steps, streaming, variant]
  )
  const header = useMemo(
    () => deriveActivityHeader(steps, { streaming, outcome, now }),
    [steps, streaming, outcome, now]
  )

  if (steps.length === 0) {
    return null
  }

  const isPassThrough = (step: Step) => step.type === 'image'

  const passThroughSteps = steps.filter(isPassThrough)

  const headerTime = header.durationMs > 0 ? formatDurationMs(header.durationMs) : undefined
  const headerLabel = (() => {
    switch (header.phase) {
      case 'working':
        return liveTitle ?? (thinkingEnabled ? t('messageThinking') : t('messageResponding'))
      case 'worked':
        return t('actHeaderWorked', { time: headerTime ?? '' })
      case 'failed':
        return t('actStatusFailed')
      case 'cancelled':
        return t('actStatusCancelled')
      default:
        return t('actHeaderCompleted')
    }
  })()

  const rows = model.items.map((item) => {
    // Recovery rows stay visible in every state (active, done, failed).
    const step = item.event?.step
    switch (item.operation) {
      case 'thinking':
        return thinkingEnabled && step?.type === 'thinking' ? (
          <ThinkingRow
            key={item.id}
            step={step}
            streaming={streaming}
            reason={thinkingReason}
            messageId={messageId}
            carryPhase={item.id === model.items.filter((entry) => entry.operation === 'thinking').at(-1)?.id && streaming && !model.active}
          />
        ) : null
      case 'web.search':
        return step?.type === 'search' ? (
          <SearchRow key={item.id} item={item} messageId={messageId} />
        ) : (
          <ToolRow key={item.id} item={item} now={now} />
        )
      case 'web.read':
        return step && (step.type === 'open' || step.type === 'read_link' || step.type === 'find') ? (
          <PagesRow key={item.id} item={item} failedTip={t('toolOpenFailTooltip')} />
        ) : (
          <ToolRow key={item.id} item={item} now={now} />
        )
      case 'research':
        return <ResearchRow key={item.id} item={item} streaming={streaming} messageId={messageId} />
      case 'image.generate':
        return step?.type === 'image' ? null : (
          <ToolRow key={item.id} item={item} now={now} />
        )
      default:
        return item.children ? (
          <GroupRow key={item.id} item={item} now={now} />
        ) : (
          <ToolRow key={item.id} item={item} now={now} />
        )
    }
  }).filter((row) => row !== null)

  // Every activity row stays visible after completion; nothing is folded away.
  const visible = rows

  return (
    <div className={clsx(styles.timeline, variant === 'chat' && styles.chat)} aria-label={t('actTimelineAria')}>
      <section className={styles.block}>
        <button
          type="button"
          className={clsx(styles.header, styles.headerButton)}
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-label={t('actDetailsAria')}
        >
          {header.phase === 'working' && thinkingEnabled ? (
            <span className={styles.headerIcon} aria-hidden>
              <ThinkingDots />
            </span>
          ) : null}
          {/* v2.2 — الرأس الحي يبقى مركّباً عبر الانتقال: حين تنقلب active
              يستقر المسح بتلاشٍ 220ms (سلوك OpenCode) بدل تبديل عنيف. */}
          <TextShimmer
            className={clsx(styles.headerLabel, header.phase === 'working' && styles.headerLive)}
            text={headerLabel}
            active={header.phase === 'working'}
          />
          {header.phase === 'working' && thinkingReason ? (
            <span className={styles.headerReason}>{thinkingReason}</span>
          ) : null}
          <ChevronDownIcon className={clsx(styles.headerChev, open && styles.headerChevOpen)} aria-hidden />
        </button>
        {/* v0.7.9 — طيّ بأسلوب Notion: القائمة تبقى مركّبة، والارتفاع ينساب
            (grid 0fr→1fr) والصفوف تهبط 5px بتتابع خفيف عند كل فتح. */}
        <div className={clsx(styles.collapse, open && styles.collapseOpen)} aria-hidden={!open}>
          <div className={styles.collapseInner}>
            <ol className={styles.list} role="list">
              {visible}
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
