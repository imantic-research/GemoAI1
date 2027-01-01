import { useState } from 'react'
import { GitCommitVertical } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import styles from './ChatEventSeparator.module.css'

export const SessionCompactedSeparator = ({
  compacted,
}: {
  compacted: NonNullable<AssistantMessage['compacted']>
}) => {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const hasSummary = Boolean(compacted.summary && compacted.summary.trim().length > 0)

  return (
    <div className={styles.wrap} data-event-separator="compacted">
      <div className={styles.divider} role="separator">
        <span className={styles.hairline} aria-hidden />
        {hasSummary ? (
          <button
            type="button"
            className={styles.labelBtn}
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            title={t('sessionCompactedSummaryHint')}
          >
            {t('sessionCompactedSeparator', { count: String(compacted.rounds) })}
          </button>
        ) : (
          <span className={styles.label}>
            {t('sessionCompactedSeparator', { count: String(compacted.rounds) })}
          </span>
        )}
        <span className={styles.hairline} aria-hidden />
      </div>
      {hasSummary && expanded ? (
        <div className={styles.summaryCard} dir="auto">
          {compacted.summary}
        </div>
      ) : null}
    </div>
  )
}

export const MemorySavedSeparator = ({
  memorySaved,
}: {
  memorySaved: NonNullable<AssistantMessage['memorySaved']>
}) => {
  const t = useTranslate()
  const label =
    memorySaved.count > 1
      ? t('memorySavedSeparatorMany', { count: String(memorySaved.count) })
      : t('memorySavedSeparator')

  return (
    <div className={styles.wrap} data-event-separator="memory">
      <div className={styles.divider} role="separator" aria-label={label}>
        <span className={styles.hairline} aria-hidden />
        <span className={styles.label}>{label}</span>
        <span className={styles.hairline} aria-hidden />
      </div>
    </div>
  )
}

/** Crisp full-width hairline divider for model switches (e.g. "Switched to Nova 3 Max"). */
export const ModelSwitchSeparator = ({
  modelName,
  label,
}: {
  modelName?: string
  label?: string
}) => {
  const text = label ?? (modelName ? `Switched to ${modelName}` : '')
  if (!text) return null
  return (
    <div className={styles.wrap} data-event-separator="model-switch">
      <div className={styles.divider} role="separator" aria-label={text}>
        <span className={styles.hairline} aria-hidden />
        <span className={styles.label}>{text}</span>
        <span className={styles.hairline} aria-hidden />
      </div>
    </div>
  )
}

/** Hairline checkpoint divider with commit node icon and optional Restore action. */
export const CheckpointSeparator = ({
  label = 'Checkpoint',
  actionLabel = 'Restore',
  onRestore,
}: {
  label?: string
  actionLabel?: string
  onRestore?: () => void
}) => (
  <div className={styles.wrap} data-event-separator="checkpoint">
    <div className={styles.divider} role="separator" aria-label={label}>
      <span className={styles.hairline} aria-hidden />
      <span className={styles.checkpointGroup}>
        <span className={styles.checkpointIcon} aria-hidden>
          <GitCommitVertical size={15} strokeWidth={1.7} />
        </span>
        <span className={styles.checkpointLabel}>{label}</span>
        {onRestore ? (
          <button type="button" className={styles.restoreBtn} onClick={onRestore}>
            {actionLabel}
          </button>
        ) : null}
      </span>
      <span className={styles.hairline} aria-hidden />
    </div>
  </div>
)
