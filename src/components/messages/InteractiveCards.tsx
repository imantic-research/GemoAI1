import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import clsx from 'clsx'
import { ChevronLeft, Pencil } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import {
  composeInteractiveReply,
  composeQuestionnaireReply,
  getCardState,
  isQuestionnaireSpec,
  markCardDone,
  questionnaireStepsOf,
  setCardSelection,
  setStepState,
  useInteractiveState,
  type InteractiveSpec,
  type QuestionnaireStep,
} from '../../services/chat/interactive.js'
import { setDraftText } from '../../services/chat/drafts.js'
import { sendMessage, useChatStore } from '../../services/chat/store/index.js'
import { Button } from '../base/Button.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { rememberSuggestionSource } from './suggestionSource.js'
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
  const seed = `${spec.kind}:${spec.question}:${(spec.steps ?? spec.questions ?? spec.options.map((option) => option.id))
    .toString()
    .slice(0, 200)}`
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

const emptyStepState = { selected: [] as string[], custom: '' }

/** السؤال المعروض كخطوة موحّدة: الاستبيان متعدد الخطوات، أو بطاقة الخيارات
 *  المفردة كخطوة واحدة — نفس اللغة البصرية للجميع (عقد BoardUI). */
const stepsOfCard = (spec: InteractiveSpec): QuestionnaireStep[] => {
  if (isQuestionnaireSpec(spec)) {
    return questionnaireStepsOf(spec)
  }
  return [
    {
      id: 'main',
      question: spec.question,
      select: spec.multi ? 'multiple' : 'single',
      options: spec.options,
      other: spec.allowCustom === true,
      freeText: false,
    },
  ]
}

/**
 * v2.4 — Question UI من الجذور (أوامر «رح نزيلها من جذور نضام و تصميم و
 * نعيده مره اخره بي دقه و ادق… تصميم بي دقه مثل هذه Questionnaire» —
 * BoardUI + عقد ask_user الموثّق لدى MiniMax):
 *
 * • بطاقة واحدة في خيط الشات: سؤال واحد لكل خطوة، والسؤال أعلى البطاقة.
 * • الأجوبة صفوف محدّدة بفواصل شعرية: مفتاح رقم للسؤال الأحادي، ومربع
 *   اختيار للسؤال متعدد الأجوبة، مع صف «أخرى» نصي حر اختياري.
 * • التذييل: حبّة لكل خطوة بجوار «السابق» و«التالي» — والتالي الأخير هو
 *   الإرسال.
 * • الأسئلة تنزلق باتجاه التنقل بينما البطاقة تتحرك بارتفاع السؤال
 *   التالي تلقائياً (stage بارتفاع متحرك + ResizeObserver).
 */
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
  const [page, setPage] = useState(0)
  const directionRef = useRef<1 | -1>(1)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const stepRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!sentFlash) {
      return
    }
    const timer = window.setTimeout(() => setSentFlash(false), 1600)
    return () => window.clearTimeout(timer)
  }, [sentFlash])

  const state = ownState ?? getCardState(key)
  const disabled = loading || busy || state.done || !context

  const steps = useMemo(() => stepsOfCard(spec), [spec])
  const pageCount = steps.length
  const safePage = Math.min(page, Math.max(0, pageCount - 1))
  const step = steps[safePage]

  const stepStateOf = useCallback(
    (current: QuestionnaireStep) => state.stepStates[current.id] ?? emptyStepState,
    [state.stepStates]
  )
  const stepAnswered = useCallback((current: QuestionnaireStep) => {
    const stepState = state.stepStates[current.id] ?? emptyStepState
    if (current.freeText) {
      return stepState.custom.trim().length > 0
    }
    return stepState.selected.length > 0 || stepState.custom.trim().length > 0
  }, [state.stepStates])

  const allAnswered = useMemo(() => steps.every(stepAnswered), [steps, stepAnswered])
  const anyAnswered = useMemo(() => steps.some(stepAnswered), [steps, stepAnswered])

  /* ارتفاع المسرح يتبع محتوى الخطوة الحالية بانتقال منساب — البطاقة
     «تتحرك لارتفاع السؤال التالي» كما في التصميم المرجعي. */
  useLayoutEffect(() => {
    const stage = stageRef.current
    const inner = stepRef.current
    if (!stage || !inner) {
      return
    }
    const apply = () => {
      stage.style.setProperty('--stage-h', `${inner.offsetHeight}px`)
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(inner)
    return () => observer.disconnect()
  }, [safePage, steps])

  /* اتجاه الانزلاق = اتجاه التنقل، معكوس منطقياً في RTL. */
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) {
      return
    }
    const rtl = (stage.ownerDocument?.defaultView?.getComputedStyle(stage).direction ?? 'ltr') === 'rtl'
    stage.dataset.dir = directionRef.current === 1 ? 'fwd' : 'back'
    stage.style.setProperty('--slide-x', directionRef.current === 1 ? (rtl ? '-26px' : '26px') : rtl ? '26px' : '-26px')
  }, [safePage])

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

  const goNext = useCallback(() => {
    directionRef.current = 1
    setPage((value) => Math.min(pageCount - 1, value + 1))
  }, [pageCount])

  const goPrev = useCallback(() => {
    directionRef.current = -1
    setPage((value) => Math.max(0, value - 1))
  }, [])

  const toggleStepOption = useCallback(
    (current: QuestionnaireStep, optionId: string) => {
      if (disabled) {
        return
      }
      const stepState = state.stepStates[current.id] ?? emptyStepState
      const next =
        current.select === 'multiple'
          ? stepState.selected.includes(optionId)
            ? stepState.selected.filter((item) => item !== optionId)
            : [...stepState.selected, optionId]
          : stepState.selected.includes(optionId)
            ? []
            : [optionId]
      setStepState(key, current.id, next, stepState.custom)
    },
    [disabled, key, state.stepStates]
  )

  const send = (skipped: boolean, intoInput = false) => {
    if (!context || disabled) {
      return
    }
    if (isQuestionnaireSpec(spec)) {
      if (!skipped && !anyAnswered) {
        return
      }
      const stepAnswers = steps.map((current) => {
        const stepState = state.stepStates[current.id] ?? emptyStepState
        return {
          question: current.question,
          chosen: current.options
            .filter((option) => stepState.selected.includes(option.id))
            .map((option) => option.title),
          custom: current.freeText ? stepState.custom : stepState.custom,
        }
      })
      const reply = composeQuestionnaireReply(stepAnswers, skipped)
      if (intoInput) {
        setDraftText(context.sessionId, reply)
        const textarea = document.querySelector<HTMLTextAreaElement>('textarea[data-chat-input]')
        textarea?.focus({ preventScroll: true })
        return
      }
      setDraftText(context.sessionId, reply)
      rememberSuggestionSource(reply, spec.question)
      if (sendMessage(context.sessionId)) {
        markCardDone(key, [], '', [])
        setSentFlash(true)
      }
      return
    }
    if (!skipped && state.selected.length === 0 && !state.custom.trim()) {
      return
    }
    const reply = composeInteractiveReply(spec, state.selected, state.custom, skipped)
    if (intoInput) {
      setDraftText(context.sessionId, reply)
      const textarea = document.querySelector<HTMLTextAreaElement>('textarea[data-chat-input]')
      textarea?.focus({ preventScroll: true })
      return
    }
    setDraftText(context.sessionId, reply)
    rememberSuggestionSource(reply, spec.question)
    if (sendMessage(context.sessionId)) {
      markCardDone(key, state.selected, state.custom)
      setSentFlash(true)
    }
  }

  /* لوحة المفاتيح: رقم 1-9 يبدّل خيار الخطوة الحالية، Enter يتقدم أو يرسل. */
  useEffect(() => {
    if (disabled || !step) {
      return
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        if (event.key === 'Enter' && target.tagName === 'INPUT') {
          event.preventDefault()
          if (safePage < pageCount - 1) {
            goNext()
          } else if (allAnswered || (isQuestionnaireSpec(spec) && anyAnswered)) {
            send(false)
          }
        }
        return
      }
      if (event.key === 'Enter') {
        if (allAnswered || (isQuestionnaireSpec(spec) && anyAnswered)) {
          event.preventDefault()
          send(false)
        }
        return
      }
      if (step.freeText) {
        return
      }
      const index = Number(event.key) - 1
      if (!Number.isInteger(index) || index < 0 || index >= step.options.length) {
        return
      }
      toggleStepOption(step, step.options[index].id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [disabled, step, safePage, pageCount, allAnswered, anyAnswered, isQuestionnaireSpec(spec)]) // eslint-disable-line react-hooks/exhaustive-deps

  const badge = KIND_BADGE[spec.kind]

  if (state.done) {
    const summary = isQuestionnaireSpec(spec)
      ? steps
          .map((current) => {
            const stepState = state.stepStates[current.id]
            if (!stepState) {
              return ''
            }
            const parts = [
              current.options
                .filter((option) => stepState.selected.includes(option.id))
                .map((option) => option.title)
                .join(' · '),
              stepState.custom.trim(),
            ]
            return parts.filter(Boolean).join(' + ')
          })
          .filter(Boolean)
          .join(' · ') || t('interactiveSkipped')
      : spec.options
          .filter((option) => state.selected.includes(option.id))
          .map((option) => option.title)
          .join(' · ')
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

  if (!step) {
    return null
  }

  const stepState = stepStateOf(step)
  const isLast = safePage >= pageCount - 1
  const nextDisabled = isLast ? !anyAnswered : false
  const isSensitive = spec.kind === 'permission' || spec.kind === 'plan'

  return (
    <div className={styles.card} data-testid={`interactive-${spec.kind}`}>
      <div className={styles.header}>
        <div className={styles.question}>{spec.question}</div>
        {spec.skippable ? (
          <button
            type="button"
            className={styles.closeButton}
            aria-label={t('close')}
            disabled={disabled}
            onClick={() => send(true)}
          >
            <IconCloseOutline16 />
          </button>
        ) : null}
        <div className={styles.metaRow}>
          {badge ? <span className={clsx(styles.kindBadge, styles[badge.tone])}>{t(badge.key)}</span> : null}
          {!isQuestionnaireSpec(spec) && spec.multi ? (
            <span className={styles.multiHint}>{t('interactiveMultiHint')}</span>
          ) : null}
        </div>
      </div>
      {spec.description ? <div className={styles.description}>{spec.description}</div> : null}

      <div className={styles.stage} ref={stageRef}>
        <div className={styles.stepInner} key={safePage} ref={stepRef} role="group" aria-label={step.question}>
          <div className={styles.stepQuestion}>
            <span className={clsx(styles.stepIndex, stepAnswered(step) && styles.stepIndexDone)} aria-hidden>
              {safePage + 1}
            </span>
            <span className={styles.stepTitle}>{step.question}</span>
          </div>
          <div
            className={clsx(styles.rows, step.freeText && styles.rowsFreeText)}
            role={step.select === 'multiple' ? 'group' : 'radiogroup'}
            aria-label={step.question}
          >
            {step.freeText ? (
              <div className={clsx(styles.row, styles.freeTextRow)}>
                <span className={styles.rowKey} aria-hidden>
                  <Pencil size={13} strokeWidth={1.8} />
                </span>
                <input
                  className={styles.freeTextInput}
                  type="text"
                  value={stepState.custom}
                  disabled={disabled}
                  placeholder={t('interactiveAnswerPlaceholder')}
                  aria-label={step.question}
                  onChange={(event) => setStepState(key, step.id, stepState.selected, event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      if (safePage < pageCount - 1) {
                        goNext()
                      } else if (anyAnswered) {
                        send(false)
                      }
                    }
                  }}
                />
              </div>
            ) : (
              <>
                {step.options.map((option, index) => {
                  const isSelected = stepState.selected.includes(option.id)
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role={step.select === 'multiple' ? 'checkbox' : 'radio'}
                      aria-checked={isSelected}
                      disabled={disabled}
                      className={clsx(styles.row, isSelected && styles.rowSelected)}
                      style={{ animationDelay: `${Math.min(index, 6) * 45}ms` }}
                      onClick={() => toggleStepOption(step, option.id)}
                    >
                      <span className={clsx(styles.rowKey, isSelected && styles.rowKeyOn)} aria-hidden>
                        {isSelected && step.select === 'multiple' ? '✓' : index + 1}
                      </span>
                      <span className={styles.rowBody}>
                        <span className={styles.rowTitle}>
                          {option.title}
                          {option.recommended ? (
                            <span className={styles.recommended}>{t('interactiveRecommended')}</span>
                          ) : null}
                        </span>
                        {option.description ? <span className={styles.rowDescription}>{option.description}</span> : null}
                      </span>
                    </button>
                  )
                })}
                {step.other ? (
                  stepState.custom.trim() ? (
                    <div className={clsx(styles.row, styles.otherRowActive)}>
                      <span className={styles.rowKey} aria-hidden>
                        <Pencil size={13} strokeWidth={1.8} />
                      </span>
                      <input
                        className={styles.freeTextInput}
                        type="text"
                        autoFocus
                        value={stepState.custom}
                        disabled={disabled}
                        placeholder={t('interactiveCustomPlaceholder')}
                        aria-label={t('interactiveCustomPlaceholder')}
                        onChange={(event) => setStepState(key, step.id, stepState.selected, event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            if (safePage < pageCount - 1) {
                              goNext()
                            } else if (anyAnswered) {
                              send(false)
                            }
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      className={clsx(styles.row, styles.otherToggle)}
                      disabled={disabled}
                      onClick={() => setStepState(key, step.id, stepState.selected, ' ')}
                    >
                      <span className={styles.rowKey} aria-hidden>
                        <Pencil size={13} strokeWidth={1.8} />
                      </span>
                      <span className={styles.rowTitle}>{t('interactiveSomethingElse')}</span>
                    </button>
                  )
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>

      <div className={styles.footer}>
        {spec.skippable ? (
          <button type="button" className={styles.secondaryAction} disabled={disabled} onClick={() => send(true)}>
            {t('interactiveSkip')}
          </button>
        ) : null}
        <span className={styles.pills} role="tablist" aria-label={t('interactivePrevQuestion')}>
          {steps.map((current, index) => (
            <span
              key={current.id}
              className={clsx(
                styles.pill,
                index === safePage && styles.pillCurrent,
                stepAnswered(current) && styles.pillAnswered
              )}
              aria-current={index === safePage ? 'step' : undefined}
            />
          ))}
        </span>
        <span className={styles.navRow}>
          <button
            type="button"
            className={styles.navPrev}
            aria-label={t('interactivePrevQuestion')}
            disabled={disabled || safePage === 0}
            onClick={goPrev}
          >
            <ChevronLeft size={15} strokeWidth={1.8} />
            {pageCount > 1 ? t('interactivePrevQuestion') : null}
          </button>
          {isLast ? (
            <Button
              variant={isSensitive ? 'danger' : 'primary'}
              size="s"
              disabled={disabled || nextDisabled}
              onClick={() => send(false)}
            >
              {sentFlash ? t('interactiveSent') : spec.actionLabel || t('interactiveSend')}
            </Button>
          ) : (
            <Button variant="primary" size="s" disabled={disabled || nextDisabled} onClick={goNext}>
              {t('interactiveNextQuestion')}
            </Button>
          )}
        </span>
      </div>
    </div>
  )
})
