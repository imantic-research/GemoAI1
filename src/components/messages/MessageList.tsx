import clsx from 'clsx'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import { selectMessageVersion } from '../../services/chat/store/index.js'
import type { Session } from '../../services/chat/types.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { AssistantMessage } from './AssistantMessage.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { UserMessage } from './UserMessage.js'
import type { Message } from '../../services/chat/types.js'

/**
 * 会话共用可重试的附件上传失败入口，覆盖当前提问与历史消息中的附件。
 * 点击后按失败的回答重新补传附件并请求。
 */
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

/** 距底部小于该值时视为在底部，流式内容增长时跟随 */
const STICKY_THRESHOLD = 40
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

// ---------- v1.17.0 渐进渲染窗口（性能：长会话只挂载可见切片） ----------
// 旧实现一次性渲染会话全部消息（数百条 = 数千个 DOM 子树，切会话/流式更新时
// 全量 reconcile）。现在默认只挂载最近 WINDOW_INITIAL 条；向上滚动触顶哨兵
// 时按 WINDOW_STEP 扩窗，并锚定阅读位置（scrollTop 差值补偿）。全部消息仍
// 可达（一直滚到头），分支切换 / 版本选择 / 上传重试不受影响。
const WINDOW_INITIAL = 60
const WINDOW_STEP = 40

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
  const sentinelRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  const messages = getVisibleMessages(session)
  // 渐进窗口：切会话重置为最近 60 条（历史进入不丢 —— 顶部哨兵按需扩窗）
  const [windowSize, setWindowSize] = useState(WINDOW_INITIAL)
  // v1.48.3：顶部毛玻璃幕布 —— 是否滚离会话顶部（滚动监听里翻转，同值 bail-out）
  const [atTop, setAtTop] = useState(true)
  useEffect(() => {
    setWindowSize(WINDOW_INITIAL)
  }, [session.id])
  const hiddenCount = Math.max(0, messages.length - windowSize)
  const visibleMessages = hiddenCount > 0 ? messages.slice(hiddenCount) : messages
  // 顶部扩窗：先记锚（scrollTop / scrollHeight），扩窗后按高度差恢复阅读位置
  const expandWindow = useCallback(() => {
    const el = scrollRef.current
    if (!el || messages.length <= visibleMessages.length) {
      return
    }
    const prevHeight = el.scrollHeight
    const prevTop = el.scrollTop
    setWindowSize((size) => size + WINDOW_STEP)
    requestAnimationFrame(() => {
      const next = scrollRef.current
      if (next) {
        next.scrollTop = next.scrollHeight - prevHeight + prevTop
        scrollTopRef.current = next.scrollTop
      }
    })
  }, [messages.length, visibleMessages.length])
  // 触顶哨兵：进入视口即扩窗（root = 会话滚动层）
  useEffect(() => {
    const sentinel = sentinelRef.current
    const scroll = scrollRef.current
    if (!sentinel || !scroll || hiddenCount === 0) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          expandWindow()
        }
      },
      { root: scroll, rootMargin: '600px 0px 0px 0px' }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [expandWindow, hiddenCount])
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
  // 入场动画只作用于「本次视图期间新到达」的消息：挂载时间戳在会话切换时重置，
  // 历史消息（createdAt 更早）不重播动画，翻会话不闪烁。
  const mountTimeRef = useRef(Date.now())
  useEffect(() => {
    mountTimeRef.current = Date.now()
  }, [session.id])
  const isAgentSession = session.mode === 'agent'
  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el && stickyRef.current) {
      el.scrollTop = el.scrollHeight
      scrollTopRef.current = el.scrollTop
    }
  }, [])

  // 内容、键盘和输入框高度变化时，继续遵循当前跟随状态。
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

  // 切换版本后将选择器留在原位置，避免回答长短变化导致操作区跳出视口。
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

  useEffect(closeSearchPanel, [session.id, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      stickyRef.current = false
      closeSearchPanel()
      selectMessageVersion(session.id, messageId)
    },
    [session.id, streaming]
  )

  // 跨移动端断点时切换滚动层，并保持输入框及当前阅读位置。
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
      // 仅在用户向上滚动时停止跟随底部，布局或内容增高时保持跟随状态。
      if (nearBottom) {
        stickyRef.current = true
      } else if (el.scrollTop < scrollTopRef.current) {
        stickyRef.current = false
      }
      scrollTopRef.current = el.scrollTop
      // v1.48.3（用户命令 «في شات شوف كيف علوي كيف مخرب اعمله يا ضبابي خفيف»）：
      // 消息滚过会话顶部时给一条毛玻璃幕布（与输入区底部幕布对称）—— 内容从
      // 顶部边缘淡出而不是被硬裁。值相同 setState 直接 bail-out，不产生多余渲染。
      const atTop = el.scrollTop <= 24
      setAtTop((previous) => (previous === atTop ? previous : atTop))
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [isMobile, scrollToBottom])

  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  return (
    <ScrollToBottomContext.Provider value={scrollToBottom}>
      <div className={styles.container}>
        {/* v1.48.3：顶部毛玻璃幕布 —— 内容滚出会话顶部时轻柔模糊淡出（消用户报
            告的「顶部被硬裁/破损」感）；滚回顶部时整条隐形，不遮第一条消息。 */}
        <div className={clsx(styles.topFade, !atTop && styles.topFadeOn)} aria-hidden />
        <div ref={scrollRef} className={styles.scroll}>
          <div ref={contentRef} className={styles.column} data-message-column>
            {/* v1.17.0 顶部扩窗哨兵（窗口未满时占位） */}
            {hiddenCount > 0 ? <div ref={sentinelRef} aria-hidden /> : null}
            {visibleMessages.map((message, index) => {
              const absoluteIndex = hiddenCount + index
              return message.role === 'user' ? (
                <UserMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  retryUploadId={uploadRetryId}
                  isFirst={absoluteIndex === 0}
                  isLast={absoluteIndex === lastIndex || absoluteIndex === lastIndex - 1}
                  busy={streaming}
                  animate={message.createdAt > mountTimeRef.current}
                  agent={isAgentSession}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                />
              ) : (
                <AssistantMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  isLast={absoluteIndex === lastIndex}
                  streaming={streaming && absoluteIndex === lastIndex}
                  busy={streaming}
                  animate={message.createdAt > mountTimeRef.current}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                />
              )
            })}
          </div>
        </div>
        {/* v1.0.7：右缘问题导航圆点（SessionTimeline）连同样plugin-timeline 开关已彻底
            移除 —— 与 Preview 面板互相干扰且不再有人引用；执行时间线（Round 容器）在
            每条回复内呈现（AgentCards）。 */}
        {footer}
      </div>
    </ScrollToBottomContext.Provider>
  )
}
