/**
 * Unified Multilingual Token Estimator（v1.1.0 Adaptive Context Engine）
 *
 * 根因修复：旧估算器把所有字符按 /3 或 /4 计 —— 阿拉伯语与中日韩在现代 BPE
 * 分词器下每字符消耗约 2–3 倍 token，导致预算低估 2–3 倍：
 *  - 上下文裁剪窗口算错（长会话 400）
 *  - trail 压缩触发过晚（垃圾输出堆积）
 *
 * 本模块是全应用唯一的 token 估算口径（chat 预算 / agent trail 压缩全部走这里；
 * v1.15.0：ContextMeter 已按用户命令从输入框移除）：
 *  - ASCII      ≈ 4 chars/token（代码、英文）
 *  - 阿拉伯语系  ≈ 0.45 token/char（2.2 chars/token，现代分词器实测区间）
 *  - 中日韩      ≈ 0.9 token/char（CJK 基本一字一 token）
 *  - 其他非 ASCII ≈ 0.6 token/char（西里尔 / 希腊 / 符号等保守值）
 * 宁可略高估（预算更早收缩、压缩更早触发），绝不低估。
 *
 * v1.1.0 密度感知（根因修复「token estimation 不专业」）：
 * JSON / 代码的标点与结构字符密度远高于自然语言 —— 实测 JSON schema 约
 * 2.8–3.2 chars/token，旧口径 /4 系统性低估工具 schema 与 tool_call 参数
 * 最多 25%。dense 通道（/3）专用于：工具 schema 序列化、tool_call 参数、
 * 围栏代码块等结构化文本；自然语言仍走 /4。
 */

/** 单段文本的 token 估算（纯函数，零依赖）；dense=true 按结构化文本（JSON/代码）密度计 */
export const estimateTextTokens = (text: string, options?: { dense?: boolean }): number => {
  if (!text) {
    return 0
  }
  const dense = options?.dense === true
  let ascii = 0
  let asciiDense = 0
  let arabic = 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 128) {
      // 结构字符（{}[]":,=<>/;-_#$@`|~^!?*+()）与连续大写在 dense 通道按更高密度计
      ascii += 1
      if (
        dense &&
        ((code >= 0x21 && code <= 0x2f) || // ! " # $ % & ' ( ) * + , - . /
          (code >= 0x3a && code <= 0x40) || // : ; < = > ? @
          (code >= 0x5b && code <= 0x60) || // [ \ ] ^ _ `
          (code >= 0x7b && code <= 0x7e)) // { | } ~
      ) {
        asciiDense += 1
      }
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      cjk += 1
    } else if (code >= 0x0600 && code <= 0x06ff) {
      arabic += 1
    } else if (
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0xf900 && code <= 0xfaff)
    ) {
      cjk += 1
    } else if (
      (code >= 0x0750 && code <= 0x077f) ||
      (code >= 0x08a0 && code <= 0x08ff) ||
      (code >= 0xfb50 && code <= 0xfdff) ||
      (code >= 0xfe70 && code <= 0xfeff)
    ) {
      arabic += 1
    } else {
      other += 1
    }
  }
  // dense：普通 ASCII /4，结构字符按 ~1.8 chars/token（JSON 键名 + 标点混合实测口径）
  const asciiTokens = dense
    ? (ascii - asciiDense) / 4 + asciiDense / 1.8
    : ascii / 4
  return Math.ceil(asciiTokens + arabic * 0.45 + cjk * 0.9 + other * 0.6)
}

/** OpenAI 兼容消息数组的 token 估算（字符串内容 + tool_calls 参数 + 多模态零件）
 *  v1.1.0：tool_call 参数是 JSON —— 走 dense 通道（旧 /4 口径低估最多 25%） */
export const estimateMessageTokens = (
  message: {
    content?: unknown
    tool_calls?: { function: { arguments: string } }[] | null
  }
): number => {
  let total = 8 // 每条消息的角色 / 格式开销
  const content = message.content
  if (typeof content === 'string') {
    total += estimateTextTokens(content)
  } else if (Array.isArray(content)) {
    for (const part of content as { type?: string; text?: string; image_url?: { url?: string } }[]) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        total += estimateTextTokens(part.text)
      } else if (part?.type === 'image_url') {
        // 视觉 tile 成本近似（base64 长度会严重高估，按典型 tile 计）
        total += 1100
      }
    }
  }
  if (message.tool_calls) {
    for (const call of message.tool_calls) {
      total += estimateTextTokens(call.function?.arguments ?? '', { dense: true }) + 12
    }
  }
  return total
}

/** 消息列表总 token（用于上下文预算与 trail 压缩） */
export const estimateMessagesTokens = (
  messages: { content?: unknown; tool_calls?: { function: { arguments: string } }[] | null }[]
): number => {
  let total = 0
  for (const message of messages) {
    total += estimateMessageTokens(message)
  }
  return total
}

/** 工具声明集（OpenAI function schema 数组）的序列化 token 估算
 *  v1.1.0：name / parameters 是 JSON（dense 口径），description 是自然语言（/4）——
 *  旧 /4 全量口径对 schema 系统性低估 ~25%，预算完整性被破。 */
export const estimateToolSpecsTokens = (
  tools: { function?: { name?: string; description?: string; parameters?: unknown } }[]
): number => {
  let denseChars = 0
  let proseChars = 0
  for (const tool of tools) {
    const fn = tool.function
    if (!fn) {
      continue
    }
    denseChars += (fn.name?.length ?? 0) + JSON.stringify(fn.parameters ?? {}).length + 48 // schema 骨架
    proseChars += fn.description?.length ?? 0
  }
  // 结构字符约占 schema 文本的 45%（实测 JSON.stringify(schema) 口径）：
  // 结构字符 /1.8 + 其余 ASCII /4 —— 与 estimateTextTokens(dense) 同一密度模型
  const structural = Math.ceil(denseChars * 0.45)
  const plain = denseChars - structural
  return Math.ceil(structural / 1.8 + plain / 4 + proseChars / 4)
}
