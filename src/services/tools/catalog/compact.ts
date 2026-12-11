/**
 * Gemo Tools v2 — أداة ضغط السياق (compact_context).
 * أداة سياق واحدة تبقى لأنها موصولة فعليًا بمحرك ضغط سجل الأدوات.
 */

import type { GemoToolDefinition, ToolExecuteResult } from '../core/types.js'

const fail = (summary: string, output: string): ToolExecuteResult => ({
  ok: false,
  summary,
  output,
  reason: 'aborted',
})

export const compactContextTool: GemoToolDefinition = {
  name: 'compact_context',
  category: 'context',
  description:
    'Compact the tool-result history: summarize older tool results to free context budget (recent results stay intact). Call before very long tasks or when the context meter is high.',
  parameters: { type: 'object', properties: {}, required: [] },
  execute: async (_input, context) => {
    if (!context.compactTrail) {
      return fail(
        'Not wired',
        'Context compaction is not available in this session (engine trail not exposed to tools).'
      )
    }
    const outcome = context.compactTrail()
    return {
      ok: true,
      summary: outcome.compacted ? 'Context compacted' : 'Already within budget',
      output: outcome.compacted
        ? `Compacted the tool-result history (${outcome.summary}). Older tool outputs were summarized; recent results are intact. Continue the task.`
        : 'The context is already within budget — no compaction was needed.',
    }
  },
  risk: 'readonly',
  timeoutMs: 5_000,
  parallelSafe: false,
  retryOnTransient: false,
  settingsKey: 'compact_context',
  maxCallsPerTurn: 3,
}
