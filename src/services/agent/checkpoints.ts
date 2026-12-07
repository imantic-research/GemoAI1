import type { OpenAIChatMessage } from '../api/openai.js'
import { trimTrailToSafeBoundary } from './contextCompact.js'
import type { AgentReason, AgentToolName } from './types.js'

/**
 * Task Checkpoints（v9.6 安全加固）：
 * 智能体循环的可恢复现场 —— 每个有意义的节点（工具结果落定 / 恢复等待）写入，
 * 用户停止或出错后任务标记为 resumable，恢复时从最后一个有效检查点继续，
 * 不重复已完成的操作。
 *
 * v9.6 安全策略（用户数据最小化）：
 * - TTL：检查点最多保留 7 天，读写时清理过期项；
 * - 截断：agentTrail 中的超长工具输出截到 6000 字符（恢复足够、敏感面最小）；
 * - 每会话最多 8 份 + 总体积护栏（写入失败静默放弃 —— 恢复层尽力而为）；
 * - clearAllCheckpoints()：Data Management 一键清除的公开入口。
 *
 * 存储：localStorage 'gemocode:agent-checkpoints'。
 */

export type CheckpointToolRecord = {
  tool: AgentToolName | string
  /** 参数摘要（前 160 字符，用于展示与判重） */
  argsSummary: string
  ok: boolean
  summary: string
  at: number
}

export type TaskCheckpoint = {
  taskId: string
  sessionId: string
  /** 用户的原始目标 */
  goal: string
  /** 保存时的执行阶段（引擎语义） */
  phase: string
  /** 已完成的工具步骤数 */
  completedSteps: number
  /** 工具执行史（摘要级） */
  toolHistory: CheckpointToolRecord[]
  /** 完整的 agent trail（OpenAI 消息数组；恢复时原样接续；超长输出已截断） */
  agentTrail: OpenAIChatMessage[]
  /** 已交付文件数 */
  filesDelivered: number
  /** 失败信息（若有） */
  failure?: { reason: AgentReason | string; message: string }
  /** 恢复注入的纠偏提示（防止重复劳动） */
  resumeNote?: string
  providerId: string
  modelId: string
  /**
   * v1.18.4 Resume Integrity: حالة Thinking الأصلية للمهمة لحظة بدئها —
   * Resume يستعيدها من هنا بدل قراءة الإعداد الحي. Checkpoints القديمة (بلا
   * الحقل) تُعامل عبر سياسة صريحة: snapshotFromCheckpoint يشتق thinking من
   * savedAt القديمة (legacy:true) ولا يخمّنها كأنها الأصل الحي.
   */
  thinking?: boolean
  /**
   * v1.18.4.1 (إصلاح جهد الاستئناف): جهد المهمة الأصلي لحظة بدئها (بعد القصّ
   * على موديل المهمة). الجذر: Checkpoint كان يحفظ providerId/modelId/thinking
   * فقط، وsnapshotFromCheckpoint كان يقرأ getActiveModelEffort() الحي — مهمة
   * قديمة تُستأنف فترث جهد الإعداد الحالي (drift حقيقي عند تغيير الجهد بين
   * البدء والاستئناف). الحقل اختياري: checkpoints 1.18.4 القديمة بلا جهد
   * تُهاجر بسلوك legacy صريح (لا جهد مُرسل) — لا تخمين جهد حي مكانه.
   */
  effort?: string
  /** v1.18.4: إصدار عقد Checkpoint (بيانات 1.18.3 تُقرأ كما هي — حقول ناقصة لا تكسر) */
  schemaVersion?: number
  status: 'running' | 'stopped' | 'failed' | 'resumable' | 'done' | 'superseded'
  savedAt: number
  /** v9.6：过期时间（默认 savedAt + 7 天；读取时过期即弃） */
  expiresAt?: number
}

const KEY = 'gemocode:agent-checkpoints'
const MAX_CHECKPOINTS = 8
/** v1.1.0：动态字节预算 —— 条目数达上限时若总体积仍小，允许超额保留
 *（旧实现只数条数：8 个活跃可恢复任务后，第 9 个会话的可恢复现场被静默丢弃）。 */
const MAX_CHECKPOINT_BYTES = 512 * 1024
/** 检查点保留时长：7 天 */
export const CHECKPOINT_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** v1.18.4: عقد Checkpoint الحالي (بيانات 1.18.3 القديمة schemaVersion 0 — تُقرأ كما هي) */
export const CHECKPOINT_SCHEMA_VERSION = 1
/** 单条工具结果字符上限（截断保尾巴摘要） */
const TRAIL_TOOL_OUTPUT_LIMIT = 6000
/** agentTrail 总消息数上限 */
const TRAIL_MESSAGE_LIMIT = 80

const readAll = (): Record<string, TaskCheckpoint> => {
  try {
    const raw = localStorage.getItem(KEY)
    const all = raw ? (JSON.parse(raw) as Record<string, TaskCheckpoint>) : {}
    // v9.6 TTL：过期项在读路径即清理（不等到下一次写入）
    const now = Date.now()
    let pruned = false
    for (const [id, checkpoint] of Object.entries(all)) {
      const expiresAt = checkpoint.expiresAt ?? checkpoint.savedAt + CHECKPOINT_TTL_MS
      if (expiresAt < now) {
        delete all[id]
        pruned = true
      }
    }
    if (pruned) {
      try {
        localStorage.setItem(KEY, JSON.stringify(all))
      } catch {
        /* 清理失败不影响读取 */
      }
    }
    return all
  } catch {
    return {}
  }
}

const writeAll = (all: Record<string, TaskCheckpoint>) => {
  try {
    // 只保留最近的 MAX_CHECKPOINTS 份；过期项一并清理；
    // v1.1.0：字节预算下允许超额 —— 8 份小检查点（远小于 512KB）时不再丢弃可恢复现场。
    const now = Date.now()
    let entries = Object.values(all)
      .filter(
        (item) =>
          item.status !== 'done' &&
          item.status !== 'superseded' &&
          (item.expiresAt ?? item.savedAt + CHECKPOINT_TTL_MS) >= now
      )
      .sort((a, b) => b.savedAt - a.savedAt)
    if (entries.length > MAX_CHECKPOINTS) {
      const head = entries.slice(0, MAX_CHECKPOINTS)
      const overflow = entries.slice(MAX_CHECKPOINTS)
      const budgetHead = JSON.stringify(head).length
      const kept: typeof overflow = []
      let used = budgetHead
      for (const item of overflow) {
        const size = JSON.stringify(item).length
        if (used + size > MAX_CHECKPOINT_BYTES) {
          break
        }
        kept.push(item)
        used += size
      }
      entries = [...head, ...kept]
    }
    localStorage.setItem(
      KEY,
      JSON.stringify(Object.fromEntries(entries.map((item) => [item.sessionId, item])))
    )
  } catch {
    // 存储满 / 不可用时静默放弃（检查点是尽力而为的恢复层）
  }
}

/** v9.6 数据最小化：截断 trail 中的超长工具输出（保留首尾 —— 恢复信息足够，敏感面最小）。
 *  v1.1.0 根因修复：保留「最新」80 条（旧 slice(0, LIMIT) 留最旧 —— 长任务恢复
 *  恰好缺最近的步骤，恢复注记却声称「以上是已完成的工作」→ 最新步骤被重做）。
 *  v1.24.1 根因修复：修剪走 trimTrailToSafeBoundary —— 旧硬 slice(-LIMIT) 的切割
 *  边界可能落在 assistant(tool_calls) 与它的 tool 结果之间，落盘即产生孤儿 tool
 *  结果；恢复清洗层随后静默丢弃 → 已完成的步骤在恢复现场里凭空消失。安全边界
 *  起点绝不落在孤儿 tool 结果上，配对结构无损。 */
const sanitizeTrail = (trail: OpenAIChatMessage[]): OpenAIChatMessage[] =>
  trimTrailToSafeBoundary(trail, TRAIL_MESSAGE_LIMIT).map((message) => {
    if (message.role === 'tool' && typeof message.content === 'string' && message.content.length > TRAIL_TOOL_OUTPUT_LIMIT) {
      // v1.1.0 修复：截断标记的算术 —— 保留 head (LIMIT-300) + tail (200)，实际丢弃
      // length − (LIMIT-100)；旧标记多报 200 字符（持久化数据里的不实陈述）。
      const head = message.content.slice(0, TRAIL_TOOL_OUTPUT_LIMIT - 300)
      const tail = message.content.slice(-200)
      const dropped = message.content.length - (TRAIL_TOOL_OUTPUT_LIMIT - 300) - 200
      return { ...message, content: `${head}\n…[truncated ${dropped} chars for storage]…\n${tail}` }
    }
    return message
  })

export const saveCheckpoint = (checkpoint: TaskCheckpoint) => {
  const all = readAll()
  all[checkpoint.sessionId] = {
    ...checkpoint,
    agentTrail: sanitizeTrail(checkpoint.agentTrail),
    expiresAt: Date.now() + CHECKPOINT_TTL_MS,
  }
  writeAll(all)
}

// ---------- v1.0.9 防抖写入（根因修复：主线程卡顿） ----------
//
// 旧实现：智能体循环每落一个工具结果就 saveCheckpoint —— readAll（全量 JSON.parse，
// 最多 8 份 × 80 条 trail × 6K 字符 ≈ 数百 KB~4MB）+ writeAll（全量 JSON.stringify）
// 同步跑在主线程上，且 agentTrail 随步数线性膨胀 → 长任务的每一步都肉眼可见地顿一下。
//
// 现行契约：running 状态的中间落点走 saveCheckpointDebounced（≤ 每 2.5s 一次，
// 尾随型定时器）；终态（stopped / failed / resumable / done / superseded）与
// 页面隐藏时立即落盘 —— 恢复语义零损失，主线程不再被序列化风暴阻塞。

let checkpointDebounceTimer: ReturnType<typeof setTimeout> | null = null
let pendingCheckpoint: TaskCheckpoint | null = null

const flushPendingCheckpoint = () => {
  if (checkpointDebounceTimer) {
    clearTimeout(checkpointDebounceTimer)
    checkpointDebounceTimer = null
  }
  if (pendingCheckpoint) {
    const cp = pendingCheckpoint
    pendingCheckpoint = null
    saveCheckpoint(cp)
  }
}

/** running 状态的防抖落盘；终态 / 未知状态一律立即写（恢复语义优先） */
export const saveCheckpointDebounced = (checkpoint: TaskCheckpoint) => {
  if (checkpoint.status !== 'running') {
    flushPendingCheckpoint()
    saveCheckpoint(checkpoint)
    return
  }
  pendingCheckpoint = checkpoint
  if (checkpointDebounceTimer) {
    return
  }
  checkpointDebounceTimer = setTimeout(() => {
    checkpointDebounceTimer = null
    flushPendingCheckpoint()
  }, 2500)
}

/** 页面即将隐藏 / 卸载时冲刷待写检查点（调用方挂在 pagehide / visibilitychange 上） */
export const flushCheckpoints = () => {
  flushPendingCheckpoint()
}

export const getCheckpoint = (sessionId: string): TaskCheckpoint | null =>
  readAll()[sessionId] ?? null

export const hasResumableCheckpoint = (sessionId: string): boolean => {
  const checkpoint = readAll()[sessionId]
  return (
    !!checkpoint &&
    // v1.9.0：'running' 也可恢复 —— 页面在任务中途被关闭时，pagehide 兜底冲刷的
    // 检查点就是 'running' 状态（streamReply 的 finally 永远没机会跑）。此时运行
    // 已随页面死亡，这份现场就是最后真实状态，sanitizeTrailForResume 会把停在
    // 半路的工具调用收口。活流场景不受影响：Resume 按钮 !busy 才显示，自动续跑
    // 由 autoResume 标记单独把关。
    (checkpoint.status === 'resumable' ||
      checkpoint.status === 'running' ||
      checkpoint.status === 'stopped' ||
      checkpoint.status === 'failed') &&
    checkpoint.agentTrail.length > 0
  )
}

/** 任务完成 / 新任务开始后清除会话的检查点 */
export const clearCheckpoint = (sessionId: string) => {
  const all = readAll()
  if (all[sessionId]) {
    delete all[sessionId]
    writeAll(all)
  }
}

/** v9.6：一键清除全部检查点（Data Management 入口；返回清除数量） */
export const clearAllCheckpoints = (): number => {
  const all = readAll()
  const count = Object.keys(all).length
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* noop */
  }
  return count
}

/** v9.6：检查点概览（Data Management 展示：数量 / 最早 / 最新 / 总大小） */
export const checkpointStats = (): { count: number; oldestAt?: number; newestAt?: number; bytes: number } => {
  const all = readAll()
  const entries = Object.values(all)
  const timestamps = entries.map((item) => item.savedAt)
  return {
    count: entries.length,
    oldestAt: timestamps.length > 0 ? Math.min(...timestamps) : undefined,
    newestAt: timestamps.length > 0 ? Math.max(...timestamps) : undefined,
    bytes: new Blob([JSON.stringify(all)]).size,
  }
}

/** 恢复成功读取后：状态转回 running（由引擎调用） */
export const markCheckpointConsumed = (sessionId: string) => {
  const all = readAll()
  const checkpoint = all[sessionId]
  if (checkpoint && checkpoint.status === 'resumable') {
    checkpoint.status = 'running'
    checkpoint.savedAt = Date.now()
    writeAll(all)
  }
}

/** 摘要工具参数（判重与展示用；不落敏感原文） */
export const summarizeArgs = (input: Record<string, unknown>): string => {
  const text = JSON.stringify(input) ?? '{}'
  return text.length > 160 ? `${text.slice(0, 160)}…` : text
}
