import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import clsx from 'clsx'
import { ChevronRightIcon } from '../../base/lucideMood.js'
import { Markdown } from '../../markdown/Markdown.js'
import styles from './Reasoning.module.css'

/**
 * Reasoning disclosure aligned with the transcript.rs thought chip:
 * - Initializes open when mounted mid-stream so fast thinking bursts never
 *   flash collapsed or wait for a post-paint effect to appear.
 * - Uses a crisp 140ms grid 0fr/1fr fold (matching TOOL_FOLD_MS).
 * - Caps the thought body at 184px with an 18px gradient edge fade mask:
 *   live streams stay pinned to the bottom tail; settled manually-opened
 *   thoughts scroll smoothly with a hidden scrollbar.
 */

const THOUGHT_MAX_H = 184
const THOUGHT_FADE = 18

type ReasoningContextType = {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
}

const ReasoningContext = createContext<ReasoningContextType | undefined>(undefined)

function useReasoningContext() {
  const context = useContext(ReasoningContext)
  if (!context) {
    throw new Error('useReasoningContext must be used within a Reasoning provider')
  }
  return context
}

export type ReasoningProps = {
  children: ReactNode
  className?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  isStreaming?: boolean
}

function Reasoning({ children, className, open, onOpenChange, isStreaming }: ReasoningProps) {
  const streamingNow = Boolean(isStreaming)
  const [internalOpen, setInternalOpen] = useState(streamingNow)
  const [wasAutoOpened, setWasAutoOpened] = useState(streamingNow)
  const userToggledRef = useRef(false)
  const prevStreamingRef = useRef(streamingNow)

  const isControlled = open !== undefined
  const isOpen = isControlled ? open : internalOpen

  const handleOpenChange = (newOpen: boolean) => {
    userToggledRef.current = true
    if (!isControlled) {
      setInternalOpen(newOpen)
    }
    onOpenChange?.(newOpen)
  }

  useEffect(() => {
    const rising = Boolean(isStreaming) && !prevStreamingRef.current
    if (rising) {
      userToggledRef.current = false
      if (!isControlled) setInternalOpen(true)
      setWasAutoOpened(true)
    } else if (isStreaming && !wasAutoOpened) {
      if (!isControlled) setInternalOpen(true)
      setWasAutoOpened(true)
    } else if (!isStreaming && prevStreamingRef.current && wasAutoOpened && !userToggledRef.current) {
      if (!isControlled) setInternalOpen(false)
      else onOpenChange?.(false)
      setWasAutoOpened(false)
    }
    prevStreamingRef.current = Boolean(isStreaming)
  }, [isStreaming, wasAutoOpened, isControlled, onOpenChange])

  return (
    <ReasoningContext.Provider
      value={{
        isOpen,
        onOpenChange: handleOpenChange,
      }}
    >
      <div className={clsx(styles.reasoning, className)}>{children}</div>
    </ReasoningContext.Provider>
  )
}

export type ReasoningTriggerProps = {
  children: ReactNode
  className?: string
} & ButtonHTMLAttributes<HTMLButtonElement>

function ReasoningTrigger({ children, className, ...props }: ReasoningTriggerProps) {
  const { isOpen, onOpenChange } = useReasoningContext()

  return (
    <button
      type="button"
      className={clsx(styles.trigger, isOpen && styles.triggerOpen, className)}
      onClick={() => onOpenChange(!isOpen)}
      aria-expanded={isOpen}
      {...props}
    >
      <span className={styles.triggerLabel}>{children}</span>
      <span className={clsx(styles.chevronWrap, isOpen && styles.chevronOpen)} aria-hidden>
        <ChevronRightIcon className={styles.chevron} />
      </span>
    </button>
  )
}

export type ReasoningContentProps = {
  children: ReactNode
  className?: string
  markdown?: boolean
  contentClassName?: string
  cacheKey?: string
  loading?: boolean
} & HTMLAttributes<HTMLDivElement>

function ReasoningContent({
  children,
  className,
  contentClassName,
  markdown = false,
  cacheKey,
  loading = false,
  ...props
}: ReasoningContentProps) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const { isOpen } = useReasoningContext()
  const [contentH, setContentH] = useState(0)
  const [fade, setFade] = useState({ top: false, bottom: false })
  const followTailRef = useRef(true)

  const updateFade = (top: boolean, bottom: boolean) => {
    setFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }))
  }

  useEffect(() => {
    const el = contentRef.current
    if (!el) return
    const measure = () => {
      const next = el.offsetHeight
      setContentH((prev) => (prev === next ? prev : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [isOpen])

  const capped = contentH > THOUGHT_MAX_H
  const scrollable = isOpen && capped

  // While streaming, keep the bottom tail pinned so fresh reasoning tokens are
  // always visible live. useLayoutEffect pins before paint, so each new token
  // line never flashes at the clipped bottom edge for a frame. On manual open
  // after settle, pin to the bottom tail once so the user opens right where
  // the thought concluded.
  useLayoutEffect(() => {
    const el = viewportRef.current
    if (!el || !isOpen) return
    if (loading) {
      if (followTailRef.current) {
        el.scrollTop = el.scrollHeight
        updateFade(el.scrollTop > 1, false)
      }
      return
    }
    if (followTailRef.current) {
      el.scrollTop = el.scrollHeight
    }
    updateFade(el.scrollTop > 1, el.scrollTop + el.clientHeight < el.scrollHeight - 1)
  }, [isOpen, loading, contentH])

  useEffect(() => {
    if (!loading) {
      followTailRef.current = true
    }
  }, [loading])

  const mask = capped
    ? `linear-gradient(to bottom, transparent 0, #000 ${fade.top ? THOUGHT_FADE : 0}px, #000 calc(100% - ${fade.bottom ? THOUGHT_FADE : 0}px), transparent 100%)`
    : undefined

  const content = markdown ? (
    <Markdown
      className={contentClassName ?? undefined}
      content={children as string}
      loading={loading}
      cacheKey={cacheKey ?? 'reasoning'}
      disableLink
    />
  ) : (
    children
  )

  return (
    <div
      className={clsx(styles.fold, isOpen && styles.foldOpen, className)}
      aria-hidden={!isOpen}
      {...props}
    >
      <div className={styles.foldInner}>
        <div
          ref={viewportRef}
          className={clsx(styles.viewport, scrollable && styles.viewportScrollable)}
          style={{
            height: capped ? `${THOUGHT_MAX_H}px` : undefined,
            WebkitMaskImage: mask,
            maskImage: mask,
          }}
          onScroll={
            scrollable
              ? (event) => {
                  const el = event.currentTarget
                  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 8
                  if (loading) {
                    followTailRef.current = atBottom
                  }
                  setFade({
                    top: el.scrollTop > 1,
                    bottom: el.scrollTop + el.clientHeight < el.scrollHeight - 1,
                  })
                }
              : undefined
          }
        >
          <div
            ref={contentRef}
            dir="auto"
            className={clsx(styles.contentInner, markdown ? undefined : contentClassName)}
          >
            {content}
          </div>
        </div>
      </div>
    </div>
  )
}

export { Reasoning, ReasoningTrigger, ReasoningContent }
