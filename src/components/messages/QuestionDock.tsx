import { memo, useEffect, useRef, useState } from 'react'
import { useInteractiveState, type InteractiveSpec } from '../../services/chat/interactive.js'
import { cardKey, InteractiveCards, InteractiveProvider } from './InteractiveCards.js'
import styles from './QuestionDock.module.css'

/** v2.22 — مدة انهيار الحوض بعد الجواب: البطاقة تتلاشى وينسدل ارتفاع
 *  الحوض إلى صفر فيرفع صندوق الإرسال مكانها بانتقال واحد منساب. */
const DOCK_EXIT_MS = 300

/**
 * QuestionDock — v2.22 (Mistral Le Chat reference): the live question card is
 * docked above the composer, never inside the answer text. It rises out of
 * the send box on entry, and when the answer is sent the card fades while the
 * dock collapses its measured height — the composer glides up in one motion.
 */
export const QuestionDock = memo(function QuestionDock({
  sessionId,
  messageId,
  spec,
}: {
  sessionId: string
  messageId: string
  spec: InteractiveSpec
}) {
  const key = cardKey(messageId, spec)
  const done = useInteractiveState((state) => state.cards[key]?.done === true)
  const [exitHeight, setExitHeight] = useState<number | null>(null)
  const innerRef = useRef<HTMLDivElement | null>(null)
  const doneRef = useRef(done)

  /* The answered card plays one exit pass: snapshot the height, animate the
     collapse, then unmount for good. */
  useEffect(() => {
    if (!done || doneRef.current) {
      return
    }
    doneRef.current = true
    setExitHeight(innerRef.current?.offsetHeight ?? 0)
    const timer = window.setTimeout(() => setExitHeight(null), DOCK_EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [done])

  if (done && exitHeight === null) {
    return null
  }

  return (
    <div
      className={exitHeight !== null ? styles.dockExit : styles.dock}
      style={exitHeight !== null ? ({ '--exit-h': `${exitHeight}px` } as React.CSSProperties) : undefined}
      data-testid="question-dock"
    >
      <div ref={innerRef}>
        <InteractiveProvider sessionId={sessionId} messageId={messageId}>
          <InteractiveCards spec={spec} loading={false} docked exiting={exitHeight !== null} />
        </InteractiveProvider>
      </div>
    </div>
  )
})
