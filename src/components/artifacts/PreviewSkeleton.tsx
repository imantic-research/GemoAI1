import { memo } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { PegtopLoader } from '../ui/PegtopLoader.js'
import styles from './PreviewSkeleton.module.css'

export const PreviewSkeleton = memo(function PreviewSkeleton({ exiting = false }: { exiting?: boolean }) {
  const t = useTranslate()
  return (
    <div className={clsx(styles.skeleton, exiting && styles.skeletonExit)} role="status" aria-live="polite">
      <div className={styles.chrome} aria-hidden>
        <span className={styles.dots}>
          <i />
          <i />
          <i />
        </span>
        <span className={styles.urlbar} />
      </div>
      <div className={styles.page} aria-hidden>
        <div className={styles.hero} />
        <div className={styles.lines}>
          <span style={{ width: '86%' }} />
          <span style={{ width: '68%' }} />
          <span style={{ width: '92%' }} />
          <span style={{ width: '44%' }} />
        </div>
        <div className={styles.cards}>
          <span />
          <span />
          <span />
        </div>
      </div>
      <div className={styles.label}>
        <PegtopLoader size={52} />
        <span className={styles.labelText}>{t('artifactLoading')}</span>
      </div>
    </div>
  )
})
