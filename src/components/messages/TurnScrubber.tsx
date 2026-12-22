import { memo, useEffect, useRef, useState, type RefObject } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { isMotionOff } from '../../app/appearance.js'
import { TURN_SCRUBBER_MIN, type TurnMarker } from './messageEnhancements.js'
import styles from './TurnScrubber.module.css'

/**
 * Minimalist Google AI / AI Studio turn scrubber rail (#13):
 * - Auto-hides on narrow screens and short conversations (< 3 user turns).
 * - Renders hairline horizontal ticks along the inline-end edge.
 * - Hover/focus shows an unclipped floating preview card aligned to the
 *   exact tick row; clicking jumps smoothly (instant under body.motion-off).
 */
export const TurnScrubber = memo(function TurnScrubber({
  turns,
  scrollRef,
}: {
  turns: TurnMarker[]
  scrollRef: RefObject<HTMLDivElement | null>
}) {
  const t = useTranslate()
  const hostRef = useRef<HTMLDivElement>(null)
  const [activeId, setActiveId] = useState<string | null>(() => turns.at(-1)?.id ?? null)
  const [hovered, setHovered] = useState<{ turn: TurnMarker; y: number } | null>(null)

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || turns.length < TURN_SCRUBBER_MIN) {
      return
    }

    let rafId = 0
    const computeActive = () => {
      rafId = 0
      const scrollRect = scroller.getBoundingClientRect()
      const focusY = scrollRect.top + Math.min(180, scrollRect.height * 0.28)
      let current = turns[0]?.id ?? null
      for (const turn of turns) {
        const node = scroller.querySelector<HTMLElement>(
          `[data-turn-id="${CSS.escape(turn.id)}"]`
        )
        if (!node) {
          continue
        }
        const rect = node.getBoundingClientRect()
        if (rect.top <= focusY) {
          current = turn.id
        } else {
          break
        }
      }
      setActiveId((prev) => (prev === current ? prev : current))
    }

    const onScroll = () => {
      if (!rafId) {
        rafId = requestAnimationFrame(computeActive)
      }
    }

    computeActive()
    scroller.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll, { passive: true })
    return () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
      }
      scroller.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [scrollRef, turns])

  if (turns.length < TURN_SCRUBBER_MIN) {
    return null
  }

  const jumpToTurn = (id: string) => {
    const scroller = scrollRef.current
    if (!scroller) {
      return
    }
    const target = scroller.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(id)}"]`)
    if (!target) {
      return
    }
    setActiveId(id)
    target.scrollIntoView({
      behavior: isMotionOff() ? 'auto' : 'smooth',
      block: 'start',
    })
  }

  const showPreview = (turn: TurnMarker, el: HTMLElement) => {
    const host = hostRef.current
    if (!host) {
      return
    }
    const hostRect = host.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    setHovered({ turn, y: elRect.top + elRect.height / 2 - hostRect.top })
  }

  return (
    <div ref={hostRef} className={styles.host}>
      <nav
        className={styles.rail}
        aria-label={t('turnScrubberAria')}
        onMouseLeave={() => setHovered(null)}
      >
        {turns.map((turn) => {
          const active = turn.id === activeId
          return (
            <button
              key={turn.id}
              type="button"
              className={clsx(styles.item, active && styles.itemActive)}
              aria-label={t('turnScrubberItem', { index: turn.index, text: turn.label })}
              aria-current={active ? 'location' : undefined}
              onMouseEnter={(e) => showPreview(turn, e.currentTarget)}
              onFocus={(e) => showPreview(turn, e.currentTarget)}
              onBlur={() => setHovered(null)}
              onClick={() => jumpToTurn(turn.id)}
            >
              <span className={styles.tick} aria-hidden />
            </button>
          )
        })}
      </nav>
      {hovered ? (
        <div
          className={styles.preview}
          dir="auto"
          role="tooltip"
          style={{ top: `${hovered.y}px` }}
        >
          <span className={styles.previewIndex}>{hovered.turn.index}</span>
          <span className={styles.previewText}>{hovered.turn.label}</span>
        </div>
      ) : null}
    </div>
  )
})
