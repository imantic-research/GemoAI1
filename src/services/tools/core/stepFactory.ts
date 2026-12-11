/**
 * Gemo Tools v2 — مصنع خطوات الواجهة (agent_step) للدورة الحالية.
 */

import type { AgentStepPart } from '../types.js'
import type { GemoToolDefinition } from './types.js'

const asText = (value: unknown): string => (typeof value === 'string' ? value : '')

/** تسمية الخطوة في الخط الزمني — تُبنى من معاملات الأداة الفعلية */
export const stepLabel = (tool: string, input: Record<string, unknown>): string => {
  switch (tool) {
    case 'web_search':
    case 'search':
    case 'memory_search':
      return asText(input.query).slice(0, 80)
    case 'web_open':
      return asText(input.url).slice(0, 100)
    case 'read':
      return `${asText(input.source)} · ${asText(input.id).slice(0, 80)}`
    case 'list':
      return `${asText(input.source)} · ${asText(input.id) || asText(input.path) || 'root'}`
    case 'web_download':
      return (asText(input.path).trim() || asText(input.url)).slice(0, 80)
    case 'http_request':
      return `${String(input.method ?? 'GET').toUpperCase()} ${asText(input.url).slice(0, 60)}`
    case 'image_generate':
      return asText(input.prompt).slice(0, 80)
    case 'image_edit':
      return `ops: ${Object.keys((input.ops ?? {}) as Record<string, unknown>).slice(0, 4).join(', ')}`
    case 'image_analyze':
    case 'image_upscale':
      return `×${typeof input.factor === 'number' ? input.factor : 2}`
    case 'image_variation':
      return `seed ${asText(input.seed).slice(0, 20) || 'auto'}`
    case 'image_export':
      return asText(input.path).slice(0, 70) || 'image'
    case 'memory_save':
      return asText(input.content).slice(0, 60)
    case 'compact_context':
      return 'compact trail'
    case 'send_message':
      return `${asText(input.source)} → ${asText(input.to) || asText(input.channel)}`
    case 'upload':
      return `${asText(input.source)} · ${asText(input.name)}`
    case 'create':
      return `${asText(input.source)} · ${asText(input.repo) || asText(input.name)}`
    case 'update':
      return `${asText(input.source)} · ${asText(input.id) || asText(input.path)}`
    case 'delete':
      return `${asText(input.source)} · ${asText(input.id) || asText(input.path)}`
    default:
      return tool
  }
}

export const createAgentStep = (
  tool: GemoToolDefinition['name'] | string,
  input: Record<string, unknown>
): AgentStepPart => ({
  type: 'agent_step',
  id: `agent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  tool,
  input,
  label: stepLabel(tool, input),
  status: 'running',
  startedAt: Date.now(),
})
