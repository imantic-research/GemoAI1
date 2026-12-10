import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import clsx from 'clsx'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  addMemory,
  clearAllMemory,
  removeMemory,
  resolveLayer,
  setMemoryPinned,
  useMemoryBank,
  type MemoryCategory,
  type MemoryEntry,
} from '../../services/memory/store.js'
import { useMemoryActivity } from '../../services/memory/extract.js'
import { setEngineSetting, useEngineSettings } from '../../services/tools/engineSettings.js'
import { Button } from '../base/Button.js'
import { Switch } from '../base/Switch.js'
import { IconBrain } from '../base/icons.js'
import { TextShimmer } from '../ui/TextShimmer.js'
import { showToast } from '../base/toastState.js'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.js'
import styles from './MemoryStudio.module.css'

/* تميمة Gemo الكرتونية — أيقونة حالة التوليد الحيّة (طلب «أيقونة كرتونية فوق
   كلمة generating» بتصميم town-monty-poster) */
const GEMO_MASCOT_ANIMATED_URL = new URL('../../assets/brand/gemo-mascot-animated.webp', import.meta.url).href

const MANUAL_CATEGORY = 'preference' as const

const MIN_MEMORY_CHARS = 8
const MAX_MEMORY_CHARS = 600

const STAGGER_MAX = 12

const CATEGORY_LABEL: Record<MemoryCategory, TranslationKey> = {
  preference: 'memoryCatPreference',
  project: 'memoryCatProject',
  decision: 'memoryCatDecision',
  workflow: 'memoryCatWorkflow',
  instruction: 'memoryCatInstruction',
  summary: 'memoryCatSummary',
}

const LAYER_LABEL: Record<string, TranslationKey> = {
  working: 'memoryLayerWorking',
  episodic: 'memoryLayerEpisodic',
  semantic: 'memoryLayerSemantic',
  procedural: 'memoryLayerProcedural',
  project: 'memoryCatProject',
  relational: 'memoryCatDecision',
  skill: 'memoryCatWorkflow',
}

const CATEGORY_ORDER: MemoryCategory[] = [
  'preference',
  'project',
  'decision',
  'workflow',
  'instruction',
  'summary',
]

const EMPHASIS_SPLIT = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g

const renderInline = (text: string): ReactNode[] =>
  text.split(EMPHASIS_SPLIT).map((part, index) => {
    if (index % 2 === 0) {
      return part
    }
    if (part.startsWith('**')) {
      return <strong key={index}>{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`')) {
      return <code key={index} className={styles.inlineCode}>{part.slice(1, -1)}</code>
    }
    return <em key={index}>{part.slice(1, -1)}</em>
  })

const HEADING_SPLIT = /^(#{1,3})\s+(.*)$/
const LIST_SPLIT = /^[-•]\s+(.*)$/

const MemoryContent = ({ content }: { content: string }) => (
  <div className={styles.cardText}>
    {content.split('\n').map((line, index) => {
      const heading = HEADING_SPLIT.exec(line)
      if (heading) {
        const level = heading[1].length
        return (
          <p
            key={index}
            className={clsx(
              styles.mdHeading,
              level === 1 && styles.mdH1,
              level === 2 && styles.mdH2,
              level === 3 && styles.mdH3
            )}
          >
            {renderInline(heading[2])}
          </p>
        )
      }
      const listItem = LIST_SPLIT.exec(line)
      if (listItem) {
        return (
          <p key={index} className={styles.mdListItem}>
            <span className={styles.mdBullet} aria-hidden>•</span>
            <span>{renderInline(listItem[1])}</span>
          </p>
        )
      }
      return (
        <p key={index} className={styles.cardLine}>
          {renderInline(line)}
        </p>
      )
    })}
  </div>
)

/**
 * الجولة 8 — المفتاح الرئيسي للذاكرة (كان مخفياً في المحرك بلا واجهة — شكوى
 * «الأزرار اللي أنت مخبيهم»): تشغيل/إيقاف الاستخراج التلقائي + شرح ما يفعله.
 */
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

/**
 * الجولة 8 — سجل ما يفعله وكيل الذاكرة حرفياً (بدل التشغيل الصامت/الحالة
 * الخافتة المجهولة): كل تشغيل استخراج يظهر — قيد المراجعة الآن، ماذا قرأ،
 * كم مرشحاً، وما حُفظ فعلاً بمحتواه.
 * الجولة 9 — شكوى «ما تظهرليش إطاراتك»: السجل ظاهر دائماً الآن، وعند التشغيل
 * بطل «Generating» بأيقونة التميمة الكرتونية + نص لامع (shimmer) بدل الحالة
 * الخافتة المجهولة — وتحته ما يفعله الوكيل بالضبط (يقرأ → يرشّح → يحفظ بالمحتوى).
 */
const MemoryActivityLog = () => {
  const t = useTranslate()
  const activity = useMemoryActivity((state) => state.entries)
  const running = activity.find((entry) => entry.status === 'running')
  const completed = running ? activity.filter((entry) => entry.id !== running.id) : activity
  return (
    <div className={styles.activityBlock}>
      <div className={styles.activityTitle}>{t('memoryActivityTitle')}</div>
      {running ? (
        <div className={styles.activityHero}>
          <img
            src={GEMO_MASCOT_ANIMATED_URL}
            alt=""
            draggable={false}
            className={styles.activityMascot}
          />
          <div className={styles.activityHeroBody}>
            <TextShimmer className={styles.activityHeroLabel} duration={1.6}>
              {t('memoryGeneratingTitle')}
            </TextShimmer>
            <div className={styles.activityHeroHint}>{t('memoryGeneratingHint')}</div>
            {running.preview ? (
              <div className={styles.activityHeroPreview}>{running.preview}</div>
            ) : null}
          </div>
        </div>
      ) : activity.length === 0 ? (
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
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<MemoryCategory | 'all'>('all')
  const [deleteTarget, setDeleteTarget] = useState<MemoryEntry | null>(null)
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)

  const trimmed = draft.trim()
  const canSave = trimmed.length >= MIN_MEMORY_CHARS

  const stats = useMemo(() => {
    const now = Date.now()
    const pinned = entries.filter((entry) => entry.pinned).length
    const active = entries.filter((entry) => !entry.expiresAt || entry.expiresAt > now).length
    return { pinned, active }
  }, [entries])

  const counts = useMemo(() => {
    const map = new Map<MemoryCategory, number>()
    for (const entry of entries) {
      map.set(entry.category, (map.get(entry.category) ?? 0) + 1)
    }
    return map
  }, [entries])

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return entries.filter((entry) => {
      if (category !== 'all' && entry.category !== category) {
        return false
      }
      return !needle || entry.content.toLowerCase().includes(needle)
    })
  }, [entries, query, category])

  const submitMemory = () => {
    if (!canSave) {
      return
    }
    const result = addMemory(trimmed, MANUAL_CATEGORY, { source: 'user', baseScore: 0.9 })
    if (result === 'rejected-sensitive') {
      showToast({ key: 'memoryRejectedSensitive', type: 'error' })
      return
    }
    if (result === 'rejected-invalid') {
      showToast({ key: 'memoryRejectedInvalid', type: 'error' })
      return
    }
    if (result === 'conflict-replaced') {
      showToast({ key: 'memoryConflictReplaced' })
    } else if (result === 'conflict-kept-pinned') {
      showToast({ key: 'memoryPinnedKept' })
    } else {
      showToast({ key: 'memorySaved' })
    }
    setDraft('')
  }

  return (
    <div className={styles.panel}>
      <header className={styles.pageHead}>
        <div className={styles.headingText}>
          <h3 className={styles.title}>{t('memoryTitle')}</h3>
          <p className={styles.subtitle}>{t('memoryPanelSubtitle')}</p>
        </div>
        <span className={styles.countBadge}>{t('memoryCount', { count: entries.length })}</span>
      </header>

      {}
      <MemoryMasterSwitch />

      {}
      <div className={styles.statsBar}>
        <span className={styles.statPill}>
          {t('memoryStatsLine', { pinned: stats.pinned, active: stats.active })}
        </span>
      </div>

      {}
      <MemoryActivityLog />

      {}
      <div className={styles.addRow}>
        <input
          className={styles.memoryInput}
          value={draft}
          maxLength={MAX_MEMORY_CHARS}
          placeholder={t('memoryAddPlaceholder')}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && canSave) {
              submitMemory()
            }
          }}
        />
        <Button variant="primary" size="s" disabled={!canSave} onClick={submitMemory}>
          {t('memoryAddAction')}
        </Button>
      </div>

      {entries.length > 0 ? (
        <div className={styles.toolbar}>
          <div className={styles.searchRow}>
            <input
              className={styles.searchInput}
              value={query}
              placeholder={t('memorySearchPlaceholder')}
              aria-label={t('memorySearchPlaceholder')}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query ? (
              <button
                type="button"
                className={styles.searchClear}
                onClick={() => setQuery('')}
                aria-label={t('memorySearchClear')}
                title={t('memorySearchClear')}
              >
                <svg viewBox="0 0 12 12" aria-hidden>
                  <path d="M3 3l6 6M9 3l-6 6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
              </button>
            ) : null}
          </div>
          <div className={styles.filters} role="group" aria-label={t('memoryBankTitle')}>
            <button
              type="button"
              className={clsx(styles.filterChip, category === 'all' && styles.filterChipActive)}
              aria-pressed={category === 'all'}
              onClick={() => setCategory('all')}
            >
              {t('memoryFilterAll')}
              <span className={styles.filterCount}>{entries.length}</span>
            </button>
            {CATEGORY_ORDER.filter((item) => (counts.get(item) ?? 0) > 0).map((item) => (
              <button
                key={item}
                type="button"
                className={clsx(styles.filterChip, category === item && styles.filterChipActive)}
                aria-pressed={category === item}
                onClick={() => setCategory(item)}
              >
                {t(CATEGORY_LABEL[item])}
                <span className={styles.filterCount}>{counts.get(item)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {entries.length === 0 ? (
        <div className={styles.empty}>
          <span className={styles.emptyIcon}>
            <IconBrain width={20} height={20} />
          </span>
          <span className={styles.emptyTitle}>{t('memoryEmptyTitle')}</span>
          <span className={styles.emptyBody}>{t('memoryEmptyBody')}</span>
        </div>
      ) : visible.length === 0 ? (
        <div className={styles.empty}>
          <span className={styles.emptyBody}>{t('memorySearchEmpty', { query: query.trim() })}</span>
        </div>
      ) : (
        <ul className={styles.memoryList}>
          {visible.map((entry, index) => {
            const layer = resolveLayer(entry)
            return (
              <li
                key={entry.id}
                className={clsx(styles.memoryItem, entry.pinned && styles.memoryItemPinned)}
                style={{ '--stagger': Math.min(index, STAGGER_MAX) } as CSSProperties}
              >
                <div className={styles.cardBody}>
                  {}
                  <div className={styles.cardMeta}>
                    <span className={styles.categoryChip}>{t(CATEGORY_LABEL[entry.category])}</span>
                    <span className={styles.metaText}>
                      {t('memoryCardMeta', {
                        source: entry.source === 'user' ? t('memoryEntryUser') : t('memoryEntryAuto'),
                        layer: t(LAYER_LABEL[layer] ?? 'memoryLayerSemantic'),
                        count: entry.useCount,
                      })}
                    </span>
                    {entry.pinned ? (
                      <span className={styles.pinnedTag}>{t('memoryPinnedTag')}</span>
                    ) : null}
                  </div>
                  <MemoryContent content={entry.content} />
                </div>
                <div className={styles.cardActions}>
                  <button
                    type="button"
                    className={clsx(styles.pinButton, entry.pinned && styles.pinButtonActive)}
                    aria-pressed={entry.pinned === true}
                    aria-label={entry.pinned ? t('memoryUnpin') : t('memoryPin')}
                    title={entry.pinned ? t('memoryUnpin') : t('memoryPin')}
                    onClick={() => setMemoryPinned(entry.id, !entry.pinned)}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden>
                      <path
                        d="M6 2h4l-.6 3.2 2.1 2.1v1.2H9.2V13L8 14l-1.2-1V8.5H4.5V7.3l2.1-2.1z"
                        fill={entry.pinned ? 'currentColor' : 'none'}
                        stroke="currentColor"
                        strokeWidth="1.1"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className={styles.memoryDelete}
                    aria-label={t('memoryDeleteAction')}
                    title={t('memoryDeleteAction')}
                    onClick={() => setDeleteTarget(entry)}
                  >
                    <svg viewBox="0 0 12 12" aria-hidden>
                      <path
                        d="M3 3l6 6M9 3l-6 6"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {entries.length > 0 ? (
        <div className={styles.footerActions}>
          <Button variant="dangerOutlined" size="m" onClick={() => setClearConfirmOpen(true)}>
            {t('memoryClearAll')}
          </Button>
        </div>
      ) : null}

      {}
      {deleteTarget ? (
        <AlertDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setDeleteTarget(null)
            }
          }}
        >
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>{t('delete')}</AlertDialogTitle>
              <AlertDialogDescription>{deleteTarget.content}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  removeMemory(deleteTarget.id)
                  setDeleteTarget(null)
                }}
              >
                {t('memoryDeleteAction')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}

      {}
      {clearConfirmOpen ? (
        <AlertDialog open onOpenChange={setClearConfirmOpen}>
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>{t('memoryClearConfirmTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{t('memoryClearConfirmBody')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  clearAllMemory()
                  showToast({ key: 'memoryCleared' })
                  setClearConfirmOpen(false)
                }}
              >
                {t('memoryClearAll')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </div>
  )
}
