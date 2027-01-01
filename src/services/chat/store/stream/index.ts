let extractionTurnCounter = 0

import { ApiError } from '../../../api/client.js'
import { completeTextPatient } from '../../../api/patientComplete.js'
import { engineStream } from '../../engineStream.js'
import { isContextOverflowError, isRetryableApiError } from '../../../api/errors.js'
import { isToolUnsupportedError } from '../../../api/compatibility.js'
import { buildCapabilityKey, setCapability } from '../../../providers/capabilityCache.js'
import { isProviderRiskRejection, RISK_STAGE_NOTE } from '../../../api/riskRejection.js'
import { detectFalseClaims } from '../../../policy/responsePolicy.js'
import { describeUploadError } from '../../../attachments.js'
import { showToast } from '../../../../components/base/toastState.js'
import { useSettings } from '../../../settings.js'
import { playSound } from '../../../sounds.js'
import { getModelInfoIn, getProviderContext, GEMO_CLOUD_PROVIDER_ID, useProviders } from '../../../providers/store.js'
import { refreshToken } from '../../../auth/store.js'
import { isChatCapableModel } from '../../../providers/modelModality.js'
import { getModelCapabilities } from '../../../providers/capabilityRegistry.js'
import {
  markEffortParamSupported,
  markEffortUnsupported,
  markEffortValueSupported,
  markEffortValueUnsupported,
  markReasoningParamSupported,
  markReasoningParamUnsupported,
} from '../../../reasoning/capabilities.js'
import { offReasoningWire, planReasoning } from '../../../reasoning/planner.js'
import { buildToolDeclarations } from '../../../tools/core/registry.js'
import { buildToolUseDirective } from '../../../tools/core/prompt.js'
import { estimateToolSpecsTokens } from '../../../tools/tokenEstimate.js'
import { recordStreamMetrics } from '../../../tools/streamingMetrics.js'
import { bumpSkillUses, getSkillsPrompt } from '../../../tools/skills.js'
import { remoteAllowed } from '../../../flags/remoteFlags.js'
import { settleToolPhase, setToolPhase } from '../../../tools/toolRuntime.js'
import type { ToolRunReason } from '../../../tools/types.js'
import { AUTO_CONTINUE_DELAY_MS, shouldAutoContinue } from '../streamPhases.js'
import { extractAndStoreMemories } from '../../../memory/extract.js'
import { recordSessionRecap } from '../../../memory/sessionMemory.js'
import { computeBackoff, isRecoverableNetworkError, isRecoverableRateLimit, readRateLimitInfo, waitForOnline, waitWithAbort } from '../../../tools/recovery.js'
import { selectFallback } from '../../../providers/fallbackSelection.js'
import {
  REACHABILITY_MAX_PROBES_PER_DECISION,
  ensureProviderReachability,
  markProviderReachable,
  markProviderUnreachable,
  reachabilityCooldown,
} from '../../../providers/reachability.js'
import { compactToolTrail, sanitizeTrailForModel, summarizeTrailForToollessFallback } from '../../../tools/contextCompact.js'
import { UNKNOWN_CONTEXT_WINDOW_TOKENS } from '../../openaiRequest.js'
import { ensureAutoCompactSummary, shouldAutoCompactAtRound } from '../../autoCompact.js'
import { predictNextOmittedRounds, toRounds } from '../../autoCompactPrefetch.js'
import { getVisibleMessages } from '../../branches.js'
import { continuationSeamDisplay, createContinuationSeam, type ContinuationSeam } from '../../continuationSeam.js'
import { notifySystem } from '../../../notifications/store.js'
import { recordUsage } from '../../../usage/store.js'
import { hasActiveTurn, releaseTurn, settleTurn } from '../../../tokens/requestGuard.js'
import { applyEvent, canContinueReply, getReplyReasoning, getReplyText, hasReasoning, hasRenderableContent, settleReply } from '../../reply.js'
import { EMPTY_ANSWER_RECOVERY_INSTRUCTION } from '../../../../engine/continuationSeam.js'
import { replyStyleDirective } from '../../replyStyle.js'
import { dequeueQueuedSend } from '../sendQueue.js'
import { createLatestReminder } from '../../latestReminder.js'
import type { AssistantMessage } from '../../types.js'
import { clearStreamPulse, deletingSessions, get, getSession, persist, replyWaiters, set, streamFlushes, titleRequests, updateReply, updateSession } from '../core.js'
import { applyModelOutputBudget, buildOpenAIRequest, generateOpenAITitle, isEffortRejected, isMaxTokensRejected, mapErrorToReason, notifyReplyError, notifyReplySettled, prepareFiles, reuploadInvalidatedFiles, runtimeCapabilityNote, waitForRetry, FILE_RETRY_WINDOW_MS, type Request } from '../engine.js'
import { stripTokenParameters } from '../../../tokens/requestParams.js'
import { learnOutputLimit, parseStatedOutputLimit } from '../../../tokens/registry.js'
import {
  createTurnContext,
  emitStage,
  flush,
  pushTrail,
  resetTrail,
  settleStage,
  updateStageDetail,
} from './context.js'
import { currentBackgroundSignal } from '../../backgroundWork.js'
import { resolveLiveRoundRequest } from './continueRound.js'
import { runResearchPhase } from './research.js'


export const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const ctx = await createTurnContext(sessionId, initial, request)
  // An abort caused by the stall watchdog is a timeout error, even when it
  // lands inside a retry/backoff wait. Only a user stop settles as "stopped".
  const settleStoppedByAbort = () => {
    if (ctx.watchdogFired) {
      ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
        kind: 'timeout',
        message: 'engine stalled with no output for over 90s (watchdog)',
        localMessage: { key: 'errorStalledEngine' },
        retryable: true,
      })
      return
    }
    ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
  }
  // S2 — خطة جولة الاستمرار التلقائي (إن وجدت): تُحسب قبل التسوية النهائية
  // حتى لا يُعلن اكتمال المساعد ولا يُشغّل صوت النهاية بين الجولات.
  let autoContinue: { depth: number } | null = null
  // Reasoning-anchored retry: when a provider turn ended after reasoning with
  // no visible answer, the next attempt replays that reasoning instead of
  // resending an identical blank request.
  let reasoningContinuation: { reasoning: string; instruction: string } | undefined
  // R5 — لحام وصل الاستمرار: يُنشط فقط لطلبات الاستئناف (بادئة موجودة)،
  // ويُحتَجز لأول بلوك نص جديد في الطلب كله (عبر كل جولات الأدوات).
  let seamClaimable = request.prefix !== undefined
  let seamState: { seam: ContinuationSeam; replyIndex: number } | null = null
  try {
    const research = await runResearchPhase(ctx)
    if (research === 'stop') {
      return
    }
    if (ctx.controller.signal.aborted) {
      ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
      return
    }
    /* v3 (إزالة نظام الوكيل) — لا مسار استئناف مهام هنا: لا Checkpoint ولا
       "استكمال من حيث توقف الوكيل"؛ دورة حياة الشات تبدأ من سؤال المستخدم
       وتنتهي بتسوية الرد. جولات الأدوات داخل الجولة نفسها تحفظ نتائجها في
       toolTrail فلا تُعاد أداة ناجحة عند إعادة إرسال الطلب. */
    // (النظام الجديد) لا حالة اكتشاف تدريجي تُصفّر — التسجيل المركزي يعلن المجموعة المتاحة كاملة كل دورة
    for (let attempt = 0; attempt < ctx.REQUEST_RETRY_BUDGET; attempt += 1) {
      ctx.streamTracker.start()
      let preparing = true
      let receivedContent = false
      let roundHadContent = false
      try {
        if (attempt > 0 && Date.now() - ctx.turnStartedAt > ctx.TURN_DEADLINE_MS) {
          settleStage(ctx, 
            emitStage(ctx, 
              'error_recovery',
              `retry budget: ${ctx.REQUEST_RETRY_BUDGET} resends or ${ctx.engineSettings.loopDeadlineMinutes}min wall clock reached`
            ),
            'failed'
          )
          ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
          break
        }
        ctx.providerContext = ctx.fallbackContext ?? ctx.requestContext
        ctx.attemptedContext = ctx.providerContext
        ctx.attemptedModel = ctx.fallbackModel ?? ctx.requestModel
        const prepared = await prepareFiles(ctx.sessionId, ctx.request)
        ctx.controller.signal.throwIfAborted()
        preparing = false
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        ctx.reply = { ...ctx.reply, latestReminder }
        updateReply(ctx.sessionId, ctx.reply)
        persist(ctx.sessionId)
        ctx.model = ctx.requestModel
        const consumeStream = async (
          events: AsyncGenerator<import('../../../api/types.js').MessageStreamEvent>
        ) => {
          const blockIndexes = new Map<number, number>()
          let flushedFirstContent = false
          let flushedFirstThinking = false
          let flushedFirstText = false
          for await (const event of events) {
            // No hidden filter: any reasoning the provider streams is real
            // output and stays in the reply. The request side owns turning
            // Thinking off; the stream never disguises what came back.
            receivedContent ||= event.type === 'content_block_start'
            /* R11 — أول محتوى فعلي بعد الانتظار يسوّي صف «Provider is busy»
                الواحد نجاحاً («استؤنف») — لحظة انتهاء الحلقة موثّقة من
                المصدر نفسه. */
            if (receivedContent && ctx.rateLimitStageId) {
              settleStage(ctx, ctx.rateLimitStageId, 'done', 'resumed after waiting out the rate limit')
              ctx.rateLimitStageId = ''
            }
            roundHadContent ||= event.type === 'content_block_start'
            if (event.type === 'content_block_delta' || event.type === 'content_block_start') {
              ctx.streamTracker.noteContentEvent()
            } else {
              ctx.streamTracker.noteFirstByte()
            }
            if (
              event.type === 'message_delta' &&
              (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
              event.delta.title?.trim() &&
              titleRequests.has(ctx.controller) &&
              !ctx.controller.signal.aborted &&
              !get().importingHistory
            ) {
              const title = event.delta.title.trim()
              updateSession(ctx.sessionId, (session) => (session.title ? session : { ...session, title }))
              titleRequests.delete(ctx.controller)
            }
            // R5 — لحام وصل الاستئناف: قبل إضافة أول بلوك نص جديد، التقط نص
            // الرسالة المتراكم (أساس المقارنة)؛ وبعده احجز هذا البلوك للحلاام.
            const seamTextBefore = seamClaimable ? getReplyText(ctx.reply) : ''
            const seamTextStart =
              seamClaimable &&
              event.type === 'content_block_start' &&
              event.content_block.type === 'text'
            const seamTextDelta =
              seamState !== null &&
              event.type === 'content_block_delta' &&
              event.delta.type === 'text_delta' &&
              blockIndexes.get(event.index) === seamState.replyIndex
            ctx.reply = applyEvent(ctx.reply, event, Date.now(), blockIndexes)
            // v3.2 — TTFT حقيقي منفصل: أول حرف مرئي لا ينتظر التفكير،
            // وأول رمز تفكير يُقاس وحده (null إن كان التفكير مغلقاً).
            if (event.type === 'content_block_delta') {
              if (event.delta.type === 'text_delta') {
                ctx.streamTracker.noteVisibleToken()
              } else if (event.delta.type === 'thinking_delta') {
                ctx.streamTracker.noteReasoningToken()
              }
            }
            if (seamTextStart) {
              seamClaimable = false
              const claimedIndex = blockIndexes.get(event.index)
              if (claimedIndex !== undefined) {
                seamState = { seam: createContinuationSeam(seamTextBefore), replyIndex: claimedIndex }
              }
            } else if (
              seamTextDelta &&
              seamState &&
              event.type === 'content_block_delta' &&
              event.delta.type === 'text_delta'
            ) {
              // دلالة استبدال: نص البلوك يُعاد تعيينه إلى النص بعد شطب أي
              // تكرار عند الملتقى (التقدير يُصحّح نفسه حتى لو نما التطابق).
              const display = continuationSeamDisplay(seamState.seam, event.delta.text)
              const seamBlock = ctx.reply.blocks[seamState.replyIndex]
              if (seamBlock && seamBlock.type === 'text') {
                ctx.reply = {
                  ...ctx.reply,
                  blocks: ctx.reply.blocks.map((block, index) =>
                    index === seamState!.replyIndex ? { ...block, text: display } : block
                  ),
                }
              }
            }
            const isFirstBlockStart = !flushedFirstContent && event.type === 'content_block_start'
            const isFirstThinkingDelta =
              !flushedFirstThinking &&
              event.type === 'content_block_delta' &&
              event.delta.type === 'thinking_delta' &&
              event.delta.thinking.length > 0
            const isFirstTextDelta =
              !flushedFirstText &&
              event.type === 'content_block_delta' &&
              event.delta.type === 'text_delta' &&
              event.delta.text.length > 0
            if (isFirstBlockStart || isFirstThinkingDelta || isFirstTextDelta || document.visibilityState === 'hidden') {
              if (event.type === 'content_block_start') flushedFirstContent = true
              if (isFirstThinkingDelta) flushedFirstThinking = true
              if (isFirstTextDelta) flushedFirstText = true
              flush(ctx)
            } else if (!ctx.frame) {
              ctx.frame = requestAnimationFrame(() => flush(ctx))
              // Safety fallback when rAF is throttled (background tab / heavy
              // layout): 16ms keeps live thinking/token streaming immediate.
              if (!ctx.flushFallbackTimer) {
                ctx.flushFallbackTimer = globalThis.setTimeout(() => {
                  ctx.flushFallbackTimer = 0
                  if (ctx.frame) {
                    flush(ctx)
                  }
                }, 16)
              }
            }
          }
          flush(ctx)
        }
        // (النظام الجديد) تعليمات الأدوات تُبنى من السجل المركزي حصرًا وتتطابق
        // مع الأدوات المُعلنة فعليًا — لا قوائم قدرة ولا وعود بأدوات غير معلنة.
        const autonomyPrompt =
          ctx.toolsEnabled && ctx.toolsOffered
            ? buildToolUseDirective(ctx.toolAvailability, ctx.toolScope)
            : undefined
        const declaredToolsRound1 =
          ctx.toolsEnabled && ctx.toolsOffered
            ? buildToolDeclarations(ctx.toolAvailability, ctx.toolScope)
            : []
        // Availability and scope stay fixed for the whole attempt, so the
        // declaration list built for the budget estimate is reused by every
        // engine round instead of reading the registry and settings again.
        let toolsDeclForRound: typeof declaredToolsRound1 | null = declaredToolsRound1
        const toolsReserveTokens = Math.ceil(estimateToolSpecsTokens(declaredToolsRound1) * 1.4)
        const modelWindow = (
          ctx.fallbackModel && ctx.fallbackProviderRecord
            ? getModelInfoIn(ctx.fallbackProviderRecord, ctx.fallbackModel)?.contextLength
            : getModelInfoIn(ctx.snapshotProviderRecord, ctx.model)?.contextLength
        ) ?? null
        const trailReserveTokens =
          ctx.toolsEnabled
            ? Math.floor(
                (modelWindow && modelWindow > 0 ? modelWindow : UNKNOWN_CONTEXT_WINDOW_TOKENS) *
                  ctx.contextWindowScale *
                  0.22
              )
            : 0
        const activeProviderRecord = ctx.fallbackProviderRecord ?? ctx.snapshotProviderRecord
        const activeModelId = ctx.fallbackModel ?? ctx.requestModel
        const activeReasoning = planReasoning({
          requested: ctx.reasoning.requested,
          effort: ctx.turnEffort,
          providerId: ctx.providerContext.id,
          providerKind: ctx.providerContext.kind,
          baseUrl: ctx.providerContext.baseUrl,
          model: getModelInfoIn(activeProviderRecord, activeModelId) ?? { id: activeModelId },
        })
        ctx.activeReasoning = activeReasoning
        const baseRequest = await buildOpenAIRequest(ctx.model, prepared.history, prepared.question, {
          prefix: prepared.prefix,
          reasoningContinuation,
          searchContext: prepared.prefix ? undefined : ctx.searchContext,
          reasoning: activeReasoning,
          autonomyPrompt,
          memoryContext: ctx.memoryContext ?? undefined,
          /* v3.8.1 — تعطيل «Auto-learn from chats» كان يخفي أيضاً كل مهارة
             تعلّمها التطبيق سابقاً (الحقن كان مقيّداً بالعلم نفسه). العلم يمنع
             الحفظ فقط (skill_save)؛ المهارات الموجودة تبقى تُطبَّق. والعدّ
             `uses` مرة واحدة لكل دورة لا لكل محاولة. */
          skillsContext: (() => {
            if (prepared.prefix || !remoteAllowed('skills')) return undefined
            const prompt = getSkillsPrompt(prepared.question.content, false)
            if (prompt && !ctx.skillsUseTracked) {
              ctx.skillsUseTracked = true
              bumpSkillUses(prepared.question.content)
            }
            return prompt ?? undefined
          })(),
          /* v0.7.4 — مهارة مثبّتة من لوحة «/»: توجيه أولوية صريح لهذه الجولة
             (جسم المهارة كامل في سجل المهارات داخل system prompt). */
          skillDirective: ctx.request.skill
            ? [
                `ACTIVE SKILL (user-selected this turn): "${ctx.request.skill.name}"`,
                'The user explicitly pinned this skill for this message. Follow this skill\'s playbook from the skill registry above with priority, and apply its rules to the whole reply. Do not mention this directive.',
              ].join('\n')
            : undefined,
          searchNotice: ctx.searchNotice,
          /* T2-#16 — نمط الرد الشخصي من إعداد واحد موحد */
          styleDirective: replyStyleDirective(useSettings.getState().replyStyle, prepared.question.content),
          /* T2-#17 — مفتاح خزن خلاصة auto-compact */
          sessionId: ctx.sessionId,
          toolsReserveTokens,
          trailReserveTokens,
          contextWindowScale: ctx.contextWindowScale,
          capabilityNote: runtimeCapabilityNote(declaredToolsRound1, ctx.toolsEnabled && ctx.toolsOffered),
        })
        while (true) {
          roundHadContent = false
          if (Date.now() - ctx.turnStartedAt > ctx.TURN_DEADLINE_MS) {
            settleStage(ctx, 
              emitStage(ctx, 'error_recovery', `wall clock limit reached (${ctx.engineSettings.loopDeadlineMinutes}min)`),
              'failed'
            )
            ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
            return
          }
          ctx.engineRound += 1
          const toolsDecl: typeof declaredToolsRound1 =
            toolsDeclForRound ??
            (ctx.toolsEnabled && ctx.toolsOffered
              ? buildToolDeclarations(ctx.toolAvailability, ctx.toolScope)
              : [])
          toolsDeclForRound = toolsDecl
          ctx.tools = toolsDecl
          if (ctx.engineSettings.contextCompaction && ctx.toolTrail.length > 0) {
            const contextLength = Math.floor(
              ((ctx.fallbackModel && ctx.fallbackProviderRecord
                ? getModelInfoIn(ctx.fallbackProviderRecord, ctx.fallbackModel)?.contextLength
                : getModelInfoIn(ctx.snapshotProviderRecord, ctx.model)?.contextLength
              ) ?? UNKNOWN_CONTEXT_WINDOW_TOKENS) * ctx.contextWindowScale
            )
            const budget = Math.floor((contextLength > 0 ? contextLength : UNKNOWN_CONTEXT_WINDOW_TOKENS) * 0.22)
            if (ctx.trailTokens.value > budget) {
              const compacted = compactToolTrail(ctx.toolTrail, budget)
              if (compacted.compacted) {
                resetTrail(ctx, compacted.trail)
              }
            }
          }
          /* R7 — السقف يُعاد حسابه للنموذج الفعلي (بعد أي fallback) من قدراته
             الحقيقية وسياق الطلب، لا من رقم ثابت مبني على النموذج الأصلي. */
          const budgetProvider =
            ctx.fallbackModel && ctx.fallbackProviderRecord
              ? ctx.fallbackProviderRecord
              : ctx.snapshotProviderRecord
          const budgetModelId = ctx.fallbackModel ?? baseRequest.model
          let openAIRequest = applyModelOutputBudget(
            {
              ...baseRequest,
              ...(ctx.fallbackModel ? { model: ctx.fallbackModel } : {}),
              messages:
                ctx.toolTrail.length > 0
                  ? [...baseRequest.messages, ...sanitizeTrailForModel(ctx.toolTrail)]
                  : baseRequest.messages,
              ...(ctx.tools.length > 0 ? { tools: ctx.tools, tool_choice: 'auto' as const } : {}),
            },
            {
              provider: budgetProvider,
              modelId: budgetModelId,
              modelInfo: getModelInfoIn(budgetProvider, budgetModelId),
              thinkingEnabled: activeReasoning.budgetReserve,
              effort: activeReasoning.effort ?? null,
            }
          )
          if (ctx.maxTokensStripped) {
            openAIRequest = stripTokenParameters(openAIRequest)
          }
          // Reasoning wire fields come from the one Reasoning Controller plan
          // (learned rejections already applied inside the planner). Nothing
          // is stripped ad hoc here.
          const finalModel = (openAIRequest as { model?: string }).model ?? ctx.requestModel
          ctx.sentReasoningEffort =
            typeof activeReasoning.wire.reasoning_effort === 'string'
              ? activeReasoning.wire.reasoning_effort
              : undefined
          setToolPhase(ctx.sessionId, 'streaming')
          // The new engine owns the model rounds and the tool rounds. It
          // emits `gemo.stream/1`; engineStream maps those events to the
          // reply model this store already renders.
          await consumeStream(
            engineStream(ctx, openAIRequest, { model: finalModel, reasoning: activeReasoning })
          )
          // R1 — تعلّم إيجابي: الجولة اكتملت بلا خطأ والمعاملة نجحت فعلاً →
          // وثّقها (واصلح أي وسم خشن قديم يقول العكس) كي لا تُجرَّب رفضاً
          // من جديد في الرسائل التالية، ولكي يبقى مفتاح Thinking متاحاً.
          if (
            ctx.sentReasoningEffort !== undefined &&
            !ctx.controller.signal.aborted
          ) {
            markEffortParamSupported(ctx.providerContext.id, finalModel)
            if (ctx.sentReasoningEffort === 'none') {
              markEffortValueSupported(ctx.providerContext.id, finalModel, 'none')
            }
          }
          // A successful request heals any earlier false "param unsupported"
          // receipt for the exact disable fields that were sent.
          if (!ctx.controller.signal.aborted) {
            for (const key of Object.keys(activeReasoning.wire)) {
              if (key === 'thinking' || key === 'enable_thinking') {
                markReasoningParamSupported(ctx.providerContext.id, finalModel, key)
              }
            }
          }
          // (النظام الجديد) لا بروتوكول نصي احتياطي: النموذج يستخدم استدعاءات
          // الأدوات الأصلية (tool_calls) الموثقة لدى MiniMax. تُنظّف الأسطر
          // المفرغة من نقاط التنسيق فقط.
          if (!ctx.controller.signal.aborted) {
            ctx.reply = {
              ...ctx.reply,
              blocks: ctx.reply.blocks
                .map((block) =>
                  block.type === 'text'
                    ? {
                        ...block,
                        text: block.text
                          .split('\n')
                          .filter((line) => !/^[*\u2022]{1,5}$/.test(line.trim()))
                          .join('\n'),
                      }
                    : block
                )
                .filter((block) => block.type !== 'text' || block.text.trim()),
            }
            flush(ctx)
          }

          // S6 — تدفق مبتور (EOF بلا finish_reason و بلا [DONE]):
          // لا يُعلن اكتمال، ولا تُنفّذ أدوات بمعاملات قد تكون مبتورة،
          // والنص الجزئي المستلم يبقى محفوظًا في البلوكات.
          if (!ctx.controller.signal.aborted && ctx.reply.stopReason === 'interrupted') {
            // v2.12 — a drop with partial text is the same truncation class as
            // 'max_tokens': resume from the partial (prefix seam) instead of
            // surfacing the error. The honest interrupted error only appears
            // when resumption is impossible (no continuable text, budget gone).
            const resumeAfterDrop = shouldAutoContinue({
              status: 'done',
              stopReason: ctx.reply.stopReason,
              prefix: ctx.reply.prefix,
              aborted: false,
              hasRenderable: hasRenderableContent(ctx.reply),
              hasReasoning: hasReasoning(ctx.reply),
              depth: ctx.request.autoContinueDepth ?? 0,
              canContinue: canContinueReply({ ...ctx.reply, status: 'done' }),
            })
            if (resumeAfterDrop) {
              autoContinue = { depth: (ctx.request.autoContinueDepth ?? 0) + 1 }
              ctx.reply = {
                ...ctx.reply,
                status: 'streaming',
                continuing: true,
                stopReason: undefined,
                stopDetails: undefined,
                error: undefined,
              }
            } else if (!hasRenderableContent(ctx.reply) && ctx.interruptedEmptyRetries < 1) {
              // v2.12 — platform-level kills (isolate eviction) can end the
              // stream during the thinking phase before any answer text
              // arrived. Nothing renderable was lost, so a single silent
              // retry of the same round is safe and beats a manual Retry.
              ctx.interruptedEmptyRetries += 1
              settleStage(
                ctx,
                emitStage(ctx, 'error_recovery', 'stream dropped before any answer text → retrying once silently'),
                'done'
              )
              ctx.reply = {
                ...ctx.reply,
                status: 'streaming',
                continuing: true,
                stopReason: undefined,
                stopDetails: undefined,
                error: undefined,
              }
              const survivedRetry = await waitWithAbort(400, ctx.controller.signal)
              if (!survivedRetry) {
                settleStoppedByAbort()
                break
              }
              attempt -= 1
              continue
            } else {
              ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
                kind: 'interrupted',
                message:
                  'The response stream ended without a completion signal (no finish_reason, no [DONE]). The partial reply is preserved.',
                localMessage: { key: 'errorResponseInterrupted' },
                retryable: true,
              })
            }
            break
          }

          if (ctx.toolsEnabled && !ctx.controller.signal.aborted) {
            settleStage(ctx, emitStage(ctx, 'final_response'), 'done')
          }
          break
        }
        if (ctx.toolsEnabled && ctx.toolSteps > 0 && !ctx.controller.signal.aborted) {
          settleStage(ctx, 
            emitStage(ctx, 
              'completion',
              `${ctx.toolSteps} tool step(s) · ${ctx.filesDelivered} file(s) delivered${
                ctx.independentVerificationIssues.length > 0
                  ? ` · ${ctx.independentVerificationIssues.length} verification issue(s)`
                  : ''
              }`
            ),
            ctx.independentVerificationIssues.length > 0 ? 'failed' : 'done',
            ctx.independentVerificationIssues.length > 0
              ? ctx.independentVerificationIssues.join(' | ').slice(0, 400)
              : undefined
          )
        }
        // Truncation is not an empty answer: when the stream stopped during
        // reasoning (no visible text yet) with finish_reason length/max_tokens,
        // resume from that reasoning before the empty-response check runs.
        // The old order resent the identical request twice and surfaced
        // `errorEmptyResponse`, losing the model's reasoning work.
        if (
          !autoContinue &&
          !ctx.controller.signal.aborted &&
          shouldAutoContinue({
            status: 'done',
            stopReason: ctx.reply.stopReason,
            prefix: ctx.reply.prefix,
            aborted: false,
            hasRenderable: hasRenderableContent(ctx.reply),
            hasReasoning: hasReasoning(ctx.reply),
            depth: ctx.request.autoContinueDepth ?? 0,
            canContinue: canContinueReply({ ...ctx.reply, status: 'done' }),
          })
        ) {
          autoContinue = { depth: (ctx.request.autoContinueDepth ?? 0) + 1 }
          ctx.reply = {
            ...ctx.reply,
            status: 'streaming',
            continuing: true,
            stopDetails: undefined,
            error: undefined,
          }
        }
        if (
          !autoContinue &&
          !ctx.controller.signal.aborted &&
          ctx.reply.stopReason !== 'refusal' &&
          !hasRenderableContent(ctx.reply)
        ) {
          if (ctx.emptyResponseRetries < 1) {
            ctx.emptyResponseRetries += 1
            const partialReasoning = getReplyReasoning(ctx.reply)
            settleStage(ctx, 
              emitStage(
                ctx,
                'error_recovery',
                partialReasoning
                  ? 'provider ended after reasoning only → continuing from its reasoning'
                  : 'provider returned an empty answer → retrying once'
              ),
              'done'
            )
            if (partialReasoning) {
              reasoningContinuation = {
                reasoning: partialReasoning,
                instruction: EMPTY_ANSWER_RECOVERY_INSTRUCTION,
              }
            }
            ctx.reply = {
              ...ctx.reply,
              status: 'streaming',
              stopReason: undefined,
              error: undefined,
              // Drop the retry scaffolding (process stages) so an empty turn
              // cannot look complete, but keep real reasoning and tool work.
              blocks: ctx.reply.blocks.filter(
                (block) => block.type === 'tool_step' || block.type === 'thinking'
              ),
            }
            flush(ctx)
            const survived = await waitWithAbort(900, ctx.controller.signal)
            if (!survived) {
              settleStoppedByAbort()
              break
            }
            attempt -= 1
            continue
          }
          ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
            kind: 'protocol',
            message: 'provider completed without producing any usable answer content',
            localMessage: { key: 'errorEmptyResponse' },
            retryable: true,
          })
          break
        }
        if (ctx.controller.signal.aborted && ctx.watchdogFired) {
          ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
            kind: 'timeout',
            message: 'engine stalled with no output for over 90s (watchdog)',
            localMessage: { key: 'errorStalledEngine' },
            retryable: true,
          })
          break
        }
        // S2 — قرار الاستمرار قبل التسوية النهائية: length ليس اكتمالًا،
        // فالرسالة تبقى streaming/continuing بلا صوت ولا إشعار بين الجولات.
        const notAborted = !ctx.controller.signal.aborted
        if (autoContinue) {
          // Continuation was already scheduled above (truncation, including
          // reasoning-only truncation): do not settle the reply as done.
        } else if (
          notAborted &&
          shouldAutoContinue({
            status: 'done',
            stopReason: ctx.reply.stopReason,
            prefix: ctx.reply.prefix,
            aborted: false,
            hasRenderable: hasRenderableContent(ctx.reply),
            hasReasoning: hasReasoning(ctx.reply),
            depth: ctx.request.autoContinueDepth ?? 0,
            canContinue: canContinueReply({ ...ctx.reply, status: 'done' }),
          })
        ) {
          autoContinue = { depth: (ctx.request.autoContinueDepth ?? 0) + 1 }
          ctx.reply = {
            ...ctx.reply,
            status: 'streaming',
            continuing: true,
            stopDetails: undefined,
            error: undefined,
          }
        } else {
          ctx.reply = settleReply(ctx.reply, ctx.controller.signal.aborted ? 'stopped' : 'done', Date.now())
        }
        if (!ctx.controller.signal.aborted) {
          try {
            const { recordChatCompletionOutcome } = await import('../../../providers/operationRegistry.js')
            recordChatCompletionOutcome(ctx.providerContext.id, ctx.model, { ok: true })
          } catch {
          }
          // R4 — دليل إيجابي مجاني من الطلب الحي: هذا المزود قابل للوصول
          // من هذا المتصفح الآن؛ تُغذي ذاكرة القابلية لقرارات fallback قادمة.
          markProviderReachable(ctx.providerContext.baseUrl)
        }
        if (titleRequests.has(ctx.controller) && !get().importingHistory) {
          titleRequests.delete(ctx.controller)
          void generateOpenAITitle(
            ctx.sessionId,
            ctx.providerContext,
            ctx.model,
            prepared.question,
            ctx.backgroundSignal
          )
        }
        break
      } catch (error) {
        if (ctx.controller.signal.aborted) {
          if (ctx.watchdogFired) {
            ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
              kind: 'timeout',
              message: error instanceof Error ? error.message : 'engine stalled (watchdog)',
              localMessage: { key: 'errorStalledEngine' },
              retryable: true,
            })
          } else {
            ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
          }
          break
        }
        if (preparing) {
          ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        if (error instanceof ApiError && isProviderRiskRejection(error)) {
          settleStage(ctx, emitStage(ctx, 'error_recovery', RISK_STAGE_NOTE), 'failed')
          ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: { key: 'replyRiskRejected' },
            retryable: false,
          })
          break
        }
        if (
          error instanceof ApiError &&
          error.status === 401 &&
          error.serverType === 'auth_session' &&
          !receivedContent &&
          !ctx.controller.signal.aborted &&
          ctx.sessionTokenRetries < 1
        ) {
          ctx.sessionTokenRetries += 1
          const recoveryId = emitStage(ctx, 
            'error_recovery',
            'session identity rejected → refreshing token and resending'
          )
          const freshToken = await refreshToken()
          if (!freshToken) {
            settleStage(ctx, recoveryId, 'failed', 'no signed-in identity to refresh')
            ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
              kind: error.kind,
              message: error.message,
              status: error.status,
              localMessage: { key: 'replySessionExpired' },
              retryable: false,
            })
            break
          }
          if ((ctx.fallbackContext ?? ctx.requestContext).id === GEMO_CLOUD_PROVIDER_ID) {
            ctx.fallbackContext = getProviderContext(ctx.snapshotProviderRecord)
          }
          settleStage(ctx, recoveryId, 'done', 'identity refreshed — resending')
          attempt -= 1
          continue
        }
        if (
          ctx.engineSettings.autoRetryRateLimit &&
          !receivedContent &&
          isRecoverableRateLimit(error)
        ) {
          /* v2.9.1 (request-lifecycle) — جهاز المزوّد الواحد: جلسة Gemo Cloud
             لا تُبدّل مزوّدًا أبدًا (لا يوجد بديل؛ والمزوّدات القديمة المخزّنة
             محليًا بقايا نصف ميتة تحرق وقت القناة في تحقيق قابلية واصلاع
             «switching provider» أمام المستخدم من أول رسالة). الانتظار
             الذكي على القناة نفسها هو التعافي الصحيح الوحيد. */
          if (
            !ctx.providerFallbackUsed &&
            ctx.engineSettings.allowProviderFallback &&
            ctx.requestContext.id !== GEMO_CLOUD_PROVIDER_ID
          ) {
            // R4 — التبديل لم يعد قفزة في الظلام: كل مرشح بديل يجب أن يثبت
            // أولًا أن *هذا المتصفح* يستطيع إتمام طلب chat/completions نحوه
            // (تحقيق حقيقي مخزّن، سقف 3 مرشحين). المزودات غير القابلة
            // للوصول تُتخطى بصورة صادقة، وإن لم يصلح أحد نبقى على المزود
            // الأصلي وننتظر الـrate limit بدل تحويله إلى «Network Error».
            const triedFallbackIds: string[] = []
            let fallbackSwitched = false
            for (
              let probeIndex = 0;
              probeIndex < REACHABILITY_MAX_PROBES_PER_DECISION && !ctx.controller.signal.aborted;
              probeIndex += 1
            ) {
              const currentId = ctx.fallbackContext?.id ?? getProviderContext().id
              const selection = selectFallback(
                useProviders
                  .getState()
                  .providers.filter((item) => item.kind === 'openai')
                  .map((item) => {
                    const dm = item.defaultModel ?? item.models.find((m) => isChatCapableModel(m))?.id ?? null
                    const model = item.models.find((m) => m.id === dm)
                    const caps = model ? getModelCapabilities(item as unknown as { id: string; kind: string; baseUrl?: string }, model) : undefined
                    // R4 — صحة حقيقية من ذاكرة القابلية: مزود علمنا أن
                    // المتصفح لا يصله الآن = cooldown، لا «healthy» مزيفة.
                    const cooldown = reachabilityCooldown(item.baseUrl)
                    return {
                      id: item.id,
                      label: item.name,
                      baseUrl: item.baseUrl,
                      apiKey: (item.apiKey ?? '').trim(),
                      defaultModel: dm,
                      health: (cooldown?.health ?? 'healthy') as 'healthy' | 'cooldown',
                      ...(cooldown?.cooldownUntil !== undefined ? { cooldownUntil: cooldown.cooldownUntil } : {}),
                      capabilities: caps
                        ? {
                            streaming: caps.streaming === 'supported',
                            // R4 — كان المفتاح «toolCalling» بينما العقد يقرأ
                            // «toolCalls»: بوابة متطلبات الأدوات لم تعمل قط.
                            toolCalls: caps.toolCalling === 'supported',
                            parallelToolCalls: caps.parallelToolCalls === 'supported',
                            vision: caps.vision === 'supported',
                            reasoning: caps.reasoning === 'supported',
                            contextWindow: caps.contextWindow ?? null,
                          }
                        : undefined,
                    }
                  }),
                currentId,
                {
                  needsStreaming: true,
                  needsToolCalls: ctx.request.tools === true,
                  excludedIds: triedFallbackIds,
                }
              )
              const candidate = selection.selected
                ? {
                    id: selection.selected.id,
                    label: selection.selected.label,
                    baseUrl: selection.selected.baseUrl,
                    apiKey: selection.selected.apiKey,
                    defaultModel: selection.selected.defaultModel,
                  }
                : null
              if (!candidate) {
                break
              }
              const providerRecord = useProviders.getState().providers.find((item) => item.id === candidate.id)
              if (!providerRecord) {
                triedFallbackIds.push(candidate.id)
                continue
              }
              const verdict = await ensureProviderReachability(candidate.baseUrl, {
                apiKey: candidate.apiKey,
                model: candidate.defaultModel,
                providerId: candidate.id,
                providerKind: providerRecord.kind,
                signal: ctx.controller.signal,
              })
              if (!verdict.reachable) {
                triedFallbackIds.push(candidate.id)
                settleStage(
                  ctx,
                  emitStage(
                    ctx,
                    'error_recovery',
                    `fallback "${candidate.label}" skipped — not reachable from this browser (${verdict.detail})`
                  ),
                  'failed'
                )
                continue
              }
              ctx.providerFallbackUsed = true
              ctx.fallbackContext = getProviderContext(providerRecord)
              ctx.fallbackModel = candidate.defaultModel
              ctx.fallbackProviderRecord = providerRecord
              const recoveryId = emitStage(
                ctx,
                'error_recovery',
                `rate limited → switching to provider "${candidate.label}"${ctx.fallbackModel ? ` (${ctx.fallbackModel})` : ''} (reachability verified)`
              )
              settleStage(ctx, recoveryId, 'done')
              showToast({
                key: 'providerFallbackNotice',
                params: { provider: candidate.label },
              })
              attempt -= 1
              fallbackSwitched = true
              break
            }
            if (fallbackSwitched) {
              continue
            }
            if (triedFallbackIds.length > 0 && !ctx.controller.signal.aborted) {
              settleStage(
                ctx,
                emitStage(
                  ctx,
                  'error_recovery',
                  'no alternative provider is reachable from this browser — staying on the current provider and waiting out the rate limit'
                ),
                'done'
              )
            }
          }
          if (ctx.rateLimitRetries < ctx.engineSettings.rateLimitMaxRetries) {
            ctx.rateLimitRetries += 1
            const info = readRateLimitInfo(error)
            const delay = computeBackoff(ctx.rateLimitRetries, info.retryAfterMs)
            const waitSeconds = Math.max(1, Math.round(delay / 1000))
            /* R11 (أمر «شوف مشكله تبع provider is busy..... تضخر صلح من عروق
                مشكله»): دمج صفوف الانتظار في صف واحد حي — أول 429 يفتح
                الصف، وكل إعادة داخل نفس الحلقة تحدّثه فحسب (لا تكديس
                «Provider is busy» فوق بعضها). الصف يُسوّى «done» عند أول
                وصول فعلي للمحتوى، أو «failed» عند الإلغاء/الاستنفاد. */
            if (!ctx.rateLimitStageId) {
              ctx.rateLimitStageId = emitStage(
                ctx,
                'error_recovery',
                `rate limit detected · waiting ${waitSeconds}s before retry ${ctx.rateLimitRetries}/${ctx.engineSettings.rateLimitMaxRetries}`
              )
            } else {
              updateStageDetail(
                ctx,
                ctx.rateLimitStageId,
                `rate limit persists · waiting ${waitSeconds}s before retry ${ctx.rateLimitRetries}/${ctx.engineSettings.rateLimitMaxRetries}`
              )
            }
            setToolPhase(ctx.sessionId, 'waiting')
            const survived = await waitWithAbort(delay, ctx.controller.signal)
            if (!survived) {
              settleStage(ctx, ctx.rateLimitStageId, 'failed', 'cancelled while waiting')
              ctx.rateLimitStageId = ''
              settleStoppedByAbort()
              break
            }
            attempt -= 1
            continue
          }
          if (ctx.rateLimitStageId) {
            settleStage(ctx, ctx.rateLimitStageId, 'failed', 'rate limit retries exhausted')
            ctx.rateLimitStageId = ''
          } else {
            settleStage(
              ctx,
              emitStage(ctx, 'error_recovery', 'rate limit retries exhausted'),
              'failed'
            )
          }
        }
        // R4 — فشل شبكة أثناء محاولة على مزود fallback: لا نستمر في قرع
        // نقطة لا يستطيع المتصفح الوصول إليها أصلًا. نعلّمها (ذاكرة
        // القابلية) ونعيد الجولة للمزود الأصلي الذي لم يُصبه سوى rate
        // limit قابل للانتظار — فكان الجذر يحوّل عابرًا إلى «Network Error»
        // دائم لأن سياق الـfallback لم يكن يُلغى أبدًا.
        if (
          ctx.fallbackContext &&
          !receivedContent &&
          !ctx.controller.signal.aborted &&
          error instanceof ApiError &&
          error.kind === 'network'
        ) {
          const failedLabel = ctx.fallbackProviderRecord?.name ?? ctx.fallbackContext.id
          markProviderUnreachable(ctx.fallbackContext.baseUrl, error.message)
          ctx.fallbackFailureNote = `Switched to provider "${failedLabel}" after a rate limit, but that provider is not reachable from this browser (its endpoint rejected the browser request before any response). Returned to the original provider.`
          ctx.fallbackContext = null
          ctx.fallbackModel = null
          ctx.fallbackProviderRecord = null
          ctx.networkRetries = 0
          settleStage(
            ctx,
            emitStage(
              ctx,
              'error_recovery',
              `fallback provider "${failedLabel}" is not reachable from this browser → returning to the original provider`
            ),
            'done'
          )
          attempt -= 1
          continue
        }
        if (
          ctx.engineSettings.networkAutoRetry &&
          ctx.engineSettings.networkMaxRetries > 0 &&
          !receivedContent &&
          !ctx.controller.signal.aborted &&
          isRecoverableNetworkError(error)
        ) {
          if (ctx.networkRetries < ctx.engineSettings.networkMaxRetries) {
            ctx.networkRetries += 1
            const offline = typeof navigator !== 'undefined' && !navigator.onLine
            const delay = computeBackoff(ctx.networkRetries)
            const waitSeconds = Math.max(1, Math.round(delay / 1000))
            const recoveryId = emitStage(ctx, 
              'error_recovery',
              `connection lost${offline ? ' (offline)' : ''} → reconnecting, retry ${ctx.networkRetries}/${ctx.engineSettings.networkMaxRetries} in ${waitSeconds}s`
            )
            setToolPhase(ctx.sessionId, 'waiting')
            const backOnline = await waitForOnline(ctx.controller.signal, 15_000)
            if (!backOnline) {
              settleStage(ctx, recoveryId, 'failed', 'cancelled while waiting to reconnect')
              settleStoppedByAbort()
              break
            }
            const survived = await waitWithAbort(delay, ctx.controller.signal)
            if (!survived) {
              settleStage(ctx, recoveryId, 'failed', 'cancelled while waiting')
              settleStoppedByAbort()
              break
            }
            settleStage(ctx, recoveryId, 'done', 'connection restored — resending')
            setToolPhase(ctx.sessionId, 'working')
            attempt -= 1
            continue
          }
          settleStage(ctx, 
            emitStage(ctx, 'error_recovery', `reconnect retries exhausted (${ctx.engineSettings.networkMaxRetries})`),
            'failed'
          )
        }
        if (!receivedContent && reuploadInvalidatedFiles(ctx.sessionId, ctx.request, error)) {
          ctx.fileRetryStartedAt ??= Date.now()
          if (Date.now() - ctx.fileRetryStartedAt <= FILE_RETRY_WINDOW_MS) {
            settleStage(ctx, emitStage(ctx, 'error_recovery', 'attachment invalidated → re-uploading and resending'), 'done')
            await waitForRetry(attempt, ctx.controller.signal)
            if (ctx.controller.signal.aborted) {
              settleStoppedByAbort()
              break
            }
            continue
          }
          settleStage(ctx, emitStage(ctx, 'error_recovery', 'attachment re-upload window exhausted'), 'failed')
        }
        if (
          !roundHadContent &&
          ctx.overflowShrinks < 2 &&
          error instanceof ApiError &&
          error.status === 400 &&
          isContextOverflowError(error)
        ) {
          ctx.overflowShrinks += 1
          ctx.contextWindowScale = Math.max(0.25, ctx.contextWindowScale / 2)
          settleStage(ctx, 
            emitStage(ctx, 
              'error_recovery',
              `context window overflow → shrinking window assumption to ${Math.round(ctx.contextWindowScale * 100)}% and resending`
            ),
            'done'
          )
          attempt -= 1
          continue
        }
        if (
          !receivedContent &&
          ctx.toolsOffered &&
          error instanceof ApiError &&
          isToolUnsupportedError({ status: error.status, message: error.message })
        ) {
          ctx.toolsOffered = false
          // تعلّمها للمزوّد+النموذج حتى لا تتكرر محاولة الأدوات المرفوضة كل جولة.
          setCapability(
            buildCapabilityKey({
              providerId: ctx.attemptedContext.id,
              modelId: ctx.attemptedModel,
              endpoint: 'chat.completions',
              capability: 'toolCalling',
            }),
            'unsupported',
            7 * 24 * 60 * 60 * 1000
          )
          const toollessDigest = summarizeTrailForToollessFallback(ctx.toolTrail)
          resetTrail(ctx, [])
          if (toollessDigest) {
            pushTrail(ctx, {
              role: 'user',
              content: [
                'TOOLS BECAME UNAVAILABLE: the provider rejected tool declarations, so this run continues without tools.',
                'Your previously completed tool work for this task (digest, newest last):',
                toollessDigest,
                'Treat these operations as already done — do NOT redo them. Deliver the best final result possible with what was already collected.',
              ].join('\n'),
            })
          }
          settleStage(ctx, emitStage(ctx, 'error_recovery', 'tools not supported → resending without tool declarations (work digest preserved)'), 'done')
          continue
        }
        const reasoningWireKeys = Object.keys(ctx.activeReasoning.wire)
        if (
          !receivedContent &&
          !ctx.effortRetried &&
          (ctx.turnEffort !== undefined || reasoningWireKeys.length > 0) &&
          isEffortRejected(error, {
            wire: ctx.activeReasoning.wire,
            effort: ctx.sentReasoningEffort,
          })
        ) {
          ctx.effortRetried = true
          ctx.turnEffort = undefined
          // R1 — تصنيف الرفض بدقة بدل الوسم الخشن الذي كان يقتل مفتاح Thinking
          // ويتكرر في كل رسالة (المسار القديم لا يمنع إرسال 'none' لاحقاً):
          // • رفض قيمة محددة («unknown variant `none`, expected …») → المعاملة
          //   مقبولة؛ نعلّم رفض القيمة فقط ونصلح أي وسم خشن سابق.
          // • رفض المعاملة كلها («Unsupported chat parameter») → الوسم الخشن
          //   الصحيح كما كان.
          const rejectedProviderId = ctx.attemptedContext.id
          const rejectedModel = ctx.attemptedModel
          const rejectedMessage = error instanceof ApiError ? error.message : ''
          const variantMatch = /unknown\s+variant\s+[`'"]?([a-z]+)[`'"]?/i.exec(rejectedMessage)
          const rejectedValue = variantMatch?.[1]?.toLowerCase() ?? undefined
          const valueListRejection =
            ctx.sentReasoningEffort !== undefined &&
            /must\s+be|expected\s+(?:one\s+of|values)|supported\s+values|allowed\s+values|invalid\s+value/i.test(
              rejectedMessage
            )
          if (ctx.sentReasoningEffort === undefined) {
            // Off / Auto: learn only the disable field that was actually sent.
            if (reasoningWireKeys.includes('thinking')) {
              markReasoningParamUnsupported(rejectedProviderId, rejectedModel, 'thinking')
            } else if (reasoningWireKeys.includes('enable_thinking')) {
              markReasoningParamUnsupported(rejectedProviderId, rejectedModel, 'enable_thinking')
            } else if (reasoningWireKeys.includes('reasoning_effort')) {
              markEffortValueUnsupported(rejectedProviderId, rejectedModel, 'none')
            } else {
              markEffortUnsupported(rejectedProviderId, rejectedModel)
            }
          } else if (rejectedValue && rejectedValue !== ctx.sentReasoningEffort) {
            markEffortValueUnsupported(rejectedProviderId, rejectedModel, rejectedValue)
          } else if (rejectedValue || valueListRejection) {
            // The provider rejected the sent effort value (e.g. DeepSeek V4.1:
            // low/high/xhigh/max/integer): learn the value without killing the
            // whole effort parameter.
            markEffortValueUnsupported(rejectedProviderId, rejectedModel, ctx.sentReasoningEffort)
            markEffortParamSupported(rejectedProviderId, rejectedModel)
          } else {
            markEffortUnsupported(rejectedProviderId, rejectedModel)
          }
          notifySystem({ key: 'notificationEffortDisabled' }, null)
          settleStage(ctx, emitStage(ctx, 'error_recovery', 'reasoning_effort rejected → resending without it'), 'done')
          continue
        }
        if (!receivedContent && !ctx.maxTokensRetried && isMaxTokensRejected(error)) {
          ctx.maxTokensRetried = true
          ctx.maxTokensStripped = true
          // R7 — تعلّم الحد الذي ذكره المزوّد فعلاً (إن ذكره) حتى لا يتكرر الرفض
          // مع هذا النموذج بعد إعادة تحميل الصفحة، وحتى لا نرسل رقماً أكبر مجدداً.
          const statedLimit =
            error instanceof ApiError ? parseStatedOutputLimit(error.message) : null
          if (statedLimit) {
            learnOutputLimit(ctx.attemptedContext.id, ctx.attemptedModel, statedLimit)
          }
          settleStage(ctx, emitStage(ctx, 'error_recovery', 'max_tokens rejected → resending without it'), 'done')
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted') {
          // S6 — الانقطاع انقطاع حتى لو وصل stopReason من جولة سابقة:
          // النص الجزئي يبقى والحالة interrupted قابلة لإعادة المحاولة.
          ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
            kind: 'interrupted',
            message: error.message || 'The response stream was interrupted.',
            localMessage: { key: 'errorResponseInterrupted' },
            retryable: true,
          })
        } else if (error instanceof ApiError) {
          const quotaExceeded = /quota[_ ]?exceeded/i.test(error.message ?? '')
          try {
            const { recordChatCompletionOutcome } = await import('../../../providers/operationRegistry.js')
            recordChatCompletionOutcome(ctx.attemptedContext.id, ctx.attemptedModel, {
              ok: false,
              status: error.status,
              message: error.message ?? null,
            })
          } catch {
          }
          // R4 — رسالة الخطأ الشبكي النهائية تروي القصة كاملة بصدق، لا
          // «Network Error» مجردة: (1) إن حدث تبديل fallback ثم فشل، يظهر
          // سبب التبديل ونتيجته؛ (2) إن كان المزود نفسه أجاب هذا النموذج
          // سابقًا والجهاز متصل، فالأرجح استجابة محجوبة غير قابلة للقراءة
          // (غالبًا rate limit من الحافة) لا انقطاعًا حقيقيًا.
          let honestNetworkNote: string | null = null
          if (error.kind === 'network') {
            if (ctx.fallbackFailureNote) {
              honestNetworkNote = ctx.fallbackFailureNote
            } else {
              const online = typeof navigator === 'undefined' || navigator.onLine
              if (online) {
                try {
                  const { effectiveOperationRecord, operationRegistrySnapshot } = await import(
                    '../../../providers/operationRegistry.js'
                  )
                  const snapshot = operationRegistrySnapshot()
                  const proven = effectiveOperationRecord(
                    snapshot.records,
                    ctx.requestContext.id,
                    ctx.requestModel,
                    'chat.completion',
                    snapshot.now
                  )
                  if (proven?.status === 'supported') {
                    honestNetworkNote =
                      'This provider answered this model earlier in this workspace, so the connection path itself works — a blocked or unreadable response (often an edge rate limit the browser cannot read) is more likely than a true network outage. Waiting a moment and retrying usually resolves it.'
                  }
                } catch {
                }
              }
            }
          }
          ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
            kind: error.kind,
            message: honestNetworkNote ? `${honestNetworkNote} Underlying failure: ${error.message}` : error.message,
            status: error.status,
            serverType: error.serverType,
            localMessage:
              error.localMessage ??
              (quotaExceeded
                ? { key: 'errorQuotaExceeded' }
                : error.serverType === 'auth_session'
                  ? { key: 'replySessionExpired' }
                  : undefined),
            retryable: quotaExceeded ? false : isRetryableApiError(error),
          })
        } else {
          ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
  // The visible turn is over: background work may enter the lane again.
  ctx.endMainTurn()
  globalThis.clearInterval(ctx.turnWatchdog)
  titleRequests.delete(ctx.controller)
  streamFlushes.delete(ctx.sessionId)
  cancelAnimationFrame(ctx.frame)
  recordStreamMetrics(
    ctx.streamTracker.finish(
      ctx.controller.signal.aborted ? 'cancelled' : ctx.reply.status === 'error' ? 'error' : 'done',
      {
        finalUsage:
          ctx.reply.usage && ctx.reply.usage.input_tokens !== undefined
            ? {
                inputTokens: ctx.reply.usage.input_tokens,
                outputTokens: ctx.reply.usage.output_tokens ?? 0,
                cacheReadTokens: ctx.reply.usage.cache_read_input_tokens,
                reasoningTokens: ctx.reply.usage.reasoning_tokens,
              }
            : undefined,
        errorKind: ctx.reply.error?.kind,
      }
    )
  )
  ctx.reply = {
    ...ctx.reply,
    blocks: ctx.reply.blocks.map((block) => {
      if (block.type !== 'process_stage' || block.status !== 'active') {
        return block
      }
      return {
        ...block,
        status: 'failed' as const,
        ...(block.detail ? {} : { detail: ctx.reply.status === 'stopped' ? 'cancelled by user' : 'interrupted' }),
        endedAt: Date.now(),
      }
    }),
  }
  const finalReason: ToolRunReason =
    ctx.reply.status === 'done'
      ? 'completed'
      : ctx.reply.status === 'stopped'
        ? 'user_cancelled'
        : ctx.reply.error
          ? mapErrorToReason(ctx.reply.error)
          : 'interrupted'
  if (!autoContinue) {
    // S2 — تسوية الحالة النهائية تتخطى جولات الاستمرار: الدور لم ينتهِ بعد.
    ctx.reply = {
      ...ctx.reply,
      blocks: ctx.reply.blocks.map((block) => {
        if (block.type !== 'research_progress' || block.phase === 'done' || block.phase === 'failed') {
          return block
        }
        if (ctx.reply.status === 'done') {
          return { ...block, phase: 'done' as const, endedAt: Date.now() }
        }
        if (ctx.reply.status === 'stopped') {
          return { ...block, phase: 'failed' as const, endedAt: Date.now(), reason: 'user_cancelled' }
        }
        return { ...block, phase: 'failed' as const, endedAt: Date.now(), reason: finalReason }
      }),
    }
    settleToolPhase(
      ctx.sessionId,
      ctx.reply.status === 'done' ? 'done' : ctx.reply.status === 'stopped' ? 'idle' : 'blocked',
      finalReason
    )
  }
  /* v3.3 — ذاكرة الجلسة الجديدة: كل رد مكتمل يُحدّث سجل جلسته (العنوان وآخر
     الأسئلة وخلاصة الرد) لتُسترجع في الجلسات القادمة. أُزيل الاستخراج النمطي
     القديم (جمل/عناوين) — البنك يُغذّى فقط بمستخرج النموذج في extract.ts. */
  if (
    ctx.engineSettings.memoryEnabled &&
    remoteAllowed('memory') &&
    (ctx.reply.status === 'done' || ctx.reply.status === 'stopped') &&
    !ctx.controller.signal.aborted
  ) {
    const settled = getSession(ctx.sessionId)
    if (settled) {
      recordSessionRecap(settled)
    }
  }
  if (ctx.engineSettings.memoryEnabled && remoteAllowed('memory') && ctx.reply.status === 'done' && !ctx.request.prefix) {
    const userText = ctx.request.question.content
    const assistantText = ctx.reply.blocks
      .filter((block) => block.type === 'text' && !block.isTemplate && !block.isDelivery)
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n')
    /* v3.8.1 — الاستخلاص كان يُرسل إلى المزوّد «النشط» الآن مع معرّف النموذج
       الذي طُلب أصلاً؛ إن بدّل التطبيق المزوّد (fallback) أو بدّله المستخدم
       أثناء الدورة، كان الطلب يذهب بنموذج غير موجود عند ذلك المزوّد (404)
       ويُبتلع الخطأ فلا تُحفظ ذاكرة تلك الدورة أبداً. الآن يُستخدم المزوّد
       والنموذج اللذان أجابا فعلاً. */
    const extractionContext = ctx.attemptedContext ?? getProviderContext()
    const extractionModel = ctx.attemptedModel ?? ctx.requestModel
    extractionTurnCounter += 1
    const extractionDue =
      extractionTurnCounter % 2 === 0 || userText.trim().length >= 240
    if (extractionDue && userText.trim().length >= 12) {
      const targetReplyId = ctx.reply.id
      const targetSessionId = ctx.sessionId
      void extractAndStoreMemories(
        extractionContext,
        extractionModel,
        userText,
        assistantText,
        ctx.backgroundSignal
      ).then((savedCount) => {
        if (savedCount <= 0) {
          return
        }
        const liveSession = getSession(targetSessionId)
        const liveReply = liveSession?.messages.find(
          (msg) => msg.id === targetReplyId && msg.role === 'assistant'
        )
        if (!liveReply || liveReply.role !== 'assistant') {
          return
        }
        const prevCount = liveReply.memorySaved?.count ?? 0
        updateReply(targetSessionId, {
          ...liveReply,
          memorySaved: {
            count: prevCount + savedCount,
            at: Date.now(),
          },
        })
        persist(targetSessionId)
      })
    }
  }
  const toolMemorySavedCount = (ctx.reply.toolTrace ?? []).filter(
    (entry) => entry.tool === 'save_memory' && entry.status === 'done'
  ).length
  if (toolMemorySavedCount > 0 && !ctx.reply.memorySaved) {
    ctx.reply = {
      ...ctx.reply,
      memorySaved: {
        count: toolMemorySavedCount,
        at: Date.now(),
      },
    }
  }
  if (!autoContinue) {
    // S2 — جولة استمرار: لا نوقّف المنتظرين ولا نغيل صوت النهاية ولا
    // نرفع الستريمر من streaming — الرسالة نفسها ستستأنف بعد قليل.
    const waiter = replyWaiters.get(ctx.reply.id)
    if (waiter) {
      replyWaiters.delete(ctx.reply.id)
      waiter(ctx.reply.status)
    }
  }
  updateReply(ctx.sessionId, ctx.reply)
  if (ctx.reply.status === 'done' || ctx.reply.status === 'stopped') {
    playSound('reply')
  } else if (ctx.reply.status === 'error') {
    playSound('error')
  }
  if (ctx.reply.status === 'done') {
    const text = ctx.reply.blocks
      .filter((block) => block.type === 'text' && !block.isTemplate)
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n\n')
      .trim()
    if (text) {
      // P2 — كاشف الادعاءات: تحذير تحت الرد فقط، بلا أي طلب نموذج بعد
      // اكتمال الرد. جولة التصحيح الصامتة القديمة كانت تُطيل إنهاء الرسالة
      // (طلب كامل إضافي) وتُعيد كتابة نص ظهر للمستخدم — أُزيلت من الجذر.
      try {
        const claimFlags = detectFalseClaims(text, {
          executedTools: ctx.executedTools,
          deliveredFiles: ctx.deliveredFileBlocks.length,
        })
        if (claimFlags.length > 0) {
          ctx.reply = { ...ctx.reply, claimFlags }
          updateReply(ctx.sessionId, ctx.reply)
        }
      } catch {
        // الكاشف لا يكسر الرد أبداً
      }
    }
  }
  // R8 — حجز الجولة: النجاح يثبّت الاستهلاك مرة واحدة، والإلغاء أو الخطأ يحرر
  // الحجز بلا استهلاك. لا يمس البث: يعمل بعد استقرار الرد فقط.
  if (hasActiveTurn(ctx.sessionId)) {
    const settledUsage = ctx.reply.usage
    if ((ctx.reply.status === 'done' || ctx.reply.status === 'stopped') && settledUsage) {
      settleTurn(
        ctx.sessionId,
        (settledUsage.input_tokens ?? 0) + (settledUsage.output_tokens ?? 0)
      )
    } else {
      releaseTurn(ctx.sessionId)
    }
  }
  if (
    ctx.reply.usage &&
    (ctx.reply.status === 'done' || ctx.reply.status === 'stopped' || autoContinue)
  ) {
    // S2 — استخدام كل جولة استمرار يُسجّل لحظته (طلب مزوّد مستقل)،
    // والإشعارات والأصوات تبقى للجولة النهائية فقط.
    recordUsage(
      ctx.requestContext,
      ctx.requestModel,
      getModelInfoIn(ctx.snapshotProviderRecord, ctx.requestModel),
      ctx.reply.usage,
      ctx.sessionId,
      { requestId: ctx.streamTracker.requestId }
    )
  }
  notifyReplySettled(ctx.sessionId, ctx.reply)
  notifyReplyError(ctx.reply)
  if (!autoContinue) {
    // S2 — الجلسة تبقى في وضع streaming بين جولات الاستمرار حتى لا
    // تظهر لحظة "مكتمل" بين الجولات ولا يُطبّق قائمة الإرسال مبكرًا.
    set((state) => {
      if (state.streaming[ctx.sessionId] !== ctx.controller) {
        return state
      }
      return {
        streaming: Object.fromEntries(
          Object.entries(state.streaming).filter(([id]) => id !== ctx.sessionId)
        ),
      }
    })
  }
  if (get().streaming[ctx.sessionId] === undefined) {
    clearStreamPulse(ctx.sessionId)
  }
  if (get().streaming[ctx.sessionId] === undefined) {
    dequeueQueuedSend(ctx.sessionId)
  }
  persist(ctx.sessionId)
  // R5-TTFT — التحميل الاستباقي لخلاصة الضغط بعد استقرار الرد: الجولات
  // التي سيقصّها الطلب القادم (تنبؤ صرف بنفس صيغة مسار الطلب) تُلخَّص
  // الآن في الخلفية (maxWaitMs: 0) فيجد الطلب القادم الخلاصة في الكاش
  // فوراً بدل نداء نموذج كامل يحبس أول كلمة على المسار الحرج.
  // تُتخطى جولات الاستمرار (نفس الرسالة تستقر مرة واحدة في النهاية).
  if (
    ctx.reply.status === 'done' &&
    ctx.engineSettings.autoCompact &&
    remoteAllowed('auto_compact') &&
    !ctx.request.prefix &&
    !ctx.controller.signal.aborted &&
    !get().importingHistory
  ) {
    const settledSession = getSession(ctx.sessionId)
    if (settledSession) {
      const visible = getVisibleMessages(settledSession)
      const allRounds = toRounds(visible)
      let lastCompactedRounds = 0
      for (const msg of visible) {
        if (msg.role === 'assistant' && msg.compacted && msg.compacted.rounds > lastCompactedRounds) {
          lastCompactedRounds = msg.compacted.rounds
        }
      }
      const milestoneDue = shouldAutoCompactAtRound(allRounds.length, lastCompactedRounds)
      if (milestoneDue) {
        const targetReplyId = ctx.reply.id
        const targetSessionId = ctx.sessionId
        const liveReply = settledSession.messages.find(
          (msg) => msg.id === targetReplyId && msg.role === 'assistant'
        )
        if (liveReply && liveReply.role === 'assistant' && !liveReply.compacted) {
          updateReply(targetSessionId, {
            ...liveReply,
            compacted: {
              rounds: allRounds.length,
              at: Date.now(),
            },
          })
          persist(targetSessionId)
        }
      }

      const predictedOmitted = predictNextOmittedRounds({
        history: visible,
        contextTokens:
          getModelInfoIn(ctx.snapshotProviderRecord, ctx.requestModel)?.contextLength ?? null,
        lean: true,
        reserveTokens: 0,
        // تقدير ثابت لحجم رسالة النظام: في وضع lean يسود سقف الـ8 جولات
        // على قرار القص، فالتقدير لا يغيّر التنبؤ في النطاق السائد.
        systemPromptTokens: 3200,
      })
      const roundsToCompact =
        predictedOmitted.length > 0
          ? predictedOmitted
          : milestoneDue
            ? allRounds.slice(0, Math.max(1, allRounds.length - 2))
            : []
      if (roundsToCompact.length > 0) {
        const compactReasoning = offReasoningWire(ctx.providerContext, ctx.requestModel)
        const targetReplyId = ctx.reply.id
        const targetSessionId = ctx.sessionId
        void ensureAutoCompactSummary(
          targetSessionId,
          roundsToCompact,
          (context, request, signal) =>
            completeTextPatient(
              context,
              {
                ...request,
                ...(Object.keys(compactReasoning).length > 0 ? { reasoning: compactReasoning } : {}),
              },
              signal ?? currentBackgroundSignal()
            ),
          ctx.providerContext,
          ctx.requestModel,
          ctx.backgroundSignal,
          milestoneDue
            ? {
                maxWaitMs: 0,
                onStored: (summary) => {
                  const liveSession = getSession(targetSessionId)
                  const liveReply = liveSession?.messages.find(
                    (msg) => msg.id === targetReplyId && msg.role === 'assistant'
                  )
                  if (!liveReply || liveReply.role !== 'assistant' || !liveReply.compacted) {
                    return
                  }
                  updateReply(targetSessionId, {
                    ...liveReply,
                    compacted: {
                      ...liveReply.compacted,
                      summary,
                    },
                  })
                  persist(targetSessionId)
                },
              }
            : { maxWaitMs: 0 }
        )
      }
    }
  }
  if (autoContinue) {
    // S2 — جولة الاستمرار مجدولة: نفس الرسالة (نفس id) تُستكمل، المعرفات
    // محفوظة، والدمج بلا تكرار/فقد. القرار حُسب من shouldAutoContinue الصرف.
    const depth = autoContinue.depth
    const cancelScheduledContinuation = () => {
      if (get().streaming[ctx.sessionId] !== ctx.controller) {
        return
      }
      ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
      updateReply(ctx.sessionId, ctx.reply)
      set((state) => ({
        streaming: Object.fromEntries(
          Object.entries(state.streaming).filter(([id]) => id !== ctx.sessionId)
        ),
      }))
      settleToolPhase(
        ctx.sessionId,
        'idle',
        ctx.controller.signal.aborted ? 'user_cancelled' : 'interrupted'
      )
      clearStreamPulse(ctx.sessionId)
      dequeueQueuedSend(ctx.sessionId)
      persist(ctx.sessionId)
    }
    window.setTimeout(() => {
      if (
        deletingSessions.has(ctx.sessionId) ||
        !getSession(ctx.sessionId)
      ) {
        /* v3.8.1 — حذف جلسة خلال فجوة الاستمرار (350ms) كان يعلق الحذف إلى
           الأبد: removeSessionData ينتظر waitForIdle، وهذا الفرع كان يعود بلا
           إزالة المتحكم من streaming. نفس تسوية الإلغاء تُفرغ الفتحة فيكتمل
           الحذف. */
        cancelScheduledContinuation()
        return
      }
      // إيقاف المستخدم أو إجهاض المراقب خلال فجوة الجدولة: الجولة الملغاة
      // تُسوَّى "stopped" ولا يُستأنف شيء — الرد لا يعلق streaming أبدًا.
      if (ctx.controller.signal.aborted) {
        cancelScheduledContinuation()
        return
      }
      // E-fix — جولة الاستمرار تقرأ حالة الفرع الحية لحظة إطلاقها، لا لقطة
      // بداية الطلب: تعديل/حذف رسالة أو تبديل فرع خلال نافذة الجدولة ينعكس
      // على الجولة التالية؛ اختفاء السؤال من الفرع الحي يلغي الاستمرار.
      const liveRound = resolveLiveRoundRequest(getSession(ctx.sessionId), ctx.request)
      if (!liveRound) {
        cancelScheduledContinuation()
        return
      }
      void streamReply(
        ctx.sessionId,
        {
          ...ctx.reply,
          status: 'pending',
          continuing: undefined,
          stopReason: undefined,
          stopDetails: undefined,
          error: undefined,
        },
        {
          history: liveRound.history,
          question: liveRound.question,
          prefix: ctx.reply,
          ...(ctx.request.tools === true ? { tools: true } : {}),
          autoContinueDepth: depth,
        }
      )
    }, AUTO_CONTINUE_DELAY_MS)
  }
  }
}
