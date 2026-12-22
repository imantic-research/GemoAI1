import { useTranslate, type TranslationKey } from '../../i18n/index.js'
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
import { Loader } from '@/components/ui/loader.js'
import { TextShimmer } from '@/components/ui/TextShimmer.js'
import { InteractiveProvider } from './InteractiveCards.js'
import { ActivityTimeline } from './timeline/ActivityTimeline.js'
import { useToolLiveStatus } from './timeline/toolLiveStatus.js'
import { getActiveModelEffort } from '../../services/providers/store.js'
import { EFFORT_LEVEL_KEYS } from '../../services/reasoning/capabilities.js'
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
  const snapshotThinking = message.requestSnapshot?.thinking
  const hasThinking = (snapshotThinking ?? message.thinking) === true
  const liveStatus = useToolLiveStatus(sessionId, streaming, view.steps, hasThinking)
  const variant: 'compact' | 'full' = view.steps.length > 0 ? 'full' : 'compact'
  const thinkingReason = (() => {
    // Use this message's own effort snapshot; never the model's current
    // selection, which would relabel every older reply when the user changes it.
    const effort = hasThinking
      ? (message.requestSnapshot?.effort ?? (streaming ? getActiveModelEffort() : undefined))
      : undefined
    const toolsWork = view.steps.some((step) => step.type !== 'thinking')
    const base = toolsWork ? t('thinkingReasonToolWork') : t('thinkingReasonChat')
    if (!effort) {
      return base
    }
    return `${base} · ${t(EFFORT_LEVEL_KEYS[effort] as TranslationKey)}`
  })()
  const lastStep = view.steps.at(-1)
  const isThinkingActive =
    hasThinking &&
    !hasResponse &&
    (view.steps.length === 0 || lastStep?.type === 'thinking')
  const loaderColor = isThinkingActive ? '#ef4444' : '#f97316'
  const loaderShape = isThinkingActive ? 'swirl' : 'sphere'
  const liveRowLabel = hasResponse ? t('messageResponding') : liveStatus.title

  if (view.steps.length === 0 && !streaming) {
    return null
  }

  return (
    <InteractiveProvider sessionId={sessionId} messageId={message.id}>
      <div className={styles.area}>
        {view.steps.length > 0 ? (
          <ActivityTimeline
            steps={view.steps}
            streaming={streaming}
            variant={variant}
            liveTitle={liveStatus.title}
            thinkingEnabled={hasThinking}
            thinkingReason={hasThinking ? thinkingReason : undefined}
            messageId={message.id}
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
        ) : null}
        {streaming ? (
          <div className={styles.liveRow} aria-live="polite" data-phase={isThinkingActive ? 'thinking' : 'responding'}>
            <Loader
              size="sm"
              width={20}
              height={20}
              shape={loaderShape}
              variant="dither"
              speed={isThinkingActive ? 1.2 : 1.05}
              color={loaderColor}
              aria-label={liveRowLabel}
              className={styles.liveOrb}
            />
            <TextShimmer className={styles.liveLabel} text={liveRowLabel} active />
            {hasThinking && !hasResponse ? (
              <>
                <span className={styles.liveDot} aria-hidden>
                  ·
                </span>
                <span className={styles.liveReason}>{thinkingReason}</span>
              </>
            ) : null}
          </div>
        ) : null}
        {view.steps.length > 0 && hasResponse ? (
          <div className={styles.dividerRow}>
            <div className={styles.areaDivider} aria-hidden />
          </div>
        ) : null}
      </div>
    </InteractiveProvider>
  )
})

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
