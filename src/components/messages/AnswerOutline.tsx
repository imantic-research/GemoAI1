import { memo, useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { isMotionOff } from '../../app/appearance.js'
import styles from './AnswerOutline.module.css'

type OutlineItem = {
  id: number
  text: string
  depth: number
  element: Element
}

export const AnswerOutline = memo(function AnswerOutline({
  bodyRef,
  active,
  content,
}: {
  bodyRef: React.RefObject<HTMLDivElement | null>
  active: boolean
  content: string
}) {
  const t = useTranslate()
  const [items, setItems] = useState<OutlineItem[]>([])

  useEffect(() => {
    if (!active) {
      setItems([])
      return
    }
    const root = bodyRef.current
    if (!root) {
      return
    }
    let cancelled = false
    const frame = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (cancelled) {
          return
        }
        const liveRoot = bodyRef.current
        if (!liveRoot) {
          return
        }
        const nodes = Array.from(liveRoot.querySelectorAll<HTMLElement>('h1, h2, h3, h4'))
        setItems(
          nodes
            .map((element, index) => ({
              id: index,
              element,
              text: (element.textContent ?? '').trim(),
              depth: Number(element.tagName.slice(1)),
            }))
            .filter((item) => item.text.length > 0 && item.text.length <= 120)
        )
      })
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [active, content, bodyRef])

  if (!active || items.length < 4) {
    return null
  }

  return (
    <nav className={styles.outline} aria-label={t('answerOutline')}>
      <span className={styles.outlineLabel}>{t('answerOutline')}</span>
      <div className={styles.outlineChips}>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={clsx(styles.outlineChip, item.depth >= 3 && styles.outlineChipNested)}
            title={item.text}
            onClick={() => {
              item.element.scrollIntoView({
                behavior: isMotionOff() ? 'auto' : 'smooth',
                block: 'start',
              })
            }}
          >
            <span className={styles.outlineChipText}>{item.text}</span>
          </button>
        ))}
      </div>
    </nav>
  )
})
