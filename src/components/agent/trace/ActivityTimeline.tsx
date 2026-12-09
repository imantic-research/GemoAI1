import { memo, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  BookOpenIcon,
  BrainIcon,
  CheckIcon,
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
  HourglassIcon,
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
} from 'lucide-react'

import { useTranslate } from '../../../i18n/index.js'
import type { Step } from '../../../services/chat/view.js'
import type { PlanStepPart, ResearchStepPart } from '../../../services/agent/types.js'
import { useEngineSettings } from '../../../services/agent/engineSettings.js'
import { cancelSubagentRun } from '../../../services/agent/subagentControl.js'

import { Diamond } from '@/components/ui/diamond.js'
import { SquaresLoader } from '@/components/ui/squares-loader.js'
import { ShineText } from '@/components/ui/ShineText.js'
import { StackTrace } from '@/components/ai-elements/stack-trace.js'
import { Markdown } from '../../markdown/Markdown.js'
import { useSmoothStream } from '../../messages/useSmoothStream.js'
import { toggleSearchPanel, useSearchPanel } from '../../search/searchPanelState.js'
import { SiteThumbnails } from '../../search/SiteLogo.js'
import { copyText } from '../../../utils/clipboard.js'
import { showToast } from '../../base/toastState.js'
import { resolveApproval, useNotifications } from '../../../services/notifications/store.js'
import {
  commandOfStep,
  deriveActivityHeader,
  deriveActivityTimeline,
  executionStatusOf,
  exitCodeOf,
  formatActivityDuration,
  formatDurationMs,
  redactSecrets,
  type ActivityIcon,
  type ActivityItem,
  type ActivityTimeline as TimelineModel,
} from '../../../services/chat/activity.js'
import { DiffDetail, toReasonSafe, toolDisplayLabel, useReasonLabel } from './shared.js'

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
  thinking: HourglassIcon,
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

/** checkmark مرسوم: مسار SVG يُرسم مرة واحدة عند الإنجاز — لا حركة مستمرة */
const CheckDraw = () => (
  <svg viewBox="0 0 16 16" className={styles.checkDraw} aria-hidden>
    <path
      d="M3.4 8.6l3 3 6.2-7.2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      pathLength={1}
    />
  </svg>
)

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
  const hasOutput = Boolean(detail || errorText)
  const [tab, setTab] = useState<'command' | 'output'>(hasOutput && !command ? 'output' : 'command')
  const exitCode = exitCodeOf(detail, status === 'running' ? 'active' : status === 'failed' ? 'failed' : 'completed')
  const stdout = redactSecrets(detail)
  const stderr = redactSecrets(errorText)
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
          {stdout ? (
            <>
              <div className={styles.execOutKey}>{t('timelineOutputStdout')}</div>
              <pre className={styles.execStd}>{stdout}</pre>
            </>
          ) : null}
          {stderr ? (
            <>
              <div className={styles.execOutKey}>{t('timelineOutputStderr')}</div>
              <pre className={clsx(styles.execStd, styles.execStdErr)}>{stderr}</pre>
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

/* ---------------- صف التفكير — ملخص التقدّم الآمن (بثّ سلس) ---------------- */

const ThinkingRow = ({
  step,
  streaming,
  reason,
  messageId,
  now,
  carryPhase = false,
}: {
  step: Extract<Step, { type: 'thinking' }>
  streaming: boolean
  reason?: string
  messageId: string
  now: number
  carryPhase?: boolean
}) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  // الجولة 16 — «عرض المزيد / عرض أقل»: عند فتح صف التفكير يظهر المعاينة داخل
  // سقف ثابت (340px) بتدرّج شفاف، وزر صريح يوسّع النص كاملاً ثم يعيده —
  // لا قص صامت: كل المحتوى متاح دائماً بضغطة واحدة.
  const [showAll, setShowAll] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  const lastBlock = step.blocks.at(-1)
  const active = streaming && lastBlock?.startedAt !== undefined && lastBlock.endedAt === undefined
  const rawContent = step.blocks.map((block) => block.thinking).join('\n\n')
  const smooth = useSmoothStream(rawContent, active)
  useEffect(() => {
    if (!open) {
      setTall(false)
      return
    }
    const element = bodyRef.current
    if (!element) {
      return
    }
    setTall(element.scrollHeight > THINKING_PREVIEW_MAX + 24)
  }, [open, smooth.display])
  const generatingPhase = carryPhase && !active && streaming
  const phaseLabel = generatingPhase ? t('actGeneratingResponse') : t('messageThinking')
  const phaseKey = generatingPhase ? 'generating' : 'thinking'
  return (
    <li className={clsx(styles.row, active && styles.rowActive)} role="listitem">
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
        <OpIcon
          icon="thinking"
          className={clsx(styles.opIcon, active && styles.opIconActive, generatingPhase && styles.opIconPhase)}
        />
        <span className={styles.rowTitleText}>
          <span key={phaseKey} className={clsx(styles.phaseSwap)}>
            {phaseLabel}
          </span>
        </span>
        {reason && !generatingPhase ? <span className={styles.rowReason}>{reason}</span> : null}
        {open ? (
          <ChevronDownIcon className={styles.chev} aria-hidden />
        ) : (
          <ChevronRightIcon className={styles.chev} aria-hidden />
        )}
        {generatingPhase && lastBlock?.endedAt !== undefined && now > lastBlock.endedAt ? (
          <span className={styles.rowMeta}>{formatActivityDuration(lastBlock.endedAt, now)}</span>
        ) : null}
      </div>
      <div className={clsx(styles.collapse, open && styles.collapseOpen)} aria-hidden={!open}>
        <div className={styles.collapseClip}>
          <div
            ref={bodyRef}
            className={clsx(styles.thinkingBody, tall && !showAll && styles.thinkingPreview)}
          >
            <Markdown
              className={clsx(active || smooth.catching ? 'ds-streaming-tail' : undefined)}
              content={smooth.display}
              loading={active || smooth.catching}
              cacheKey={`${messageId}-${step.key}`}
              disableLink
            />
          </div>
          {tall ? (
            <div className={styles.thinkingMoreRow}>
              <button
                type="button"
                className={styles.thinkingMore}
                onClick={() => setShowAll((value) => !value)}
              >
                {showAll ? t('thinkingShowLess') : t('thinkingShowMore')}
                {showAll ? (
                  <ChevronDownIcon className={styles.thinkingMoreChev} aria-hidden />
                ) : (
                  <ChevronRightIcon className={styles.thinkingMoreChev} aria-hidden />
                )}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </li>
  )
}

/** سطر الشرح (نص النموذج بين الأدوات): بثّ سلس بلا علامات */
const NarrationRow = ({
  step,
  streaming,
  messageId,
}: {
  step: Extract<Step, { type: 'text' }>
  streaming: boolean
  messageId: string
}) => {
  const smooth = useSmoothStream(step.markdown, streaming)
  return (
    <li className={styles.row} role="listitem">
      <div className={styles.rowMain}>
        <OpIcon icon="sparkles" className={clsx(styles.opIcon, streaming && styles.opIconActive)} />
      </div>
      {/* الجولة 16 — غلاف بمحاذاة عمود العنوان: مسافة رأسية منتظمة، عرض دنيا 0
          حتى لا يوسّع أي جدول/كود الصف، والقصّ يبقى مستحيلاً مع الالتفاف */}
      <div className={styles.narrationBody}>
        <Markdown
          className={streaming || smooth.catching ? 'ds-streaming-tail' : undefined}
          content={smooth.display}
          loading={streaming || smooth.catching}
          cacheKey={`${messageId}-${step.key}`}
          disableLink
        />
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

/** صف البحث: استعلام حي ← «Found N sources» + النقرة تفتح لوحة النتائج */
const SearchRow = ({ item, messageId }: { item: ActivityItem; messageId: string }) => {
  const t = useTranslate()
  const step = item.event?.step
  if (!step || step.type !== 'search') {
    return null
  }
  const entry = useSearchPanel((state) => state.entry)
  const wip = step.status === 'wip'
  const tick = useQueryTicker(wip && step.queries.length > 1)
  const count = step.results.length
  const clickable = !wip && count > 0
  const panelEntry = `${messageId}-search-${step.key}`
  const failed = step.status === 'failed'
  const label = labelOf(item, t)
  return (
    <li className={clsx(styles.row, wip && styles.rowActive, failed && styles.rowFailed)} role="listitem">
      <div
        className={clsx(styles.rowMain, clickable && styles.rowClickable, entry === panelEntry && styles.rowActive)}
        onClick={clickable ? () => toggleSearchPanel(panelEntry, step.results) : undefined}
        onKeyDown={
          clickable
            ? (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  toggleSearchPanel(panelEntry, step.results)
                }
              }
            : undefined
        }
        role={clickable ? 'button' : undefined}
        tabIndex={clickable ? 0 : undefined}
        aria-label={clickable ? t('searchResult') : undefined}
      >
        <OpIcon icon={item.icon} className={clsx(styles.opIcon, wip && styles.opIconActive, failed && styles.opIconFailed)} />
        <span className={styles.rowTitleText}>
          {wip ? (
            <span className={styles.searchLive}>
              <span className={styles.searchIntro}>{label}</span>
              {step.queries[tick % Math.max(1, step.queries.length)] ? (
                <span key={tick} className={styles.searchQuery}>
                  {step.queries[tick % step.queries.length]}
                </span>
              ) : null}
            </span>
          ) : (
            interpolate(label, { count: String(count) })
          )}
        </span>
        {clickable ? <SiteThumbnails sources={step.results} /> : null}
        {clickable ? (
          <ChevronRightIcon className={styles.chev} aria-hidden />
        ) : null}
      </div>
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
        ? t('readingLink')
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

const ResearchRow = ({
  item,
  streaming,
  sessionId,
}: {
  item: ActivityItem
  streaming: boolean
  sessionId?: string
}) => {
  const t = useTranslate()
  const step = item.event?.step
  if (!step || step.type !== 'research') {
    return null
  }
  const block: ResearchStepPart = step.block
  const active = streaming && block.phase !== 'done' && block.phase !== 'failed'
  const failed = block.phase === 'failed'
  const phaseLabel = (() => {
    switch (block.phase) {
      case 'planning':
        return t('researchPhasePlanning')
      case 'searching':
        return t('researchPhaseSearching')
      case 'reading':
        return t('researchPhaseReading')
      case 'analyzing':
        return t('researchPhaseVerifying')
      case 'writing':
        return t('researchPhaseWriting')
      default:
        return failed ? t('researchStatusFailed') : t('researchPhaseDone')
    }
  })()
  const title = `${t('researchCardTitle')} — ${phaseLabel}`
  const researchSources = (block.sourceMap ?? []).map((source, index) => ({
    url: source.url,
    title: source.title,
    siteName: source.site,
    publishedAt: null,
    snippet: null,
    siteIcon: null,
    index: index + 1,
  }))
  const openSourcesPanel = () => {
    if (sessionId && researchSources.length > 0) {
      toggleSearchPanel(`research:${block.id}`, researchSources)
    }
  }
  return (
    <li className={clsx(styles.row, active && styles.rowActive, failed && styles.rowFailed)} role="listitem">
      <div
        className={clsx(styles.rowMain, styles.rowClickable)}
        onClick={openSourcesPanel}
        role="button"
        tabIndex={0}
        aria-label={t('searchResult')}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openSourcesPanel()
          }
        }}
      >
        <OpIcon icon="book" className={clsx(styles.opIcon, active && styles.opIconActive, failed && styles.opIconFailed)} />
        <span className={styles.rowTitleText}>{title}</span>
        <span className={styles.rowMeta}>
          {active ? `${block.searched}/${block.queries.length}` : `${block.sources}`}
        </span>
        <ChevronRightIcon className={styles.chev} aria-hidden />
      </div>
      {block.verification || (block.sourceMap?.length ?? 0) > 0 ? (
        <div className={styles.researchChips}>
          <span className={styles.researchChip}>
            {t('researchSourcesChip', { count: block.sourceMap?.length ?? block.sources })}
          </span>
          {(block.verification?.corroborated.length ?? 0) > 0 ? (
            <span className={clsx(styles.researchChip, styles.researchChipOk)}>
              {t('researchVerifiedChip', { count: block.verification?.corroborated.length ?? 0 })}
            </span>
          ) : null}
          {(block.verification?.conflicts.length ?? 0) > 0 ? (
            <span className={clsx(styles.researchChip, styles.researchChipWarn)}>
              {t('researchConflictsChip', { count: block.verification?.conflicts.length ?? 0 })}
            </span>
          ) : null}
          {(block.verification?.gaps.length ?? 0) > 0 ? (
            <span className={styles.researchChip}>
              {t('researchGapsChip', { count: block.verification?.gaps.length ?? 0 })}
            </span>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

/** سطر الخطة: تقدّم حقيقي (done/total) — الخطوات بالنقر (المسوّدة بطاقة موافقة خارجية) */
const PlanRow = ({ item, streaming }: { item: ActivityItem; streaming: boolean }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const step = item.event?.step
  if (!step || step.type !== 'plan' || step.block.state === 'draft') {
    return null
  }
  const block: PlanStepPart = step.block
  const active = streaming && (block.state === 'running' || block.state === 'approved')
  const done = block.items.filter((planItem) => planItem.status === 'done' || planItem.status === 'failed').length
  const title = `${t('workStepsPlanningTitle')} — ${done}/${block.items.length}`
  return (
    <li className={clsx(styles.row, active && styles.rowActive)} role="listitem">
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
        <OpIcon icon="plan" className={clsx(styles.opIcon, active && styles.opIconActive)} />
        <span className={styles.rowTitleText}>{title}</span>
        {open ? (
          <ChevronDownIcon className={styles.chev} aria-hidden />
        ) : (
          <ChevronRightIcon className={styles.chev} aria-hidden />
        )}
      </div>
      {open ? (
        <div className={styles.detail}>
          {block.items.map((planItem, index) => (
            <div key={index} className={styles.planItem}>
              <span className={styles.planItemBadge}>
                {planItem.status === 'active' ? (
                  <Diamond size={12} />
                ) : planItem.status === 'failed' ? (
                  <CircleXIcon className={styles.chipFailIcon} />
                ) : planItem.status === 'done' ? (
                  <CheckIcon className={styles.planItemDone} aria-hidden />
                ) : null}
              </span>
              <span className={styles.pageLinkText}>{planItem.text}</span>
            </div>
          ))}
        </div>
      ) : null}
    </li>
  )
}

const SubagentRow = ({
  item,
  streaming,
  now,
}: {
  item: ActivityItem
  streaming: boolean
  now?: number
}) => {
  const t = useTranslate()
  const reasonLabel = useReasonLabel()
  const [open, setOpen] = useState(false)
  const block = item.event?.step?.type === 'agent_tool' ? item.event.step.block : null
  if (!block) {
    return <ToolRow item={item} now={now} />
  }
  const running = block.status === 'running' && streaming
  const failed = block.status !== 'running' && block.status !== 'done'
  const hasResult = !running && block.result && (block.result.summary || block.result.detail || block.result.file)
  const label = labelOf(item, t)
  return (
    <li className={clsx(styles.row, running && styles.rowActive, failed && styles.rowFailed)} role="listitem">
      <div
        className={clsx(styles.rowMain, hasResult && styles.rowClickable)}
        onClick={hasResult ? () => setOpen((value) => !value) : undefined}
        onKeyDown={
          hasResult
            ? (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setOpen((value) => !value)
                }
              }
            : undefined
        }
        role={hasResult ? 'button' : undefined}
        tabIndex={hasResult ? 0 : undefined}
        aria-expanded={hasResult ? open : undefined}
        aria-label={t('actDetailsAria')}
      >
        <OpIcon icon="users" className={clsx(styles.opIcon, running && styles.opIconActive, failed && styles.opIconFailed)} />
        <span className={styles.rowTitleText}>{label}</span>
        {block.label ? (
          <span className={styles.rowReason} title={block.label}>
            {block.label}
          </span>
        ) : null}
        {hasResult ? (
          open ? (
            <ChevronDownIcon className={styles.chev} aria-hidden />
          ) : (
            <ChevronRightIcon className={styles.chev} aria-hidden />
          )
        ) : null}
        {running ? null : failed ? (
          <span className={clsx(styles.rowMeta, styles.rowMetaFailed)}>{reasonLabel(toReasonSafe(block.status))}</span>
        ) : null}
      </div>
      {/* الوكيل الفرعي الحي: خطواته تُبثّ مباشرة تحت السطر */}
      {running && block.subSteps && block.subSteps.length > 0 ? (
        <div className={styles.subSteps} role="list">
          {block.subSteps.map((sub, index) => (
            <div key={`${index}-${sub.tool}`} className={styles.subStep}>
              <span className={styles.subStepBadge}>
                {sub.status === 'running' ? (
                  <Diamond size={12} />
                ) : sub.status === 'failed' ? (
                  <CircleXIcon className={styles.chipFailIcon} />
                ) : (
                  <CheckDraw />
                )}
              </span>
              <span className={styles.pageLinkText} title={sub.label}>
                {sub.label || toolDisplayLabel(sub.tool, t)}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {running ? (
        <button type="button" className={styles.cancelSubagent} onClick={() => cancelSubagentRun(block.id)}>
          <span className={styles.squareGlyph} aria-hidden />
          {t('subagentCancel')}
        </button>
      ) : null}
      {hasResult && open ? <DetailBody item={item} failed={failed} /> : null}
    </li>
  )
}

/** موافقة الأذونات داخل الخط الزمني (سلوك محفوظ كما هو) */
const InlineApproval = ({ sessionId }: { sessionId?: string }) => {
  const t = useTranslate()
  const pending = useNotifications((state) => {
    if (!sessionId) {
      return null
    }
    const items = state.items
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index]
      if (item.type === 'approval' && item.approval && item.approvalContext?.sessionId === sessionId) {
        return item
      }
    }
    return null
  })
  if (!pending?.approval) {
    return null
  }
  const detail = pending.approvalContext?.detail
  return (
    <div className={styles.inlineApproval} role="alert">
      <LockIcon className={styles.inlineApprovalIcon} aria-hidden />
      <div className={styles.inlineApprovalBody}>
        <span className={styles.inlineApprovalTitle}>{t('actApproval')}</span>
        {detail ? <span className={styles.inlineApprovalDetail}>{detail}</span> : null}
      </div>
      <div className={styles.inlineApprovalActions}>
        <button
          type="button"
          className={clsx(styles.inlineApprovalButton, styles.inlineApprovalApprove)}
          onClick={() => resolveApproval(pending.id, true)}
        >
          {t('notificationApprove')}
        </button>
        <button
          type="button"
          className={styles.inlineApprovalButton}
          onClick={() => resolveApproval(pending.id, false)}
        >
          {t('notificationDeny')}
        </button>
      </div>
    </div>
  )
}

/** وسطة الطي: «Show N earlier steps» */
const FoldRow = ({ count, onShow }: { count: number; onShow: () => void }) => {
  const t = useTranslate()
  return (
    <li className={styles.foldItem} role="listitem">
      <button type="button" className={styles.foldRow} onClick={onShow}>
        {t('showEarlierSteps', { count: String(count) })}
      </button>
    </li>
  )
}

/** عدّادات وضع «كلام فقط»: من الخطوات الحقيقية فقط — لا سطر بلا عدّاد */
const speechCountersOf = (steps: Step[]) => {
  const counters = { searched: 0, read: 0, toolSteps: 0, deliverables: 0 }
  for (const step of steps) {
    if (step.type === 'search') {
      counters.searched += step.results.length
    } else if (step.type === 'read_link') {
      counters.read += step.links.length
    } else if (step.type === 'open') {
      counters.read += step.pages.length
    } else if (step.type === 'agent_tool') {
      counters.toolSteps += 1
    } else if (step.type === 'execution') {
      counters.toolSteps += step.items.reduce((sum, item) => sum + item.tools.length, 0)
    } else if (step.type === 'image' && step.block.image.url) {
      counters.deliverables += 1
    }
  }
  return counters
}

/* ---------------- المكوّن الرئيسي — رأس واحد + سكة واحدة + صفوف موحّدة ---------------- */

/** سقف معاينة نص التفكير عند الفتح — فوقه يظهر «عرض المزيد» (بلا قص صامت) */
const THINKING_PREVIEW_MAX = 340

/** صفوف النشاط الظاهرة بعد الانتهاء قبل الطي (الأحدث تبقى، الأقدم تحت الوسطة) */
const DONE_VISIBLE_ROWS = 8

export const ActivityTimeline = memo(function ActivityTimeline({
  steps,
  streaming,
  variant,
  liveTitle,
  thinkingReason,
  messageId,
  sessionId,
  outcome,
  renderPassThrough,
}: {
  steps: Step[]
  streaming: boolean
  /** نمط العرض: chat = بلا سكة؛ agent = السكة الكاملة المتصلة */
  variant: 'chat' | 'agent'
  /** عنوان الحالة عندما لا عملية ملموسة نشطة («Generating response…») */
  liveTitle?: string
  thinkingReason?: string
  messageId: string
  sessionId?: string
  /** نتيجة الرسالة الفعلية (خطأ/إيقاف مستخدم) — تصحو رأس «Failed/Cancelled» */
  outcome?: 'failed' | 'cancelled'
  renderPassThrough: (step: Step) => ReactNode
}) {
  const t = useTranslate()
  const speechMode = useEngineSettings((state) => state.traceDisplay) === 'speech'
  const [showAll, setShowAll] = useState(false)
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

  const isPassThrough = (step: Step) =>
    step.type === 'plugin_auth' ||
    (step.type === 'plan' && step.block.state === 'draft') ||
    step.type === 'image'

  const passThroughSteps = steps.filter(isPassThrough)

  if (speechMode) {
    const counters = speechCountersOf(steps)
    const lines: string[] = []
    if (counters.searched > 0) lines.push(t('traceSpeechSearched', { count: String(counters.searched) }))
    if (counters.read > 0) lines.push(t('traceSpeechReadLinks', { count: String(counters.read) }))
    if (counters.toolSteps > 0) lines.push(t('traceSpeechToolSteps', { count: String(counters.toolSteps) }))
    if (counters.deliverables > 0) lines.push(t('traceSpeechFiles', { count: String(counters.deliverables) }))
    return (
      <div className={styles.speech}>
        {streaming && liveTitle ? (
          <div className={styles.header}>
            <span className={styles.headerIcon}>
              <SquaresLoader />
            </span>
            <ShineText className={styles.shine}>{liveTitle}</ShineText>
          </div>
        ) : null}
        {lines.map((line) => (
          <div key={line} className={styles.speechLine}>
            {line}
          </div>
        ))}
        {passThroughSteps.map((step) => (
          <div key={step.key}>{renderPassThrough(step)}</div>
        ))}
      </div>
    )
  }

  const headerTime = header.durationMs > 0 ? formatDurationMs(header.durationMs) : undefined
  const headerLabel = (() => {
    switch (header.phase) {
      case 'working':
        return headerTime ? t('actHeaderWorking', { time: headerTime }) : liveTitle ?? t('actHeaderWorking', { time: '0s' })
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
    if (item.operation === 'recovery' && item.status !== 'active') {
      return null
    }
    const step = item.event?.step
    switch (item.operation) {
      case 'thinking':
        return step?.type === 'thinking' ? (
          <ThinkingRow
            key={item.id}
            step={step}
            streaming={streaming}
            reason={thinkingReason}
            messageId={messageId}
            now={now}
            carryPhase={item.id === model.items.filter((entry) => entry.operation === 'thinking').at(-1)?.id && streaming && !model.active}
          />
        ) : null
      case 'narration':
        return step?.type === 'text' ? (
          <NarrationRow key={item.id} step={step} streaming={streaming} messageId={messageId} />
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
        return <ResearchRow key={item.id} item={item} streaming={streaming} sessionId={sessionId} />
      case 'plan':
        return <PlanRow key={item.id} item={item} streaming={streaming} />
      case 'subagent.delegate':
        return <SubagentRow key={item.id} item={item} streaming={streaming} now={now} />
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

  const foldedCount = rows.length - DONE_VISIBLE_ROWS
  const visible =
    streaming || foldedCount <= 0 || showAll
      ? rows
      : [rows[0], <FoldRow key="fold" count={foldedCount} onShow={() => setShowAll(true)} />, ...rows.slice(foldedCount + 1)].filter(
          (row) => row !== null
        )

  return (
    <div className={clsx(styles.timeline, variant === 'chat' && styles.chat)} aria-label={t('actTimelineAria')}>
      <InlineApproval sessionId={sessionId} />
      <section className={styles.block}>
        <button
          type="button"
          className={clsx(styles.header, styles.headerButton)}
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-label={t('actDetailsAria')}
        >
          {header.phase === 'working' ? (
            <span className={styles.headerIcon} aria-hidden>
              <SquaresLoader />
            </span>
          ) : null}
          {header.phase === 'working' ? (
            <ShineText className={clsx(styles.headerLabel, styles.headerLive)}>{headerLabel}</ShineText>
          ) : (
            <span className={styles.headerLabel}>{headerLabel}</span>
          )}
          <ChevronDownIcon className={clsx(styles.headerChev, open && styles.headerChevOpen)} aria-hidden />
        </button>
        {open ? (
          <ol className={clsx(styles.list)} role="list">
            {visible}
          </ol>
        ) : null}
      </section>
      {passThroughSteps.map((step) => (
        <div key={step.key}>{renderPassThrough(step)}</div>
      ))}
    </div>
  )
})
