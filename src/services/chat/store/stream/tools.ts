/**
 * Gemo Tools v2.1 — حلقة تنفيذ الاستدعاءات داخل مسار المحادثة.
 *
 * الدورة الموحّدة (مستوحاة من وثائق MiniMax): كل استدعاء أداة يرتبط
 * بمعرّفه الفريد (tool_call_id)؛ نتائج الأدوات تعود للنموذج كرسائل
 * role:"tool" مرتبطة بمعرّف استدعائها؛ الاستدعاءات المستقلة (قراءة/بحث)
 * تُنفَّذ تزامنيًا، والأفعال الخارجية الحساسة تُنفَّذ تتابعيًا وبعد تأكيد
 * المستخدم. هذه الطبقة مسؤولة عن العرض (خطوات/مراحل/صور/ملفات) فقط،
 * أما الدورة المجرّدة فتعيش في tools/core/executor.
 *
 * v2.1 — دورة حياة معلنة قبل التنفيذ (T1/T2/T4/S1):
 *   1. بطاقة الخطوة (agent_step) والمرحلة (tool_execution) والنبض تُنشأ
 *      فور اعتماد الاستدعاء وقبل tool.execute — فتظهر الأداة "running"
 *      أثناء عملها الحقيقي، ويتغذى عنوان الحالة الحي من الأداة النشطة.
 *   2. حجز صورة image_generate يُنشأ قبل بدء التوليد ويُستبدل بالصورة
 *      عند النجاح، أو يُعلَّم failed عند الفشل (بطاقة ثابتة بمعرّف التنفيذ).
 *   3. عدّاد activeToolRuns يعزل نبض الأداة عن مراقب تدفق النموذج:
 *      ما دامت أداة تنبض داخل مهلتها المعتمدة لا يجهضها مراقب الـ 90s.
 */

import type { AgentToolCall } from '../../../api/types.js'
import { createAgentStep } from '../../../tools/core/stepFactory.js'
import {
  finalizeRunningSteps,
  hasRunningSteps,
  markImagePlaceholderFailed,
  settleAgentStepBlock,
} from '../../../tools/core/stepLifecycle.js'
import { runToolCallCycle, partitionBatch, runParallel, type ToolCallRequest, type CycleOutcome } from '../../../tools/core/executor.js'
import { trailContentFor } from '../../../tools/core/result.js'
import { parseToolArguments } from '../../../tools/core/validation.js'
import type { GemoToolDefinition, ToolContext } from '../../../tools/core/types.js'
import { setAgentPhase, bumpAgentSteps } from '../../../tools/runtime.js'
import { summarizeArgs } from '../../../tools/checkpoints.js'
import { recordFileWrite } from '../../../tools/fileTracker.js'
import { compactAgentTrail } from '../../../tools/contextCompact.js'
import { UNKNOWN_CONTEXT_WINDOW_TOKENS } from '../../openaiRequest.js'
import { getModelInfoIn } from '../../../providers/store.js'
import { requestToolApproval } from '../../../notifications/store.js'
import { toolActivity } from '../../activity.js'
import { translate } from '../../../../i18n/index.js'
import { collectProjectFiles } from '../engine.js'
import {
  emitStage,
  settleStage,
  startStageHeartbeat,
  pushTrail,
  resetTrail,
  saveLoopCheckpoint,
  flush,
  type TurnState,
} from './context.js'

/** عقود النتائج: نجاح بلا مخرجات ملموسة يُعلَّم كمشكلة للنموذج */
const resultContractIssues = (result: {
  ok: boolean
  output: string
  fileBlock?: { name: string; content: string } | null
  imageBlocks?: { url: string }[] | null
}): string[] => {
  if (!result.ok) {
    return []
  }
  const hasPayload =
    result.output.trim().length > 0 || result.fileBlock || (result.imageBlocks && result.imageBlocks.length > 0)
  return hasPayload ? [] : ['tool reported success but produced no usable output']
}

const toolContextFor = (ctx: TurnState): ToolContext => ({
  provider: ctx.providerContext,
  signal: ctx.controller.signal,
  model: ctx.requestModel,
  workspaceSessionId: ctx.sessionId,
  projectFiles: () => collectProjectFiles(ctx.sessionId),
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
})

/** تأكيد المستخدم للإجراء الخارجي الحساس — نفس بطاقة الاعتماد في مركز الإشعارات */
const confirmWithUser = (ctx: TurnState) => async (tool: GemoToolDefinition, input: Record<string, unknown>) => {
  const permissionStageId = emitStage(ctx, 'permission_check', tool.name)
  setAgentPhase(ctx.sessionId, 'waiting', { tool: tool.name })
  const approvalMapping = toolActivity(tool.name, { input, status: 'running' })
  const approvalLabel = approvalMapping.label
  const actionText =
    approvalLabel.kind === 'key'
      ? translate(approvalLabel.key, approvalLabel.params)
      : approvalLabel.text
  const approved = await requestToolApproval(
    { key: 'notificationApprovalTitle' },
    { key: 'notificationApprovalBodyGeneric', params: { action: actionText } },
    60_000,
    ctx.controller.signal,
    { sessionId: ctx.sessionId, tool: tool.name, detail: actionText }
  )
  settleStage(ctx, permissionStageId, approved ? 'done' : 'failed', approved ? 'approved' : 'declined by user')
  return approved
}

const noteRepeatGuard = (ctx: TurnState, call: AgentToolCall): boolean => {
  if (ctx.blockedRepeatCalls.has(call.id)) {
    return true
  }
  return false
}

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
  // الاستدعاءات المحجوبة للتكرار: عالجها الحلقة الرئيسية برسالة trail —
  // لا بطاقة ولا إقران مزدوج هنا.
  if (noteRepeatGuard(ctx, call)) {
    return
  }

  // ---------------------------------------------------------------------------
  // T1/T2/T4 — سجل التنفيذ والبطاقة والمرحلة والنبض تُنشأ قبل tool.execute.
  // معرّف ثابت (step.id) يربط كل تحديثات الحالة اللاحقة بنفس البطاقة.
  // ---------------------------------------------------------------------------
  const earlyInput = parseToolArguments(call.arguments)
  const step = createAgentStep(call.name, earlyInput)
  const execStageId = emitStage(ctx, 'tool_execution', call.name)
  // S1 — النبض أثناء التنفيذ: دليل حياة فقط (ثوانٍ حقيقية)، لا ادعاء تقدّم.
  const stopStageHeartbeat = startStageHeartbeat(ctx, execStageId, call.name)
  ctx.executedTools.push(call.name)
  ctx.reply = { ...ctx.reply, blocks: [...ctx.reply.blocks, { ...step, round: ctx.engineRound }] }

  // T4 — حجز مكان الصورة قبل بدء توليد الصورة (تجربة مستخدم حية):
  // بطاقة placeholder واحدة مربوطة بمعرّف التنفيذ toolimg_<call.id>.
  let imageToolRef: string | null = null
  if (call.name === 'image_generate' && !ctx.controller.signal.aborted) {
    const queuedPrompt = typeof earlyInput.prompt === 'string' ? earlyInput.prompt.trim().slice(0, 200) : ''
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
    }
  }
  flush(ctx)
  // T2 — حالة المحرك الحية تعكس الأداة العاملة فعليًا (وليس "النموذج يكتب").
  setAgentPhase(ctx.sessionId, 'working', { tool: call.name })
  bumpAgentSteps(ctx.sessionId, call.name)
  // S1 — أداة حيّة داخل مهلتها: عدّاد يعزله عن مراقب تدفق النموذج.
  ctx.activeToolRuns += 1

  const settleStep = (status: typeof step.status, result?: typeof step.result) => {
    ctx.reply = {
      ...ctx.reply,
      blocks: settleAgentStepBlock(ctx.reply.blocks, step.id, { status, result }),
    }
  }

  try {
    if (call.name === 'memory_save' || call.name === 'skill_save') {
      ctx.learnedThisTask = true
    }

    const request: ToolCallRequest = { id: call.id, name: call.name, arguments: call.arguments }
    const outcome = await runToolCallCycle(request, toolContextFor(ctx), {
      availability: ctx.toolAvailability,
      callCounts: ctx.toolCallCounts,
      confirmWithUser: confirmWithUser(ctx),
      signal: ctx.controller.signal,
    })

    if (outcome.kind === 'rejected' || outcome.kind === 'declined') {
      stopStageHeartbeat()
      // بطاقة الخطوة تُسوَّى بحالتها الصحيحة حتى في رفض الإدخال/الاعتماد.
      settleStep(outcome.kind === 'rejected' ? 'failed' : 'aborted', {
        summary: outcome.message.slice(0, 160),
      })
      settleStage(
        ctx,
        execStageId,
        'failed',
        outcome.kind === 'rejected' ? 'input rejected' : 'declined by user'
      )
      if (imageToolRef != null) {
        ctx.reply = { ...ctx.reply, blocks: markImagePlaceholderFailed(ctx.reply.blocks, imageToolRef) }
        imageToolRef = null
        flush(ctx)
      }
      pairResult(outcome.message)
      if (outcome.kind === 'rejected') {
        settleStage(
          ctx,
          emitStage(ctx, 'permission_check', `${call.name} · input rejected`),
          'failed',
          outcome.message.slice(0, 120)
        )
      }
      return
    }

    const { tool, input, result, durationMs } = outcome

    // T1 — تسوية نفس البطاقة (نفس id) بنتيجة التنفيذ الفعلية.
    stopStageHeartbeat()
    settleStep(
      result.ok
        ? 'done'
        : result.reason && result.reason !== 'aborted'
          ? result.reason
          : ctx.controller.signal.aborted
            ? 'aborted'
            : 'failed',
      {
        summary: result.summary,
        detail: result.output.slice(0, tool.name === 'image_edit' ? 2400 : 500),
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
      }
    )
    settleStage(ctx, execStageId, result.ok ? 'done' : 'failed', result.summary)

    // عدّ سلسلة الفشل المتكرر وحقن تصحيح عند 3 فشل متتالية بنفس الأداة
    if (!result.ok && tool.name === ctx.failStreakTool) {
      ctx.failStreakCount += 1
    } else if (!result.ok) {
      ctx.failStreakTool = tool.name
      ctx.failStreakCount = 1
    } else {
      ctx.failStreakTool = ''
      ctx.failStreakCount = 0
    }
    if (ctx.failStreakCount >= 3) {
      settleStage(
        ctx,
        emitStage(
          ctx,
          'error_recovery',
          `loop detected: "${tool.name}" failed 3× in a row (different arguments) → corrective instruction injected`
        ),
        'done',
        'corrective instruction injected'
      )
      pushTrail(ctx, {
        role: 'user',
        content: `Progress note: the "${tool.name}" tool has failed 3 times in a row with different arguments. Stop retrying it with variations - the approach itself is wrong. Switch to a different tool or strategy, or deliver the final answer honestly stating what could not be done.`,
      })
      ctx.failStreakTool = ''
      ctx.failStreakCount = 0
    }

    if (result.ok) {
      settleStage(ctx, emitStage(ctx, 'observation', result.summary.slice(0, 80)), 'done')
    }

    // عقود النتائج: تحقق بسيط أن النجاح يحمل مخرجات فعلية
    let evaluationIssues: string[] | null = null
    if (result.ok && !result.authRequest) {
      const issues = resultContractIssues(result)
      settleStage(
        ctx,
        emitStage(ctx, 'evaluation', issues.length === 0 ? 'output valid' : issues[0]),
        issues.length === 0 ? 'done' : 'failed',
        issues.length === 0 ? undefined : issues.join('; ')
      )
      if (issues.length > 0) {
        evaluationIssues = issues
      }
    }

    if (result.authRequest) {
      ctx.reply = {
        ...ctx.reply,
        blocks: [
          ...ctx.reply.blocks,
          {
            type: 'plugin_auth',
            id: `auth_${call.id}`,
            app: result.authRequest.app,
            tool: result.authRequest.tool,
            createdAt: Date.now(),
          },
        ],
      }
    }

    if (result.ok && result.fileBlock) {
      ctx.filesDelivered += 1
      ctx.deliveredFileBlocks.push(result.fileBlock)
      try {
        const liveContent = result.fileBlock.content
        const { syncLiveProjectFile } = await import('../../../preview/webProjectState.js')
        syncLiveProjectFile(ctx.sessionId, {
          name: result.fileBlock.name,
          language: result.fileBlock.language,
          content: liveContent,
        })
        const artifactsState = await import('../../../../components/artifacts/artifactsPanelState.js')
        const lowerName = result.fileBlock.name.toLowerCase()
        const previewKind = lowerName.endsWith('.svg')
          ? ('svg' as const)
          : lowerName.endsWith('.html') || lowerName.endsWith('.htm')
            ? ('html' as const)
            : lowerName.endsWith('.md') || lowerName.endsWith('.markdown')
              ? ('markdown' as const)
              : null
        if (previewKind) {
          const entryKey = `tracker-${ctx.sessionId}/${result.fileBlock.name}`
          const canvasState = artifactsState.useArtifactsPanel.getState()
          if (canvasState.artifact?.entry !== entryKey) {
            artifactsState.openLiveArtifact(entryKey, {
              kind: previewKind,
              language: result.fileBlock.language || (previewKind === 'svg' ? 'svg' : previewKind === 'markdown' ? 'md' : 'html'),
              code: liveContent,
            })
          } else {
            artifactsState.syncArtifactFileVersion(ctx.sessionId, result.fileBlock.name, liveContent)
          }
        } else {
          artifactsState.syncArtifactFileVersion(ctx.sessionId, result.fileBlock.name, liveContent)
        }
      } catch {
        /* العرض التفاعلي اختياري */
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

    // T4 — الصورة الناتجة تحل محل الحجز نفسه (بالـ toolRef) دون إنشاء بطاقة جديدة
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
          startedAt: step.startedAt,
          endedAt: now,
        }
        if (placeholderIndex >= 0) {
          const blocks = [...ctx.reply.blocks]
          blocks[placeholderIndex] = finalBlock
          imageToolRef = null
          ctx.reply = { ...ctx.reply, blocks }
        } else {
          ctx.reply = { ...ctx.reply, blocks: [...ctx.reply.blocks, finalBlock] }
        }
      }
    }
    // فشل التوليد: الحجز يبقى في مكانه بحالة failed (إعادة محاولة من نفس البطاقة)
    if (!result.ok && imageToolRef != null) {
      ctx.reply = { ...ctx.reply, blocks: markImagePlaceholderFailed(ctx.reply.blocks, imageToolRef) }
      imageToolRef = null
    }
    // حجز بلا نتيجة (إلغاء مبكر): يُزال لأن التنفيذ لم يبدأ فعلًا
    if (imageToolRef != null) {
      ctx.reply = {
        ...ctx.reply,
        blocks: ctx.reply.blocks.filter(
          (block) => !(block.type === 'image' && block.toolRef === imageToolRef)
        ),
      }
      imageToolRef = null
    }
    flush(ctx)

    let trailContent = trailContentFor(result, {
      tool: tool.name,
      callId: call.id,
      durationMs,
    })
    if (evaluationIssues) {
      trailContent += `\n\nVALIDATION ISSUES (fix or work around them, do not pretend they passed): ${evaluationIssues.join('; ')}`
    }
    pairResult(trailContent)
    ctx.agentSteps += 1
    ctx.toolHistory.push({
      tool: tool.name,
      argsSummary: summarizeArgs(input),
      ok: result.ok,
      summary: result.summary.slice(0, 120),
      at: Date.now(),
    })
    saveLoopCheckpoint(ctx, 'running', undefined, ctx.agentTrail)
  } catch (error) {
    stopStageHeartbeat()
    settleStage(
      ctx,
      execStageId,
      'failed',
      `${call.name} crashed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 160)
    )
    // T1 — تسوية البطاقة في مسار الاستثناء أيضًا: لا تبقى running أبدًا.
    settleStep('failed', {
      summary: `Tool "${call.name}" crashed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 160),
    })
    if (imageToolRef != null) {
      ctx.reply = { ...ctx.reply, blocks: markImagePlaceholderFailed(ctx.reply.blocks, imageToolRef) }
      imageToolRef = null
    }
    flush(ctx)
    pairResult(
      `Tool "${call.name}" crashed while processing its result: ${
        error instanceof Error ? error.message : String(error)
      }. Treat it as failed and continue with another approach.`
    )
  } finally {
    // S1 — عدّاد الأدوات الحية يُخفض في كل مسار خروج (نجاح/فشل/استثناء/إلغاء).
    ctx.activeToolRuns = Math.max(0, ctx.activeToolRuns - 1)
  }
}

/**
 * تنفيذ دفعة الاستدعاءات: القسم المستقل (parallel-safe) يُنفَّذ تزامنيًا
 * بسقف 4 مسارات — نفس نمط استدعاءات MiniMax المتعددة في الرد الواحد —
 * ثم تُنفَّذ الاستدعاءات الحساسة/المتسلسلة تتابعيًا بترتيب صدورها.
 * ترتيب الإعلان هو ترتيب إنشاء البطاقات؛ اكتمال التنفيذ المتوازي لا يغيّره.
 */
export const runToolBatches = async (ctx: TurnState): Promise<void> => {
  const remainingBudget = ctx.AGENT_MAX_STEPS - ctx.agentSteps
  const batch = ctx.toolCalls.slice(0, Math.max(1, remainingBudget))
  const droppedCalls = ctx.toolCalls.slice(batch.length)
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
  ctx.streamTracker.noteToolCallStart()
  setAgentPhase(ctx.sessionId, 'working')
  try {
    const { parallel, sequential } = partitionBatch(
      batch.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments })),
      ctx.toolAvailability
    )
    await runParallel(parallel, 4, (request) => executeToolCall(ctx, request as AgentToolCall))
    for (const request of sequential) {
      await executeToolCall(ctx, request as AgentToolCall)
    }
  } finally {
    // ضمانة التسوية: لا تبقى أي أداة "running" بعد نهاية الدفعة (أي مسار).
    if (hasRunningSteps(ctx.reply.blocks)) {
      ctx.reply = {
        ...ctx.reply,
        blocks: finalizeRunningSteps(
          ctx.reply.blocks,
          ctx.controller.signal.aborted ? 'aborted' : 'failed'
        ),
      }
      flush(ctx)
    }
    setAgentPhase(ctx.sessionId, 'working')
    ctx.streamTracker.noteToolCallEnd()
  }
}

export type { CycleOutcome }
