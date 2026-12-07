import clsx from 'clsx'
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CheckIcon, ChevronDownIcon } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { useDrafts, setDraftAgent } from '../../services/chat/drafts.js'
import { setSessionEngineMode, useChatStore } from '../../services/chat/store/index.js'
import { anchoredFloatingStyle, useAnchoredPosition, useDismiss, type Align, type Side } from '../base/anchored.js'
import styles from './ModeSelector.module.css'

/**
 * v1.56.0 — Chat / Work 引擎选择器（参考图 3 · ChatGPT Work 下拉）。
 *
 * v1.53.0 把 Chat/Work 开关整体删掉后，用户无法再手动分离「聊天引擎」与
 * 「智能体引擎」。本次按参考图重建为下拉：胶囊显示当前引擎，菜单里两行
 * （Work：为干活而生 / Chat：为快速回答），选中行打勾、彩色标题、灰色描述。
 *
 * 真实状态源与会话记录一致（session.mode）：会话内切换即 setSessionEngineMode
 * 并持久化；新对话（sessionId === null）写草稿，首条消息发送时如实移植。
 */
export const ModeSelector = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const draftAgent = useDrafts((state) => state.drafts.get(sessionId)?.agent ?? false)
  const sessionMode = useChatStore((state) => {
    if (sessionId === null) {
      return null
    }
    const summary = state.sessions.find((item) => item.id === sessionId)
    return summary?.mode ?? state.sessionCache[sessionId]?.mode ?? null
  })
  const isWork = sessionId === null ? draftAgent : sessionMode === 'agent'
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(open, {
    anchor: anchorRef,
    side: 'bottom' as Side,
    align: 'start' as Align,
    offset: 8,
    maxHeight: 320,
  })
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false))

  const select = (work: boolean) => {
    if (sessionId === null) {
      setDraftAgent(null, work)
    } else {
      setSessionEngineMode(sessionId, work ? 'agent' : 'chat')
    }
    setOpen(false)
    anchorRef.current?.focus()
  }

  const options = [
    { work: true, label: t('modeNameWork'), desc: t('modeDescWork') },
    { work: false, label: t('modeNameChat'), desc: t('modeDescChat') },
  ]

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={clsx(styles.trigger, open && styles.triggerOpen)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('modeSelectorLabel')}
        title={t('modeSelectorLabel')}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={styles.brand}>Gemo</span>
        <span className={clsx(styles.mode, isWork ? styles.modeWork : styles.modeChat)}>
          {isWork ? t('modeNameWork') : t('modeNameChat')}
        </span>
        <ChevronDownIcon className={styles.chevron} aria-hidden />
      </button>
      {open
        ? createPortal(
            <div
              ref={(node) => {
                floatingRef.current = node
              }}
              className={styles.menu}
              style={anchoredFloatingStyle(position)}
              role="listbox"
              aria-label={t('modeSelectorLabel')}
              tabIndex={-1}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setOpen(false)
                  anchorRef.current?.focus()
                }
              }}
            >
              {options.map((option) => {
                const selected = option.work === isWork
                return (
                  <button
                    key={option.label}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={clsx(styles.option, selected && styles.optionSelected)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => select(option.work)}
                  >
                    <span className={styles.optionText}>
                      <span className={clsx(styles.optionName, option.work ? styles.optionWork : styles.optionChat)}>
                        {option.label}
                      </span>
                      <span className={styles.optionDesc}>{option.desc}</span>
                    </span>
                    {selected ? <CheckIcon className={styles.check} aria-hidden /> : null}
                  </button>
                )
              })}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
