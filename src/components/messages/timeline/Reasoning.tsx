import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import clsx from 'clsx'
import { ChevronDownIcon } from '../../base/lucideMood.js'
import { Markdown } from '../../markdown/Markdown.js'
import styles from './Reasoning.module.css'

/**
 * prompt-kit Reasoning (latest) — from-the-roots redesign of the thinking UI.
 * https://www.prompt-kit.com/docs/reasoning
 *
 * Reasoning = context provider (open/closed) with prompt-kit's streaming
 * behavior: it opens automatically while reasoning streams and STAYS open
 * after the turn completes (auto-collapse is removed; the user toggles it).
 * ReasoningTrigger = text button with a 180° chevron, ReasoningContent =
 * animated maxHeight driven by ResizeObserver, with the app Markdown.
 */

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
  const [internalOpen, setInternalOpen] = useState(false)
  const [wasAutoOpened, setWasAutoOpened] = useState(false)
  const userToggledRef = useRef(false)
  const prevStreamingRef = useRef(false)

  const isControlled = open !== undefined
  const isOpen = isControlled ? open : internalOpen

  const handleOpenChange = (newOpen: boolean) => {
    userToggledRef.current = true
    if (!isControlled) {
      setInternalOpen(newOpen)
    }
    onOpenChange?.(newOpen)
  }

  // v-next: يفتح تلقائيًا مع بداية بث التفكير، ويقفل تلقائيًا لما يخلص —
  // إلا إذا فتحه أو قفله المستخدم يدويًا خلال البث (userToggledRef).
  useEffect(() => {
    const rising = !!isStreaming && !prevStreamingRef.current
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
    prevStreamingRef.current = !!isStreaming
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
      className={clsx(styles.trigger, className)}
      onClick={() => onOpenChange(!isOpen)}
      aria-expanded={isOpen}
      {...props}
    >
      <span className={styles.triggerLabel}>{children}</span>
      <div className={clsx(styles.chevronWrap, isOpen && styles.chevronOpen)}>
        <ChevronDownIcon className={styles.chevron} aria-hidden />
      </div>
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
  const contentRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const { isOpen } = useReasoningContext()

  useEffect(() => {
    if (!contentRef.current || !innerRef.current) return

    const observer = new ResizeObserver(() => {
      if (contentRef.current && innerRef.current && isOpen) {
        contentRef.current.style.maxHeight = `${innerRef.current.scrollHeight}px`
      }
    })

    observer.observe(innerRef.current)

    if (isOpen) {
      contentRef.current.style.maxHeight = `${innerRef.current.scrollHeight}px`
    }

    return () => observer.disconnect()
  }, [isOpen])

  /* مسار Markdown: contentClassName يطبَّق على جذر Markdown نفسه؛
     مسار النص الخام: على الحاوية الداخلية — نفس تقسيم prompt-kit مع
     تكييف الجذر الصحيح لمسار التطبيق. (v0.7.6: لا طبقة ضبابية لذيل البث
     بعد اليوم — الحركة الوحيدة هي ولادة الكلمات TextGenerateEffect.) */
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
      ref={contentRef}
      className={clsx(styles.content, isOpen && styles.contentOpen, className)}
      style={{
        maxHeight: isOpen ? contentRef.current?.scrollHeight : '0px',
      }}
      {...props}
    >
      <div
        ref={innerRef}
        className={clsx(styles.contentInner, markdown ? undefined : contentClassName)}
      >
        {content}
      </div>
    </div>
  )
}

export { Reasoning, ReasoningTrigger, ReasoningContent }
