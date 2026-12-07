import { completeText } from '../api/openai.js'
import type { ProviderContext } from '../providers/types.js'

/**
 * v1.49.0 Image Prompt Studio（用户命令 «تبع صوره استعمل نموذج يصلح و احترافي
 * صوره … يرسم شي غلط — استعمل اوراق بحثيه و طبق نظامها او نظام ChatGPT or
 * Claude … يعمل شغل صح و ذكي فهم سياق»）：
 *
 * 文生图提示词工程层 —— ChatGPT Images（DALL-E 3 系统化重写）同款心智：
 * 用户给的是「意图」（任何语言，常常是阿拉伯语短句），FLUX 这类扩散模型要的
 * 是「具体画面」。本层在真实生图前，用当前聊天模型把意图重写成一段结构化的
 * 英文画面描述（主体→动作→场景→构图→光线→色彩→媒介风格→镜头），语义严格
 * 保真 —— 绝不改用户的主体、数量、文字内容，只把「怎么画」补全。
 *
 * 工程依据（研究论文/官方指南的共识）：
 * - DALL-E 3 system card：LLM prompt-rewriting 是文本到图像质量的最大单一杠杆；
 * - FLUX.1（schnell 4-step 蒸馏）对短提示/非英语提示的服从性显著下降，
 *   具体的场景描述（lighting/composition/palette）稳定提升主体保真；
 * - CLIP text encoder 对自然语言长句的理解优于关键词堆叠 —— 所以写连贯
 *   画面段落，不是 "masterpiece, 8k" 式关键词串。
 *
 * 失败语义：增强失败（离线/超时/服务异常）→ 返回 null，调用方原样用用户的
 * 提示词生成 —— 增强是质量的放大器，绝不是生成的闸门。
 */

/** 已经足够具体的纯英文长提示不再重写（省一次模型往返；用户显式写的细节优先） */
const isDetailedEnglishPrompt = (prompt: string): boolean => {
  if (prompt.length < 320) {
    return false
  }
  const ascii = prompt.replace(/[^\x20-\x7E]/g, '')
  return ascii.length / prompt.length > 0.92
}

const SYSTEM_PROMPT = [
  'You are an image-generation prompt engineer (the same role ChatGPT Images and Claude use before calling a diffusion model).',
  'Rewrite the user request into ONE rich English image prompt for a text-to-image diffusion model (FLUX family).',
  'Rules:',
  '1. Preserve the user\'s subject, count, actions and any quoted text EXACTLY — never invent a different subject or change the meaning. Translate faithfully from any language.',
  '2. Make the scene concrete: main subject with specific visual attributes, its action/pose, the setting/background, composition and framing (close-up / wide shot / angle), lighting (direction, warmth, mood), color palette, and medium/style (photograph, 3D render, flat illustration, watercolor...). For photographs add camera feel (lens, depth of field).',
  '3. ONE coherent scene in ONE paragraph of 60-110 words. No keyword stacking, no "masterpiece/8k/trending on artstation" spam, no artist names.',
  '4. If the user wants readable text in the image, keep it short and put the exact wording in double quotes. Otherwise prefer a prompt that needs no text.',
  '5. Output ONLY the final English prompt — no quotes around it, no explanations, no lists.',
].join('\n')

/**
 * 把用户意图重写成高保真英文生图提示；失败返回 null（调用方回退原提示词）。
 */
export const enhanceImagePrompt = async (
  context: ProviderContext,
  model: string,
  userPrompt: string,
  signal?: AbortSignal
): Promise<string | null> => {
  const trimmed = userPrompt.trim()
  if (!trimmed || isDetailedEnglishPrompt(trimmed)) {
    return null
  }
  try {
    const enhanced = await completeText(
      context,
      {
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: trimmed.slice(0, 1200) },
        ],
        max_tokens: 600,
        temperature: 0.7,
      },
      signal
    )
    const prompt = enhanced.trim().replace(/^["'“”]+|["'“”]+$/g, '').slice(0, 1200)
    // 诚实守门：模型拒答 / 输出了解释性散文时宁可不用 —— 但只要像一段提示词就收
    if (prompt.length >= 24 && !/^(sure|okay|here|i can|sorry|عذرا|حسنا)/i.test(prompt)) {
      return prompt
    }
    return null
  } catch {
    return null
  }
}
