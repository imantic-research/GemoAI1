import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, Copy, Pencil, Pin, Trash2, X } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import {
  clearAllMemory,
  removeMemory,
  setMemoryPinned,
  updateMemory,
  useMemoryBank,
  type MemoryEntry,
} from '../../services/memory/store.js'
import { clearSessionRecaps, loadSessionRecaps } from '../../services/memory/sessionMemory.js'
import { buildMemorySummaryMarkdown } from '../../services/memory/summaryMarkdown.js'
import { setEngineSetting, useEngineSettings } from '../../services/tools/engineSettings.js'
import { Button } from '../base/Button.js'
import { Switch } from '../base/Switch.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import styles from './MemoryStudio.module.css'

const formatSavedDate = (timestamp: number): string => {
  try {
    return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(
      new Date(timestamp)
    )
  } catch {
    return ''
  }
}

/**
 * Memory — serene ChatGPT-style overview showing what Gemo remembers, with
 * an optional inline "Manage" list for pinning, editing, or deleting single facts.
 */
export const MemoryStudio = ({
  previewEntries,
}: {
  previewEntries?: MemoryEntry[]
} = {}) => {
  const t = useTranslate()
  const liveEntries = useMemoryBank((state) => state.entries)
  const liveEnabled = useEngineSettings((state) => state.memoryEnabled)
  const isPreview = Boolean(previewEntries)
  const [localPreviewEntries, setLocalPreviewEntries] = useState<MemoryEntry[]>(
    previewEntries ?? []
  )
  const [localPreviewEnabled, setLocalPreviewEnabled] = useState(true)

  const entries = isPreview ? localPreviewEntries : liveEntries
  const memoryEnabled = isPreview ? localPreviewEnabled : liveEnabled

  const [recaps, setRecaps] = useState(() => (isPreview ? [] : loadSessionRecaps()))
  const [clearArmed, setClearArmed] = useState(false)
  const [copied, setCopied] = useState(false)
  const [manageOpen, setManageOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [editError, setEditError] = useState<string | null>(null)

  const activeEntries = useMemo(() => {
    const now = Date.now()
    const ids = new Set(entries.map((entry) => entry.id))
    return entries
      .filter((entry) => {
        if (!entry.content?.trim()) return false
        if (entry.expiresAt !== undefined && entry.expiresAt <= now) return false
        if (entry.supersededBy && ids.has(entry.supersededBy)) return false
        return true
      })
      .sort((a, b) => {
        const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
        if (pinDiff !== 0) return pinDiff
        return (b.lastUsedAt ?? b.createdAt ?? 0) - (a.lastUsedAt ?? a.createdAt ?? 0)
      })
  }, [entries])

  const summaryMarkdown = useMemo(
    () => buildMemorySummaryMarkdown(entries, recaps, { enabled: memoryEnabled }),
    [entries, recaps, memoryEnabled]
  )

  const hasData = activeEntries.length > 0 || recaps.length > 0

  useEffect(() => {
    if (!hasData) {
      setClearArmed(false)
    }
    if (activeEntries.length === 0) {
      setManageOpen(false)
      setEditingId(null)
    }
  }, [hasData, activeEntries.length])

  useEffect(() => {
    if (!copied) {
      return
    }
    const timer = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])

  const onToggleEnabled = (value: boolean) => {
    if (isPreview) setLocalPreviewEnabled(value)
    else setEngineSetting('memoryEnabled', value)
  }

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(summaryMarkdown)
      setCopied(true)
      showToast({ key: 'copied' })
    } catch {
      showToast({ key: 'copyFailed', type: 'error' })
    }
  }

  const onClearAll = () => {
    if (isPreview) {
      setLocalPreviewEntries([])
    } else {
      clearAllMemory()
      clearSessionRecaps()
    }
    setRecaps([])
    setClearArmed(false)
    setManageOpen(false)
    setEditingId(null)
    showToast({ key: 'memoryCleared' })
  }

  const onTogglePin = (entry: MemoryEntry) => {
    const nextPinned = !entry.pinned
    if (isPreview) {
      setLocalPreviewEntries((prev) =>
        prev.map((item) => (item.id === entry.id ? { ...item, pinned: nextPinned } : item))
      )
    } else {
      setMemoryPinned(entry.id, nextPinned)
    }
  }

  const onRemove = (id: string) => {
    if (isPreview) {
      setLocalPreviewEntries((prev) => prev.filter((item) => item.id !== id))
    } else {
      removeMemory(id)
    }
    if (editingId === id) {
      setEditingId(null)
      setEditError(null)
    }
  }

  const startEdit = (entry: MemoryEntry) => {
    setEditingId(entry.id)
    setDraft(entry.content)
    setEditError(null)
  }

  const commitEdit = (id: string) => {
    const text = draft.trim()
    if (isPreview) {
      if (text.length < 8) {
        setEditError('Please enter at least 8 characters.')
        return
      }
      setLocalPreviewEntries((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, content: text, lastUsedAt: Date.now() } : item
        )
      )
      setEditingId(null)
      setEditError(null)
      return
    }
    const status = updateMemory(id, text)
    if (status === 'updated') {
      setEditingId(null)
      setEditError(null)
    } else if (status === 'rejected-sensitive') {
      setEditError('Cannot save secrets, passwords, or API keys.')
    } else if (status === 'rejected-invalid') {
      setEditError('Enter between 8 and 600 characters.')
    } else {
      setEditingId(null)
    }
  }

  const summaryDir = /[\u0600-\u06FF]/.test(summaryMarkdown) ? 'rtl' : 'ltr'
  const statusLine = memoryEnabled
    ? activeEntries.length > 0
      ? `${activeEntries.length} saved · Gemo remembers helpful details across chats.`
      : 'Gemo automatically remembers helpful details as you chat.'
    : 'Memory is paused. New conversations will not update saved details.'

  return (
    <div className={styles.panel}>
      <header className={styles.headerRow}>
        <div className={styles.headingText}>
          <h3 className={styles.title}>{t('memoryTitle')}</h3>
          <p className={styles.subtitle}>{statusLine}</p>
        </div>
        <div className={styles.switchWrap}>
          <Switch
            checked={memoryEnabled}
            label={t('memoryMasterSwitch')}
            onChange={onToggleEnabled}
          />
        </div>
      </header>

      <article className={styles.summarySurface} dir={summaryDir} aria-label={t('memoryTitle')}>
        <Markdown
          className={styles.summaryMarkdown}
          content={summaryMarkdown}
          loading={false}
          cacheKey={`memory-summary:${activeEntries.length}:${recaps.length}:${memoryEnabled ? 1 : 0}`}
          disableLink={false}
        />
      </article>

      {manageOpen && activeEntries.length > 0 ? (
        <section className={styles.savedList} aria-label="Saved memories">
          {activeEntries.map((entry) => {
            const isEditing = editingId === entry.id
            const dateText = formatSavedDate(entry.lastUsedAt || entry.createdAt)
            return (
              <div key={entry.id} className={styles.savedRow}>
                {isEditing ? (
                  <div className={styles.editBlock}>
                    <textarea
                      className={styles.editInput}
                      value={draft}
                      dir="auto"
                      rows={2}
                      autoFocus
                      onChange={(e) => {
                        setDraft(e.target.value)
                        if (editError) setEditError(null)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          commitEdit(entry.id)
                        } else if (e.key === 'Escape') {
                          setEditingId(null)
                          setEditError(null)
                        }
                      }}
                    />
                    {editError ? <span className={styles.editError}>{editError}</span> : null}
                    <div className={styles.editActions}>
                      <button
                        type="button"
                        className={styles.saveBtn}
                        onClick={() => commitEdit(entry.id)}
                      >
                        <Check size={13} strokeWidth={2.2} aria-hidden />
                        <span>Save</span>
                      </button>
                      <button
                        type="button"
                        className={styles.iconAction}
                        aria-label={t('cancel')}
                        onClick={() => {
                          setEditingId(null)
                          setEditError(null)
                        }}
                      >
                        <X size={14} strokeWidth={1.9} aria-hidden />
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className={styles.savedBody}>
                      <p className={styles.savedText} dir="auto">
                        {entry.content}
                      </p>
                      <span className={styles.savedMeta}>
                        {entry.pinned ? 'Pinned · ' : ''}
                        {entry.category}
                        {dateText ? ` · ${dateText}` : ''}
                      </span>
                    </div>
                    <div className={styles.rowActions}>
                      <button
                        type="button"
                        className={`${styles.iconAction} ${entry.pinned ? styles.iconActionActive : ''}`}
                        aria-label={entry.pinned ? 'Unpin memory' : 'Pin memory'}
                        aria-pressed={Boolean(entry.pinned)}
                        onClick={() => onTogglePin(entry)}
                      >
                        <Pin size={14} strokeWidth={1.8} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className={styles.iconAction}
                        aria-label="Edit memory"
                        onClick={() => startEdit(entry)}
                      >
                        <Pencil size={13.5} strokeWidth={1.8} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className={`${styles.iconAction} ${styles.iconActionDanger}`}
                        aria-label="Delete memory"
                        onClick={() => onRemove(entry.id)}
                      >
                        <Trash2 size={14} strokeWidth={1.8} aria-hidden />
                      </button>
                    </div>
                  </>
                )}
              </div>
            )
          })}
        </section>
      ) : null}

      <footer className={styles.footer}>
        {clearArmed ? (
          <div className={styles.clearArmed} role="group" aria-label={t('memoryClearAll')}>
            <span className={styles.clearPrompt}>{t('memoryClearConfirmTitle')}</span>
            <Button variant="danger" size="s" onClick={onClearAll}>
              {t('memoryClearAll')}
            </Button>
            <Button variant="text" size="s" autoFocus onClick={() => setClearArmed(false)}>
              {t('cancel')}
            </Button>
          </div>
        ) : (
          <>
            <div className={styles.footerLeft}>
              <button
                type="button"
                className={styles.quietAction}
                onClick={() => void onCopy()}
                disabled={!summaryMarkdown}
              >
                {copied ? (
                  <Check size={14} strokeWidth={2} aria-hidden />
                ) : (
                  <Copy size={14} strokeWidth={1.8} aria-hidden />
                )}
                <span>{copied ? t('copied') : t('copy')}</span>
              </button>
              {activeEntries.length > 0 ? (
                <button
                  type="button"
                  className={styles.quietAction}
                  aria-expanded={manageOpen}
                  onClick={() => setManageOpen((open) => !open)}
                >
                  <span>{manageOpen ? 'Hide details' : `Manage (${activeEntries.length})`}</span>
                  <ChevronDown
                    size={14}
                    strokeWidth={1.85}
                    className={`${styles.chevron} ${manageOpen ? styles.chevronOpen : ''}`}
                    aria-hidden
                  />
                </button>
              ) : null}
            </div>
            <button
              type="button"
              className={`${styles.quietAction} ${styles.quietDanger}`}
              onClick={() => setClearArmed(true)}
              disabled={!hasData}
            >
              {t('memoryClearAll')}
            </button>
          </>
        )}
      </footer>
    </div>
  )
}
