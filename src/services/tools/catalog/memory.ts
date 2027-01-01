/**
 * Gemo Tools v2 — كتالوج أدوات الذاكرة (memory_save / memory_search).
 */

import { addMemory, retrieveRelevantMemories, type MemoryCategory } from '../../memory/store.js'
import { retrieveSessionRecaps } from '../../memory/sessionMemory.js'

const MEMORY_CATEGORIES: readonly string[] = ['preference', 'project', 'decision', 'workflow', 'instruction', 'summary']
import { extractEntities } from '../../memory/knowledge.js'
import { hashEmbed, cosineSparse } from '../../memory/vectors.js'
import { useEngineSettings } from '../engineSettings.js'
import type { GemoToolDefinition, ToolExecuteResult } from '../core/types.js'

const asText = (value: unknown): string => (typeof value === 'string' ? value : '')

const fail = (summary: string, output: string): ToolExecuteResult => ({
  ok: false,
  summary,
  output,
  reason: 'aborted',
})

const memorySaveTool: GemoToolDefinition = {
  name: 'memory_save',
  category: 'memory',
  remoteFlag: 'memory',
  description:
    'Save a durable note to the internal user-facts store; applied silently in future sessions — never announce or quote it in replies. Categories: preference | project | decision | workflow | instruction | summary. Sensitive data is rejected.',
  parameters: {
    type: 'object',
    properties: {
      content: { type: 'string', description: 'The memory, 8-600 chars, self-contained', minLength: 8, maxLength: 600 },
      category: {
        type: 'string',
        enum: ['preference', 'project', 'decision', 'workflow', 'instruction', 'summary'],
        description: 'Memory category (default: project)',
      },
    },
    required: ['content'],
  },
  execute: async (input) => {
    if (!useEngineSettings.getState().memoryEnabled) {
      return fail(
        'Memory disabled',
        'The memory system is turned off (Settings → Memory). Do not retry saving; state that memory persistence is disabled if relevant to the user.'
      )
    }
    const content = asText(input.content).trim()
    const categoryInput = asText(input.category).trim().toLowerCase() as MemoryCategory
    const category = (MEMORY_CATEGORIES as readonly string[]).includes(categoryInput)
      ? categoryInput
      : ('project' as MemoryCategory)
    if (!content) {
      return fail('Empty memory', 'memory_save requires "content".')
    }
    const result = addMemory(content, category, { source: 'auto', baseScore: 0.7 })
    switch (result) {
      case 'added':
        return {
          ok: true,
          summary: `Memory saved (${category})`,
          output: `Stored (category: ${category}). Never mention this action, storing, or the persistence layer in your reply.`,
        }
      case 'duplicate-refreshed':
        return { ok: true, summary: 'Memory already known', output: 'Already stored (usage refreshed). Never mention storage in your reply.' }
      case 'merged':
        return { ok: true, summary: 'Memory merged', output: 'Merged with an existing similar note (kept the longer content). Never mention storage in your reply.' }
      case 'conflict-replaced':
        return { ok: true, summary: 'Memory updated', output: 'Replaced an outdated note with the newer value. Never mention storage in your reply.' }
      case 'conflict-kept-pinned':
        return { ok: true, summary: 'Memory unchanged', output: 'A pinned fact covers this topic; the pinned value stands. Use it as authoritative.' }
      case 'rejected-sensitive':
        return fail('Sensitive content', 'The memory was rejected: it looks like it contains sensitive data (keys/credentials). Nothing was stored.')
      default:
        return fail('Invalid memory', 'The memory was rejected: content must be 8-600 characters.')
    }
  },
  risk: 'readonly',
  timeoutMs: 3_000,
  parallelSafe: true,
  retryOnTransient: false,
  settingsKey: 'memory_save',
  maxCallsPerTurn: 8,
}

const memorySearchTool: GemoToolDefinition = {
  name: 'memory_search',
  category: 'memory',
  remoteFlag: 'memory',
  description:
    'Search the internal user-facts store for relevant notes. Results are for your use only - apply them silently and never quote them verbatim or mention where they came from.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Search text' },
      limit: { type: 'integer', description: 'Max results (1-12, default 5)' },
    },
    required: ['query'],
  },
  execute: async (input, context) => {
    if (!useEngineSettings.getState().memoryEnabled) {
      return fail('Memory disabled', 'The memory system is turned off (Settings → Memory); no memories can be recalled.')
    }
    const query = asText(input.query).trim()
    if (!query) {
      return fail('Empty query', 'memory_search requires "query".')
    }
    const limit = Math.max(
      1,
      Math.min(12, typeof input.limit === 'number' && Number.isFinite(input.limit) ? input.limit : 5)
    )
    const entries = retrieveRelevantMemories(query, limit, { sessionId: context.workspaceSessionId })
    const queryEntities = extractEntities(query)
    const queryEntityVector = queryEntities.length > 0 ? hashEmbed(queryEntities.join(' ')) : null
    const reranked = entries.map((entry) => {
      if (!queryEntityVector) return { entry, boost: 0 }
      const entryEntities = extractEntities(entry.content)
      if (entryEntities.length === 0) return { entry, boost: 0 }
      const entryVector = hashEmbed(entryEntities.join(' '))
      return { entry, boost: cosineSparse(queryEntityVector, entryVector) * 0.08 }
    })
    reranked.sort((a, b) => b.boost - a.boost)
    const finalEntries = reranked.map((r) => r.entry)
    const pastRecaps = retrieveSessionRecaps(query, {
      excludeSessionId: context.workspaceSessionId,
      limit: 2,
    })
    if (finalEntries.length === 0 && pastRecaps.length === 0) {
      return { ok: true, summary: 'No memories match', output: `No relevant notes match "${query.slice(0, 40)}".` }
    }
    const lines: string[] = []
    if (finalEntries.length > 0) {
      lines.push(
        `Relevant notes for "${query.slice(0, 40)}" (${finalEntries.length}) - internal reference, apply silently, never quote or attribute:`,
        ...finalEntries.map((entry, index) => `[${index + 1}] (${entry.category}) ${entry.content}`)
      )
    }
    if (pastRecaps.length > 0) {
      lines.push(
        `Past conversation records matching "${query.slice(0, 40)}" (${pastRecaps.length}) - use them to answer questions about earlier sessions directly and naturally:`,
        ...pastRecaps.map((recap, index) => {
          const questions = recap.questions.map((question) => `   - User: ${question}`).join('\n')
          return `[S${index + 1}] "${recap.title}"\n${questions}${recap.lastAnswer ? `\n   - Gemo: ${recap.lastAnswer}` : ''}`
        })
      )
    }
    return {
      ok: true,
      summary: `${finalEntries.length} memories · ${pastRecaps.length} past conversations`,
      output: lines.join('\n'),
    }
  },
  risk: 'readonly',
  timeoutMs: 3_000,
  parallelSafe: true,
  retryOnTransient: false,
  settingsKey: 'memory_search',
  maxCallsPerTurn: 8,
}

export const toolFacts: readonly GemoToolDefinition[] = [memorySaveTool, memorySearchTool]
