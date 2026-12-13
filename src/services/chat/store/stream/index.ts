let extractionTurnCounter = 0

import { ApiError } from '../../../api/client.js'
import type { AgentToolCall } from '../../../api/types.js'
import { completeText, streamOpenAIMessage } from '../../../api/openai.js'
import { isContextOverflowError, isRetryableApiError } from '../../../api/errors.js'
import { isProviderRiskRejection, RISK_STAGE_NOTE } from '../../../api/riskRejection.js'
import { hasImageIntent } from '../../../search/webSearch.js'
import { prepareImagePrompt } from '../../imagePromptClean.js'
import { canGenerateImage, refreshImageQuota } from '../../imageQuota.js'
import { buildClaimCorrectionMessages, detectFalseClaims, isClaimCorrectionAcceptable, type ClaimEvidence, type ClaimFlag } from '../../../policy/responsePolicy.js'
import { finishLiveProjectBuild } from '../../../preview/webProjectState.js'
import { buildThreeDPrompt } from '../../threeD.js'
import { describeUploadError } from '../../../attachments.js'
import { showToast } from '../../../../components/base/toastState.js'
import { useSettings } from '../../../settings.js'
import { playSound } from '../../../sounds.js'
import { getModelInfoIn, getProviderContext, GEMO_CLOUD_PROVIDER_ID, resolveImageGen, useProviders, type ImageGenTarget } from '../../../providers/store.js'
import { refreshToken } from '../../../auth/store.js'
import { isChatCapableModel, validateOperation } from '../../../providers/modelModality.js'
import { getModelCapabilities } from '../../../providers/capabilityRegistry.js'
import { markEffortParamSupported, markEffortUnsupported, markEffortValueSupported, markEffortValueUnsupported, isEffortUnsupported, isEffortValueSupported } from '../../../providers/capabilities.js'
import { buildToolDeclarations } from '../../../tools/core/registry.js'
import { buildToolUseDirective } from '../../../tools/core/prompt.js'
import { generateChatImage } from '../../../tools/core/imagePipeline.js'
import { estimateTextTokens, estimateToolSpecsTokens } from '../../../tools/tokenEstimate.js'
import { recordStreamMetrics } from '../../../tools/streamingMetrics.js'
import { getSkillsPrompt } from '../../../tools/skills.js'
import { settleAgentPhase, setAgentPhase } from '../../../tools/runtime.js'
import type { AgentReason } from '../../../tools/types.js'
import { AUTO_CONTINUE_DELAY_MS, shouldAutoContinue } from '../streamPhases.js'
import { extractFromAssistantReply, extractFromUserMessage } from '../../../memory/store.js'
import { extractAndStoreMemories } from '../../../memory/extract.js'
import { clearCheckpoint, markCheckpointConsumed } from '../../../tools/checkpoints.js'
import { computeBackoff, isRecoverableNetworkError, isRecoverableRateLimit, readRateLimitInfo, waitForOnline, waitWithAbort } from '../../../tools/recovery.js'
import { selectFallback } from '../../../providers/fallbackSelection.js'
import {
  REACHABILITY_MAX_PROBES_PER_DECISION,
  ensureProviderReachability,
  markProviderReachable,
  markProviderUnreachable,
  reachabilityCooldown,
} from '../../../providers/reachability.js'
import { compactAgentTrail, sanitizeTrailForResume, summarizeTrailForToollessFallback, trimTrailToSafeBoundary } from '../../../tools/contextCompact.js'
import { UNKNOWN_CONTEXT_WINDOW_TOKENS } from '../../openaiRequest.js'
import { ensureAutoCompactSummary } from '../../autoCompact.js'
import { predictNextOmittedRounds } from '../../autoCompactPrefetch.js'
import { getVisibleMessages } from '../../branches.js'
import { continuationSeamDisplay, createContinuationSeam, type ContinuationSeam } from '../../continuationSeam.js'
import { bumpEngineCounter } from '../../../tools/toolDiagnostics.js'
import { extractDeliveryFiles } from '../../fileDelivery.js'
import { notifySystem } from '../../../notifications/store.js'
import { recordUsage } from '../../../usage/store.js'
import { hasActiveTurn, releaseTurn, settleTurn } from '../../../tokens/requestGuard.js'
import { applyEvent, canContinueReply, getReplyText, hasRenderableContent, settleReply } from '../../reply.js'
import { replyStyleDirective } from '../../replyStyle.js'
import { dequeueQueuedSend } from '../sendQueue.js'
import { createLatestReminder } from '../../latestReminder.js'
import type { AssistantMessage } from '../../types.js'
import { clearStreamPulse, deletingSessions, get, getSession, persist, replyWaiters, set, streamFlushes, titleRequests, toolCallHash, updateReply, updateSession } from '../core.js'
import { applyModelOutputBudget, buildOpenAIRequest, generateOpenAITitle, isEffortRejected, isMaxTokensRejected, mapErrorToReason, notifyReplyError, notifyReplySettled, prepareFiles, reuploadInvalidatedFiles, runtimeCapabilityNote, waitForRetry, FILE_RETRY_WINDOW_MS, type Request } from '../engine.js'
import { stripTokenParameters } from '../../../tokens/requestParams.js'
import { learnOutputLimit, parseStatedOutputLimit } from '../../../tokens/registry.js'
import {
  createTurnContext,
  emitStage,
  flush,
  pushTrail,
  resetTrail,
  saveLoopCheckpoint,
  settleStage,
  updateStageDetail,
  IMAGE_KEYWORD_FALLBACK_RE,
  rememberTraced,
  type TurnState,
} from './context.js'
import { resolveLiveRoundRequest } from './continueRound.js'
import { runResearchPhase } from './research.js'
import { runToolBatches } from './tools.js'

// P2 — جسر التصحيح: الكاشف لم يبقَ تحذيرًا بعد الفوات فحسب؛ عند رصد ادعاء
// غير منفّذ في الرد النهائي، جولة تصحيح صامتة واحدة (بلا أدوات، حرارة 0،
// مهلة 30 ثانية) تُعيد صياغة الأجزاء المعنية بصدق قبل تسليم الرد النهائي.
// claimCorrection يبوّب الجسر وmaxAutoFixRounds>0 شرط تشغيله؛ أي فشل أو
// ناتج لا يجتاز فحص القبول يعيد المسار القديم (تحذير تحت الرد) بلا تغيير النص.
const CLAIM_CORRECTION_TIMEOUT_MS = 30_000

const maybeCorrectFalseClaims = async (
  ctx: TurnState,
  text: string,
  flags: ClaimFlag[],
  evidence: ClaimEvidence
): Promise<string | null> => {
  if (!ctx.engineSettings.claimCorrection || ctx.engineSettings.maxAutoFixRounds <= 0) {
    return null
  }
  if (ctx.controller.signal.aborted) {
    return null
  }
  // تصحيح موضعي آمن فقط: رد نصي واحد متصل؛ تعدد القطع النصية أو القوالب
  // يعود للمسار القديم (التحذير) — لا نلمح بنية الرد بجولة إعادة كتابة.
  const textBlocks = ctx.reply.blocks.filter((block) => block.type === 'text' && !block.isTemplate)
  if (textBlocks.length !== 1) {
    return null
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CLAIM_CORRECTION_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  ctx.controller.signal.addEventListener('abort', onAbort, { once: true })
  try {
    const raw = await completeText(
      ctx.providerContext,
      {
        model: ctx.attemptedModel ?? ctx.requestModel,
        messages: buildClaimCorrectionMessages(text, flags),
        temperature: 0,
        // حد أدنى 2048: نماذج الاستدلال تحرق توكنات تفكير قبل المحتوى —
        // سقف أقل يعيد نصًا فارغًا فيُلغى الجسر بصمت رغم وجوده.
        max_tokens: Math.min(8192, Math.max(2048, estimateTextTokens(text) * 2)),
      },
      controller.signal
    )
    if (!raw || !raw.trim()) {
      return null
    }
    const verdict = isClaimCorrectionAcceptable(text, raw, evidence, flags.length)
    return verdict.acceptable ? raw.trim() : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    ctx.controller.signal.removeEventListener('abort', onAbort)
  }
}

export const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const ctx = await createTurnContext(sessionId, initial, request)
  // S2 — خطة جولة الاستمرار التلقائي (إن وجدت): تُحسب قبل التسوية النهائية
  // حتى لا يُعلن اكتمال المساعد ولا يُشغّل صوت النهاية بين الجولات.
  let autoContinue: { depth: number } | null = null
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
    if (ctx.request.resume) {
      resetTrail(ctx, sanitizeTrailForResume(trimTrailToSafeBoundary(ctx.request.resume.agentTrail, 80)))
      ctx.agentSteps = ctx.request.resume.completedSteps
      ctx.filesDelivered = ctx.request.resume.filesDelivered
      markCheckpointConsumed(ctx.sessionId)
      pushTrail(ctx, {
        role: 'user',
        content:
          ctx.request.resume.resumeNote ??
          'Task resumed from the last checkpoint. The tool results above are your completed work — do NOT repeat them. Continue from where you stopped and deliver the final result.',
      })
    }
    // (النظام الجديد) لا حالة اكتشاف تدريجي تُصفّر — التسجيل المركزي يعلن المجموعة المتاحة كاملة كل دورة
    for (let attempt = 0; attempt < ctx.AGENT_ATTEMPT_BUDGET; attempt += 1) {
      ctx.streamTracker.start()
      let preparing = true
      let receivedContent = false
      let roundHadContent = false
      try {
        if (attempt > 0 && Date.now() - ctx.loopStartedAt > ctx.AGENT_LOOP_DEADLINE_MS) {
          settleStage(ctx, 
            emitStage(ctx, 
              'error_recovery',
              `attempt budget: ${ctx.AGENT_ATTEMPT_BUDGET} rounds or ${ctx.engineSettings.loopDeadlineMinutes}min wall clock reached`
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
        const activeModelInfo = getModelInfoIn(ctx.snapshotProviderRecord, ctx.model)
        const imageIntentRequested =
          ctx.request.image === true || hasImageIntent(prepared.question.content)
        const imageIntentRoutable =
          !prepared.prefix && ctx.request.threeD !== true && imageIntentRequested
        let imageRoutable = imageIntentRoutable && canGenerateImage()
        if (imageIntentRoutable && !canGenerateImage()) {
          ctx.imageHonestyNotice = [
            'SYSTEM NOTICE (image quota): the user has reached the daily image generation limit (5 images per day for this account).',
            'In your reply: tell the user (in their language) in one short, friendly line that the daily limit of 5 images is used up today and resets tomorrow. Do NOT generate an SVG, canvas or CSS drawing as a substitute, and never claim an image was generated.',
          ].join('\n')
        }
        const imageResolution = imageRoutable
          ? resolveImageGen({ chatModelId: ctx.model, chatModelOutputModalities: activeModelInfo?.outputModalities })
          : null
        const imageConfigReady =
          (imageRoutable
            ? imageResolution
            : resolveImageGen({ chatModelId: ctx.model, chatModelOutputModalities: activeModelInfo?.outputModalities })
          )?.target != null
        ctx.toolAvailability = {
            imageReady: imageConfigReady,
          }
        let imageTarget: ImageGenTarget | null = imageResolution?.target ?? null
        let imageIntentDetected = imageRoutable && !imageTarget
        if (imageIntentDetected && imageResolution?.reason === 'model-modality-incompatible') {
          ctx.imageHonestyNotice = [
            'SYSTEM NOTICE (image generation): the request was blocked locally before any network call - the explicitly selected image model is structurally incompatible with image generation.',
            `Preflight diagnosis: ${imageResolution.incompatibility?.explanation ?? 'model modality conflict'}.`,
            `What to do instead: ${imageResolution.incompatibility?.recommendation ?? 'select an image-output model in Settings > Providers > Image Model'}.`,
            'In your reply: tell the user (in their language) that the selected image model is not an image model, that nothing was sent to the provider, and point them to the Image Model setting with the Test button.',
          ].join('\n')
        } else if (imageIntentDetected) {
          ctx.imageHonestyNotice = [
            'SYSTEM NOTICE (image generation): the user is asking for a real image, but no image generation model is currently configured for this workspace.',
            'In your reply: (1) say clearly and briefly (in the user\'s language) that real image generation needs an image model which is not configured yet; (2) point them to Settings > Providers > Image Model, where they can pick any configured provider and model for image generation independently of the chat provider, with a Test button to verify it actually works; (3) do NOT generate an SVG, canvas or CSS drawing as a substitute for the requested photo/artwork unless the user explicitly asks for code-drawn graphics; (4) never claim an image was generated.',
          ].join('\n')
        } else if (imageConfigReady && !imageRoutable && IMAGE_KEYWORD_FALLBACK_RE.test(prepared.question.content)) {
          ctx.imageCapabilityNotice = [
            'SYSTEM NOTICE (image capability): this workspace HAS a working image generation model. Gemo routes image requests to it automatically.',
            'If the user asks to create, draw, or make an image/photo/picture/logo/artwork and no image card appeared for this turn, never claim you cannot create images and never fake it with SVG, canvas or CSS: briefly ask the user (in their language) to tap + then Image in the composer, or to start their message with "make an image of ...", so the request goes through the image pipeline.',
            'For web/UI/code deliverables keep building the requested artifact.',
          ].join('\n')
        }
        if (imageTarget) {
          const imagePrepared = await prepareImagePrompt(
            prepared.question.content,
            ctx.providerContext,
            ctx.model,
            {
              referenceImages: prepared.question.files.filter((file) => file.isImage).length,
              signal: ctx.controller.signal,
            }
          )
          const prompt = imagePrepared.prompt
          const modalityInfo = imageTarget.provider.models.find((candidate) => candidate.id === imageTarget.modelId)
          const imagePreflight = validateOperation({
            operation: 'image.generation',
            protocol: imageTarget.context.kind,
            baseUrl: imageTarget.context.baseUrl,
            modelId: imageTarget.modelId,
            modelModalities: modalityInfo
              ? { inputModalities: modalityInfo.inputModalities, outputModalities: modalityInfo.outputModalities }
              : undefined,
          })
          if (!imagePreflight.compatible) {
            ctx.reply = { ...ctx.reply, model: imageTarget.modelId, status: 'streaming' }
            ctx.reply = {
              ...ctx.reply,
              blocks: [{ type: 'image', image: { url: '', prompt }, startedAt: Date.now() }],
            }
            ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
              kind: 'http',
              status: 400,
              message: imagePreflight.explanation,
            })
            break
          }
          ctx.reply = { ...ctx.reply, model: imageTarget.modelId, status: 'streaming' }
          ctx.reply = {
            ...ctx.reply,
            blocks: [{ type: 'image', image: { url: '', prompt } }],
          }
          flush(ctx)
          const startedAt = Date.now()
          ctx.reply = {
            ...ctx.reply,
            blocks: [{ type: 'image', image: { url: '', prompt }, startedAt }],
          }
          flush(ctx)
          // المسار الموحّد لتوليد الصور (core/imagePipeline) — مسار واحد لكل التطبيق
          const pipelineOutcome = await generateChatImage(
            { context: imageTarget.context, modelId: imageTarget.modelId },
            { prompt, signal: ctx.controller.signal },
            {
              enhance: true,
              enhanceContext: { provider: ctx.requestContext, model: ctx.requestModel },
            }
          )
          if (pipelineOutcome.ok) {
            ctx.imagesGenerated += 1
            ctx.reply = {
              ...ctx.reply,
              blocks: [
                {
                  type: 'image',
                  image: { url: pipelineOutcome.src, prompt },
                  startedAt,
                  endedAt: Date.now(),
                },
              ],
            }
            ctx.reply = settleReply(ctx.reply, 'done', Date.now())
          } else {
            if (ctx.controller.signal.aborted) {
              ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
              break
            }
            // حصة السيرفر هي الحكم: عند رفض حصة الصور نُحدّث العرض من السيرفر
            if (/image[_ ]?quota/i.test(pipelineOutcome.error.message ?? '')) {
              void refreshImageQuota()
            }
            ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
              kind: pipelineOutcome.error.kind,
              message: pipelineOutcome.error.message,
              status: pipelineOutcome.error.status,
              localMessage: pipelineOutcome.error.localMessage,
            })
          }
          if (!getSession(ctx.sessionId)?.title) {
            const fallback = prompt.slice(0, 24)
            if (fallback) {
              updateSession(ctx.sessionId, (session) => (session.title ? session : { ...session, title: fallback }))
              persist(ctx.sessionId)
            }
          }
          break
        }
        const consumeStream = async (
          events: AsyncGenerator<import('../../../api/types.js').MessageStreamEvent>,
          onToolCalls?: (calls: AgentToolCall[]) => void
        ) => {
          const blockIndexes = new Map<number, number>()
          for await (const event of events) {
            if (!ctx.requestThinking) {
              if (event.type === 'content_block_start' && event.content_block.type === 'thinking') {
                continue
              }
              if (
                event.type === 'content_block_delta' &&
                (event.delta.type === 'thinking_delta' || event.delta.type === 'signature_delta')
              ) {
                continue
              }
            }
            receivedContent ||= event.type === 'content_block_start' || event.type === 'agent_tool_calls'
            /* R11 — أول محتوى فعلي بعد الانتظار يسوّي صف «Provider is busy»
                الواحد نجاحاً («استؤنف») — لحظة انتهاء الحلقة موثّقة من
                المصدر نفسه. */
            if (receivedContent && ctx.rateLimitStageId) {
              settleStage(ctx, ctx.rateLimitStageId, 'done', 'resumed after waiting out the rate limit')
              ctx.rateLimitStageId = ''
            }
            roundHadContent ||= event.type === 'content_block_start' || event.type === 'agent_tool_calls'
            if (event.type === 'content_block_delta' || event.type === 'content_block_start') {
              ctx.streamTracker.noteContentEvent()
            } else {
              ctx.streamTracker.noteFirstByte()
            }
            if (event.type === 'agent_tool_calls') {
              onToolCalls?.(event.calls)
              continue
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
            if (document.visibilityState === 'hidden') {
              flush(ctx)
            } else if (!ctx.frame) {
              ctx.frame = requestAnimationFrame(() => flush(ctx))
              globalThis.setTimeout(() => {
                if (ctx.frame) {
                  flush(ctx)
                }
              }, 200)
            }
          }
        }
        // (النظام الجديد) تعليمات الأدوات تُبنى من السجل المركزي حصرًا وتتطابق
        // مع الأدوات المُعلنة فعليًا — لا قوائم قدرة ولا وعود بأدوات غير معلنة.
        const autonomyPrompt = ctx.toolsEnabled
          ? buildToolUseDirective(ctx.toolAvailability)
          : undefined
        const declaredToolsRound1 =
          ctx.toolsEnabled && ctx.agentToolsOffered
            ? buildToolDeclarations(ctx.toolAvailability)
            : []
        const toolsReserveTokens = Math.ceil(estimateToolSpecsTokens(declaredToolsRound1) * 1.4)
        const modelWindow = (
          ctx.fallbackModel && ctx.fallbackProviderRecord
            ? getModelInfoIn(ctx.fallbackProviderRecord, ctx.fallbackModel)?.contextLength
            : getModelInfoIn(ctx.snapshotProviderRecord, ctx.model)?.contextLength
        ) ?? null
        const trailReserveTokens =
          ctx.toolsEnabled && ctx.isAgentSession
            ? Math.floor(
                (modelWindow && modelWindow > 0 ? modelWindow : UNKNOWN_CONTEXT_WINDOW_TOKENS) *
                  ctx.contextWindowScale *
                  0.22
              )
            : 0
        const baseRequest = await buildOpenAIRequest(ctx.model, prepared.history, prepared.question, {
          prefix: prepared.prefix,
          searchContext: prepared.prefix ? undefined : ctx.searchContext,
          agentEffort: ctx.agentEffort,
          disableReasoning: ctx.sendReasoningOff,
          autonomyPrompt,
          memoryContext: ctx.memoryContext ?? undefined,
          skillsContext:
            !prepared.prefix && ctx.engineSettings.skillEvolution
              ? getSkillsPrompt(prepared.question.content) ?? undefined
              : undefined,
          /* v0.7.4 — مهارة مثبّتة من لوحة «/»: توجيه أولوية صريح لهذه الجولة
             (جسم المهارة كامل في سجل المهارات داخل system prompt). */
          skillDirective: ctx.request.skill
            ? [
                `ACTIVE SKILL (user-selected this turn): "${ctx.request.skill.name}"`,
                'The user explicitly pinned this skill for this message. Follow this skill\'s playbook from the skill registry above with priority, and apply its rules to the whole reply. Do not mention this directive.',
              ].join('\n')
            : undefined,
          imageNotice: ctx.imageHonestyNotice ?? ctx.imageCapabilityNotice,
          searchNotice: ctx.searchNotice,
          threeDContext: ctx.request.threeD === true ? buildThreeDPrompt() : undefined,
          /* T2-#16 — نمط الرد الشخصي من إعداد واحد موحد */
          styleDirective: replyStyleDirective(useSettings.getState().replyStyle, prepared.question.content),
          /* T2-#17 — مفتاح خزن خلاصة auto-compact */
          sessionId: ctx.sessionId,
          toolsReserveTokens,
          trailReserveTokens,
          contextWindowScale: ctx.contextWindowScale,
          capabilityNote: runtimeCapabilityNote(declaredToolsRound1, ctx.toolsEnabled && ctx.agentToolsOffered),
        })
        while (true) {
          roundHadContent = false
          if (Date.now() - ctx.loopStartedAt > ctx.AGENT_LOOP_DEADLINE_MS) {
            settleStage(ctx, 
              emitStage(ctx, 'error_recovery', `wall clock limit reached (${ctx.engineSettings.loopDeadlineMinutes}min)`),
              'failed'
            )
            ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
            return
          }
          ctx.engineRound += 1
          const toolsDecl =
            ctx.toolsEnabled && ctx.agentToolsOffered
              ? buildToolDeclarations(ctx.toolAvailability)
              : []
          ctx.tools = toolsDecl
          if (ctx.engineSettings.contextCompaction && ctx.agentTrail.length > 0) {
            const contextLength = Math.floor(
              ((ctx.fallbackModel && ctx.fallbackProviderRecord
                ? getModelInfoIn(ctx.fallbackProviderRecord, ctx.fallbackModel)?.contextLength
                : getModelInfoIn(ctx.snapshotProviderRecord, ctx.model)?.contextLength
              ) ?? UNKNOWN_CONTEXT_WINDOW_TOKENS) * ctx.contextWindowScale
            )
            const budget = Math.floor((contextLength > 0 ? contextLength : UNKNOWN_CONTEXT_WINDOW_TOKENS) * 0.22)
            if (ctx.trailTokens.value > budget) {
              const compacted = compactAgentTrail(ctx.agentTrail, budget)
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
                ctx.agentTrail.length > 0
                  ? [...baseRequest.messages, ...sanitizeTrailForResume(ctx.agentTrail)]
                  : baseRequest.messages,
              ...(ctx.tools.length > 0 ? { tools: ctx.tools, tool_choice: 'auto' as const } : {}),
            },
            {
              provider: budgetProvider,
              modelId: budgetModelId,
              modelInfo: getModelInfoIn(budgetProvider, budgetModelId),
              thinkingEnabled: !ctx.sendReasoningOff && ctx.agentEffort !== undefined,
              effort: ctx.sendReasoningOff ? null : (ctx.agentEffort ?? null),
            }
          )
          if (ctx.maxTokensStripped) {
            openAIRequest = stripTokenParameters(openAIRequest)
          }
          // R1 — بوابات القدرة المتعلَّمة على المعاملة الفعلية (مزوّد+نموذج
          // ما بعد الـfallback): لا تُرسل reasoning_effort لنموذج عُلِم أن
          // المعاملة كلها مرفوضة لديه (Taiyi/gpt-4o-style)، ولا القيمة
          // 'none' لنموذج عُلِم أنها مرفوضة تحديداً (intern-s2/Sage-S2.1-Flash:
          // «unknown variant `none`»).
          // v2.4 — «none» لم تعد تُرسل توقعاً أبداً: القيمة ليست ضمن أي طقم
          // رسمي (low/medium/high/minimal)، فمزودات كثيرة ترفضها بـ400/422 —
          // وكان هذا هو جذر «Recovering from an error» من أول رسالة (Thinking
          // مغلق افتراضياً → كل جلسة جديدة ترسل 'none' توقعياً). الآن لا تُرسل
          // إلا بدليل إيجابي متعلَّم (نجحت فعلاً مع هذا المزوّد+النموذج سابقاً)
          // — وإلا تُحذف بهدوء قبل أول طلب، فلا دورة استشفاء ظاهرة إطلاقاً.
          const finalModel = (openAIRequest as { model?: string }).model ?? ctx.requestModel
          ctx.sentReasoningEffort = undefined
          if ('reasoning_effort' in openAIRequest) {
            const effortValue = (openAIRequest as { reasoning_effort?: string }).reasoning_effort
            if (typeof effortValue === 'string') {
              const providerId = ctx.providerContext.id
              if (isEffortUnsupported(providerId, finalModel)) {
                delete (openAIRequest as { reasoning_effort?: string }).reasoning_effort
                ctx.sentReasoningEffort = 'stripped:param'
              } else if (isEffortValueSupported(providerId, finalModel, effortValue) === false) {
                // R1 — القيمة بعينها (none/high/…) عُلم رفضها لهذا النموذج
                delete (openAIRequest as { reasoning_effort?: string }).reasoning_effort
                ctx.sentReasoningEffort = 'stripped:value'
              } else if (
                effortValue === 'none' &&
                isEffortValueSupported(providerId, finalModel, 'none') !== true
              ) {
                // v2.4 — 'none' بلا دليل إيجابي = توقع مرفوض: احذفها قبل
                // الإرسال؛ نجاح الجولة بلا قيمة يوثّق المسار الآمن.
                delete (openAIRequest as { reasoning_effort?: string }).reasoning_effort
                ctx.sentReasoningEffort = 'stripped:precaution'
              } else {
                ctx.sentReasoningEffort = effortValue
              }
            }
          }
          ctx.toolCalls = [] as AgentToolCall[]
          setAgentPhase(ctx.sessionId, 'streaming')
          await consumeStream(
            streamOpenAIMessage(
              ctx.providerContext,
              openAIRequest,
              ctx.controller.signal,
              { thinking: ctx.requestThinking ? 'keep' : 'block' }
            ),
            (calls) => {
              ctx.toolCalls = calls
            }
          )
          // R1 — تعلّم إيجابي: الجولة اكتملت بلا خطأ والمعاملة نجحت فعلاً →
          // وثّقها (واصلح أي وسم خشن قديم يقول العكس) كي لا تُجرَّب رفضاً
          // من جديد في الرسائل التالية، ولكي يبقى مفتاح Thinking متاحاً.
          if (
            ctx.sentReasoningEffort !== undefined &&
            ctx.sentReasoningEffort !== 'stripped:param' &&
            ctx.sentReasoningEffort !== 'stripped:value' &&
            ctx.sentReasoningEffort !== 'stripped:precaution' &&
            !ctx.controller.signal.aborted
          ) {
            markEffortParamSupported(ctx.providerContext.id, finalModel)
            if (ctx.sentReasoningEffort === 'none') {
              markEffortValueSupported(ctx.providerContext.id, finalModel, 'none')
            }
          }
          // (النظام الجديد) لا بروتوكول نصي احتياطي: النموذج يستخدم استدعاءات
          // الأدوات الأصلية (tool_calls) الموثقة لدى MiniMax. تُنظّف الأسطر
          // المفرغة من نقاط التنسيق فقط.
          if (ctx.toolCalls.length === 0 && !ctx.controller.signal.aborted) {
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
            ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
              kind: 'interrupted',
              message:
                'The response stream ended without a completion signal (no finish_reason, no [DONE]). The partial reply is preserved.',
              localMessage: { key: 'errorResponseInterrupted' },
              retryable: true,
            })
            break
          }

          if (ctx.toolCalls.length > 0 && ctx.agentSteps >= ctx.AGENT_MAX_STEPS && !ctx.controller.signal.aborted) {
            if (ctx.finalizationRounds >= 1) {
              pushTrail(ctx, 
                ...ctx.toolCalls.map((call) => ({
                  role: 'tool' as const,
                  tool_call_id: call.id,
                  content: 'Not executed: this run is finalizing. No further tool calls.',
                }))
              )
              ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
              return
            }
            ctx.finalizationRounds += 1
            settleStage(ctx, 
              emitStage(ctx, 'error_recovery', `step budget exhausted (${ctx.AGENT_MAX_STEPS} steps) — finalizing without tools`),
              'done',
              'final answer round'
            )
            pushTrail(ctx, 
              {
                role: 'assistant',
                content: null,
                tool_calls: ctx.toolCalls.map((call) => ({
                  id: call.id,
                  type: 'function' as const,
                  function: { name: call.name, arguments: call.arguments || '{}' },
                })),
              },
              ...ctx.toolCalls.map((call) => ({
                role: 'tool' as const,
                tool_call_id: call.id,
                content:
                  'Not executed: the step budget for this task run is exhausted. Do not retry it now.',
              })),
              {
                role: 'user',
                content:
                  'STEP BUDGET EXHAUSTED: no further tool calls can be executed in this run. Using the results already collected above, deliver your best complete final answer now, in the user\'s language: what was accomplished, what was delivered, and what remains unfinished. Do not promise further tool work in this run.',
              }
            )
            ctx.agentToolsOffered = false
            continue
          }
          if (ctx.toolCalls.length === 0 || ctx.agentSteps >= ctx.AGENT_MAX_STEPS || ctx.controller.signal.aborted) {
            if (!ctx.controller.signal.aborted && ctx.toolsEnabled) {
              settleStage(ctx, emitStage(ctx, 'final_response'), 'done')
            }
            break
          }
          const selectionId = emitStage(ctx, 'tool_selection', ctx.toolCalls.map((call) => call.name).join(', '))
          settleStage(ctx, selectionId, 'done', `${ctx.toolCalls.length} tool call(s)`)
          pushTrail(ctx, {
            role: 'assistant',
            content: null,
            tool_calls: ctx.toolCalls.map((call) => ({
              id: call.id,
              type: 'function' as const,
              function: { name: call.name, arguments: call.arguments || '{}' },
            })),
          })
          let loopGuardInjected = false
          ctx.blockedRepeatCalls = new Set<string>()
          for (const call of ctx.toolCalls) {
            const repeatKey = toolCallHash(call.name, call.arguments)
            const repeats = (ctx.repeatedCallCounts.get(repeatKey) ?? 0) + 1
            ctx.repeatedCallCounts.set(repeatKey, repeats)
            if (repeats >= 4) {
              ctx.blockedRepeatCalls.add(call.id)
              bumpEngineCounter('repeat_blocked')
              pushTrail(ctx, {
                role: 'tool',
                tool_call_id: call.id,
                content:
                  'This exact tool call was already executed multiple times with identical arguments and the result is in the conversation. Do NOT call it again. Use the existing results and move on to the next step or produce the final answer.',
              })
            }
            if (repeats === 3 && !loopGuardInjected) {
              loopGuardInjected = true
              ctx.loopGuardTool = call.name
              ctx.loopGuardRepeats = repeats
              settleStage(ctx, 
                emitStage(ctx, 
                  'error_recovery',
                  'loop detected: corrective instruction injected (identical tool call repeated 3×)'
                ),
                'done',
                'corrective instruction injected'
              )
              pushTrail(ctx, {
                role: 'user',
                content:
                  'Progress note: you are repeating the same tool call with identical arguments. Review the results you already have above, then continue with a DIFFERENT next step or deliver the final answer.',
              })
            }
          }
          await runToolBatches(ctx)
        }
        if (ctx.toolsEnabled && ctx.agentSteps > 0 && !ctx.controller.signal.aborted) {
          settleStage(ctx, 
            emitStage(ctx, 
              'completion',
              `${ctx.agentSteps} tool step(s) · ${ctx.filesDelivered} file(s) delivered${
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
        if (
          !ctx.controller.signal.aborted &&
          ctx.reply.stopReason !== 'refusal' &&
          !hasRenderableContent(ctx.reply)
        ) {
          if (ctx.emptyResponseRetries < 1) {
            ctx.emptyResponseRetries += 1
            settleStage(ctx, 
              emitStage(ctx, 'error_recovery', 'provider returned an empty answer → retrying once'),
              'done'
            )
            ctx.reply = {
              ...ctx.reply,
              status: 'streaming',
              error: undefined,
              blocks: ctx.reply.blocks.filter(
                (block) =>
                  block.type === 'agent_step' ||
                  block.type === 'agent_stage' ||
                  block.type === 'research_step' ||
                  block.type === 'plan_step'
              ),
            }
            flush(ctx)
            const survived = await waitWithAbort(900, ctx.controller.signal)
            if (!survived) {
              ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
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
        if (
          notAborted &&
          shouldAutoContinue({
            status: 'done',
            stopReason: ctx.reply.stopReason,
            prefix: ctx.reply.prefix,
            aborted: false,
            resume: ctx.request.resume !== undefined,
            image: ctx.request.image === true,
            threeD: ctx.request.threeD === true,
            hasRenderable: hasRenderableContent(ctx.reply),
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
          void generateOpenAITitle(ctx.sessionId, ctx.providerContext, ctx.model, prepared.question)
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
          if (!ctx.providerFallbackUsed && ctx.engineSettings.allowProviderFallback) {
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
                    const caps = model ? getModelCapabilities(item as unknown as { id: string; kind: string }, model) : undefined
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
            setAgentPhase(ctx.sessionId, 'waiting')
            const survived = await waitWithAbort(delay, ctx.controller.signal)
            if (!survived) {
              settleStage(ctx, ctx.rateLimitStageId, 'failed', 'cancelled while waiting')
              ctx.rateLimitStageId = ''
              ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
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
            setAgentPhase(ctx.sessionId, 'waiting')
            const backOnline = await waitForOnline(ctx.controller.signal, 15_000)
            if (!backOnline) {
              settleStage(ctx, recoveryId, 'failed', 'cancelled while waiting to reconnect')
              ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
              break
            }
            const survived = await waitWithAbort(delay, ctx.controller.signal)
            if (!survived) {
              settleStage(ctx, recoveryId, 'failed', 'cancelled while waiting')
              ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
              break
            }
            settleStage(ctx, recoveryId, 'done', 'connection restored — resending')
            setAgentPhase(ctx.sessionId, 'working')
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
              ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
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
          ctx.agentToolsOffered &&
          error instanceof ApiError &&
          error.status === 400 &&
          /tool|function/i.test(error.message) &&
          !/duplicate/i.test(error.message)
        ) {
          ctx.agentToolsOffered = false
          const toollessDigest = summarizeTrailForToollessFallback(ctx.agentTrail)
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
        if (!receivedContent && !ctx.effortRetried && (ctx.agentEffort !== undefined || ctx.sendReasoningOff) && isEffortRejected(error)) {
          ctx.effortRetried = true
          ctx.agentEffort = undefined
          ctx.sendReasoningOff = false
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
          if (rejectedValue && (ctx.sentReasoningEffort === undefined || ctx.sentReasoningEffort === rejectedValue)) {
            markEffortValueUnsupported(rejectedProviderId, rejectedModel, rejectedValue)
            markEffortParamSupported(rejectedProviderId, rejectedModel)
          } else if (rejectedValue) {
            markEffortValueUnsupported(rejectedProviderId, rejectedModel, rejectedValue)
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
  globalThis.clearInterval(ctx.turnWatchdog)
  titleRequests.delete(ctx.controller)
  streamFlushes.delete(ctx.sessionId)
  cancelAnimationFrame(ctx.frame)
  finishLiveProjectBuild(ctx.sessionId)
  recordStreamMetrics(
    ctx.streamTracker.finish(
      ctx.controller.signal.aborted ? 'cancelled' : ctx.reply.status === 'error' ? 'error' : 'done',
      {
        finalUsage:
          ctx.reply.usage && ctx.reply.usage.input_tokens !== undefined
            ? { inputTokens: ctx.reply.usage.input_tokens, outputTokens: ctx.reply.usage.output_tokens ?? 0 }
            : undefined,
        errorKind: ctx.reply.error?.kind,
      }
    )
  )
  ctx.reply = {
    ...ctx.reply,
    blocks: ctx.reply.blocks.map((block) => {
      if (block.type !== 'agent_stage' || block.status !== 'active') {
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
  const finalReason: AgentReason =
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
        if (block.type !== 'research_step' || block.phase === 'done' || block.phase === 'failed') {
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
    settleAgentPhase(
      ctx.sessionId,
      ctx.reply.status === 'done' ? 'done' : ctx.reply.status === 'stopped' ? 'idle' : 'blocked',
      finalReason
    )
  }
  const hadAgentWork = ctx.reply.blocks.some(
    (block) => block.type === 'agent_step' || block.type === 'agent_stage'
  )

  if (hadAgentWork) {
    if (ctx.reply.status === 'stopped' && ctx.agentSteps > 0 && !ctx.request.resume) {
      saveLoopCheckpoint(ctx, 'resumable', { reason: 'user_cancelled', message: 'stopped by user' }, ctx.agentTrail)
    } else if (ctx.reply.status === 'error' && ctx.agentSteps > 0 && !ctx.request.resume) {
      saveLoopCheckpoint(ctx, 
        'resumable',
        { reason: finalReason, message: ctx.reply.error?.message ?? '' },
        ctx.agentTrail
      )
    } else if (ctx.reply.status === 'done') {
      clearCheckpoint(ctx.sessionId)
    }
  }
  if (ctx.engineSettings.memoryEnabled && ctx.reply.status === 'done' && !ctx.request.prefix) {
    const userText = ctx.request.question.content
    const assistantText = ctx.reply.blocks
      .filter((block) => block.type === 'text' && !block.isTemplate && !block.isDelivery)
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n')
    for (const candidate of extractFromUserMessage(userText)) {
      rememberTraced(candidate.content, candidate.category, { source: 'auto', baseScore: 0.6 })
    }
    for (const candidate of extractFromAssistantReply(assistantText)) {
      rememberTraced(candidate.content, candidate.category, { source: 'auto', baseScore: 0.5 })
    }
    const extractionContext = getProviderContext()
    const extractionModel = ctx.requestModel
    extractionTurnCounter += 1
    const extractionDue =
      extractionTurnCounter % 2 === 0 || userText.trim().length >= 240
    if (extractionDue && userText.trim().length >= 12) {
      void extractAndStoreMemories(extractionContext, extractionModel, userText, assistantText)
    }
  }
  // الجولة 8 — جسر البريفيو: تسليم ويب في الشات يفتح البريفيو الحي تلقائياً
  // ويحدّثه على كل إعادة كتابة (الكود الأحدث يتبعه البريفيو بلا نقرات)
  if (ctx.reply.status === 'done' && ctx.sessionId && !ctx.controller.signal.aborted) {
    const delivered = extractDeliveryFiles(getReplyText(ctx.reply))
    if (delivered.length > 0) {
      void import('../../../preview/chatPreviewSync.js').then(({ syncChatDeliveryPreview }) =>
        syncChatDeliveryPreview(
          ctx.sessionId,
          ctx.request.question.content.replace(/\s+/g, ' ').slice(0, 48),
          delivered
        )
      )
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
      // P2 — كاشف الادعاءات الكاذبة ثم جسر التصحيح: الفحص مقابل الأدوات
      // التي اشتغلت فعلاً هذه الجولة؛ عند الرصد، جولة تصحيح صامتة تُعيد
      // صياغة الجزء المعني قبل الوصول للمستخدم، وعند فشلها يبقى التحذير
      // تحت الرد كما كان.
      try {
        const evidence = { executedTools: ctx.executedTools, deliveredFiles: 0 }
        const claimFlags = detectFalseClaims(text, evidence)
        if (claimFlags.length > 0) {
          const corrected = await maybeCorrectFalseClaims(ctx, text, claimFlags, evidence)
          if (corrected && !ctx.controller.signal.aborted) {
            ctx.reply = {
              ...ctx.reply,
              blocks: ctx.reply.blocks.map((block) =>
                block.type === 'text' && !block.isTemplate ? { ...block, text: corrected } : block
              ),
            }
          } else {
            ctx.reply = { ...ctx.reply, claimFlags }
          }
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
    !ctx.request.prefix &&
    !ctx.controller.signal.aborted &&
    !get().importingHistory
  ) {
    const settledSession = getSession(ctx.sessionId)
    if (settledSession) {
      const predictedOmitted = predictNextOmittedRounds({
        history: getVisibleMessages(settledSession),
        contextTokens:
          getModelInfoIn(ctx.snapshotProviderRecord, ctx.requestModel)?.contextLength ?? null,
        lean: true,
        reserveTokens: 0,
        // تقدير ثابت لحجم رسالة النظام: في وضع lean يسود سقف الـ8 جولات
        // على قرار القص، فالتقدير لا يغيّر التنبؤ في النطاق السائد.
        systemPromptTokens: 3200,
      })
      if (predictedOmitted.length > 0) {
        void ensureAutoCompactSummary(
          ctx.sessionId,
          predictedOmitted,
          (context, request, signal) => completeText(context, request, signal),
          ctx.providerContext,
          ctx.requestModel,
          undefined,
          { maxWaitMs: 0 }
        )
      }
    }
  }
  if (autoContinue) {
    // S2 — جولة الاستمرار مجدولة: نفس الرسالة (نفس id) تُستكمل، المعرفات
    // محفوظة، والدمج بلا تكرار/فقد. القرار حُسب من shouldAutoContinue الصرف.
    const depth = autoContinue.depth
    window.setTimeout(() => {
      if (
        deletingSessions.has(ctx.sessionId) ||
        !getSession(ctx.sessionId)
      ) {
        return
      }
      // إيقاف المستخدم أو إجهاض المراقب خلال فجوة الجدولة: الجولة الملغاة
      // تُسوَّى "stopped" ولا يُستأنف شيء — الرد لا يعلق streaming أبدًا.
      if (ctx.controller.signal.aborted) {
        ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
        updateReply(ctx.sessionId, ctx.reply)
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
        persist(ctx.sessionId)
        return
      }
      // E-fix — جولة الاستمرار تقرأ حالة الفرع الحية لحظة إطلاقها، لا لقطة
      // بداية الطلب: تعديل/حذف رسالة أو تبديل فرع خلال نافذة الجدولة ينعكس
      // على الجولة التالية؛ اختفاء السؤال من الفرع الحي يلغي الاستمرار.
      const liveRound = resolveLiveRoundRequest(getSession(ctx.sessionId), ctx.request)
      if (!liveRound) {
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
