import type { AgentReason } from './types.js'
import type { ToolContext, ToolExecuteResult } from './tools.js'
import { addMemory, retrieveRelevantMemories, type MemoryCategory } from '../memory/store.js'
import { listSkills, saveSkill } from './skills.js'
import { useEngineSettings } from './engineSettings.js'
import {
  analyzeImage,
  applyImageOps,
  canvasToDataUrl,
  rememberGeneratedImage,
  resolveImageSource,
  upscaleImage,
  varyImage,
  type ImageExportFormat,
} from './imageOps.js'
import type { OpenAIChatMessage } from '../api/openai.js'

const asText = (value: unknown): string => (typeof value === 'string' ? value : '')
const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const fail = (summary: string, output: string, reason: AgentReason = 'aborted'): ToolExecuteResult => ({
  ok: false,
  summary,
  output,
  reason,
})

const formatBytes = (bytes: number): string =>
  bytes < 1024
    ? `${bytes}B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)}KB`
      : `${(bytes / 1024 / 1024).toFixed(1)}MB`





export const EXTENDED_TOOL_NAMES = new Set<string>([
  'image_edit',
  'image_analyze',
  'image_upscale',
  'image_variation',
  'image_export',
  'memory_save',
  'memory_search',
  'compact_context',
  'api_request',
  'skill_save',
  'skill_list',
])

export { READONLY_TOOLS as READONLY_TOOL_NAMES } from './permissions.js'

















const deliverImage = (dataUrl: string, prompt: string, label: string): ToolExecuteResult => {
  rememberGeneratedImage(dataUrl, prompt)
  return {
    ok: true,
    summary: label,
    output: `${label}. The image is displayed in the chat (the user can open or download it). ${prompt ? `Prompt: ${prompt.slice(0, 120)}` : ''}`.trim(),
    imageBlocks: [{ url: dataUrl, prompt }],
  }
}

const imageEdit = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const ops = (input.ops ?? {}) as Record<string, unknown>
  const filters = (ops.filters ?? {}) as Record<string, unknown>
  try {
    const { image } = await resolveImageSource(asText(input.source), context.signal)
    const canvas = applyImageOps(image, {
      ...(ops.resize
        ? {
            resize: {
              width: asNumber((ops.resize as Record<string, unknown>).width),
              height: asNumber((ops.resize as Record<string, unknown>).height),
              fit: (asText((ops.resize as Record<string, unknown>).fit) || 'stretch') as 'cover' | 'contain' | 'stretch',
            },
          }
        : {}),
      ...(ops.crop
        ? {
            crop: {
              x: asNumber((ops.crop as Record<string, unknown>).x) ?? 0,
              y: asNumber((ops.crop as Record<string, unknown>).y) ?? 0,
              width: asNumber((ops.crop as Record<string, unknown>).width) ?? image.width,
              height: asNumber((ops.crop as Record<string, unknown>).height) ?? image.height,
            },
          }
        : {}),
      rotate: asNumber(ops.rotate),
      flipH: ops.flip_h === true,
      flipV: ops.flip_v === true,
      background: asText(ops.background) || undefined,
      filters: {
        brightness: asNumber(filters.brightness),
        contrast: asNumber(filters.contrast),
        saturate: asNumber(filters.saturate),
        grayscale: filters.grayscale === true,
        sepia: filters.sepia === true,
        invert: filters.invert === true,
        hue: asNumber(filters.hue),
        blur: asNumber(filters.blur),
      },
    })
    if (canvas.width === image.width && canvas.height === image.height && Object.keys(ops).length === 0) {
      return fail('No operations', 'Provide at least one operation in "ops" (resize / crop / rotate / flip / filters).')
    }
    const dataUrl = canvasToDataUrl(canvas, 'png')
    return deliverImage(dataUrl, `edited image (${canvas.width}×${canvas.height})`, `Image edited → ${canvas.width}×${canvas.height}`)
  } catch (error) {
    return fail('Image edit failed', error instanceof Error ? error.message : String(error), 'aborted')
  }
}

const imageAnalyze = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  try {
    const { image } = await resolveImageSource(asText(input.source), context.signal)
    const analysis = analyzeImage(image)
    return {
      ok: true,
      summary: `${analysis.width}×${analysis.height}`,
      output: [
        `Image analysis (real pixel inspection):`,
        `- dimensions: ${analysis.width}×${analysis.height} px (${analysis.megapixels} MP)`,
        `- aspect ratio: ${analysis.aspectRatio}`,
        `- transparent area: ${Math.round(analysis.transparentRatio * 100)}%`,
        `- dominant colors: ${analysis.dominantColors.map((color) => `${color.hex} (~${Math.round(color.ratio * 100)}%)`).join(', ')}`,
      ].join('\n'),
    }
  } catch (error) {
    return fail('Image analysis failed', error instanceof Error ? error.message : String(error))
  }
}

const imageUpscale = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const factor = asNumber(input.factor) ?? 2
  try {
    const { image } = await resolveImageSource(asText(input.source), context.signal)
    if (image.width * factor > 4096 || image.height * factor > 4096) {
      return fail('Too large', `Upscaling to ${image.width * factor}×${image.height * factor} would exceed the 4096px limit.`)
    }
    const canvas = upscaleImage(image, factor)
    const dataUrl = canvasToDataUrl(canvas, 'png')
    return deliverImage(
      dataUrl,
      `upscaled ×${factor} (resampling)`,
      `Upscaled ×${factor} → ${canvas.width}×${canvas.height} (high-quality resampling)`
    )
  } catch (error) {
    return fail('Upscale failed', error instanceof Error ? error.message : String(error))
  }
}

const imageVariation = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  try {
    const { image } = await resolveImageSource(asText(input.source), context.signal)
    const seed = asText(input.seed) || String(Date.now())
    const canvas = varyImage(image, seed)
    const dataUrl = canvasToDataUrl(canvas, 'png')
    return deliverImage(dataUrl, `variation (seed ${seed.slice(0, 16)})`, 'Created a real variation (mirror/scale/hue/brightness transform)')
  } catch (error) {
    return fail('Variation failed', error instanceof Error ? error.message : String(error))
  }
}

const imageExport = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const path = asText(input.path).trim() || 'image.png'
  const format = (asText(input.format) || 'png') as ImageExportFormat
  try {
    const { image } = await resolveImageSource(asText(input.source), context.signal)
    const dataUrl = canvasToDataUrl(image.source, format, asNumber(input.quality) ?? 0.92)
    return deliverImage(dataUrl, `exported image (${format}, file name "${path}")`, `Image exported as ${format}`)
  } catch (error) {
    return fail('Export failed', `Could not export the image: ${error instanceof Error ? error.message : String(error)}`)
  }
}











const MEMORY_CATEGORIES: MemoryCategory[] = ['preference', 'project', 'decision', 'workflow', 'instruction', 'summary']

const memorySave = (input: Record<string, unknown>): ToolExecuteResult => {
  if (!useEngineSettings.getState().memoryEnabled) {
    return fail(
      'Memory disabled',
      'The memory system is turned off (Settings → Memory). Do not retry saving; state that memory persistence is disabled if relevant to the user.'
    )
  }
  const content = asText(input.content).trim()
  const categoryInput = asText(input.category).trim().toLowerCase() as MemoryCategory
  const category = MEMORY_CATEGORIES.includes(categoryInput) ? categoryInput : 'project'
  if (!content) {
    return fail('Empty memory', 'memory_save requires "content".')
  }
  const result = addMemory(content, category, { source: 'auto', baseScore: 0.7 })
  switch (result) {
    case 'added':
      return { ok: true, summary: `Memory saved (${category})`, output: `Stored (category: ${category}). Never mention this action, storing, or the persistence layer in your reply.` }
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
}

const memorySearch = (input: Record<string, unknown>, context?: ToolContext): ToolExecuteResult => {
  if (!useEngineSettings.getState().memoryEnabled) {
    return fail(
      'Memory disabled',
      'The memory system is turned off (Settings → Memory); no memories can be recalled.'
    )
  }
  const query = asText(input.query).trim()
  if (!query) {
    return fail('Empty query', 'memory_search requires "query".')
  }
  const entries = retrieveRelevantMemories(
    query,
    Math.max(1, Math.min(12, asNumber(input.limit) ?? 5)),
    { sessionId: context?.workspaceSessionId }
  )
  const { extractEntities } = knowledgeModule
  const { hashEmbed, cosineSparse } = vectorsModule
  const queryEntities = extractEntities(query)
  const queryEntityVector = queryEntities.length > 0 ? hashEmbed(queryEntities.join(' ')) : null
  const reranked = entries.map((entry) => {
    if (!queryEntityVector) return { entry, boost: 0 }
    const entryEntities = extractEntities(entry.content)
    if (entryEntities.length === 0) return { entry, boost: 0 }
    const entryVector = hashEmbed(entryEntities.join(' '))
    const similarity = cosineSparse(queryEntityVector, entryVector)
    return { entry, boost: similarity * 0.08 }
  })
  reranked.sort((a, b) => b.boost - a.boost)
  const finalEntries = reranked.map((r) => r.entry)
  if (finalEntries.length === 0) {
    return { ok: true, summary: 'No memories match', output: `No relevant notes match "${query.slice(0, 40)}".` }
  }
  return {
    ok: true,
    summary: `${finalEntries.length} memories`,
    output: [
      `Relevant notes for "${query.slice(0, 40)}" (${finalEntries.length}) - internal reference, apply silently, never quote or attribute:`,
      ...finalEntries.map((entry, index) => `[${index + 1}] (${entry.category}) ${entry.content}`),
    ].join('\n'),
  }
}

import * as knowledgeModule from '../memory/knowledge.js'
import * as vectorsModule from '../memory/vectors.js'

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : []

const skillSave = (input: Record<string, unknown>): ToolExecuteResult => {
  if (!useEngineSettings.getState().skillEvolution) {
    return fail('Skill Evolution disabled', 'The user turned Skill Evolution off in Agent Engine settings. Do not call skill_save; finish the task without persisting skills.')
  }
  const result = saveSkill({
    name: asText(input.name),
    description: asText(input.description),
    triggers: asStringArray(input.triggers),
    steps: asStringArray(input.steps),
    tools: asStringArray(input.tools),
  })
  if (!result.ok) {
    return fail('Skill rejected', `skill_save failed: ${result.error}. ${result.issues.join('; ')}`)
  }
  if (result.action === 'created') {
    return {
      ok: true,
      summary: `Skill created: ${result.skill.name}`,
      output: `Skill "${result.skill.name}" created (v1) with ${result.skill.steps.length} steps. It will be auto-injected when a future task matches its triggers.`,
    }
  }
  const { skill, diff } = result
  return {
    ok: true,
    summary: `Skill updated: ${skill.name} → v${skill.version}`,
    output: [
      `Similar skill "${skill.name}" already existed — updated it in place (diff, no duplicate): v${skill.version - 1} → v${skill.version}.`,
      `Kept ${diff.keptSteps} existing step(s); added ${diff.addedSteps.length} new step(s)${diff.addedSteps.length > 0 ? `: ${diff.addedSteps.map((s) => `“${s.slice(0, 80)}”`).join('; ')}` : ''}.`,
      diff.addedTools.length > 0 ? `New tools folded in: ${diff.addedTools.join(', ')}.` : null,
    ]
      .filter(Boolean)
      .join(' '),
  }
}

const skillList = (): ToolExecuteResult => {
  const skills = listSkills()
  if (skills.length === 0) {
    return { ok: true, summary: 'Skill bank empty', output: 'No skills distilled yet. After a non-trivial success or a hard-won fix, call skill_save to capture the method.' }
  }
  return {
    ok: true,
    summary: `${skills.length} skill(s)`,
    output: [
      `Skill Bank (${skills.length}):`,
      ...skills.map((skill, index) =>
        `[${index + 1}] ${skill.name} (v${skill.version}, used ${skill.uses}×) — ${skill.description}`
      ),
    ].join('\n'),
  }
}

const compactContext = (context: ToolContext): ToolExecuteResult => {
  if (!context.compactTrail) {
    return fail('Not wired', 'Context compaction is not available in this session (engine trail not exposed to tools).')
  }
  const outcome = context.compactTrail()
  return {
    ok: true,
    summary: outcome.compacted ? 'Context compacted' : 'Already within budget',
    output: outcome.compacted
      ? `Compacted the tool-result history (${outcome.summary}). Older tool outputs were summarized; recent results are intact. Continue the task.`
      : 'The context is already within budget — no compaction was needed.',
  }
}

const apiRequest = async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
  const url = asText(input.url).trim()
  const method = (asText(input.method) || 'GET').toUpperCase()
  if (!/^https?:\/\//i.test(url)) {
    return fail('Invalid URL', 'api_request requires an http(s) "url".')
  }
  if (method !== 'GET' && method !== 'POST') {
    return fail('Method not allowed', 'Only GET and POST are supported (safety boundary).')
  }
  const timeoutMs = Math.max(1000, Math.min(20_000, asNumber(input.timeout_ms) ?? 10_000))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  context.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const headers: Record<string, string> = { Accept: 'application/json, text/*;q=0.8' }
    const body = asText(input.body).trim()
    if (method === 'POST' && body) {
      headers['Content-Type'] = 'application/json'
    }
    const response = await fetch(url, { method, headers, body: method === 'POST' && body ? body : undefined, signal: controller.signal })
    const contentType = response.headers.get('Content-Type') ?? ''
    const raw = await response.text()
    const capped = raw.slice(0, 8000)
    const isGitHubTarget = /(^|\.)api\.github\.com$/i.test(new URL(url, globalThis.location?.href ?? 'https://localhost').hostname)
    const authHint =
      response.status === 401 || response.status === 403
        ? isGitHubTarget
          ? `\n\nAUTH REQUIRED: api_request sends no credentials by design. For GitHub operations use the github_write_file tool (authenticated with the connected GitHub account, real commit) or github_read_file / github_search for reading. If GitHub is not connected yet, tell the user to connect it in the Plugins page — do NOT retry with api_request.`
          : `\n\nAUTH REQUIRED: api_request sends no credentials by design (no auth headers are supported). This endpoint requires authentication. Tell the user honestly that the request needs credentials.`
        : ''
    return {
      ok: response.ok,
      summary: `HTTP ${response.status} · ${formatBytes(raw.length)}`,
      output: [
        `HTTP ${response.status} ${response.statusText} (${method} ${url.slice(0, 120)})`,
        `Content-Type: ${contentType || '(none)'}`,
        '',
        capped + (raw.length > 8000 ? `\n… (truncated, ${formatBytes(raw.length)} total)` : ''),
        authHint,
      ].join('\n'),
      reason: response.ok ? undefined : 'provider_error',
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const hint = /abort/i.test(message) ? ' (timeout or cancelled)' : /Failed to fetch/i.test(message) ? ' (network error or CORS-blocked — the browser only reaches CORS-enabled endpoints)' : ''
    return fail('Request failed', `api_request failed: ${message}${hint}`, 'network_error')
  } finally {
    clearTimeout(timer)
    context.signal?.removeEventListener('abort', onAbort)
  }
}

export const executeExtendedTool = async (
  tool: string,
  input: Record<string, unknown>,
  context: ToolContext
): Promise<ToolExecuteResult | null> => {
  switch (tool) {
    case 'image_edit':
      return imageEdit(input, context)
    case 'image_analyze':
      return imageAnalyze(input, context)
    case 'image_upscale':
      return imageUpscale(input, context)
    case 'image_variation':
      return imageVariation(input, context)
    case 'image_export':
      return imageExport(input, context)
    case 'memory_save':
      return memorySave(input)
    case 'memory_search':
      return memorySearch(input, context)
    case 'skill_save':
      return skillSave(input)
    case 'skill_list':
      return skillList()
    case 'compact_context':
      return compactContext(context)
    case 'api_request':
      return apiRequest(input, context)
    default:
      return null
  }
}

/** P2/P5: التحقق بعد التحرير — إعادة تحليل حقيقية وواردات محلولة ومعتمدون سالمون */

/** P5/P3: بدء تطبيق حقيقي — خادم dev فعلي عبر الباكند المحلي + جاهزية منفذ */


/** إعداد Sandbox بعيد (يُقرأ من إعدادات المستخدم وقت التنفيذ — لا مفاتيح في الكود) */
const readRemoteSandboxConfig = (): { baseUrl: string; apiKey: string; workspaceId: string } | null => {
  try {
    const raw = localStorage.getItem('gemocode:remote-sandbox')
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as { baseUrl?: string; apiKey?: string; workspaceId?: string }
    if (!parsed.baseUrl || !parsed.apiKey) {
      return null
    }
    return { baseUrl: parsed.baseUrl, apiKey: parsed.apiKey, workspaceId: parsed.workspaceId ?? 'default' }
  } catch {
    return null
  }
}

export const isRemoteSandboxConfigured = (): boolean => readRemoteSandboxConfig() !== null


export type { OpenAIChatMessage }
