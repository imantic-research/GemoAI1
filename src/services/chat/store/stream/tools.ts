import { createId } from '../../../../utils/id.js'
import type { AgentToolCall } from '../../../api/types.js'
import { getModelInfoIn } from '../../../providers/store.js'
import { getToolPolicy } from '../../../integrations/store.js'
import { buildAgentTools, createAgentStep, fallbackHintFor, type ToolContext } from '../../../agent/tools.js'
import { noteToolUsage } from '../../../agent/toolDiscovery.js'
import { validateToolInput } from '../../../agent/toolSchema.js'
import { parseDelegateInput, runSubagent, isSafeParallelTool, type SubagentProgressEvent } from '../../../agent/subagent.js'
import { registerSubagentRun, releaseSubagentRun } from '../../../agent/subagentControl.js'
import { serializeForModel, toUnifiedResult, capToolOutput } from '../../../agent/toolResult.js'
import { resolvePermission } from '../../../agent/permissions.js'
import { bumpAgentSteps, setAgentPhase } from '../../../agent/runtime.js'
import type { AgentToolName, PluginAuthPart } from '../../../agent/types.js'
import { summarizeArgs } from '../../../agent/checkpoints.js'
import { validateToolResult } from '../../../agent/validation.js'
import { compactAgentTrail } from '../../../agent/contextCompact.js'
import { UNKNOWN_CONTEXT_WINDOW_TOKENS } from '../../openaiRequest.js'
import { cognitiveBus } from '../../../core/cognitiveBus.js'
import { runtimeHooks } from '../../../core/lifecycleHooks.js'
import { toolDoneEvent } from '../../../core/busEvents.js'
import { getPluginToolPolicy, isPluginToolName } from '../../../agent/pluginTools.js'
import { getDynamicToolPolicy, isDynamicToolName, executeDynamicToolHardened } from '../../../agent/mcpManager.js'
import { toolMetrics } from '../../../agent/toolMetrics.js'
import { bumpEngineCounter } from '../../../agent/toolDiagnostics.js'
import { analyzeExecutionProgress, DISCOVERY_STREAK_LIMIT, discoveryBudgetRefusal, isArtifactTool, isDiscoveryTool } from '../../../agent/toolContract.js'
import { recordFileWrite } from '../../../agent/fileTracker.js'
import { requestToolApproval } from '../../../notifications/store.js'
import { toolActivity } from '../../activity.js'
import { translate } from '../../../../i18n/index.js'
import { collectProjectFiles } from '../engine.js'
import { executeHardened, executeHardenedPlugin } from '../../../agent/toolExecution.js'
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
      : getToolPolicy(name === 'agent_delegate' ? 'delegate_task' : name)
  const apiRequestReadMethod =
    name === 'api_request' &&
    ['GET', 'HEAD'].includes(
      String((input as { method?: unknown })?.method ?? 'GET').toUpperCase()
    )
  const decision =
    apiRequestReadMethod && resolvePermission(name, policy, toolOrigin).action === 'approve'
      ? ({ action: 'run', reason: 'GET/HEAD api_request is a read-only fetch (no body, no auth headers)' } as const)
      : resolvePermission(name, policy, toolOrigin)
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
  const toolHookResult = await runtimeHooks.emitHook(
    'beforeToolCall',
    {
      sessionId: ctx.sessionId,
      tool: name,
      args: input,
      permissionAction: decision.action === 'run' ? 'run' : 'approve',
    },
    { signal: ctx.controller.signal }
  )
  if (toolHookResult.vetoes.length > 0) {
    bumpEngineCounter('permission_denied')
    settleStage(ctx, 
      emitStage(ctx, 'permission_check', `${name} · blocked by beforeToolCall hook`),
      'failed',
      toolHookResult.vetoes.map((v) => `${v.id}: ${v.reason.slice(0, 60)}`).join('; ').slice(0, 120)
    )
    pairResult(
      `Tool "${name}" was blocked by a registered beforeToolCall policy hook (${toolHookResult.vetoes[0].reason.slice(0, 120)}). Continue without it and explain briefly.`
    )
    return
  }
  let approved = decision.action === 'run'
  if (decision.action === 'approve') {
    const permissionStageId = emitStage(ctx, 'permission_check', name)
    setAgentPhase(ctx.sessionId, 'waiting', { tool: name })
    void runtimeHooks.emitHook('onApprovalRequired', { sessionId: ctx.sessionId, tool: name }, { signal: ctx.controller.signal })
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
  let result: import('../../../agent/tools.js').ToolExecuteResult & {
    fileBlocks?: { name: string; language: string; content: string }[]
  }
  let imageToolRef: string | null = null
  if (name === 'delegate_task' || name === 'agent_delegate') {
    const delegationStageId = emitStage(ctx, 'delegation', `${String(input.role ?? '').slice(0, 24)}: ${String(input.goal ?? '').slice(0, 50)}`)
    const delegation = parseDelegateInput(input)
    const { beginDelegation } = await import('../../../agent/hierarchy.js')
    const leaderRemaining = Math.max(1, ctx.AGENT_MAX_STEPS - ctx.agentSteps)
    const hierarchyVerdict = beginDelegation(ctx.sessionId, {
      role: delegation.role,
      parentDepth: 0,
      parentRemainingSteps: leaderRemaining,
    })
    if (hierarchyVerdict.ok && typeof delegation.maxSteps === 'number') {
      delegation.maxSteps = Math.min(delegation.maxSteps, hierarchyVerdict.budget)
    }
    if (!delegation.goal) {
      settleStage(ctx, delegationStageId, 'failed', 'invalid delegation')
      result = {
        ok: false,
        summary: 'Invalid delegation',
        output: 'delegate_task requires a non-empty "goal" describing the self-contained subtask.',
        reason: 'aborted',
      }
    } else if (!hierarchyVerdict.ok) {
      settleStage(ctx, delegationStageId, 'failed', `delegation policy: ${hierarchyVerdict.reason}`)
      result = {
        ok: false,
        summary: 'Delegation rejected by hierarchy policy',
        output: `Delegation denied by the session hierarchy policy (${hierarchyVerdict.reason}). Do not retry the same delegation; complete the work yourself or split it differently within the allowed depth (2) and leaf budget.`,
        reason: 'aborted',
      }
    } else {
      const subagentTools = buildAgentTools((tool) => {
        const policy = getToolPolicy(tool)
        const unified = resolvePermission(tool, policy, 'builtin')
        return unified.action === 'block'
          ? { enabled: false, permission: policy.permission }
          : { enabled: policy.enabled, permission: policy.permission }
      }, ctx.toolAvailability).filter((spec) => {
        const specName = (spec as { function?: { name?: string } }).function?.name
        if (
          (specName === 'delegate_task' || specName === 'agent_delegate') &&
          specName !== name
        ) {
          return false
        }
        return true
      })
      const runController = new AbortController()
      const onSessionAbort = () => runController.abort()
      ctx.controller.signal.addEventListener('abort', onSessionAbort, { once: true })
      registerSubagentRun({
        stepId: step.id,
        role: delegation.role,
        cancel: () => runController.abort(),
        startedAt: Date.now(),
      })
      const patchSubSteps = (
        updater: (subs: NonNullable<(typeof step)['subSteps']>) => NonNullable<(typeof step)['subSteps']>
      ) => {
        ctx.reply = {
          ...ctx.reply,
          blocks: ctx.reply.blocks.map((block) =>
            block.type === 'agent_step' && block.id === step.id
              ? { ...block, subSteps: updater(block.subSteps ?? []) }
              : block
          ),
        }
        flush(ctx)
      }
      const emitSubagentProgress = (event: SubagentProgressEvent) => {
        if (event.type === 'step_start') {
          patchSubSteps((subs) => [
            ...subs.slice(-11),
            { tool: event.tool, label: event.label, status: 'running' },
          ])
        } else {
          patchSubSteps((subs) => {
            for (let index = subs.length - 1; index >= 0; index -= 1) {
              if (subs[index]!.tool === event.tool && subs[index]!.status === 'running') {
                const next = [...subs]
                next[index] = { ...next[index]!, status: event.ok ? 'done' : 'failed' }
                return next
              }
            }
            return [...subs.slice(-11), { tool: event.tool, label: event.label, status: event.ok ? 'done' : 'failed' }]
          })
        }
      }
      let subagentResult: Awaited<ReturnType<typeof runSubagent>>
      try {
        subagentResult = await runSubagent({
          role: delegation.role,
          goal: delegation.goal,
          depth: 1,
          allowedTools: delegation.allowedTools,
          maxSteps: delegation.maxSteps,
          context: { ...toolContext, subagentToolSpecs: subagentTools },
          onProgress: emitSubagentProgress,
          runSignal: runController.signal,
        })
        if (
          !subagentResult.ok &&
          subagentResult.reason !== 'user_cancelled' &&
          !ctx.controller.signal.aborted &&
          !runController.signal.aborted
        ) {
          emitSubagentProgress({ type: 'step_start', tool: 'retry', label: 'auto-retry after failure' })
          subagentResult = await runSubagent({
            role: delegation.role,
            goal: `${delegation.goal}\n\nNOTE: a previous attempt failed (${subagentResult.summary}). Complete the task properly this time.`,
            depth: 1,
            allowedTools: delegation.allowedTools,
            maxSteps: delegation.maxSteps,
            context: { ...toolContext, subagentToolSpecs: subagentTools },
            onProgress: emitSubagentProgress,
            runSignal: runController.signal,
          })
          emitSubagentProgress({ type: 'step_end', tool: 'retry', label: 'auto-retry after failure', ok: subagentResult.ok })
        }
      } finally {
        ctx.controller.signal.removeEventListener('abort', onSessionAbort)
        releaseSubagentRun(step.id)
      }
      settleStage(ctx, 
        delegationStageId,
        subagentResult.ok ? 'done' : 'failed',
        `depth 1 · ${subagentResult.steps} steps · ${subagentResult.toolsUsed.length} tools`
      )
      {
        const { settleDelegation, detectFileConflicts, inspectDelegationLedger } = await import('../../../agent/hierarchy.js')
        const writtenFiles = (subagentResult.fileBlocks ?? []).map((file) => file.name)
        if (hierarchyVerdict.ok) {
          settleDelegation(
            ctx.sessionId,
            hierarchyVerdict.delegationId,
            ctx.controller.signal.aborted ? 'cancelled' : subagentResult.ok ? 'done' : 'failed',
            writtenFiles
          )
        }
        try {
          const { recordOrchestrationEvidence } = await import('../../../evolution/agentEvolution.js')
          const sessionConflicts = detectFileConflicts(
            inspectDelegationLedger(ctx.sessionId)
              .filter((node) => node.depth === 1 && node.filesWritten.length > 0)
              .map((node) => ({ role: node.role, files: node.filesWritten }))
          )
          recordOrchestrationEvidence({
            sessionId: ctx.sessionId,
            role: delegation.role,
            depth: 1,
            ok: subagentResult.ok,
            steps: subagentResult.steps,
            filesWritten: writtenFiles,
            conflicts: sessionConflicts.map((conflict) => conflict.file),
          })
        } catch {
        }
      }
      result = subagentResult
      for (const fileBlock of result.fileBlocks ?? []) {
        ctx.filesDelivered += 1
        ctx.deliveredFileBlocks.push(fileBlock)
        const op = recordFileWrite(ctx.sessionId, fileBlock.name, {
          size: new TextEncoder().encode(fileBlock.content).length,
          language: fileBlock.language,
        })
        if (op === 'created') {
          ctx.reply = {
            ...ctx.reply,
            blocks: [
              ...ctx.reply.blocks,
              {
                type: 'text',
                isDelivery: true,
                text: `\n\`\`\`${fileBlock.language} title="${fileBlock.name}"\n${fileBlock.content}\n\`\`\`\n`,
              },
            ],
          }
        }
      }
    }
  } else {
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
  }
  stopStageHeartbeat?.()
  settleStage(ctx, execStageId, result.ok ? 'done' : 'failed', result.summary)
  cognitiveBus.publish(toolDoneEvent(name, result.ok, Date.now() - execStartedAt, ctx.sessionId))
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
                name === 'edit_file' || name === 'apply_patch' ? 2400 : 500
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
    let artifactVerificationNote: string | undefined
    try {
      const { isWorkspaceAvailable, readWorkspaceEntry } = await import('../../../agent/workspaceFsTools.js')
      if (await isWorkspaceAvailable()) {
        const onDisk = await readWorkspaceEntry(ctx.sessionId, result.fileBlock.name)
        const onDiskBytes = typeof onDisk === 'string' ? new TextEncoder().encode(onDisk).length : 0
        if (onDiskBytes > 0) {
          artifactVerificationNote = `verified on disk (${result.fileBlock.name} · ${onDiskBytes} bytes)`
        } else {
          artifactVerificationNote = `NOT found in workspace after write (${result.fileBlock.name}) — treated as undelivered`
          evaluationIssues = [
            ...(evaluationIssues ?? []),
            `artifact verification failed: "${result.fileBlock.name}" is empty or missing in the workspace after the write — fix the write and deliver again`,
          ]
        }
      }
    } catch {
    }
    if (artifactVerificationNote) {
      settleStage(ctx, 
        emitStage(ctx, 'verification', `${name} → ${artifactVerificationNote}`),
        artifactVerificationNote.startsWith('verified') ? 'done' : 'failed'
      )
    }
    if (artifactVerificationNote?.startsWith('verified')) {
      try {
        const onDiskNow = await (async () => {
          try {
            const { isWorkspaceAvailable, readWorkspaceEntry } = await import('../../../agent/workspaceFsTools.js')
            if (await isWorkspaceAvailable()) {
              return await readWorkspaceEntry(ctx.sessionId, result.fileBlock!.name)
            }
          } catch {
          }
          return null
        })()
        const liveContent = onDiskNow ?? result.fileBlock!.content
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
  void runtimeHooks.emitHook('afterToolCall', {
    sessionId: ctx.sessionId,
    tool: name,
    ok: result.ok,
    ms: Date.now() - execStartedAt,
    source: isPluginToolName(name) ? 'plugin' : isDynamicToolName(name) ? 'mcp' : 'builtin',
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
  const parallelBatch: AgentToolCall[] = []
  const delegationBatch: AgentToolCall[] = []
  const sequentialBatch: AgentToolCall[] = []
  for (const call of batch) {
    const name = call.name as AgentToolName
    const policy = isPluginToolName(name)
      ? getPluginToolPolicy(name)
      : isDynamicToolName(name)
        ? getDynamicToolPolicy(name)
        : getToolPolicy(name === 'agent_delegate' ? 'delegate_task' : name)
    const batchOrigin: import('../../../agent/permissions.js').ToolOrigin = isPluginToolName(name)
      ? 'plugin'
      : isDynamicToolName(name)
        ? 'mcp'
        : 'builtin'
    const needsInteraction = !isKnownTool(ctx, name) || resolvePermission(name, policy, batchOrigin).action !== 'run'
    const delegating = name === 'delegate_task' || name === 'agent_delegate'
    if (
      !needsInteraction &&
      !delegating &&
      isSafeParallelTool(name) &&
      isKnownTool(ctx, name)
    ) {
      parallelBatch.push(call)
    } else if (
      !needsInteraction &&
      delegating &&
      isKnownTool(ctx, name) &&
      delegationBatch.length < ctx.MAX_PARALLEL_SUBAGENTS
    ) {
      delegationBatch.push(call)
    } else {
      sequentialBatch.push(call)
    }
  }
  if (parallelBatch.length + delegationBatch.length > 1) {
    settleStage(ctx, 
      emitStage(ctx, 
        'tool_execution',
        `running ${parallelBatch.length + delegationBatch.length} tools in parallel`
      ),
      'done'
    )
  }
  await Promise.allSettled(parallelBatch.map((call) => executeToolCall(ctx, call)))
  const delegationBatchFiles: { role: string; files: string[] }[] = []
  await Promise.allSettled(
    delegationBatch.map(async (call) => {
      await executeToolCall(ctx, call)
      let role = 'subagent'
      try {
        role = parseDelegateInput(JSON.parse(call.arguments || '{}') as Record<string, unknown>).role
      } catch {
        role = 'subagent'
      }
      const { inspectDelegationLedger } = await import('../../../agent/hierarchy.js')
      const written = inspectDelegationLedger(ctx.sessionId)
        .filter((node) => node.role === role && node.filesWritten.length > 0)
        .flatMap((node) => node.filesWritten)
      delegationBatchFiles.push({ role, files: [...new Set(written)] })
    })
  )
  {
    const { detectFileConflicts } = await import('../../../agent/hierarchy.js')
    const conflicts = detectFileConflicts(delegationBatchFiles)
    if (conflicts.length > 0) {
      const conflictLines = conflicts
        .slice(0, 4)
        .map((conflict) => `- ${conflict.file}: written by ${[...new Set(conflict.roles)].join(', ')}`)
        .join('\n')
      pushTrail(ctx, {
        role: 'user',
        content: `COORDINATION NOTE (engine): parallel subagents wrote the same files:\n${conflictLines}\nBefore the final answer, read the final file contents (read_project_file) and reconcile — the delivery panel keeps the last write, but conflicting edits may have lost required changes. Mention the reconciliation in your summary if content differs from any agent's claim.`,
      })
    }
    const delegatedFilesNow = ctx.deliveredFileBlocks.length
    if (delegatedFilesNow > 0 && ctx.isAgentSession) {
      pushTrail(ctx, {
        role: 'user',
        content: `VERIFICATION NOTE (engine): subagents delivered ${delegatedFilesNow} file(s) this session. Before presenting the result: (1) verify the key files actually exist and contain what was claimed (read_project_file / list_project_files); (2) run the strongest available check (preview_run for web projects, run_tests for code); (3) never present a subagent's claim as verified without your own tool result.`,
      })
    }
  }
  for (const call of sequentialBatch) {
    await executeToolCall(ctx, call)
  }
  setAgentPhase(ctx.sessionId, 'working')
  ctx.streamTracker.noteToolCallEnd()
}

