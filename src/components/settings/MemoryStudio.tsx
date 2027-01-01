import { useEffect, useMemo, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { clearAllMemory, useMemoryBank } from '../../services/memory/store.js'
import { clearSessionRecaps, loadSessionRecaps } from '../../services/memory/sessionMemory.js'
import { buildMemorySummaryMarkdown } from '../../services/memory/summaryMarkdown.js'
import { setEngineSetting, useEngineSettings } from '../../services/tools/engineSettings.js'
import { Button } from '../base/Button.js'
import { Switch } from '../base/Switch.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import styles from './MemoryStudio.module.css'

/**
 * Memory — calm ChatGPT-style Markdown summary showing what the model knows
 * about the user in clean, readable paragraph(s).
 */
export const MemoryStudio = () => {
  const t = useTranslate()
  const entries = useMemoryBank((state) => state.entries)
  const memoryEnabled = useEngineSettings((state) => state.memoryEnabled)
  const [recaps, setRecaps] = useState(() => loadSessionRecaps())
  const [clearArmed, setClearArmed] = useState(false)
  const [copied, setCopied] = useState(false)

  const summaryMarkdown = useMemo(
    () => buildMemorySummaryMarkdown(entries, recaps, { enabled: memoryEnabled }),
    [entries, recaps, memoryEnabled]
  )

  const hasData = entries.length > 0 || recaps.length > 0

  useEffect(() => {
    if (!hasData) {
      setClearArmed(false)
    }
  }, [hasData])

  useEffect(() => {
    if (!copied) {
      return
    }
    const timer = window.setTimeout(() => setCopied(false), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])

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
    clearAllMemory()
    clearSessionRecaps()
    setRecaps([])
    setClearArmed(false)
    showToast({ key: 'memoryCleared' })
  }

  const summaryDir = /[\u0600-\u06FF]/.test(summaryMarkdown) ? 'rtl' : 'ltr'

  return (
    <div className={styles.panel}>
      <header className={styles.headerRow}>
        <div className={styles.headingText}>
          <h3 className={styles.title}>{t('memoryTitle')}</h3>
        </div>
        <div className={styles.switchWrap}>
          <Switch
            checked={memoryEnabled}
            label={t('memoryMasterSwitch')}
            onChange={(value) => setEngineSetting('memoryEnabled', value)}
          />
        </div>
      </header>

      <article className={styles.summarySurface} dir={summaryDir} aria-label={t('memoryTitle')}>
        <Markdown
          className={styles.summaryMarkdown}
          content={summaryMarkdown}
          loading={false}
          cacheKey={`memory-summary:${entries.length}:${recaps.length}:${memoryEnabled ? 1 : 0}`}
          disableLink={false}
        />
      </article>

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
            <button
              type="button"
              className={styles.quietAction}
              onClick={() => void onCopy()}
              disabled={!summaryMarkdown}
            >
              {copied ? <Check size={14} strokeWidth={2} aria-hidden /> : <Copy size={14} strokeWidth={1.8} aria-hidden />}
              <span>{copied ? t('copied') : t('copy')}</span>
            </button>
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
