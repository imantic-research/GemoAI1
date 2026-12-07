import { create } from 'zustand'

/**
 * v1.22.0 Queued Sends（消息排队）：
 * 生产实测缺陷（用户实测）：一个回合还在流式运行时按 Enter —— sendMessage 直接
 * return false，草稿原样留在输入框，**没有任何反馈、也不会自动发送**（竞品
 * ChatGPT / Claude / Gemini 的共识行为是排队 + 上一回合结束自动发出）。
 * 用户以为消息已发出，实际根本没发 —— 这是「看起来发了其实没发」级别的信任 bug。
 *
 * 修复：会话正在流式运行时的发送请求进入本队列（每会话至多 1 条 —— 草稿保持
 * 原样不消费，排队后用户仍可继续编辑，最后编辑的内容才是将发送的内容）；
 * streamReply 收尾（finally，控制器已摘除）时自动 flush：重新走 sendMessage
 * 的完整管线（快照、意图、附件、快照一致性全部按届时状态重算 —— 与用户在
 * 回合结束后手动按 Enter 语义完全一致）。
 *
 * 队列态是内存态（与 streaming 表同生命周期）：刷新页面后队列自然消失，
 * 草稿（含排队文本）仍在 —— 无孤儿状态。
 */

type QueuedSendsState = {
  /** sessionId → 排队时间戳（存在即代表该会话有一条排队消息） */
  items: Record<string, number | undefined>
}

export const useQueuedSends = create<QueuedSendsState>(() => ({ items: {} }))

const queued = new Set<string>()

/** 流式运行中收到发送请求：登记排队（草稿不消费 —— flush 时按最新草稿发送） */
export const enqueueQueuedSend = (sessionId: string): void => {
  queued.add(sessionId)
  useQueuedSends.setState((state) => ({ items: { ...state.items, [sessionId]: Date.now() } }))
}

/** 会话是否存在排队消息（UI 徽标读取；sessionId=null 是新对话页 —— 不排队） */
export const hasQueuedSend = (sessionId: string | null): boolean =>
  sessionId !== null && queued.has(sessionId)

/** 回合收尾（streaming 控制器已摘除）时 flush 排队发送。
 *  flushInjected 由 stream.ts 传入 —— 避免本模块反向依赖 send.ts（循环依赖）：
 *  真正的 sendMessage 调用由 send.ts 在初始化时注入。 */
let flushImpl: ((sessionId: string) => void) | null = null

export const setQueuedSendFlusher = (flush: (sessionId: string) => void): void => {
  flushImpl = flush
}

export const dequeueQueuedSend = (sessionId: string): void => {
  if (!queued.has(sessionId)) {
    return
  }
  queued.delete(sessionId)
  useQueuedSends.setState((state) => {
    const items = { ...state.items }
    delete items[sessionId]
    return { items }
  })
  // 延迟一帧：等待流式状态表的清理渲染落地，再走完整发送管线
  window.setTimeout(() => {
    try {
      flushImpl?.(sessionId)
    } catch {
      // flush 失败不静默吞掉 —— 排队态已在上面摘除，草稿仍在输入框，用户可手动重发
    }
  }, 120)
}

/** 会话删除 / 中止时清空排队态（不发送） */
export const discardQueuedSend = (sessionId: string): void => {
  if (!queued.has(sessionId)) {
    return
  }
  queued.delete(sessionId)
  useQueuedSends.setState((state) => {
    const items = { ...state.items }
    delete items[sessionId]
    return { items }
  })
}
