/**
 * Gemo Tools v2 — عقد النتائج الموحّد.
 *
 * كل أداة تعيد ToolExecuteResult؛ هذا الموديول يوحّدها في مظروف واحد
 * (status/data/error/meta) ثم يسلسلها للنموذج بصيغة نصية مستقرة تُقرأ
 * داخل رسالة role:"tool" — نفس دور محتوى النتيجة في وثائق MiniMax
 * (content يحمل النتيجة التي يقرؤها النموذج ويبني عليها رده).
 */

import type { AgentReason } from '../types.js'
import type { ToolExecuteResult, ToolContext } from './types.js'
import { getEngineSettings } from '../engineSettings.js'

const TOOL_OUTPUT_BUDGET: Record<string, number> = {
  web_open: 16000,
  web_search: 10000,
  web_download: 9000,
  http_request: 12000,
  image_analyze: 12000,
  memory_search: 6000,
  read: 12000,
  search: 9000,
  list: 9000,
}

const MIN_OUTPUT_BUDGET = 16000

const TAIL_PRIORITY_TOOLS = new Set(['http_request'])

/** سقف حجم نتيجة الأداة قبل إعادتها للنموذج (حدود استخدام للسياق) */
export const capToolOutput = (tool: string, content: string): string => {
  const settingsBudget = getEngineSettings().toolOutputBudget
  if (settingsBudget === 0) {
    return content
  }
  const budget = Math.max(TOOL_OUTPUT_BUDGET[tool] ?? 0, settingsBudget, MIN_OUTPUT_BUDGET)
  if (content.length <= budget) {
    return content
  }
  if (TAIL_PRIORITY_TOOLS.has(tool)) {
    return [
      `…[earlier output dropped — showing the last ${budget} of ${content.length} characters]`,
      content.slice(-budget),
    ].join('\n')
  }
  return [
    content.slice(0, budget),
    `…[output truncated — showing the first ${budget} of ${content.length} characters. Narrow the query or read a specific range instead of repeating this exact call]`,
  ].join('\n')
}

export type ToolStatusValue = 'success' | 'failed' | 'declined' | 'pending'

export type UnifiedToolResult = {
  status: ToolStatusValue
  data?: Record<string, unknown>
  error?: { message: string; reason?: AgentReason }
  meta: {
    tool: string
    callId: string
    durationMs: number
    fileDelivered?: boolean
    truncatedChars?: number
  }
  summary: string
}

export type ToolEnvelope = {
  ok: boolean
  summary: string
  artifact: string | null
  ms: number
  chars: number
}

const estimateChars = (text: string): number => text.length

export const toUnifiedResult = (
  result: ToolExecuteResult,
  meta: { tool: string; callId: string; durationMs: number }
): UnifiedToolResult => {
  if (result.authRequest) {
    return {
      status: 'pending',
      data: { authRequest: result.authRequest },
      summary: result.summary,
      meta,
    }
  }
  if (!result.ok) {
    return {
      status: 'failed',
      error: { message: result.output || result.summary, reason: result.reason },
      summary: result.summary,
      meta,
    }
  }
  return {
    status: 'success',
    data: {
      output: result.output,
      ...(result.fileBlock
        ? { file: { name: result.fileBlock.name, language: result.fileBlock.language } }
        : {}),
      ...(result.imageBlocks && result.imageBlocks.length > 0
        ? { images: result.imageBlocks.map((block) => ({ shown: true, prompt: block.prompt ?? '' })) }
        : {}),
    },
    summary: result.summary,
    meta: { ...meta, fileDelivered: !!result.fileBlock },
  }
}

const envelopeOf = (result: UnifiedToolResult, body: string): ToolEnvelope => {
  const file = result.data?.file as { name?: string } | undefined
  return {
    ok: result.status === 'success',
    summary: result.summary,
    artifact: file?.name ?? null,
    ms: Math.max(0, Math.round(result.meta.durationMs ?? 0)),
    chars: estimateChars(body) + estimateChars(result.summary),
  }
}

/**
 * تسلسل النتيجة النهائية إلى نص رسالة role:"tool".
 * الصيغة: سطر تعريف أداة + حالة، مظروف JSON مختصر، ثم الجسم.
 */
export const serializeForModel = (result: UnifiedToolResult): string => {
  const head = `[tool:${result.meta.tool} status:${result.status}]`
  if (result.status === 'pending') {
    const auth = result.data?.authRequest as { app?: string; tool?: string } | undefined
    return `${head} Authorization required for "${auth?.app ?? 'unknown app'}" — the user was asked to connect it. Continue without this tool or explain what is needed. Do not claim any result.`
  }
  const output = typeof result.data?.output === 'string' ? result.data.output : ''
  if (result.status === 'success') {
    const file = result.data?.file as { name?: string } | undefined
    const tail = file ? ` (delivered file: ${file.name})` : ''
    return `${head}${tail}\n${JSON.stringify(envelopeOf(result, output))}\n${output}`
  }
  const reason = result.error?.reason ? ` reason:${result.error.reason}` : ''
  const failure = result.error?.message ?? 'tool failed'
  return `${head}${reason}\n${JSON.stringify(envelopeOf(result, failure))}\n${failure}`
}

/** التسلسل الكامل المرسل للنموذج: توحيد + سقف الحجم */
export const trailContentFor = (
  result: ToolExecuteResult,
  meta: { tool: string; callId: string; durationMs: number }
): string => {
  const unified = toUnifiedResult(result, meta)
  let content = capToolOutput(meta.tool, serializeForModel(unified))
  if (!result.ok && result.reason === 'timed_out') {
    content += `\nThis tool timed out. Treat it as failed; do not retry the identical call.`
  }
  return content
}

export type { ToolExecuteResult, ToolContext }
