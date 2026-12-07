import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from './icons.js'
import { IconButton } from './IconButton.js'
import styles from './Modal.module.css'

/** 当前打开的弹窗，后打开的在末尾；叠放时 Esc 只关闭最上层 */
const openModals: object[] = []

/** 是否有弹窗打开：全局 Esc 处理（如停止生成）需避让弹窗 */
export const hasOpenModals = () => openModals.length > 0

/** v9.6.1 出场动画时长（ms）：与 modal-pop-out 关键帧一致 */
const MODAL_EXIT_MS = 150

/** 遮罩 + 居中卡片，Esc / 点遮罩关闭 */
export const Modal = ({
  title,
  children,
  footer,
  closable = false,
  className,
  mainClassName,
  headerClassName,
  onClose,
}: {
  title: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** 标题栏右侧显示关闭按钮 */
  closable?: boolean
  className?: string
  /** 内容区的 class */
  mainClassName?: string
  /** 标题栏的 class（内容区自带 padding 时用它给标题栏对齐的内边距） */
  headerClassName?: string
  onClose: () => void
}) => {
  const t = useTranslate()
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  // v9.6.1：关闭先播出场动画（缩放 + 下沉 + 淡出），再真正卸载 ——
  // 若父组件忽略 onClose（如删除进行中），动画结束后自动恢复可交互状态。
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)
  // v1.1.0 修复：出场动画计时器入 ref 并在卸载时清理 —— 旧实现的匿名 timer 无处
  // 清（父组件提前直接卸载 Modal 时，150ms 后 onClose 仍被额外调用一次）。与同
  // 目录 Menu.tsx 的 closeTimer 同一模式。
  const closeTimer = useRef<number>(0)
  const requestClose = () => {
    if (closingRef.current) {
      return
    }
    closingRef.current = true
    setClosing(true)
    closeTimer.current = window.setTimeout(() => {
      onCloseRef.current()
      closingRef.current = false
      setClosing(false)
    }, MODAL_EXIT_MS)
  }
  useEffect(() => {
    const token = {}
    openModals.push(token)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && openModals.at(-1) === token) {
        requestClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      openModals.splice(openModals.indexOf(token), 1)
      document.removeEventListener('keydown', onKeyDown)
      clearTimeout(closeTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return createPortal(
    <div
      className={clsx(styles.overlay, closing && styles.overlayClosing)}
      onMouseDown={(event) => event.target === event.currentTarget && requestClose()}
    >
      <div
        className={clsx(styles.content, className, closing && styles.contentClosing)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className={clsx(styles.header, headerClassName)}>
          <div id={titleId} className={styles.title}>
            {title}
          </div>
          {closable ? (
            <IconButton
              className={styles.close}
              tone="primary"
              icon={<IconCloseOutline16 />}
              aria-label={t('close')}
              onClick={requestClose}
            />
          ) : null}
        </div>
        {children ? <div className={clsx(styles.main, mainClassName)}>{children}</div> : null}
        {footer ? <div className={styles.footer}>{footer}</div> : null}
      </div>
    </div>,
    document.body
  )
}
