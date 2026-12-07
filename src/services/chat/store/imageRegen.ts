/**
 * v1.45.0 · Image Regeneration（ChatGPT Images 体验 · 用户规格 9/10/11）：
 * 图片卡上的 «Regenerate / Try again» 动作 —— 用同一 prompt 重跑图像管线，
 * 不换服务商、不换解析层（resolveImageGen 单一权威），结果原位写回该图片块。
 *
 * 状态机（与 stream.ts 主路径同一形状）：
 *   queued（块无 startedAt）→ generating（startedAt 写入）→
 *   completed（url）/ failed（error 写回块）—— 全程可被用户再次点击取消？否：
 *   再点 Regenerate 即重新开始；不新增消息、不动时间线其它块。
 *
 * 持久化：块更新走 updateReply + persist —— 关闭会话重开仍在（规格 11）。
 * 运行中状态用极小 zustand 表（messageId:blockKey → true），卡片订阅即渲染。
 */
import { create } from 'zustand'
import type { AssistantMessage, ImagePart, ReplyBlock } from '../types.js'
import { getSession, persist, updateReply } from './core.js'
import { getImageGenTarget, getActiveProvider, getActiveModelId, getProviderContext } from '../../providers/store.js'
import { generateImage, classifyImageError } from '../../api/imageGen.js'
import { ApiError } from '../../api/client.js'
import { rememberGeneratedImage } from '../../agent/imageOps.js'
import { enhanceImagePrompt } from '../../agent/imagePrompt.js'
import { canGenerateImage, recordImageGenerated } from '../imageQuota.js'
import { showToast } from '../../../components/base/toastState.js'

type ImageRegenState = {
  /** 运行中的再生成：`${messageId}:${blockKey}` → true */
  running: Record<string, boolean>
}

const useImageRegenStore = create<ImageRegenState>(() => ({ running: {} }))

export const useImageRegen = useImageRegenStore

/** 卡片用：这一块正在再生成吗 */
export const isImageRegenRunning = (messageId: string, blockKey: string): boolean =>
  Boolean(useImageRegenStore.getState().running[`${messageId}:${blockKey}`])

const markRunning = (key: string, running: boolean) => {
  useImageRegenStore.setState((state) => {
    const next = { ...state.running }
    if (running) {
      next[key] = true
    } else {
      delete next[key]
    }
    return { running: next }
  })
}

/** 从会话里取出当前这条回答（每次重读，避免闭包旧值写回） */
const readMessage = (sessionId: string, messageId: string): AssistantMessage | null => {
  const message = getSession(sessionId)?.messages.find((item) => item.id === messageId)
  return message && message.role === 'assistant' ? message : null
}

export const regenerateImage = async (
  sessionId: string,
  messageId: string,
  blockKey: string,
  /** v1.47.0（Meta AI 式动态编辑建议）：追加到原 prompt 的编辑指令 ——
   *  例如 "restore as ultra-detailed, higher resolution"。同一服务商、同一块原位重跑。 */
  editInstruction?: string
): Promise<void> => {
  const compositeKey = `${messageId}:${blockKey}`
  if (useImageRegenStore.getState().running[compositeKey]) {
    return
  }
  const message = readMessage(sessionId, messageId)
  if (!message) {
    return
  }
  const blockIndex = Number(blockKey.slice('image-'.length))
  const block = message.blocks[blockIndex]
  if (!block || block.type !== 'image' || !block.image.prompt) {
    return
  }
  const target = getImageGenTarget()
  if (!target) {
    showToast({ key: 'imageFailed', type: 'error' })
    return
  }
  if (!canGenerateImage()) {
    showToast({ key: 'imageDailyLimitReached', type: 'error' })
    return
  }
  const basePrompt = block.image.prompt
  const composedPrompt = editInstruction?.trim()
    ? `${basePrompt}. Edit instruction: ${editInstruction.trim()}`
    : basePrompt
  let prompt = composedPrompt
  markRunning(compositeKey, true)
  try {
    const enhanced = await enhanceImagePrompt(
      getProviderContext(getActiveProvider()),
      getActiveModelId(),
      composedPrompt
    )
    prompt = enhanced ?? composedPrompt
    const queued: ReplyBlock = { type: 'image', image: { url: '', prompt } }
    const latest = readMessage(sessionId, messageId)
    if (!latest) {
      return
    }
    const blocksQueued = latest.blocks.map((item, index) =>
      index === blockIndex ? queued : item
    )
    updateReply(sessionId, { ...latest, error: undefined, blocks: blocksQueued })
    persist(sessionId)
    const startedAt = Date.now()
    const generating = readMessage(sessionId, messageId)
    if (!generating) {
      return
    }
    const blocksGenerating = generating.blocks.map((item, index) =>
      index === blockIndex
        ? ({ type: 'image', image: { url: '', prompt }, startedAt } satisfies ImagePart)
        : item
    )
    updateReply(sessionId, { ...generating, blocks: blocksGenerating })
    persist(sessionId)
    const result = await generateImage(target.context, target.modelId, prompt)
    rememberGeneratedImage(result.src, prompt)
    const done = readMessage(sessionId, messageId)
    if (!done) {
      return
    }
    const blocksDone = done.blocks.map((item, index) =>
      index === blockIndex
        ? ({
            type: 'image',
            image: { url: result.src, prompt },
            startedAt,
            endedAt: Date.now(),
          } satisfies ImagePart)
        : item
    )
    updateReply(sessionId, { ...done, status: 'done', error: undefined, blocks: blocksDone })
    persist(sessionId)
    recordImageGenerated()
  } catch (error) {
    const apiError =
      error instanceof ApiError
        ? error
        : new ApiError('network', error instanceof Error ? error.message : String(error))
    const failure = classifyImageError(apiError)
    const failed = readMessage(sessionId, messageId)
    if (failed) {
      const blocksFailed = failed.blocks.map((item, index) =>
        index === blockIndex
          ? ({
              type: 'image',
              image: { url: '', prompt },
              failed: true,
            } satisfies ImagePart)
          : item
      )
      updateReply(sessionId, {
        ...failed,
        status: 'error',
        error: {
          kind: apiError.kind,
          message: failure.message,
          status: apiError.status,
          localMessage: apiError.localMessage,
        },
        blocks: blocksFailed,
      })
      persist(sessionId)
    }
  } finally {
    markRunning(compositeKey, false)
  }
}
