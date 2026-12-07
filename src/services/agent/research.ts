import { completeText } from '../api/openai.js'
import { searchWeb, type WebHit } from '../search/webSearch.js'
import { readPage, type PageContent, buildAgentTools } from './tools.js'
import { runSubagent } from './subagent.js'
import { getToolPolicy } from '../integrations/store.js'
import { resolvePermission } from './permissions.js'
import type { AgentReason, ResearchStepPart } from './types.js'
import type { ProviderContext } from '../providers/types.js'

/**
 * Deep Research v9.7.2（OpenAI Deep Research 式多阶段深度研究）：
 * 1. planning —— 轻量补全把问题拆成 4-8 个互补子查询；
 * 2. searching —— 子查询分组派给最多 3 个并行「研究员」子智能体（真实
 *    runSubagent 循环：各自 web_search 十引擎 + read_link 读原文）；研究员的
 *    搜索命中实时进入时间线与来源面板。研究员全灭或查询太少 → 直接并行
 *    searchWeb 兜底（绝不因一条路失败而放弃研究）；
 * 3. reading —— 并发阅读最有价值的页面正文（按被引优先级）；
 * 4. analyzing —— 交叉验证：模型比对多来源，产出「已印证 / 分歧 / 缺口」
 *    JSON（失败静默跳过，研究继续）；
 * 5. writing —— 汇总（来源包 + 研究员发现 + 验证结论）交给主模型流式写
 *    带编号引用的结构化报告。
 * 全程进度写入 research_step 块（researchers / verification / sourceMap 直播），
 * 停止随时生效。绝不伪造：每个计数与来源都来自真实执行。
 */

const MAX_QUERIES = 8
const MAX_PAGES = 8
const PAGE_CONCURRENCY = 6
const PLANNER_MAX_TOKENS = 2500
const MAX_RESEARCHERS = 3
/** v1.49.0：研究员预算 6→5 —— 与 METHOD 指令对齐（每子问题 1 次 web_search
 *  + 全程至多 1 次 read_link + 1 轮写报告）。旧预算 6 步却要求「每子问题都
 *  读一页」，步数永远不够 → 研究员跑满预算也没报告，用户感觉「又慢又没结果」。 */
const RESEARCHER_STEPS = 5
const MAX_RESEARCHER_REPORTS = 3
const MAX_SOURCE_MAP = 12
const VERIFIER_MAX_TOKENS = 2200
const MAX_SOURCE_PACK = 14

export type ResearchInput = {
  question: string
  context: ProviderContext
  model: string
  signal: AbortSignal
  /** 进度更新（写入 research_step 块） */
  onProgress: (patch: Partial<ResearchStepPart>) => void
  /** 每个子查询的来源（进入时间线与来源面板） */
  onSearchStep: (query: string, hits: WebHit[]) => void
  /** v9.7.2 研究员状态直播（running → done/failed） */
  onResearchers?: (researchers: NonNullable<ResearchStepPart['researchers']>) => void
  /** v9.7.2 交叉验证结果 */
  onVerification?: (verification: NonNullable<ResearchStepPart['verification']>) => void
  /** v9.7.2 来源地图（按被引排序） */
  onSourceMap?: (sourceMap: NonNullable<ResearchStepPart['sourceMap']>) => void
}

export type ResearchOutput =
  | { ok: true; context: string; sources: number }
  | { ok: false; reason: AgentReason }

const parsePlannerOutput = (text: string): string[] => {
  const trimmed = text.trim()
  const jsonMatch = trimmed.match(/\[[\s\S]*\]/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as unknown
      if (Array.isArray(parsed)) {
        const queries = parsed
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 1)
          .map((item) => item.trim().slice(0, 90))
        if (queries.length >= 2) {
          return queries.slice(0, MAX_QUERIES)
        }
      }
    } catch {
    }
  }
  const lines = trimmed
    .split('\n')
    .map((line) => line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim())
    .filter((line) => line.length > 2 && line.length < 120 && !/^(here|sure|queries|plan)\b/i.test(line))
  return [...new Set(lines)].slice(0, MAX_QUERIES)
}

/** 并发池：最多 PAGE_CONCURRENCY 个同时在读 */
const readPagesPooled = async (urls: string[], signal: AbortSignal): Promise<PageContent[]> => {
  const results: PageContent[] = []
  let cursor = 0
  const worker = async () => {
    while (cursor < urls.length && !signal.aborted) {
      const url = urls[cursor]
      cursor += 1
      const page = await readPage(url, signal)
      if (page) {
        results.push(page)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, urls.length) }, worker))
  return results
}

type HitRecord = {
  hit: WebHit
  /** 引用它的研究员数（直接搜索兜底 = 1） */
  citedBy: number
}

/** 解析交叉验证 JSON（容忍围栏/杂文；失败返回 null —— 研究继续不中断） */
const parseVerification = (raw: string): NonNullable<ResearchStepPart['verification']> | null => {
  const text = raw.trim()
  const candidates: string[] = []
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) {
    candidates.push(fenced[1].trim())
  }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    candidates.push(text.slice(start, end + 1))
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as {
        corroborated?: unknown
        conflicts?: unknown
        gaps?: unknown
      }
      const corroborated = Array.isArray(parsed.corroborated)
        ? parsed.corroborated.filter((item): item is string => typeof item === 'string' && item.trim().length > 3).slice(0, 8)
        : []
      const conflicts = Array.isArray(parsed.conflicts)
        ? parsed.conflicts
            .filter((item): item is { topic?: unknown; detail?: unknown } => !!item && typeof item === 'object')
            .map((item) => ({
              topic: typeof item.topic === 'string' ? item.topic.slice(0, 90) : 'Conflict',
              detail: typeof item.detail === 'string' ? item.detail.slice(0, 220) : '',
            }))
            .filter((item) => item.detail.length > 3)
            .slice(0, 5)
        : []
      const gaps = Array.isArray(parsed.gaps)
        ? parsed.gaps.filter((item): item is string => typeof item === 'string' && item.trim().length > 3).slice(0, 5)
        : []
      if (corroborated.length > 0 || conflicts.length > 0 || gaps.length > 0) {
        return { corroborated, conflicts, gaps }
      }
    } catch {
    }
  }
  return null
}

export const runDeepResearch = async (input: ResearchInput): Promise<ResearchOutput> => {
  const { question, context, model, signal, onProgress, onSearchStep } = input

  const today = new Date().toISOString().slice(0, 10)
  const instruction = `Today is ${today}. Break the research question below into up to ${MAX_QUERIES} complementary search queries covering different aspects (definition, data, comparison, recent developments). For time-sensitive topics include the current year or words like "latest" so the results are fresh. For scientific, medical or technical questions include ONE query phrased for academic papers (e.g. adding "study", "review" or "journal"). Write the queries in the same language as the research question. Output ONLY a JSON array of strings.`
  let queries: string[] = []
  try {
    const plan = await completeText(
      context,
      {
        model,
        messages: [
          { role: 'system', content: instruction },
          { role: 'user', content: question.slice(0, 1000) },
        ],
        max_tokens: PLANNER_MAX_TOKENS,
        temperature: 0.2,
      },
      signal
    )
    queries = parsePlannerOutput(plan)
  } catch {
    queries = []
  }
  if (queries.length === 0) {
    queries = [question.slice(0, 90)]
  }
  if (queries.length < 3) {
    const raw = question.trim().slice(0, 90)
    const base = question.trim().slice(0, 60)
    const year = new Date().getFullYear()
    const variants = [raw, `${base} latest ${year} news`, `${base} comparison milestones`]
    for (const variant of variants) {
      if (queries.length >= 3) {
        break
      }
      const clean = variant.trim().slice(0, 90)
      if (clean && !queries.includes(clean)) {
        queries.push(clean)
      }
    }
    queries = queries.slice(0, MAX_QUERIES)
  }
  if (signal.aborted) {
    return { ok: false, reason: 'user_cancelled' }
  }
  onProgress({ phase: 'searching', queries })

  const hitRecords = new Map<string, HitRecord>()
  const researcherReports: string[] = []
  const recordHits = (hits: WebHit[], weight = 1) => {
    for (const hit of hits) {
      const existing = hitRecords.get(hit.url)
      if (existing) {
        existing.citedBy += weight
      } else {
        hitRecords.set(hit.url, { hit, citedBy: weight })
      }
    }
  }

  /** 直接并行搜索兜底（研究员不可用 / 全灭 / 查询太少时） */
  const directSearchAll = async () => {
    const results = await Promise.all(queries.map((query) => searchWeb(query, signal)))
    let searched = 0
    for (let index = 0; index < queries.length; index += 1) {
      if (signal.aborted) {
        return
      }
      const hits = results[index] ?? []
      onSearchStep(queries[index]!, hits)
      recordHits(hits, 1)
      searched += 1
      onProgress({ searched, sources: hitRecords.size })
    }
  }

  const useResearchers = queries.length >= 3
  let researchersState: NonNullable<ResearchStepPart['researchers']> = []

  if (useResearchers) {
    const groups: string[][] = Array.from({ length: MAX_RESEARCHERS }, () => [])
    queries.forEach((query, index) => {
      groups[index % MAX_RESEARCHERS]!.push(query)
    })
    const activeGroups = groups.filter((group) => group.length > 0)
    researchersState = activeGroups.map((group, index) => ({
      role: `researcher-${index + 1}`,
      queries: group,
      status: 'running' as const,
      steps: 0,
    }))
    input.onResearchers?.(researchersState)

    let liveSearched = 0
    const bumpResearcher = (index: number) => {
      const current = researchersState[index]
      if (!current) {
        return
      }
      researchersState[index] = { ...current, steps: current.steps + 1 }
      input.onResearchers?.(researchersState)
    }

    const searchPolicy = getToolPolicy('web_search')
    const readPolicy = getToolPolicy('read_link')
    const researcherSpecs = buildAgentTools((tool) => {
      const policy = getToolPolicy(tool)
      const unified = resolvePermission(tool, policy, 'builtin')
      return unified.action === 'block'
        ? { enabled: false, permission: policy.permission }
        : { enabled: policy.enabled, permission: policy.permission }
    }).filter((spec) => {
      const name = (spec as { function?: { name?: string } }).function?.name
      return (
        (name === 'web_search' && searchPolicy.enabled && searchPolicy.permission !== 'deny') ||
        (name === 'read_link' && readPolicy.enabled && readPolicy.permission !== 'deny')
      )
    })

    const runOneResearcher = async (group: string[], researcherIndex: number) => {
      const goal = [
        `Research task (part of a deep-research effort on: "${question.slice(0, 200)}").`,
        'Answer these specific sub-questions with web evidence:',
        ...group.map((query, position) => `${position + 1}. ${query}`),
        '',
        'METHOD: run web_search ONCE for each sub-question (use precise phrasing); read_link AT MOST ONE page (the single most promising result across all your sub-questions). Then immediately write your final report — do not spend more steps searching.',
        'REPORT FORMAT: for each sub-question, 2-4 sentences of key findings with concrete facts (numbers, dates, names) and the source URL in parentheses. End with a "SOURCES:" line listing every URL you actually used.',
        'For scientific or medical claims prefer reading a .edu/.gov, journal or publisher page over aggregator blogs.',
      ].join('\n')
      try {
        const result = await runSubagent({
          role: 'researcher',
          goal,
          allowedTools: ['web_search', 'read_link'],
          maxSteps: RESEARCHER_STEPS,
          context: {
            provider: context,
            signal,
            model,
            subagentToolSpecs: researcherSpecs,
            onToolEvent: (event) => {
              const query =
                typeof (event.input as { query?: unknown }).query === 'string'
                  ? (event.input as { query: string }).query
                  : group[0] ?? ''
              if (event.tool === 'web_search') {
                liveSearched += 1
                bumpResearcher(researcherIndex)
                if (event.hits && event.hits.length > 0) {
                  onSearchStep(query, event.hits)
                  recordHits(event.hits, 1)
                }
                onProgress({
                  searched: Math.min(liveSearched, queries.length),
                  sources: hitRecords.size,
                })
              }
            },
          },
        })
        return result
      } catch {
        return null
      }
    }

    const settled = await Promise.allSettled(
      activeGroups.map((group, index) => runOneResearcher(group, index))
    )
    if (signal.aborted) {
      return { ok: false, reason: 'user_cancelled' }
    }
    let anyOk = false
    settled.forEach((outcome, index) => {
      const result = outcome.status === 'fulfilled' ? outcome.value : null
      const ok = !!result?.ok
      if (ok) {
        anyOk = true
        researcherReports.push(
          `RESEARCHER ${index + 1} (queries: ${activeGroups[index]!.join('; ')}):\n${(result?.output ?? '')
            .replace(/^\[subagent:[^\]]*\]\n?/, '')
            .slice(0, 1800)}`
        )
      }
      researchersState[index] = {
        ...researchersState[index]!,
        status: ok ? 'done' : 'failed',
        steps: result?.steps ?? 0,
      }
    })
    input.onResearchers?.(researchersState)
    onProgress({ searched: queries.length, sources: hitRecords.size })
    if (!anyOk && hitRecords.size === 0) {
      await directSearchAll()
    }
  } else {
    await directSearchAll()
  }

  const allHits = [...hitRecords.values()].sort((a, b) => b.citedBy - a.citedBy)
  if (signal.aborted) {
    return { ok: false, reason: 'user_cancelled' }
  }
  if (allHits.length === 0) {
    return { ok: false, reason: 'network_error' }
  }

  const sourceMap = allHits
    .slice(0, MAX_SOURCE_MAP)
    .map(({ hit, citedBy }) => ({
      title: hit.title.slice(0, 100),
      url: hit.url,
      site: hit.siteName || hit.url,
      citedBy,
    }))
  input.onSourceMap?.(sourceMap)
  onProgress({ sources: hitRecords.size })

  onProgress({ phase: 'reading' })
  const readTargets = allHits.slice(0, MAX_PAGES).map((record) => record.hit.url)
  const pages = await readPagesPooled(readTargets, signal)
  if (signal.aborted) {
    return { ok: false, reason: 'user_cancelled' }
  }
  onProgress({ read: pages.length, sources: hitRecords.size })

  let verification: NonNullable<ResearchStepPart['verification']> | null = null
  if (pages.length >= 2) {
    onProgress({ phase: 'analyzing' })
    const digest = pages
      .slice(0, 8)
      .map((page, index) => `[${index + 1}] ${page.title}\n${page.text.slice(0, 450)}`)
      .join('\n\n')
    try {
      const verifyRaw = await completeText(
        context,
        {
          model,
          messages: [
            {
              role: 'system',
              content: [
                'You are a research cross-verification engine. Compare the numbered sources below and output ONLY JSON (no prose, no code fence):',
                '{"corroborated": ["fact confirmed by 2+ sources — cite as [n,m]"], "conflicts": [{"topic": "short topic", "detail": "source [a] says X, source [b] says Y"}], "gaps": ["aspect of the question no source covers"]}',
                'Rules: corroborated = only facts TWO OR MORE independent sources agree on (max 8). conflicts = genuine factual disagreements (max 5, empty array if none). gaps = missing coverage (max 5). Be factual and terse; quote numbers exactly.',
              ].join('\n'),
            },
            {
              role: 'user',
              content: `RESEARCH QUESTION: ${question.slice(0, 400)}\n\nSOURCES:\n\n${digest}`,
            },
          ],
          max_tokens: VERIFIER_MAX_TOKENS,
          temperature: 0,
        },
        signal
      )
      verification = parseVerification(verifyRaw)
      if (verification) {
        input.onVerification?.(verification)
      }
    } catch {
      verification = null
    }
  }

  const pageByUrl = new Map(pages.map((page) => [page.url, page]))
  const sourceRecords = allHits.slice(0, MAX_SOURCE_PACK)
  const sourceBlocks = sourceRecords.map((record, index) => {
    const page = pageByUrl.get(record.hit.url)
    const depth = page ? 'full page read' : 'snippet only (page NOT read in full)'
    const excerpt = page ? page.text.slice(0, 1100) : record.hit.snippet.slice(0, 300)
    const corroboration = record.citedBy > 1 ? ` (corroborated by ${record.citedBy} researchers)` : ''
    return `[${index + 1}] ${record.hit.title}${corroboration}\nURL: ${record.hit.url}\nDepth: ${depth}\n${excerpt}`
  })
  const verificationBlock = verification
    ? [
        '',
        'CROSS-VERIFICATION RESULTS (engine-verified across sources — use them in the report):',
        ...(verification.corroborated.length > 0
          ? ['- Corroborated facts: ' + verification.corroborated.join(' | ')]
          : []),
        ...(verification.conflicts.length > 0
          ? verification.conflicts.map((conflict) => `- CONFLICT — ${conflict.topic}: ${conflict.detail}`)
          : []),
        ...(verification.gaps.length > 0 ? ['- Not covered by any source: ' + verification.gaps.join(' | ')] : []),
      ].join('\n')
    : ''
  const researcherBlock =
    researcherReports.length > 0
      ? [
          '',
          'PARALLEL RESEARCHER FINDINGS (subagent reports; treat as leads — verify against the numbered sources):',
          ...researcherReports.slice(0, MAX_RESEARCHER_REPORTS),
        ].join('\n')
      : ''
  const deepContext = [
    `DEEP RESEARCH SOURCE PACK for "${question.slice(0, 200)}" (gathered just now: ${allHits.length} sources, ${pages.length} pages read in full${researcherReports.length > 0 ? `, ${researcherReports.length} parallel researcher subagent(s)` : ''}):`,
    '',
    sourceBlocks.join('\n\n---\n\n'),
    researcherBlock,
    verificationBlock,
    '',
    'Write a thorough, well-structured research report answering the question. Requirements:',
    '- Start with a short executive summary (2-4 sentences) of the key answer.',
    '- Use markdown headings, organized sections and a conclusion.',
    '- Cite sources inline as [1], [2] wherever their information is used.',
    '- "snippet only" sources are leads, not evidence: before resting any important claim on one, read the underlying page (read_link) and cite the read source instead. Numbers, versions, dates and quotes only from full-page reads or corroborated facts.',
    '- Prefer facts from the sources; where sources disagree, state the disagreement openly instead of silently picking one.',
    '- If some aspect is not covered by the sources, say so explicitly. Never present a source as read when its Depth line says snippet only.',
    '- End with a "Sources" section listing the numbered sources with titles and URLs.',
  ].join('\n')
  return { ok: true, context: deepContext, sources: allHits.length }
}
