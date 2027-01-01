import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import clsx from 'clsx'
import { Pin } from 'lucide-react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  addMemoryDetailed,
  clearAllMemory,
  removeMemory,
  setMemoryPinned,
  useMemoryBank,
  type MemoryCategory,
  type MemoryEntry,
} from '../../services/memory/store.js'
import type { StoredMemoryEntry } from '../../services/memory/adapters/storageAdapter.js'
import { buildExportPayload, parseImportPayload } from '../../services/memory/memoryIO.js'
import { fuzzySearch, highlightParts } from '../../services/search/fuzzyMatch.js'
import { useMemoryActivity, type MemoryActivityEntry } from '../../services/memory/extract.js'
import { sessionRecapCount } from '../../services/memory/sessionMemory.js'
import { setEngineSetting, useEngineSettings } from '../../services/tools/engineSettings.js'
import { Button } from '../base/Button.js'
import { Switch } from '../base/Switch.js'
import {
  IconCloseFill14,
  IconDownloadOutline16,
  IconSearchOutline16,
  IconTrashOutline16,
  IconUploadOutline14,
  IconWarningOutline16,
} from '../base/icons.js'
import { TextShimmer } from '../ui/TextShimmer.js'
import styles from './MemoryStudio.module.css'

/* v2.3 (أمر «في تبع memory شفت في صوره لي عامله بي ايطار احمر زيلها»):
 * كتلة إدارة الذاكرة اليدوية كاملة — سطر «Add a memory…» بزر Save، وحقل
 * البحث، ورقائق التصفية، وقائمة بطاقات الذاكرة مع تثبيت/حذف وزر Clear all —
 * حُذفت من الجذور (كانت هي المنطقة المؤطّرة بالأحمر في صورة المستخدم).
 * تبقى الصفحة على المفتاح الرئيسي + سطر الإحصاءات + سجل ما تعلّمه Gemo:
 * الذاكرة نفسها تعمل في المحادثات كما هي، وما يُحفظ يظهر في السجل مباشرة. */

/* v3.9 — Memory bank browser: the owner asked for the list back (search, pin,
 * delete, export / import). This is a new, quiet block in the studio's own
 * language — not the v2.3 block revived. There is still no "add a memory" form:
 * memories are learned in chat, so the bank only lets you review and manage
 * what Gemo already saved. */

/** الجولة 8 — المفتاح الرئيسي للذاكرة: تشغيل/إيقاف الاستخراج التلقائي. */
const MemoryMasterSwitch = () => {
  const t = useTranslate()
  const memoryEnabled = useEngineSettings((state) => state.memoryEnabled)
  return (
    <div className={styles.masterSwitch}>
      <div className={styles.masterText}>
        <div className={styles.masterTitle}>{t('memoryMasterSwitch')}</div>
        <div className={styles.masterHint}>{t('memoryMasterSwitchHint')}</div>
      </div>
      <Switch
        checked={memoryEnabled}
        label={t('memoryMasterSwitch')}
        onChange={(value) => setEngineSetting('memoryEnabled', value)}
      />
    </div>
  )
}

/** بطالة «Generating» أثناء الاستخراج: نص لامع (shimmer) + ما يُقرأ الآن. */
const MemoryActivityHero = ({ running }: { running: MemoryActivityEntry }) => {
  const t = useTranslate()
  return (
    <div className={styles.activityHero}>
      <div className={styles.activityHeroBody}>
        <TextShimmer className={styles.activityHeroLabel} text={t('memoryGeneratingTitle')} active />
        <div className={styles.activityHeroHint}>{t('memoryGeneratingHint')}</div>
        {running.preview ? <div className={styles.activityHeroPreview}>{running.preview}</div> : null}
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* v3.9 — Memory bank browser                                                 */
/* -------------------------------------------------------------------------- */

/** Every `MemoryCategory` needs a label: this fails to compile when the store's union grows. */
const CATEGORY_LABELS: Record<MemoryCategory, TranslationKey> = {
  preference: 'memoryCatPreference',
  project: 'memoryCatProject',
  decision: 'memoryCatDecision',
  workflow: 'memoryCatWorkflow',
  instruction: 'memoryCatInstruction',
  summary: 'memoryCatSummary',
}
const CATEGORIES = Object.keys(CATEGORY_LABELS) as MemoryCategory[]
const isMemoryCategory = (value: string): value is MemoryCategory => Object.hasOwn(CATEGORY_LABELS, value)

type BankNotice =
  | { kind: 'import-invalid'; fileName: string; reason: string }
  | { kind: 'export-failed'; reason: string }
  | { kind: 'import-ready'; fileName: string; entries: StoredMemoryEntry[]; skipped: number }
  | { kind: 'import-done'; fileName: string; added: number; updated: number; skipped: number }

const memoryBankFileName = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `gemo-memory-bank-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.json`
}

const formatDate = (timestamp: number) =>
  new Date(timestamp).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

/** Writes the bank to disk as a download (Blob + object URL, the same route as chat-history export). */
const downloadMemoryBank = (entries: readonly MemoryEntry[]) => {
  const payload = buildExportPayload(entries)
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = memoryBankFileName(new Date())
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/**
 * Adds one sanitized import entry through the store's public API, so duplicate
 * merging, sensitive-content rejection and the per-category limits all apply
 * exactly as they do for memories learned in chat.
 */
const importMemory = (entry: StoredMemoryEntry): 'added' | 'updated' | 'skipped' => {
  if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
    return 'skipped'
  }
  const result = addMemoryDetailed(entry.content, isMemoryCategory(entry.category) ? entry.category : 'summary', {
    source: entry.source === 'user' ? 'user' : 'auto',
    baseScore: entry.baseScore,
    pinned: entry.pinned === true,
    ...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}),
    // A session-scoped entry stays session-scoped (the store gives it its working layer).
    ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
  })
  if (result.status === 'added') {
    return 'added'
  }
  return result.status === 'rejected-sensitive' || result.status === 'rejected-invalid' ? 'skipped' : 'updated'
}

const BankRow = ({
  entry,
  replaced,
  parts,
}: {
  entry: MemoryEntry
  /** A newer memory contradicts this one; the store keeps it but never recalls it. */
  replaced: boolean
  parts: ReturnType<typeof highlightParts> | null
}) => {
  const t = useTranslate()
  // `pinned` is optional on stored entries: normalise it so aria-pressed is always "true" or "false".
  const pinned = entry.pinned === true
  const pinLabel = pinned ? t('memoryBankUnpin') : t('memoryBankPin')
  const touched = entry.useCount > 0 || entry.lastUsedAt > entry.createdAt
  return (
    <li className={clsx(styles.bankRow, pinned && styles.bankRowPinned)}>
      <div className={styles.bankRowBody}>
        <p className={styles.bankContent} dir="auto">
          {parts
            ? parts.map((part, index) =>
                part.match ? (
                  <mark key={index} className={styles.bankMark}>
                    {part.text}
                  </mark>
                ) : (
                  <span key={index}>{part.text}</span>
                )
              )
            : entry.content}
        </p>
        <div className={styles.bankMeta}>
          <span className={styles.bankCategory}>{t(CATEGORY_LABELS[entry.category])}</span>
          <span className={styles.bankMetaText}>{t('memoryBankCreated', { date: formatDate(entry.createdAt) })}</span>
          {touched ? (
            <>
              <span className={styles.bankMetaText}>{t('memoryBankLastUsed', { date: formatDate(entry.lastUsedAt) })}</span>
              {entry.useCount > 0 ? (
                <span className={styles.bankMetaText}>{t('memoryUsedCount', { count: entry.useCount })}</span>
              ) : null}
            </>
          ) : null}
          {replaced ? (
            <span className={styles.bankTag} title={t('memoryBankReplacedHint')}>
              {t('memoryBankReplacedTag')}
            </span>
          ) : null}
        </div>
      </div>
      <div className={styles.bankRowActions}>
        <button
          type="button"
          className={clsx(styles.bankIcon, pinned && styles.bankIconPinned)}
          aria-pressed={pinned}
          aria-label={pinLabel}
          title={pinLabel}
          onClick={() => setMemoryPinned(entry.id, !pinned)}
        >
          <Pin size={14} strokeWidth={1.8} fill={pinned ? 'currentColor' : 'none'} aria-hidden />
        </button>
        <button
          type="button"
          className={clsx(styles.bankIcon, styles.bankIconDanger)}
          aria-label={t('memoryBankDelete')}
          title={t('memoryBankDelete')}
          onClick={() => removeMemory(entry.id)}
        >
          <IconTrashOutline16 />
        </button>
      </div>
    </li>
  )
}

const MemoryBank = ({ entries }: { entries: MemoryEntry[] }) => {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<MemoryCategory | 'all'>('all')
  const [notice, setNotice] = useState<BankNotice | null>(null)
  const [reading, setReading] = useState(false)
  const [clearArmed, setClearArmed] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)

  const counts = useMemo(() => {
    const byCategory = {
      preference: 0,
      project: 0,
      decision: 0,
      workflow: 0,
      instruction: 0,
      summary: 0,
    } satisfies Record<MemoryCategory, number>
    for (const entry of entries) {
      byCategory[entry.category] += 1
    }
    return byCategory
  }, [entries])

  // A category that just lost its last entry falls back to "All" instead of showing an empty view.
  const activeCategory = category !== 'all' && counts[category] === 0 ? 'all' : category

  const visible = useMemo(() => {
    const pool = activeCategory === 'all' ? entries : entries.filter((entry) => entry.category === activeCategory)
    const byRecency = [...pool].sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    const hits = fuzzySearch(query, byRecency, (entry) => entry.content)
    return [...hits.filter((hit) => hit.item.pinned), ...hits.filter((hit) => !hit.item.pinned)]
  }, [entries, activeCategory, query])

  // The bank cannot be cleared once it is empty: fold the armed step back.
  useEffect(() => {
    if (entries.length === 0) {
      setClearArmed(false)
    }
  }, [entries.length])

  const readImportFile = async (file: File) => {
    setReading(true)
    try {
      const verdict = parseImportPayload(await file.text())
      setNotice(
        verdict.ok
          ? { kind: 'import-ready', fileName: file.name, entries: verdict.entries, skipped: verdict.skipped }
          : { kind: 'import-invalid', fileName: file.name, reason: verdict.error }
      )
    } catch (error) {
      setNotice({
        kind: 'import-invalid',
        fileName: file.name,
        reason: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setReading(false)
    }
  }

  const onImportFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // Reset the field so picking the same file again re-runs the read.
    event.target.value = ''
    if (file) {
      void readImportFile(file)
    }
  }

  const confirmImport = () => {
    if (notice?.kind !== 'import-ready') {
      return
    }
    const tally = { added: 0, updated: 0, skipped: notice.skipped }
    for (const entry of notice.entries) {
      tally[importMemory(entry)] += 1
    }
    setNotice({ kind: 'import-done', fileName: notice.fileName, ...tally })
  }

  const exportBank = () => {
    try {
      downloadMemoryBank(entries)
    } catch (error) {
      setNotice({ kind: 'export-failed', reason: error instanceof Error ? error.message : String(error) })
    }
  }

  const searching = query.trim() !== ''
  const noticeIsError = notice?.kind === 'import-invalid' || notice?.kind === 'export-failed'
  const empty = entries.length === 0

  return (
    <section className={styles.bank} aria-label={t('memoryBankTitle')}>
      <div className={styles.bankHead}>
        <div className={styles.bankHeading}>
          <div className={styles.bankTitle}>{t('memoryBankTitle')}</div>
          <div className={styles.bankHint}>{t('memoryBankHint')}</div>
        </div>
        <div className={styles.bankActions}>
          <Button variant="outlined" size="s" disabled={reading} onClick={() => fileInput.current?.click()}>
            <IconUploadOutline14 />
            {t('memoryBankImport')}
          </Button>
          <Button variant="outlined" size="s" disabled={empty} onClick={exportBank}>
            <IconDownloadOutline16 />
            {t('memoryBankExport')}
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            aria-label={t('memoryBankImport')}
            hidden
            onChange={onImportFile}
          />
        </div>
      </div>

      <div className={styles.bankToolbar}>
        <div className={styles.bankSearch}>
          <span className={styles.bankSearchIcon} aria-hidden>
            <IconSearchOutline16 />
          </span>
          <input
            ref={searchInput}
            type="text"
            className={styles.bankSearchInput}
            placeholder={t('memoryBankSearchPlaceholder')}
            aria-label={t('memoryBankSearchPlaceholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setQuery('')
                searchInput.current?.blur()
              }
            }}
          />
          {query ? (
            <button
              type="button"
              className={styles.bankSearchClear}
              aria-label={t('memorySearchClear')}
              onClick={() => {
                setQuery('')
                searchInput.current?.focus()
              }}
            >
              <IconCloseFill14 />
            </button>
          ) : null}
        </div>
        <div className={styles.bankChips} role="group" aria-label={t('memoryBankFilterLabel')}>
          <button
            type="button"
            className={clsx(styles.bankChip, activeCategory === 'all' && styles.bankChipOn)}
            aria-pressed={activeCategory === 'all'}
            onClick={() => setCategory('all')}
          >
            {t('memoryFilterAll')}
            <span className={styles.bankChipCount}>{entries.length}</span>
          </button>
          {CATEGORIES.filter((value) => counts[value] > 0).map((value) => (
            <button
              key={value}
              type="button"
              className={clsx(styles.bankChip, activeCategory === value && styles.bankChipOn)}
              aria-pressed={activeCategory === value}
              onClick={() => setCategory(value)}
            >
              {t(CATEGORY_LABELS[value])}
              <span className={styles.bankChipCount}>{counts[value]}</span>
            </button>
          ))}
        </div>
      </div>

      {notice ? (
        <div
          key={notice.kind}
          className={clsx(styles.bankNotice, noticeIsError && styles.bankNoticeError)}
          role={noticeIsError ? 'alert' : 'status'}
        >
          {noticeIsError ? (
            <span className={styles.bankNoticeIcon} aria-hidden>
              <IconWarningOutline16 />
            </span>
          ) : null}
          <div className={styles.bankNoticeText}>
            <div>
              {notice.kind === 'import-invalid'
                ? t('memoryBankImportInvalid', { file: notice.fileName, reason: notice.reason })
                : notice.kind === 'export-failed'
                  ? t('memoryBankExportFailed', { reason: notice.reason })
                  : notice.kind === 'import-ready'
                    ? notice.entries.length > 0
                      ? t('memoryBankImportReady', { file: notice.fileName, count: notice.entries.length })
                      : t('memoryBankImportNothing', { file: notice.fileName })
                    : t('memoryBankImportDone', {
                        added: notice.added,
                        updated: notice.updated,
                        skipped: notice.skipped,
                      })}
            </div>
            {notice.kind === 'import-ready' && notice.skipped > 0 ? (
              <div className={styles.bankNoticeMeta}>{t('memoryBankImportSkipped', { count: notice.skipped })}</div>
            ) : null}
          </div>
          <div className={styles.bankNoticeActions}>
            {notice.kind === 'import-ready' && notice.entries.length > 0 ? (
              <Button variant="primary" size="s" onClick={confirmImport}>
                {t('memoryBankImportAdd')}
              </Button>
            ) : null}
            <Button variant="text" size="s" autoFocus onClick={() => setNotice(null)}>
              {notice.kind === 'import-ready' ? t('cancel') : t('memoryBankDismiss')}
            </Button>
          </div>
        </div>
      ) : null}

      {visible.length > 0 ? (
        <>
          {searching || activeCategory !== 'all' ? (
            <div className={styles.bankResultMeta} role="status">
              {t('memoryBankShownCount', { shown: visible.length, total: entries.length })}
            </div>
          ) : null}
          <ul className={styles.bankList} aria-label={t('memoryBankTitle')}>
            {visible.map(({ item, ranges }) => (
              <BankRow
                key={item.id}
                entry={item}
                replaced={item.supersededBy !== undefined && entries.some((other) => other.id === item.supersededBy)}
                parts={ranges.length > 0 ? highlightParts(item.content, ranges) : null}
              />
            ))}
          </ul>
        </>
      ) : empty ? (
        <div className={styles.bankEmpty} role="status">
          <div className={styles.bankEmptyTitle}>{t('memoryEmptyTitle')}</div>
          <div className={styles.bankEmptyBody}>{t('memoryEmptyBody')}</div>
        </div>
      ) : (
        <div className={styles.bankEmpty} role="status">
          <div className={styles.bankEmptyTitle}>{t('memorySearchEmpty', { query: query.trim() })}</div>
          <Button
            variant="text"
            size="s"
            onClick={() => {
              setQuery('')
              searchInput.current?.focus()
            }}
          >
            {t('memorySearchClear')}
          </Button>
        </div>
      )}

      <div className={styles.bankFoot}>
        {clearArmed ? (
          <div className={styles.bankClearArmed} role="group" aria-label={t('memoryClearAll')}>
            <span className={styles.bankClearText}>{t('memoryBankClearPrompt')}</span>
            <Button
              variant="danger"
              size="s"
              onClick={() => {
                clearAllMemory()
                setClearArmed(false)
                setNotice(null)
              }}
            >
              {t('memoryBankClearConfirm')}
            </Button>
            <Button variant="text" size="s" autoFocus onClick={() => setClearArmed(false)}>
              {t('cancel')}
            </Button>
          </div>
        ) : (
          <Button
            variant="text"
            size="s"
            className={styles.bankClearButton}
            disabled={empty}
            onClick={() => setClearArmed(true)}
          >
            {t('memoryClearAll')}
          </Button>
        )}
      </div>
    </section>
  )
}

/**
 * الجولة 8/9 — سجل ما يفعله وكيل الذاكرة حرفياً: كل تشغيل استخراج يظهر —
 * قيد المراجعة الآن، ماذا قرأ، كم مرشحاً، وما حُفظ فعلاً بمحتواه.
 */
const MemoryActivityLog = () => {
  const t = useTranslate()
  const activity = useMemoryActivity((state) => state.entries)
  const running = activity.find((entry) => entry.status === 'running')
  const completed = running ? activity.filter((entry) => entry.id !== running.id) : activity
  return (
    <div className={styles.activityBlock}>
      <div className={styles.activityTitle}>{t('memoryActivityTitle')}</div>
      {running ? <MemoryActivityHero running={running} /> : null}
      {completed.length === 0 && !running ? (
        <div className={styles.activityIdle}>{t('memoryActivityIdle')}</div>
      ) : null}
      {completed.length > 0 ? (
        <ul className={styles.activityList}>
          {completed.slice(0, 6).map((entry) => (
            <li key={entry.id} className={styles.activityRow}>
              <span className={clsx(styles.activityDot, entry.status === 'running' && styles.activityDotLive)} aria-hidden />
              <div className={styles.activityBody}>
                <div className={styles.activityHead}>
                  {entry.status === 'error' ? (
                    <span className={clsx(styles.activityState, styles.activityStateError)}>{t('memoryActivityError')}</span>
                  ) : (
                    <span className={styles.activityState}>{t('memoryActivityDone', { saved: entry.saved, candidates: entry.candidates })}</span>
                  )}
                  <span className={styles.activityTime}>
                    {new Date(entry.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <div className={styles.activityPreview}>{entry.preview}</div>
                {entry.savedContents.length > 0 ? (
                  <ul className={styles.activitySaved}>
                    {entry.savedContents.map((content, index) => (
                      <li key={index} className={styles.activitySavedItem}>+ {content}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export const MemoryStudio = () => {
  const t = useTranslate()
  const entries = useMemoryBank((state) => state.entries)

  const stats = useMemo(() => {
    const now = Date.now()
    const pinned = entries.filter((entry) => entry.pinned).length
    const active = entries.filter((entry) => !entry.expiresAt || entry.expiresAt > now).length
    return { pinned, active }
  }, [entries])

  return (
    <div className={styles.panel}>
      <header className={styles.pageHead}>
        <div className={styles.headingText}>
          <h3 className={styles.title}>{t('memoryTitle')}</h3>
          <p className={styles.subtitle}>{t('memoryPanelSubtitle')}</p>
        </div>
        <span className={styles.countBadge}>{t('memoryCount', { count: entries.length })}</span>
      </header>

      <MemoryMasterSwitch />

      <div className={styles.statsBar}>
        <span className={styles.statPill}>
          {t('memoryStatsLine', { pinned: stats.pinned, active: stats.active })}
        </span>
        <span className={styles.statPill}>
          {t('memorySessionsCount', { count: sessionRecapCount() })}
        </span>
      </div>

      <MemoryBank entries={entries} />

      <MemoryActivityLog />
    </div>
  )
}
