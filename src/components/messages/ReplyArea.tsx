import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Ban, Download, ImageOff, Maximize2, RefreshCw } from 'lucide-react'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import {
  type ReplyView,
  type Source,
  type Step,
} from '../../services/chat/view.js'
import { SquaresLoader } from '@/components/ui/squares-loader.js'
import { ShineText } from '@/components/ui/ShineText.js'
import { InteractiveProvider } from './InteractiveCards.js'
import { ActivityTimeline } from '../agent/trace/ActivityTimeline.js'
import { useAgentLiveStatus } from '../agent/trace/agentLiveStatus.js'
import { AgentTracePlan } from '../agent/trace/AgentTracePlan.js'
import { ConnectionAppIcon } from '../settings/connectionIcons.js'
import { getAppDefinition, type ConnectionApp } from '../../services/integrations/appConnections.js'
import { openPage } from '../../services/nav.js'
import { getActiveModelEffort } from '../../services/providers/store.js'
import { regenerateImage, useImageRegen, useChatStore } from '../../services/chat/store/index.js'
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
          <ShineText className="max-w-full truncate">{liveStatus.title}</ShineText>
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

const PluginAuthCard = ({ app, tool }: { app: string; tool: string }) => {
  const t = useTranslate()
  const connectionApp = app as ConnectionApp
  const definition = getAppDefinition(connectionApp)
  return (
    <div className={styles.pluginAuthCard} role="alert">
      <span className={styles.pluginAuthIcon}>
        <ConnectionAppIcon app={connectionApp} />
      </span>
      <div className={styles.pluginAuthText}>
        <span className={styles.pluginAuthTitle}>{t('pluginsAuthCardTitle', { app: t(definition.nameKey) })}</span>
        <span className={styles.pluginAuthBody}>{t('pluginsAuthCardBody', { app: t(definition.nameKey) })}</span>
        {tool ? <span className={styles.pluginAuthTool}>{tool}</span> : null}
      </div>
      <button type="button" className={styles.pluginAuthButton} onClick={() => openPage('plugins')}>
        {t('pluginsAuthCardOpen')}
      </button>
    </div>
  )
}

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
      return <AgentTracePlan step={step.block} sessionId={sessionId} isLast={false} />
    case 'plugin_auth':
      return <PluginAuthCard app={step.block.app} tool={step.block.tool} />
    case 'image':
      return <ImageCard step={step} message={message} streaming={streaming} sessionId={sessionId} />
    default:
      return null
  }
}

const IMAGE_SUGGESTION_RULES: {
  test: RegExp
  suggestions: { id: string; instruction: string }[]
}[] = [
  {
    test: /\b(portrait|face|man|woman|person|boy|girl|model|avatar|customer|user)\b|وجه|شخص|فتاة|بورتريه|إنسان|صورة شخصية/i,
    suggestions: [
      { id: 'closeup', instruction: 'tight close-up portrait shot, shallow depth of field, facial details sharp and faithful' },
      { id: 'background', instruction: 'replace the background with a clean softly-blurred studio backdrop, subject unchanged and centered' },
      { id: 'studio', instruction: 'professional studio lighting on the subject, crisp detail, neutral color grade' },
    ],
  },
  {
    test: /\b(cat|dog|animal|bird|owl|lion|horse|pet|kitten|puppy)\b|قطة|قط|كلب|أسد|حيوان|طائر|بومة/i,
    suggestions: [
      { id: 'closeup', instruction: 'tight close-up of the animal, fur texture ultra-detailed, eyes sharp and expressive' },
      { id: 'background', instruction: 'replace the background with a soft natural bokeh scene, the animal unchanged and prominent' },
      { id: 'playful', instruction: 'playful warm tone, gentle rim light, lively composition' },
    ],
  },
  {
    test: /\b(logo|icon|badge|emblem|app icon|brand)\b|شعار|أيقونة|ايقونة|لوجو/i,
    suggestions: [
      { id: 'flat', instruction: 'convert to a clean flat vector-style version, minimal shapes, no gradients' },
      { id: 'mono', instruction: 'monochrome single-color version, pure black on transparent-looking white' },
      { id: 'rounded', instruction: 'modern rounded app-icon style with soft inner shadow and subtle depth' },
    ],
  },
  {
    test: /\b(landscape|sunset|mountain|nature|city|forest|sea|sky|scenery)\b|منظر|طبيعة|جبال|غروب|مدينة|بحر/i,
    suggestions: [
      { id: 'golden', instruction: 'golden hour lighting, warm sun glow, dramatic sky' },
      { id: 'wide', instruction: 'ultra-wide cinematic composition, deep perspective, atmospheric haze' },
      { id: 'vivid', instruction: 'richer vivid color grade, higher dynamic range, crystal clarity' },
    ],
  },
]

const UNIVERSAL_SUGGESTIONS: { id: string; instruction: string }[] = [
  { id: 'hd', instruction: 'enhance resolution and overall detail, ultra-sharp, high definition' },
  { id: 'cinematic', instruction: 'cinematic lighting, dramatic soft shadows, film-like color grading' },
  { id: 'vibrant', instruction: 'vibrant saturated colors, balanced contrast' },
  { id: 'square', instruction: 'recompose as a perfectly centered square 1:1 composition' },
]

const imageEditSuggestions = (prompt: string): { id: string; instruction: string }[] => {
  const picked: { id: string; instruction: string }[] = []
  for (const rule of IMAGE_SUGGESTION_RULES) {
    if (rule.test.test(prompt)) {
      for (const suggestion of rule.suggestions) {
        if (picked.length < 3 && !picked.some((item) => item.id === suggestion.id)) {
          picked.push(suggestion)
        }
      }
      if (picked.length >= 3) {
        break
      }
    }
  }
  for (const suggestion of UNIVERSAL_SUGGESTIONS) {
    if (picked.length >= 4) {
      break
    }
    if (!picked.some((item) => item.id === suggestion.id)) {
      picked.push(suggestion)
    }
  }
  return picked.slice(0, 4)
}

const ImageViewer = ({
  url,
  prompt,
  suggestions,
  onApplySuggestion,
  onClose,
}: {
  url: string
  prompt: string
  suggestions: { id: string; instruction: string }[]
  onApplySuggestion: (instruction: string) => void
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
      <div className={styles.imageViewerChips} onClick={(event) => event.stopPropagation()}>
        {suggestions.map((suggestion) => (
          <button
            key={suggestion.id}
            type="button"
            className={styles.imageSuggestionChip}
            onClick={() => onApplySuggestion(suggestion.instruction)}
          >
            {t(`imageSuggestion_${suggestion.id}` as TranslationKey)}
          </button>
        ))}
      </div>
    </div>,
    document.body,
  )
}

const ImageCard = ({
  step,
  message,
  sessionId,
}: {
  step: Extract<Step, { type: 'image' }>
  message: AssistantMessage
  streaming: boolean
  sessionId: string
}) => {
  const t = useTranslate()
  const block = step.block
  const regenRunning = useImageRegen(
    (state) => Boolean(state.running[`${message.id}:${step.key}`])
  )
  const hasUrl = block.image.url !== ''
  const [viewerOpen, setViewerOpen] = useState(false)
  const [activeSuggestion, setActiveSuggestion] = useState<string | null>(null)
  const queued = !hasUrl && block.startedAt == null && !regenRunning
  const failed = !hasUrl && (block.failed === true || message.error != null)
  const cancelled = !hasUrl && !failed && message.status === 'stopped'

  const suggestions = useMemo(
    () => (hasUrl ? imageEditSuggestions(block.image.prompt) : []),
    [hasUrl, block.image.prompt]
  )

  const applySuggestion = (id: string, instruction: string) => {
    if (activeSuggestion) {
      return
    }
    setActiveSuggestion(id)
    setViewerOpen(false)
    void regenerateImage(sessionId, message.id, step.key, instruction).finally(() => {
      setActiveSuggestion(null)
    })
  }

  if (hasUrl) {
    const regenerating = activeSuggestion !== null || regenRunning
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
        {}
        {regenerating ? (
          <span className={styles.imageEditPending} aria-live="polite">
            <span className={styles.imageEditPendingBar} />
          </span>
        ) : null}
        {viewerOpen ? (
          <ImageViewer
            url={block.image.url}
            prompt={block.image.prompt}
            suggestions={suggestions}
            onApplySuggestion={(instruction) => {
              const target = suggestions.find((item) => item.instruction === instruction)
              applySuggestion(target?.id ?? 'custom', instruction)
            }}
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
        <button
          type="button"
          className={styles.imageRetryAction}
          disabled={regenRunning}
          onClick={() => void regenerateImage(sessionId, message.id, step.key)}
        >
          <RefreshCw size={13} strokeWidth={1.8} aria-hidden />
          {t('imageRetryAction')}
        </button>
      </figure>
    )
  }

  return (
    <figure className={styles.imageCard} aria-live="polite">
      <div className={styles.imageCanvas}>
        {}
        <span className={clsx(styles.imageGlow, styles.imageGlowA)} aria-hidden />
        <span className={clsx(styles.imageGlow, styles.imageGlowB)} aria-hidden />
        {}
        <span className={styles.imageShimmer} aria-hidden />
        <span className={styles.imagePendingBody}>
          <span className={styles.imagePendingTitle}>
            {queued ? t('imageQueued') : t('imageCreating')}
          </span>
          <span className={styles.imagePendingHint}>
            {queued ? t('imageQueuedHint') : t('imageCreatingHint')}
          </span>
          {}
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
