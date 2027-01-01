import type {
  ServerToolKind,
  TextCitation,
  WebFetchToolResultBlock,
  WebSearchResult,
  WebSearchToolResultBlock,
} from '../api/types.js'
import type { AssistantMessage, ImagePart, ThinkingPart } from './types.js'
import type { ProcessStagePart, ToolStepPart, ResearchProgressPart } from '../tools/types.js'
import { proseAskOf } from './interactive.js'

export type Source = {
  url: string
  title: string
  siteName: string
  publishedAt: string | null
  snippet: string | null
  siteIcon: string | null
  index: number
}

export type ToolStatus = 'wip' | 'done' | 'failed'

export const isDeepSearchKind = (kind: ServerToolKind) =>
  kind === 'deep_search' || kind === 'deep_image_search'

export const isImageSearchKind = (kind: ServerToolKind) =>
  kind === 'image_search' || kind === 'deep_image_search'

export type SearchStep = {
  type: 'search'
  key: string
  kind: ServerToolKind
  queries: string[]
  results: Source[]
  status: ToolStatus
}

export type PageItem = {
  id: string
  url: string
  title: string
  status: ToolStatus
}

export type OpenStep = { type: 'open'; key: string; pages: PageItem[] }

export type FindStep = {
  type: 'find'
  key: string
  patterns: { id: string; pattern: string; status: ToolStatus }[]
}

export type ReadLinkStep = { type: 'read_link'; key: string; links: PageItem[] }

export type ThinkingStep = { type: 'thinking'; key: string; blocks: ThinkingPart[] }

export type ImageStep = { type: 'image'; key: string; block: ImagePart }

export type Step =
  | SearchStep
  | OpenStep
  | FindStep
  | ReadLinkStep
  | ThinkingStep
  | ImageStep
  | ToolViewStep
  | ResearchViewStep
  | ExecutionViewStep

export type ToolViewStep = { type: 'tool'; key: string; block: ToolStepPart }

export type ResearchViewStep = {
  type: 'research'
  key: string
  block: ResearchProgressPart
  search?: SearchStep
}

export type ExecutionItem = {
  stage: ProcessStagePart
  tools: ToolStepPart[]
}

export type ExecutionViewStep = {
  type: 'execution'
  key: string
  items: ExecutionItem[]
}

export type ReplyView = {
  steps: Step[]
  answer: { markdown: string; text: string } | null
  sources: Source[]
  searchResults: Source[]
}

/**
 * v0.8.0 — أسماء موحّدة لمخرجات التنفيذ في طبقة العرض: `output` و`errorOutput`.
 * المحرك يسمّيها stdout/stderr، والواجهة كانت تسمّيها detail/errorText —
 * دالة واحدة تحوّل بين الاسمين في مكان واحد، فيقرأ العرض اسماً واحداً فقط.
 */
export type ExecutionOutputs = { output: string; errorOutput: string }

export const executionOutputs = (detail?: string, errorText?: string): ExecutionOutputs => ({
  output: detail ?? '',
  errorOutput: errorText ?? '',
})

export const getSiteName = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const getStatus = (
  result: WebSearchToolResultBlock | WebFetchToolResultBlock | undefined,
  streaming: boolean
): ToolStatus => {
  if (!result) {
    return streaming ? 'wip' : 'failed'
  }
  if (result.type === 'web_search_tool_result') {
    return result.content.some((item) => item.type === 'web_search_tool_result_error')
      ? 'failed'
      : 'done'
  }
  return result.content.type === 'web_fetch_result' ? 'done' : 'failed'
}

const mergeStatus = (statuses: ToolStatus[]): ToolStatus =>
  statuses.includes('wip') ? 'wip' : statuses.every((s) => s === 'failed') ? 'failed' : 'done'

class SourceRegistry {
  readonly list: Source[] = []
  private byUrl = new Map<string, Source>()

  add(
    url: string,
    title: string | null,
    publishedAt: string | null,
    metadata?: Pick<WebSearchResult, 'snippet' | 'site_icon' | 'site_name'>
  ): Source {
    const siteName = metadata?.site_name?.trim() || getSiteName(url)
    const snippet = metadata?.snippet?.trim() || null
    const siteIcon = metadata?.site_icon?.trim() || null
    const existing = this.byUrl.get(url)
    if (existing) {
      if (existing.title === url && title) {
        existing.title = title
      }
      if (existing.siteName === getSiteName(url)) {
        existing.siteName = siteName
      }
      existing.publishedAt ||= publishedAt
      existing.snippet ||= snippet
      existing.siteIcon ||= siteIcon
      return existing
    }
    const source: Source = {
      url,
      title: title || url,
      siteName,
      publishedAt,
      snippet,
      siteIcon,
      index: this.list.length + 1,
    }
    this.list.push(source)
    this.byUrl.set(url, source)
    return source
  }
}

const joinTextBlocks = (
  blocks: { text: string; citations?: TextCitation[] }[],
  registry: SourceRegistry
) => {
  let markdown = ''
  let text = ''
  for (const block of blocks) {
    text += block.text
    const indexes = new Set<number>()
    for (const citation of block.citations ?? []) {
      indexes.add(registry.add(citation.url, citation.title, null).index)
    }
    const body = indexes.size > 0 ? block.text.trimEnd() : block.text
    markdown += body
    for (const index of indexes) {
      markdown += `[citation:${index}]`
    }
    markdown += block.text.slice(body.length)
  }
  return { markdown, text }
}

/** Fast answer-markdown extraction (no timeline/source registry work) for callers
 *  that only need to scan for interactive cards (e.g. SessionView per flush). */
export const answerMarkdownOf = (reply: AssistantMessage): string =>
  reply.blocks
    .map((block) =>
      block.type === 'text' && !block.isTemplate && !block.isDelivery ? block.text : ''
    )
    .join('')

export const buildReplyView = (reply: AssistantMessage, streaming: boolean): ReplyView => {
  const results = new Map<string, WebSearchToolResultBlock | WebFetchToolResultBlock>()
  for (const block of reply.blocks) {
    if (block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result') {
      results.set(block.tool_use_id, block)
    }
  }

  const registry = new SourceRegistry()
  const searchResults: Source[] = []
  const steps: Step[] = []
  const mergedSearch = new Map<ServerToolKind, SearchStep>()
  let mergedThinking: ThinkingStep | null = null
  // Thinking UI belongs to turns where Thinking was enabled at send time.
  const thinkingOn = reply.requestSnapshot?.thinking ?? reply.thinking ?? false

  // C1 — كل نص المساعد (قبل الأدوات وبينها وبعدها) يتجمع في إجابة واحدة
  // متصلة بترتيبه الزمني؛ الـ Timeline للأدوات/المراحل/الصور فقط.
  const answerText: { index: number; text: string; citations?: TextCitation[] }[] = []

  let execution: ExecutionViewStep | null = null
  let unclaimedTools: ToolStepPart[] = []
  const lastExecutionToolStage = (): ExecutionItem | undefined => {
    if (!execution) {
      return undefined
    }
    for (let index = execution.items.length - 1; index >= 0; index -= 1) {
      if (execution.items[index].stage.stage === 'tool_execution') {
        return execution.items[index]
      }
    }
    return undefined
  }
  const flushExecution = () => {
    if (execution && unclaimedTools.length > 0) {
      const target = lastExecutionToolStage() ?? execution.items.at(-1)
      if (target) {
        target.tools.push(...unclaimedTools)
      } else {
        for (const block of unclaimedTools) {
          steps.push({ type: 'tool', key: block.id, block })
        }
      }
      unclaimedTools = []
    }
    execution = null
  }
  const pushExecutionStage = (block: ProcessStagePart) => {
    if (!execution) {
      execution = { type: 'execution', key: `exec-${block.id}`, items: [] }
      steps.push(execution)
    }
    execution.items.push({ stage: block, tools: [] })
    if (block.stage === 'tool_execution' && unclaimedTools.length > 0) {
      execution.items.at(-1)!.tools.push(...unclaimedTools)
      unclaimedTools = []
    }
  }
  const pushExecutionTool = (block: ToolStepPart) => {
    if (execution) {
      const target = lastExecutionToolStage()
      if (target) {
        target.tools.push(block)
      } else {
        unclaimedTools.push(block)
      }
    } else {
      steps.push({ type: 'tool', key: block.id, block })
    }
  }

  const activeResearchStep = (): ResearchViewStep | undefined => {
    const last = steps.at(-1)
    return last?.type === 'research' ? last : undefined
  }
  const mergeIntoResearchSearch = (step: SearchStep) => {
    const research = activeResearchStep()
    if (!research) {
      return false
    }
    if (!research.search) {
      research.search = step
    } else {
      research.search.queries.push(...step.queries)
      research.search.results.push(...step.results.filter((source) => !research.search!.results.includes(source)))
      research.search.status = mergeStatus([research.search.status, step.status])
    }
    return true
  }

  /* v2.14 — unified citation numbering: ONE chronological pass in block
   * order (first-seen url keeps its index). Tool sources and server-search
   * sources share the same registry — and because the registry now numbers
   * sources in exactly the order the turn recorded them, every [citation:N]
   * pack number (quick search, deep-research source pack, web tools) resolves
   * to the same N the Citations UI renders. The old two-pass order
   * (all tool sources first, then server results) broke that correspondence
   * in mixed turns and is retired. */
  for (const block of reply.blocks) {
    if (block.type === 'tool_step' && block.result?.sources) {
      for (const source of block.result.sources) {
        const added = registry.add(source.url, source.title, null, {
          snippet: source.snippet,
          site_name: source.siteName,
          site_icon: null,
        })
        if (!searchResults.includes(added)) {
          searchResults.push(added)
        }
      }
      continue
    }
    if (block.type !== 'server_tool_use') {
      continue
    }
    const result = results.get(block.id)
    if (result?.type === 'web_search_tool_result') {
      for (const item of result.content) {
        if (item.type === 'web_search_result') {
          const source = registry.add(item.url, item.title, item.page_age, item)
          if (!searchResults.includes(source)) {
            searchResults.push(source)
          }
        }
      }
    } else if (
      result?.type === 'web_fetch_tool_result' &&
      result.content.type === 'web_fetch_result' &&
      block.kind === 'deep_search'
    ) {
      registry.add(result.content.url, result.content.content.title, result.content.published_at)
    }
  }

  reply.blocks.forEach((block, index) => {
    // Thinking rows are gated on the turn's thinking switch (`thinkingOn` below)
    // so residual reasoning emitted when the user turned Thinking off stays hidden.
    if (block.type === 'text' && block.isTemplate) {
      return
    }
    if (block.type === 'text' && block.isDelivery) {
      return
    }
    if (
      block.type === 'tool_step' ||
      block.type === 'research_progress' ||
      block.type === 'process_stage'
    ) {
      if (block.type === 'process_stage') {
        pushExecutionStage(block)
        return
      }
      if (block.type === 'tool_step') {
        pushExecutionTool(block)
        return
      }
      flushExecution()
      steps.push({ type: 'research', key: block.id, block })
      return
    }
    if (block.type !== 'text' && block.type !== 'thinking' && block.type !== 'image') {
      flushExecution()
    }
    if (block.type === 'image') {
      steps.push({ type: 'image', key: `image-${index}`, block })
      return
    }
    if (block.type === 'text') {
      // C1 — النص لا يُنقل إلى الـ Timeline أبدًا: مكانه مساحة الإجابة.
      answerText.push({ index, text: block.text, citations: block.citations })
      return
    }
    if (block.type === 'thinking') {
      if (!thinkingOn) {
        return
      }
      // One Thinking row per reply: reasoning that surrounds tool rounds stays
      // in the same row instead of repeating as a second "Thought for …" row.
      if (mergedThinking) {
        mergedThinking.blocks.push(block)
      } else if (block.thinking || (streaming && block.startedAt !== undefined && block.endedAt === undefined)) {
        mergedThinking = { type: 'thinking', key: `thinking-${index}`, blocks: [block] }
        steps.push(mergedThinking)
      }
      return
    }
    if (block.type !== 'server_tool_use') {
      return
    }
    const result = results.get(block.id)
    if (
      block.input.action === 'read_link' &&
      !block.input.url &&
      !(
        result?.type === 'web_fetch_tool_result' &&
        result.content.type === 'web_fetch_result' &&
        result.content.url
      )
    ) {
      return
    }
    const { kind, input } = block
    const status = getStatus(result, streaming)
    const last = steps.at(-1)

    if (input.action === 'search') {
      const { queries } = input
      const found =
        result?.type === 'web_search_tool_result'
          ? result.content.flatMap((item) =>
              item.type === 'web_search_result'
                ? [registry.add(item.url, item.title, item.page_age, item)]
                : []
            )
          : []
      const target = isDeepSearchKind(kind)
        ? last?.type === 'search' && last.kind === kind
          ? last
          : null
        : mergedSearch.get(kind)
      if (target) {
        target.queries.push(...queries)
        target.results.push(...found.filter((source) => !target.results.includes(source)))
        target.status = mergeStatus([target.status, status])
      } else {
        const step: SearchStep = {
          type: 'search',
          key: block.id,
          kind,
          queries: [...queries],
          results: found,
          status,
        }
        if (isDeepSearchKind(kind) && mergeIntoResearchSearch(step)) {
          return
        }
        steps.push(step)
        if (!isDeepSearchKind(kind)) {
          mergedSearch.set(kind, step)
        }
      }
      return
    }

    const fetched = result?.type === 'web_fetch_tool_result' ? result.content : null
    const page: PageItem = {
      id: block.id,
      url: input.url || (fetched?.type === 'web_fetch_result' ? fetched.url : ''),
      title: (fetched?.type === 'web_fetch_result' ? fetched.content.title : null) || input.url,
      status,
    }
    if (input.action === 'read_link') {
      if (last?.type === 'read_link') {
        last.links.push(page)
      } else {
        steps.push({ type: 'read_link', key: `read-${page.id}`, links: [page] })
      }
    } else if (input.action === 'open_page') {
      if (last?.type === 'open') {
        last.pages.push(page)
      } else {
        steps.push({ type: 'open', key: `open-${page.id}`, pages: [page] })
      }
    } else {
      const item = { id: block.id, pattern: input.pattern, status }
      if (last?.type === 'find') {
        last.patterns.push(item)
      } else {
        steps.push({ type: 'find', key: `find-${item.id}`, patterns: [item] })
      }
    }
  })

  flushExecution()

  /* v3.10 — شبكة أمان الأسئلة النصية: إذا انتهى الرد (لا بثّ) بأسئلة
     استيضاح نصية بلا سياج gemo-interactive، تُرفع من نص العرض إلى بطاقة
     الحوض (نفس عقد السياج). النص المخزَّن لا يتغير — النموذج يرى أسئلته. */
  if (!streaming && answerText.length > 0) {
    const joined = answerText.map((part) => part.text).join('')
    const prose = proseAskOf(joined)
    if (prose) {
      const tail = joined.slice(prose.range[0])
      const last = answerText[answerText.length - 1]
      if (last && last.text.endsWith(tail)) {
        last.text = last.text.slice(0, last.text.length - tail.length).replace(/\s+$/, '')
      }
    }
  }

  // C1 — الإجابة المتصلة: كل نص المساعد (قبل الأدوات وبعدها) بترتيبه الأصلي.
  const answer = answerText.length > 0 ? joinTextBlocks(answerText, registry) : null
  return {
    steps,
    answer: answer && answer.text ? answer : null,
    sources: registry.list,
    searchResults,
  }
}

