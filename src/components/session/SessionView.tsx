import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import type { Session } from '../../services/chat/types.js'
import { getPersona } from '../../services/tools/personas.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { MobileHeader } from './MobileHeader.js'
import { ModelSelectorTop } from './ModelSelectorTop.js'
import styles from './SessionView.module.css'

export const SessionView = ({
  session,
  streaming,
}: {
  session: Session
  streaming: boolean
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const title = session.title || t('untitledChat')
  const persona = session.mode === 'agent' ? getPersona(session.agentId) : undefined
  return (
    <div className={styles.view}>
      {isMobile ? (
        <MobileHeader title={title} />
      ) : (
        <div className={styles.header}>
          {}
          <ModelSelectorTop />
          {persona ? (
            <span className={styles.agentBadge} title={persona.name}>
              <img className={styles.agentBadgeAvatar} src={persona.avatar} alt="" />
              <span className={styles.agentBadgeName}>{persona.name}</span>
            </span>
          ) : null}
          <div className={styles.headerActions}>
          </div>
        </div>
      )}
      <MessageList
        session={session}
        streaming={streaming}
        footer={
          <div className={styles.inputContainer}>
            {/* الجولة 13 — لسان «Stop generating» العائم حُذف (أمر «اول شي هذه زيله
                Stop generating»): زر الإيقاف الحقيقي يعيش داخل الصندوق نفسه،
                ومفتاح Esc يوقف البث من ChatInput مباشرة */}
            {/* v0.7.1 (user: «كلمة AI-generated for... التي تظهر في الشات زيلها») —
                سطر التنويه أسفل الصندوق أُزيل من شاشة المحادثة كلياً. */}
            <ChatInput sessionId={session.id} />
          </div>
        }
      />
    </div>
  )
}
