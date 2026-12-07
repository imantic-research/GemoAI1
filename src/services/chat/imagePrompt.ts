/**
 * v1.46.0 · Image Prompt Preparation（用户命令 «صلح امه من جذووو ... لما قله اعمل
 * صوره في كذا يفهم طلب بي دقه مش يعمل عشوائي ... يعمل شي مخالف لي كلامي» — 根修）：
 *
 * 旧缺陷（v1.45 及以前）：命中图像意图后，图像管线把**整条用户消息原文**（含
 * 「اعمل لي / make me / صورة من」等祈使指令词、口语、阿语）原样塞给图像模型。
 * 后果：① 图像模型收到的是「指令」不是「画面描述」；② 阿语请求在非多语图像
 * 模型上语义漂移（«اعمل مثل هذه الصورة» 被当成随机噪声）→ 出图与要求相悖。
 *
 * 修复后的三段式管线（纯函数 + 一次可选 LLM 精炼）：
 *   1) cleanImagePrompt —— 确定性剥离：祈使前缀（阿/英）、礼貌尾巴、请求元词
 *      （«صورة/صورة فقط» 等已在意图层消耗的词），保留画面语义主体；
 *   2) 参考图语义：用户带参考图说 «مثل هذه الصورة / like this image» → 显式追加
 *      参考图遵循指令（不加网络请求 —— 图像模型按需自行取用；参考图不在本次
 *      管线内传输（不改服务商契约），语义写入 prompt 让聊天模型/图模型一致理解）；
 *   3) refineImagePrompt —— 一次轻量 LLM 精炼（激活聊天模型，温度 0.2，≤ 240
 *      tokens，8s 超时防挂起）：把清洗后的请求转成**单条精确的英文图像 prompt**，
 *      保留用户要求的每一个语义细节（主体/风格/颜色/构图/文字/数量），绝不
 *      添加或篡改要求。失败/超时 → 回落清洗后的原文（绝不静默丢语义）。
 *
 * 语言不变式：输出 prompt 永远包含用户全部语义；多语请求被翻译成英文是**图像
 * 模型的方言适配**，不是对用户语言的处理 —— 回复语言仍由聊天层管辖。
 */

/** 阿/英祈使前缀（命令动词 + 量词 + «صورة/ان صورة» 组合）—— 只剥指令皮，不碰画面语义 */
const COMMAND_PREFIX_RE =
  /^\s*(?:ممكن|ممكن\s+تعمل|من\s+فضلك|لوسمحت|please|pls|can\s+you|could\s+you|i\s+want|اريد|أريد|ابغى|عايز|عاوز|لولي)?\s*(?:اعمل(?:ي)?|اصنع(?:ي)?|أنشئ(?:ي)?|انشئ(?:ي)?|سوي(?:لي)?|صمم(?:ي)?|ارسم(?:ي)?|رسم(?:ي)?|خلق|حضر|عمل|make|creates?|created|generates?|generated|draw|paints?|renders?|designs?|sketch(?:es)?)\s*(?:لي|لِي|لي\s+لو\s+سمحت|me|for\s+me|us|a|an|the)?\s*(?:صور[هة]|صورة|صور\w*|image|images|picture|pictures|photos?|photograph\w*|pics?|pfp|artwork|logo|icon|wallpaper|poster|avatar|sticker|banner|thumbnail|drawing|painting|portrait|illustration)?\s*(?:لـ|لى|ل|من|of|for|about|with|showing|featuring|في)?\s*/iu

/** 礼貌尾巴（与画面语义无关的客套词） */
const POLITE_TAIL_RE = /[\s,،.]*(?:شكراً|شكرا|مشكور|thanks|thank\s+you|ty|please)[!.]*\s*$/iu

/** 指令元残留：单独的 «صورة فقط / صورة من» 等在剥离后剩下的空语义词 */
const METAPHOR_WORDS_RE = /^\s*(?:صور[هة]\s*(?:فقط)?|فقط\s+صور[هة]|a\s+photo\s*only|image\s+only)\s*(?:من|لـ|of|for)?\s*/iu

const stripEmojisOnlyForPrompt = (text: string): string => {
  // 图像 prompt 保留 emoji 作为语义提示（🐈 = cat）—— 只删纯装饰符号（重复掌声/星）。
  return text
    .replace(/(?:[\u2700-\u27BF]\uFE0F?){2,}/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** 确定性清洗：祈使皮 + 客套尾巴 + 空语义词；空结果回落原文（绝不产空 prompt） */
export const cleanImagePrompt = (text: string, referenceImageCount = 0): string => {
  let cleaned = (text ?? '').trim()
  let previous = ''
  // 剥到稳定（嵌套前缀 «ممكن تعمل لي صورة من» 两层以内）
  for (let pass = 0; pass < 3 && cleaned !== previous; pass += 1) {
    previous = cleaned
    cleaned = cleaned.replace(COMMAND_PREFIX_RE, '')
  }
  cleaned = cleaned.replace(METAPHOR_WORDS_RE, '').replace(POLITE_TAIL_RE, '').trim()
  cleaned = stripEmojisOnlyForPrompt(cleaned)
  if (!cleaned) {
    cleaned = (text ?? '').trim()
  }
  if (referenceImageCount > 0 && /\b(?:like|similar|same\s+as|based\s+on)\b|مثل|زي|نفس\s+(?:هذه|هذا|الصور)/iu.test(text)) {
    cleaned += ` (follow the attached reference image${referenceImageCount > 1 ? 's' : ''} closely: match its style, composition and content as the user described)`
  }
  return cleaned.slice(0, 1800)
}

export type ImagePromptPreparation = {
  /** 发给图像模型的最终 prompt（已完成清洗 + 可选精炼） */
  prompt: string
  /** 精炼是否成功（false = 回落清洗文本；诊断可见） */
  refined: boolean
  /** 参考图数量（透传给精炼指令） */
  referenceImages: number
}

const REFINE_SYSTEM_EN = [
  'You convert a user request into ONE precise English prompt for a text-to-image model.',
  'Rules:',
  '- Preserve EVERY requirement the user stated (subject, style, colors, composition, lighting, quantity, any text to render). Never add, drop, or change requirements.',
  '- The output is the prompt itself only - one paragraph, no headings, no quotes, no explanations, no markdown.',
  '- If the request references an attached image, include "match the attached reference image".',
  '- If the request is not an image description at all, return the most faithful literal English rendering of it.',
].join('\n')

/**
 * LLM 精炼：把清洗后的请求转成精确英文图像 prompt。8 秒超时；任何失败
 * （无模型 / 网络 / 解析）→ 返回 null，调用方回落清洗文本 —— 绝不阻塞图像管线。
 */
export const refineImagePrompt = async (
  context: { baseUrl: string; apiKey: string },
  modelId: string,
  cleanedPrompt: string,
  referenceImages: number,
  signal?: AbortSignal
): Promise<string | null> => {
  if (!cleanedPrompt.trim() || !modelId) {
    return null
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8_000)
  const onExternalAbort = () => controller.abort()
  signal?.addEventListener('abort', onExternalAbort, { once: true })
  try {
    const response = await fetch(`${context.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${context.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        temperature: 0.2,
        max_tokens: 260,
        messages: [
          { role: 'system', content: REFINE_SYSTEM_EN },
          {
            role: 'user',
            content: `${referenceImages > 0 ? `(${referenceImages} reference image${referenceImages > 1 ? 's' : ''} attached by the user)\n` : ''}User request: ${cleanedPrompt}`,
          },
        ],
      }),
      signal: controller.signal,
    })
    if (!response.ok) {
      return null
    }
    const body = (await response.json()) as { choices?: { message?: { content?: string } }[] }
    const raw = body.choices?.[0]?.message?.content?.trim() ?? ''
    if (!raw) {
      return null
    }
    // 模型偶发把 prompt 包进引号/围栏 —— 剥离后再交回
    const refined = raw
      .replace(/^```[a-z]*\s*/i, '')
      .replace(/```\s*$/, '')
      .replace(/^["“”«»\s]+|["“”«»\s]+$/g, '')
      .trim()
    // 语义护栏：精炼结果为空或异常膨胀（>6 倍）都视为失败 —— 回落清洗文本
    if (!refined || refined.length > Math.max(600, cleanedPrompt.length * 6)) {
      return null
    }
    return refined.slice(0, 1800)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onExternalAbort)
  }
}

/** 管线入口（流式层调用）：清洗必做，精炼尽力而为 */
export const prepareImagePrompt = async (
  text: string,
  context: { baseUrl: string; apiKey: string },
  modelId: string,
  options?: { referenceImages?: number; signal?: AbortSignal }
): Promise<ImagePromptPreparation> => {
  const referenceImages = options?.referenceImages ?? 0
  const cleaned = cleanImagePrompt(text, referenceImages)
  const refined = await refineImagePrompt(context, modelId, cleaned, referenceImages, options?.signal)
  return {
    prompt: refined ?? cleaned,
    refined: refined !== null,
    referenceImages,
  }
}
