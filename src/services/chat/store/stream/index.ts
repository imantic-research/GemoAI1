let extractionTurnCounter = 0

import { createId } from '../../../../utils/id.js'
import { ApiError } from '../../../api/client.js'
import type { AgentToolCall } from '../../../api/types.js'
import { completeText, streamOpenAIMessage } from '../../../api/openai.js'
import { generateImage, classifyImageError } from '../../../api/imageGen.js'
import { enhanceImagePrompt } from '../../../agent/imagePrompt.js'
import { isContextOverflowError, isRetryableApiError } from '../../../api/errors.js'
import { isProviderRiskRejection, RISK_STAGE_NOTE } from '../../../api/riskRejection.js'
import { hasImageIntent } from '../../../search/webSearch.js'
import { prepareImagePrompt } from '../../imagePrompt.js'
import { canGenerateImage, recordImageGenerated } from '../../imageQuota.js'
import { finishLiveProjectBuild } from '../../../preview/webProjectState.js'
import { buildThreeDPrompt } from '../../threeD.js'
import { describeUploadError } from '../../../attachments.js'
import { showToast } from '../../../../components/base/toastState.js'
import { useSettings } from '../../../settings.js'
import { playSound } from '../../../sounds.js'
import { maybeAutoReadAloud } from '../../../speech/readAloud.js'
import { findAnimatedModelId, getModelInfoIn, getProviderContext, GEMO_CLOUD_PROVIDER_ID, resolveImageGen, useProviders, type ImageGenTarget } from '../../../providers/store.js'
import { refreshToken } from '../../../auth/store.js'
import { recordImageGenerationOutcome } from '../../../providers/operationRegistry.js'
import { isChatCapableModel, validateOperation } from '../../../providers/modelModality.js'
import { getModelCapabilities } from '../../../providers/capabilityRegistry.js'
import { markEffortUnsupported } from '../../../providers/capabilities.js'
import { getToolPolicy, hydrateBuiltinSkillPrompts } from '../../../integrations/store.js'
import { buildProgressiveTools, classifyTaskDomain, noteToolUsage, resetToolDiscovery } from '../../../agent/toolDiscovery.js'
import { estimateToolSpecsTokens } from '../../../agent/tokenEstimate.js'
import { scanTextToolCalls } from '../../../agent/textToolCall.js'
import { resolveToolName } from '../../../agent/toolAliases.js'
import { resolvePermission } from '../../../agent/permissions.js'
import { recordStreamMetrics } from '../../../agent/streamingMetrics.js'
import { getProjectRulesPrompt } from '../../../agent/projectRules.js'
import { buildSemanticContextPrompt } from '../../../agent/semanticIndex.js'
import { getSkillsPrompt } from '../../../agent/skills.js'
import { buildFixInstruction, runJudge, type JudgeEvidence } from '../../../agent/qualityGate.js'
import { rememberGeneratedImage } from '../../../agent/imageOps.js'
import { parsePlanSteps, parseStructuredPlan } from '../../../agent/planCore.js'
import { getProjectContext, toContextPrompt, updateProjectContext } from '../../../agent/projectContext.js'
import { buildWorkspaceEnvironmentPrompt, collectZipTextInline, hasZipImports, runZipImports } from '../../../agent/workspaceImport.js'
import { loadFile } from '../../db.js'
import { settleAgentPhase, setAgentPhase } from '../../../agent/runtime.js'
import type { AgentReason, PlanStepPart } from '../../../agent/types.js'
import { MAX_AUTO_CONTINUE_ROUNDS, AUTO_CONTINUE_DELAY_MS } from '../streamPhases.js'
import { extractFromAssistantReply, extractFromUserMessage } from '../../../memory/store.js'
import { extractAndStoreMemories } from '../../../memory/extract.js'
import { clearCheckpoint, markCheckpointConsumed } from '../../../agent/checkpoints.js'
import { tryExtendBudget, deriveAttemptBudget } from '../../../agent/budgetEngine.js'
import { computeBackoff, isRecoverableNetworkError, isRecoverableRateLimit, readRateLimitInfo, waitForOnline, waitWithAbort } from '../../../agent/recovery.js'
import { selectFallback } from '../../../providers/fallbackSelection.js'
import { compactAgentTrail, sanitizeTrailForResume, summarizeTrailForToollessFallback, trimTrailToSafeBoundary } from '../../../agent/contextCompact.js'
import { UNKNOWN_CONTEXT_WINDOW_TOKENS } from '../../openaiRequest.js'
// الجولة 5: selfCheck (ومعه acorn ~240KB) يُحمَّل مؤجلاً عند مسار التحقق فقط —
// لا يوجد أي استيراد ثابت له في البث (بوابة الاختبار تمنع عودته للحزمة الابتدائية)
import { verifyClaimedPaths } from '../../../agent/pathVerify.js'
import { listWorkspaceTree } from '../../../agent/workspaceFsTools.js'
import { recordImprovementObservation } from '../../../agent/improvements.js'
import { cognitiveBus } from '../../../core/cognitiveBus.js'
import { runtimeHooks } from '../../../core/lifecycleHooks.js'
import { judgeVerdictEvent, taskSettleEvent } from '../../../core/busEvents.js'
import { recordDiagnosticEvent } from '../../../core/diagnostics.js'
import { getPluginToolSpecs } from '../../../agent/pluginTools.js'
import { isDynamicToolName, syncMcpServers } from '../../../agent/mcpManager.js'
import { bumpEngineCounter } from '../../../agent/toolDiagnostics.js'
import { extractDeliveryFiles } from '../../fileDelivery.js'
import { analyzeExecutionProgress, completionVerdict, correctiveRoundDecision, diagnoseToolRefusal, detectUnexecutedClaim, dedupeToolSpecs, classifyArtifactIntent, MAX_CORRECTIVE_ROUNDS } from '../../../agent/toolContract.js'
import { verifyArtifactDeliveries } from '../../../agent/verificationLayer.js'
import { notifySystem } from '../../../notifications/store.js'
import { recordUsage } from '../../../usage/store.js'
import { applyEvent, canContinueReply, getReplyText, hasRenderableContent, settleReply } from '../../reply.js'
import { dequeueQueuedSend } from '../sendQueue.js'
import { createLatestReminder } from '../../latestReminder.js'
import type { AssistantMessage, ReplyBlock } from '../../types.js'
import { clearStreamPulse, deletingSessions, get, getSession, persist, replyWaiters, set, streamFlushes, titleRequests, toolCallHash, updateReply, updateSession } from '../core.js'
import { buildOpenAIRequest, generateOpenAITitle, getSystemPrompt, hasUndeliveredCodeBlock, isEffortRejected, isMaxTokensRejected, mapErrorToReason, notifyReplyError, notifyReplySettled, prepareFiles, reuploadInvalidatedFiles, runtimeCapabilityNote, stripDuplicateDeliveries, waitForRetry, FILE_RETRY_WINDOW_MS, type Request } from '../engine.js'
import {
  createTurnContext,
  emitStage,
  flush,
  noteRouteSuggestion,
  pushTrail,
  resetTrail,
  saveLoopCheckpoint,
  settleStage,
  computeStepBudget,
  IMAGE_KEYWORD_FALLBACK_RE,
  rememberTraced,
  routerLatencyTableHolder,
} from './context.js'
import { runResearchPhase } from './research.js'
import { runToolBatches } from './tools.js'

export const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const ctx = await createTurnContext(sessionId, initial, request)
  await noteRouteSuggestion(ctx)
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
    resetToolDiscovery(ctx.sessionId)
    if (ctx.request.resume) {
      for (const message of ctx.request.resume.agentTrail) {
        if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
          for (const call of message.tool_calls) {
            noteToolUsage(call.function?.name ?? '', ctx.sessionId)
          }
        }
      }
    }
    await syncMcpServers()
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
        const zipSummaries = await runZipImports(ctx.sessionId, prepared.question.files, loadFile)
        ctx.controller.signal.throwIfAborted()
        const chatZipRelevant = !ctx.isAgentSession && (zipSummaries.length > 0 || hasZipImports(ctx.sessionId))
        const workspaceContext =
          ctx.isAgentSession || chatZipRelevant
            ? (
                await buildWorkspaceEnvironmentPrompt(ctx.sessionId, {
                  agent: ctx.isAgentSession,
                  zipSummaries,
                  inline: chatZipRelevant ? await collectZipTextInline(ctx.sessionId) : undefined,
                })
              ) ?? undefined
            : undefined
        preparing = false
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        ctx.reply = { ...ctx.reply, latestReminder }
        updateReply(ctx.sessionId, ctx.reply)
        persist(ctx.sessionId)
        ctx.model = ctx.requestModel
        const planWanted =
          ctx.request.skipPlan !== true && !prepared.prefix && ctx.request.plan === true
        const activeModelInfo = getModelInfoIn(ctx.snapshotProviderRecord, ctx.model)
        const imageIntentRequested =
          ctx.request.image === true || ctx.request.gif === true || hasImageIntent(prepared.question.content)
        const imageIntentRoutable =
          !planWanted && !prepared.prefix && ctx.request.threeD !== true && imageIntentRequested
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
        ctx.toolAvailability = { imageReady: imageConfigReady, remoteReady: ctx.remoteSandboxReady }
        let imageTarget: ImageGenTarget | null = imageResolution?.target ?? null
        let imageIntentDetected = imageRoutable && !imageTarget
        if (imageTarget && ctx.request.gif === true) {
          imageTarget = { ...imageTarget, modelId: findAnimatedModelId(imageTarget.provider) ?? imageTarget.modelId }
        }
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
          try {
            const enhancedPrompt = await enhanceImagePrompt(
              ctx.requestContext,
              ctx.requestModel,
              prompt,
              ctx.controller.signal
            )
            const finalPrompt = enhancedPrompt ?? prompt
            const result = await generateImage(
              imageTarget.context,
              imageTarget.modelId,
              finalPrompt,
              ctx.controller.signal
            )
            recordImageGenerationOutcome(imageTarget.context.id, imageTarget.modelId, {
              ok: true,
              endpoint: result.endpoint,
            })
            rememberGeneratedImage(result.src, prompt)
            ctx.imagesGenerated += 1
            recordImageGenerated()
            ctx.reply = {
              ...ctx.reply,
              blocks: [
                { type: 'image', image: { url: result.src, prompt }, startedAt, endedAt: Date.now() },
              ],
            }
            ctx.reply = settleReply(ctx.reply, 'done', Date.now())
          } catch (imageError) {
            if (ctx.controller.signal.aborted) {
              ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
              break
            }
            const error =
              imageError instanceof ApiError
                ? imageError
                : new ApiError('network', imageError instanceof Error ? imageError.message : String(imageError))
            const imageFailureInfo = classifyImageError(error)
            recordImageGenerationOutcome(imageTarget.context.id, imageTarget.modelId, {
              ok: false,
              kind: imageFailureInfo.kind,
              detail: imageFailureInfo.message,
            })
            ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
              kind: error.kind,
              message: error.message,
              status: error.status,
              localMessage: error.localMessage,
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
        if (!imageTarget && !ctx.searchContext && planWanted) {
          const instruction =
            'Analyze the user request and produce an execution plan. Output ONLY JSON (no other text): {"goal": "one-sentence goal", "steps": [{"title": "concrete action", "tools": ["tool_name"]}, ...]}. 3 to 8 steps; pick tools from the available set (e.g. write_file, web_search, python_run, run_js, image_generate, gif_generate, edit_file, search_files, code_analysis, run_tests, preview_run, semantic_search, delegate_task); tools may be an empty array. Write the goal and step titles in the same language as the user request.'
          const planningStageId = emitStage(ctx, 'planning', prepared.question.content.slice(0, 60))
          setAgentPhase(ctx.sessionId, 'planning')
          let planText = ''
          try {
            planText = await completeText(
              ctx.providerContext,
              {
                model: ctx.model,
                messages: [
                  { role: 'system', content: instruction },
                  { role: 'user', content: prepared.question.content.slice(0, 2000) },
                ],
                max_tokens: 4000,
                temperature: 0.3,
              },
              ctx.controller.signal
            )
          } catch {
            planText = ''
          }
          let structured = parseStructuredPlan(planText)
          let steps = structured ? structured.steps.map((step) => step.title) : parsePlanSteps(planText)
          if (steps.length < 2 && !ctx.controller.signal.aborted) {
            try {
              const retryText = await completeText(
                ctx.providerContext,
                {
                  model: ctx.model,
                  messages: [
                    {
                      role: 'system',
                      content:
                        'Respond with ONLY a single JSON object, no reasoning, no markdown fences, no extra text. Schema: {"goal": string, "steps": [{"title": string, "tools": string[]}]}. The steps array must contain between 3 and 8 items. Write goal and titles in the same language as the user request.',
                    },
                    { role: 'user', content: prepared.question.content.slice(0, 2000) },
                  ],
                  max_tokens: 4000,
                  temperature: 0,
                },
                ctx.controller.signal
              )
              const retryStructured = parseStructuredPlan(retryText)
              const retrySteps = retryStructured
                ? retryStructured.steps.map((step) => step.title)
                : parsePlanSteps(retryText)
              if (retrySteps.length >= 2) {
                structured = retryStructured
                steps = retrySteps
              }
            } catch {
            }
          }
          if (steps.length >= 2 && !ctx.controller.signal.aborted) {
            settleStage(ctx, planningStageId, 'done', `${steps.length} steps`)
            const planBlock: PlanStepPart = {
              type: 'plan_step',
              id: `plan_${createId()}`,
              title: structured?.goal || prepared.question.content.slice(0, 80),
              items: steps.map((text, index) => ({
                text,
                status: 'pending' as const,
                ...(structured?.steps[index]?.tools && structured.steps[index]!.tools!.length > 0
                  ? { tools: structured.steps[index]!.tools!.slice(0, 5) }
                  : {}),
              })),
              state: 'draft',
              startedAt: Date.now(),
            }
            ctx.reply = {
              ...ctx.reply,
              prefix: false,
              blocks: ctx.reply.blocks.filter((block) => block.type !== 'text' || block.text.trim()),
            }
            ctx.reply = settleReply(
              { ...ctx.reply, status: 'streaming', blocks: [...ctx.reply.blocks, planBlock] },
              'done',
              Date.now()
            )
            flush(ctx)
            titleRequests.delete(ctx.controller)
            if (!getSession(ctx.sessionId)?.title) {
              const fallback = prepared.question.content.slice(0, 24)
              if (fallback) {
                updateSession(ctx.sessionId, (session) => (session.title ? session : { ...session, title: fallback }))
                persist(ctx.sessionId)
              }
            }
            break
          }
          settleStage(ctx, planningStageId, 'failed', 'plan parsing failed')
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
            ctx.reply = applyEvent(ctx.reply, event, Date.now(), blockIndexes)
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
        const adaptiveToolingNote = [
          'ADAPTIVE TOOLS: the tools declared in this request are the ones you can call right now.',
          'The full workspace catalog is one tool_list_available call away; tool_search finds and ACTIVATES more capabilities for your next round (already-used and promoted tools stay declared from then on).',
          'Never fabricate a tool name or parameter; if a capability is not among the declared tools and tool_search finds nothing like it, it does not exist here - state the limitation honestly.',
        ].join('\n')
        const autonomyPrompt = ctx.toolsEnabled
          ? ctx.isAgentSession
            ? [
                'AGENT EXECUTION CONTRACT',
                'Work autonomously: call tools yourself instead of telling the user to do anything, and continue through inspect - plan - act - observe - verify until the task is genuinely complete. Do not stop halfway to ask for confirmation unless a step is destructive or truly ambiguous; when approval is required, describe the exact action and wait for the approval result.',
                'CLARIFICATION: when you genuinely need the user\'s decision or missing context before proceeding (ambiguous scope, deck/site brief details, an irreversible action, or a plan that needs sign-off), ask with the INTERACTIVE CARD, not plain text: emit the gemo-interactive fenced JSON and end your turn - ONE question = an options card (kind choice / permission / plan as appropriate); MULTIPLE questions = ONE clarify questionnaire card ({"kind":"clarify","question":"...","questions":["...","..."]}) - the runtime renders a native answer form and returns the answers as a ▸ marked message that continues this same session and task. Never ask the same clarification again after receiving a ▸ marked answer; plain-text questions and numbered question lists are ALWAYS wrong - they are a defect, not a clarification.',
                'FILE DELIVERY: create each NEW file once with write_file; to modify an EXISTING file ALWAYS use edit_file or apply_patch with the smallest targeted diff - never rewrite an entire existing file from scratch. Inspect a file (read_project_file) before editing it. The anti-rewrite guard rejects write_file on an existing path when the content is mostly identical - in that case switch to edit_file / apply_patch, and only pass overwrite: true for a genuinely intentional full rewrite. New files and edits appear automatically in the Files panel and delivery cards with their exact on-disk content, and every edit shows its real unified diff - so never paste complete file contents in your final message or in code blocks. Close with a concise summary of what was built, changed, and how it was verified.',
                `TOOL USE: ${adaptiveToolingNote}`,
                'DISCOVERY IS NOT EXECUTION: tool_search / tool_describe / tool_list_available only ACTIVATE tools — discovering them never satisfies the task. After discovering, immediately call the real work tools (write_file, edit_file, web_search, python_run, ...) and keep going until the deliverable exists. A run that ends with discovery-only steps and no artifact is a failed run, not a completed one.',
                'PERMISSION CONTRACT: you do not grant yourself permissions. Obey the active permission mode and each tool policy decision; never describe a blocked or unexecuted operation as completed. A tool call is not proof of success - wait for and inspect its actual result before claiming anything.',
                'EXECUTION REALITY (what this runtime can actually run): Python executes in-browser via python_run (Pyodide; no network, no pip). JavaScript executes via run_js in a sandboxed browser worker - it is NOT Node.js and has no terminal or filesystem. HTML/CSS/JS projects run and screenshot via preview_run in a sandboxed browser - use it to VERIFY web builds before claiming completion. run_tests is the built-in JavaScript test runner (jest-like matchers), not Jest or Vitest. You can WRITE and EDIT files in any language (Rust, Go, Java, Bash, C, and others), but this runtime has no compiler or interpreter for them: deliver the source files, verify them by careful reading and code_analysis, and state plainly that they were not executed here. Never claim to have compiled or run code that this runtime cannot execute.',
                'WORKSPACE IS NOT A WEB SERVER: the files you create live in the workspace - there is no localhost, 127.0.0.1 or file:// server serving them, so read_link / web_download on such addresses is always wrong. To verify an HTML page use preview_run; to inspect any file use read_project_file; read_link / web_download accept absolute public http(s) URLs only. When you want to re-check something you built, NEVER fetch it over the network - open it with the workspace tools.',
              ].join('\n')
            : [
                'LIGHT TOOL CONTRACT',
                `A compact toolset is declared for this chat (web search, reading public links, quick calculations via sandboxed Python/JS, memory search, semantic workspace search${ctx.chatArtifactIntent ? ', creating and editing workspace files' : ''}). ${adaptiveToolingNote}`,
                'SILENT MECHANICS: use tools whenever they genuinely help, but NEVER narrate the mechanics - never say you are searching / calling a tool / reading a file, and never enumerate tool names in the answer. Just do the work quietly and answer naturally in the user\'s language; the interface already shows the live activity lines to the user.',
                ...(ctx.chatArtifactIntent
                  ? [
                      'FILE DELIVERY: when the user asks for a file, a program, a scene, a page or anything that should exist as a file, create it with write_file (one call per NEW file, full content) instead of pasting the code in the chat; modify existing files with edit_file / apply_patch. The runtime shows delivered files automatically in the Files panel and delivery cards - never repeat complete file contents in your answer, close with a short summary instead. A tool call is not proof of success - wait for and inspect its actual result before claiming anything.',
                    ]
                  : [
                      'For heavy workspace work (creating files, images, multi-step builds) the Agent session is the right tool - suggest it when that is clearly what the user needs. A tool call is not proof of success - wait for and inspect its actual result before claiming anything.',
                    ]),
                'URL BOUNDARY: read_link accepts absolute public http(s) URLs only - there is no localhost or file:// server for workspace files; workspace files are handled in the Agent session, not fetched over the network.',
              ].join('\n')
          : undefined
        const toolPolicyFor = (tool: import('../../../agent/types.js').BuiltinToolName) => {
          const policy = getToolPolicy(tool)
          const unified = resolvePermission(
            tool === 'agent_delegate' ? 'delegate_task' : tool,
            policy,
            'builtin'
          )
          if (unified.action === 'block') {
            return { enabled: false, permission: policy.permission }
          }
          return { enabled: policy.enabled, permission: policy.permission }
        }
        const recentContext = prepared.history
          .slice(-2)
          .flatMap((message) => (message.role === 'user' ? [message.content] : []))
          .join('\n')
        const taskDomain = classifyTaskDomain(prepared.question.content, recentContext)
        const artifactIntentDetected =
          ctx.isAgentSession && ctx.toolsEnabled && classifyArtifactIntent(prepared.question.content)
        const pluginToolSpecs = getPluginToolSpecs()
        const declaredToolsRound1 =
          ctx.toolsEnabled && ctx.agentToolsOffered
            ? dedupeToolSpecs(
                buildProgressiveTools(taskDomain, toolPolicyFor, pluginToolSpecs, {
                  chatMode: !ctx.isAgentSession,
                  sessionKey: ctx.sessionId,
                  includeWriteTools: ctx.chatArtifactIntent,
                })
              ).specs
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
          persona: ctx.persona,
          agentEffort: ctx.agentEffort,
          disableReasoning: ctx.sendReasoningOff,
          developmentLoop: ctx.isAgentSession && ctx.toolsEnabled,
          cloudWorkspace: ctx.remoteSandboxReady === true,
          projectContext: ctx.isAgentSession
            ? (() => {
                const context = getProjectContext(ctx.sessionId)
                return context ? toContextPrompt(context) ?? undefined : undefined
              })()
            : undefined,
          workspaceContext: prepared.prefix ? undefined : workspaceContext,
          autonomyPrompt,
          memoryContext: ctx.memoryContext ?? undefined,
          projectRules:
            ctx.isAgentSession && !prepared.prefix
              ? (await getProjectRulesPrompt(ctx.sessionId)) ?? undefined
              : undefined,
          semanticContext:
            ctx.isAgentSession && !prepared.prefix
              ? (await buildSemanticContextPrompt(ctx.sessionId, prepared.question.content)) ?? undefined
              : undefined,
          skillsContext:
            ctx.isAgentSession && !prepared.prefix && ctx.engineSettings.skillEvolution
              ? getSkillsPrompt(prepared.question.content) ?? undefined
              : undefined,
          imageNotice: ctx.imageHonestyNotice ?? ctx.imageCapabilityNotice,
          searchNotice: ctx.searchNotice,
          threeDContext: ctx.request.threeD === true ? buildThreeDPrompt() : undefined,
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
              ? buildProgressiveTools(taskDomain, toolPolicyFor, pluginToolSpecs, {
                  chatMode: !ctx.isAgentSession,
                  sessionKey: ctx.sessionId,
                  availability: ctx.toolAvailability,
                  includeWriteTools: ctx.chatArtifactIntent,
                })
              : []
          const dedupedDecl = dedupeToolSpecs(toolsDecl)
          if (dedupedDecl.duplicates.length > 0) {
            bumpEngineCounter('duplicate_tools_dropped', dedupedDecl.duplicates.length)
            recordDiagnosticEvent(
              'toolContract',
              'tools.duplicates.dropped',
              dedupedDecl.duplicates.slice(0, 8).join(', ').slice(0, 160)
            )
          }
          ctx.tools = dedupedDecl.specs
          if (ctx.engineSettings.contextCompaction && ctx.agentTrail.length > 0) {
            const contextLength = Math.floor(
              ((ctx.fallbackModel && ctx.fallbackProviderRecord
                ? getModelInfoIn(ctx.fallbackProviderRecord, ctx.fallbackModel)?.contextLength
                : getModelInfoIn(ctx.snapshotProviderRecord, ctx.model)?.contextLength
              ) ?? UNKNOWN_CONTEXT_WINDOW_TOKENS) * ctx.contextWindowScale
            )
            const budget = Math.floor((contextLength > 0 ? contextLength : UNKNOWN_CONTEXT_WINDOW_TOKENS) * 0.22)
            if (ctx.trailTokens.value > budget) {
              void runtimeHooks.emitHook('beforeCompaction', {
                sessionId: ctx.sessionId,
                trailMessages: ctx.agentTrail.length,
                budgetTokens: budget,
              })
              const compacted = compactAgentTrail(ctx.agentTrail, budget)
              if (compacted.compacted) {
                resetTrail(ctx, compacted.trail)
              }
              void runtimeHooks.emitHook('afterCompaction', {
                sessionId: ctx.sessionId,
                compacted: compacted.compacted,
                summary: compacted.summary ?? null,
              })
              try {
                const { planContextBudget } = await import('../../../agent/contextBudget.js')
                await hydrateBuiltinSkillPrompts()
                const systemPrompt = getSystemPrompt(ctx.persona, {
                  developmentLoop: ctx.isAgentSession && ctx.toolsEnabled,
                  cloudWorkspace: ctx.remoteSandboxReady === true,
                })
                const plan = planContextBudget(
                  [
                    { kind: 'system_instructions', content: systemPrompt, protectRank: 0 },
                    { kind: 'current_user_message', content: ctx.request.question.content, protectRank: 0 },
                    { kind: 'agent_trail', content: ctx.agentTrail.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n').slice(0, 200_000), protectRank: 6 },
                    { kind: 'tool_results', content: compacted.summary ?? '', protectRank: 3 },
                    { kind: 'active_plan', content: '', protectRank: 2 },
                    { kind: 'checkpoint_info', content: '', protectRank: 4 },
                  ],
                  { contextWindow: contextLength }
                )
                if (plan.compactionReason) {
                  recordDiagnosticEvent('contextBudget', 'compact.trail', plan.compactionReason.slice(0, 160))
                }
              } catch {
                /* القياس لا يعطل الضغط أبدًا */
              }
            }
          }
          const openAIRequest = {
            ...baseRequest,
            ...(ctx.fallbackModel ? { model: ctx.fallbackModel } : {}),
            messages:
              ctx.agentTrail.length > 0
                ? [...baseRequest.messages, ...sanitizeTrailForResume(ctx.agentTrail)]
                : baseRequest.messages,
            ...(ctx.tools.length > 0 ? { tools: ctx.tools, tool_choice: 'auto' as const } : {}),
          }
          if (ctx.maxTokensStripped) {
            delete (openAIRequest as { max_tokens?: number }).max_tokens
          }
          ctx.toolCalls = [] as AgentToolCall[]
          void runtimeHooks.emitHook('beforeModelRequest', {
            sessionId: ctx.sessionId,
            round: ctx.engineRound,
            model: ctx.fallbackModel ?? ctx.model,
            toolCount: ctx.tools.length,
            isAgentSession: ctx.isAgentSession,
          })
          const modelRequestStartedAt = Date.now()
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
          void runtimeHooks.emitHook('afterModelResponse', {
            sessionId: ctx.sessionId,
            round: ctx.engineRound,
            hasToolCalls: ctx.toolCalls.length > 0,
            ms: Date.now() - modelRequestStartedAt,
          })
          if (routerLatencyTableHolder.current) {
            void import('../../../core/modelRouter.js')
              .then(({ recordLatency }) =>
                recordLatency(routerLatencyTableHolder.current!, ctx.fallbackModel ?? ctx.model, Date.now() - modelRequestStartedAt)
              )
              .catch(() => {})
          }
          if (ctx.toolCalls.length === 0 && !ctx.controller.signal.aborted) {
            const scanned = scanTextToolCalls(getReplyText(ctx.reply), { fenceTools: ctx.tools.length > 0 })
            if (scanned.calls.length > 0) {
              if (ctx.tools.length > 0) {
                const usable: AgentToolCall[] = []
                const droppedNotes: string[] = []
                let echoTarget = ''
                for (const call of scanned.calls) {
                  const canonical = resolveToolName(call.name)
                  if (ctx.AGENT_TOOL_NAMES.has(canonical) || isDynamicToolName(canonical)) {
                    usable.push({ ...call, name: canonical })
                    continue
                  }
                  let isEcho = false
                  try {
                    const params = JSON.parse(call.arguments || '{}') as Record<string, unknown>
                    const hinted = typeof params.tool === 'string' ? resolveToolName(params.tool) : ''
                    if (params.error && hinted && (ctx.AGENT_TOOL_NAMES.has(hinted) || isDynamicToolName(hinted))) {
                      echoTarget = hinted
                      isEcho = true
                    }
                  } catch {
                    /* وليست JSON — تُهمل كغيرها */
                  }
                  droppedNotes.push(isEcho ? `${call.name}→${echoTarget}` : call.name)
                }
                if (usable.length > 0) {
                  ctx.toolCalls = usable
                  bumpEngineCounter('text_tool_calls_parsed', usable.length)
                  recordDiagnosticEvent(
                    'toolContract',
                    'tools.text_call.parsed',
                    usable.map((call) => call.name).slice(0, 8).join(', ')
                  )
                }
                if (droppedNotes.length > 0) {
                  bumpEngineCounter('unknown_tool', droppedNotes.length)
                  recordDiagnosticEvent('toolContract', 'tools.text_call.dropped', droppedNotes.slice(0, 6).join(', '))
                  if (ctx.toolCalls.length === 0) {
                    pushTrail(ctx, {
                      role: 'user',
                      content:
                        'Progress note: your last reply contained tool-call markup that could not be executed' +
                        (echoTarget
                          ? ` — the intended ${echoTarget} call was rejected because its JSON arguments failed to parse`
                          : '') +
                        '. Re-emit that SAME tool call now with valid JSON: every double quote inside a string value must be escaped as \\\\. Tools you can call include: ' +
                        ctx.tools
                          .map((spec) => spec.function.name)
                          .slice(0, 24)
                          .join(', ') +
                        '.',
                    })
                  }
                }
              }
              ctx.reply = {
                ...ctx.reply,
                blocks: ctx.reply.blocks
                  .map((block) =>
                    block.type === 'text'
                      ? { ...block, text: scanTextToolCalls(block.text, { fenceTools: ctx.tools.length > 0 }).cleaned }
                      : block
                  )
                  .map((block) =>
                    block.type === 'text'
                      ? {
                          ...block,
                          text: block.text
                            .split('\n')
                            .filter((line) => !/^[*•\u2022]{1,5}$/.test(line.trim()))
                            .join('\n'),
                        }
                      : block
                  )
                  .filter((block) => block.type !== 'text' || block.text.trim()),
              }
              flush(ctx)
            }
          }
          if (ctx.toolCalls.length > 0) {
            ctx.toolCalls = ctx.toolCalls.map((call) => ({ ...call, name: resolveToolName(call.name) }))
          }
          if (
            ctx.toolCalls.length > 0 &&
            ctx.agentSteps >= ctx.AGENT_MAX_STEPS &&
            !ctx.controller.signal.aborted
          ) {
            const extension = tryExtendBudget(ctx.budgetState, {
              nextTranche: computeStepBudget(ctx),
              executed: ctx.executedTools.length,
              files: ctx.filesDelivered,
              deadlineRemainingMs: ctx.AGENT_LOOP_DEADLINE_MS - (Date.now() - ctx.loopStartedAt),
              dynamicBudget: ctx.engineSettings.dynamicStepBudget,
              progressExtension: ctx.engineSettings.progressBudgetExtension,
              aborted: ctx.controller.signal.aborted,
            })
            if (extension.extended) {
              ctx.budgetState = extension.state
              ctx.AGENT_MAX_STEPS = ctx.budgetState.maxSteps
              ctx.AGENT_ATTEMPT_BUDGET = deriveAttemptBudget(ctx.budgetState.maxSteps)
              settleStage(ctx, 
                emitStage(ctx, 'error_recovery', extension.reason),
                'done',
                'budget epoch granted'
              )
            } else if (ctx.budgetState.epochs === 0) {
              settleStage(ctx, 
                emitStage(ctx, 'error_recovery', `budget extension refused — ${extension.reason}`),
                'failed'
              )
            }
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
            if (
              ctx.toolCalls.length === 0 &&
              ctx.toolsEnabled &&
              ctx.agentToolsOffered &&
              ctx.tools.length > 0 &&
              !prepared.prefix &&
              !ctx.rescueUsed &&
              ctx.filesDelivered === 0 &&
              !ctx.controller.signal.aborted &&
              hasUndeliveredCodeBlock(getReplyText(ctx.reply))
            ) {
              ctx.rescueUsed = true
              settleStage(ctx, 
                emitStage(ctx, 'error_recovery', 'delivery rescue: asking the model to write files via write_file'),
                'done'
              )
              pushTrail(ctx, 
                { role: 'assistant', content: getReplyText(ctx.reply).slice(0, 6000) },
                {
                  role: 'user',
                  content:
                    'You pasted complete file content as code blocks. Deliver every complete file now using the write_file tool (path + full content, one call per file). Then reply with only a short summary listing the delivered files - the runtime shows delivered files in the Files panel and delivery cards automatically, so never repeat their contents.',
                }
              )
              continue
            }
            if (!ctx.controller.signal.aborted && ctx.isAgentSession && ctx.toolsEnabled && ctx.agentToolsOffered) {
              const replyHasClarificationCard = getReplyText(ctx.reply).includes('```gemo-interactive')
              if (!replyHasClarificationCard) {
                const progress = analyzeExecutionProgress(ctx.executedTools)
                if (ctx.toolCalls.length === 0 && artifactIntentDetected && ctx.filesDelivered === 0) {
                  const refusal = diagnoseToolRefusal(getReplyText(ctx.reply), ctx.tools.map((spec) => spec.function.name))
                  if (refusal.refused && refusal.reason === 'capability-misunderstanding' && !ctx.capabilityRefusalFixUsed) {
                    ctx.capabilityRefusalFixUsed = true
                    bumpEngineCounter('integrity_fix_round')
                    settleStage(ctx, 
                      emitStage(ctx, 'error_recovery', 'execution integrity: model refused to write files (capability misunderstanding) → targeted recovery instruction injected'),
                      'done'
                    )
                    pushTrail(ctx, 
                      { role: 'assistant', content: getReplyText(ctx.reply).slice(0, 6000) },
                      { role: 'user', content: refusal.instruction ?? '' }
                    )
                    continue
                  }
                  if (refusal.refused && refusal.reason === 'permission-stated' && !ctx.permissionRefusalFixUsed) {
                    ctx.permissionRefusalFixUsed = true
                    bumpEngineCounter('integrity_fix_round')
                    settleStage(ctx, 
                      emitStage(ctx, 'error_recovery', 'execution integrity: model cited a permission block → permission clarity instruction injected'),
                      'done'
                    )
                    pushTrail(ctx, 
                      { role: 'assistant', content: getReplyText(ctx.reply).slice(0, 6000) },
                      { role: 'user', content: refusal.instruction ?? '' }
                    )
                    continue
                  }
                }
                if (ctx.toolCalls.length === 0 && ctx.filesDelivered === 0 && ctx.fileWriteAttempts === 0) {
                  const claim = detectUnexecutedClaim(getReplyText(ctx.reply))
                  if (claim.claimed) {
                    ctx.deliveryClaimed = true
                    const claimDecision = correctiveRoundDecision({
                      roundsUsed: ctx.correctiveRoundsUsed,
                      realToolCallsSinceLastRound: progress.realCalls - ctx.lastRoundRealCalls,
                      filesDeliveredSinceLastRound: ctx.filesDelivered - ctx.lastRoundFilesDelivered,
                    })
                    if (claimDecision.allow && !ctx.claimFixUsed) {
                      ctx.claimFixUsed = true
                      ctx.correctiveRoundsUsed += 1
                      ctx.lastRoundRealCalls = progress.realCalls
                      ctx.lastRoundFilesDelivered = ctx.filesDelivered
                      bumpEngineCounter('integrity_fix_round')
                      settleStage(ctx, 
                        emitStage(ctx, 
                          'error_recovery',
                          `execution integrity: unexecuted claim ("${claim.marker}") — reply narrates file changes but 0 tools ran → corrective instruction injected (round ${ctx.correctiveRoundsUsed}/${MAX_CORRECTIVE_ROUNDS})`
                        ),
                        'done'
                      )
                      pushTrail(ctx, 
                        { role: 'assistant', content: getReplyText(ctx.reply).slice(0, 6000) },
                        { role: 'user', content: claim.instruction ?? '' }
                      )
                      continue
                    }
                    settleStage(ctx, 
                      emitStage(ctx, 
                        'error_recovery',
                        `execution integrity: unexecuted claim detected but corrective rounds stopped (${claimDecision.reason ?? 'unknown'}) — the claimed file changes were NOT executed`
                      ),
                      'failed',
                      claimDecision.reason === 'no-progress'
                        ? 'the model repeated the same narration without executing any tool'
                        : 'corrective budget exhausted'
                    )
                  }
                }
                const integrity = completionVerdict({
                  artifactIntent: artifactIntentDetected || ctx.deliveryClaimed,
                  filesDelivered: ctx.filesDelivered,
                  fileWriteAttempts: ctx.fileWriteAttempts,
                  toolSteps: ctx.agentSteps,
                  discoveryCalls: progress.discoveryCalls,
                  realToolCalls: progress.realCalls,
                  claimedDelivery: ctx.deliveryClaimed,
                })
                if (integrity.outcome === 'discovery-only-progress' || integrity.outcome === 'missing-artifact') {
                  const decision = correctiveRoundDecision({
                    roundsUsed: ctx.correctiveRoundsUsed,
                    realToolCallsSinceLastRound: progress.realCalls - ctx.lastRoundRealCalls,
                    filesDeliveredSinceLastRound: ctx.filesDelivered - ctx.lastRoundFilesDelivered,
                  })
                  if (decision.allow && integrity.instruction) {
                    ctx.correctiveRoundsUsed += 1
                    ctx.lastRoundRealCalls = progress.realCalls
                    ctx.lastRoundFilesDelivered = ctx.filesDelivered
                    bumpEngineCounter('integrity_fix_round')
                    settleStage(ctx, 
                      emitStage(ctx, 
                        'error_recovery',
                        `execution integrity: ${integrity.outcome} (${ctx.filesDelivered} file(s) delivered · ${ctx.fileWriteAttempts} write attempt(s) · corrective round ${ctx.correctiveRoundsUsed}/${MAX_CORRECTIVE_ROUNDS}) → corrective instruction injected`
                      ),
                      'done'
                    )
                    pushTrail(ctx, 
                      { role: 'assistant', content: getReplyText(ctx.reply).slice(0, 6000) },
                      { role: 'user', content: integrity.instruction }
                    )
                    continue
                  }
                  settleStage(ctx, 
                    emitStage(ctx, 
                      'error_recovery',
                      `execution integrity: corrective rounds stopped (${decision.reason ?? 'unknown'}) — outcome remains ${integrity.outcome}`
                    ),
                    'failed',
                    decision.reason === 'no-progress'
                      ? 'no real progress since the last corrective round — further injections would repeat the same failure'
                      : 'corrective budget exhausted'
                  )
                }
                if (integrity.outcome === 'missing-artifact' && ctx.filesDelivered === 0) {
                  settleStage(ctx, 
                    emitStage(ctx, 'completion', `${ctx.agentSteps} tool step(s) · 0 file(s) delivered · requested artifact NOT delivered`),
                    'failed',
                    'execution integrity: artifact missing after correction rounds'
                  )
                }
              }
            }
            if (ctx.filesDelivered > 0 && !ctx.controller.signal.aborted) {
              const deliveredFiles = extractDeliveryFiles(getReplyText(ctx.reply))
              const toCheck =
                ctx.deliveredFileBlocks.length > 0
                  ? ctx.deliveredFileBlocks.map((block) => ({
                      name: block.name,
                      language: block.language,
                      code: block.content,
                      bytes: new TextEncoder().encode(block.content).length,
                    }))
                  : deliveredFiles
              if (toCheck.length > 0) {
                const verifyId = emitStage(ctx, 'verification', `checking ${toCheck.length} delivered file(s)`)
                let independentIssues: string[] = []
                try {
                  const { isWorkspaceAvailable, readWorkspaceEntry } = await import('../../../agent/workspaceFsTools.js')
                  if (await isWorkspaceAvailable()) {
                    const entries = []
                    for (const file of toCheck) {
                      try {
                        const disk = await readWorkspaceEntry(ctx.sessionId, file.name)
                        const diskText = typeof disk === 'string' ? disk : ''
                        entries.push({
                          name: file.name,
                          declaredContent: file.code,
                          existsOnDisk: diskText.length > 0,
                          bytesOnDisk: new TextEncoder().encode(diskText).length,
                          diskPreview: diskText,
                        })
                      } catch {
                        entries.push({
                          name: file.name,
                          declaredContent: file.code,
                          existsOnDisk: false,
                          bytesOnDisk: 0,
                          diskPreview: null,
                        })
                      }
                    }
                    const report = verifyArtifactDeliveries(prepared.question.content, entries)
                    independentIssues = report.checks
                      .filter((item) => !item.ok)
                      .map((item) => `independent verification · ${item.name}: ${item.detail}`)
                    if (!report.ok) {
                      ctx.independentVerificationIssues = independentIssues.slice(0, 6)
                    }
                  }
                } catch {
                }
                // الجولة 5: استيراد ديناميكي — acorn لا يدخل الحزمة الابتدائية، ويُحمَّل
                // فقط عند التحقق من ملفات مُسلّمة (مسار Work)
                const { runSelfCheck, deepCheckTs } = await import('../../../agent/selfCheck.js')
                const check = runSelfCheck(toCheck)
                ctx.lastSelfCheck = check
                settleStage(ctx, 
                  verifyId,
                  check.ok && independentIssues.length === 0 ? 'done' : 'failed',
                  check.ok && independentIssues.length === 0
                    ? `${toCheck.length} file(s) verified`
                    : `${check.checks.filter((item) => !item.ok).length + independentIssues.length} issue(s) found`
                )
                void deepCheckTs(toCheck, check.checks)
                  .then((upgraded) => {
                    if (upgraded !== check.checks) {
                      const ok = upgraded.every((item) => item.ok)
                      ctx.lastSelfCheck = {
                        ...check,
                        checks: upgraded,
                        ok,
                        allRigorous: check.allRigorous && ok,
                        at: Date.now(),
                      }
                    }
                  })
                  .catch(() => {
                  })
              }
            }
            if (ctx.isAgentSession && !ctx.pathFixUsed && !ctx.controller.signal.aborted && getReplyText(ctx.reply).trim()) {
              try {
                const workspacePaths = (await listWorkspaceTree(ctx.sessionId)).map((file) => file.path)
                if (workspacePaths.length > 0) {
                  const verification = verifyClaimedPaths(
                    getReplyText(ctx.reply),
                    workspacePaths,
                    ctx.deliveredFileBlocks.map((block) => block.name)
                  )
                  if (!verification.ok && verification.missing.length > 0) {
                    ctx.pathFixUsed = true
                    ctx.pathVerificationTriggered = true
                    settleStage(ctx, 
                      emitStage(ctx, 'error_recovery', `path verification: ${verification.missing.length} claimed path(s) not found`),
                      'done'
                    )
                    pushTrail(ctx, 
                      { role: 'assistant', content: getReplyText(ctx.reply).slice(0, 6000) },
                      {
                        role: 'user',
                        content: `PATH VERIFICATION FAILED: your reply claims to have created/edited the following path(s), but they do NOT exist in the session workspace: ${verification.missing.join(', ')}. Either perform the claimed actions now with the real file tools (write_file / edit_file on the real paths), or correct the reply to name only paths that actually exist. Never reference a file path that is not real.`,
                      }
                    )
                    continue
                  }
                }
              } catch {
              }
            }
            const maxQualityFixRounds = Math.max(0, ctx.engineSettings.maxAutoFixRounds ?? 2)
            if (
              ctx.engineSettings.qualityGate !== false &&
              ctx.toolsEnabled &&
              !ctx.controller.signal.aborted &&
              (ctx.agentSteps >= 3 || (artifactIntentDetected && ctx.filesDelivered === 0))
            ) {
              const judgeEvidence: JudgeEvidence = {
                request: prepared.question.content,
                files: extractDeliveryFiles(getReplyText(ctx.reply)).map((file) => file.name),
                checks: ctx.lastSelfCheck?.checks ?? [],
                preview: null,
                toolSteps: ctx.agentSteps,
                answerExcerpt: getReplyText(ctx.reply),
                imageRequested:
                  imageIntentDetected ||
                  ctx.request.image === true ||
                  ctx.request.gif === true ||
                  hasImageIntent(prepared.question.content),
                imagesGenerated: ctx.imagesGenerated,
                svgFilesWritten: ctx.deliveredFileBlocks.filter((block) =>
                  block.name.toLowerCase().endsWith('.svg')
                ).length,
              }
              const judgeId = emitStage(ctx, 
                'judgment',
                `judge review (round ${ctx.qualityFixRounds + 1}/${Math.max(1, maxQualityFixRounds)})`
              )
              const verdict = await runJudge({
                context: ctx.providerContext,
                model: ctx.fallbackModel ?? ctx.model,
                evidence: judgeEvidence,
                signal: ctx.controller.signal,
              })
              if (verdict) {
                cognitiveBus.publish(judgeVerdictEvent(verdict.verdict, verdict.score, ctx.sessionId))
              }
              if (verdict && verdict.verdict === 'fail') {
                if (maxQualityFixRounds === 0) {
                  settleStage(ctx, 
                    judgeId,
                    'failed',
                    `judge: fail (${verdict.score}/100)${verdict.note ? ` · ${verdict.note}` : ''} — review-only mode (auto-fix off), see final answer for the judge note`
                  )
                  ctx.reply = {
                    ...ctx.reply,
                    blocks: [
                      ...ctx.reply.blocks,
                      {
                        type: 'text',
                        isTemplate: true,
                        text: `Quality review (judge): FAIL — ${verdict.score}/100${verdict.note ? ` · ${verdict.note}` : ''}. Auto-fix is disabled in Agent Engine settings; review the noted issues and ask for a fix if needed.`,
                      },
                    ],
                  }
                } else if (ctx.qualityFixRounds < maxQualityFixRounds) {
                  ctx.qualityFixRounds += 1
                  settleStage(ctx, 
                    judgeId,
                    'failed',
                    `judge: fail (${verdict.score}/100)${verdict.note ? ` · ${verdict.note}` : ''} — auto-fix round ${ctx.qualityFixRounds}`
                  )
                  pushTrail(ctx, 
                    { role: 'assistant', content: getReplyText(ctx.reply).slice(0, 4000) },
                    { role: 'user', content: buildFixInstruction(verdict, ctx.qualityFixRounds, Math.max(1, maxQualityFixRounds)) }
                  )
                  continue
                }
                settleStage(ctx, 
                  judgeId,
                  'failed',
                  `judge: fail (${verdict.score}/100)${verdict.note ? ` · ${verdict.note}` : ''} — auto-fix rounds exhausted, delivering with known issues`
                )
              }
              settleStage(ctx, 
                judgeId,
                'done',
                verdict
                  ? `judge: pass (${verdict.score}/100)${verdict.note ? ` · ${verdict.note}` : ''}`
                  : 'judge unavailable — gate skipped'
              )
            }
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
        if (ctx.isAgentSession && ctx.filesDelivered > 0) {
          const deliveredBodies = new Set(
            ctx.reply.blocks.flatMap((block) =>
              block.type === 'text' && block.isDelivery
                ? extractDeliveryFiles(block.text).map((file) => file.code.replace(/\s+/g, ' ').trim())
                : []
            )
          )
          if (deliveredBodies.size > 0) {
            ctx.reply = {
              ...ctx.reply,
              blocks: ctx.reply.blocks.flatMap((block): ReplyBlock[] => {
                if (block.type !== 'text' || block.isDelivery) {
                  return [block]
                }
                const deduped = stripDuplicateDeliveries(block.text, deliveredBodies)
                return deduped ? [{ ...block, text: deduped }] : []
              }),
            }
          }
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
          if (ctx.engineSettings.memoryEnabled && !ctx.learnedThisTask && (ctx.filesDelivered > 0 || ctx.agentSteps >= 8) && !ctx.request.prefix) {
            const fileNames = extractDeliveryFiles(getReplyText(ctx.reply)).map((file) => file.name).slice(0, 6).join(', ')
            const verified = ctx.lastSelfCheck ? (ctx.lastSelfCheck.ok ? 'self-check verified' : 'self-check found issues') : 'self-check not run'
            rememberTraced(
              `Task done: "${ctx.request.question.content.replace(/\s+/g, ' ').slice(0, 110)}" — ${ctx.filesDelivered} file(s)${fileNames ? ` (${fileNames})` : ''}, ${ctx.agentSteps} tool steps, ${verified}.`,
              'workflow',
              { source: 'auto', baseScore: 0.55 }
            )
          }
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
                  block.type === 'plan_step' ||
                  block.type === 'plugin_auth'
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
        ctx.reply = settleReply(ctx.reply, ctx.controller.signal.aborted ? 'stopped' : 'done', Date.now())
        if (!ctx.controller.signal.aborted) {
          try {
            const { recordChatCompletionOutcome } = await import('../../../providers/operationRegistry.js')
            recordChatCompletionOutcome(ctx.providerContext.id, ctx.model, { ok: true })
          } catch {
          }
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
            const currentId = ctx.fallbackContext?.id ?? getProviderContext().id
            const selection = selectFallback(
              useProviders
                .getState()
                .providers.filter((item) => item.kind === 'openai')
                .map((item) => {
                  const dm = item.defaultModel ?? item.models.find((m) => isChatCapableModel(m))?.id ?? null
                  const model = item.models.find((m) => m.id === dm)
                  const caps = model ? getModelCapabilities(item as unknown as { id: string; kind: string }, model) : undefined
                  return {
                    id: item.id,
                    label: item.name,
                    baseUrl: item.baseUrl,
                    apiKey: (item.apiKey ?? '').trim(),
                    defaultModel: dm,
                    health: 'healthy' as const,
                    capabilities: caps
                      ? {
                          streaming: caps.streaming === 'supported',
                          toolCalling: caps.toolCalling === 'supported',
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
            if (candidate) {
              const providerRecord = useProviders.getState().providers.find((item) => item.id === candidate.id)
              if (providerRecord) {
                ctx.providerFallbackUsed = true
                ctx.fallbackContext = getProviderContext(providerRecord)
                ctx.fallbackModel = candidate.defaultModel
                ctx.fallbackProviderRecord = providerRecord
                const recoveryId = emitStage(ctx, 
                  'error_recovery',
                  `rate limited → switching to provider "${candidate.label}"${ctx.fallbackModel ? ` (${ctx.fallbackModel})` : ''}`
                )
                settleStage(ctx, recoveryId, 'done')
                showToast({
                  key: 'providerFallbackNotice',
                  params: { provider: candidate.label },
                })
                attempt -= 1
                continue
              }
            }
          }
          if (ctx.rateLimitRetries < ctx.engineSettings.rateLimitMaxRetries) {
            ctx.rateLimitRetries += 1
            const info = readRateLimitInfo(error)
            const delay = computeBackoff(ctx.rateLimitRetries, info.retryAfterMs)
            const waitSeconds = Math.max(1, Math.round(delay / 1000))
            const recoveryId = emitStage(ctx, 
              'error_recovery',
              `rate limit detected · waiting ${waitSeconds}s before retry ${ctx.rateLimitRetries}/${ctx.engineSettings.rateLimitMaxRetries}`
            )
            setAgentPhase(ctx.sessionId, 'waiting')
            const survived = await waitWithAbort(delay, ctx.controller.signal)
            if (!survived) {
              settleStage(ctx, recoveryId, 'failed', 'cancelled while waiting')
              ctx.reply = settleReply(ctx.reply, 'stopped', Date.now())
              break
            }
            settleStage(ctx, recoveryId, 'done', 'resuming task')
            attempt -= 1
            continue
          }
          settleStage(ctx, 
            emitStage(ctx, 'error_recovery', 'rate limit retries exhausted'),
            'failed'
          )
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
          markEffortUnsupported(ctx.requestContext.id, ctx.requestModel)
          notifySystem({ key: 'notificationEffortDisabled' }, null)
          settleStage(ctx, emitStage(ctx, 'error_recovery', 'reasoning_effort rejected → resending without it'), 'done')
          continue
        }
        if (!receivedContent && !ctx.maxTokensRetried && isMaxTokensRejected(error)) {
          ctx.maxTokensRetried = true
          ctx.maxTokensStripped = true
          settleStage(ctx, emitStage(ctx, 'error_recovery', 'max_tokens rejected → resending without it'), 'done')
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && ctx.reply.stopReason) {
          ctx.reply = settleReply(ctx.reply, 'done', Date.now())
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
          ctx.reply = settleReply(ctx.reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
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
  if (ctx.reply.status === 'done' && ctx.isAgentSession && ctx.toolsEnabled && ctx.agentSteps > 0 && !ctx.controller.signal.aborted) {
    const taskSummary = ctx.request.question.content
    if (ctx.pathVerificationTriggered) {
      recordImprovementObservation('path-verification', ctx.sessionId, taskSummary, 'Path verification blocked a final answer: it referenced workspace path(s) that do not exist.')
    }
    if (ctx.qualityFixRounds > 0) {
      const issues = ctx.lastSelfCheck
        ? ctx.lastSelfCheck.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.note ?? 'failed'}`).join('; ')
        : ''
      recordImprovementObservation('quality-fix', ctx.sessionId, taskSummary, `Judge auto-fix rounds: ${ctx.qualityFixRounds}.${issues ? ` Self-check issues: ${issues.slice(0, 300)}` : ''}`)
    }
    if (ctx.loopGuardTool && ctx.loopGuardRepeats >= 3) {
      recordImprovementObservation('loop-guard', ctx.sessionId, taskSummary, `Tool call "${ctx.loopGuardTool}" repeated ${ctx.loopGuardRepeats} times with identical arguments (loop guard triggered).`)
    }
  }
  const waiter = replyWaiters.get(ctx.reply.id)
  if (waiter) {
    replyWaiters.delete(ctx.reply.id)
    waiter(ctx.reply.status)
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
      maybeAutoReadAloud(ctx.reply.id, text)
    }
  }
  if (ctx.reply.usage && (ctx.reply.status === 'done' || ctx.reply.status === 'stopped')) {
    recordUsage(
      ctx.requestContext,
      ctx.requestModel,
      getModelInfoIn(ctx.snapshotProviderRecord, ctx.requestModel),
      ctx.reply.usage,
      ctx.sessionId
    )
  }
  notifyReplySettled(ctx.sessionId, ctx.reply)
  notifyReplyError(ctx.reply)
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
  if (get().streaming[ctx.sessionId] === undefined) {
    clearStreamPulse(ctx.sessionId)
  }
  if (get().streaming[ctx.sessionId] === undefined) {
    dequeueQueuedSend(ctx.sessionId)
  }
  persist(ctx.sessionId)
  if (ctx.reply.status === 'done' || ctx.reply.status === 'stopped' || ctx.reply.status === 'error') {
    cognitiveBus.publish(taskSettleEvent(ctx.sessionId, ctx.reply.status))
    void runtimeHooks.emitHook('onSessionEnd', {
      sessionId: ctx.sessionId,
      mode: ctx.isAgentSession ? 'agent' : 'chat',
      status: ctx.reply.status === 'done' || ctx.reply.status === 'stopped' ? ctx.reply.status : 'error',
    })
  }
  const settledSession = getSession(ctx.sessionId)
  if (
    settledSession &&
    ctx.isAgentSession &&
    (ctx.reply.status === 'done' || ctx.reply.status === 'stopped')
  ) {
    updateProjectContext(ctx.sessionId, settledSession)
  }
  if (
    ctx.reply.status === 'done' &&
    ctx.reply.stopReason === 'max_tokens' &&
    ctx.reply.prefix === true &&
    !ctx.controller.signal.aborted &&
    hasRenderableContent(ctx.reply) &&
    !ctx.request.resume &&
    ctx.request.plan !== true &&
    ctx.request.image !== true &&
    ctx.request.gif !== true &&
    ctx.request.threeD !== true &&
    (ctx.request.autoContinueDepth ?? 0) < MAX_AUTO_CONTINUE_ROUNDS &&
    canContinueReply({ ...ctx.reply, status: 'done' })
  ) {
    const depth = (ctx.request.autoContinueDepth ?? 0) + 1
    window.setTimeout(() => {
      if (
        deletingSessions.has(ctx.sessionId) ||
        get().streaming[ctx.sessionId] !== undefined ||
        !getSession(ctx.sessionId)
      ) {
        return
      }
      void streamReply(
        ctx.sessionId,
        {
          ...ctx.reply,
          status: 'pending',
          stopReason: undefined,
          stopDetails: undefined,
          error: undefined,
        },
        {
          history: ctx.request.history,
          question: ctx.request.question,
          prefix: ctx.reply,
          ...(ctx.request.tools === true ? { tools: true } : {}),
          autoContinueDepth: depth,
        }
      )
    }, AUTO_CONTINUE_DELAY_MS)
  }
  }
}
