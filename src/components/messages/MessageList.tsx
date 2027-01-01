import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isMotionOff } from '../../app/appearance.js'
import { useIsMobile } from '../../app/viewport.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import {
  MESSAGE_WINDOW_INITIAL,
  clampMessageWindow,
  initialMessageWindow,
  shiftMessageWindowDown,
  shiftMessageWindowUp,
  syncMessageWindow,
  type MessageWindow,
} from '../../services/chat/messageWindow.js'
import { restoreCheckpoint, selectMessageVersion } from '../../services/chat/store/index.js'
import { useProviders } from '../../services/providers/store.js'
import type { Session } from '../../services/chat/types.js'
import { AssistantMessage } from './AssistantMessage.js'
import {
  CheckpointSeparator,
  MemorySavedSeparator,
  ModelSwitchSeparator,
  SessionCompactedSeparator,
} from './ChatEventSeparator.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { TurnScrubber } from './TurnScrubber.js'
import { UserMessage } from './UserMessage.js'
import { extractUserTurns } from './messageEnhancements.js'
import type { Message } from '../../services/chat/types.js'

const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}
import styles from './MessageList.module.css'

const STICKY_THRESHOLD = 40
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

// Kept as a local alias (the pure arithmetic lives in messageWindow.ts).
const WINDOW_INITIAL = MESSAGE_WINDOW_INITIAL

export const MessageList = ({
  session,
  streaming,
  footer,
}: {
  session: Session
  streaming: boolean
  footer: React.ReactNode
}) => {
  const isMobile = useIsMobile()
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const topSentinelRef = useRef<HTMLDivElement>(null)
  const bottomSentinelRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  const anchorRef = useRef<{ messageId: string; top: number } | null>(null)
  const pendingTurnJumpRef = useRef<string | null>(null)
  const messages = getVisibleMessages(session)

  /* Bounded, bidirectional window over the visible path: at most
     MESSAGE_WINDOW_MAX messages are mounted. The old window only grew and
     kept every message the user ever scrolled past in the DOM. */
  const [windowState, setWindowState] = useState<MessageWindow>(() => ({
    start: Math.max(0, messages.length - WINDOW_INITIAL),
    end: messages.length,
  }))
  const previousRef = useRef({ sessionId: session.id, length: messages.length })
  const effectiveWindow =
    previousRef.current.sessionId !== session.id
      ? initialMessageWindow(messages.length)
      : clampMessageWindow(windowState, messages.length)
  const messagesRef = useRef(messages)
  const windowRef = useRef(effectiveWindow)
  messagesRef.current = messages
  windowRef.current = effectiveWindow

  useLayoutEffect(() => {
    const previous = previousRef.current
    if (previous.sessionId !== session.id) {
      setWindowState(initialMessageWindow(messages.length))
      anchorRef.current = null
      pendingTurnJumpRef.current = null
    } else if (previous.length !== messages.length) {
      setWindowState((current) =>
        syncMessageWindow(
          clampMessageWindow(current, previous.length),
          previous.length,
          messages.length
        )
      )
    }
    previousRef.current = { sessionId: session.id, length: messages.length }
  }, [session.id, messages.length])

  const shiftUp = useCallback(() => {
    const el = scrollRef.current
    const current = windowRef.current
    const list = messagesRef.current
    if (!el || current.start <= 0) {
      return
    }
    const firstId = list[current.start]?.id
    if (firstId) {
      const anchorEl = el.querySelector<HTMLElement>(
        `[data-message-anchor="${CSS.escape(firstId)}"]`
      )
      if (anchorEl) {
        anchorRef.current = { messageId: firstId, top: anchorEl.getBoundingClientRect().top }
      }
    }
    stickyRef.current = false
    setWindowState((state) =>
      shiftMessageWindowUp(clampMessageWindow(state, list.length), list.length)
    )
  }, [])

  const shiftDown = useCallback(() => {
    const list = messagesRef.current
    if (windowRef.current.end >= list.length) {
      return
    }
    stickyRef.current = true
    setWindowState((state) =>
      shiftMessageWindowDown(clampMessageWindow(state, list.length), list.length)
    )
  }, [])

  const hasOlder = effectiveWindow.start > 0
  const hasNewer = effectiveWindow.end < messages.length

  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll || (!hasOlder && !hasNewer)) {
      return
    }
    const observers: IntersectionObserver[] = []
    if (hasOlder && topSentinelRef.current) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            shiftUp()
          }
        },
        { root: scroll, rootMargin: '600px 0px 0px 0px' }
      )
      observer.observe(topSentinelRef.current)
      observers.push(observer)
    }
    if (hasNewer && bottomSentinelRef.current) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            shiftDown()
          }
        },
        { root: scroll, rootMargin: '0px 0px 600px 0px' }
      )
      observer.observe(bottomSentinelRef.current)
      observers.push(observer)
    }
    return () => observers.forEach((observer) => observer.disconnect())
  }, [hasOlder, hasNewer, shiftUp, shiftDown])

  const hiddenCount = effectiveWindow.start
  const loadedMessages = messages.slice(hiddenCount)
  const visibleMessages = loadedMessages.slice(0, effectiveWindow.end - effectiveWindow.start)
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const lastMessageId = messages.at(-1)?.id
  const mountTimeRef = useRef(Date.now())
  useEffect(() => {
    mountTimeRef.current = Date.now()
  }, [session.id])
  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el && stickyRef.current) {
      el.scrollTop = el.scrollHeight
      scrollTopRef.current = el.scrollTop
    }
  }, [])

  useLayoutEffect(() => {
    const content = contentRef.current
    const scroll = scrollRef.current
    if (!content || !scroll) {
      return
    }
    const observer = new ResizeObserver(scrollToBottom)
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [isMobile, scrollToBottom])

  /* Keep the first visible message at the same viewport position after the
     window moves upward; moving down is a "return to latest" action and
     sticks to the bottom. */
  useLayoutEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) {
      return
    }
    const anchor = anchorRef.current
    if (anchor) {
      anchorRef.current = null
      const target = scroll.querySelector<HTMLElement>(
        `[data-message-anchor="${CSS.escape(anchor.messageId)}"]`
      )
      if (target) {
        scroll.scrollTop += target.getBoundingClientRect().top - anchor.top
      }
      scrollTopRef.current = scroll.scrollTop
      return
    }
    const pendingTurn = pendingTurnJumpRef.current
    if (pendingTurn) {
      pendingTurnJumpRef.current = null
      const target = scroll.querySelector<HTMLElement>(
        `[data-turn-id="${CSS.escape(pendingTurn)}"]`
      )
      if (target) {
        target.scrollIntoView({
          behavior: isMotionOff() ? 'auto' : 'smooth',
          block: 'start',
        })
      }
      scrollTopRef.current = scroll.scrollTop
      return
    }
    if (stickyRef.current) {
      scrollToBottom()
    }
  }, [windowState, scrollToBottom])

  useLayoutEffect(() => {
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += switcher.getBoundingClientRect().top - anchor.top
      }
      restoreScrollRef.current = null
      return
    }
    stickyRef.current = true
    scrollToBottom()
  }, [session.id, lastMessageId, scrollToBottom])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      stickyRef.current = false
      selectMessageVersion(session.id, messageId)
    },
    [session.id, streaming]
  )

  const jumpToTurn = useCallback((turnId: string): boolean => {
    const list = messagesRef.current
    const index = list.findIndex((message) => message.id === turnId)
    if (index < 0) {
      return false
    }
    const current = windowRef.current
    if (index >= current.start && index < current.end) {
      return false
    }
    // Target turn is outside the mounted window: move the window to include
    // it, then scroll to it after the render (preserves the v3 turn scrubber
    // over a bounded DOM).
    const start = Math.max(
      0,
      Math.min(index - 20, Math.max(0, list.length - 120))
    )
    const end = Math.min(list.length, start + 120)
    pendingTurnJumpRef.current = turnId
    stickyRef.current = false
    setWindowState({ start, end })
    return true
  }, [])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    if (stickyRef.current) {
      scrollToBottom()
    } else {
      el.scrollTop = scrollTopRef.current
    }
    const onScroll = () => {
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_THRESHOLD
      if (nearBottom) {
        stickyRef.current = true
      } else if (el.scrollTop < scrollTopRef.current) {
        stickyRef.current = false
      }
      scrollTopRef.current = el.scrollTop
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [isMobile, scrollToBottom])

  const providers = useProviders((state) => state.providers)
  const modelNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const provider of providers) {
      for (const model of provider.models) {
        if (!map.has(model.id)) {
          map.set(model.id, model.name || model.id)
        }
      }
    }
    return map
  }, [providers])

  const { modelSwitchById, checkpointAfterId } = useMemo(() => {
    const switchMap = new Map<string, string>()
    const checkpointSet = new Set<string>()
    let prevAssistantId: string | null = null
    let prevAssistantModel: string | null = null
    let pendingUserId: string | null = null

    for (const item of messages) {
      if (item.role === 'user') {
        pendingUserId = item.id
        continue
      }
      if (item.model && prevAssistantModel && prevAssistantModel !== item.model) {
        const displayName = modelNameById.get(item.model) ?? item.model
        switchMap.set(pendingUserId ?? item.id, displayName)
        if (prevAssistantId) {
          checkpointSet.add(prevAssistantId)
        }
      }
      if (item.model) {
        prevAssistantModel = item.model
      }
      prevAssistantId = item.id
      pendingUserId = null
    }
    return { modelSwitchById: switchMap, checkpointAfterId: checkpointSet }
  }, [messages, modelNameById])

  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  const userTurns = useMemo(() => extractUserTurns(messages), [messages])
  return (
    <ScrollToBottomContext.Provider value={scrollToBottom}>
      <div className={styles.container}>
        {/* v0.7.1 (user: «في شات في الجزأ العلوي في مثل الضوء الخافت أو مائل
            بأزرق زيله») — the frosted top curtain (blur + blue-tinted base wash)
            is removed at the root. Content now leaves the top edge cleanly. */}
        <div ref={scrollRef} className={styles.scroll}>
          <div ref={contentRef} className={styles.column} data-message-column>
            {}
            {hiddenCount > 0 ? <div ref={topSentinelRef} aria-hidden /> : null}
            {visibleMessages.map((message, index) => {
              const absoluteIndex = hiddenCount + index
              const switchedModelName = modelSwitchById.get(message.id)
              const showCheckpoint =
                message.role === 'assistant' &&
                (Boolean(message.checkpoint) ||
                  checkpointAfterId.has(message.id) ||
                  (Boolean(message.compacted) && absoluteIndex < lastIndex))
              return (
                <div
                  key={message.id}
                  className={styles.row}
                  data-message-anchor={message.id}
                >
                  {switchedModelName ? (
                    <ModelSwitchSeparator modelName={switchedModelName} />
                  ) : null}
                  {message.role === 'user' ? (
                    <UserMessage
                      sessionId={session.id}
                      message={message}
                      retryUploadId={uploadRetryId}
                      isFirst={absoluteIndex === 0}
                      isLast={absoluteIndex === lastIndex || absoluteIndex === lastIndex - 1}
                      busy={streaming}
                      animate={message.createdAt > mountTimeRef.current}
                      versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                      onSelectVersion={selectVersion}
                    />
                  ) : (
                    <>
                      <AssistantMessage
                        sessionId={session.id}
                        message={message}
                        isLast={absoluteIndex === lastIndex}
                        streaming={streaming && absoluteIndex === lastIndex}
                        busy={streaming}
                        animate={message.createdAt > mountTimeRef.current}
                        versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                        onSelectVersion={selectVersion}
                      />
                      {message.memorySaved && message.memorySaved.count > 0 ? (
                        <MemorySavedSeparator memorySaved={message.memorySaved} />
                      ) : null}
                      {message.compacted ? (
                        <SessionCompactedSeparator compacted={message.compacted} />
                      ) : null}
                      {showCheckpoint ? (
                        <CheckpointSeparator
                          label={message.checkpoint?.label ?? 'Checkpoint'}
                          onRestore={
                            !streaming && absoluteIndex < lastIndex
                              ? () => restoreCheckpoint(session.id, message.id)
                              : undefined
                          }
                        />
                      ) : null}
                    </>
                  )}
                </div>
              )
            })}
            {hasNewer ? <div ref={bottomSentinelRef} aria-hidden /> : null}
          </div>
        </div>
        <TurnScrubber turns={userTurns} scrollRef={scrollRef} onJump={jumpToTurn} />
        {}
        {footer}
      </div>
    </ScrollToBottomContext.Provider>
  )
}
