import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import styles from './PanelResizeHandle.module.css'

/**
 * v9.6.1 右侧面板的左缘拖宽把手：
 * - 8px 热区跨在面板边界上（易抓），中央 1.5px 分隔线平时隐形；
 * - 悬停 / 抓取时亮起品牌色；抓取中整列高亮 + 面板内容加透明护板
 *   （防 iframe 抢走 pointer 事件）；
 * - 双击恢复默认宽度；键盘可达（左右键微调）。
 */
export const PanelResizeHandle = ({
  dragging,
  onPointerDown,
  onReset,
  onNudge,
}: {
  dragging: boolean
  onPointerDown: (event: React.PointerEvent) => void
  onReset: () => void
  /** 键盘微调：正数变宽、负数变窄（px） */
  onNudge: (delta: number) => void
}) => {
  const t = useTranslate()
  return (
    <>
      {/* 拖拽护板：盖住面板内容（含沙盒 iframe），保证 pointermove 不被打断 */}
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
