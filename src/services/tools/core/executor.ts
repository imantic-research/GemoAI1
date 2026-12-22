/**
 * Gemo Tools v2 — دورة التنفيذ الموحّدة.
 *
 * الدورة (مستوحاة من دورة استدعاء الأدوات الموثقة لدى MiniMax):
 *   استدعاء من النموذج (tool_calls)
 *   → تحليل معاملات JSON (مع إصلاح خفيف)
 *   → التحقق من المخطط
 *   → تحديد الأداة المسجلة (والتوفّر)
 *   → حدود الاستخدام لكل أداة
 *   → تنفيذ فعلي داخل سياج مهلة + إلغاء حقيقي عبر AbortSignal
 *   → توحيد النتيجة وإعادتها للنموذج (role:"tool" + tool_call_id)
 */

import { runWithTimeoutFence } from '../../chat/store/toolFence.js'
import { toolMetrics } from '../toolMetrics.js'
import { waitWithAbort } from '../recovery.js'
import { getTool } from './registry.js'
import { parseToolArguments, validateAgainstSchema } from './validation.js'
import { isToolAvailable, toolCallBudget } from './security.js'
import type { ToolExecuteResult, ToolContext, ToolAvailability, GemoToolDefinition } from './types.js'

export type ToolCallRequest = {
  /** المعرّف الفريد الذي أرسله النموذج — يربط النتيجة باستدعائها */
  id: string
  name: string
  /** معاملات JSON كما وصلت نصًا من النموذج */
  arguments?: string
}

export type CycleOutcome =
  | {
      kind: 'executed'
      tool: GemoToolDefinition
      input: Record<string, unknown>
      result: ToolExecuteResult
      durationMs: number
    }
  | { kind: 'rejected'; message: string }

export type ExecutorOptions = {
  availability: ToolAvailability
  /** عدّاد الاستخدام داخل الدورة الحالية — يُحدَّث هنا (حدود الاستخدام) */
  callCounts?: Map<string, number>
  signal: AbortSignal
  /** Caller (the engine) already parsed and schema-validated the arguments. */
  prevalidated?: boolean
}

/** Single timeout policy: every tool runs inside its catalog timeout × 1.5. */
export const TOOL_FENCE_FACTOR = 1.5

export const fenceMsFor = (tool: Pick<GemoToolDefinition, 'timeoutMs'>): number =>
  Math.round(tool.timeoutMs * TOOL_FENCE_FACTOR)

const rejected = (message: string): { kind: 'rejected'; message: string } => ({
  kind: 'rejected',
  message,
})

/**
 * تنفيذ استدعاء أداة واحد عبر الدورة الكاملة. لا يعرف شيئًا عن الواجهة —
 * الطبقة العرضية (مسار المحادثة) تستقبل النتيجة وتربطها بمعرّف الاستدعاء.
 */
export const runToolCallCycle = async (
  call: ToolCallRequest,
  context: ToolContext,
  options: ExecutorOptions
): Promise<CycleOutcome> => {
  if (options.signal.aborted) {
    return rejected('Cancelled: the run was stopped before this tool could execute.')
  }

  const tool = getTool(call.name)
  if (!tool) {
    return rejected(
      `Unknown tool "${call.name}". It is not part of this chat's tool registry, so it was NOT executed. Use only the tools declared in this request; do not invent tool names.`
    )
  }

  if (!isToolAvailable(tool, options.availability)) {
    return rejected(
      `Tool "${call.name}" is currently unavailable (its required connection or model is not configured). Do not retry it in this run; state the limitation honestly.`
    )
  }

  const input = parseToolArguments(call.arguments)
  if (!options.prevalidated) {
    const issues = validateAgainstSchema(input, tool.parameters)
    if (issues.length > 0) {
      return rejected(
        `Input rejected by schema validation: ${issues.join('; ')}. Fix the arguments and call again.`
      )
    }
  }

  const counts = options.callCounts ?? new Map<string, number>()
  const used = (counts.get(tool.name) ?? 0) + 1
  counts.set(tool.name, used)
  if (used > toolCallBudget(tool)) {
    return rejected(
      `Usage limit: "${tool.name}" was already called ${used - 1} times this turn (max ${toolCallBudget(tool)}). Do not call it again; work with the results you already have and deliver the final answer.`
    )
  }

  const startedAt = Date.now()
  const fenceMs = fenceMsFor(tool)
  const executeOnce = (signal: AbortSignal): Promise<ToolExecuteResult> =>
    tool.execute(input, { ...context, signal })

  const first = await runWithTimeoutFence(tool.name, fenceMs, executeOnce, options.signal)

  let result = first
  if (
    !result.ok &&
    result.reason === 'network_error' &&
    tool.retryOnTransient &&
    !options.signal.aborted
  ) {
    const survived = await waitWithAbort(900, options.signal)
    if (survived && !options.signal.aborted) {
      const second = await runWithTimeoutFence(tool.name, fenceMs, executeOnce, options.signal)
      result = second.ok ? { ...second, summary: `${second.summary} (retried)` } : second
    }
  }

  const durationMs = Date.now() - startedAt
  toolMetrics.record({
    tool: tool.name,
    ok: result.ok,
    ms: durationMs,
    cancelled: !result.ok && options.signal.aborted,
    at: Date.now(),
  })

  return { kind: 'executed', tool, input, result, durationMs }
}

/**
 * تقسيم دفعة الاستدعاءات لتنفيذ متوازٍ — النمط الموثق في MiniMax
 * (استدعاءات متعددة في نفس الرد تُنفَّذ معًا): كل استدعاء مستقل قراءة/توليد
 * يُنفَّذ تزامنيًا؛ الأفعال الخارجية تبقى تتابعية وبالترتيب.
 */
export const partitionBatch = (
  calls: readonly ToolCallRequest[],
  availability: ToolAvailability
): { parallel: ToolCallRequest[]; sequential: ToolCallRequest[] } => {
  const parallel: ToolCallRequest[] = []
  const sequential: ToolCallRequest[] = []
  for (const call of calls) {
    const tool = getTool(call.name)
    if (!tool) {
      // أدوات غير معروفة تبقى تتابعية لترفض برسالة واضحة وترتبط بمعرّفها
      sequential.push(call)
      continue
    }
    if (tool.parallelSafe && isToolAvailable(tool, availability)) {
      parallel.push(call)
    } else {
      sequential.push(call)
    }
  }
  return { parallel, sequential }
}

/** تشغيل مجموعة استدعاءات تزامنيًا بسقف تزامن 4 */
export const runParallel = async <T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> => {
  const queue = [...items]
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, queue.length)) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      await worker(item)
    }
  })
  await Promise.all(lanes)
}
