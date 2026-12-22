/**
 * Gemo Tools v3 — tool step factory (tool_step) for the live turn.
 */

import type { ToolStepPart } from '../types.js'
import type { GemoToolDefinition } from './types.js'

const asText = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Timeline label for a step — built from the tool's real arguments. */
export const stepLabel = (tool: string, input: Record<string, unknown>): string => {
  switch (tool) {
    case 'web_search':
    case 'memory_search':
      return asText(input.query).slice(0, 80)
    case 'web_open':
      return asText(input.url).slice(0, 100)
    case 'web_download':
      return (asText(input.path).trim() || asText(input.url)).slice(0, 80)
    case 'http_request':
      return `${String(input.method ?? 'GET').toUpperCase()} ${asText(input.url).slice(0, 60)}`
    case 'memory_save':
      return asText(input.content).slice(0, 60)
    case 'compact_context':
      return 'compact trail'
    case 'skill_save':
      return asText(input.name).slice(0, 60)
    case 'skill_list':
      return 'list skills'
    default:
      return tool
  }
}

export const createToolStep = (
  tool: GemoToolDefinition['name'] | string,
  input: Record<string, unknown>
): ToolStepPart => ({
  type: 'tool_step',
  id: `tool_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  tool,
  input,
  label: stepLabel(tool, input),
  status: 'running',
  startedAt: Date.now(),
})
