import { patchReplyBlock, sendPlainMessage, waitForReply } from '../chat/store/index.js'
import { useChatStore } from '../chat/store/index.js'
import type { PlanStepPart } from './types.js'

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

export const approvePlan = async (sessionId: string, planId: string, editedItems?: string[]) => {
  const found = findPlanMessage(sessionId, planId)
  if (!found || found.block.state !== 'draft') {
    return
  }
  const block = found.block
  const items = (editedItems ?? block.items.map((item) => item.text)).slice(0, 10)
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
    const current = findPlanMessage(sessionId, planId)
    if (!current || current.block.state !== 'running') {
      return
    }
    patchReplyBlock(sessionId, messageId, planId, {
      items: current.block.items.map((item, i) =>
        i === index ? { ...item, status: 'active' as const } : item
      ),
    })
    let status = await runStepRound(sessionId, stepInstruction(index, text, items, toolsByIndex[index]))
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
    let retries = 0
    while (status !== 'done' && status !== 'stopped' && retries < MAX_STEP_RETRIES) {
      const retrying = findPlanMessage(sessionId, planId)
      if (!retrying || retrying.block.state !== 'running') {
        return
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
      return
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
