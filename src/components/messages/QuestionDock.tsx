import { memo } from 'react'
import type { InteractiveSpec } from '../../services/chat/interactive.js'
import { InteractiveCards, InteractiveProvider } from './InteractiveCards.js'
import styles from './QuestionDock.module.css'

/**
 * QuestionDock — v2.19 (Mistral Vibe reference): the live question card is
 * docked above the composer, never inside the answer text. It rises out of
 * the send box and keeps every control reachable while the chat scrolls.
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
  return (
    <div className={styles.dock} data-testid="question-dock">
      <InteractiveProvider sessionId={sessionId} messageId={messageId}>
        <InteractiveCards spec={spec} loading={false} docked />
      </InteractiveProvider>
    </div>
  )
})
