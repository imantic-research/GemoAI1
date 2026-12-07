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
      // 同一网页可能先被打开，或先返回不完整元数据；后续结果补齐，不覆盖已有正文信息。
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
  // v1.0.1 交付可见化：write_file / edit_file / web_download / 子智能体交付的文件不再被藏进
  // 面板 —— 引擎把真实落盘内容（isDelivery 块）按原顺序拼进正文，聊天里出现带文件名的
  // 代码块（与普通对话的代码块同一渲染管线）。面板（下载/ZIP）保留，双入口并存。

  // ---------- v9.6.2 Execution Timeline 聚合器 ----------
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
    // 未被任何 tool_execution 认领的工具卡：挂在时间线末尾（保序，不丢真实步骤）
    if (execution && unclaimedTools.length > 0) {
      const target = lastExecutionToolStage() ?? execution.items.at(-1)
      if (target) {
        target.tools.push(...unclaimedTools)
      } else {
        // 没有任何阶段的纯工具序列（旧数据防御）：退回平铺工具步骤，保持旧渲染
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
    // 旧顺序的工具卡挂到随后出现的第一个 tool_execution 阶段下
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
      // 无阶段上下文的独立工具调用（旧版本数据）：保持原平铺渲染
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

  // 来源编号按搜索结果、打开的网页在回复中出现的顺序，与正文引用无关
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
    // v1.18.3 (عرض صادق): الرسالة أُرسلت مع Thinking OFF (thinking === false صراحةً)
    // — بلوكات التفكير (من بيانات قديمة خُزنت قبل هذه النسخة، أو مزوّد أعادها رغم
    // الإطفاء) لا تُشتق منها خطوات عرض أصلًا: لا صف «Thinking»، لا مدة، لا محتوى.
    // undefined (بيانات أقدم من حقل thinking) تُعرض كما كانت — توافق خلفي كامل،
    // والبيانات نفسها لا تُحذف من سجل الرسالة.
    if (block.type === 'thinking' && reply.thinking === false) {
      return
    }
    // 模板统一由 describeReply 展示，不能混入模型正文或工具步骤前的说明文字。
    if (block.type === 'text' && block.isTemplate) {
      return
    }
    // 文件交付块（write_file / web_download 产物）：收进 deliveries，随正文一起渲染成
    // 带文件名的代码块（不进步骤时间线 —— 时间线里工具卡 + diff 摘要已足够）。
    if (block.type === 'text' && block.isDelivery) {
      // v1.1.0：死数组 deliveries 已删（收集后从未被读取 —— 每次流式 tick 白拷全部交付内容）
      return
    }
    if (
      block.type === 'agent_step' ||
      block.type === 'research_step' ||
      block.type === 'plan_step' ||
      block.type === 'plugin_auth' ||
      block.type === 'agent_stage'
    ) {
      // v9.6.3：收尾阶段（verification / final_response）到达时，此前的正文是「最终回答」——
      // 不作 preamble 落步，保持 pending，让完整时间线（含 Final Response 阶段）先渲染、
      // 正文随后作为 answer 出现 —— Final Response 在前，模型最终文本在后。
      // v1.0.6 根治（实测发现）：completion 阶段在最终文本之后落块，同样属于收尾 ——
      // 不加入此列会把整段最终回答冲成 Work steps 里的灰底步骤（用户反馈
      // 「回复内容与思考/状态混在同一块、没有视觉分界」的根源）。收尾三阶段一律不冲正文。
      const isTrailingStage =
        block.type === 'agent_stage' &&
        (block.stage === 'verification' || block.stage === 'final_response' || block.stage === 'completion')
      if (!isTrailingStage) {
        flushPreamble()
      }
      mergedThinking = null
      if (block.type === 'agent_stage') {
        // v9.6.2：阶段块进入统一的 Execution Timeline（同一视觉层级）
        pushExecutionStage(block)
        return
      }
      if (block.type === 'agent_step') {
        // 工具卡只作为 tool_execution 阶段的执行细节（或旧数据的平铺步骤）
        pushExecutionTool(block)
        return
      }
      // v1.1.1 单一持久执行面板：plugin_auth（连接 {App} 授权卡）不再切断时间线 ——
      // 它作为独立步骤渲染在时间线之后；只有 research / plan（各自独立的时间线体系）
      // 才结束当前执行时间线。旧实现把三者一视同仁地 flush，插件授权请求会把
      // 同一次智能体执行拆成多块 ExecutionTimeline（重复 Round 条目的来源之一）。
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
    // v9.6.3：正文与思考块不再切断执行时间线 —— 模型流式正文到达时时间线保持打开，
    // 其后的阶段（verification / final_response）进入同一条时间线而不是另起一条。
    // v1.1.1 单一持久执行面板：图片结果块同样不再切断时间线 —— 旧实现里
    // image_generate 的真实图片块会把同一次智能体执行拆成多条独立
    // ExecutionTimeline（各自重新出现 Round 分组，用户看到“重复的 Round
    // 条目 / 多块执行视图”）。现在整次执行保持同一条时间线，图片作为独立
    // 步骤渲染在其后，绝不重复轮号。真正结束时间线的是其它块类型
    // （研究 / 计划 / 搜索工具 —— 各自是独立时间线体系；plugin_auth 已在上
    // 方分支内不 flush）。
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
      // 相邻思考块沿用同一个圆点和 Markdown；原始块与签名不变。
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
    // 只有签名、没有明文 URL 的网页仍用于请求，但没有可展示的链接。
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
      // 普通搜索按种类聚合到首次出现的位置；边想边搜只合并相邻、同种类的调用。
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
        // v9.6.2：研究进行中的 deep_search 搜索行挂进 research 步骤（工具执行细节），
        // 不再平铺到顶层 —— Deep Research 不成为阶段容器，搜索工具也不再与阶段同级。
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
      // 阅读链接仅展示进行态；成功、失败或中止后隐藏，原始结果仍保留用于后续请求。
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

  // 循环结束后仍未被阶段认领的工具卡（流式中途、防御路径）→ 收尾归属
  flushExecution()

  // v1.0.3：交付文件不再整段拼进聊天正文（用户实测反馈：Agent 模式聊天里贴代码墙）。
  // 文件的真实内容通过两处可见：交付卡（ProjectFiles，点击眼睛看代码 / 下载 / 实时预览）
  // 与会话级 Files 面板（fileTracker 实时追踪）。正文只保留模型自己的说明文字。
  let answer = pendingText.length > 0 ? joinTextBlocks(pendingText, registry) : null
  return {
    steps,
    answer: answer && answer.text ? answer : null,
    sources: registry.list,
    searchResults,
  }
}

