import type {
  AssistantBlockParam,
  FileBlockParam,
  MessageParam,
  MessageStreamEvent,
  OutputBlockStart,
  TextBlockParam,
} from '../api/types.js'
import type {
  AssistantMessage,
  FileAttachment,
  Message,
  ReplyBlock,
  ReplyStatus,
  UserMessage,
} from './types.js'
import { estimateTextTokens } from '../agent/tokenEstimate.js'
// v1.1.0 修复：DeepSeek 路径的预算裁剪收敛到 openaiRequest.ts 的共享单一实现
// （selectContextRounds）—— 旧实现在此内联复制了一套漂移的口径：只减问题成本，
// 不减系统提示 / latest_reminder / 续写前缀；轮次成本估算也与共享版不一致（所有附件
// 一律 900 vs 只按图片 tile 1100）。两套真相源必然漂移，收敛为一套。
import { selectContextRounds } from './openaiRequest.js'
// v1.15.1 Response Policy Layer：正文落定前的确定性筛查（机制沉默最后一道闸）
import { screenReplyText } from '../policy/responsePolicy.js'

/**
 * 文件按 Files API 的 file_id（附件的 serverId）引用：图片用 image 块，其余用 document 块。
 * 发送前 streamReply 会先补齐 serverId；仍为 null 的是本地没有原件的附件，不进入请求。
 */
const toFileBlocks = (files: FileAttachment[]): FileBlockParam[] =>
  files.flatMap(({ serverId, isImage }) =>
    serverId
      ? [
          {
            type: isImage ? 'image' : 'document',
            source: { type: 'file', file_id: serverId },
          },
        ]
      : []
  )

const toReplyBlock = (block: OutputBlockStart, now: number): ReplyBlock | null => {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text, citations: block.citations ?? [] }
    case 'thinking':
      return {
        type: 'thinking',
        thinking: block.thinking,
        signature: block.signature,
        startedAt: now,
      }
    case 'server_tool_use':
    case 'web_search_tool_result':
    case 'web_fetch_tool_result':
      return block
    default:
      return null
  }
}

const updateBlock = (
  reply: AssistantMessage,
  index: number,
  update: (block: ReplyBlock) => ReplyBlock
): AssistantMessage => {
  const block = reply.blocks[index]
  if (!block) {
    return reply
  }
  const blocks = [...reply.blocks]
  blocks[index] = update(block)
  return { ...reply, blocks }
}

/**
 * 把一个流式事件合并进回复：只追加可识别的内容块，用本次请求的临时索引映射处理增量。
 * 跳过的块不占位；续写直接追加到已有内容之后，message_delta 更新结束原因与累计用量。
 *
 * v1.20.0 执行完整性（用户规格 Phase 7.6/7.7）：终态回复不可复活。
 * 旧实现对 status !== 'streaming' 的回复无条件翻回 'streaming' —— 任何迟到/重复
 * 的流事件都能把已落定（done/stopped/error）的回复复活成「进行中」，UI 随之
 * 重新亮起 Working/Stop（生产实测的 "Done + Final answer + Working" 状态错位）。
 * 现在：终态回复对内容事件完全封闭（原样返回）；settle/error 才能改判终态，
 * 且每个回复恰好一个终局（terminal-once）。
 */
export const applyEvent = (
  reply: AssistantMessage,
  event: MessageStreamEvent,
  now: number,
  blockIndexes: Map<number, number>
): AssistantMessage => {
  // v1.20.0 执行完整性：已落定的回复绝不被迟到事件复活（terminal-once）。
  // 内容事件属于流式期；对终态回复它们要么是重复投递要么是协议残渣 —— 原样返回，
  // 不翻状态、不追加块、不更新用量。只有 settleReply / 引擎显式改判能变更终态。
  //
  // v1.20.1（"هلا" 空白屏幕的真正根因修复）：v1.20.0 的守卫把「pending」也一并
  // 封死了 —— 普通聊天的 OpenAI 路径在首事件到达前没有任何显式的 pending →
  // streaming 翻转（DeepSeek / 研究 / 计划 / 图像分支各有显式翻转，普通聊天没有），
  // 于是 applyEvent 对 status:'pending' 的回复原样返回，【所有内容事件被丢弃】，
  // 回复以零内容块落成 done → 旧版没有空响应检测 → describeReply 返回 null →
  // 界面什么都不画。这正是 v1.20.0 生产截图（发送 "هلا" 只剩孤零零的加载行 +
  // 大片空白）的完整因果链。修复：pending 是合法的流前状态 —— 首个内容事件把
  // 回复显式推进到 streaming（幂等），终态（done/stopped/error）依旧封闭。
  if (reply.status !== 'streaming' && reply.status !== 'pending') {
    return reply
  }
  const next: AssistantMessage = reply.status === 'pending' ? { ...reply, status: 'streaming' } : reply
  switch (event.type) {
    case 'message_start':
      return { ...next, usage: event.message.usage ?? next.usage }
    case 'content_block_start': {
      blockIndexes.delete(event.index)
      const block = toReplyBlock(event.content_block, now)
      if (!block) {
        // 客户端工具内容不保存；未完成的工具往返也不能作为续写前缀。
        return event.content_block.type === 'tool_use' ? { ...next, prefix: false } : next
      }
      blockIndexes.set(event.index, next.blocks.length)
      return { ...next, blocks: [...next.blocks, block] }
    }
    case 'content_block_delta': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      const { delta } = event
      return updateBlock(next, index, (block) => {
        if (block.type === 'text' && delta.type === 'text_delta') {
          return { ...block, text: block.text + delta.text }
        }
        if (block.type === 'thinking' && delta.type === 'thinking_delta') {
          return { ...block, thinking: block.thinking + delta.thinking }
        }
        if (block.type === 'thinking' && delta.type === 'signature_delta') {
          return { ...block, signature: (block.signature ?? '') + delta.signature }
        }
        if (block.type === 'text' && delta.type === 'citations_delta') {
          return { ...block, citations: [...(block.citations ?? []), delta.citation] }
        }
        return block
      })
    }
    case 'content_block_stop': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      blockIndexes.delete(event.index)
      return updateBlock(next, index, (block) =>
        block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
          ? { ...block, endedAt: now }
          : block
      )
    }
    case 'message_delta':
      return {
        ...next,
        stopReason: event.delta.stop_reason,
        stopDetails: event.delta.stop_details,
        usage: event.usage ?? next.usage,
      }
    default:
      return next
  }
}

/** 终态判定：落定后对内容事件封闭（terminal-once 契约） */
const isTerminalStatus = (status: ReplyStatus): boolean =>
  status === 'done' || status === 'stopped' || status === 'error'

/**
 * 回复结束：未结束的思考块以当前时间收尾；未结束的智能体步骤 / 阶段块按
 * 「被中断」收尾（v1.1.0 —— 旧实现只收思考块，重载后 agent_step 停在 running
 * 态：时间线永远转圈 + 计时无限增长；AgentCards 的 1s ticker 每秒重渲染）。
 * 安全拒绝（stop_reason: refusal）时已下发的思考与正文不能撤回，按协议要求
 * 由客户端丢弃，只保留工具块。
 *
 * v1.20.0 执行完整性（terminal-once）：已处终态的回复幂等返回 —— 重复的
 * settle（重试路径 / 迟到收尾）绝不改写终局、绝不重跑筛查。每个回复恰好
 * 一个终局；引擎的其余收尾安全网照常运行。
 */
export const settleReply = (
  reply: AssistantMessage,
  status: Extract<ReplyStatus, 'done' | 'stopped' | 'error'>,
  now: number,
  error?: AssistantMessage['error']
): AssistantMessage => {
  // v1.20.0：terminal-once —— 已落定的回复对重复 settle 幂等（真实单终局）
  if (isTerminalStatus(reply.status)) {
    return reply
  }
  return {
    ...reply,
    status,
    error,
    blocks: reply.blocks.flatMap((block): ReplyBlock[] => {
      if (reply.stopReason === 'refusal' && (block.type === 'thinking' || block.type === 'text')) {
        return []
      }
      // v1.15.1 Response Policy：正文文本块在落定前过确定性筛查（围栏代码零接触）——
      // 「من المعلومات المخزّنة عندي / based on what I remember」这类自我机制指涉
      // 从句被剥离、内部标识行被剔除；事实本体与代码交付原样保留。
      if (block.type === 'text') {
        return [{ ...block, text: screenReplyText(block.text).text }]
      }
      if (block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined) {
        return [{ ...block, endedAt: now }]
      }
      if (
        (block.type === 'agent_step' || block.type === 'agent_stage') &&
        (block.status === 'running' || block.status === 'active')
      ) {
        if (block.type === 'agent_step') {
          return [{ ...block, status: 'aborted', endedAt: now }]
        }
        return [{ ...block, status: 'failed', detail: block.detail ?? 'interrupted', endedAt: now }]
      }
      return [block]
    }),
  }
}

/** 回复里所有文本块拼起来，用于复制与判断是否有回答 */
export const getReplyText = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

/**
 * v1.20.1（用户规格 Phase 5B · 空响应如实呈现）：回复里是否有任何「可渲染的实质内容」。
 * 旧缺陷（生产实测截图：发送 "هلا" 后只剩孤零零的加载指示与大片空白）：
 * 服务商在零正文的情况下正常收尾（仅 usage 帧 / 空增量 / Thinking OFF 下的
 * reasoning-only 回复 / message_stop 前静默断流被误收尾）→ 回复落成 status:'done'
 * 且零内容块 → describeReply 返回 null、view.answer 为 null → 界面什么都不画
 * —— 一场不可见的失败。此判定是「空响应」的唯一真源：
 * - 文本块（排除服务端模板与交付块 —— 交付块以文件卡呈现）非空；
 * - 或图片块（图像生成路由的产物）；
 * - 或智能体步骤/阶段/研究/计划块（工具执行的合法时间线）；
 * - 或澄清卡 / 交互卡（等待用户输入是合法终态）。
 */
export const hasRenderableContent = (reply: AssistantMessage): boolean =>
  reply.blocks.some((block) => {
    switch (block.type) {
      case 'text':
        if (block.isTemplate || block.isDelivery) {
          return false
        }
        return block.text.trim().length > 0
      case 'image':
        return true
      case 'agent_step':
      case 'agent_stage':
      case 'research_step':
      case 'plan_step':
      case 'plugin_auth':
        return true
      default:
        return false
    }
  })

/**
 * 只有正常达到输出上限或被停止的回复可续写，报错回复不能续写。
 * 末条限制由调用方判断，拒绝和客户端工具调用不能续写。
 * 本轮含服务端工具调用或结果（含 READ_LINK 和孤立结果块）的回复不能续写。
 * 服务端模板提示不能作为续写前缀。
 */
export const canContinueReply = (reply: AssistantMessage): boolean => {
  if (
    !reply.prefix ||
    reply.stopReason === 'refusal' ||
    reply.stopReason === 'tool_use' ||
    reply.blocks.some(
      (block) =>
        block.type === 'server_tool_use' ||
        block.type === 'web_search_tool_result' ||
        block.type === 'web_fetch_tool_result' ||
        block.type === 'agent_step' ||
        block.type === 'research_step' ||
        block.type === 'plan_step' ||
        (block.type === 'text' && block.isTemplate)
    )
  ) {
    return false
  }
  return (
    reply.status === 'stopped' || (reply.status === 'done' && reply.stopReason === 'max_tokens')
  )
}

/**
 * 已结束或停止且有回答文本的回复才放进上下文；被安全拒绝的轮次不回传。
 * 服务端模板提示不进入上下文。
 */
const isUsableReply = (message: Message): message is AssistantMessage =>
  message.role === 'assistant' &&
  (message.status === 'done' || message.status === 'stopped') &&
  message.stopReason !== 'refusal' &&
  !message.blocks.some((block) => block.type === 'text' && block.isTemplate) &&
  getReplyText(message) !== ''

/** 有文件时用内容块数组：先文件后文本，文件按 Files API 的 file_id 引用 */
const toUserParam = ({ content, files }: UserMessage): MessageParam => {
  const blocks = toFileBlocks(files)
  return blocks.length === 0
    ? { role: 'user', content }
    : {
        role: 'user',
        content: [...blocks, ...(content ? [{ type: 'text' as const, text: content }] : [])],
      }
}

/**
 * assistant 的内容块按历史与续写场景转换：
 * - 历史思考及其签名不回传；开启思考时续写只保留本轮非空白思考及其签名；
 * - 文本块去掉 citations（服务端忽略）。相邻文本直接拼接，被思考或工具隔开的文本用空行连接；
 *   省略历史思考后仍保留其前后正文的空行；
 * - 工具调用和结果只保留 kind 为 read_link 的块，其他历史工具块不回传；
 * - 阅读链接结果原样回传，保留 signature：服务端解密后将页面拼回该轮提问末尾；
 */
const toAssistantParam = (
  { blocks }: AssistantMessage,
  prefix = false,
  thinking = false
): Extract<MessageParam, { role: 'assistant' }> => {
  const content: AssistantBlockParam[] = []
  // 成功阅读的网页靠签名恢复正文；缺少有效签名时，调用与结果都不回传。
  const unsignedReadLinks = new Set(
    blocks.flatMap((block) =>
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      block.content.type === 'web_fetch_result' &&
      !block.signature?.trim()
        ? [block.tool_use_id]
        : []
    )
  )
  /** 正在拼接的文本块；遇到任何非文本块（含不回传的思考块）就结束 */
  let text: TextBlockParam | null = null
  for (const block of blocks) {
    // 空思考不改变续写位置，也不应把两段正文隔开，导致后端额外插入空行。
    if (prefix && block.type === 'thinking' && !block.thinking.trim()) {
      continue
    }
    if (block.type === 'text') {
      if (text) {
        text.text += block.text
      } else {
        const previous = content.at(-1)
        text = {
          type: 'text',
          text: `${previous?.type === 'text' ? '\n\n' : ''}${block.text}`,
        }
        content.push(text)
      }
      continue
    }
    text = null
    if (prefix && thinking && block.type === 'thinking') {
      // 续写保留本轮思考，历史轮次的思考省略。
      const { type, thinking, signature } = block
      content.push({ type, thinking, signature: signature ?? '' })
    } else if (
      block.type === 'server_tool_use' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.id)
    ) {
      const { type, id, name, input, kind } = block
      content.push({ type, id, name, input, kind })
    } else if (
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.tool_use_id)
    ) {
      content.push(block)
    }
  }
  return {
    role: 'assistant',
    content: content.filter((block) => block.type !== 'text' || block.text !== ''),
  }
}

/** 历史中会进入请求上下文的轮次：提问后紧跟可用回答的才保留 */
export const getContextRounds = (history: Message[]): [UserMessage, AssistantMessage][] => {
  const rounds: [UserMessage, AssistantMessage][] = []
  for (let i = 0; i + 1 < history.length; i++) {
    const [user, reply] = [history[i], history[i + 1]]
    if (user.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      i++
    }
  }
  return rounds
}

/**
 * 把会话转成请求的 messages：只保留「提问 + 有回答的回复」成对的轮次，最后接上本轮提问。
 * 失败或没有回答的轮次不进上下文。续写时末尾再带上本轮 assistant。
 * v1.0.9 预算裁剪（根因修复）：此前 DeepSeek 路径不截断历史 —— 每轮全量重发，
 * 长会话输入成本随轮数线性膨胀（会话生命周期内二次方计费），最终 400 / 服务端静默截断。
 * v1.1.0：与 OpenAI 路径真正同一策略 —— 轮次选取委托 openaiRequest.ts 的
 * selectContextRounds / contextBudgetFor（窗口 70% 预算 − 系统提示 − 本轮提问 −
 * 预留），系统提示与续写前缀成本经 budget 参数如实计入；从最旧完整轮次开始丢弃，
 * 预算内先装最新轮次；系统 / 本轮提问 / 续写前缀永不丢弃。
 */
export const toRequestMessages = (
  history: Message[],
  question: UserMessage,
  prefix?: AssistantMessage,
  thinking = prefix?.thinking ?? false,
  latestReminder?: string,
  contextTokens?: number | null,
  budget?: { systemPromptTokens?: number; reserveTokens?: number }
): MessageParam[] => {
  const messages: MessageParam[] = []
  let previousReminder: string | undefined
  const appendReminder = (reminder: string | undefined) => {
    // 仅在当前分支首次出现或内容变化时插入快照；缺少快照的消息保持原有内容。
    if (reminder && reminder !== previousReminder) {
      messages.push({ role: 'latest_reminder', content: reminder })
      previousReminder = reminder
    }
  }
  // v1.1.0：预算内从最新往回收轮次（丢弃最旧）；未知窗口不裁剪（保持旧行为的保守面）。
  // 续写前缀成本并入预留（共享实现内预算口径一致）。
  const allRounds = getContextRounds(history)
  let rounds: [UserMessage, AssistantMessage][]
  if (contextTokens && contextTokens > 0) {
    const prefixText = prefix?.prefix ? getReplyText(prefix).trim() : ''
    rounds = selectContextRounds(history, question, contextTokens, {
      systemPromptTokens: budget?.systemPromptTokens ?? 0,
      reserveTokens: (budget?.reserveTokens ?? 0) + (prefixText ? estimateTextTokens(prefixText) : 0),
    })
  } else {
    rounds = allRounds
  }
  for (const [user, reply] of rounds) {
    // 历史提问没有文字、附件也都没有 serverId 时，提问为空，连同回答一起省略。
    if (!user.content && toFileBlocks(user.files).length === 0) {
      continue
    }
    appendReminder(reply.latestReminder)
    messages.push(toUserParam(user), toAssistantParam(reply))
  }
  appendReminder(latestReminder)
  messages.push(toUserParam(question))
  if (prefix?.prefix) {
    const assistant = toAssistantParam(prefix, true, thinking)
    // 没有非空白正文或有效思考时直接重发原问题，避免服务端拒绝空 Prefill。
    if (
      assistant.content.some(
        (block) =>
          (block.type === 'text' && block.text.trim()) ||
          (block.type === 'thinking' && block.thinking.trim())
      )
    ) {
      messages.push(assistant)
    }
  }
  return messages
}

/** 思考用时（秒），至少 1 秒 */
export const getThinkingSeconds = (startedAt: number, endedAt: number) =>
  Math.max(1, Math.round((endedAt - startedAt) / 1000))
