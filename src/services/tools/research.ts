import { completeText } from '../api/openai.js'
import { offReasoningWire } from '../reasoning/planner.js'
import { searchWeb, type WebHit } from '../search/webSearch.js'
import { readPage } from './catalog/web.js'
type PageContent = { url: string; title: string; text: string }
import type { ToolRunReason, ResearchProgressPart } from './types.js'
import type { ProviderContext } from '../providers/types.js'

const MAX_QUERIES = 8
const MAX_PAGES = 8
const PAGE_CONCURRENCY = 6
const PLANNER_MAX_TOKENS = 2500
const MAX_RESEARCHERS = 3
const MAX_RESEARCHER_REPORTS = 3
const MAX_SOURCE_MAP = 12
const VERIFIER_MAX_TOKENS = 2200
const MAX_SOURCE_PACK = 14

export type ResearchInput = {
  question: string
  context: ProviderContext
  model: string
  signal: AbortSignal
  onProgress: (patch: Partial<ResearchProgressPart>) => void
  onSearchStep: (query: string, hits: WebHit[]) => void
  onResearchers?: (researchers: NonNullable<ResearchProgressPart['researchers']>) => void
  onVerification?: (verification: NonNullable<ResearchProgressPart['verification']>) => void
  onSourceMap?: (sourceMap: NonNullable<ResearchProgressPart['sourceMap']>) => void
}

export type ResearchOutput =
  | { ok: true; context: string; sources: number }
  | { ok: false; reason: ToolRunReason }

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
  /** Who found this page: 'seed' (the direct searches) or 'r<N>' (a researcher). */
  voters: Set<string>
  citedBy: number
}

const parseVerification = (raw: string): NonNullable<ResearchProgressPart['verification']> | null => {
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
  // Helper turns never reason silently: honor a real off switch when present.
  const helperReasoning = offReasoningWire(context, model)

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
        ...(Object.keys(helperReasoning).length > 0 ? { reasoning: helperReasoning } : {}),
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
  /* v3.8.1 — «corroborated by N» صار عدد مصادر مستقلة فعلياً: كل باحث صوت
     واحد لكل رابط مهما كرر الاستعلام، والبحث المباشر صوت واحد. قبل ذلك كان
     كل رابط يبدأ بـ 2 فيُصنَّف كل مصدر أنه مؤكد من باحثَين. */
  const recordHits = (hits: WebHit[], voter: string) => {
    for (const hit of hits) {
      const existing = hitRecords.get(hit.url)
      if (existing) {
        if (!existing.voters.has(voter)) {
          existing.voters.add(voter)
          existing.citedBy = existing.voters.size
        }
      } else {
        hitRecords.set(hit.url, { hit, voters: new Set([voter]), citedBy: 1 })
      }
    }
  }

  const directSearchAll = async () => {
    const results = await Promise.all(queries.map((query) => searchWeb(query, signal)))
    let searched = 0
    for (let index = 0; index < queries.length; index += 1) {
      if (signal.aborted) {
        return
      }
      const hits = results[index] ?? []
      onSearchStep(queries[index]!, hits)
      recordHits(hits, 'seed')
      searched += 1
      onProgress({ searched, sources: hitRecords.size })
    }
  }

  const useResearchers = queries.length >= 3
  let researchersState: NonNullable<ResearchProgressPart['researchers']> = []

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

    // Chat-only inline researcher: direct parallel web searches per group (no subagents).
    const runOneResearcher = async (group: string[], researcherIndex: number) => {
      const lines: string[] = []
      let searched = 0
      for (const query of group) {
        if (signal.aborted) {
          break
        }
        try {
          const hits = await searchWeb(query, signal)
          searched += 1
          liveSearched += 1
          bumpResearcher(researcherIndex)
          if (hits.length > 0) {
            onSearchStep(query, hits)
            recordHits(hits, `r${researcherIndex}`)
            lines.push(
              `- ${query}: ${hits
                .slice(0, 3)
                .map((hit) => `${hit.title.slice(0, 90)} (${hit.url})`)
                .join(' | ')}`
            )
          }
        } catch {
          /* one failed query never aborts the researcher */
        }
        onProgress({
          searched: Math.min(liveSearched, queries.length),
          sources: hitRecords.size,
        })
      }
      if (lines.length === 0) {
        return null
      }
      return { ok: true, steps: searched, output: lines.join('\n') }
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
          `RESEARCHER ${index + 1} (queries: ${activeGroups[index]!.join('; ')}):\n${(result?.output ?? '').slice(0, 1800)}`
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

  /* v2.14 — unified citation numbering: the source PACK keeps first-seen
   * order (Map insertion order = the order the searches recorded their
   * blocks), so the numbers below match the chronological registry the
   * Citations UI renders 1:1. The weighted order stays for the sourceMap
   * (timeline display only) and the page-read priority. */
  const allHits = [...hitRecords.values()].sort((a, b) => b.citedBy - a.citedBy)
  const packRecords = [...hitRecords.values()]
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

  let verification: NonNullable<ResearchProgressPart['verification']> | null = null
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
          ...(Object.keys(helperReasoning).length > 0 ? { reasoning: helperReasoning } : {}),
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
  const sourceRecords = packRecords.slice(0, MAX_SOURCE_PACK)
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
          'PARALLEL RESEARCHER FINDINGS (search digests; treat as leads — verify against the numbered sources):',
          ...researcherReports.slice(0, MAX_RESEARCHER_REPORTS),
        ].join('\n')
      : ''
  const deepContext = [
    `DEEP RESEARCH SOURCE PACK for "${question.slice(0, 200)}" (gathered just now: ${allHits.length} sources, ${pages.length} pages read in full${researcherReports.length > 0 ? `, ${researcherReports.length} parallel researcher(s)` : ''}):`,
    '',
    sourceBlocks.join('\n\n---\n\n'),
    researcherBlock,
    verificationBlock,
    '',
    'Write a clear, natural, well-structured research report in the user\'s language answering the question. Requirements:',
    '- Open with a clear, direct executive takeaway (2-4 sentences) that answers the core question plainly.',
    '- Organize details with crisp Markdown headings and a concise closing takeaway — keep prose readable and human, not stiff or repetitive.',
    '- Cite every supported claim inline with [citation:N] (exact bracket token matching the source number above), placed right after the claim it backs. Plain [N] or (N) do not link.',
    '- Treat "snippet only" entries as leads rather than proof: before resting key numbers, dates, versions, or quotes on them, read the page (web_open) or rely on corroborated full-page reads.',
    '- Where reliable sources disagree, state both perspectives candidly; if something is missing from the sources, note that gap plainly.',
    '- Do NOT write your own "Sources" list at the end — the app renders the numbered source collection automatically from the same numbers.',
  ].join('\n')
  return { ok: true, context: deepContext, sources: allHits.length }
}
