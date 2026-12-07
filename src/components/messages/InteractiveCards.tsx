import { createContext, memo, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import clsx from 'clsx'
// v1.45.0（用户铁律 «انت ماتعود نرسم ايقونات»）：图标一律 lucide-react
// v1.50.0：分页器箭头（Claude 参考同款 ‹ n / N ›）
import { ChevronLeft, ChevronRight, Pencil } from 'lucide-react'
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

/**
 * Interactive Response Engine 渲染层（v1.0.8 → v1.9.0 Claude 问询卡 →
 * v1.45.0 从根重设为 Claude AskUserQuestion 同款 · 用户命令
 * «اعمله دقيق مثل تصميم كلاود نفس في صوره من جذور»）：
 * - 卡头：问题为主标题（15px/600），description 弱化第二行；permission/plan
 *   徽章 + 多选提示收进右上元信息行；
 * - 选项：整行列表 + 单选圆点 / 多选方框；selected = 品牌描边 + 6% 底；
 *   行尾 1-9 数字键提示（键盘直达保留）；
 * - «Something else»：铅笔图标行（Claude 同款）—— 点击展开无框输入行，
 *   × 可收起清空；不再是常驻输入框；
 * - 底部：«Or reply directly…» 直答输入行 + «1–9 select · Enter send ·
 *   or type below» 键位提示（Claude 同款静默提示）；
 * - 推荐（recommended）选项进场即预选（Claude 高亮首项行为）—— permission /
 *   plan 审批卡绝不预选（审批必须显式）；
 * - Enter：全局（非输入焦点时）发送；1-9 直选；
 * 保留既有全部语义：Inline / Touch-first（≥44px）/ One-Tap Send /
 * Persistent Selection / Smart Card Dismissal。
 */

/** 消息上下文：AssistantMessage 提供会话与消息 id（其它渲染位置无卡片能力） */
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
  // v1.1.0：value 记忆化 —— 旧实现每次渲染新建对象，流式期间所有卡片消费者
  // 全部跟着重渲（一 token 一轮，memo 全部失效）。
  const value = useMemo(() => ({ sessionId, messageId }), [sessionId, messageId])
  return <InteractiveContext.Provider value={value}>{children}</InteractiveContext.Provider>
}

/** 稳定 key：同一消息重生成后内容变化也不串卡（问题文本参与散列） */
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
  // v1.48.0：澄清问卷卡（Clarification Form）徽标 —— 与 plan 同色系，语义为「上下文请求」
  clarify: { key: 'interactiveKindClarify', tone: 'brand' },
}

export const InteractiveCards = memo(function InteractiveCards({
  spec,
  loading,
}: {
  spec: InteractiveSpec
  /** 消息仍在流式生成：卡片先呈现但不可提交（生成完即可点） */
  loading: boolean
}) {
  const t = useTranslate()
  const context = useContext(InteractiveContext)
  // v1.1.0：只订阅本卡 key（旧订阅整张 cards 表 —— 任何卡打字，全部挂载卡重渲）
  const key = context ? cardKey(context.messageId, spec) : 'preview'
  const ownState = useInteractiveState((state) => state.cards[key])
  const busy = useChatStore((state) => (context ? state.streaming[context.sessionId] !== undefined : false))
  const [sentFlash, setSentFlash] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)
  // v1.50.0（问卷逐题分页 — Claude 参考同款）：一次只看一题，‹ n / N › 翻题，
  // 答案照旧按题持久（setCardAnswers 同源状态）。
  const [page, setPage] = useState(0)
  // v1.1.0：闪灯定时器随卸载清理（旧实现切会话后 setState 到已卸载组件）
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

  // v1.48.0 问卷模式（Clarification Form）：无选项 —— 每题一个输入框 + 一次发送。
  // 答案与 questions 对齐存进卡片状态（Persistent Selection 同一语义）。
  // v1.50.0：逐题分页渲染（页码越界自钳 —— 题数变化/卡片复用都安全）。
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

  // v1.45.0（Claude 行为）：recommended 选项进场即预选 —— 仅全新状态、
  // 非审批卡（permission/plan 必须显式作答，绝不预选）。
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
    // 仅在卡片 key 变化（新卡）时执行一次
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
      // v1.48.0 问卷卡：至少一题有答案才可发送；回复 = ▸ + 按题编号的答案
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

  // 键盘直达：数字键 1-9 选中/切换；Enter 发送（有选择时）。只在非输入焦点时
  // 生效，不与聊天输入、任何表单抢键；卡片不可用时静默忽略。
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
    // 闭包依赖全部列出
  }, [disabled, spec.multi, spec.options, key, selected, state.custom])

  const badge = KIND_BADGE[spec.kind]
  const chosenTitles = useMemo(
    () => spec.options.filter((option) => selected.includes(option.id)).map((option) => option.title),
    [spec.options, selected]
  )

  // Smart Card Dismissal：已作答 → 折叠为一行摘要（不再占版面）
  if (state.done) {
    // v1.48.0：问卷卡摘要 = 每题答案串联（选项卡的摘要 = 选项标题）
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

  // v1.48.0 问卷卡渲染分支 → v1.50.0 逐题分页（Claude 参考同款）：
  // 页头 ‹ n / N › 翻题，单题 = 编号圆点 + 问题 + 输入行；页脚 Skip + 发送。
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
              {/* v1.50.0：编号圆点 = 键盘直达提示本体（1-9）；选中 = 品牌实心，
                  多选选中显示 ✓（单选/多选语义不变） */}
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
        {/* v1.45.0（Claude 同款）：«Something else» 行 —— 点击展开直输；有内容时
            保持展开；× 收起并清空 */}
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
      {/* v1.50.0：页脚一行（参考图同款）—— Skip 安静钮 + 主按钮；独立的
          «Or reply directly…» 行与键位提示行退役（直答走 Something else，
          键位提示即编号圆点 —— 版面少两层噪音） */}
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
