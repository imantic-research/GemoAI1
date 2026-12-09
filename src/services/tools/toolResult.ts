import type { AgentReason, AgentToolName } from './types.js'
import { getEngineSettings } from './engineSettings.js'

const TOOL_OUTPUT_BUDGET: Record<string, number> = {
  read_project_file: 14000,
  read_link: 16000,
  list_project_files: 8000,
  search_files: 9000,
  semantic_search: 10000,
  code_analysis: 12000,
  python_run: 9000,
  run_js: 9000,
  run_tests: 12000,
  preview_run: 9000,
  api_request: 12000,
  web_search: 10000,
  web_download: 9000,
  delegate_task: 6000,
  memory_search: 6000,
}

const MIN_OUTPUT_BUDGET = 16000

const TAIL_PRIORITY_TOOLS = new Set([
  'python_run',
  'run_js',
  'run_tests',
  'preview_run',
  'api_request',
])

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
    const tail = content.slice(-budget)
    return [
      `…[earlier output dropped — showing the last ${budget} of ${content.length} characters]`,
      tail,
    ].join('\n')
  }
  const head = content.slice(0, budget)
  return [
    head,
    `…[output truncated — showing the first ${budget} of ${content.length} characters. To see the rest: read specific line ranges (read_project_file offset/limit) / narrower paths / more precise queries instead of repeating this exact call]`,
  ].join('\n')
}

export type ToolStatusValue = 'success' | 'failed' | 'declined' | 'pending'

export type ToolResultMeta = {
  tool: AgentToolName | string
  callId?: string
  durationMs?: number
  fileDelivered?: boolean
  truncatedChars?: number
  issues?: string[]
  origin?: 'builtin' | 'plugin' | 'mcp' | 'devbridge' | 'subagent'
}

export type UnifiedToolResult = {
  status: ToolStatusValue
  data?: Record<string, unknown>
  error?: { message: string; reason?: AgentReason }
  meta: ToolResultMeta
  summary: string
}

export type ExecutorResultLike = {
  ok: boolean
  summary: string
  output: string
  reason?: AgentReason | string
  fileBlock?: { name: string; language: string; content: string } | null
  imageBlocks?: { url: string; prompt?: string }[] | null
  authRequest?: { app: string; tool: string } | null
}

export const toUnifiedResult = (
  result: ExecutorResultLike,
  meta: Omit<ToolResultMeta, 'fileDelivered'>
): UnifiedToolResult => {
  if (result.authRequest) {
    return {
      status: 'pending',
      data: { authRequest: result.authRequest },
      summary: result.summary,
      meta: { ...meta, origin: meta.origin ?? 'builtin' },
    }
  }
  if (!result.ok) {
    return {
      status: 'failed',
      error: { message: result.output || result.summary, reason: result.reason as AgentReason | undefined },
      summary: result.summary,
      meta: { ...meta, origin: meta.origin ?? 'builtin' },
    }
  }
  return {
    status: 'success',
    data: {
      output: result.output,
      ...(result.fileBlock ? { file: { name: result.fileBlock.name, language: result.fileBlock.language } } : {}),
      ...(result.imageBlocks && result.imageBlocks.length > 0
        ? { images: result.imageBlocks.map((block) => ({ shown: true, prompt: block.prompt ?? '' })) }
        : {}),
    },
    summary: result.summary,
    meta: { ...meta, fileDelivered: !!result.fileBlock, origin: meta.origin ?? 'builtin' },
  }
}

export type ToolEnvelopeV2 = {
  ok: boolean
  summary: string
  artifact: string | null
  ms: number
  tokens: number
}

/** تقدير Tokens بنفس تقريب المحرك (4 أحرف/توكن) — بلا تبعية على مقسّم المزوّد */
const estimateToolTokens = (text: string): number => (text.length === 0 ? 0 : Math.ceil(text.length / 4))

export const toToolEnvelopeV2 = (result: UnifiedToolResult, body = ''): ToolEnvelopeV2 => {
  const file = result.data?.file as { name?: string } | undefined
  return {
    ok: result.status === 'success',
    summary: result.summary,
    artifact: file?.name ?? null,
    ms: Math.max(0, Math.round(result.meta.durationMs ?? 0)),
    tokens: estimateToolTokens(body) + estimateToolTokens(result.summary),
  }
}

export const serializeForModel = (result: UnifiedToolResult): string => {
  const head = `[tool:${result.meta.tool} status:${result.status}]`
  if (result.status === 'pending') {
    const auth = result.data?.authRequest as { app: string; tool: string } | undefined
    return `${head} Authorization required for "${auth?.app ?? 'unknown app'}" — the user was asked to connect it. Continue without this tool or explain what is needed.`
  }
  const output = typeof result.data?.output === 'string' ? result.data.output : ''
  if (result.status === 'success') {
    const file = result.data?.file as { name: string } | undefined
    const tail = file ? ` (delivered file: ${file.name})` : ''
    return `${head}${tail}\n${JSON.stringify(toToolEnvelopeV2(result, output))}\n${output}`
  }
  const reason = result.error?.reason ? ` reason:${result.error.reason}` : ''
  const failure = result.error?.message ?? 'tool failed'
  return `${head}${reason}\n${JSON.stringify(toToolEnvelopeV2(result, failure))}\n${failure}`
}
