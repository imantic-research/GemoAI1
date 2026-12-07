import type {
  ServerToolKind,
  TextCitation,
  WebFetchToolResultBlock,
  WebSearchResult,
  WebSearchToolResultBlock,
} from '../api/types.js'
import type { AssistantMessage, ImagePart, ThinkingPart } from './types.js'
import type { AgentStagePart, AgentStepPart, PlanStepPart, PluginAuthPart, ResearchStepPart } from '../agent/types.js'

/**
 * 由回复的内容块推导界面需要的结构：思考与工具步骤的时间线、带引用角标的正文、可引用的来源列表。
 * 只做纯计算，不改动内容块（内容块要原样回传）。
 */

export type Source = {
  url: string
  title: string
  /** 优先使用服务端站点名，没有时使用域名（去掉 www.） */
  siteName: string
  /** 搜索结果为 RFC 3339，阅读链接为爬虫提取的原始日期 */
  publishedAt: string | null
  /** 明文摘要与站点图标；缺少元数据时为 null */
  snippet: string | null
  siteIcon: string | null
  /** 引用角标与搜索结果列表上的编号，从 1 开始 */
  index: number
}

export type ToolStatus = 'wip' | 'done' | 'failed'

export const isDeepSearchKind = (kind: ServerToolKind) =>
  kind === 'deep_search' || kind === 'deep_image_search'

export const isImageSearchKind = (kind: ServerToolKind) =>
  kind === 'image_search' || kind === 'deep_image_search'

export type SearchStep = {
  type: 'search'
  /** 该步骤首次调用的 ID，空查询的图搜也有稳定标识 */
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

/** 图片生成步骤：一个块一张图，生成中 endedAt 缺省 */
export type ImageStep = { type: 'image'; key: string; block: ImagePart }

/** 工具调用前输出的说明文字 */
export type PreambleStep = { type: 'text'; key: string; markdown: string }

export type Step =
  | SearchStep
  | OpenStep
  | FindStep
  | ReadLinkStep
  | ThinkingStep
  | PreambleStep
  | ImageStep
  | AgentToolViewStep
  | ResearchViewStep
  | PlanViewStep
  | PluginAuthViewStep
  | ExecutionViewStep

/** Agent 工具步骤（浏览器内执行：搜索 / 读链 / 生图 / Python / 写文件） */
export type AgentToolViewStep = { type: 'agent_tool'; key: string; block: AgentStepPart }

/** Deep Research 进度步骤：research_step 块 + 附属于它的联网搜索行（工具执行细节） */
export type ResearchViewStep = {
  type: 'research'
  key: string
  block: ResearchStepPart
  /** 研究期间逐子查询产生的 deep_search 搜索步骤（真实 server_tool_use 块聚合而来） */
  search?: SearchStep
}

/** Plan Mode 计划步骤 */
export type PlanViewStep = { type: 'plan'; key: string; block: PlanStepPart }

/** 插件授权请求步骤（模型调用了未连接服务的工具 → 如实展示「连接 {App}」卡片） */
export type PluginAuthViewStep = { type: 'plugin_auth'; key: string; block: PluginAuthPart }

/**
 * v9.6.2 Agent Execution Timeline（结构修正）：
 * 一段连续的 agent_stage / agent_step 块聚合为一个执行时间线步骤 ——
 * - Agent Stages（06–13）全部处于同一视觉层级（绝不再散落成独立 Strip）；
 * - agent_step（工具卡）只作为所属 tool_execution 阶段的执行细节（tools 字段），
 *   工具不是阶段的父容器，阶段也不是工具的子项；
 * - 兼容历史数据：工具卡若先于其 tool_execution 阶段落块（旧引擎顺序），
 *   优先挂到前一个 tool_execution，没有则挂到随后出现的第一个 tool_execution。
 */
export type ExecutionItem = {
  stage: AgentStagePart
  /** 该 tool_execution 阶段下真实执行的工具调用（执行细节，非阶段） */
  tools: AgentStepPart[]
}

export type ExecutionViewStep = {
  type: 'execution'
  key: string
  items: ExecutionItem[]
}

export type ReplyView = {
  steps: Step[]
  /** 最后一个思考或工具块之后的正文；markdown 里在引用处插入了 [citation:N] */
  answer: { markdown: string; text: string } | null
  /** 正文引用可指向的全部来源，按编号排列 */
  sources: Source[]
  /** 搜索到的网页（去重），用于底部汇总与搜索结果列表 */
  searchResults: Source[]
}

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

/** 来源登记：同一 URL 只编号一次，编号按首次出现的顺序 */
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

/**
 * 文本块拼成一份 markdown：服务端在挂过引用的块之后另起新块，引用位置即块尾。
 * 引用之后的空白（含换行）仍留在被引用的块里，所以 [citation:N] 插在块尾空白之前。
 */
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
  let pendingText: { index: number; text: string; citations?: TextCitation[] }[] = []

  /** 当前打开的执行时间线（连续 agent_stage / agent_step 块的归属容器） */
  let execution: ExecutionViewStep | null = null
  /** 旧引擎顺序（工具卡先于其阶段落块）时暂存、等待第一个 tool_execution 阶段认领的工具卡 */
  let unclaimedTools: AgentStepPart[] = []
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
          steps.push({ type: 'agent_tool', key: block.id, block })
        }
      }
      unclaimedTools = []
    }
    execution = null
  }
  const pushExecutionStage = (block: AgentStagePart) => {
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
  const pushExecutionTool = (block: AgentStepPart) => {
    if (execution) {
      const target = lastExecutionToolStage()
      if (target) {
        target.tools.push(block)
      } else {
        unclaimedTools.push(block)
      }
    } else {
      steps.push({ type: 'agent_tool', key: block.id, block })
    }
  }

  /** research_step 块之后的 deep_search 搜索行作为研究的工具执行细节挂进 research 步骤。
   *  归属按块顺序判定（搜索块紧跟研究块），不依赖实时 phase —— 否则研究完成后
   *  （phase=done）重建视图时子查询行会脱离研究时间线漂到顶层。 */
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

  for (const block of reply.blocks) {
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

  const flushPreamble = () => {
    if (pendingText.length === 0) {
      return
    }
    const { markdown } = joinTextBlocks(pendingText, registry)
    if (markdown.trim()) {
      steps.push({ type: 'text', key: `text-${pendingText[0].index}`, markdown })
    }
    pendingText = []
  }

  reply.blocks.forEach((block, index) => {
    if (block.type === 'thinking' && reply.thinking === false) {
      return
    }
    if (block.type === 'text' && block.isTemplate) {
      return
    }
    if (block.type === 'text' && block.isDelivery) {
      return
    }
    if (
      block.type === 'agent_step' ||
      block.type === 'research_step' ||
      block.type === 'plan_step' ||
      block.type === 'plugin_auth' ||
      block.type === 'agent_stage'
    ) {
      const isTrailingStage =
        block.type === 'agent_stage' &&
        (block.stage === 'verification' || block.stage === 'final_response' || block.stage === 'completion')
      if (!isTrailingStage) {
        flushPreamble()
      }
      mergedThinking = null
      if (block.type === 'agent_stage') {
        pushExecutionStage(block)
        return
      }
      if (block.type === 'agent_step') {
        pushExecutionTool(block)
        return
      }
      if (block.type !== 'plugin_auth') {
        flushExecution()
      }
      steps.push(
        block.type === 'research_step'
          ? { type: 'research', key: block.id, block }
          : block.type === 'plan_step'
            ? { type: 'plan', key: block.id, block }
            : { type: 'plugin_auth', key: block.id, block }
      )
      return
    }
    if (block.type !== 'text' && block.type !== 'thinking' && block.type !== 'image') {
      flushExecution()
    }
    if (block.type === 'image') {
      flushPreamble()
      steps.push({ type: 'image', key: `image-${index}`, block })
      return
    }
    if (block.type !== 'thinking') {
      mergedThinking = null
    }
    if (block.type === 'text') {
      pendingText.push({ index, text: block.text, citations: block.citations })
      return
    }
    if (block.type === 'thinking') {
      if (mergedThinking) {
        mergedThinking.blocks.push(block)
      } else if (block.thinking) {
        flushPreamble()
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
    flushPreamble()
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
      if (status !== 'wip') {
        return
      }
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

  let answer = pendingText.length > 0 ? joinTextBlocks(pendingText, registry) : null
  return {
    steps,
    answer: answer && answer.text ? answer : null,
    sources: registry.list,
    searchResults,
  }
}

