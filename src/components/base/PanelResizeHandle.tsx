import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import styles from './PanelResizeHandle.module.css'

export const PanelResizeHandle = ({
  dragging,
  onPointerDown,
  onReset,
  onNudge,
}: {
  dragging: boolean
  onPointerDown: (event: React.PointerEvent) => void
  onReset: () => void
  onNudge: (delta: number) => void
}) => {
  const t = useTranslate()
  return (
    <>
      {}
      {dragging ? <div className={styles.dragShield} aria-hidden /> : null}
      <div
        className={clsx(styles.handle, dragging && styles.handleActive)}
        role="separator"
        aria-orientation="vertical"
        aria-label={t('resizePanel')}
        title={t('resizePanel')}
        onPointerDown={onPointerDown}
        onDoubleClick={onReset}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault()
            onNudge(24)
          } else if (event.key === 'ArrowRight') {
            event.preventDefault()
            onNudge(-24)
          }
        }}
      />
    </>
  )
}
