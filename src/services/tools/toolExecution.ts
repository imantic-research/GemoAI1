import { waitWithAbort } from './recovery.js'
import { executeAgentTool, type ToolContext } from './tools.js'
import { executePluginTool } from './pluginTools.js'
import { getToolDefinition } from './toolRegistry.js'
import { runWithTimeoutFence } from '../chat/store/toolFence.js'

/**
 * محرك تنفيذ الأدوات الموحّد (Tool Execution Engine) — الجولة 4
 *
 * سياسة التنفيذ واحدة لكل المسارات (Chat المُعزّز، Work/Agent، الوكلاء الفرعيون):
 *   سياج مهلة (runWithTimeoutFence) + إعادة محاولة للأدوات الشبكية العابرة.
 * منفّذ البث الوحيد هو stream/tools.ts، والوكيل الفرعي يستدعي من هنا داخل
 * guardToolCall (بوابة الصلاحيات) — لا تنفيذ خام خارج هذا الملف.
 * طبقة العرض/التحليل (حواجز النص → استدعاءات) هي textToolCall ولا تنفّذ شيئاً.
 */

const TRANSIENT_RETRY_TOOLS: ReadonlySet<string> = new Set(['web_search', 'read_link', 'api_request'])

const fenceLimitMs = (name: string): number =>
  ((getToolDefinition(name)?.timeout ?? 15_000) as number) * 1.5

export const executeHardened = async (
  name: import('./types.js').AgentToolName,
  input: Record<string, unknown>,
  context: ToolContext
): Promise<import('./tools.js').ToolExecuteResult> => {
  const start = (signal: AbortSignal) =>
    executeAgentTool(name, input, { ...context, signal })
  const first = await runWithTimeoutFence(name, fenceLimitMs(name), start, context.signal)
  if (
    !first.ok &&
    first.reason === 'network_error' &&
    TRANSIENT_RETRY_TOOLS.has(name) &&
    !context.signal.aborted
  ) {
    const survived = await waitWithAbort(900, context.signal)
    if (!survived || context.signal.aborted) {
      return first
    }
    const second = await runWithTimeoutFence(name, fenceLimitMs(name), start, context.signal)
    return second.ok
      ? { ...second, summary: `${second.summary} (retried)` }
      : second
  }
  return first
}

export const executeHardenedPlugin = async (
  name: string,
  input: Record<string, unknown>,
  context: ToolContext
): Promise<import('./tools.js').ToolExecuteResult> =>
  runWithTimeoutFence(name, fenceLimitMs(name), (signal) => executePluginTool(name, input, { signal }), context.signal)
