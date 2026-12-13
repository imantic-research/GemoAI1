import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import type { Session } from '../../services/chat/types.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { MobileHeader } from './MobileHeader.js'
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
  return (
    <div className={styles.view}>
      {isMobile ? <MobileHeader title={title} /> : null}
      {/* R11 — منتقي النموذج انتقل إلى داخل صندوق الكتابة بجوار زر «+»
          (أمر «حطه بي دقه جنب +»): رأس الجلسة لم يبق فيه عناصر فأُزيل،
          والاختيار صار في مكان واحد موحّد مكتبيًا وجواليًا. */}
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
