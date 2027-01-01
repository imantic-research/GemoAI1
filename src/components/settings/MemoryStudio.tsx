import { useMemo, useState } from 'react'
import { Pin } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { clearAllMemory, removeMemory, useMemoryBank, type MemoryEntry } from '../../services/memory/store.js'
import { setEngineSetting, useEngineSettings } from '../../services/tools/engineSettings.js'
import { Button } from '../base/Button.js'
import { Switch } from '../base/Switch.js'
import { IconCloseOutline16 } from '../base/icons.js'
import styles from './MemoryStudio.module.css'

/**
 * v3.10 — صفحة الذاكرة صُممت من جديد بأمر المالك («تصميم صلحه يظهر فقط
 * واجه فيه فقرة بكل ملخصات التي يعرفها عليك النموذج مثل الموجودة في
 * ChatGPT»): صفحة هادئة على نمط إعدادات الذاكرة في ChatGPT — مفتاح الذاكرة
 *، ثم قائمة الملخصات التي يعرفها النموذج عن المستخدم، كل ملخص فقرة
 * صغيرة مع زر حذف، وزر مسح الكل. لا إحصاءات ولا سجل نشاط ولا أدوات
 * استيراد — الذاكرة تُتعلم في المحادثة وتُدار هنا.
 */

const MemoryMasterSwitch = () => {
  const t = useTranslate()
  const memoryEnabled = useEngineSettings((state) => state.memoryEnabled)
  return (
    <div className={styles.masterSwitch}>
      <div className={styles.masterText}>
        <div className={styles.masterTitle}>{t('memoryTitle')}</div>
        <div className={styles.masterHint}>{t('memoryMasterSwitchHint')}</div>
      </div>
      <Switch
        checked={memoryEnabled}
        label={t('memoryTitle')}
        onChange={(value) => setEngineSetting('memoryEnabled', value)}
      />
    </div>
  )
}

const memoryDate = (at: number) => {
  try {
    return new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
  } catch {
    return ''
  }
}

/** فقرة ملخص واحدة: نص الذاكرة + تاريخها + تثبيت + حذف. */
const MemoryRow = ({ entry, onDelete }: { entry: MemoryEntry; onDelete: () => void }) => {
  const t = useTranslate()
  return (
    <li className={styles.memoryRow}>
      <div className={styles.memoryText}>
        {entry.content}
        <span className={styles.memoryMeta}>
          {entry.pinned ? (
            <span className={styles.memoryPinned}>
              <Pin size={11} strokeWidth={2} aria-hidden />
              {t('memoryPinnedLabel')}
            </span>
          ) : null}
          {entry.createdAt ? memoryDate(entry.createdAt) : null}
        </span>
      </div>
      <button
        type="button"
        className={styles.memoryDelete}
        aria-label={t('memoryBankDelete')}
        title={t('memoryBankDelete')}
        onClick={onDelete}
      >
        <IconCloseOutline16 />
      </button>
    </li>
  )
}

export const MemoryStudio = () => {
  const t = useTranslate()
  const entries = useMemoryBank((state) => state.entries)
  const [confirming, setConfirming] = useState(false)

  /* الملخصات التي يعرفها النموذج فعلاً: الحية فقط (غير المستبدلة). */
  const memories = useMemo(() => {
    const now = Date.now()
    return entries
      .filter((entry) => !entry.expiresAt || entry.expiresAt > now)
      .filter((entry) => !entry.supersededBy)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt)
  }, [entries])

  return (
    <div className={styles.panel}>
      <MemoryMasterSwitch />

      <div className={styles.listHead}>
        <span className={styles.listTitle}>{t('memoryListTitle')}</span>
        {memories.length > 0 ? (
          <span className={styles.listCount}>{t('memoryCount', { count: memories.length })}</span>
        ) : null}
      </div>

      {memories.length > 0 ? (
        <>
          <ul className={styles.memoryList}>
            {memories.map((entry) => (
              <MemoryRow key={entry.id} entry={entry} onDelete={() => removeMemory(entry.id)} />
            ))}
          </ul>
          <div className={styles.listFooter}>
            {confirming ? (
              <>
                <span className={styles.confirmText} role="alert">
                  {t('memoryClearConfirmBody')}
                </span>
                <Button
                  variant="danger"
                  size="s"
                  onClick={() => {
                    clearAllMemory()
                    setConfirming(false)
                  }}
                >
                  {t('memoryClearAll')}
                </Button>
                <Button variant="text" size="s" autoFocus onClick={() => setConfirming(false)}>
                  {t('cancel')}
                </Button>
              </>
            ) : (
              <Button variant="text" size="s" onClick={() => setConfirming(true)}>
                {t('memoryClearAll')}
              </Button>
            )}
          </div>
        </>
      ) : (
        <div className={styles.empty}>
          <div className={styles.emptyTitle}>{t('memoryEmptyTitle')}</div>
          <p className={styles.emptyBody}>{t('memoryEmptyBody')}</p>
        </div>
      )}
    </div>
  )
}
