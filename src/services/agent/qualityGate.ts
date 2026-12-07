import { streamOpenAIMessage } from '../api/openai.js'
import type { OpenAIChatMessage, OpenAIChatRequest } from '../api/openai.js'
import type { ProviderContext } from '../providers/types.js'
import type { FileCheck } from './selfCheck.js'

export type JudgeVerdict = {
  verdict: 'pass' | 'fail'
  score: number
  issues: string[]
  note: string
}

export type JudgeEvidence = {
  request: string
  files: string[]
  checks: FileCheck[]
  preview: string | null
  toolSteps: number
  answerExcerpt: string
  imageRequested?: boolean
  imagesGenerated?: number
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
  if (evidence.imageRequested || (evidence.imagesGenerated ?? 0) > 0 || (evidence.svgFilesWritten ?? 0) > 0) {
    lines.push(
      `IMAGE EVIDENCE: requested=${evidence.imageRequested ? 'yes (user asked for a real image)' : 'no'}; real images generated=${evidence.imagesGenerated ?? 0}; svg/code-drawn files written=${evidence.svgFilesWritten ?? 0}`
    )
  }
  lines.push(`FINAL ANSWER EXCERPT: ${evidence.answerExcerpt.slice(0, 1800)}`)
  return lines.join('\n')
}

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

export const buildFixInstruction = (verdict: JudgeVerdict, round: number, maxRounds: number): string => {
  const issues = verdict.issues.length > 0 ? verdict.issues.map((issue, index) => `${index + 1}. ${issue}`).join('\n') : '(judge flagged quality without a specific issue — re-verify your deliverables against the request)'
  return [
    `QUALITY GATE (judge review, round ${round}/${maxRounds}) returned: FAIL (${verdict.score}/100).${verdict.note ? ` Note: ${verdict.note}` : ''}`,
    'Fix these material issues now with real tool calls (verify, repair, re-run, re-deliver), then produce the final answer:',
    issues,
  ].join('\n')
}
