import { useMemo } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import type { Session } from '../../services/chat/types.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { answerMarkdownOf } from '../../services/chat/view.js'
import { pendingQuestionSpecsOf, useInteractiveState } from '../../services/chat/interactive.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { cardKey } from '../messages/InteractiveCards.js'
import { QuestionDock } from '../messages/QuestionDock.js'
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
  const cardsState = useInteractiveState((state) => state.cards)
  const lastAssistant = useMemo(() => {
    const messages = getVisibleMessages(session)
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (message.role === 'assistant') {
        return message
      }
    }
    return null
  }, [session])
  /* v2.19 — the newest reply's question card lives in the dock above the
     composer; the answer text never carries a duplicate. */
  const lastSpecs = useMemo(() => {
    if (!lastAssistant || lastAssistant.role !== 'assistant') {
      return [] as ReturnType<typeof pendingQuestionSpecsOf>
    }
    // Only the answer markdown is needed here. Building the full reply view
    // (timeline, sources, citation registry) duplicated AssistantMessage's
    // work on every streaming flush of a long reply.
    // v3.10 — settled replies without a model fence fall back to the prose-ask
    // safety net, so a question asked as plain text still becomes the card.
    return pendingQuestionSpecsOf(answerMarkdownOf(lastAssistant), {
      allowProse: lastAssistant.status === 'done',
    })
  }, [lastAssistant])
  const pending = useMemo(() => {
    if (!lastAssistant || lastSpecs.length === 0) {
      return null
    }
    for (let index = lastSpecs.length - 1; index >= 0; index -= 1) {
      const spec = lastSpecs[index]
      const key = cardKey(lastAssistant.id, spec)
      if (!cardsState[key]?.done) {
        return { messageId: lastAssistant.id, key, spec }
      }
    }
    return null
  }, [lastAssistant, lastSpecs, cardsState])
  /* v2.21 — الحوض هو السطح الوحيد للبطاقة النشطة: النسخة المضمنة داخل نص
     الإجابة حُذفت من العارض، فلا حاجة لسياق إخفاء بعد اليوم. */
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
            {/* v2.19 — Question dock: the live question card rises out of the
                composer here, above the send box. */}
            {pending ? (
              <QuestionDock sessionId={session.id} messageId={pending.messageId} spec={pending.spec} />
            ) : null}
            {/* v0.7.1 (user: «كلمة AI-generated for... التي تظهر في الشات زيلها») —
                سطر التنويه أسفل الصندوق أُزيل من شاشة المحادثة كلياً. */}
            <ChatInput sessionId={session.id} />
          </div>
        }
      />
    </div>
  )
}
