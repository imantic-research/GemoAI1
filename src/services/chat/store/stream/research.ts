import { createId } from '../../../../utils/id.js'
import { buildSearchContext, extractSearchQuery, searchWeb } from '../../../search/webSearch.js'
import { getToolPolicy } from '../../../integrations/store.js'
import { resolvePermission } from '../../../agent/permissions.js'
import { runDeepResearch } from '../../../agent/research.js'
import { openSearchPanel, updateSearchPanelSources } from '../../../../components/search/searchPanelState.js'
import type { Source as PanelSource } from '../../../chat/view.js'
import { setAgentPhase } from '../../../agent/runtime.js'
import type { ResearchStepPart } from '../../../agent/types.js'
import { requestToolApproval } from '../../../notifications/store.js'
import { settleReply } from '../../reply.js'
import { flush, type TurnState } from './context.js'

export const runResearchPhase = async (ctx: TurnState): Promise<'stop' | 'continue'> => {
    if (!ctx.request.prefix) {
      const researchOn = ctx.initial.search === true
      const planAhead = ctx.request.skipPlan !== true && !researchOn && ctx.request.plan === true
      const wantSearch = !planAhead && researchOn
      const deepPolicy = getToolPolicy('deep_research')
      const webSearchEnabled = getToolPolicy('web_search').enabled
      if (wantSearch && !webSearchEnabled && !ctx.controller.signal.aborted) {
        ctx.searchNotice = [
          'SYSTEM NOTICE (deep research): the user explicitly requested Deep Research this turn, but the web_search tool is disabled in Settings → Tools, so no live web research can run at all.',
          'In your reply: (1) briefly state (in the user\'s language) that Deep Research could not run because web search is disabled in Settings → Tools;',
          '(2) answer from your own knowledge, clearly flagging that it may be outdated;',
          '(3) never pretend you researched the web, and never cite sources you did not receive.',
        ].join('\n')
      } else if (
        wantSearch &&
        webSearchEnabled &&
        !(deepPolicy.enabled && deepPolicy.permission !== 'deny') &&
        !ctx.controller.signal.aborted
      ) {
        ctx.searchNotice = [
          'SYSTEM NOTICE (deep research): the user requested Deep Research, but the deep_research tool is disabled in Settings → Tools, so this turn ran a single lightweight web search instead of the full multi-stage research.',
          'In your reply: briefly state (in the user\'s language) that a quick web search was used instead of full Deep Research because the deep_research tool is disabled in Settings → Tools, then answer using the sources you actually received.',
        ].join('\n')
      }
      if (wantSearch && webSearchEnabled && !ctx.controller.signal.aborted) {
        if (deepPolicy.enabled && deepPolicy.permission !== 'deny') {
          const searchNeedsApproval =
            resolvePermission('web_search', getToolPolicy('web_search')).action === 'approve' ||
            resolvePermission('read_link', getToolPolicy('read_link')).action === 'approve'
          if (deepPolicy.permission === 'ask' || searchNeedsApproval) {
            setAgentPhase(ctx.sessionId, 'waiting')
            const approved = await requestToolApproval(
              { key: 'notificationApprovalTitle' },
              { key: 'researchApprovalBody' },
              60_000,
              ctx.controller.signal
            )
            if (ctx.controller.signal.aborted) {
              return 'stop' as const
            }
            if (!approved) {
              ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
                kind: 'protocol',
                message: '',
                localMessage: { key: 'toolApprovalDenied' },
              })
              return 'stop' as const
            }
          }
          setAgentPhase(ctx.sessionId, 'planning')
          const researchId = `research_${createId()}`
          ctx.reply = {
            ...ctx.reply,
            status: 'streaming',
            blocks: [
              ...ctx.reply.blocks,
              {
                type: 'research_step',
                id: researchId,
                phase: 'planning',
                queries: [],
                searched: 0,
                read: 0,
                sources: 0,
                startedAt: Date.now(),
              } satisfies ResearchStepPart,
            ],
          }
          flush(ctx)
          const researchPanelEntry = `research:${researchId}`
          const researchPanelSources: PanelSource[] = []
          const pushPanelSources = (
            hits: { title: string; url: string; snippet: string; siteName: string }[]
          ) => {
            let dirty = false
            for (const hit of hits) {
              if (researchPanelSources.some((source) => source.url === hit.url)) {
                continue
              }
              researchPanelSources.push({
                url: hit.url,
                title: hit.title,
                siteName: hit.siteName,
                publishedAt: null,
                snippet: hit.snippet,
                siteIcon: null,
                index: researchPanelSources.length + 1,
              })
              dirty = true
            }
            if (dirty) {
              updateSearchPanelSources(researchPanelEntry, [...researchPanelSources])
            }
          }
          openSearchPanel(researchPanelEntry, [])
          const patchResearch = (patch: Partial<ResearchStepPart>) => {
            const patched: { block: ResearchStepPart | null } = { block: null }
            ctx.reply = {
              ...ctx.reply,
              blocks: ctx.reply.blocks.map((block) => {
                if (block.type === 'research_step' && block.id === researchId) {
                  patched.block = { ...block, ...patch }
                  return patched.block
                }
                return block
              }),
            }
            flush(ctx)
          }
          const pushSearchStep = (
            query: string,
            hits: { title: string; url: string; snippet: string; siteName: string }[]
          ) => {
            pushPanelSources(hits)
            const searchId = `srvtoolu_s_local_${createId()}`
            ctx.reply = {
              ...ctx.reply,
              blocks: [
                ...ctx.reply.blocks,
                {
                  type: 'server_tool_use',
                  id: searchId,
                  name: 'deepseek_web_search',
                  input: { action: 'search', queries: [query] },
                  caller: { type: 'direct' },
                  kind: 'deep_search',
                },
                {
                  type: 'web_search_tool_result',
                  tool_use_id: searchId,
                  kind: 'deep_search',
                  content: hits.map((hit) => ({
                    type: 'web_search_result' as const,
                    title: hit.title,
                    url: hit.url,
                    snippet: hit.snippet,
                    site_icon: null,
                    site_name: hit.siteName,
                    encrypted_content: '',
                    page_age: null,
                  })),
                },
              ],
            }
            flush(ctx)
          }
          const result = await runDeepResearch({
            question: ctx.request.question.content,
            context: ctx.requestContext,
            model: ctx.requestModel,
            signal: ctx.controller.signal,
            onProgress: patchResearch,
            onSearchStep: pushSearchStep,
            onResearchers: (researchers) => patchResearch({ researchers }),
            onVerification: (verification) => patchResearch({ verification }),
            onSourceMap: (sourceMap) => patchResearch({ sourceMap }),
          })
          if (ctx.controller.signal.aborted) {
            patchResearch({ phase: 'failed', endedAt: Date.now(), reason: 'user_cancelled' })
          } else if (result.ok) {
            patchResearch({ phase: 'writing' })
            ctx.searchContext = result.context || undefined
          } else {
            patchResearch({ phase: 'failed', endedAt: Date.now(), reason: result.reason })
            if (result.reason !== 'user_cancelled') {
              ctx.searchNotice = [
                'SYSTEM NOTICE (deep research): the user explicitly requested Deep Research this turn, but the research run failed before collecting usable sources (network error: no search engine or page fetch succeeded).',
                'In your reply: (1) briefly state (in the user\'s language) that live web research failed this turn and no sources could be fetched;',
                '(2) answer from your own knowledge, clearly flagging that it may be outdated;',
                '(3) never pretend you researched the web, and never cite sources you did not receive.',
              ].join('\n')
            }
          }
        } else {
          const query = extractSearchQuery(ctx.request.question.content)
          const searchId = `srvtoolu_s_local_${createId()}`
          ctx.reply = {
            ...ctx.reply,
            status: 'streaming',
            blocks: [
              ...ctx.reply.blocks,
              {
                type: 'server_tool_use',
                id: searchId,
                name: 'deepseek_web_search',
                input: { action: 'search', queries: [query] },
                caller: { type: 'direct' },
                kind: 'search',
              },
            ],
          }
          flush(ctx)
          const hits = await searchWeb(query, ctx.controller.signal)
          ctx.reply = {
            ...ctx.reply,
            blocks: [
              ...ctx.reply.blocks,
              {
                type: 'web_search_tool_result',
                tool_use_id: searchId,
                kind: 'search',
                content: hits.map((hit) => ({
                  type: 'web_search_result' as const,
                  title: hit.title,
                  url: hit.url,
                  snippet: hit.snippet,
                  site_icon: null,
                  site_name: hit.siteName,
                  encrypted_content: '',
                  page_age: null,
                })),
              },
            ],
          }
          flush(ctx)
          ctx.searchContext = buildSearchContext(query, hits) || undefined
        }
      }
    }
  return 'continue' as const
}

