import { patchReplyBlock, sendPlainMessage, waitForReply } from '../chat/store/index.js'
import { useChatStore } from '../chat/store/index.js'
import type { PlanStepPart } from './types.js'
// 编号计划解析在 planCore.ts（纯函数，避免与 chat/store 的循环依赖）

/**
 * Plan Mode（Claude Code 风格，v9.7.0 升级为真实规划系统）：
 * 1. 模型先输出结构化计划（目标 + 每步建议工具；parsePlanSteps 编号清单兜底）；
 * 2. 用户确认（Approve）或编辑（Edit）或取消（Cancel）；
 * 3. 批准后执行器逐项注入指令，每项复用完整聊天管线（含 Agent 工具），
 *    完成一项自动勾选一项；
 * 4. v9.7.0 失败重规划：某步失败时注入一次纠偏指令重试（换方法），
 *    重试仍失败才定格 failed 并继续后续步骤 —— 重试次数如实写进步骤卡；
 * 5. 每步指令携带：整体计划上下文 + 该步建议工具（模型规划产物）。
 */

const MAX_STEP_RETRIES = 1

const findPlanMessage = (
  sessionId: string,
  planId: string
): { messageId: string; block: PlanStepPart } | null => {
  const state = useChatStore.getState()
  const session = state.sessionCache[sessionId]
  if (!session) {
    return null
  }
  for (const message of session.messages) {
    if (message.role !== 'assistant') {
      continue
    }
    for (const block of message.blocks) {
      if (block.type === 'plan_step' && block.id === planId) {
        return { messageId: message.id, block }
      }
    }
  }
  return null
}

/** 批准计划：状态 → running，逐项执行（每项等回复结束再下一项），完成自动勾选 */
export const approvePlan = async (sessionId: string, planId: string, editedItems?: string[]) => {
  const found = findPlanMessage(sessionId, planId)
  if (!found || found.block.state !== 'draft') {
    return
  }
  const block = found.block
  const items = (editedItems ?? block.items.map((item) => item.text)).slice(0, 10)
  // 编辑路径只改文案：保留模型规划的工具建议（同序对齐；多出的步骤没有建议工具）
  const toolsByIndex = block.items.map((item) => item.tools)
  patchReplyBlock(sessionId, found.messageId, planId, {
    items: items.map((text, index) => ({
      text,
      status: 'pending' as const,
      ...(toolsByIndex[index] && toolsByIndex[index]!.length > 0 ? { tools: toolsByIndex[index] } : {}),
    })),
    state: 'running',
  })
  await runPlanSteps(sessionId, planId, found.messageId, items, toolsByIndex)
}

/** 取消计划（草稿或执行中都可取消） */
export const cancelPlan = (sessionId: string, planId: string) => {
  const found = findPlanMessage(sessionId, planId)
  if (!found || found.block.state === 'done' || found.block.state === 'cancelled') {
    return
  }
  patchReplyBlock(sessionId, found.messageId, planId, {
    state: 'cancelled',
    endedAt: Date.now(),
    items: found.block.items.map((item) => ({
      ...item,
      status: item.status === 'pending' || item.status === 'active' ? 'pending' : item.status,
    })),
  })
}

/** 执行一轮步骤指令，返回回复状态（'done' | 'error' | 'stopped' …）
 *  v1.0.1：自治执行入口（approvePlan 自动开跑）与上轮收尾之间可能短暂占用会话 ——
 *  以固定间隔耐心重试（至多 6 次 × 500ms），而不是一次重试就把步骤判死。 */
const runStepRound = async (
  sessionId: string,
  instruction: string
): Promise<string> => {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const replyId = sendPlainMessage(sessionId, instruction, { skipPlan: true })
    if (replyId) {
      const status = await waitForReply(replyId)
      return status ?? 'error'
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return 'error'
}

const stepInstruction = (
  index: number,
  text: string,
  items: string[],
  tools: string[] | undefined
): string => {
  // v9.7.0：注入该步建议工具（模型规划产物）—— 模型知道该用什么，但仍可自主选择
  const toolHint =
    tools && tools.length > 0
      ? `Suggested tools for this step: ${tools.join(', ')}. `
      : ''
  return (
    `Execute step ${index + 1} of the approved plan and report the result concisely. ` +
    `Use the tools available to you whenever they genuinely help. ${toolHint}` +
    `Step: "${text}". ` +
    `Overall plan context: ${items.map((s, i) => `${i + 1}. ${s}`).join(' | ')}. ` +
    `Do NOT execute other steps; only step ${index + 1}.`
  )
}

const runPlanSteps = async (
  sessionId: string,
  planId: string,
  messageId: string,
  items: string[],
  toolsByIndex: (string[] | undefined)[]
) => {
  for (let index = 0; index < items.length; index += 1) {
    const text = items[index]
    // 标记当前步骤 active
    const current = findPlanMessage(sessionId, planId)
    if (!current || current.block.state !== 'running') {
      return // 用户取消
    }
    patchReplyBlock(sessionId, messageId, planId, {
      items: current.block.items.map((item, i) =>
        i === index ? { ...item, status: 'active' as const } : item
      ),
    })
    let status = await runStepRound(sessionId, stepInstruction(index, text, items, toolsByIndex[index]))
    // v1.1.0：用户按停止 ≠ 步骤失败 —— 旧 while 循环把 'stopped' 当可重试状态，
    // 立即对同一步骤自动重发指令（违背用户意图）。停止即退出重试，步骤回 pending。
    if (status === 'stopped') {
      const stoppedPlan = findPlanMessage(sessionId, planId)
      if (stoppedPlan) {
        patchReplyBlock(sessionId, messageId, planId, {
          items: stoppedPlan.block.items.map((item, i) =>
            i === index ? { ...item, status: 'pending' as const } : item
          ),
        })
      }
      return
    }
    // ---------- v9.7.0 失败重规划：失败步注入一次纠偏指令重试（换方法再试） ----------
    let retries = 0
    while (status !== 'done' && status !== 'stopped' && retries < MAX_STEP_RETRIES) {
      const retrying = findPlanMessage(sessionId, planId)
      if (!retrying || retrying.block.state !== 'running') {
        return // 用户取消
      }
      retries += 1
      patchReplyBlock(sessionId, messageId, planId, {
        items: retrying.block.items.map((item, i) =>
          i === index ? { ...item, retries } : item
        ),
      })
      status = await runStepRound(
        sessionId,
        `Step ${index + 1} of the approved plan failed on the previous attempt (${status}). ` +
          `Reassess what went wrong, choose a DIFFERENT approach or corrected parameters, and complete this step now. ` +
          `Step: "${text}". Do NOT execute other steps; only step ${index + 1}.`
      )
    }
    const settled = findPlanMessage(sessionId, planId)
    if (!settled || settled.block.state !== 'running') {
      return // 取消
    }
    patchReplyBlock(sessionId, messageId, planId, {
      items: settled.block.items.map((item, i) =>
        i === index
          ? {
              ...item,
              status: status === 'done' ? ('done' as const) : ('failed' as const),
              ...(retries > 0 ? { retries } : {}),
            }
          : item
      ),
    })
  }
  patchReplyBlock(sessionId, messageId, planId, { state: 'done', endedAt: Date.now() })
}
