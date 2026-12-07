import { memo } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
// v1.46.0（用户命令 «مع سكيلتون ضيف هذه»）：Pegtop Loader（用户提供的组件）进驻骨架中心
// （旧 IconEyeOutline16 标签图标由 Pegtop Loader 取代）
import { PegtopLoader } from '../ui/PegtopLoader.js'
import styles from './PreviewSkeleton.module.css'

/**
 * Preview Skeleton（v9.7.5 → v1.46.0）：两个预览面板共用的「页面级」加载骨架。
 * 之前 WebProjectPanel 只有一行文字、ArtifactsPanel 只有一个图标 ——
 * 现在渲染期间展示与最终页面同构的骨架（浏览器栏 / 主视觉块 / 文本行 / 卡片），
 * 全部色块随主题变量走 + shimmer 扫光动画（motion-off / reduced-motion 静止）。
 * v1.46.0（用户命令 «مع سكيلتون ضيف هذه»）：中心加入用户提供的 Pegtop Loader
 * （三枚陀螺花错峰飞行）—— 骨架不再是纯色块，而是有生命的等待体验。
 * exiting=true：骨架淡出收场（200ms scale-down + fade），与 iframe 揭幕动画衔接。
 */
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
