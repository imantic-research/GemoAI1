import { completeText } from '../api/openai.js'
import type { ProviderContext } from '../providers/types.js'
import { addMemory, isSensitiveContent, type MemoryCategory } from './store.js'

/**
 * Model-assisted Memory Extraction（v9.7.1 · Mem0 模式）：
 * 每轮成功回答后，用一次极小的后台补全请求让模型从本轮对话提取 0–3 条
 * 「值得跨会话记住」的持久事实（偏好 / 项目 / 决策 / 工作流 / 指令），
 * 严格 JSON 输出 —— 解析失败、超时、无服务商、敏感内容一律静默放弃，
 * 绝不编造、绝不打断对话。启发式提取（store.ts）保持为快速兜底层。
 *
 * 诚实边界：记忆只通过持久化上下文影响后续行为，不训练模型权重。
 */

const VALID_CATEGORIES = new Set<MemoryCategory>([
  'preference',
  'project',
  'decision',
  'workflow',
  'instruction',
])

/** v1.0.1 Imantic Canonical：记忆提取提示（保留既有 JSON 契约与校验/过滤/存储行为） */
const EXTRACTION_PROMPT = [
  'You are the memory-curation component of Gemo, developed by Imantic Research.',
  'Review the supplied conversation excerpt and identify zero to three durable facts that would materially improve future assistance to this user.',
  'RETENTION CRITERIA - a candidate memory must be:',
  '- Explicitly supported by the conversation, not inferred from stereotypes or weak signals.',
  '- Likely to remain useful across multiple future sessions.',
  '- Specific, concise, and understandable without the original conversation.',
  '- Relevant to preferences, ongoing projects, durable decisions, recurring workflows, or standing instructions.',
  'DO NOT RETAIN:',
  '- Passwords, API keys, tokens, private credentials, or secret values.',
  '- Sensitive personal data or high-risk personal details.',
  '- One-off questions, temporary states, casual remarks, transient plans, or facts likely to expire soon.',
  '- Claims about the assistant, model, or provider that do not describe a durable user preference or project requirement.',
  '- Information the user asked not to remember or to forget.',
  '- Duplicates or minor rewordings of a fact already likely known.',
  'QUALITY CONTROL',
  'Prefer a directly stated durable fact over a speculative interpretation. Do not convert a single request into a permanent preference unless the user clearly frames it as a standing instruction. Preserve the user\'s intended meaning and language - write each fact in the language the user writes in.',
  'OUTPUT CONTRACT',
  'Return ONLY the exact JSON structure required by the caller - no commentary, no markdown fences, no extra fields:',
  '[{"content": "one self-contained sentence, 8-200 characters", "category": "preference|project|decision|workflow|instruction"}]',
  'Return an empty array [] if nothing qualifies. Never fabricate a memory to fill the quota.',
].join('\n')

type RawFact = { content?: unknown; category?: unknown }

/** 从模型输出稳健解析 JSON 数组（容忍代码围栏 / 前后杂文） */
export const parseFactsJson = (raw: string): RawFact[] => {
  const text = raw.trim()
  if (!text) {
    return []
  }
  const candidates: string[] = []
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) {
    candidates.push(fenced[1].trim())
  }
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start >= 0 && end > start) {
    candidates.push(text.slice(start, end + 1))
  }
  candidates.push(text)
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (Array.isArray(parsed)) {
        return parsed as RawFact[]
      }
    } catch {
      // 尝试下一个候选片段
    }
  }
  return []
}

/**
 * 提取并存库（fire-and-forget 调用；永不抛异常）。
 * 返回实际存入的条数（供调用方统计/调试；失败返回 0）。
 */
export const extractAndStoreMemories = async (
  context: ProviderContext,
  model: string,
  userText: string,
  assistantText: string
): Promise<number> => {
  const user = userText.trim().slice(0, 1200)
  const assistant = assistantText.trim().slice(0, 1200)
  if (!user || !model) {
    return 0
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 25_000)
  try {
    const raw = await completeText(
      context,
      {
        model,
        messages: [
          { role: 'system', content: EXTRACTION_PROMPT },
          {
            role: 'user',
            content: `USER MESSAGE:\n${user}\n\nASSISTANT REPLY (excerpt):\n${assistant || '(no textual reply — tools ran)'}`,
          },
        ],
        // v1.42.0：500 → 3000（验收标准：正文生成类请求一律 ≥ 3000）
        max_tokens: 3000,
        temperature: 0,
      },
      controller.signal
    )
    const facts = parseFactsJson(raw)
    let stored = 0
    for (const fact of facts.slice(0, 3)) {
      const content = typeof fact.content === 'string' ? fact.content.trim() : ''
      const category =
        typeof fact.category === 'string' && VALID_CATEGORIES.has(fact.category as MemoryCategory)
          ? (fact.category as MemoryCategory)
          : 'preference'
      if (content.length < 8 || content.length > 300 || isSensitiveContent(content)) {
        continue
      }
      // 模型提取的事实可信度介于用户明说与纯启发式之间
      const result = addMemory(content, category, { source: 'auto', baseScore: 0.75 })
      if (result === 'added' || result === 'merged' || result === 'duplicate-refreshed') {
        stored += 1
      }
    }
    return stored
  } catch {
    // 后台提取失败 = 无记忆本轮，静默（不污染控制台、不影响会话）
    return 0
  } finally {
    clearTimeout(timer)
  }
}
