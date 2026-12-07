import { create } from 'zustand'

/**
 * File Tracker（v1.0.3 · 会话级文件实时追踪 —— 用户规格）：
 * 「我能看到文件 —— 一个 Files 特性；点击文件能看代码；在 preview 里能和
 *  兄弟文件一起看；甚至思考/执行期间就能看到文件实时出现。」
 *
 * - 工具执行器（write_file / edit_file / apply_patch / delete / move / copy /
 *   web_download / 子智能体交付）在真实落盘的同时调用 recordFileWrite 等，
 * 事件即时进入本 store —— Files 面板与输入区徽标在智能体执行（思考追踪）期间
 * 实时刷新，绝不用计时器伪造；
 * - 追踪是「事件折叠」：每个文件名只保留最新状态（created → modified → deleted）；
 * - 面板打开时还会与 OPFS 工作区真实列表合并（刷新页面后事件内存丢失，磁盘仍在）；
 * - 纯 UI 状态：不参与请求、不落盘，按会话隔离。
 */

export type FileTrackOp = 'created' | 'modified' | 'deleted' | 'renamed'

export type TrackedFile = {
  name: string
  /** 最新一次操作的 Unix 毫秒时间 */
  at: number
  op: FileTrackOp
  /** 工具执行器回传的字节数（未知时为 undefined —— 面板回落 OPFS 实测大小） */
  size?: number
  /** 文件语言（来自 fileBlock.language；用于预览图标） */
  language?: string
  /**
   * v1.53.0 (Living document): آخر {MAX_REVISIONS} عملية كتابة على نفس الملف —
   * الوقت والحجم فقط (لا نسخة من المحتوى: مصدر المحتوى هو OPFS/FileView).
   * يجعل «الملف الحيّ» مرئيًا: كم مرة تغيّر ومتى آخر تعديل، دون أي حساب جديد.
   */
  revisions?: { at: number; size?: number }[]
}

/** سقف سجل التعديلات لكل ملف — ذاكرة صغيرة وثابتة مهما طال العمل */
const MAX_REVISIONS = 20

type FileTrackerState = {
  bySession: Record<string, TrackedFile[]>
  /** 每次「智能体执行期间新文件事件」递增 —— 徽标脉冲动画的数据源 */
  liveTick: Record<string, number>
}

export const useFileTracker = create<FileTrackerState>(() => ({
  bySession: {},
  liveTick: {},
}))

const upsert = (sessionId: string, file: TrackedFile, revision?: { at: number; size?: number }) => {
  useFileTracker.setState((state) => {
    const list = [...(state.bySession[sessionId] ?? [])]
    const index = list.findIndex((item) => item.name === file.name)
    if (index >= 0) {
      // v1.53.0: التعديلات تُلحق ولا تُستبدل (الملف الحيّ يحتفظ بتاريخه)
      const revisions = revision
        ? [...(list[index].revisions ?? []), revision].slice(-MAX_REVISIONS)
        : list[index].revisions
      list[index] = {
        ...list[index],
        ...file,
        name: file.name,
        ...(revisions ? { revisions } : {}),
      }
    } else {
      list.push(file)
    }
    list.sort((a, b) => b.at - a.at)
    return {
      bySession: { ...state.bySession, [sessionId]: list },
      liveTick: { ...state.liveTick, [sessionId]: (state.liveTick[sessionId] ?? 0) + 1 },
    }
  })
}

/** 记录一次文件写入。返回该文件此前是否已存在（'created' | 'modified'）——
 *  store.ts 用返回值决定是否落 isDelivery 交付块（新文件才有完整代码卡）。 */
export const recordFileWrite = (
  sessionId: string,
  name: string,
  meta?: { size?: number; language?: string; at?: number }
): 'created' | 'modified' => {
  const existing = (useFileTracker.getState().bySession[sessionId] ?? []).some(
    (item) => item.name === name && item.op !== 'deleted'
  )
  const op: FileTrackOp = existing ? 'modified' : 'created'
  const at = meta?.at ?? Date.now()
  upsert(
    sessionId,
    {
      name,
      at,
      op,
      ...(meta?.size !== undefined ? { size: meta.size } : {}),
      ...(meta?.language ? { language: meta.language } : {}),
    },
    { at, ...(meta?.size !== undefined && meta.size !== null ? { size: meta.size } : {}) }
  )
  return op
}

/** v1.53.0: عدد مرات الكتابة لملف (الملف الحيّ) — للعرض فقط */
export const revisionCount = (file: TrackedFile): number => file.revisions?.length ?? 0

export const recordFileDelete = (sessionId: string, name: string) => {
  upsert(sessionId, { name, at: Date.now(), op: 'deleted' })
}

export const recordFileMove = (sessionId: string, from: string, to: string, size?: number) => {
  upsert(sessionId, { name: from, at: Date.now(), op: 'deleted' })
  upsert(sessionId, { name: to, at: Date.now(), op: 'renamed', ...(size !== undefined ? { size } : {}) })
}

/** OPFS 真实列表合并（面板打开时调用）：磁盘存在、追踪缺失的文件补为 created；
 *  磁盘大小/时间覆盖内存估计值。绝不删除追踪事件（deleted 标记以磁盘为准清掉）。 */
export const mergeWorkspaceListing = (
  sessionId: string,
  files: { name: string; size: number; modifiedAt: number }[]
) => {
  useFileTracker.setState((state) => {
    const list = [...(state.bySession[sessionId] ?? [])]
    const byName = new Map(list.map((item) => [item.name, item]))
    for (const file of files) {
      const existing = byName.get(file.name)
      if (!existing) {
        const tracked: TrackedFile = {
          name: file.name,
          at: file.modifiedAt,
          op: 'created',
          size: file.size,
        }
        list.push(tracked)
        byName.set(file.name, tracked)
      } else if (existing.op !== 'deleted') {
        // v1.1.0 不可变性修复：原地改写字段会穿透到旧的 zustand 快照（引用共享），
        // 任何基于引用相等的选择器 / memo 全部失效 —— 换新对象。
        // v1.1.0 修复：磁盘大小/时间如实覆盖内存估计值（本函数自己的契约如此声明；
        // 旧 `at: existing.at || file.modifiedAt` 只在内存缺失时才用磁盘时间，
        // 刷新后面板的新近排序一直吃着陈旧的事件时间戳）。
        const index = list.indexOf(existing)
        list[index] = {
          ...existing,
          size: file.size,
          at: file.modifiedAt,
        }
      }
    }
    // 磁盘上已不存在的文件：追踪里若还挂着非 deleted 态，如实标记 deleted
    const diskNames = new Set(files.map((file) => file.name))
    for (let index = 0; index < list.length; index += 1) {
      const item = list[index]!
      if (item.op !== 'deleted' && !diskNames.has(item.name)) {
        list[index] = { ...item, op: 'deleted' }
      }
    }
    list.sort((a, b) => b.at - a.at)
    return { bySession: { ...state.bySession, [sessionId]: list } }
  })
}

/** v1.1.0：会话删除时释放追踪状态 —— bySession / liveTick 此前只增不减
 *  （每个碰过文件的会话在内存里永久残留）。 */
export const clearSessionTrackedFiles = (sessionId: string) => {
  useFileTracker.setState((state) => {
    if (!Object.hasOwn(state.bySession, sessionId) && !Object.hasOwn(state.liveTick, sessionId)) {
      return state
    }
    const bySession = { ...state.bySession }
    const liveTick = { ...state.liveTick }
    delete bySession[sessionId]
    delete liveTick[sessionId]
    return { bySession, liveTick }
  })
}

/** 会话现存文件（非 deleted）——Files 按钮徽标计数 */
export const trackedFileCount = (sessionId: string): number =>
  (useFileTracker.getState().bySession[sessionId] ?? []).filter((item) => item.op !== 'deleted').length
