import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import { DecorativeSeparator } from '../base/DecorativeSeparator.js'
import styles from './ChatEventSeparator.module.css'

export const SessionCompactedSeparator = ({
  compacted,
}: {
  compacted: NonNullable<AssistantMessage['compacted']>
}) => {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const hasSummary = Boolean(compacted.summary && compacted.summary.trim().length > 0)
  const label = t('sessionCompactedSeparator', { count: String(compacted.rounds) })

  return (
    <div className={styles.wrap} data-event-separator="compacted">
      <DecorativeSeparator
        variant="wavy"
        tone="muted"
        label={label}
        onClick={hasSummary ? () => setExpanded((value) => !value) : undefined}
        expanded={hasSummary ? expanded : undefined}
        title={hasSummary ? t('sessionCompactedSummaryHint') : undefined}
      />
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
      <DecorativeSeparator variant="dashed" tone="muted" label={label} />
    </div>
  )
}

/** Neutral gray zigzag divider for model switches (e.g. "Switched to Nova 3 Max"). */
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
      <DecorativeSeparator variant="zigzag" tone="accent" label={text} />
    </div>
  )
}
