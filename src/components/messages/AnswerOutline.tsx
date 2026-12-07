import { memo, useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { isMotionOff } from '../../app/appearance.js'
import styles from './AnswerOutline.module.css'

/**
 * v9.6.1 长回答导航（Long Response Navigation）：
 * 回答完成后，若正文含 ≥ 4 个标题，在正文上方展示一枚轻量「目录条」——
 * 点击芯片平滑滚动到对应标题。流式期间不出现，历史短回答不出现。
 * 不侵入 Markdown 渲染：直接查询已渲染的 h1–h4（无 ID 注入、无 AST 改动）。
 */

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
  /** 流式结束后才评估（流式中标题一直在变） */
  active: boolean
  /** 正文内容签名：内容变化后重新收集标题 */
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
    // v1.1.0：提交帧后再收集标题 —— 流式收尾时平滑渲染器还没把最终全文 snap 进
    // DOM（兄弟组件的 effect 顺序更晚），直接 query 会漏掉末尾标题（大纲缺章 /
    // <4 条时整块不出现且不再重算）。双 rAF：等布局与平滑渲染的 snap 全部落定。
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
