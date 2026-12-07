import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { useDrafts, setDraftAgent } from '../../services/chat/drafts.js'
import { setSessionEngineMode, useChatStore } from '../../services/chat/store/index.js'
import styles from './ModeSegment.module.css'

/**
 * ModeSegment — v0.6.1 design pass（用户命令原文）：
 *
 * «في سلايدر ماتربط صندوق بي. تبع Gemo و تبع chat and work Gemo خليه وحده»
 * → كلمة «Gemo» تبقى wordmark مستقلاً بلا أي صندوق ملتصق بها، والمبدّل صار
 *   عنصره الخاص أسفل صف الشعار مباشرة.
 *
 * «لما اضغط علي تبع Chat or work ماتعمل انميشين تبع لما اضغط يضهر صندوق محيط
 *   بي كلمه chat or work»
 * → مقسّم ثنائي Chat | Work: عند الضغط يظهر «الصندوق المحيط» (highlight pill)
 *   وينزلق إلى الكلمة المختارة بأنيميشن نابض، وومضة حلقة تؤكد الالتقاط.
 *
 * مصدر الحقيقة واحد (لا حالة واجهة منفصلة):
 *   جلسة قائمة → session.mode === 'agent'   (setSessionEngineMode)
 *   جلسة جديدة → drafts.agent               (setDraftAgent)
 */
export const ModeSegment = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const draftAgent = useDrafts((state) => state.drafts.get(sessionId)?.agent ?? false)
  const sessionMode = useChatStore((state) => {
    if (sessionId === null) {
      return null
    }
    const summary = state.sessions.find((item) => item.id === sessionId)
    return summary?.mode ?? state.sessionCache[sessionId]?.mode ?? null
  })
  const isWork = sessionId === null ? draftAgent : sessionMode === 'agent'

  const select = (work: boolean) => {
    if (work === isWork) {
      return
    }
    if (sessionId === null) {
      setDraftAgent(null, work)
    } else {
      setSessionEngineMode(sessionId, work ? 'agent' : 'chat')
    }
  }

  return (
    <div className={styles.segment} role="radiogroup" aria-label={t('modeSelectorLabel')}>
      {/* الصندوق المحيط: ينزلق إلى الخيار المختار + ومضة ظهور مع كل ضغطة */}
      <span className={clsx(styles.box, isWork ? styles.boxWork : styles.boxChat)} aria-hidden>
        <span key={isWork ? 'work' : 'chat'} className={styles.boxPulse} />
      </span>
      <button
        type="button"
        role="radio"
        aria-checked={!isWork}
        className={clsx(styles.option, !isWork && styles.optionChat)}
        title={t('modeDescChat')}
        onClick={() => select(false)}
      >
        {t('modeNameChat')}
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={isWork}
        className={clsx(styles.option, isWork && styles.optionWork)}
        title={t('modeDescWork')}
        onClick={() => select(true)}
      >
        {t('modeNameWork')}
      </button>
    </div>
  )
}
