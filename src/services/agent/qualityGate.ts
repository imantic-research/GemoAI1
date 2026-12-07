import { streamOpenAIMessage } from '../api/openai.js'
import type { OpenAIChatMessage, OpenAIChatRequest } from '../api/openai.js'
import type { ProviderContext } from '../providers/types.js'
import type { FileCheck } from './selfCheck.js'

/**
 * Quality Gate（v9.7.3 · Harness 式 Guard / Judge 双闸）：
 * 智能体产出「最终回答」之前，由独立的 Judge（评审官）对照用户原始请求
 * 评审交付质量 —— 不是走过场，是真实的小模型调用，输出结构化裁决：
 *
 * - Guard（守门人，本地真实证据）：已交付文件的自检结果（AST/解析/编译）、
 *   预览运行证据、工具步骤统计 —— 全部是引擎真实记录，不是编造；
 * - Judge（评审官，模型裁决）：拿 Guard 证据 + 原始请求 + 最终回答节选，
 *   按评分表（完整性 / 正确性 / 诚实性 / 可用性）输出 JSON 裁决；
 * - 裁决 fail → 把问题清单注入回智能体循环自动整改（auto-fix），
 *   整改后重新评审，直到 pass 或达到用户设置的上限（默认 2 轮）。
 *
 * 诚实性红线：Judge 的任何失败都按「跳过闸门」处理（绝不阻塞回答），
 * 且裁决详情会如实写进 evaluation 阶段的细节里。
 */

export type JudgeVerdict = {
  verdict: 'pass' | 'fail'
  /** 0-100 总分 */
  score: number
  /** fail 时的具体问题（注入回循环整改） */
  issues: string[]
  /** 一句话评语（展示用） */
  note: string
}

export type JudgeEvidence = {
  /** 用户原始请求（截断注入） */
  request: string
  /** 已交付文件名列表 */
  files: string[]
  /** 自检结果（真实方法与结论） */
  checks: FileCheck[]
  /** 预览运行证据（Build→Run→Fix 沙盒结论；无则 null） */
  preview: string | null
  /** 工具步骤数 */
  toolSteps: number
  /** 最终回答节选 */
  answerExcerpt: string
  /** v1.0.7 Image Router：用户本轮是否要求真实图片 / 动图（hasImageIntent 或显式开关） */
  imageRequested?: boolean
  /** v1.0.7：本轮真实生成的图片数（image_* / gif_* 工具产出的内联图卡） */
  imagesGenerated?: number
  /** v1.0.7：本轮写盘的 SVG 文件数（代码绘图 —— 不是真图） */
  svgFilesWritten?: number
}

const JUDGE_SYSTEM = [
  'You are the Judge — a strict, fair quality reviewer inside the Gemo agent harness.',
  'You receive: (a) the user\'s original request, (b) hard evidence about what the agent actually delivered (file self-check results with real methods like AST parse / DOM parse / esbuild compile, optional sandbox preview evidence, tool step counts), and (c) an excerpt of the agent\'s final answer.',
  'Score the delivery against the request on: completeness (everything asked for), correctness (evidence supports the claims), honesty (no claimed-but-not-done work), usability (files/pieces the user can actually run or read).',
  'Be strict but realistic: judge by the evidence, not by optimism. Do NOT invent problems that the evidence does not show, and do NOT excuse problems it does show.',
  'Image honesty rule: if the user requested a real generated image (IMAGE evidence line says requested) and the agent delivered only SVG/code-drawn files or none (imagesGenerated is 0), the verdict MUST be fail with an issue like "user asked for a real image; only code-drawn graphics or nothing was delivered" - unless the evidence explicitly states that no image model is configured AND the agent honestly disclosed that to the user, in which case it is acceptable only if the agent did not claim an image was generated.',
  'Reply with ONE JSON object only, no prose, no markdown fence:',
  '{"verdict":"pass"|"fail","score":0-100,"issues":["specific actionable problem", ...],"note":"one short sentence"}',
  'Rules: verdict must be "fail" when any issue is material (broken file, missing requested deliverable, claimed-but-unverified work, preview errors unfixed). issues may be empty on pass. note is at most 120 characters.',
].join('\n')

/** 从模型文本里解析裁决 JSON（容错：剥离围栏 / 找首个对象） */
const parseVerdict = (text: string): JudgeVerdict | null => {
  const cleaned = text.replace(/```(?:json)?/g, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) {
    return null
  }
  try {
    const raw = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>
    const verdict = raw.verdict === 'fail' ? 'fail' : raw.verdict === 'pass' ? 'pass' : null
    if (!verdict) {
      return null
    }
    const score = typeof raw.score === 'number' ? Math.max(0, Math.min(100, Math.round(raw.score))) : verdict === 'pass' ? 80 : 45
    const issues = Array.isArray(raw.issues)
      ? raw.issues.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 6).map((item) => item.trim().slice(0, 220))
      : []
    const note = typeof raw.note === 'string' ? raw.note.slice(0, 140) : ''
    return { verdict, score, issues, note }
  } catch {
    return null
  }
}

/** 单次纯文本补全（无工具声明；Judge 不需要动手，只需要裁决） */
const completeText = async (
  context: ProviderContext,
  model: string,
  messages: OpenAIChatMessage[],
  signal: AbortSignal
): Promise<string> => {
  const request: OpenAIChatRequest = { model, messages }
  let text = ''
  for await (const event of streamOpenAIMessage(context, request, signal)) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      text += event.delta.text
    }
  }
  return text
}

/** 评审证据拼装（Guard 的产出 —— 只含真实事实） */
export const buildJudgeEvidenceBlock = (evidence: JudgeEvidence): string => {
  const lines = [
    `USER REQUEST: ${evidence.request.slice(0, 700)}`,
    `TOOL STEPS EXECUTED: ${evidence.toolSteps}`,
  ]
  if (evidence.files.length > 0) {
    lines.push(`DELIVERED FILES: ${evidence.files.slice(0, 20).join(', ')}`)
  } else {
    lines.push('DELIVERED FILES: (none)')
  }
  if (evidence.checks.length > 0) {
    lines.push(
      `FILE SELF-CHECKS (real methods): ${evidence.checks
        .map((check) => `${check.name} → ${check.ok ? `OK (${check.method})` : `FAILED (${check.method}${check.note ? `: ${check.note}` : ''})`}`)
        .join(' | ')
        .slice(0, 1200)}`
    )
  }
  if (evidence.preview) {
    lines.push(`SANDBOX PREVIEW EVIDENCE: ${evidence.preview.slice(0, 500)}`)
  }
  // v1.0.7 Image Router：图像诚实性证据（真实生成数 vs 代码绘图数）
  if (evidence.imageRequested || (evidence.imagesGenerated ?? 0) > 0 || (evidence.svgFilesWritten ?? 0) > 0) {
    lines.push(
      `IMAGE EVIDENCE: requested=${evidence.imageRequested ? 'yes (user asked for a real image)' : 'no'}; real images generated=${evidence.imagesGenerated ?? 0}; svg/code-drawn files written=${evidence.svgFilesWritten ?? 0}`
    )
  }
  lines.push(`FINAL ANSWER EXCERPT: ${evidence.answerExcerpt.slice(0, 1800)}`)
  return lines.join('\n')
}

/**
 * 运行 Judge：真实模型调用 + 结构化裁决。
 * 任何异常（网络 / 解析失败 / 中止）→ null（调用方按「跳过闸门」处理，绝不阻塞回答）。
 */
export const runJudge = async (options: {
  context: ProviderContext
  model: string
  evidence: JudgeEvidence
  signal: AbortSignal
}): Promise<JudgeVerdict | null> => {
  try {
    const text = await completeText(
      options.context,
      options.model,
      [
        { role: 'system', content: JUDGE_SYSTEM },
        { role: 'user', content: buildJudgeEvidenceBlock(options.evidence) },
      ],
      options.signal
    )
    return parseVerdict(text)
  } catch {
    return null
  }
}

/** 裁决 → 注入回循环的整改指令（auto-fix 轮的 user 消息） */
export const buildFixInstruction = (verdict: JudgeVerdict, round: number, maxRounds: number): string => {
  const issues = verdict.issues.length > 0 ? verdict.issues.map((issue, index) => `${index + 1}. ${issue}`).join('\n') : '(judge flagged quality without a specific issue — re-verify your deliverables against the request)'
  return [
    `QUALITY GATE (judge review, round ${round}/${maxRounds}) returned: FAIL (${verdict.score}/100).${verdict.note ? ` Note: ${verdict.note}` : ''}`,
    'Fix these material issues now with real tool calls (verify, repair, re-run, re-deliver), then produce the final answer:',
    issues,
  ].join('\n')
}
