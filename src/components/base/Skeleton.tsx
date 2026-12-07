import clsx from 'clsx'
import { memo } from 'react'
import styles from './Skeleton.module.css'

export const SkeletonLine = memo(function SkeletonLine({
  width,
  className,
}: {
  width?: string
  className?: string
}) {
  return <span className={clsx(styles.line, className)} style={width ? { width } : undefined} aria-hidden />
})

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

export const SkeletonSessionList = memo(function SkeletonSessionList({ rows = 4 }: { rows?: number }) {
  return (
    <div className={styles.list} role="status" aria-label="loading">
      {Array.from({ length: rows }, (_, index) => (
        <SkeletonSessionRow key={index} />
      ))}
    </div>
  )
})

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
