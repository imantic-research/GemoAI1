/**
 * Gemo Tools v2.1 — حلقة تنفيذ الاستدعاءات داخل مسار المحادثة.
 *
 * الدورة الموحّدة (مستوحاة من وثائق MiniMax): كل استدعاء أداة يرتبط
 * بمعرّفه الفريد (tool_call_id)؛ نتائج الأدوات تعود للنموذج كرسائل
 * role:"tool" مرتبطة بمعرّف استدعائها؛ الاستدعاءات المستقلة (قراءة/بحث)
 * تُنفَّذ تزامنيًا، والأفعال الخارجية تُنفَّذ تتابعيًا. هذه الطبقة مسؤولة عن العرض (خطوات/مراحل/صور/ملفات) فقط،
 * أما الدورة المجرّدة فتعيش في tools/core/executor.
 *
 * v3 — فصل Tool Runtime عن Chat Runtime: لا Checkpoint ولا ميزانية وكيل؛
 *     سجل الاستدعاءات يبقى داخل الجولة الحية (toolTrail) لصحة بروتوكول
 *     الأدوات فقط. بطاقة الخطوة (tool_step) والمرحلة (tool_execution) والنبض
 *     تُنشأ فور اعتماد الاستدعاء وقبل tool.execute.
 *   2. حجز صورة image_generate يُنشأ قبل بدء التوليد ويُستبدل بالصورة
 *      عند النجاح، أو يُعلَّم failed عند الفشل (بطاقة ثابتة بمعرّف التنفيذ).
 *   3. عدّاد activeToolRuns يعزل نبض الأداة عن مراقب تدفق النموذج:
 *      ما دامت أداة تنبض داخل مهلتها المعتمدة لا يجهضها مراقب الـ 90s.
 */

import type { ToolCall } from '../../../api/types.js'
import { createToolStep } from '../../../tools/core/stepFactory.js'
import { settleToolStepBlock } from '../../../tools/core/stepLifecycle.js'
import { runToolCallCycle, type ToolCallRequest, type CycleOutcome } from '../../../tools/core/executor.js'
import { trailContentFor } from '../../../tools/core/result.js'
import { parseToolArguments } from '../../../tools/core/validation.js'
import type { ToolContext } from '../../../tools/core/types.js'
import { setToolPhase, bumpToolSteps } from '../../../tools/toolRuntime.js'
import { citationBaseOf, noteTurnSourceUrls } from './context.js'
import { getTool } from '../../../tools/core/registry.js'
import { approvalActionFor, requestToolApproval } from '../../../tools/approval.js'

import { recordFileWrite } from '../../../tools/fileTracker.js'
import { compactToolTrail } from '../../../tools/contextCompact.js'
import { UNKNOWN_CONTEXT_WINDOW_TOKENS } from '../../openaiRequest.js'
import { getModelInfoIn } from '../../../providers/store.js'
import { collectProjectFiles } from '../engine.js'
import {
  emitStage,
  settleStage,
  startStageHeartbeat,
  pushTrail,
  resetTrail,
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
  // v2.14 — unified citation numbering: this tool call numbers its sources
  // from the turn's chronological base (mirrors the view registry exactly).
  citationBase: citationBaseOf(ctx),
  model: ctx.requestModel,
  workspaceSessionId: ctx.sessionId,
  projectFiles: () => collectProjectFiles(ctx.sessionId),
  compactTrail: () => {
    const contextLength = Math.floor(
      (getModelInfoIn(ctx.snapshotProviderRecord, ctx.model)?.contextLength ?? UNKNOWN_CONTEXT_WINDOW_TOKENS) *
        ctx.contextWindowScale
    )
    const budget = Math.floor((contextLength > 0 ? contextLength : UNKNOWN_CONTEXT_WINDOW_TOKENS) * 0.22)
    const compacted = compactToolTrail(ctx.toolTrail, budget)
    if (compacted.compacted) {
      resetTrail(ctx, compacted.trail)
    }
    return { compacted: compacted.compacted, summary: compacted.summary }
  },
})

const noteRepeatGuard = (ctx: TurnState, call: ToolCall): boolean => {
  if (ctx.blockedRepeatCalls.has(call.id)) {
    return true
  }
  return false
}

/** Aborts when either signal aborts; listeners are removed after the first one. */
const linkSignals = (first: AbortSignal, second: AbortSignal): AbortSignal => {
  const linked = new AbortController()
  const forward = (reason: unknown) => {
    if (linked.signal.aborted) return
    cleanup()
    linked.abort(reason)
  }
  const onFirst = () => forward(first.reason)
  const onSecond = () => forward(second.reason)
  const cleanup = () => {
    first.removeEventListener('abort', onFirst)
    second.removeEventListener('abort', onSecond)
  }
  if (first.aborted) forward(first.reason)
  else if (second.aborted) forward(second.reason)
  else {
    first.addEventListener('abort', onFirst, { once: true })
    second.addEventListener('abort', onSecond, { once: true })
  }
  return linked.signal
}

export const executeToolCall = async (
  ctx: TurnState,
  call: ToolCall,
  options?: {
    prevalidated?: boolean
    /**
     * v3.9 — the engine's human-wait protocol: pauses the execution fence while
     * the approval dialog is pending. Absent outside the engine (tests, direct
     * calls), where the plain wait is used.
     */
    waitForHuman?: <T>(wait: () => Promise<T>) => Promise<T>
    /** The engine's per-call signal: an expired human budget aborts it. */
    toolSignal?: AbortSignal
  }
): Promise<void> => {
  let paired = false
  const pairResult = (content: string) => {
    if (paired) {
      return
    }
    paired = true
    /* v3.8.1 (مراجعة مسار المحادثة): نتيجة الأداة كانت تُدفع إلى المسار بلا
       رسالة assistant التي تحمل tool_calls المقابلة، وsanitizeTrailForModel
       يسقط أي نتيجة «يتيمة» عند إعادة بناء الطلب. فإذا فشلت الجولة التالية
       للأدوات (429/شبكة) وأُعيد الإرسال، كان النموذج لا يرى نتائج الأدوات
       فيعيد استدعاءها (استدعاءات خارجية وبطاقات مكررة). الآن يُقرن كل
       استدعاء بنتيجته في المسار مرة واحدة. */
    const announced = ctx.toolTrail.some(
      (message) =>
        message.role === 'assistant' &&
        Array.isArray(message.tool_calls) &&
        message.tool_calls.some((entry) => entry.id === call.id)
    )
    if (!announced) {
      pushTrail(ctx, {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments || '{}' } },
        ],
      })
    }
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

  // v2.13 — حصار النطاق: جولة بمفتاح «Web search» تُعلن أدوات الويب فقط؛
  // أي استدعاء خارج النطاق يُرَدّ بنتيجة صادقة مربوطة بمعرّفها ولا ينفَّذ.
  if (ctx.toolScope === 'web') {
    const scopedTool = getTool(call.name)
    if (scopedTool && scopedTool.category !== 'web') {
      pushTrail(ctx, {
        role: 'tool',
        tool_call_id: call.id,
        content: `Tool "${call.name}" is not declared in this turn (web search mode declares only the web tools). Continue with web_search / web_open, or answer directly.`,
      })
      return
    }
  }

  // ---------------------------------------------------------------------------
  // T1/T2/T4 — سجل التنفيذ والبطاقة والمرحلة والنبض تُنشأ قبل tool.execute.
  // معرّف ثابت (step.id) يربط كل تحديثات الحالة اللاحقة بنفس البطاقة.
  // ---------------------------------------------------------------------------
  const earlyInput = parseToolArguments(call.arguments)
  const step = createToolStep(call.name, earlyInput)
  const execStageId = emitStage(ctx, 'tool_execution', call.name)
  // S1 — النبض أثناء التنفيذ: دليل حياة فقط (ثوانٍ حقيقية)، لا ادعاء تقدّم.
  const stopStageHeartbeat = startStageHeartbeat(ctx, execStageId, call.name)
  ctx.executedTools.push(call.name)
  ctx.reply = { ...ctx.reply, blocks: [...ctx.reply.blocks, { ...step, round: ctx.engineRound }] }

  flush(ctx)
  // T2 — حالة المحرك الحية تعكس الأداة العاملة فعليًا (وليس "النموذج يكتب").
  setToolPhase(ctx.sessionId, 'working', { tool: call.name })
  bumpToolSteps(ctx.sessionId, call.name)
  // S1 — أداة حيّة داخل مهلتها: عدّاد يعزله عن مراقب تدفق النموذج.
  ctx.activeToolRuns += 1

  const settleStep = (status: typeof step.status, result?: typeof step.result) => {
    ctx.reply = {
      ...ctx.reply,
      blocks: settleToolStepBlock(ctx.reply.blocks, step.id, { status, result }),
    }
  }

  try {
    if (call.name === 'memory_save' || call.name === 'skill_save') {
      ctx.learnedThisTask = true
    }

    // Approval gate: read-only tools run directly; external writes (and an
    // http_request POST) wait for the user's explicit "Allow once".
    const gemoTool = getTool(call.name)
    const approval = gemoTool ? approvalActionFor(gemoTool, earlyInput) : null
    if (approval) {
      setToolPhase(ctx.sessionId, 'waiting', { tool: call.name })
      // v3.9 — انتظار قرار الإنسان يُمرَّر لطبقة المحرك (waitForHuman): السياج
      // يتوقف طوال الانتظار وله ميزانية خاصة، فلا تنتهي مهلة الأداة أثناء
      // مراجعة المستخدم ولا تُنفَّذ الأداة بعد انتهاء الجولة. كان السياج
      // يحمل ميزانية 5 دقائق ثابتة، فكانت الموافقة المتأخرة تنفّذ الأداة
      // بعد أن يكون المحرك قد تجاوزها.
      const approvalSignal = options?.toolSignal
        ? linkSignals(ctx.controller.signal, options.toolSignal)
        : ctx.controller.signal
      const waitForDecision = () =>
        requestToolApproval(
          {
            sessionId: ctx.sessionId,
            tool: call.name,
            action: approval.action,
            risk: approval.risk,
          },
          approvalSignal
        )
      let approved: boolean
      try {
        approved = options?.waitForHuman ? await options.waitForHuman(waitForDecision) : await waitForDecision()
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        if (code !== 'approval_timeout') throw error
        stopStageHeartbeat()
        settleStage(ctx, execStageId, 'failed', 'approval wait expired')
        settleStep('failed', { summary: 'No decision on the approval request in time' })
        pairResult(
          'The approval request expired without a decision, so this action was NOT executed. ' +
            'Do not retry it on your own; ask the user again only if it is still needed.'
        )
        return
      }
      if (!approved) {
        stopStageHeartbeat()
        if (ctx.controller.signal.aborted) {
          settleStep('aborted', { summary: 'Cancelled before approval' })
          settleStage(ctx, execStageId, 'failed', 'cancelled before approval')
          pairResult('Cancelled: the run was stopped before this tool could execute.')
        } else {
          settleStep('failed', { summary: 'Denied by user' })
          settleStage(ctx, execStageId, 'failed', 'denied by user')
          pairResult(
            'Denied by the user: this action was not approved and did not run. Do not retry it; continue without it or ask the user.'
          )
        }
        return
      }
      setToolPhase(ctx.sessionId, 'working', { tool: call.name })
    }

    const request: ToolCallRequest = { id: call.id, name: call.name, arguments: call.arguments }
    const outcome = await runToolCallCycle(request, toolContextFor(ctx), {
      availability: ctx.toolAvailability,
      callCounts: ctx.toolCallCounts,
      signal: ctx.controller.signal,
      ...(options?.prevalidated ? { prevalidated: true } : {}),
    })

    if (outcome.kind === 'rejected') {
      stopStageHeartbeat()
      settleStep('failed', {
        summary: outcome.message.slice(0, 160),
      })
      settleStage(ctx, execStageId, 'failed', 'input rejected')
      pairResult(outcome.message)
      return
    }

    const { tool, result, durationMs } = outcome

    // v2.14 — unified citation numbering: register this tool's source urls
    // in block order so the NEXT tool call's citationBase mirrors the view
    // registry exactly (chronological, first-seen).
    if (result.sources && result.sources.length > 0) {
      noteTurnSourceUrls(ctx, result.sources.map((source) => source.url))
    }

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
        detail: result.output.slice(0, 500),
        ...(result.sources && result.sources.length > 0 ? { sources: result.sources } : {}),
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
    if (result.ok) {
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

    if (result.ok && result.fileBlock) {
      /* v2.18 — the side preview panels are retired: a delivered file renders
         inline in the thread as its own file card + code block preview. */
      ctx.filesDelivered += 1
      ctx.deliveredFileBlocks.push(result.fileBlock)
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
    ctx.toolSteps += 1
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

// Batch orchestration now lives in the engine (src/engine/chatEngine.ts +
// tools/executor.ts). This module keeps one responsibility: execute one tool
// call and project its lifecycle into the UI blocks.
export type { CycleOutcome }
