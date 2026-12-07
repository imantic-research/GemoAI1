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
// v1.49.0 Image Prompt Studio：再生成同样过意图重写层（编辑指令 + 原意图 → 结构化画面）
import { enhanceImagePrompt } from '../../agent/imagePrompt.js'
// v1.47.0：每日图像配额（5 张/天）—— 再生成同样受额度约束；真实成功计数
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
  // blockKey 形如 `image-<blockIndex>`（view.ts buildReplyView 的唯一命名）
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
  // v1.47.0：每日图像配额（5 张/天）—— 第 6 张再生成同样在本地拦截（无网络请求）
  if (!canGenerateImage()) {
    showToast({ key: 'imageDailyLimitReached', type: 'error' })
    return
  }
  const basePrompt = block.image.prompt
  const composedPrompt = editInstruction?.trim()
    ? `${basePrompt}. Edit instruction: ${editInstruction.trim()}`
    : basePrompt
  // v1.49.0：编辑指令往往是英文风格词，但基础意图可能是阿拉伯语短句 ——
  // 同样走重写层（失败回退组合提示，绝不挡生成）。声明在外层 —— catch
  // 分支也要用到同一提示词。
  let prompt = composedPrompt
  markRunning(compositeKey, true)
  try {
    const enhanced = await enhanceImagePrompt(
      getProviderContext(getActiveProvider()),
      getActiveModelId(),
      composedPrompt
    )
    prompt = enhanced ?? composedPrompt
    // 1) 占位回到 queued → generating（与主路径同一块形状）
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
    // 2) 真实再生成（同一服务商解析层，绝不静默换家）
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
    // v1.47.0：真实成功 → 每日图像配额计数 +1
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
