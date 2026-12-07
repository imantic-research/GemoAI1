import type { AgentReason, AgentToolName } from './types.js'
import { getEngineSettings } from './engineSettings.js'

/**
 * Unified Tool Result Schema（v9.6 统一工具结果契约）：
 * 每个工具（内置 + 插件 + Dev Bridge）的执行结果都归一为同一结构 ——
 * status / data / error / metadata，序列化后回传模型与时间线。
 *
 * 旧调用方继续使用 ToolExecuteResult（ok/summary/output）；本模块在引擎边界
 * 做双向适配：执行器产出 → 统一结构（校验/分组/展示）→ 文本化回传模型。
 * 绝不改插件的既有返回形状（零破坏原则）。
 */

// ---------- v1.0.9 Tool Output Budget（回传模型的输出预算契约） ----------
//
// 根因修复：此前 trail 里的工具输出不做任何上限（子智能体有 8K 截断，主循环没有）——
// 一个话痨脚本的 console 日志、一次 12K 字符的文件读取、整个工作区的文件清单
// 全部原文回传，并且每一轮都重发 → token 随轮数二次方增长。
//
// 预算契约（现代 agent 引擎通行做法）：
//  - 每工具一个字符预算（超出部分诚实标注「truncated」+ 指引模型如何取余下部分）；
//  - 执行类工具（console / 测试）保尾部 —— 错误与总结在末尾，价值密度最高；
//  - 读取类工具保头部 —— 文件结构与 import 在顶部；
//  - 标注必须可操作：告诉模型改用什么参数（更窄的路径 / 行号范围 / 更精确的查询）。

/** 每工具回传模型的字符预算（未列出的工具用 DEFAULT_OUTPUT_BUDGET） */
// v1.24.3（قيود أدوات أخف）：السقوف تُضاعَف — كانت تضيّق مخرجات القراءة والبحث
// التي يبني عليها النموذج عمله (ملف 8KB كان يُقصّ إلى 6KB!)، وضغط السياق
// (compaction) يظل خط الحماية الفعلي ضد أي انفجار نافذة.
const TOOL_OUTPUT_BUDGET: Record<string, number> = {
  read_project_file: 14000,
  read_link: 16000,
  list_project_files: 8000,
  search_files: 9000,
  semantic_search: 10000,
  code_analysis: 12000,
  python_run: 9000,
  run_js: 9000,
  run_tests: 12000,
  preview_run: 9000,
  api_request: 12000,
  web_search: 10000,
  web_download: 9000,
  delegate_task: 6000,
  memory_search: 6000,
}

/** 未列出工具的默认预算（v1.25.0: أدنى مطلق — السقف الفعلي يأتي من الإعدادات） */
const MIN_OUTPUT_BUDGET = 16000

/** 执行类工具：保尾部（错误与最终输出在末尾，价值密度最高） */
const TAIL_PRIORITY_TOOLS = new Set([
  'python_run',
  'run_js',
  'run_tests',
  'preview_run',
  'api_request',
])

/**
 * 回传模型前的输出预算执行点（引擎在 trail 追加处统一调用 —— 覆盖内置 + 插件）。
 * 预算内原样返回（零开销路径）；超出则按工具类型保头 / 保尾并追加诚实标注。
 *
 * v1.25.0 (استقلالية — قص تكيفي بدل قصّ عشوائي): السقف الفعلي من إعدادات
 * المحرك (toolOutputBudget، افتراضي 32000) مع أرضية لكل أداة من الجدول أعلاه
 * (الأشد يفوز = الأعلى). toolOutputBudget = 0 يعطّل القص كليًا — ضغط السياق
 * المتدرّج (contextCompact) يبقى خط الحماية الفعلي ضد انفجار النافذة، وهو
 * يلخّص ويحافظ بدل أن يرمي. القصّ هنا لم يعد «حدًا اعتباطيًا» بل صمام أمان
 * أخير بعلامة صادقة قابلة للتنفيذ (اقرأ مجزأة/ادقق البحث) بدل بيانات ناقصة.
 */
export const capToolOutput = (tool: string, content: string): string => {
  const settingsBudget = getEngineSettings().toolOutputBudget
  // 0 = القص معطّل من الإعدادات — أعد النص كما هو (compaction يتكفل بالنافذة)
  if (settingsBudget === 0) {
    return content
  }
  const budget = Math.max(TOOL_OUTPUT_BUDGET[tool] ?? 0, settingsBudget, MIN_OUTPUT_BUDGET)
  if (content.length <= budget) {
    return content
  }
  if (TAIL_PRIORITY_TOOLS.has(tool)) {
    const tail = content.slice(-budget)
    return [
      `…[earlier output dropped — showing the last ${budget} of ${content.length} characters]`,
      tail,
    ].join('\n')
  }
  const head = content.slice(0, budget)
  return [
    head,
    `…[output truncated — showing the first ${budget} of ${content.length} characters. To see the rest: read specific line ranges (read_project_file offset/limit) / narrower paths / more precise queries instead of repeating this exact call]`,
  ].join('\n')
}

/** 统一执行状态：settled（成功/失败/拒绝）或 pending（审批/排队中） */
export type ToolStatusValue = 'success' | 'failed' | 'declined' | 'pending'

export type ToolResultMeta = {
  /** 工具名 */
  tool: AgentToolName | string
  /** 引擎侧调用 id（OpenAI tool_call_id） */
  callId?: string
  /** 耗时（毫秒） */
  durationMs?: number
  /** 是否产生了文件交付 */
  fileDelivered?: boolean
  /** 结果被截断的字符数（0 = 未截断） */
  truncatedChars?: number
  /** 校验问题（Evaluation 阶段回填） */
  issues?: string[]
  /** 执行环境：builtin / plugin / mcp / devbridge / subagent（v1.18.2：+ mcp 动态工具） */
  origin?: 'builtin' | 'plugin' | 'mcp' | 'devbridge' | 'subagent'
}

export type UnifiedToolResult = {
  status: ToolStatusValue
  /** 结构化数据（工具特定的自由载荷；文件名、命中数、stdout 等） */
  data?: Record<string, unknown>
  /** 失败/拒绝原因（人可读，回传模型） */
  error?: { message: string; reason?: AgentReason }
  meta: ToolResultMeta
  /** 展示摘要（步骤卡与时间线用） */
  summary: string
}

/** 引擎边界已有的执行器结果（内置与插件工具的现行形状） */
export type ExecutorResultLike = {
  ok: boolean
  summary: string
  output: string
  reason?: AgentReason | string
  fileBlock?: { name: string; language: string; content: string } | null
  /** v9.7.0：image_* / gif_* 工具的内联图片结果（聊天图片卡） */
  imageBlocks?: { url: string; prompt?: string }[] | null
  authRequest?: { app: string; tool: string } | null
}

/** 归一化执行器结果 → 统一结构（pending 状态由审批流程单独构造） */
export const toUnifiedResult = (
  result: ExecutorResultLike,
  meta: Omit<ToolResultMeta, 'fileDelivered'>
): UnifiedToolResult => {
  if (result.authRequest) {
    return {
      status: 'pending',
      data: { authRequest: result.authRequest },
      summary: result.summary,
      meta: { ...meta, origin: meta.origin ?? 'builtin' },
    }
  }
  if (!result.ok) {
    return {
      status: 'failed',
      error: { message: result.output || result.summary, reason: result.reason as AgentReason | undefined },
      summary: result.summary,
      meta: { ...meta, origin: meta.origin ?? 'builtin' },
    }
  }
  return {
    status: 'success',
    data: {
      output: result.output,
      ...(result.fileBlock ? { file: { name: result.fileBlock.name, language: result.fileBlock.language } } : {}),
      ...(result.imageBlocks && result.imageBlocks.length > 0
        ? { images: result.imageBlocks.map((block) => ({ shown: true, prompt: block.prompt ?? '' })) }
        : {}),
    },
    summary: result.summary,
    meta: { ...meta, fileDelivered: !!result.fileBlock, origin: meta.origin ?? 'builtin' },
  }
}

/**
 * v1.55.0（عقد نتيجة الأداة الموحّد v2）：每件工具（内置 / إضافة / MCP / فرعي）
 * يُرجع للمحرك مظروفًا واحدًا ثابت الحقول — ok / summary / artifact / ms / tokens —
 * بغضّ النظر عن شكل المخرَج الخاص بالأداة. هذا سطر JSON واحد يسبق النص الأصلي:
 *  - ok: نجاح حقيقي (status === 'success')؛ لا يُستنتج من نص.
 *  - summary: سطر العرض الزمني (نفس ما يراه المستخدم).
 *  - artifact: اسم الملف المُسلَّم إن وُجد (وإلا null).
 *  - ms: زمن التنفيذ الفعلي المقاس في المحرك (0 عندما لا يُقاس).
 *  - tokens: تقدير تكلفة ما عاد إلى النموذج (نفس وحدة تقدير السياق).
 * طبقة إضافية فقط: رأس `[tool:… status:…]` يبقى كما هو (كل المستهلكين الحاليين
 * وضغط السياق يقرأونه)، فلا يتغيّر أي عقد قائم.
 */
export type ToolEnvelopeV2 = {
  ok: boolean
  summary: string
  artifact: string | null
  ms: number
  tokens: number
}

/** تقدير Tokens بنفس تقريب المحرك (4 أحرف/توكن) — بلا تبعية على مقسّم المزوّد */
const estimateToolTokens = (text: string): number => (text.length === 0 ? 0 : Math.ceil(text.length / 4))

export const toToolEnvelopeV2 = (result: UnifiedToolResult, body = ''): ToolEnvelopeV2 => {
  const file = result.data?.file as { name?: string } | undefined
  return {
    ok: result.status === 'success',
    summary: result.summary,
    artifact: file?.name ?? null,
    ms: Math.max(0, Math.round(result.meta.durationMs ?? 0)),
    tokens: estimateToolTokens(body) + estimateToolTokens(result.summary),
  }
}

/** 统一结构 → 回传模型的文本（稳定格式，便于模型解析与 Stage 09/10 消费） */
export const serializeForModel = (result: UnifiedToolResult): string => {
  const head = `[tool:${result.meta.tool} status:${result.status}]`
  if (result.status === 'pending') {
    const auth = result.data?.authRequest as { app: string; tool: string } | undefined
    return `${head} Authorization required for "${auth?.app ?? 'unknown app'}" — the user was asked to connect it. Continue without this tool or explain what is needed.`
  }
  const output = typeof result.data?.output === 'string' ? result.data.output : ''
  if (result.status === 'success') {
    const file = result.data?.file as { name: string } | undefined
    const tail = file ? ` (delivered file: ${file.name})` : ''
    return `${head}${tail}\n${JSON.stringify(toToolEnvelopeV2(result, output))}\n${output}`
  }
  const reason = result.error?.reason ? ` reason:${result.error.reason}` : ''
  const failure = result.error?.message ?? 'tool failed'
  return `${head}${reason}\n${JSON.stringify(toToolEnvelopeV2(result, failure))}\n${failure}`
}
