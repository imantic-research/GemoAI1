import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Ban, Download, ImageOff, Maximize2 } from '../base/lucideMood.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import {
  type ReplyView,
  type Source,
  type Step,
} from '../../services/chat/view.js'
import { SquaresLoader } from '@/components/ui/squares-loader.js'
import { TextShimmer } from '@/components/ui/TextShimmer.js'
import { InteractiveProvider } from './InteractiveCards.js'
import { ActivityTimeline } from './timeline/ActivityTimeline.js'
import { useAgentLiveStatus } from './timeline/agentLiveStatus.js'
import { getActiveModelEffort } from '../../services/providers/store.js'
import { useChatStore } from '../../services/chat/store/index.js'
import styles from './ReplyArea.module.css'

export const ReplyArea = memo(function ReplyArea({
  message,
  view,
  streaming,
  hasResponse,
  sessionId,
}: {
  message: AssistantMessage
  view: ReplyView
  streaming: boolean
  hasResponse: boolean
  sessionId: string
}) {
  const t = useTranslate()
  const sessionMode = useChatStore(
    (state) =>
      state.sessions.find((summary) => summary.id === sessionId)?.mode ??
      (state.sessionCache[sessionId] as { mode?: 'chat' | 'agent' } | undefined)?.mode
  )
  const liveStatus = useAgentLiveStatus(sessionId, streaming, view.steps)
  const variant: 'chat' | 'agent' = sessionMode === 'agent' || view.steps.length > 0 ? 'agent' : 'chat'
  if (view.steps.length === 0) {
    if (!streaming) {
      return null
    }
    return (
      <div className={styles.area}>
        <div className={clsx('flex items-center gap-2 text-sm text-muted-foreground')}>
          <SquaresLoader />
          <TextShimmer className="max-w-full truncate" text={liveStatus.title} active />
        </div>
      </div>
    )
  }
  const hasThinking = message.thinking === true
  const thinkingReason = (() => {
    const effort = hasThinking ? getActiveModelEffort() : undefined
    const sessionMode =
      useChatStore.getState().sessions.find((summary) => summary.id === sessionId)?.mode ??
      useChatStore.getState().sessionCache[sessionId]?.mode
    const agentMode = sessionMode === 'agent' || view.steps.some((step) => step.type !== 'thinking')
    const base = agentMode ? t('thinkingReasonAgent') : t('thinkingReasonChat')
    if (!effort) {
      return base
    }
    const effortKey =
      effort === 'minimal'
        ? 'modelEffortMinimal'
        : effort === 'low'
          ? 'modelEffortLow'
          : effort === 'medium'
            ? 'modelEffortMedium'
            : 'modelEffortHigh'
    return `${base} · ${t(effortKey)}`
  })()
  return (
    <InteractiveProvider sessionId={sessionId} messageId={message.id}>
      <div className={styles.area}>
        {}
        <ActivityTimeline
          steps={view.steps}
          streaming={streaming}
          variant={variant}
          liveTitle={liveStatus.title}
          thinkingReason={hasThinking ? thinkingReason : undefined}
          messageId={message.id}
          sessionId={sessionId}
          outcome={message.error ? 'failed' : message.status === 'stopped' ? 'cancelled' : undefined}
          renderPassThrough={(step: Step) => (
            <StepItem
              step={step}
              message={message}
              sources={view.sources}
              streaming={streaming}
              sessionId={sessionId}
            />
          )}
        />
        {}
        {}
        {hasResponse ? (
          <div className={styles.dividerRow}>
            {sessionMode === 'agent' ? <AnswerStar active={streaming} /> : null}
            <div className={styles.areaDivider} aria-hidden />
          </div>
        ) : null}
      </div>
    </InteractiveProvider>
  )
})

const AnswerStar = ({ active }: { active: boolean }) => (
  <span className={clsx(styles.answerStar, active && styles.answerStarLive)} aria-hidden>
    <svg viewBox="0 0 20 20">
      <path
        d="M10 2.4v15.2M2.4 10h15.2M4.6 4.6l10.8 10.8M15.4 4.6L4.6 15.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  </span>
)

const StepItem = ({
  step,
  message,
  streaming,
  sessionId,
}: {
  step: Step
  message: AssistantMessage
  sources: Source[]
  streaming: boolean
  sessionId: string
}) => {
  switch (step.type) {
    case 'plan':
      return null
    case 'image':
      return <ImageCard step={step} message={message} streaming={streaming} sessionId={sessionId} />
    default:
      return null
  }
}

const ImageViewer = ({
  url,
  prompt,
  onClose,
}: {
  url: string
  prompt: string
  onClose: () => void
}) => {
  const t = useTranslate()
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = ''
    }
  }, [onClose])
  const download = () => {
    const link = document.createElement('a')
    link.href = url
    link.download = 'gemo-image.png'
    link.target = '_blank'
    link.rel = 'noreferrer'
    link.click()
  }
  return createPortal(
    <div className={styles.imageViewer} role="dialog" aria-modal="true" aria-label={prompt || 'AI image'} onClick={onClose}>
      <div className={styles.imageViewerBar}>
        <IconButton
          icon={<IconCloseOutline16 />}
          tooltip={t('close')}
          onClick={onClose}
        />
        {}
        <IconButton
          icon={<Download size={16} strokeWidth={1.8} />}
          tooltip={t('imageDownloadAction')}
          onClick={download}
        />
      </div>
      <img className={styles.imageViewerImg} src={url} alt={prompt || 'AI generated image'} onClick={(event) => event.stopPropagation()} />
    </div>,
    document.body,
  )
}

const ImageCard = ({
  step,
  message,
}: {
  step: Extract<Step, { type: 'image' }>
  message: AssistantMessage
  streaming: boolean
  sessionId: string
}) => {
  const t = useTranslate()
  const block = step.block
  const hasUrl = block.image.url !== ''
  const [viewerOpen, setViewerOpen] = useState(false)
  const failed = !hasUrl && (block.failed === true || message.error != null)
  const cancelled = !hasUrl && !failed && message.status === 'stopped'

  if (hasUrl) {
    return (
      <figure className={styles.imageCard}>
        <button
          type="button"
          className={styles.imageRevealButton}
          aria-label={t('imageViewerOpen')}
          onClick={() => setViewerOpen(true)}
        >
          <img
            className={styles.image}
            src={block.image.url}
            alt={block.image.prompt || 'AI generated image'}
            loading="lazy"
          />
          <span className={styles.imageHoverHint} aria-hidden>
            <Maximize2 size={15} strokeWidth={1.8} />
          </span>
        </button>
        {viewerOpen ? (
          <ImageViewer
            url={block.image.url}
            prompt={block.image.prompt}
            onClose={() => setViewerOpen(false)}
          />
        ) : null}
      </figure>
    )
  }

  if (failed || cancelled) {
    return (
      <figure className={clsx(styles.imageCard, styles.imageIssueCard)} aria-live="polite">
        <span className={styles.imageIssueIcon} aria-hidden>
          {failed ? <ImageOff size={15} strokeWidth={1.8} /> : <Ban size={15} strokeWidth={1.8} />}
        </span>
        <span className={styles.imageIssueText}>
          {failed ? t('imageFailed') : t('imageCancelled')}
        </span>
      </figure>
    )
  }

  return (
    <figure className={styles.imageCard} aria-live="polite">
      <div className={styles.imageCanvas}>
        <span className={clsx(styles.imageGlow, styles.imageGlowA)} aria-hidden />
        <span className={clsx(styles.imageGlow, styles.imageGlowB)} aria-hidden />
        <span className={styles.imageShimmer} aria-hidden />
        <span className={styles.imagePendingBody}>
          <span className={styles.imagePendingTitle}>{t('imageCreating')}</span>
          <span className={styles.imagePendingHint}>{t('imageCreatingHint')}</span>
          <span className={styles.imageDots} aria-hidden>
            {[0, 1, 2].map((index) => (
              <span
                key={index}
                className={styles.imageDot}
                style={{ animationDelay: `${index * 0.22}s` }}
              />
            ))}
          </span>
        </span>
      </div>
    </figure>
  )
}
