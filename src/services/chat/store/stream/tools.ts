import { createId } from '../../../../utils/id.js'
import type { AgentToolCall } from '../../../api/types.js'
import { getModelInfoIn } from '../../../providers/store.js'
import { getToolPolicy } from '../../../integrations/store.js'
import { createAgentStep, fallbackHintFor, type ToolContext } from '../../../tools/tools.js'
import { noteToolUsage } from '../../../tools/toolDiscovery.js'
import { validateToolInput } from '../../../tools/toolSchema.js'
import { serializeForModel, toUnifiedResult, capToolOutput } from '../../../tools/toolResult.js'
import { resolvePermission } from '../../../tools/permissions.js'
import { bumpAgentSteps, setAgentPhase } from '../../../tools/runtime.js'
import type { AgentToolName, PluginAuthPart } from '../../../tools/types.js'
import { summarizeArgs } from '../../../tools/checkpoints.js'
import { validateToolResult } from '../../../tools/validation.js'
import { compactAgentTrail } from '../../../tools/contextCompact.js'
import { UNKNOWN_CONTEXT_WINDOW_TOKENS } from '../../openaiRequest.js'
import { getPluginToolPolicy, isPluginToolName } from '../../../tools/pluginTools.js'
import { getDynamicToolPolicy, isDynamicToolName, executeDynamicToolHardened } from '../../../tools/mcpManager.js'
import { toolMetrics } from '../../../tools/toolMetrics.js'
import { bumpEngineCounter } from '../../../tools/toolDiagnostics.js'
import { analyzeExecutionProgress, DISCOVERY_STREAK_LIMIT, discoveryBudgetRefusal, isArtifactTool, isDiscoveryTool } from '../../../tools/toolContract.js'
import { recordFileWrite } from '../../../tools/fileTracker.js'
import { requestToolApproval } from '../../../notifications/store.js'
import { toolActivity } from '../../activity.js'
import { translate } from '../../../../i18n/index.js'
import { collectProjectFiles } from '../engine.js'
import { executeHardened, executeHardenedPlugin } from '../../../tools/toolExecution.js'
import {
  emitStage,
  settleStage,
  startStageHeartbeat,
  pushTrail,
  resetTrail,
  saveLoopCheckpoint,
  isKnownTool,
  flush,
  type TurnState,
} from './context.js'

export const executeToolCall = async (ctx: TurnState, call: AgentToolCall): Promise<void> => {
  let paired = false
  const pairResult = (content: string) => {
    if (paired) {
      return
    }
    paired = true
    pushTrail(ctx, {
      role: 'tool',
      tool_call_id: call.id,
      content,
    })
  }
  if (ctx.controller.signal.aborted) {
    pairResult('Cancelled: the run was stopped before this tool could execute.')
    return
  }
  let execStageId: string | undefined
  let stopStageHeartbeat: (() => void) | undefined
  try {
    const name = call.name as AgentToolName
  if (name === 'memory_save' || name === 'skill_save') {
    ctx.learnedThisTask = true
  }
  if (ctx.blockedRepeatCalls.has(call.id)) {
    return
  }
  const validation = validateToolInput(call.name, call.arguments)
  if (!validation.ok) {
    bumpEngineCounter('schema_rejected')
    const detail = validation.issues.join('; ')
    settleStage(ctx, emitStage(ctx, 'permission_check', `${name} · input rejected`), 'failed', detail.slice(0, 120))
    const unknownTool = validation.issues.some((issue) => issue.startsWith('unknown tool'))
    const availableNames = ctx.tools
      .map((spec) => spec.function.name)
      .filter((value, index, all) => all.indexOf(value) === index)
      .slice(0, 40)
      .join(', ')
    pairResult(
      `Input rejected by schema validation: ${detail}. ${
        unknownTool
          ? `Available tools: ${availableNames}. Pick the closest real tool and retry once.`
          : 'Fix the arguments and call again.'
      }`
    )
    return
  }
  const input = validation.input
  if (isDiscoveryTool(name)) {
    const discoveryProgress = analyzeExecutionProgress(ctx.executedTools)
    if (discoveryProgress.trailingDiscoveryStreak >= DISCOVERY_STREAK_LIMIT) {
      bumpEngineCounter('discovery_budget_blocked')
      settleStage(ctx, 
        emitStage(ctx, 'permission_check', `${name} · discovery budget exhausted`),
        'failed',
        `${DISCOVERY_STREAK_LIMIT} discovery-only calls in a row — act with the real tools now`
      )
      const refusalStep = createAgentStep(name, input)
      ctx.reply = {
        ...ctx.reply,
        blocks: [
          ...ctx.reply.blocks,
          {
            ...refusalStep,
            status: 'failed' as const,
            endedAt: Date.now(),
            result: {
              summary: 'discovery budget exhausted',
              detail: 'discovery is reconnaissance, not execution — the tools above are already active',
            },
          },
        ],
      }
      flush(ctx)
      pairResult(discoveryBudgetRefusal(name))
      return
    }
  }
  if (!isKnownTool(ctx, name)) {
    bumpEngineCounter('unknown_tool')
    const nearest = [...new Set(ctx.tools.map((spec) => spec.function.name))].slice(0, 12).join(', ')
    pairResult(
      `Unknown tool "${call.name}". It is not part of this workspace's tool registry, so it was classified as unknown and NOT executed. Closest declared tools: ${nearest}. Use tool_search with keywords (or tool_list_available) to discover the real callable tools.`
    )
    return
  }
  const toolOrigin = isPluginToolName(name)
    ? ('plugin' as const)
    : isDynamicToolName(name)
      ? ('mcp' as const)
      : ('builtin' as const)
  const policy = isPluginToolName(name)
    ? getPluginToolPolicy(name)
    : isDynamicToolName(name)
      ? getDynamicToolPolicy(name)
      : getToolPolicy(name)
  // الجولة 6: قرار واحد من resolvePermission — استثناء قراءة GET/HEAD مركزي هناك،
  // وسياسة ask الصريحة للمستخدم بقت محترمة (الكود القديم كان يتجاوزها على GET)
  const decision = resolvePermission(name, policy, toolOrigin, input)
  if (decision.action === 'block') {
    bumpEngineCounter('permission_denied')
    const readonlyBlock = decision.reason.includes('Read Only')
    settleStage(ctx, 
      emitStage(ctx, 'permission_check', `${name} · ${readonlyBlock ? 'blocked by Read Only mode' : 'not permitted'}`),
      'failed',
      readonlyBlock ? 'read-only permission mode' : 'denied'
    )
    pairResult(
      readonlyBlock
        ? `Tool "${name}" was blocked: the workspace is in Read Only mode (Settings → Agent Engine → Permissions). Only read/search/analysis tools are allowed. Tell the user, or suggest switching to Standard.`
        : `Tool "${name}" is disabled or denied by the tool policy (Settings → Integrations → Tools). Continue without it and explain briefly.`
    )
    return
  }
  let approved = decision.action === 'run'
  if (decision.action === 'approve') {
    const permissionStageId = emitStage(ctx, 'permission_check', name)
    setAgentPhase(ctx.sessionId, 'waiting', { tool: name })
    const approvalMapping = toolActivity(name, { input, status: 'running' })
    const approvalLabel = approvalMapping.label
    const actionText =
      approvalLabel.kind === 'key'
        ? translate(approvalLabel.key, approvalLabel.params)
        : approvalLabel.text
    approved = await requestToolApproval(
      { key: 'notificationApprovalTitle' },
      { key: 'notificationApprovalBodyGeneric', params: { action: actionText } },
      60_000,
      ctx.controller.signal,
      { sessionId: ctx.sessionId, tool: name, detail: actionText }
    )
    if (ctx.controller.signal.aborted) {
      settleStage(ctx, permissionStageId, 'failed', 'cancelled')
      pairResult('Cancelled: the run was stopped before this tool could execute.')
      return
    }
    if (resolvePermission(name, policy, toolOrigin).action === 'block') {
      settleStage(ctx, permissionStageId, 'failed', 'permission revoked during approval window')
      pairResult(
        `Tool "${name}" was blocked after approval: the permission mode or the tool policy changed while approval was pending. Continue without it and explain briefly.`
      )
      return
    }
    settleStage(ctx, permissionStageId, approved ? 'done' : 'failed', approved ? 'approved' : 'declined by user')
  }
  const step = createAgentStep(name, input)
  if (!approved) {
    ctx.reply = {
      ...ctx.reply,
      blocks: [
        ...ctx.reply.blocks,
        { ...step, status: 'user_cancelled', endedAt: Date.now() },
      ],
    }
    flush(ctx)
    pairResult('The user declined this tool call. Continue without it and explain briefly if needed.')
    return
  }
  execStageId = emitStage(ctx, 'tool_execution', name)
  stopStageHeartbeat = startStageHeartbeat(ctx, execStageId, name)
  ctx.executedTools.push(name)
  if (isArtifactTool(name)) {
    ctx.fileWriteAttempts += 1
  }
  ctx.reply = { ...ctx.reply, blocks: [...ctx.reply.blocks, { ...step, round: ctx.engineRound }] }
  flush(ctx)
  bumpAgentSteps(ctx.sessionId, name)
  const toolContext: ToolContext = {
    provider: ctx.providerContext,
    signal: ctx.controller.signal,
    projectFiles: () => collectProjectFiles(ctx.sessionId),
    workspaceSessionId: ctx.sessionId,
    model: ctx.requestModel,
    compactTrail: () => {
      const contextLength = Math.floor(
        (getModelInfoIn(ctx.snapshotProviderRecord, ctx.model)?.contextLength ?? UNKNOWN_CONTEXT_WINDOW_TOKENS) *
          ctx.contextWindowScale
      )
      const budget = Math.floor((contextLength > 0 ? contextLength : UNKNOWN_CONTEXT_WINDOW_TOKENS) * 0.22)
      const compacted = compactAgentTrail(ctx.agentTrail, budget)
      if (compacted.compacted) {
        resetTrail(ctx, compacted.trail)
      }
      return { compacted: compacted.compacted, summary: compacted.summary }
    },
  }
  const execStartedAt = Date.now()
  let result: import('../../../tools/tools.js').ToolExecuteResult & {
    fileBlocks?: { name: string; language: string; content: string }[]
  }
  let imageToolRef: string | null = null
    if (name === 'image_generate' && !ctx.controller.signal.aborted) {
      const queuedPrompt =
        typeof (input as { prompt?: unknown }).prompt === 'string'
          ? ((input as { prompt: string }).prompt.trim().slice(0, 200))
          : ''
      if (queuedPrompt) {
        imageToolRef = `toolimg_${call.id}`
        ctx.reply = {
          ...ctx.reply,
          blocks: [
            ...ctx.reply.blocks,
            {
              type: 'image',
              image: { url: '', prompt: queuedPrompt },
              startedAt: Date.now(),
              toolRef: imageToolRef,
            },
          ],
        }
        flush(ctx)
      }
    }
    try {
      result = isPluginToolName(name)
        ? await executeHardenedPlugin(name, input, toolContext)
        : isDynamicToolName(name)
          ? await executeDynamicToolHardened(name, input, toolContext)
          : await executeHardened(name, input, toolContext)
    } catch (error) {
      result = {
        ok: false,
        summary: `${name} crashed`,
        output: `Tool "${name}" threw an unexpected error: ${
          error instanceof Error ? error.message : String(error)
        }. Treat it as failed and continue with another approach.`,
        reason: ctx.controller.signal.aborted ? 'aborted' : 'provider_error',
      }
    }
    if (!result.ok && imageToolRef) {
      ctx.reply = {
        ...ctx.reply,
        blocks: ctx.reply.blocks.filter(
          (block) => !(block.type === 'image' && block.toolRef === imageToolRef)
        ),
      }
      flush(ctx)
    }
  stopStageHeartbeat?.()
  settleStage(ctx, execStageId, result.ok ? 'done' : 'failed', result.summary)
  if (!result.ok && name === ctx.failStreakTool) {
    ctx.failStreakCount += 1
  } else if (!result.ok) {
    ctx.failStreakTool = name
    ctx.failStreakCount = 1
  } else {
    ctx.failStreakTool = ''
    ctx.failStreakCount = 0
  }
  if (ctx.failStreakCount >= 3) {
    settleStage(ctx, 
      emitStage(ctx, 
        'error_recovery',
        `loop detected: "${name}" failed 3× in a row (different arguments) → corrective instruction injected`
      ),
      'done',
      'corrective instruction injected'
    )
    pushTrail(ctx, {
      role: 'user',
      content: `Progress note: the "${name}" tool has failed 3 times in a row with different arguments. Stop retrying it with variations - the approach itself is wrong. Switch to a different tool or strategy, or deliver the final answer honestly stating what could not be done.`,
    })
    ctx.failStreakTool = ''
    ctx.failStreakCount = 0
  }
  ctx.reply = {
    ...ctx.reply,
    blocks: ctx.reply.blocks.map((block) =>
      block.type === 'agent_step' && block.id === step.id
        ? {
            ...block,
            status: result.ok
              ? 'done'
              : result.reason && result.reason !== 'aborted'
                ? result.reason
                : ctx.controller.signal.aborted
                  ? ('aborted' as const)
                  : ('failed' as const),
            endedAt: Date.now(),
            result: {
              summary: result.summary,
              detail: result.output.slice(
                0,
                name === 'image_edit' ? 2400 : 500
              ),
              ...(result.ok && result.fileBlock
                ? {
                    file: {
                      name: result.fileBlock.name,
                      language: result.fileBlock.language,
                      content: result.fileBlock.content.slice(0, 4000),
                      truncated: result.fileBlock.content.length > 4000,
                    },
                  }
                : {}),
            },
          }
        : block
    ),
  }
  if (result.ok) {
    settleStage(ctx, emitStage(ctx, 'observation', result.summary.slice(0, 80)), 'done')
  }
  let evaluationIssues: string[] | null = null
  if (result.ok && !result.authRequest) {
    const evaluation = validateToolResult(name, input, result)
    settleStage(ctx, 
      emitStage(ctx, 'evaluation', evaluation.ok ? 'output valid' : evaluation.issues[0]),
      evaluation.ok ? 'done' : 'failed',
      evaluation.ok ? undefined : evaluation.issues.join('; ')
    )
    if (!evaluation.ok) {
      evaluationIssues = evaluation.issues
    }
  }
  if (result.authRequest) {
    const authPart: PluginAuthPart = {
      type: 'plugin_auth',
      id: `auth_${createId()}`,
      app: result.authRequest.app,
      tool: result.authRequest.tool,
      createdAt: Date.now(),
    }
    ctx.reply = { ...ctx.reply, blocks: [...ctx.reply.blocks, authPart] }
  }
  if (result.ok && result.fileBlock) {
    ctx.filesDelivered += 1
    ctx.deliveredFileBlocks.push(result.fileBlock)
    {
      try {
        const liveContent = result.fileBlock!.content
        const { syncLiveProjectFile } = await import('../../../preview/webProjectState.js')
        syncLiveProjectFile(ctx.sessionId, {
          name: result.fileBlock!.name,
          language: result.fileBlock!.language,
          content: liveContent,
        })
        const artifactsState = await import('../../../../components/artifacts/artifactsPanelState.js')
        const lowerName = result.fileBlock!.name.toLowerCase()
        const previewKind = lowerName.endsWith('.svg')
          ? ('svg' as const)
          : lowerName.endsWith('.html') || lowerName.endsWith('.htm')
            ? ('html' as const)
            : lowerName.endsWith('.md') || lowerName.endsWith('.markdown')
              ? ('markdown' as const)
              : null
        if (previewKind) {
          const entryKey = `tracker-${ctx.sessionId}/${result.fileBlock!.name}`
          const canvasState = artifactsState.useArtifactsPanel.getState()
          if (canvasState.artifact?.entry !== entryKey) {
            artifactsState.openLiveArtifact(entryKey, {
              kind: previewKind,
              language: result.fileBlock!.language || (previewKind === 'svg' ? 'svg' : previewKind === 'markdown' ? 'md' : 'html'),
              code: liveContent,
            })
          } else {
            artifactsState.syncArtifactFileVersion(ctx.sessionId, result.fileBlock!.name, liveContent)
          }
        } else {
          artifactsState.syncArtifactFileVersion(ctx.sessionId, result.fileBlock!.name, liveContent)
        }
      } catch {
      }
    }
    const op = recordFileWrite(ctx.sessionId, result.fileBlock.name, {
      size: new TextEncoder().encode(result.fileBlock.content).length,
      language: result.fileBlock.language,
    })
    if (op === 'created') {
      ctx.reply = {
        ...ctx.reply,
        blocks: [
          ...ctx.reply.blocks,
          {
            type: 'text',
            isDelivery: true,
            text: `\n\`\`\`${result.fileBlock.language} title="${result.fileBlock.name}"\n${result.fileBlock.content}\n\`\`\`\n`,
          },
        ],
      }
    }
  }
  if (result.ok && result.imageBlocks && result.imageBlocks.length > 0) {
    ctx.imagesGenerated += result.imageBlocks.length
    const now = Date.now()
    for (const block of result.imageBlocks.slice(0, 12)) {
      const placeholderIndex =
        imageToolRef != null
          ? ctx.reply.blocks.findIndex(
              (candidate) => candidate.type === 'image' && candidate.toolRef === imageToolRef
            )
          : -1
      const finalBlock = {
        type: 'image' as const,
        image: { url: block.url, prompt: block.prompt ?? '' },
        startedAt: now,
        endedAt: now,
      }
      if (placeholderIndex >= 0) {
        const blocks = [...ctx.reply.blocks]
        blocks[placeholderIndex] = finalBlock
        imageToolRef = null
        ctx.reply = { ...ctx.reply, blocks }
      } else {
        ctx.reply = {
          ...ctx.reply,
          blocks: [...ctx.reply.blocks, finalBlock],
        }
      }
    }
    if (imageToolRef != null) {
      ctx.reply = {
        ...ctx.reply,
        blocks: ctx.reply.blocks.filter(
          (block) => !(block.type === 'image' && block.toolRef === imageToolRef)
        ),
      }
    }
  }
  flush(ctx)
  const unified = toUnifiedResult(result, {
    tool: name,
    callId: call.id,
    durationMs: Date.now() - execStartedAt,
    origin: isPluginToolName(name) ? 'plugin' : isDynamicToolName(name) ? 'mcp' : 'builtin',
    issues: evaluationIssues ?? undefined,
  })
  let trailContent = capToolOutput(name, serializeForModel(unified))
  if (!result.ok) {
    const fallbackHint = fallbackHintFor(name)
    if (fallbackHint) {
      trailContent += `\n${fallbackHint}`
    }
  }
  if (evaluationIssues) {
    trailContent += `\n\nVALIDATION ISSUES (fix or work around them, do not pretend they passed): ${evaluationIssues.join('; ')}`
  }
  pairResult(trailContent)
  ctx.agentSteps += 1
  noteToolUsage(name, ctx.sessionId)
  toolMetrics.record({
    tool: name,
    ok: result.ok,
    ms: Date.now() - execStartedAt,
    cancelled: !result.ok && (result.reason === 'user_cancelled' || ctx.controller.signal.aborted),
    at: Date.now(),
  })
  ctx.toolHistory.push({
    tool: name,
    argsSummary: summarizeArgs(input),
    ok: result.ok,
    summary: result.summary.slice(0, 120),
    at: Date.now(),
  })
  saveLoopCheckpoint(ctx, 'running', undefined, ctx.agentTrail)
  } catch (error) {
    stopStageHeartbeat?.()
    if (execStageId !== undefined) {
      settleStage(ctx, 
        execStageId,
        'failed',
        `${call.name} crashed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 160)
      )
    }
    pairResult(
      `Tool "${call.name}" crashed while processing its result: ${
        error instanceof Error ? error.message : String(error)
      }. Treat it as failed and continue with another approach.`
    )
  }
}

export const runToolBatches = async (ctx: TurnState): Promise<void> => {
  const remainingBudget = ctx.AGENT_MAX_STEPS - ctx.agentSteps
  const batch = ctx.toolCalls.slice(0, Math.max(1, remainingBudget))
  const droppedCalls = ctx.toolCalls.slice(batch.length)
  if (droppedCalls.length > 0) {
    for (const call of droppedCalls) {
      if (ctx.blockedRepeatCalls.has(call.id)) {
        continue
      }
      pushTrail(ctx, {
        role: 'tool',
        tool_call_id: call.id,
        content:
          'Not executed: the step budget for this task run is exhausted. Do not retry in this run; if essential, describe it in your final answer.',
      })
    }
  }
  ctx.streamTracker.noteToolCallStart()
  for (const call of batch) {
    await executeToolCall(ctx, call)
  }
  setAgentPhase(ctx.sessionId, 'working')
  ctx.streamTracker.noteToolCallEnd()
}
