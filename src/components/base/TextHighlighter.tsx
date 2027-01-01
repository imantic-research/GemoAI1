import clsx from 'clsx'
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import styles from './TextHighlighter.module.css'

export type HighlightDirection = 'ltr' | 'rtl' | 'ttb' | 'btt'

export type TextHighlighterTransition = {
  duration?: number
  delay?: number
  easing?: string
}

export type TextHighlighterInViewOptions = {
  once?: boolean
  initial?: boolean
  amount?: number
}

export type TextHighlighterProps = {
  children: ReactNode
  as?: ElementType
  triggerType?: 'hover' | 'ref' | 'inView' | 'auto'
  transition?: TextHighlighterTransition
  useInViewOptions?: TextHighlighterInViewOptions
  className?: string
  highlightColor?: string
  direction?: HighlightDirection
} & HTMLAttributes<HTMLElement>

export type TextHighlighterRef = {
  animate: (direction?: HighlightDirection) => void
  reset: () => void
}

const DEFAULT_TRANSITION: Required<TextHighlighterTransition> = {
  duration: 0.72,
  delay: 0.08,
  easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
}

const DEFAULT_IN_VIEW: Required<TextHighlighterInViewOptions> = {
  once: true,
  initial: false,
  amount: 0.1,
}

const getBackgroundSize = (direction: HighlightDirection, animated: boolean): string => {
  if (direction === 'ttb' || direction === 'btt') {
    return animated ? '100% 100%' : '100% 0%'
  }
  return animated ? '100% 100%' : '0% 100%'
}

const getBackgroundPosition = (direction: HighlightDirection): string => {
  switch (direction) {
    case 'rtl':
      return '100% 0%'
    case 'ttb':
      return '0% 0%'
    case 'btt':
      return '0% 100%'
    case 'ltr':
    default:
      return '0% 0%'
  }
}

export const detectHighlightDirection = (text: string): HighlightDirection =>
  /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/.test(text) ? 'rtl' : 'ltr'

/**
 * TextHighlighter — Editorial sweep highlighter adapted to Gemo's zero-bloat
 * React stack (no extra motion dependency) with full RTL/LTR/TTB/BTT sweep
 * directions, clone box-decoration across wrapped lines, and strict
 * body.motion-off compliance.
 */
export const TextHighlighter = forwardRef<TextHighlighterRef, TextHighlighterProps>(
  (
    {
      children,
      as = 'span',
      triggerType = 'inView',
      transition,
      useInViewOptions,
      className,
      highlightColor,
      direction = 'ltr',
      onMouseEnter,
      onMouseLeave,
      ...props
    },
    ref
  ) => {
    const containerRef = useRef<HTMLElement | null>(null)
    const [manualActive, setManualActive] = useState(false)
    const [hovered, setHovered] = useState(false)
    const [inView, setInView] = useState(
      triggerType === 'auto' || (triggerType === 'inView' && (useInViewOptions?.initial ?? DEFAULT_IN_VIEW.initial))
    )
    const [currentDirection, setCurrentDirection] = useState<HighlightDirection>(direction)

    useEffect(() => {
      setCurrentDirection(direction)
    }, [direction])

    const once = useInViewOptions?.once ?? DEFAULT_IN_VIEW.once
    const amount = useInViewOptions?.amount ?? DEFAULT_IN_VIEW.amount

    useEffect(() => {
      if (triggerType !== 'inView') {
        return
      }
      const el = containerRef.current
      if (!el || typeof IntersectionObserver === 'undefined') {
        setInView(true)
        return
      }
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0]
          if (!entry) {
            return
          }
          if (entry.isIntersecting) {
            setInView(true)
            if (once) {
              observer.disconnect()
            }
          } else if (!once) {
            setInView(false)
          }
        },
        { threshold: Math.max(0, Math.min(1, amount)) }
      )
      observer.observe(el)
      return () => observer.disconnect()
    }, [triggerType, once, amount])

    useImperativeHandle(ref, () => ({
      animate: (nextDirection?: HighlightDirection) => {
        if (nextDirection) {
          setCurrentDirection(nextDirection)
        }
        setManualActive(true)
      },
      reset: () => setManualActive(false),
    }))

    const shouldAnimate =
      triggerType === 'hover'
        ? hovered
        : triggerType === 'inView'
          ? inView
          : triggerType === 'ref'
            ? manualActive
            : true

    const resolvedDuration = transition?.duration ?? DEFAULT_TRANSITION.duration
    const resolvedDelay = transition?.delay ?? DEFAULT_TRANSITION.delay
    const resolvedEasing = transition?.easing ?? DEFAULT_TRANSITION.easing

    const style = useMemo<CSSProperties>(
      () =>
        ({
          '--th-color': highlightColor,
          '--th-pos': getBackgroundPosition(currentDirection),
          '--th-size': getBackgroundSize(currentDirection, shouldAnimate),
          '--th-duration': `${resolvedDuration}s`,
          '--th-delay': `${resolvedDelay}s`,
          '--th-ease': resolvedEasing,
        }) as CSSProperties,
      [highlightColor, currentDirection, shouldAnimate, resolvedDuration, resolvedDelay, resolvedEasing]
    )

    const ElementTag = (as || 'span') as ElementType

    return (
      <ElementTag
        ref={containerRef}
        className={styles.root}
        onMouseEnter={(event: React.MouseEvent<HTMLElement>) => {
          if (triggerType === 'hover') {
            setHovered(true)
          }
          onMouseEnter?.(event)
        }}
        onMouseLeave={(event: React.MouseEvent<HTMLElement>) => {
          if (triggerType === 'hover') {
            setHovered(false)
          }
          onMouseLeave?.(event)
        }}
        {...props}
      >
        <span
          className={clsx(styles.highlight, className)}
          data-active={shouldAnimate ? 'true' : 'false'}
          style={style}
        >
          {children}
        </span>
      </ElementTag>
    )
  }
)

TextHighlighter.displayName = 'TextHighlighter'

export default TextHighlighter
