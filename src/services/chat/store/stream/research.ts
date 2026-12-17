import { createId } from '../../../../utils/id.js'
import { buildSearchContext, extractSearchQuery, searchWeb } from '../../../search/webSearch.js'
import { isToolEnabled } from '../../../integrations/store.js'
import { runDeepResearch } from '../../../tools/research.js'
import { setToolPhase } from '../../../tools/toolRuntime.js'
import type { ResearchProgressPart } from '../../../tools/types.js'
import { citationBaseOf, flush, noteTurnSourceUrls, type TurnState } from './context.js'

/**
 * v2.13 — مسار البحث البحثي الموحد (نظام مثل Claude).
 *
 * مشغّلات الجولة الثلاثة تلتقي هنا في مكان واحد:
 *  1. أوسمة @ النصية: `@web`/`@research` → بحث سريع، `@deepresearch` → بحث عميق
 *     (لوحة الأوسمة المرئية أُزيلت في v2.14 — يبقى تحليل النص فقط).
 *  2. طلب صريح بنص الرسالة: «ابحث عن…» / «search for…» → بحث سريع،
 *     «بحث عميق…» / «deep research…» → بحث عميق (mentions.ts هو من يكتشف).
 *  3. مفتاح Settings → General → Web search: يمنح النموذج أدوات الويب
 *     تلقائياً في كل جولة (يعالجه stream/context.ts — لا حاجة لبحث مسبق هنا).
 *
 * v2.14 — لا لوحة نتائج جانبية بعد اليوم: كل استعلام يُسجَّل كواقعة
 * server_tool_use + web_search_tool_result داخل الرد نفسه، فتظهر المصادر
 * في سكة البحث الحية ومنظومة Citations (beUI 2026) أسفل الرد تلقائياً.
 *
 * بوابة واحدة فقط تمنع البحث: مفتاح إيقاف web_search القديم المخزن في
 * integrations (kill-switch غير مرئي في الواجهة) — وعندها يظهر إشعار صادق.
 * لا يوجد بعد الآن «بحث عميق معطّل فنجهّز بحثاً سريعاً بدلاً منه»: خط الأنابيب
 * العميق هو المسار العميق الموحد، والنظام يقول ما يفعله.
 */

export const runResearchPhase = async (ctx: TurnState): Promise<'stop' | 'continue'> => {
    if (!ctx.request.prefix) {
      const wantSearch = ctx.initial.search === true
      // @deepresearch text token / «بحث عميق» → full deep pipeline.
      const deepRequested = ctx.initial.searchMode === 'deep'
      const searchKilled = !isToolEnabled('web_search')
      if (wantSearch && searchKilled && !ctx.controller.signal.aborted) {
        ctx.searchNotice = [
          'SYSTEM NOTICE (web search): the user explicitly requested a web search this turn, but web search is disabled in Settings → General → Web search, so no live web research can run at all.',
          'In your reply: (1) briefly state (in the user\'s language) that the live web search is turned off in Settings → General → Web search and could not run;',
          '(2) answer from your own knowledge, clearly flagging that it may be outdated;',
          '(3) never pretend you searched the web, and never cite sources you did not receive.',
        ].join('\n')
      } else if (wantSearch && !ctx.controller.signal.aborted) {
        if (deepRequested) {
          setToolPhase(ctx.sessionId, 'planning')
          const researchId = `research_${createId()}`
          ctx.reply = {
            ...ctx.reply,
            status: 'streaming',
            blocks: [
              ...ctx.reply.blocks,
              {
                type: 'research_progress',
                id: researchId,
                phase: 'planning',
                queries: [],
                searched: 0,
                read: 0,
                sources: 0,
                startedAt: Date.now(),
              } satisfies ResearchProgressPart,
            ],
          }
          flush(ctx)
          const patchResearch = (patch: Partial<ResearchProgressPart>) => {
            const patched: { block: ResearchProgressPart | null } = { block: null }
            ctx.reply = {
              ...ctx.reply,
              blocks: ctx.reply.blocks.map((block) => {
                if (block.type === 'research_progress' && block.id === researchId) {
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
            // v2.14 — unified citation numbering: server result blocks are the
            // registry source of truth; register the urls in push order.
            noteTurnSourceUrls(ctx, hits.map((hit) => hit.url))
            const searchId = `srvtoolu_s_local_${createId()}`
            ctx.reply = {
              ...ctx.reply,
              blocks: [
                ...ctx.reply.blocks,
                {
                  type: 'server_tool_use',
                  id: searchId,
                  // v2.13 — الاسم القانوني الموحد (كان الاسم إرث أدوات السيرفر
                  // القديمة تبع مزود سابق؛ العارض يفهم القديم والجديد للسجلات).
                  name: 'web_search',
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
                name: 'web_search',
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
          // v2.14 — unified citation numbering: capture the base BEFORE
          // registering this batch's urls, so the pack numbers match the
          // registry indexes the Citations UI renders.
          const quickSearchBase = citationBaseOf(ctx)
          noteTurnSourceUrls(ctx, hits.map((hit) => hit.url))
          ctx.searchContext = buildSearchContext(query, hits, quickSearchBase) || undefined
        }
      }
    }
  return 'continue' as const
}
