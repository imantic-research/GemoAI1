import { useMemo } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { useMemoryBank } from '../../services/memory/store.js'
import { useMemoryActivity, type MemoryActivityEntry } from '../../services/memory/extract.js'
import { sessionRecapCount } from '../../services/memory/sessionMemory.js'
import { setEngineSetting, useEngineSettings } from '../../services/tools/engineSettings.js'
import { Switch } from '../base/Switch.js'
import { TextShimmer } from '../ui/TextShimmer.js'
import styles from './MemoryStudio.module.css'

/* v2.3 (أمر «في تبع memory شفت في صوره لي عامله بي ايطار احمر زيلها»):
 * كتلة إدارة الذاكرة اليدوية كاملة — سطر «Add a memory…» بزر Save، وحقل
 * البحث، ورقائق التصفية، وقائمة بطاقات الذاكرة مع تثبيت/حذف وزر Clear all —
 * حُذفت من الجذور (كانت هي المنطقة المؤطّرة بالأحمر في صورة المستخدم).
 * تبقى الصفحة على المفتاح الرئيسي + سطر الإحصاءات + سجل ما تعلّمه Gemo:
 * الذاكرة نفسها تعمل في المحادثات كما هي، وما يُحفظ يظهر في السجل مباشرة. */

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

      <MemoryActivityLog />
    </div>
  )
}
