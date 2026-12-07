"use client"

/**
 * GemoActivityTimeline — v1.21.0 (user spec Parts 1–12, full redesign).
 *
 * مكون النشاط الموحّد لجيمو: يجمع نظافة العرض الحواري، ووضوح خطوات التنفيذ
 * القابلة للقراءة، وفهم Cursor لعمليات الملفات — بهوية جيمو الخاصة
 * (Diamond / SquaresLoader / ShineText). لا بطاقات ملوّنة لكل إجراء، ولا لوحة
 * مطوّرين: الخط الزمني جزء طبيعي من الإجابة.
 *
 *  - مصدر الحقيقة الوحيد: deriveActivityTimeline (services/chat/activity.ts) —
 *    أحداث حقيقية فقط، بمعرّفات مستقرة، بلا خطوات مُصنّعة (Part 3/5/9)؛
 *  - رأس النشاط: أيقونة حيّة + العملية الحالية + الزمن المنقضي + عدّاد
 *    المكتمل — يتحدّث في مكانه ولا يتكرّر (Part 3/8)؛
 *  - حالات موحّدة بأيقونات ملموسة (FileCode/FileImage/FileText/FolderPlus/
 *    Terminal/Flask/Globe/Book/Shield…)، checkmark مرسوم عند الإنجاز، ومؤشر
 *    تدفّق على السكة للصف النشط (Part 4)؛
 *  - الملفات مواطن من الدرجة الأولى: «Creating index.html» ← «Created
 *    index.html»، وتجميع «Updated 5 files» بتفاصيل قابلة للفتح (Part 6/7)؛
 *  - ملخص إنجاز من عدّادات حقيقية فقط + طي صادق بعد الانتهاء (Part 7)؛
 *  - Chat = أسطر أنيقة مدمجة بلا سكة؛ Agent = الخط الكامل المتصل (Part 1)؛
 *  - وضع «كلام فقط» (traceDisplay=speech) يبقى بعدّاداته الحقيقية؛
 *  - الوصولية: role=list/listitem، aria-live على الرأس، prefers-reduced-motion
 *    يوقف كل الحركة (Part 12)؛
 *  - الجوال: تسمية تُقتط بأمان، تفاصيل بسقف ارتفاع وتمرير، لا فائض أفقي (Part 11).
 */
import { memo, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../../i18n/index.js'
import type { Step } from '../../../services/chat/view.js'
import type { PlanStepPart, ResearchStepPart } from '../../../services/agent/types.js'
import { useEngineSettings } from '../../../services/agent/engineSettings.js'
import { cancelSubagentRun } from '../../../services/agent/subagentControl.js'
import {
  BookOpenIcon,
  BrainIcon,
  CircleXIcon,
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
  MinusIcon,
  Minimize2Icon,
  PuzzleIcon,
  SearchIcon,
  SearchXIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TerminalSquareIcon,
  UsersIcon,
  Wand2Icon,
} from 'lucide-react'

import { Diamond } from '@/components/ui/diamond.js'
import { SquaresLoader } from '@/components/ui/squares-loader.js'
// v1.48.4（用户命令 «تراه سيئه ما تشتغل و زيل كوده من نضام رجع قدليم تصميم و لكن حسن
// اكثر»）：MetalForge LED 胶囊已整个从系统移除（组件与样式文件一并删除）——生成指示器
// 回到 Gemo 本体设计：SquaresLoader 九宫格 + ShineText 流光标题；保留的增强是
// Gemo 式的：入场淡入上浮 + 暗色主题下流光带一点 Accent 色温（见 module.css .header/.shine）。
import { ShineText } from '@/components/ui/ShineText.js'
import { StackTrace } from '@/components/ai-elements/stack-trace.js'
import { Markdown } from '../../markdown/Markdown.js'
import { useSmoothStream } from '../../messages/useSmoothStream.js'
import { toggleSearchPanel, useSearchPanel } from '../../search/searchPanelState.js'
// v1.48.7：研究行点击打开唯一的 Qwen 风格搜索结果面板 —— 旧 ResearchPanel 已退役
import { SiteThumbnails } from '../../search/SiteLogo.js'
import { copyText } from '../../../utils/clipboard.js'
import { showToast } from '../../base/toastState.js'
import { resolveApproval, useNotifications } from '../../../services/notifications/store.js'
import {
  deriveActivityTimeline,
  formatActivityDuration,
  type ActivityIcon,
  type ActivityItem,
  type ActivityStatus,
  type ActivityTimeline as TimelineModel,
} from '../../../services/chat/activity.js'
import { DiffDetail, toReasonSafe, toolDisplayLabel, useReasonLabel } from './shared.js'

import styles from './GemoActivityTimeline.module.css'

/** صفوف النشاط الظاهرة بعد الانتهاء قبل الطي (الأحدث تبقى، الأقدم تحت الوسطة) */
const DONE_VISIBLE_ROWS = 8

type Translate = ReturnType<typeof useTranslate>

// ---------- أيقونات العمليات (Part 4: أيقونة ملموسة لكل عملية) ----------

const OP_ICONS: Record<ActivityIcon, ComponentType<{ className?: string }>> = {
  thinking: SparklesIcon,
  plan: ListChecksIcon,
  search: SearchIcon,
  'search-x': SearchXIcon,
  globe: GlobeIcon,
  book: BookOpenIcon,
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

/** أيقونة العملية الملموسة (Part 4): FileCode/FileImage/Terminal/Search… */
const OpIcon = ({ icon, className }: { icon: ActivityIcon; className?: string }) => {
  const Component = OP_ICONS[icon] ?? PuzzleIcon
  return <Component className={className} />
}

// ---------- أدوات عرض صغيرة ----------

/** interpolate('Created {file}', {file:'index.html'}) — بلا أي HTML */
const interpolate = (template: string, params?: Record<string, string>): string =>
  params ? template.replace(/\{(\w+)\}/g, (_, key) => params[key] ?? `{${key}}`) : template

const labelOf = (item: ActivityItem, t: Translate): string => {
  if (item.label.kind === 'text') {
    return item.label.text
  }
  return interpolate(t(item.label.key), item.label.params ?? item.params)
}

const formatSeconds = (seconds: number): string =>
  seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`

/** نبضة ثانية واحدة أثناء البث فقط — قاعدة زمنية واحدة للرأس (Part 12: بلا إعادة رسم مستمرة) */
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

// ---------- شارات الحالة (Part 3/4) ----------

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

const StatusBadge = ({
  status,
  since,
  thinking,
}: {
  status: ActivityStatus
  since?: number
  thinking?: boolean
}) => (
  <span className={clsx(styles.badge, styles[`badge_${status}`])}>
    {status === 'active' ? (
      thinking ? (
        <SquaresLoader />
      ) : (
        <Diamond since={since} />
      )
    ) : status === 'completed' ? (
      <CheckDraw />
    ) : status === 'failed' ? (
      <CircleXIcon className={styles.badgeFailIcon} />
    ) : status === 'cancelled' ? (
      <MinusIcon />
    ) : status === 'pending' ? (
      <span className={styles.badgePending} aria-hidden />
    ) : null}
  </span>
)

// ---------- تفاصيل قابلة للفتح (Part 10: تفكيك تدريجي — بلا وسيطات خام افتراضياً) ----------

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
          <pre className={styles.fileCode}>{result.file.content}</pre>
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

// ---------- الصف الأساسي (الحالة + التسمية + المدة + تفاصيل) ----------

const ActivityRow = ({
  item,
  now,
  rail,
  nested,
}: {
  item: ActivityItem
  /** زمن الرأس المشترك (نبضة واحدة) — لمدة الصف النشط الحيّة */
  now?: number
  /** سكة الوكيل: خط عمودي متصل + مؤشر تدفّق للصف النشط (Part 4) */
  rail?: boolean
  nested?: boolean
}) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const active = item.status === 'active'
  const failed = item.status === 'failed'
  const expandable =
    item.event !== undefined &&
    (item.event.result !== undefined || item.event.error !== undefined || item.event.stage !== undefined)
  const meta = active
    ? item.startedAt && now
      ? formatActivityDuration(item.startedAt, now)
      : undefined
    : item.status === 'failed'
      ? t('actStatusFailed')
      : item.status === 'cancelled'
        ? t('actStatusCancelled')
        : item.startedAt
          ? formatActivityDuration(item.startedAt, item.endedAt)
          : undefined
  const label = labelOf(item, t)
  return (
    <div className={clsx(styles.row, nested && styles.rowNested, rail && styles.rowRail)} role="listitem">
      {rail && active ? <span className={styles.flow} aria-hidden /> : null}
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
        <StatusBadge status={item.status} since={item.startedAt} />
        <OpIcon icon={item.icon} className={clsx(styles.opIcon, active && styles.opIconActive)} />
        <span className={clsx(styles.rowTitle, active && styles.rowTitleActive, failed && styles.rowTitleFailed)}>
          <span className={styles.truncate}>{label}</span>
        </span>
        {/* v1.58.0: صف الاسترجاع لا يعرض وصفه الخام («delivery rescue: …» الإنجليزية
            الميكانيكية) — التسمية المترجمة وحدها تكفي أثناء النشاط الحي */}
        {item.description && item.operation !== 'recovery' && !label.includes(item.description) ? (
          <span className={styles.rowDesc} title={item.description}>
            {item.description}
          </span>
        ) : null}
        {meta ? <span className={styles.rowMeta}>{meta}</span> : null}
      </div>
      {expandable && open ? <DetailBody item={item} failed={failed} /> : null}
    </div>
  )
}

// ---------- مجموعة ملفات (Part 6/7): «Updated 5 files» + قائمة قابلة للفتح ----------

const GroupRow = ({ item, now }: { item: ActivityItem; now?: number }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const children = item.children ?? []
  return (
    <div className={clsx(styles.row, styles.rowRail)} role="listitem">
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
        <StatusBadge status="completed" />
        <OpIcon icon={item.icon} className={clsx(styles.opIcon)} />
        <span className={styles.rowTitle}>
          <span className={styles.truncate}>{labelOf(item, t)}</span>
        </span>
        {item.startedAt ? (
          <span className={styles.rowMeta}>{formatActivityDuration(item.startedAt, item.endedAt ?? now)}</span>
        ) : null}
      </div>
      {open ? (
        <div className={styles.group}>
          {children.map((child) => (
            <ActivityRow key={child.id} item={child} nested />
          ))}
        </div>
      ) : null}
    </div>
  )
}

// ---------- الصفوف الغنية (وظائف حقيقية محفوظة — تفاعل البحث/الصفحات/الخطة) ----------

/** رابط صفحة: فشل = رمادي + tooltip؛ نجاح = رابط حقيقي */
const PageLink = ({
  page,
  failedTip,
}: {
  page: import('../../../services/chat/view.js').PageItem
  failedTip?: string
}) => (
  <span className="inline-flex max-w-full min-w-0 items-center gap-1 text-xs">
    {page.status === 'failed' ? (
      <span className={styles.linkFailed} title={failedTip}>
        {page.title}
      </span>
    ) : (
      <a className={styles.pageLink} href={page.url} target="_blank" rel="noreferrer">
        <span className={styles.truncate}>{page.title}</span>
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

/** سطر التفكير الحي: «Thinking… Ns» أثناء العمل — المحتوى بالنقر inline (بثّ سلس)
 *  v1.49.0 (ترقية «صندوق التفكير» — أمر المستخدم «خليه نقي و مافيه مره تشويش»):
 *  ① مؤقّت حي أثناء التفكير (كان يظهر فقط بعد الانتهاء)؛
 *  ② فتح/طي بانتقال شبكي ناعم (240ms) بدل الظهور/الاختفاء الفوري؛
 *  ③ جسم المحتوى على ريل شعري رفيع يربطه بالسطر (محاذاة RTL-aware) + قناع تلاشٍ
 *     خفيف عند الحافة السفلية للتمرير؛
 *  ④ سطر الشرح inline بعد العنوان (لا يقفز التخطيط عند اختفائه).
 *  v1.50.0 (الدمج — لقطة المستخدم): carryPhase يجعل هذا السطر هو سطر الحالة
 *  الوحيد: عنوان يتبادل بين «Thinking» و«Generating response…» بانتقال متبادل
 *  ناعم (260ms)، وشارة الخمول مربعات دوّارة أثناء التوليد، والسطر قابل للنقر
 *  في الطورين — فتح محتوى التفكير سلوك متسق لا ينقطع عند تغيّر الطور. */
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
  const lastBlock = step.blocks.at(-1)
  const active = streaming && lastBlock?.startedAt !== undefined && lastBlock.endedAt === undefined
  const seconds = Math.round(
    step.blocks.reduce((total, block) => {
      if (block.startedAt === undefined) {
        return total
      }
      // v1.49.0: now الحي يُغذّي المدة أثناء العمل (بدل تجمّد العداد حتى النهاية)
      return total + Math.max(0, (block.endedAt ?? now) - block.startedAt)
    }, 0) / 1000
  )
  const rawContent = step.blocks.map((block) => block.thinking).join('\n\n')
  const smooth = useSmoothStream(rawContent, active)
  // v1.50.0: الطور المعروض — تفكير حيّ / توليد (التفكير انتهى والبث مستمر)
  const generatingPhase = carryPhase && !active && streaming
  const phaseLabel = generatingPhase ? t('actGeneratingResponse') : t('messageThinking')
  const phaseKey = generatingPhase ? 'generating' : 'thinking'
  return (
    <div className={styles.row} role="listitem">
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
        {/* v1.50.0: الشارة تتبدل مع الطور (مفتاح remount → انتقال متبادل ناعم) */}
        <span key={`badge-${phaseKey}`} className={styles.phaseSwap}>
          {generatingPhase ? (
            <span className={styles.headerIcon}>
              <SquaresLoader />
            </span>
          ) : (
            <StatusBadge status={active ? 'active' : 'completed'} thinking since={lastBlock?.startedAt} />
          )}
        </span>
        <span className={clsx(styles.rowTitle, active && styles.rowTitleActive)}>
          {/* v1.50.0: العنوان يتبادل بين الطورين بانتقال 260ms */}
          <span key={phaseKey} className={clsx(styles.truncate, styles.phaseSwap)}>
            {phaseLabel}
          </span>
        </span>
        {reason && !generatingPhase ? <span className={styles.rowReasonInline}>{reason}</span> : null}
        {seconds > 0 && !generatingPhase ? <span className={styles.rowMeta}>{formatSeconds(seconds)}</span> : null}
        {/* v1.57.0（活性计数 · بلا تقدم مزيّف）：طور «Generating response…» الصامت
            يحمل عدّاد الثواني الحقيقي منذ آخر حدث（lastBlock.endedAt）—— النافذة
            الصامتة بين الجولات صارت حية ومحسوسة بدل تجمّد يُقرأ كانهزام. */}
        {generatingPhase && lastBlock?.endedAt !== undefined && now > lastBlock.endedAt ? (
          <span className={styles.rowMeta}>{formatActivityDuration(lastBlock.endedAt, now)}</span>
        ) : null}
      </div>
      {/* v1.49.0: انتقال الطي عبر grid-template-rows (0fr ↔ 1fr) — سلس بلا قياس JS */}
      <div className={clsx(styles.thinkingCollapse, open && styles.thinkingCollapseOpen)} aria-hidden={!open}>
        <div className={styles.thinkingCollapseClip}>
          <div className={styles.thinkingBody}>
            {/* v1.45.0：ds-streaming-tail —— 思考文字同样获得尾部渐进模糊
                （无光标；灰色弱化由 flow-thinking 承担，用户规格 3） */}
            <Markdown
              className={clsx(active || smooth.catching ? 'ds-streaming-tail' : undefined)}
              content={smooth.display}
              loading={active || smooth.catching}
              cacheKey={`${messageId}-${step.key}`}
              disableLink
            />
          </div>
        </div>
      </div>
    </div>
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
    <div className={styles.narration}>
      {/* v1.45.0：ds-streaming-tail —— 旁白文字尾部渐进模糊（无光标） */}
      <Markdown
        className={streaming || smooth.catching ? 'ds-streaming-tail' : undefined}
        content={smooth.display}
        loading={streaming || smooth.catching}
        cacheKey={`${messageId}-${step.key}`}
        disableLink
      />
    </div>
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
const SearchRow = ({
  item,
  messageId,
}: {
  item: ActivityItem
  messageId: string
}) => {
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
    <div className={styles.row} role="listitem">
      <div
        className={clsx(styles.rowMain, clickable && styles.rowClickable, failed && styles.rowFailed)}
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
      >
        <StatusBadge status={wip ? 'active' : failed ? 'failed' : 'completed'} />
        <OpIcon icon={item.icon} className={clsx(styles.opIcon, wip && styles.opIconActive)} />
        <span className={clsx(styles.rowTitle, wip && styles.rowTitleActive, failed && styles.rowTitleFailed, entry === panelEntry && styles.rowTitleActive)}>
          {wip ? (
            <span className={styles.truncate}>
              <span className={styles.searchIntro}>{label}</span>
              {step.queries[tick % Math.max(1, step.queries.length)] ? (
                <span key={tick} className={styles.searchQuery}>
                  {step.queries[tick % step.queries.length]}
                </span>
              ) : null}
            </span>
          ) : (
            <span className={styles.truncate}>{failed ? label : interpolate(label, { count: String(count) })}</span>
          )}
        </span>
        {clickable ? <SiteThumbnails sources={step.results} /> : null}
      </div>
    </div>
  )
}

/** صف فتح/قراءة الصفحات/البحث داخلها: توسيع inline بلا صناديق */
const PagesRow = ({
  item,
  failedTip,
}: {
  item: ActivityItem
  failedTip?: string
}) => {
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
    <div className={styles.row} role="listitem">
      <div
        className={clsx(styles.rowMain, styles.rowClickable, failed && styles.rowFailed)}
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
        <StatusBadge status={failed ? 'failed' : 'completed'} />
        <OpIcon icon={item.icon} className={clsx(styles.opIcon, failed && styles.opIconFailed)} />
        <span className={clsx(styles.rowTitle, failed && styles.rowTitleFailed)}>
          <span className={styles.truncate}>{label}</span>
        </span>
      </div>
      {open ? (
        <div className={clsx(styles.detail, styles.pagesList)}>
          {(pages ?? []).map((page) => (
            <PageLink key={page.id} page={page} failedTip={failedTip} />
          ))}
          {(patterns ?? []).map((pattern) => (
            <span key={pattern.id} className={clsx(styles.findChip, pattern.status === 'failed' && styles.findChipFailed)}>
              {pattern.status === 'failed' ? <CircleXIcon className={styles.chipFail} /> : null}
              <span className={styles.truncate}>{pattern.pattern}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** v1.47.0（用户命令 «حدث نضام تصميم deepResearch و نفس مسار تصميم»）：
 *  Deep Research 行重构 —— 与 v1.46 Qwen 搜索面板同一设计语言（中性 chip、脉冲点、
 *  细线计数器）：详情展开后 = ① 五段相位步进条（Planning→Searching→Reading→
 *  Analyzing→Writing，已完成着色勾、进行中脉冲）；② 查询/来源/已读计数 chips；
 *  ③ 研究员行（运行中呼吸点 + 查询提示）；④ 编号来源链接；⑤ 交叉验证摘要。 */
/** v1.49.0（用户命令 «لما يبحث تلقائي تفتح تبع search results و تضهر هناك في
 *  عوض شات»）：Deep Research 行回归为一条紧凑状态行 —— 研究员/来源/验证的
 *  全部细节直播在自动弹出的搜索结果侧栏（ResearchPanel），聊天流里绝不再
 *  灌 researcher-N 与域名清单。点击行 = 打开侧栏（用户手动关闭也尊重）。 */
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
  // v1.48.7：来源图（被引排序）转成 Qwen 风格搜索结果面板的 Source —— 点行
  // 即滑出唯一搜索结果面板，与普通联网搜索同一 UI（不再有第二块来源列表）。
  const researchSources = (block.sourceMap ?? []).map((entry, index) => ({
    url: entry.url,
    title: entry.title,
    siteName: entry.site,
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
    <div className={styles.row} role="listitem">
      <div
        className={clsx(styles.rowMain, styles.rowClickable, failed && styles.rowFailed)}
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
        <StatusBadge
          status={active ? 'active' : failed ? 'failed' : 'completed'}
          thinking={active && block.phase === 'planning'}
          since={block.startedAt}
        />
        <OpIcon icon="book" className={clsx(styles.opIcon, active && styles.opIconActive)} />
        <span className={clsx(styles.rowTitle, active && styles.rowTitleActive, failed && styles.rowTitleFailed)}>
          <span className={styles.truncate}>{title}</span>
        </span>
        <span className={styles.rowMeta}>
          {active ? `${block.searched}/${block.queries.length}` : `${block.sources}`}
        </span>
      </div>
      {/* v1.53.0: تحقق Deep Research مرئي — المصادر وما تم تأكيده/تعارضه/نقصه،
          من بيانات block الحقيقية فقط (لا أرقام مُختلقة). */}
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
    </div>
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
    <div className={styles.row} role="listitem">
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
        <StatusBadge status={active ? 'active' : 'completed'} since={block.startedAt} />
        <OpIcon icon="plan" className={clsx(styles.opIcon, active && styles.opIconActive)} />
        <span className={clsx(styles.rowTitle, active && styles.rowTitleActive)}>
          <span className={styles.truncate}>{title}</span>
        </span>
      </div>
      {open ? (
        <div className={styles.detail}>
          {block.items.map((planItem, index) => (
            <div key={index} className={styles.planItem}>
              <span className={styles.planItemBadge}>
                {planItem.status === 'active' ? (
                  <Diamond size={12} />
                ) : planItem.status === 'failed' ? (
                  <CircleXIcon className={styles.badgeFailIcon} />
                ) : planItem.status === 'done' ? (
                  <CheckDraw />
                ) : null}
              </span>
              <span className={styles.truncate}>{planItem.text}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

// ---------- صف الأداة الغني: وكلاء فرعيون حيّون + إلغاء (وظائف محفوظة) ----------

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
    return <ActivityRow item={item} now={now} />
  }
  const running = block.status === 'running' && streaming
  const failed = block.status !== 'running' && block.status !== 'done'
  const hasResult = !running && block.result && (block.result.summary || block.result.detail || block.result.file)
  const label = labelOf(item, t)
  return (
    <div className={clsx(styles.row, styles.rowRail)} role="listitem">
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
        <StatusBadge status={running ? 'active' : failed ? 'failed' : 'completed'} since={block.startedAt} />
        <OpIcon icon="users" className={clsx(styles.opIcon, running && styles.opIconActive)} />
        <span className={clsx(styles.rowTitle, running && styles.rowTitleActive, failed && styles.rowTitleFailed)}>
          <span className={styles.truncate}>{label}</span>
        </span>
        {block.label ? (
          <span className={styles.rowDesc} title={block.label}>
            {block.label}
          </span>
        ) : null}
        {running ? (
          block.startedAt && now ? (
            <span className={styles.rowMeta}>{formatActivityDuration(block.startedAt, now)}</span>
          ) : null
        ) : failed ? (
          <span className={styles.rowMetaFailed}>{reasonLabel(toReasonSafe(block.status))}</span>
        ) : (
          <span className={styles.rowMeta}>{formatActivityDuration(block.startedAt, block.endedAt)}</span>
        )}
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
                  <CircleXIcon className={styles.badgeFailIcon} />
                ) : (
                  <CheckDraw />
                )}
              </span>
              <span className={styles.truncate} title={sub.label}>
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
    </div>
  )
}

// ---------- صف الموافقة المضمّن (v1.22.0) ----------

/**
 * v1.22.0（生产实测死锁修复）：旧实现里「Waiting for your approval」只有一个铃铛
 * 通知 —— 时间线行内没有任何批准/拒绝按钮，普通用户无路可走（实测卡 48 秒+）。
 * 现在：会话存在待决审批时，时间线顶部直接出现 Approve / Deny —— 与 Claude Code
 * / 竞品的行内批准一致；同时铃铛通知保留（后台/切走的场景）。
 */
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

// ---------- المكوّن الرئيسي ----------

export const GemoActivityTimeline = memo(function GemoActivityTimeline({
  steps,
  streaming,
  variant,
  liveTitle,
  thinkingReason,
  messageId,
  sessionId,
  renderPassThrough,
}: {
  steps: Step[]
  streaming: boolean
  /** نمط العرض: chat = أسطر مدمجة بلا سكة؛ agent = الخط الكامل المتصل (Part 1) */
  variant: 'chat' | 'agent'
  /** عنوان الحالة عندما لا عملية ملموسة نشطة («Generating response…») */
  liveTitle?: string
  thinkingReason?: string
  messageId: string
  /** v1.22.0: جلسة الرسالة — يُوجّه شارة الموافقة المضمّنة (Approve/Deny داخل الخط) */
  sessionId?: string
  renderPassThrough: (step: Step) => ReactNode
}) {
  const t = useTranslate()
  const speechMode = useEngineSettings((state) => state.traceDisplay) === 'speech'
  const [showAll, setShowAll] = useState(false)
  const now = useNowTick(streaming)
  const model: TimelineModel = useMemo(
    () => deriveActivityTimeline(steps, { streaming, variant }),
    [steps, streaming, variant]
  )

  if (steps.length === 0) {
    return null
  }

  const isPassThrough = (step: Step) =>
    step.type === 'plugin_auth' ||
    (step.type === 'plan' && step.block.state === 'draft') ||
    // v1.45.0（ChatGPT Images 体验）：图片块全部走 pass-through —— ImageCard 自己
    // 承担 queued / generating / completed / failed / cancelled 全套状态（占位画布
    // 是唯一指示器），时间线不再重复画「Creating image」活动行。
    step.type === 'image'

  const passThroughSteps = steps.filter(isPassThrough)

  // ---------- وضع «كلام فقط»: سطر الحالة + ملخص العدّادات الحقيقية ----------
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

  // ---------- الرأس: العملية الحية أو «Generating response…» (Part 3/8) ----------
  const active = model.active
  const headerLabel = active ? labelOf(active, t) : streaming ? liveTitle : undefined
  // v1.57.0（用户命令 «وقف بقي طول و بعدين فرد وقت ضهرت ورا بعض» — 活性计数）：
  // 无活跃操作时的静默窗口也要诚实可感 —— 计时起点 = 最后一个真实事件的时刻
  // （不是伪造进度，是真实的「距上一步已过 Ns」）。旧实现静默窗口头部只有静态
  // 文案、无计时 —— 用户分不清「在工作」和「挂死了」（18s 冻结就是这类）。
  const lastEventAt = useMemo(() => {
    let latest = 0
    for (const item of model.items) {
      for (const child of item.children ?? []) {
        const childAt = child.endedAt ?? child.startedAt ?? 0
        if (childAt > latest) {
          latest = childAt
        }
      }
      const at = item.endedAt ?? item.startedAt ?? 0
      if (at > latest) {
        latest = at
      }
    }
    return latest > 0 ? latest : undefined
  }, [model.items])
  const headerSince = active?.startedAt ?? (streaming ? lastEventAt : undefined)
  // v1.45.0（用户规格 7 «لا تستخدم مؤشر الكتابة العادي أثناء توليد الصورة»）：
  // 本轮唯一活动 = 进行中的图片块 → 头部 SquaresLoader/标题整体隐藏，
  // 占位画布（ImageCard）是唯一指示器 —— ChatGPT Images 同款静默。
  const imageOnlyInFlight =
    streaming &&
    steps.length === 1 &&
    steps[0].type === 'image' &&
    !steps[0].block.image.url
  // v1.50.0（دمج الصفّين — لقطة المستخدم: «Generating response…» فوق «Thinking»):
  // الجذر: deriveActivityTimeline يستثني thinking من الحقل active → الرأس يسقط
  // دائمًا على التسمية العامة «Generating response…» بينما ThinkingRow حيّ تحته —
  // صفا حالة مكدسان. الآن: التسمية العامة تُبتلع نهائيًا حين يوجد سطر تفكير،
  // وسطر التفكير نفسه يحمل الطور (Thinking ↔ Generating response… بانتقال
  // متبادل ناعم) ويبقى قابلًا للنقر في الطورين (فتح محتوى التفكير متسقًا).
  const lastThinkingItemId = [...model.items].reverse().find((item) => item.operation === 'thinking')?.id
  const thinkingCarriesPhase =
    !active && streaming && !imageOnlyInFlight && headerLabel === t('actGeneratingResponse') && lastThinkingItemId !== undefined
  const headerElapsed =
    streaming && headerSince !== undefined && now > headerSince
      ? formatActivityDuration(headerSince, now)
      : undefined

  // ---------- صفوف الخط الزمني بترتيبها الزمني الحقيقي ----------
  const rows = model.items.map((item) => {
    // v1.58.0（لقطة الإنتاج «Recovering from an error … delivery rescue» صفوف ميكانيكية
    // تتراكم في الشات）: صفوف الاسترجاع تظهر **فقط أثناء نشاطها الحيّ** — عند
    // الاستقرار (done/failed) تختفي من الخط تمامًا؛ هي آليات محرك لا خطوات عمل،
    // وسبب الفشل يظهر أصلاً في حالة الرسالة. مثلها كوصف الإنجليزية الخام يُخفى.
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
            // v1.50.0: آخر سطر تفكير يحمل طور الحالة العام («Generating response…»)
            carryPhase={thinkingCarriesPhase && item.id === lastThinkingItemId}
          />
        ) : null
      case 'narration':
        return step?.type === 'text' ? (
          <NarrationRow key={item.id} step={step} streaming={streaming} messageId={messageId} />
        ) : null
      case 'web.search':
        // v1.22.0（生产实测修复）：agent_tool 的 web_search / read_link 步骤卡
        // （客户端函数工具，与 server_tool 块不同）此前映射到 web.search / web.read
        // 后被专用行组件以「step.type 不匹配」返回 null —— 整条时间线空掉
        // （搜索完成 4 步却一行不显示）。现在：server_tool 步骤走专用行，
        // agent_tool 步骤回退通用行（同一诚实标签，不丢任何真实步骤）。
        return step?.type === 'search' ? (
          <SearchRow key={item.id} item={item} messageId={messageId} />
        ) : (
          <ActivityRow key={item.id} item={item} now={now} rail={variant === 'agent'} />
        )
      case 'web.read':
        return step &&
          (step.type === 'open' || step.type === 'read_link' || step.type === 'find') ? (
          <PagesRow key={item.id} item={item} failedTip={t('toolOpenFailTooltip')} />
        ) : (
          <ActivityRow key={item.id} item={item} now={now} rail={variant === 'agent'} />
        )
      case 'research':
        return <ResearchRow key={item.id} item={item} streaming={streaming} sessionId={sessionId} />
      case 'plan':
        return <PlanRow key={item.id} item={item} streaming={streaming} />
      case 'subagent.delegate':
        return <SubagentRow key={item.id} item={item} streaming={streaming} now={now} />
      case 'image.generate':
        // v1.45.0：图片行整体退役 —— 占位画布（ImageCard pass-through）是唯一指示器，
        // 「لا تستخدم مؤشر الكتابة العادي أثناء توليد الصورة」；无对应块时兜底通用行。
        return step?.type === 'image' ? null : (
          <ActivityRow key={item.id} item={item} now={now} rail={variant === 'agent'} />
        )
      default:
        return item.children ? (
          <GroupRow key={item.id} item={item} now={now} />
        ) : (
          <ActivityRow key={item.id} item={item} now={now} rail={variant === 'agent'} />
        )
    }
  }).filter((row) => row !== null)

  // ---------- الطي الصادق بعد الانتهاء (الرأس خارج الطي، وسطة، آخر الصفوف) ----------
  const foldedCount = rows.length - DONE_VISIBLE_ROWS
  // v1.58.0: ملخص الإنجاز «Completed · N actions · Xs» أُزيل من الجذور — صف ميكانيكي
  // محاط بالدائرة الحمراء في لقطة المستخدم؛ العمل الحقيقي يظهر في صفوف الخط
  // وبطاقات التسليم نفسها (لا عدّادات مكرّرة بعد الختام).
  const visible =
    streaming || foldedCount <= 0 || showAll
      ? rows
      : [rows[0], <FoldRow key="fold" count={foldedCount} onShow={() => setShowAll(true)} />, ...rows.slice(foldedCount + 1)].filter(
          (row) => row !== null
        )

  return (
    <div className={clsx(styles.timeline, variant === 'chat' && styles.timelineChat)} aria-label={t('actTimelineAria')}>
      <InlineApproval sessionId={sessionId} />
      {streaming && headerLabel && !imageOnlyInFlight && !thinkingCarriesPhase ? (
        <div className={styles.header} aria-live="polite">
          <span className={styles.headerIcon}>
            <SquaresLoader />
          </span>
          <ShineText className={styles.headerTitle}>{headerLabel}</ShineText>
          {headerElapsed ? <span className={styles.headerMeta}>{headerElapsed}</span> : null}
          {model.doneCount > 0 ? (
            <span className={styles.headerMeta}>{t('actCompletedCount', { count: String(model.doneCount) })}</span>
          ) : null}
        </div>
      ) : null}
      <div className={clsx(styles.items, variant === 'agent' && styles.rail)} role="list">
        {visible}
      </div>
      {passThroughSteps.map((step) => (
        <div key={step.key}>{renderPassThrough(step)}</div>
      ))}
    </div>
  )
})

// ---------- مساعدات ختامية ----------

/** وسطة الطي: «Show N earlier steps» */
const FoldRow = ({ count, onShow }: { count: number; onShow: () => void }) => {
  const t = useTranslate()
  return (
    <button type="button" className={styles.foldRow} onClick={onShow}>
      {t('showEarlierSteps', { count: String(count) })}
    </button>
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
