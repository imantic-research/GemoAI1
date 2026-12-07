import { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { PreviewSkeleton } from './PreviewSkeleton.js'
import styles from './PreviewSurface.module.css'

/**
 * v1.56.0 — سطح المعاينة الموحّد (PreviewSurface).
 *
 * المشكلة الجذرية: كان في المشروع سطحان مختلفان للمعاينة (لوحة الـArtifact
 * ولوحة الـWebProject) بمنطق تحميل وسكيلتون و«شاشة بيضاء» مكرّر مرتين، وكل
 * واحد يخطئ بطريقته. الآن مسار واحد لكل المسارات:
 *   - iframe واحد بمنطق تحميل حقيقي (onLoad) وسكيلتون يظهر فقط أثناء التحميل؛
 *   - فشل التحميل أو مستند فارغ ⇒ حالة صريحة بزر «افتح في تبويب جديد» بدل
 *     مستطيل أبيض صامت (سبب شكوى المستخدم «الـpreview فاضية»).
 *
 * لا تقدّم مزيّف: السكيلتون مرتبط بـ onLoad الحقيقي، والمهلة القصوى تكشف
 * التعليق فقط (لا تُظهِر نجاحًا وهميًا).
 */

const LOAD_STALL_MS = 12_000

export const PreviewSurface = ({
  title,
  srcDoc,
  widthClass,
  reveal = false,
  onOpenExternal,
  className,
  frameRef: externalFrameRef,
}: {
  title: string
  srcDoc: string
  widthClass?: string
  reveal?: boolean
  onOpenExternal?: () => void
  className?: string
  /** يمرّره صاحب اللوحة لأغراض الطباعة / فحص الإطار */
  frameRef?: React.RefObject<HTMLIFrameElement>
}) => {
  const t = useTranslate()
  const [loading, setLoading] = useState(true)
  const [stalled, setStalled] = useState(false)
  const internalFrameRef = useRef<HTMLIFrameElement>(null)
  const frameRef = (externalFrameRef ?? internalFrameRef) as React.RefObject<HTMLIFrameElement>

  useEffect(() => {
    setLoading(true)
    setStalled(false)
    if (!srcDoc) {
      return
    }
    const timer = window.setTimeout(() => setStalled(true), LOAD_STALL_MS)
    return () => window.clearTimeout(timer)
  }, [srcDoc])

  const empty = srcDoc.trim().length === 0
  const showSkeleton = !empty && loading
  const showFallback = empty || (stalled && loading)

  return (
    <div className={clsx(styles.surface, className)}>
      {showSkeleton ? <PreviewSkeleton exiting={stalled} /> : null}
      {!empty ? (
        <iframe
          ref={frameRef}
          className={clsx(
            styles.frame,
            widthClass,
            reveal && styles.reveal,
            loading && styles.frameHidden
          )}
          title={title}
          sandbox="allow-scripts allow-modals allow-forms allow-popups"
          srcDoc={srcDoc}
          onLoad={() => {
            setLoading(false)
            setStalled(false)
          }}
        />
      ) : null}
      {showFallback ? (
        <div className={styles.fallback} role="status">
          <p className={styles.fallbackText}>{empty ? t('previewEmptyBody') : t('previewStalledBody')}</p>
          {onOpenExternal ? (
            <button type="button" className={styles.fallbackAction} onClick={onOpenExternal}>
              {t('artifactOpenNew')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
