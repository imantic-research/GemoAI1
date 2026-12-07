import clsx from 'clsx'
import { memo } from 'react'
import styles from './Skeleton.module.css'

/**
 * Skeleton Loading（v9.6 统一骨架屏）：
 * 加载中的真实区域（会话列表 / 插件目录 / 预览面板）显示与内容同构的骨架 ——
 * 不再闪现空白或突兀弹跳。规则：
 * - shimmer 动画遵循全局 Motion 总开关（body.motion-off 即时停住；v1.8.0 起系统
 *   Reduce Motion 不再参与判定 —— 所有设备一律播放，开关是唯一真源）；
 * - 行高与真实内容一致（24px 行 + 间距），避免加载完成后跳动；
 * - 圆角 / 尺寸通过 className 组合，不引入新颜色变量。
 */

export const SkeletonLine = memo(function SkeletonLine({
  width,
  className,
}: {
  /** 宽度：CSS 长度（百分比或 px） */
  width?: string
  className?: string
}) {
  return <span className={clsx(styles.line, className)} style={width ? { width } : undefined} aria-hidden />
})

/** 单个会话行骨架：头像位 + 两行文字 */
export const SkeletonSessionRow = memo(function SkeletonSessionRow() {
  return (
    <div className={styles.sessionRow} aria-hidden>
      <span className={styles.sessionAvatar} />
      <span className={styles.sessionLines}>
        <SkeletonLine width="72%" />
        <SkeletonLine width="46%" className={styles.lineDim} />
      </span>
    </div>
  )
})

/** 会话列表骨架：n 行（默认 4） */
export const SkeletonSessionList = memo(function SkeletonSessionList({ rows = 4 }: { rows?: number }) {
  return (
    <div className={styles.list} role="status" aria-label="loading">
      {Array.from({ length: rows }, (_, index) => (
        <SkeletonSessionRow key={index} />
      ))}
    </div>
  )
})

/** 通用卡片骨架（插件目录 / 预览面板）：图标 + 标题行 + 两行描述 */
export const SkeletonCard = memo(function SkeletonCard() {
  return (
    <div className={styles.card} aria-hidden>
      <span className={styles.cardIcon} />
      <span className={styles.cardLines}>
        <SkeletonLine width="58%" />
        <SkeletonLine width="92%" className={styles.lineDim} />
        <SkeletonLine width="74%" className={styles.lineDim} />
      </span>
    </div>
  )
})

/** 网格骨架（插件中心）：cols 列 × rows 行 */
export const SkeletonGrid = memo(function SkeletonGrid({
  rows = 3,
  cols = 2,
}: {
  rows?: number
  cols?: number
}) {
  return (
    <div className={styles.grid} role="status" aria-label="loading" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
      {Array.from({ length: rows * cols }, (_, index) => (
        <SkeletonCard key={index} />
      ))}
    </div>
  )
})

/** 面板骨架（Artifacts / Preview 打开时） */
export const SkeletonPanel = memo(function SkeletonPanel() {
  return (
    <div className={styles.panel} role="status" aria-label="loading">
      <div className={styles.panelHead}>
        <SkeletonLine width="96px" />
        <SkeletonLine width="64px" className={styles.lineDim} />
      </div>
      <SkeletonLine width="100%" />
      <SkeletonLine width="100%" />
      <SkeletonLine width="84%" />
      <SkeletonLine width="92%" />
    </div>
  )
})
