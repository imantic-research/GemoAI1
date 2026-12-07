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
import { Button } from '../base/Button.js'
import { IconBrain } from '../base/icons.js'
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

/**
 * Memory（v1.53.0 إعادة تصميم — «ما يتذكره عنك» لا مجرد قائمة نصوص）：
 *
 * التغيير الجذري عن v1.40.0 (قائمة بطاقات + حقل إضافة):
 * - شريط حالة أعلى الصفحة: المثبَّت / الفعّال (أرقام حقيقية من المخزن) — المستخدم
 *   يعرف فورًا حجم ما تتذكره Gemo عنه؛
 * - بحث فوري + شرائح تصنيف بعدّادات (All / تفضيلات / مشروع / قرارات / سير عمل /
 *   تعليمات / ملخّصات) — مع 200 حدٍّ أقصى للذاكرة كان العثور على حقيقة بعينها
 *   مستحيلًا بلا بحث؛
 * - كل بطاقة تحمل سطر منشأ صريحًا (من كتبها · الطبقة المعرفية · كم مرة استُخدمت)
 *   وزر تثبيت (pinned = لا تُحذف بالأولوية ولا تنسى) — كان التثبيت موجودًا في
 *   المخزن بلا أي واجهة؛
 * - نفس الضوابط الصارمة: لا HTML، Markdown مبسّط فقط، حذف/تفريغ بتأكيد.
 */

/** 手动添加的归类与可信度：用户显式写下的事实默认归 preference（0.9 基础分） */
const MANUAL_CATEGORY = 'preference' as const

/** 最短 8 字：与 store 的 addMemory 校验一致（<8 直接 disabled） */
const MIN_MEMORY_CHARS = 8
const MAX_MEMORY_CHARS = 600

/** 交错入场上限：条目再多，最后一张卡片也在 ~180ms 内落定 */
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

/** 行内轻量格式：**粗体** / *斜体* / `代码`；其余一律按纯文本渲染（React 转义，无 HTML 注入） */
const EMPHASIS_SPLIT = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g

const renderInline = (text: string): ReactNode[] =>
  text.split(EMPHASIS_SPLIT).map((part, index) => {
    // split 带捕获组：奇数下标是命中的强调片段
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

/** Markdown 结构行：# / ## / ### 标题、- • 列表项、其余正文段落（逐行解析，无 HTML 注入） */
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
    // added / duplicate-refreshed / merged / conflict-*：均已落库，如实反馈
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

      {/* v1.53.0: شريط حالة حقيقي — المثبَّت والفعّال من نفس المخزن */}
      <div className={styles.statsBar}>
        <span className={styles.statPill}>
          {t('memoryStatsLine', { pinned: stats.pinned, active: stats.active })}
        </span>
      </div>

      {/* 内联添加：store 的 addMemory 支持手动条目，这里如实提供 */}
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
                  {/* v1.53.0: سطر منشأ صريح + تصنيف + طبقة معرفية + عدد الاستخدام */}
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

      {/* 单条删除确认（shadcn AlertDialog，与 Sider 删除确认同款） */}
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

      {/* 清空全部确认 */}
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
