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
import { ArrowUpIcon, CheckIcon, ChevronLeft, Pencil } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import {
  composeInteractiveReply,
  composeQuestionnaireReply,
  getCardState,
  isQuestionnaireSpec,
  markCardDone,
  questionnaireStepsOf,
  setStepState,
  useInteractiveState,
  type InteractiveSpec,
  type QuestionnaireStep,
} from '../../services/chat/interactive.js'
import { setDraftText } from '../../services/chat/drafts.js'
import { sendMessage, useChatStore } from '../../services/chat/store/index.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { rememberSuggestionSource } from './suggestionSource.js'
import styles from './InteractiveCards.module.css'

export const InteractiveContext = createContext<{ sessionId: string; messageId: string } | null>(null)

/**
 * v2.21 — البطاقة النشطة لها سطح واحد فقط: الحوض فوق صندوق الإرسال
 * (QuestionDock). النسخة المضمنة داخل نص الرسالة حُذفت من العارض، وأي
 * محاولة تركيبها داخل رسالة (سياق موجود بلا docked) تُرجع فراغاً، فلا
 * تتكرر البطاقة نفسها في مكانين ولا يخفي الحوض نفسه.
 */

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

export const cardKey = (messageId: string, spec: InteractiveSpec): string => {
  let hash = 0
  const seed = `${spec.kind}:${spec.question}:${(spec.steps ?? spec.questions ?? spec.options.map((option) => option.id))
    .toString()
    .slice(0, 200)}`
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) | 0
  }
  return `${messageId}:${Math.abs(hash).toString(36)}`
}

const emptyStepState = { selected: [] as string[], custom: '' }

/** السؤال المعروض كخطوة موحّدة: الاستبيان متعدد الخطوات، أو بطاقة الخيارات
 *  المفردة كخطوة واحدة — نفس اللغة البصرية للجميع. */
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
 * Question UI — v2.22 (pixel-faithful to the Mistral Le Chat card):
 *
 * • One quiet elevated card docked above the composer: the question is the
 *   header (15.5px/600) with a bare close X — nothing else.
 * • Title-only numbered rows (24px chip + one line) — no descriptions, no
 *   badges, no preselection: exactly the Mistral reference.
 * • Single-step single-select: one click sends at once; the hovered row
 *   reveals a trailing send arrow.
 * • "Type your answer…" row carries the next number and ends with the inline
 *   send button (34px rounded square, muted idle → brand ready).
 * • No footer band for single-step cards; multi-step keeps quiet pills +
 *   previous/next only.
 * • While the reply is still streaming, choosing and typing work at once and
 *   the answer is queued — it sends the moment the reply finishes.
 * • Answering fades the card out and collapses the dock height (exit owned
 *   by QuestionDock; this component renders the `exiting` snapshot).
 */
export const InteractiveCards = memo(function InteractiveCards({
  spec,
  loading,
  docked = false,
  exiting = false,
}: {
  spec: InteractiveSpec
  loading: boolean
  docked?: boolean
  exiting?: boolean
}) {
  const t = useTranslate()
  const context = useContext(InteractiveContext)
  const key = context ? cardKey(context.messageId, spec) : 'preview'
  const ownState = useInteractiveState((state) => state.cards[key])
  const busy = useChatStore((state) => (context ? state.streaming[context.sessionId] !== undefined : false))
  const [sentFlash, setSentFlash] = useState(false)
  const [queued, setQueued] = useState(false)
  const [page, setPage] = useState(0)
  const directionRef = useRef<1 | -1>(1)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const stepRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const queuedRef = useRef(false)
  useEffect(() => {
    if (!sentFlash) {
      return
    }
    const timer = window.setTimeout(() => setSentFlash(false), 1600)
    return () => window.clearTimeout(timer)
  }, [sentFlash])

  const state = ownState ?? getCardState(key)
  /* inert = no interaction at all (answered or rendered outside a provider).
     busy = the turn is still streaming: choosing/typing works, sending queues. */
  const inert = state.done || !context

  const steps = useMemo(() => stepsOfCard(spec), [spec])
  const pageCount = steps.length
  const safePage = Math.min(page, Math.max(0, pageCount - 1))
  const step = steps[safePage]

  const stepStateOf = useCallback(
    (current: QuestionnaireStep) => state.stepStates[current.id] ?? emptyStepState,
    [state.stepStates]
  )
  const stepAnswered = useCallback(
    (current: QuestionnaireStep) => {
      const stepState = state.stepStates[current.id] ?? emptyStepState
      if (current.freeText) {
        return stepState.custom.trim().length > 0
      }
      return stepState.selected.length > 0 || stepState.custom.trim().length > 0
    },
    [state.stepStates]
  )

  const allAnswered = useMemo(() => steps.every(stepAnswered), [steps, stepAnswered])
  const anyAnswered = useMemo(() => steps.some(stepAnswered), [steps, stepAnswered])

  /* ارتفاع المسرح يتبع محتوى الخطوة الحالية بانتقال منساب. */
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
      if (inert) {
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
    [inert, key, state.stepStates]
  )

  const sendRef = useRef<(skipped: boolean, intoInput?: boolean) => void>(() => {})
  /* v2.22 — الإجابة تُقرأ من حالات الخطوات دائماً (البطاقة المفردة خطوة
   * واحدة باسم main). `override` يسمح للنقرة الأولى أن تختار وترسل في حركة
   * واحدة (بطاقة الخطوة الواحدة أحادية الاختيار — سلوك ميسترال). */
  const send = (
    skipped: boolean,
    intoInput = false,
    override?: Record<string, { selected: string[]; custom: string }>
  ) => {
    if (!context || inert) {
      return
    }
    if (busy && !intoInput) {
      /* The reply is still streaming: remember the answer and send it the
         moment the turn settles, so a click is never silently lost. */
      queuedRef.current = true
      setQueued(true)
      return
    }
    queuedRef.current = false
    setQueued(false)
    const stepStates = override ?? state.stepStates
    const valueOf = (id: string) => stepStates[id] ?? emptyStepState
    const answeredAny = steps.some((current) => {
      const value = valueOf(current.id)
      return value.selected.length > 0 || value.custom.trim().length > 0
    })
    if (isQuestionnaireSpec(spec)) {
      if (!skipped && !answeredAny) {
        return
      }
      const stepAnswers = steps.map((current) => {
        const value = valueOf(current.id)
        return {
          question: current.question,
          chosen: current.options
            .filter((option) => value.selected.includes(option.id))
            .map((option) => option.title),
          custom: value.custom,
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
    const value = valueOf('main')
    if (!skipped && value.selected.length === 0 && !value.custom.trim()) {
      return
    }
    const reply = composeInteractiveReply(spec, value.selected, value.custom, skipped)
    if (intoInput) {
      setDraftText(context.sessionId, reply)
      const textarea = document.querySelector<HTMLTextAreaElement>('textarea[data-chat-input]')
      textarea?.focus({ preventScroll: true })
      return
    }
    setDraftText(context.sessionId, reply)
    rememberSuggestionSource(reply, spec.question)
    if (sendMessage(context.sessionId)) {
      markCardDone(key, value.selected, value.custom)
      setSentFlash(true)
    }
  }
  sendRef.current = send

  /* A queued answer fires as soon as the reply stops streaming. */
  useEffect(() => {
    if (busy || !queuedRef.current || inert) {
      return
    }
    queuedRef.current = false
    sendRef.current(false)
  }, [busy, inert])

  /* لوحة المفاتيح: رقم 1-9 يبدّل خيار الخطوة الحالية، Enter يتقدم أو يرسل. */
  useEffect(() => {
    if (inert || !step) {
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
            sendRef.current(false)
          }
        }
        return
      }
      if (event.key === 'Enter') {
        if (allAnswered || (isQuestionnaireSpec(spec) && anyAnswered)) {
          event.preventDefault()
          sendRef.current(false)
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
  }, [inert, step, safePage, pageCount, allAnswered, anyAnswered, goNext, toggleStepOption, isQuestionnaireSpec(spec)]) // eslint-disable-line react-hooks/exhaustive-deps

  /* Cards owned by the dock never render inline; an inline instance inside a
     message is deleted, and answered cards collapse to nothing (the user's
     reply message already carries the answer). `exiting` keeps the answered
     snapshot mounted for the dock's fade-out. */
  if ((state.done && !exiting) || (!docked && context)) {
    return null
  }

  if (!step) {
    return null
  }

  const stepState = stepStateOf(step)
  const isLast = safePage >= pageCount - 1
  const isSensitive = spec.kind === 'permission' || spec.kind === 'plan'
  const isMulti = step.select === 'multiple'
  const canDismiss = !isSensitive && context !== null
  const customLabel = stepState.custom.trim()
    ? t('interactiveCustomPlaceholder')
    : t('interactiveAnswerPlaceholder')
  const customKey = step.options.length + 1
  const hasCustom = step.freeText || step.other
  const customActive = stepState.custom.trim().length > 0
  const waitingWeb = queued || (busy && stepAnswered(step))
  /* v2.22 — بطاقة الخطوة الواحدة أحادية الاختيار: نقرة واحدة ترسل فوراً
     (سلوك بطاقة ميسترال)؛ التحديد ثم الإرسال يبقى للاستبيان متعدد الخطوات
     والخطوات متعددة الاختيار. */
  const clickSends = pageCount === 1 && !isMulti && !step.freeText
  const showInlineSend = isLast || step.freeText
  const sendReady = showInlineSend && anyAnswered
  const inlineSendButton = (
    <button
      type="button"
      className={clsx(
        styles.inlineSend,
        sendReady && styles.inlineSendReady,
        isSensitive && styles.inlineSendDanger
      )}
      aria-label={spec.actionLabel || t('interactiveSend')}
      title={spec.actionLabel || t('interactiveSend')}
      disabled={inert || (isLast && !anyAnswered)}
      onClick={() => send(false)}
    >
      {sentFlash || queued ? (
        <CheckIcon size={16} strokeWidth={2.2} aria-hidden />
      ) : (
        <ArrowUpIcon size={16} strokeWidth={2.2} aria-hidden />
      )}
    </button>
  )

  return (
    <div
      className={clsx(styles.card, docked && styles.cardDocked, exiting && styles.cardExit)}
      data-testid={`interactive-${spec.kind}`}
      data-docked={docked ? '' : undefined}
      data-busy={busy ? '' : undefined}
      data-exiting={exiting ? '' : undefined}
      aria-busy={loading || busy || undefined}
      role="group"
      aria-label={step.question}
    >
      <div className={styles.header}>
        <div className={styles.question}>{step.question}</div>
        {canDismiss ? (
          <button
            type="button"
            className={styles.closeButton}
            aria-label={t('close')}
            disabled={inert}
            onClick={() => send(true)}
          >
            <IconCloseOutline16 />
          </button>
        ) : null}
      </div>

      <div className={styles.stage} ref={stageRef}>
        <div className={styles.stepInner} key={safePage} ref={stepRef} role="group" aria-label={step.question}>
          <div
            className={styles.rows}
            role={isMulti ? 'group' : 'radiogroup'}
            aria-label={step.question}
          >
            {!step.freeText
              ? step.options.map((option, index) => {
                  const isSelected = stepState.selected.includes(option.id)
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role={isMulti ? 'checkbox' : 'radio'}
                      aria-checked={isSelected}
                      disabled={inert}
                      className={clsx(styles.row, isSelected && styles.rowSelected)}
                      style={{ animationDelay: `${Math.min(index, 6) * 32}ms` }}
                      onClick={() => {
                        if (inert) {
                          return
                        }
                        if (clickSends) {
                          const next = [option.id]
                          setStepState(key, step.id, next, stepState.custom)
                          send(false, false, { [step.id]: { selected: next, custom: stepState.custom } })
                          return
                        }
                        toggleStepOption(step, option.id)
                      }}
                    >
                      <span className={clsx(styles.rowKey, isSelected && styles.rowKeyOn)} aria-hidden>
                        {isSelected && isMulti ? <CheckIcon size={12} strokeWidth={2.4} /> : index + 1}
                      </span>
                      <span className={styles.rowTitle}>{option.title}</span>
                      {!isMulti ? (
                        <span className={styles.rowSend} aria-hidden>
                          <ArrowUpIcon size={14} strokeWidth={2.2} />
                        </span>
                      ) : null}
                    </button>
                  )
                })
              : null}
            {hasCustom ? (
              <div
                className={clsx(styles.row, styles.freeTextRow, customActive && styles.freeTextRowActive)}
                onClick={() => {
                  if (!inert) {
                    inputRef.current?.focus()
                  }
                }}
              >
                <span
                  className={clsx(styles.rowKey, styles.freeTextKey, customActive && styles.rowKeyOn)}
                  aria-hidden
                >
                  {step.freeText ? <Pencil size={12} strokeWidth={1.9} /> : customKey}
                </span>
                <input
                  ref={inputRef}
                  className={styles.freeTextInput}
                  type="text"
                  value={stepState.custom}
                  disabled={inert}
                  placeholder={customLabel}
                  aria-label={t('interactiveSomethingElse')}
                  onChange={(event) => {
                    if (inert) {
                      return
                    }
                    setStepState(key, step.id, stepState.selected, event.target.value)
                  }}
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
                {showInlineSend ? inlineSendButton : null}
              </div>
            ) : isLast && !clickSends ? (
              <div className={styles.slimSendRow}>{inlineSendButton}</div>
            ) : null}
          </div>
        </div>
      </div>

      {waitingWeb ? (
        <div className={styles.waitRow} aria-live="polite">
          {t('interactiveSendingWhenReady')}
        </div>
      ) : null}

      {pageCount > 1 ? (
        <div className={styles.footer}>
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
              disabled={inert || safePage === 0}
              onClick={goPrev}
            >
              <ChevronLeft size={15} strokeWidth={1.9} />
            </button>
            {!isLast ? (
              <button
                type="button"
                className={styles.nextButton}
                disabled={inert}
                onClick={goNext}
              >
                {t('interactiveNextQuestion')}
              </button>
            ) : null}
          </span>
        </div>
      ) : null}
    </div>
  )
})
