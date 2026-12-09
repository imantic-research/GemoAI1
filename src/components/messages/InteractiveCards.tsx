import { createContext, memo, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { ChevronLeft, ChevronRight, Pencil } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import {
  composeInteractiveReply,
  composeQuestionnaireReply,
  getCardState,
  isQuestionnaireSpec,
  markCardDone,
  setCardAnswers,
  setCardCustomText,
  setCardSelection,
  useInteractiveState,
  type InteractiveSpec,
} from '../../services/chat/interactive.js'
import { setDraftText } from '../../services/chat/drafts.js'
import { sendMessage, useChatStore } from '../../services/chat/store/index.js'
import { Button } from '../base/Button.js'
import styles from './InteractiveCards.module.css'

export const InteractiveContext = createContext<{ sessionId: string; messageId: string } | null>(null)

export const InteractiveProvider = ({
  sessionId,
  messageId,
  children,
}: {
  sessionId: string
  messageId: string
  children: ReactNode
}) => {
  const value = useMemo(() => ({ sessionId, messageId }), [sessionId, messageId])
  return <InteractiveContext.Provider value={value}>{children}</InteractiveContext.Provider>
}

const cardKey = (messageId: string, spec: InteractiveSpec): string => {
  let hash = 0
  const seed = `${spec.kind}:${spec.question}:${spec.options.map((option) => option.id).join(',')}`
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) | 0
  }
  return `${messageId}:${Math.abs(hash).toString(36)}`
}

const KIND_BADGE: Partial<
  Record<InteractiveSpec['kind'], { key: 'interactiveKindPermission' | 'interactiveKindPlan' | 'interactiveKindClarify'; tone: 'danger' | 'brand' }>
> = {
  permission: { key: 'interactiveKindPermission', tone: 'danger' },
  plan: { key: 'interactiveKindPlan', tone: 'brand' },
  clarify: { key: 'interactiveKindClarify', tone: 'brand' },
}

export const InteractiveCards = memo(function InteractiveCards({
  spec,
  loading,
}: {
  spec: InteractiveSpec
  loading: boolean
}) {
  const t = useTranslate()
  const context = useContext(InteractiveContext)
  const key = context ? cardKey(context.messageId, spec) : 'preview'
  const ownState = useInteractiveState((state) => state.cards[key])
  const busy = useChatStore((state) => (context ? state.streaming[context.sessionId] !== undefined : false))
  const [sentFlash, setSentFlash] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)
  const [page, setPage] = useState(0)
  useEffect(() => {
    if (!sentFlash) {
      return
    }
    const timer = window.setTimeout(() => setSentFlash(false), 1600)
    return () => window.clearTimeout(timer)
  }, [sentFlash])

  const state = ownState ?? getCardState(key)
  const selected = state.selected
  const disabled = loading || busy || state.done || !context

  const questionnaire = isQuestionnaireSpec(spec)
  const questions = spec.questions ?? []
  const pageCount = questions.length
  const safePage = Math.min(page, Math.max(0, pageCount - 1))
  const answers =
    state.answers.length === questions.length ? state.answers : questions.map(() => '')
  const hasAnyAnswer = answers.some((answer) => answer.trim().length > 0)
  const setAnswer = (index: number, value: string) => {
    const next = [...answers]
    next[index] = value
    setCardAnswers(key, next)
  }

  useEffect(() => {
    if (ownState || disabled) {
      return
    }
    if (spec.kind === 'permission' || spec.kind === 'plan') {
      return
    }
    const recommended = spec.options.find((option) => option.recommended)
    if (recommended) {
      setCardSelection(key, [recommended.id])
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: string) => {
    if (disabled) {
      return
    }
    if (spec.multi) {
      setCardSelection(key, selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id])
    } else {
      setCardSelection(key, selected.includes(id) ? [] : [id])
    }
  }

  const send = (skipped: boolean, intoInput = false) => {
    if (!context || disabled) {
      return
    }
    if (questionnaire) {
      if (!skipped && !hasAnyAnswer) {
        return
      }
      const reply = composeQuestionnaireReply(questions, answers, skipped)
      if (intoInput) {
        setDraftText(context.sessionId, reply)
        const textarea = document.querySelector<HTMLTextAreaElement>('textarea[data-chat-input]')
        textarea?.focus({ preventScroll: true })
        return
      }
      setDraftText(context.sessionId, reply)
      if (sendMessage(context.sessionId)) {
        markCardDone(key, [], '', answers)
        setSentFlash(true)
      }
      return
    }
    if (!skipped && selected.length === 0 && !state.custom.trim()) {
      return
    }
    const reply = composeInteractiveReply(spec, selected, state.custom, skipped)
    if (intoInput) {
      setDraftText(context.sessionId, reply)
      const textarea = document.querySelector<HTMLTextAreaElement>('textarea[data-chat-input]')
      textarea?.focus({ preventScroll: true })
      return
    }
    setDraftText(context.sessionId, reply)
    if (sendMessage(context.sessionId)) {
      markCardDone(key, selected, state.custom)
      setSentFlash(true)
    }
  }

  useEffect(() => {
    if (disabled || spec.options.length === 0) {
      return
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.key === 'Enter') {
        if (selected.length > 0 || state.custom.trim()) {
          event.preventDefault()
          send(false)
        }
        return
      }
      const index = Number(event.key) - 1
      if (!Number.isInteger(index) || index < 0 || index >= spec.options.length) {
        return
      }
      toggle(spec.options[index].id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [disabled, spec.multi, spec.options, key, selected, state.custom])

  const badge = KIND_BADGE[spec.kind]
  const chosenTitles = useMemo(
    () => spec.options.filter((option) => selected.includes(option.id)).map((option) => option.title),
    [spec.options, selected]
  )

  if (state.done) {
    const summary = questionnaire
      ? answers.map((answer) => answer.trim()).filter(Boolean).join(' · ') || t('interactiveSkipped')
      : chosenTitles.join(' · ')
    return (
      <div className={clsx(styles.card, styles.dismissed)} data-testid="interactive-answered">
        <span className={styles.answeredIcon} aria-hidden>
          ✓
        </span>
        <span className={styles.answeredText}>
          {t('interactiveAnswered', { answer: summary || t('interactiveSkipped') })}
        </span>
      </div>
    )
  }

  if (questionnaire) {
    const question = questions[safePage] ?? ''
    return (
      <div className={styles.card} data-testid={`interactive-${spec.kind}`}>
        <div className={styles.header}>
          <div className={styles.question}>{spec.question}</div>
          <div className={styles.metaRow}>
            {badge ? <span className={clsx(styles.kindBadge, styles[badge.tone])}>{t(badge.key)}</span> : null}
            {pageCount > 1 ? (
              <span className={styles.pager}>
                <button
                  type="button"
                  className={clsx(styles.pagerBtn, styles.pagerPrev)}
                  aria-label={t('interactivePrevQuestion')}
                  disabled={disabled || safePage === 0}
                  onClick={() => setPage((value) => Math.max(0, value - 1))}
                >
                  <ChevronLeft size={15} strokeWidth={1.8} />
                </button>
                <span className={styles.pagerCount}>{safePage + 1} / {pageCount}</span>
                <button
                  type="button"
                  className={clsx(styles.pagerBtn, styles.pagerNext)}
                  aria-label={t('interactiveNextQuestion')}
                  disabled={disabled || safePage >= pageCount - 1}
                  onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}
                >
                  <ChevronRight size={15} strokeWidth={1.8} />
                </button>
              </span>
            ) : null}
          </div>
        </div>
        {spec.description ? <div className={styles.description}>{spec.description}</div> : null}
        <div className={styles.qStage} key={safePage} role="group" aria-label={spec.question}>
          <div className={styles.qRow}>
            <span className={styles.qIndex} aria-hidden>{safePage + 1}</span>
            <span className={styles.qBody}>
              <span className={styles.qTitle}>{question}</span>
              <input
                className={styles.qInput}
                type="text"
                value={answers[safePage] ?? ''}
                disabled={disabled}
                placeholder={t('interactiveAnswerPlaceholder')}
                aria-label={question}
                autoFocus
                onChange={(event) => setAnswer(safePage, event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    if (safePage < pageCount - 1) {
                      setPage(safePage + 1)
                    } else {
                      send(false)
                    }
                  }
                }}
              />
            </span>
          </div>
        </div>
        <div className={styles.footer}>
          {spec.skippable ? (
            <button type="button" className={styles.secondaryAction} disabled={disabled} onClick={() => send(true)}>
              {t('interactiveSkip')}
            </button>
          ) : null}
          <span className={styles.actionsSpacer} />
          <Button
            variant="primary"
            size="s"
            disabled={disabled || !hasAnyAnswer}
            onClick={() => send(false)}
          >
            {sentFlash ? t('interactiveSent') : spec.actionLabel || t('interactiveSend')}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.card} data-testid={`interactive-${spec.kind}`}>
      <div className={styles.header}>
        <div className={styles.question}>{spec.question}</div>
        <div className={styles.metaRow}>
          {badge ? <span className={clsx(styles.kindBadge, styles[badge.tone])}>{t(badge.key)}</span> : null}
          {spec.multi ? <span className={styles.multiHint}>{t('interactiveMultiHint')}</span> : null}
        </div>
      </div>
      {spec.description ? <div className={styles.description}>{spec.description}</div> : null}
      <div
        className={styles.options}
        role={spec.multi ? 'group' : 'radiogroup'}
        aria-label={spec.question}
      >
        {spec.options.map((option, index) => {
          const isSelected = selected.includes(option.id)
          return (
            <button
              key={option.id}
              type="button"
              role={spec.multi ? 'checkbox' : 'radio'}
              aria-checked={isSelected}
              disabled={disabled}
              className={clsx(styles.option, isSelected && styles.optionSelected)}
              style={{ animationDelay: `${Math.min(index, 6) * 50}ms` }}
              onClick={() => toggle(option.id)}
            >
              {}
              <span className={clsx(styles.optionIndex, isSelected && styles.optionIndexOn)} aria-hidden>
                {isSelected && spec.multi ? '✓' : index + 1}
              </span>
              {option.icon ? (
                <span className={styles.optionIcon} aria-hidden>
                  {option.icon}
                </span>
              ) : null}
              <span className={styles.optionBody}>
                <span className={styles.optionTitle}>
                  {option.title}
                  {option.recommended ? (
                    <span className={styles.recommended}>{t('interactiveRecommended')}</span>
                  ) : null}
                </span>
                {option.description ? <span className={styles.optionDescription}>{option.description}</span> : null}
              </span>
            </button>
          )
        })}
        {}
        {spec.allowCustom ? (
          customOpen || state.custom.trim() ? (
            <div className={clsx(styles.option, styles.customRow)}>
              <span className={styles.customCheck} aria-hidden>
                <Pencil size={13} strokeWidth={1.8} />
              </span>
              <input
                className={styles.customInput}
                type="text"
                autoFocus
                value={state.custom}
                disabled={disabled}
                placeholder={t('interactiveCustomPlaceholder')}
                aria-label={t('interactiveCustomPlaceholder')}
                onChange={(event) => setCardCustomText(key, event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    send(false)
                  }
                }}
              />
              <button
                type="button"
                className={styles.customClose}
                aria-label={t('cancel')}
                title={t('cancel')}
                disabled={disabled}
                onClick={() => {
                  setCardCustomText(key, '')
                  setCustomOpen(false)
                }}
              >
                ×
              </button>
            </div>
          ) : (
            <button
              type="button"
              className={clsx(styles.option, styles.customToggle)}
              disabled={disabled}
              onClick={() => setCustomOpen(true)}
            >
              <span className={styles.customCheck} aria-hidden>
                <Pencil size={13} strokeWidth={1.8} />
              </span>
              <span className={styles.customToggleText}>{t('interactiveSomethingElse')}</span>
            </button>
          )
        ) : null}
      </div>
      {}
      <div className={styles.footer}>
        {spec.skippable ? (
          <button type="button" className={styles.secondaryAction} disabled={disabled} onClick={() => send(true)}>
            {t('interactiveSkip')}
          </button>
        ) : null}
        <span className={styles.actionsSpacer} />
        <Button
          variant={spec.kind === 'permission' ? 'danger' : 'primary'}
          size="s"
          disabled={disabled || (selected.length === 0 && !state.custom.trim())}
          onClick={() => send(false)}
        >
          {sentFlash ? t('interactiveSent') : spec.actionLabel || t('interactiveSend')}
        </Button>
      </div>
    </div>
  )
})
