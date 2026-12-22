import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from './icons.js'
import { IconButton } from './IconButton.js'
import styles from './Modal.module.css'

const openModals: object[] = []

export const hasOpenModals = () => openModals.length > 0

const MODAL_EXIT_MS = 150

export const Modal = ({
  title,
  children,
  footer,
  closable = false,
  className,
  overlayClassName,
  mainClassName,
  headerClassName,
  style,
  onClose,
}: {
  title: ReactNode
  children?: ReactNode
  footer?: ReactNode
  closable?: boolean
  className?: string
  overlayClassName?: string
  mainClassName?: string
  headerClassName?: string
  style?: CSSProperties
  onClose: () => void
}) => {
  const t = useTranslate()
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)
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
      className={clsx(styles.overlay, overlayClassName, closing && styles.overlayClosing)}
      onMouseDown={(event) => event.target === event.currentTarget && requestClose()}
    >
      <div
        className={clsx(styles.content, className, closing && styles.contentClosing)}
        style={style}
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
