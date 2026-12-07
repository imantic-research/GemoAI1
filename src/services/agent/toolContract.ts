import type { OpenAIToolSpec } from '../api/openai.js'

/**
 * Tool Contract（v1.20.0 · Agent Execution Integrity — 用户规格 Phase 1/3/5/8 的纯函数层）：
 *
 * 生产事故链条（已核实根因）：
 *   模型调用 tool_search → noteToolUsage 把元工具记进本会话 used 集 → 下一轮
 *   buildProgressiveTools 的「使用层」声明了 tool_search，末尾「元工具层」又
 *   无条件再声明一次 → 请求 tools 数组含重复名 → 严格服务商 400
 *   "tools contains duplicate names: tool_search" → 旧恢复路径把这次 400 误判为
 *   「服务商不支持工具」→ 整轮剥掉全部工具声明 → 模型只能口头回答 →
 *   "Done — 1 tool step(s), 0 file(s) delivered" 的假完成。
 *
 * 本模块是该链条的架构级收口（全部纯函数、Node 可测）：
 * 1. dedupeToolSpecs —— 发往服务商前的中心化去重防线（首见优先、顺序稳定）；
 * 2. 发现/执行分离 —— 元工具（检索类）与真实执行工具的判定与进度分析；
 * 3. 意图与完成判定 —— classifyArtifactIntent（多语言）+ completionVerdict
 *    （证据化完成：交付/尝试/发现三种证据，绝不把「发现」当「执行」）；
 * 4. 纠偏指令 —— 缺工件 / 只发现不执行时的诚实整改指令（引擎注入回循环）。
 */

// ---------- 1. 中心化工具去重（provider 请求前的唯一防线） ----------

export type DedupeResult = {
  /** 去重后的声明（首见优先；相对顺序稳定 —— 前缀缓存友好） */
  specs: OpenAIToolSpec[]
  /** 被丢弃的重复名（诊断用；绝不静默 —— 计数进 toolDiagnostics） */
  duplicates: string[]
}

/**
 * 对将发往服务商的 tools 数组做中心化去重。
 * 所有权策略：调用方按「内置 → 插件 → 动态(MCP) → 元工具」的优先序传入，
 * 首次出现的声明胜出 —— 后续同名声明被丢弃并如实记录（绝不静默换实现，
 * 绝不任意重命名；注册表层的冲突拒绝仍是第一道门）。
 */
export const dedupeToolSpecs = (specs: OpenAIToolSpec[]): DedupeResult => {
  const seen = new Set<string>()
  const kept: OpenAIToolSpec[] = []
  const duplicates: string[] = []
  for (const spec of specs) {
    const name = (spec as { function?: { name?: string } }).function?.name
    if (!name) {
      // 形状不完整的声明不入请求（防御性；上游构造器不会产出）
      continue
    }
    if (seen.has(name)) {
      duplicates.push(name)
      continue
    }
    seen.add(name)
    kept.push(spec)
  }
  return { specs: kept, duplicates }
}

// ---------- 2. 发现 vs 执行（两类操作的显式分离） ----------

/** 元工具（工具发现/检索）—— 它们是侦察操作，绝不是任务执行 */
export const DISCOVERY_TOOLS: ReadonlySet<string> = new Set([
  'tool_search',
  'tool_describe',
  'tool_list_available',
])

export const isDiscoveryTool = (name: string): boolean => DISCOVERY_TOOLS.has(name)

/** 产生/修改工作区工件的工具（文件写入面 —— 工件意图的执行证据） */
export const ARTIFACT_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'web_download',
  'move_file',
  'copy_file',
])

export const isArtifactTool = (name: string): boolean => ARTIFACT_TOOLS.has(name)

export type DiscoveryProgress = {
  /** 已执行的发现类调用数 */
  discoveryCalls: number
  /** 已执行的真实（非发现）调用数 */
  realCalls: number
  /** 整个运行只做了发现、零真实执行 */
  discoveryOnly: boolean
  /** 末尾连续发现类调用的长度（连续空转的信号） */
  trailingDiscoveryStreak: number
}

/** 分析一次运行里真实执行过的工具名序列（被拒/未执行的调用绝不计入） */
export const analyzeExecutionProgress = (executedTools: readonly string[]): DiscoveryProgress => {
  let discoveryCalls = 0
  let realCalls = 0
  let trailingDiscoveryStreak = 0
  for (const name of executedTools) {
    if (isDiscoveryTool(name)) {
      discoveryCalls += 1
    } else {
      realCalls += 1
      trailingDiscoveryStreak = 0
    }
  }
  // 末尾连续发现串：从序列尾部向前数（真实执行清零后重新累计）
  for (let index = executedTools.length - 1; index >= 0; index -= 1) {
    if (isDiscoveryTool(executedTools[index] ?? '')) {
      trailingDiscoveryStreak += 1
    } else {
      break
    }
  }
  return {
    discoveryCalls,
    realCalls,
    discoveryOnly: discoveryCalls > 0 && realCalls === 0,
    trailingDiscoveryStreak,
  }
}

/** 连续只发现不执行达到该长度后，运行内不再执行更多发现调用（诚实拒绝） */
export const DISCOVERY_STREAK_LIMIT = 3

// ---------- 3. 工件意图分类（多语言信号，纯函数） ----------

/**
 * v1.20.1（用户规格 2 · Artifact Intent Intelligence）：结构化意图检测 ——
 * 旧实现是纯短语共现（动词 + 名词 ≤80 字符窗口），三类生产级误判：
 * 1. 否定漏判：「don't build a page, just explain it」被当成工件请求；
 * 2. 罕见表述漏判：隐喻式说法（"ship me a landing page" / "ابنِ لي واجهة"）
 *    词形不在表里 → 意图丢失 → 交付验证被跳过；
 * 3. 无置信度：布尔结果让调用方无法分级处理。
 * 新实现：多信号加权 + 显式置信度 + 安全回退（低于阈值一律 false ——
 * 意图检测的错误方向必须是「少强迫」，绝不「多强迫」普通对话造文件）。
 */

export type ArtifactIntentSignals = {
  /** 交付动词命中（中英阿） */
  verb: boolean
  /** 工件名词命中（中英阿） */
  noun: boolean
  /** 显式文件格式提及（.html/.py/.md/… —— 最强的工件信号） */
  fileExtension: boolean
  /** 显式交付词形（save it as a file / اكتبه في ملف / 写入文件） */
  explicitDelivery: boolean
  /** 否定窗口命中（动词附近出现 don't / لا / 别…） */
  negated: boolean
  /** 疑问/解释类前导命中 */
  interrogative: boolean
}

export type ArtifactIntentResult = {
  /** 最终意图判定（置信度 ≥ 阈值且未被否定/疑问压制） */
  intent: boolean
  /** 0–1 的加权置信度（诊断可见；≥ 0.5 判 true） */
  confidence: number
  signals: ArtifactIntentSignals
  /** 参与判定的表述（诊断；截断） */
  matched?: string[]
}

/** 交付动词（创建/构建/保存类 + v1.22.0 修改/续做类 —— 请求里有「动手做」的动作）
 *  v1.22.0（生产实测缺口）：「عدّل / كمل اشتغل / edit / continue / fix」这类修改型
 *  请求此前完全不在表内 → 意图判定 false → 证据化完成层对整类「改现有文件」任务
 *  失效，模型只写文字声称改完（假完成）而不真正调 edit_file。补充修改/续做动词
 *  （EN/AR/ZH）。子串匹配下的误报由置信度阈值防护：动词单独只有 0.2，必须与
 *  名词/扩展名/显式交付词共现才过 0.5，疑问前导另扣 0.3。 */
const ARTIFACT_VERBS: readonly string[] = [
  'create', 'build', 'make', 'write', 'generate', 'design', 'produce',
  'implement', 'develop', 'save', 'export', 'prepare', 'draft',
  'code', 'ship', 'scaffold', 'set up', 'add',
  // v1.22.0：修改 / 续做 / 修复类（改现有文件同样是工件任务）
  'edit', 'modify', 'change', 'update', 'fix', 'refactor', 'improve', 'extend',
  'complete', 'continue', 'patch', 'revise', 'rename', 'replace', 'remove',
  'delete', 'optimize', 'adjust', 'correct', 'enhance', 'amend', 'finish',
  // 阿拉伯语
  'أنشئ', 'انشئ', 'اصنع', 'صمم', 'اكتب', 'اعمل', 'احفظ', 'بني', 'أنشِي', 'ابنِ', 'ابن', 'طلّع', 'طلع لي', 'جهّز', 'جهز',
  // v1.22.0：阿拉伯语修改 / 续做类
  'عدّل', 'عدل ', 'عدّلي', 'غيّر', 'غير ', 'غيّري', 'بدّل', 'بدل ', 'حدّث', 'حدث ', 'أصلح', 'اصلح', 'صلح ',
  'صحّح', 'صحح ', 'كمّل', 'كمل ', 'أكمل', 'اكمل', 'استمر', 'تابع', 'حسّن', 'حسن ', 'وسّع', 'وسع ',
  'أضف', 'اضف', 'ضيف', 'احذف', 'شيل', 'أعد ', 'اعد ', 'خلّص', 'نمّي', 'ظبّط', 'ظبط',
  // 中文
  '创建', '建立', '生成', '制作', '製作', '编写', '編寫', '写一', '做一', '新建', '帮我做', '帮我写', '写个', '做个', '搭一个', '开发', '開發',
  // v1.22.0：中文修改 / 续做类
  '修改', '编辑', '更改', '更新', '修复', '修补', '继续', '接着做', '接着改', '完善', '优化', '重构', '删除', '移除', '添加', '改进', '补全', '调整', '改正',
]

/** 工件名词（要交付的东西） */
const ARTIFACT_NOUNS: readonly string[] = [
  'html', 'web page', 'webpage', 'website', 'landing page', 'site', 'page',
  'app', 'application', 'dashboard', 'widget', 'game', 'component',
  'file', 'document', 'report', 'presentation', 'slides', 'slide deck', 'resume', 'cv',
  'spreadsheet', 'csv', 'json file', 'script', 'program', 'project', 'form',
  'tool', 'cli', 'api', 'library', 'package', 'template', 'workflow',
  // v1.22.0：修改型请求的宾语（「عدّل الكود / edit the code / 修改代码」）
  'code', 'function', 'component', 'style', 'layout', 'theme', 'config',
  // v1.22.0：UI 局部修改宾语（实测请求「عدّل العنوان / edit the heading color /
  // change the title」—— 改局部同样是工件任务；疑问句由 NON_ARTIFACT_LEADS 压制）
  'title', 'heading', 'color', 'text', 'label', 'background', 'icon', 'logo',
  'button', 'section', 'navbar', 'footer', 'menu', 'banner', 'hero',
  // 阿拉伯语
  'صفحة', 'موقع', 'تطبيق', 'ملف', 'تقرير', 'عرض تقديمي', 'سيرة', 'لعبة', 'نموذج', 'أداة', 'اداة', 'سكربت', 'برنامج', 'مشروع', 'واجهة', 'قالب',
  // v1.22.0：阿拉伯语修改型宾语（كود 匹配 الكود，نسخه/نسخة 匹配「كمل على النسخة」）
  'كود', 'نسخه', 'نسخة', 'دالة', 'تنسيق', 'سمة', 'ثيم', 'تصميم',
  // v1.22.0：阿拉伯语 UI 局部宾语（「عدّل العنوان الرئيسي ... وغيّر نصه」实测请求）
  'عنوان', 'نص', 'لون', 'خلفية', 'زر', 'قسم', 'شعار', 'أيقونة', 'ايقونة', 'تذييل', 'قائمة',
  // 中文
  '网页', '页面', '网站', '应用', '文件', '报告', '简历', '幻灯片', '表格', '游戏', '表单', '工具', '脚本', '程序', '项目', '模板', '组件', '主页', '个人主页', '落地页', '控制台',
  // v1.22.0：中文修改型宾语
  '代码', '样式', '标题', '函数', '配置', '颜色', '文字', '按钮', '背景', '图标', '布局',
]

/** 显式文件扩展名（最强信号 —— 用户点名了具体交付物） */
const FILE_EXTENSION_RE = /\.(?:html?|css|js|jsx|ts|tsx|py|java|go|rs|c|cpp|cs|rb|php|swift|kt|sh|sql|md|json|ya?ml|xml|csv|txt|ipynb|vue|svelte)\b/i

/** 显式交付词形（要求把内容落成文件） */
const EXPLICIT_DELIVERY: readonly string[] = [
  'save it as', 'save as', 'as a file', 'as an html', 'in a file', 'into a file', 'write it to', 'write to file',
  'deliver the file', 'create the file', 'in one file', 'single file', 'one html file',
  'في ملف', 'احفظه في', 'اكتبه في ملف', 'أنشئ ملف', 'سلمني ملف',
  '保存为文件', '写入文件', '输出为文件', '存成文件', '保存为', '输出成',
]

/** 疑问/解释类前导 —— 这些是求知识，不是求工件（绝不强迫对话造文件） */
const NON_ARTIFACT_LEADS: readonly string[] = [
  'what is', 'what are', 'what does', 'how does', 'how do', 'how to', 'how can i',
  'explain', 'difference between', 'tell me about', 'why is', 'why does', 'who is',
  'when did', 'where is', 'can you explain', 'is there', 'are there',
  'ما هو', 'ما هي', 'ما معنى', 'شرح', 'لماذا', 'كيف يعمل', 'كيف أتعلم', 'اشرح', ' ما الفرق',
  '什么是', '是什么', '解释', '为什么', '怎么用', '如何使用', '介绍一下', '区别',
]

/** 否定窗口：交付动词附近出现这些模式 → 动词被否定（「别建/不想建/لا تبني」） */
const NEGATION_MARKERS: readonly string[] = [
  "don't", 'do not', "doesn't", 'does not', 'no need', 'without', 'instead of', 'rather than',
  "isn't", 'is not', 'never', 'stop',
  'لا ', 'بدون', 'بدل', 'بدلاً من', 'ليس', 'لا داعي',
  '不要', '不用', '别', '无需', '而不是', '不必',
]

/** 工件意图判定阈值：置信度低于它的请求一律视为对话（安全回退方向 = 少强迫） */
export const ARTIFACT_INTENT_THRESHOLD = 0.5

/**
 * 结构化工件意图检测（用户规格 2）：多信号加权 + 否定窗口 + 置信度。
 * 权重：fileExtension 0.45 · explicitDelivery 0.45 · verb 0.20 · noun 0.20 ·
 * verb+noun 共现加成 0.15（对齐旧实现的共现判定）。
 * 压制（仅扣减并按最低置信度判 false）：否定窗口 −0.5 · 疑问前导 −0.3。
 * 置信度封顶 1.0；低于阈值 → intent:false（安全回退）。
 */
export const classifyArtifactIntentDetailed = (question: string): ArtifactIntentResult => {
  const raw = question.toLowerCase()
  const haystack = raw.replace(/\s+/g, ' ')
  const signals: ArtifactIntentSignals = {
    verb: false,
    noun: false,
    fileExtension: false,
    explicitDelivery: false,
    negated: false,
    interrogative: false,
  }
  const matched: string[] = []
  let verbAt = -1
  let verbText = ''
  for (const verb of ARTIFACT_VERBS) {
    const found = haystack.indexOf(verb)
    if (found >= 0 && (verbAt < 0 || found < verbAt)) {
      verbAt = found
      verbText = verb
    }
  }
  if (verbAt >= 0) {
    signals.verb = true
    matched.push(`verb:${verbText}`)
    // 否定窗口：动词前 30 字符内出现否定标记 → 该动词被否定
    const window = haystack.slice(Math.max(0, verbAt - 30), verbAt + verbText.length)
    signals.negated = NEGATION_MARKERS.some((marker) => window.includes(marker))
  }
  let nounAt = -1
  let nounText = ''
  for (const noun of ARTIFACT_NOUNS) {
    const found = haystack.indexOf(noun)
    if (found >= 0 && (nounAt < 0 || found < nounAt)) {
      nounAt = found
      nounText = noun
    }
  }
  if (nounAt >= 0) {
    signals.noun = true
    matched.push(`noun:${nounText}`)
  }
  const extensionMatch = FILE_EXTENSION_RE.exec(haystack)
  if (extensionMatch) {
    signals.fileExtension = true
    matched.push(`ext:${extensionMatch[0]}`)
  }
  for (const phrase of EXPLICIT_DELIVERY) {
    if (haystack.includes(phrase)) {
      signals.explicitDelivery = true
      matched.push(`delivery:${phrase}`)
      break
    }
  }
  // 疑问/解释类前导（首 40 字符内命中）
  const lead = haystack.slice(0, 40)
  signals.interrogative = NON_ARTIFACT_LEADS.some((leadSignal) => lead.includes(leadSignal))

  let confidence = 0
  if (signals.fileExtension) confidence += 0.45
  if (signals.explicitDelivery) confidence += 0.45
  if (signals.verb) confidence += 0.2
  if (signals.noun) confidence += 0.2
  // 动词 + 名词共现（滑动窗口 80 字符）—— 旧实现的共现判据，作为加成保留
  if (signals.verb && signals.noun && verbAt >= 0 && nounAt >= 0 && Math.abs(nounAt - verbAt) <= 80) {
    confidence += 0.15
  }
  if (signals.negated) confidence -= 0.5
  if (signals.interrogative) confidence -= 0.3
  confidence = Math.max(0, Math.min(1, confidence))
  const intent = confidence >= ARTIFACT_INTENT_THRESHOLD && !signals.negated
  return {
    intent,
    confidence: Math.round(confidence * 100) / 100,
    signals,
    ...(matched.length > 0 ? { matched } : {}),
  }
}

/**
 * 兼容入口（v1.20.0 调用方签名不变）：结构化意图检测的布尔投影。
 * 低于阈值 / 被否定 / 疑问前导 → false（安全回退方向 = 少强迫对话造文件）。
 */
export const classifyArtifactIntent = (question: string): boolean =>
  classifyArtifactIntentDetailed(question).intent

// ---------- 4. 证据化完成判定（Phase 5：完成必须有证据） ----------

export type CompletionVerdictInput = {
  /** 任务是否要求真实工件 */
  artifactIntent: boolean
  /** 实际交付（写入成功）的文件数 */
  filesDelivered: number
  /** 文件写入尝试次数（含失败 —— 尝试 ≠ 成功，但「零尝试」说明从未动手） */
  fileWriteAttempts: number
  /** 总工具步数（已执行的） */
  toolSteps: number
  /** 发现类调用数 */
  discoveryCalls: number
  /** 真实（非发现）调用数 */
  realToolCalls: number
  /** v1.22.0：回复文本声称完成了文件工作（假完成防线命中）—— 零步数也不放行 */
  claimedDelivery?: boolean
}

export type CompletionVerdict = {
  outcome:
    | 'complete'
    | 'conversational-ok'
    | 'missing-artifact'
    | 'discovery-only-progress'
  /** 非空 = 需要注入一轮纠偏指令（bounded：调用方每类只注入一次） */
  instruction: string | null
}

/** 工件意图任务的纠偏指令：发现不是执行，交付前绝不算完成 */
export const artifactFixInstruction = (filesDelivered: number, attempts: number): string =>
  [
    'EXECUTION INTEGRITY (evidence-based completion): your reply claims/describes the deliverable, but the runtime evidence shows '
      + `${filesDelivered} file(s) delivered and ${attempts} file-write attempt(s) so far.`,
    filesDelivered === 0 && attempts === 0
      ? 'Tool discovery (tool_search / tool_list_available) is reconnaissance, NOT execution — it never satisfies a task that requires a file. Act now: use the real file tools (write_file for the new file; edit_file / apply_patch for existing files) to create the actual artifact this turn.'
      : 'A write was attempted but nothing was successfully delivered. Read the real error from the tool results above, fix the cause, and write the file again with the corrected call.',
    'Do not describe the file instead of creating it. Do not paste its full content as a code block — deliver it with the tool. After the write succeeds and is verified, give a short honest summary.',
  ].join(' ')

/** 只发现零执行的纠偏指令：先动手，或如实说明能力边界 */
export const discoveryProgressInstruction = (): string =>
  [
    'PROGRESS NOTE (discovery is not execution): so far this run has only executed tool-discovery calls (tool_search / tool_describe / tool_list_available) and no real work tools.',
    'Discovery results are already in the conversation — the tools they named are ACTIVE now.',
    'Proceed immediately with the actual work using the real tools (e.g. write_file / edit_file / web_search / python_run as the task requires), or, if the task genuinely needs no further tools, deliver the final answer without re-listing tools.',
  ].join(' ')

/**
 * 证据化完成判定（规格 Phase 5）：
 * - 会话型任务（无工件意图）：有最终回答即合法完成（绝不强迫工具）；
 * - 工件意图任务：必须见到「交付成功」证据才算完成；零尝试 → 缺工件纠偏；
 * - 只有发现类调用 → 进度纠偏（发现 ≠ 执行）；
 * - 其余 → complete（引擎的其余验证层照常运行）。
 */
export const completionVerdict = (input: CompletionVerdictInput): CompletionVerdict => {
  const { artifactIntent, filesDelivered, fileWriteAttempts, toolSteps, discoveryCalls, realToolCalls, claimedDelivery } = input
  if (!artifactIntent) {
    return { outcome: 'conversational-ok', instruction: null }
  }
  if (filesDelivered === 0 && realToolCalls === 0 && discoveryCalls > 0) {
    // 只做了发现（连写入尝试都没有）—— 两类缺口同时成立，先纠正执行缺口
    return { outcome: 'discovery-only-progress', instruction: discoveryProgressInstruction() }
  }
  // v1.22.0：claimedDelivery（回复声称完成了文件工作）时零步数也判缺工件 ——
  // 「叙述即完成」是生产实测最恶劣的假完成形态，绝不因 toolSteps===0 放行。
  if (filesDelivered === 0 && (toolSteps > 0 || claimedDelivery === true)) {
    // 动过手（或至少调过工具）但工件不存在 → 缺工件纠偏（含「尝试了但失败」分支）
    return { outcome: 'missing-artifact', instruction: artifactFixInstruction(filesDelivered, fileWriteAttempts) }
  }
  return { outcome: 'complete', instruction: null }
}

// ---------- 5. 发现预算的诚实拒绝（Phase 3：防无效发现循环） ----------

/** 连续只发现达到上限后，再到的发现调用的诚实回执（不执行、不算步骤） */
export const discoveryBudgetRefusal = (tool: string): string =>
  [
    `Not executed: the discovery budget for this run is exhausted (${DISCOVERY_STREAK_LIMIT} discovery-only calls in a row).`,
    `"${tool}" is a reconnaissance tool — running it again cannot advance the task.`,
    'The catalog results above are already active. Use the real work tools now, or deliver the final answer if the work is done.',
  ].join(' ')

// ---------- 6. v1.20.1 Adaptive Recovery System（用户规格 1：有界、证据驱动的恢复） ----------

/**
 * 纠偏轮决策（v1.20.1 用户规格 1 · Adaptive Recovery System）：
 * 旧实现是「每类一次」的固定布尔门（artifactFixUsed / discoveryFixUsed）——
 * 第一次纠偏后若模型仍然没交付，运行直接以「requested artifact NOT delivered」
 * 收尾，哪怕再一轮显然可能成功（例如模型上一轮已经把工具调对了、只差路径笔误）。
 *
 * 新契约（有界 + 证据驱动 + 防循环 + 防烧钱）：
 * - 上限：整个运行至多 MAX_CORRECTIVE_ROUNDS 轮纠偏（每类共享预算 —— 防「交替
 *   烧预算」），默认 3（含第一轮 —— 与 v1.20.0 的单轮相比是「更多机会」，与无限
 *   重试相比是「硬上限」）；
 * - 证据门：后续纠偏轮只有在「上一轮纠偏后出现了真实进展」时才允许 ——
 *   进展 = 新的真实工具执行（非发现类）或交付数增加。零进展 → 停止（继续
 *   注入只会重复同样的失败与 token 消耗），如实标注缺口收尾；
 * - 绝不修改终态保护 / 绝不伪造完成 —— 预算耗尽时的完成行照旧如实标注。
 */

/** 整个运行共享的纠偏轮硬上限（含第一轮） */
export const MAX_CORRECTIVE_ROUNDS = 3

export type CorrectiveRoundInput = {
  /** 已注入的纠偏轮数（含全部类别） */
  roundsUsed: number
  /** 上一轮纠偏后出现的新真实执行数（发现类不计入） */
  realToolCallsSinceLastRound: number
  /** 上一轮纠偏后新增的交付文件数 */
  filesDeliveredSinceLastRound: number
}

export type CorrectiveRoundDecision = {
  /** 允许再注入一轮纠偏 */
  allow: boolean
  /** 拒绝时的精确原因（诊断可见；allow=true 时为 null） */
  reason: 'budget-exhausted' | 'no-progress' | null
}

export const correctiveRoundDecision = (input: CorrectiveRoundInput): CorrectiveRoundDecision => {
  const { roundsUsed, realToolCallsSinceLastRound, filesDeliveredSinceLastRound } = input
  if (roundsUsed >= MAX_CORRECTIVE_ROUNDS) {
    return { allow: false, reason: 'budget-exhausted' }
  }
  // 第一轮（roundsUsed === 0）无条件允许 —— 还没有任何「无进展」证据。
  // 后续轮必须有真实进展：零新执行且零新交付 → 继续注入只是重复烧 token。
  if (roundsUsed > 0 && realToolCallsSinceLastRound === 0 && filesDeliveredSinceLastRound === 0) {
    return { allow: false, reason: 'no-progress' }
  }
  return { allow: true, reason: null }
}

// ---------- 7. v1.20.1 Recovery After Tool Refusal（用户规格 5） ----------

/**
 * 模型拒绝调用写入工具的诊断（用户规格 5 · Recovery After Tool Refusal）：
 * 显式有效的工件请求下，模型口头拒绝/推脱（「我无法创建文件」「I cannot create
 * files」「как助手我不能」等）而不调用 write_file —— 旧实现把这当成普通文本回答
 * 收尾（假完成）。新实现：识别拒绝话术（EN/AR/ZH）+ 区分原因（能力误解 / 权限
 * 压制 / 工具未声明）→ 生成针对性纠偏指令，让模型在下一轮真正动手。
 * 纯函数 —— 诊断事实与指令注入分离，Node 可测。
 */

export type ToolRefusalDiagnosis = {
  /** 检出拒绝话术 */
  refused: boolean
  /** 拒绝原因分类（能力误解最常见 —— 模型以为浏览器运行时不能写文件） */
  reason: 'capability-misunderstanding' | 'permission-stated' | null
  /** 针对性纠偏指令（refused 时非空） */
  instruction: string | null
}

/** 拒绝话术（多语言；命中任意一条即候选拒绝） */
const REFUSAL_MARKERS: readonly string[] = [
  'i cannot create files', "i can't create files", 'i cannot write files', "i can't write files",
  'cannot create the file', "can't create the file", 'unable to create files', 'unable to write files',
  'no file system access', 'no filesystem access', 'cannot access the file system', 'cannot save files',
  'i am not able to create', 'i am unable to create', "i'm not able to write",
  'لا أستطيع إنشاء', 'لا يمكنني إنشاء', 'لا أقدر على إنشاء', 'لا أستطيع كتابة الملفات', 'لا يمكنني حفظ الملفات',
  '我无法创建文件', '我不能创建文件', '无法写入文件', '不能保存文件', '无法直接创建',
]

/** 模型声明权限受阻（诚实拒绝 —— 不是能力误解，提示用户检查权限模式） */
const PERMISSION_REFUSAL_MARKERS: readonly string[] = [
  'permission denied', 'not permitted', 'permissions do not allow', 'blocked by permission',
  'الصلاحيات لا تسمح', 'تم رفض الإذن',
  '权限不允许', '权限被拒绝',
]

export const diagnoseToolRefusal = (replyText: string, toolNames: readonly string[]): ToolRefusalDiagnosis => {
  const haystack = replyText.toLowerCase()
  const permissionHit = PERMISSION_REFUSAL_MARKERS.find((marker) => haystack.includes(marker))
  const refusalHit = REFUSAL_MARKERS.find((marker) => haystack.includes(marker))
  if (!refusalHit && !permissionHit) {
    return { refused: false, reason: null, instruction: null }
  }
  const writeTools = toolNames.filter((name) => ARTIFACT_TOOLS.has(name) || name === 'write_file')
  const toolHint =
    writeTools.length > 0
      ? `The runtime DOES have working file tools available to you right now: ${writeTools.slice(0, 4).join(', ')}.`
      : 'The runtime has file tools; if none are declared in this request, say exactly which tools you see instead of assuming none exist.'
  if (permissionHit && !refusalHit) {
    return {
      refused: true,
      reason: 'permission-stated',
      instruction:
        `PERMISSION CLARITY (honest recovery): you stated a permission block (${permissionHit}). ` +
        `${toolHint} If a tool is actually declared above, call it — the runtime enforces permissions itself and will return a real result. ` +
        'If the tool truly is not declared, deliver your best text answer and state exactly what the user should enable (Settings → Tools / permission mode). Do not invent a permission error.',
    }
  }
  return {
    refused: true,
    reason: 'capability-misunderstanding',
    instruction:
      `EXECUTION REALITY CORRECTION (honest recovery): you declined to act (${refusalHit}) but the request is an explicit, valid deliverable request. ` +
      `${toolHint} The workspace file tools execute for real in this runtime — create the requested artifact NOW with write_file (path + full content), then give a short summary. ` +
      'Never claim you cannot create files here; if a specific tool call fails, report its real error text instead.',
  }
}

// ---------- 8. v1.22.0 Unexecuted-Claim Detection（假完成防线） ----------

/**
 * v1.22.0（生产实测根因，用户投诉 #1 的最后一环）：
 * 「عدّل العنوان / edit it / continue working」类修改请求下，弱模型会在**不调用
 * 任何工具**的情况下写一段「تم التعديل / 已完成修改 / I've updated the file…
 * RUN CLEAN」的叙述 —— 磁盘上什么都没发生（已用 OPFS 实证）。旧防线全部失效：
 * classifyArtifactIntent 命不中修改动词（0.2 < 0.5）→ completionVerdict 直接
 * conversational-ok；diagnoseToolRefusal 只认「拒绝话术」，不认「假成功话术」。
 *
 * 新防线：识别回复文本里的「声称完成了文件工作」话术（EN/AR/ZH，高精度模式 ——
 * 全部要求明确宾语或完成动词，杜绝普通叙述误报）。引擎侧在「零写入尝试 + 零交付」
 * 时调用本诊断，命中则注入针对性纠偏轮：命令模型用真实 edit_file / apply_patch /
 * write_file 执行，运行时会读盘核验 —— 叙述不再是完成。
 */

export type UnexecutedClaimDiagnosis = {
  /** 检出假完成话术 */
  claimed: boolean
  /** 命中的话术（诊断可见；截断） */
  marker: string | null
  /** 纠偏指令（claimed 时非空） */
  instruction: string | null
}

/** 假完成话术（多语言；命中任意一条即候选假完成 —— 零工具执行时才判真） */
const CLAIM_MARKERS: readonly string[] = [
  // EN — 声称已执行编辑/创建/更新
  'i have edited', 'i edited', 'i updated', 'i changed the', 'i modified', 'i fixed the',
  'i have updated', 'i have changed', 'i have fixed', 'i created the file', 'i created both',
  'edits applied', 'edit applied', 'changes applied', 'change applied', 'patch applied',
  'successfully edited', 'successfully updated', 'successfully changed', 'successfully fixed',
  'successfully created', 'has been updated', 'has been edited', 'has been changed',
  'has been fixed', 'has been created', 'file now contains', 'the file now', 'now shows',
  'title is now', 'done — i', 'done: i', 'applied the edit', 'applied the change', 'applied the patch',
  // AR — 完成词 + 文件/修改宾语（「تم」单独出现太泛 —— 必须带明确宾语）
  'تم التعديل', 'تمت التعديلات', 'تم التعديلات', 'تم التغيير', 'تم التغييرات', 'تم التحديث',
  'تم الإنشاء', 'تم إنشاء', 'تم الإصلاح', 'تمت الكتابة', 'تم تطبيق', 'تم حفظ الملف',
  'عدّلت', 'عدلت ', 'غيّرت', 'غيرت ', 'حدّثت', 'حدثت ', 'أصلحت', 'صلحت ', 'أضفت', 'اضفت',
  'التعديلات الثلاثة', 'التعديلات المطلوبة', 'التعديل المطلوب', 'بالتوفيق تم', 'بنجاح تم', 'تم بنجاح',
  // ZH
  '已修改', '已编辑', '已更新', '已更改', '已修复', '已创建', '已写入', '已完成修改', '修改完成', '编辑完成', '更新完毕', '已经修改', '已经更新',
]

export const detectUnexecutedClaim = (replyText: string): UnexecutedClaimDiagnosis => {
  const haystack = replyText.toLowerCase()
  const hit = CLAIM_MARKERS.find((marker) => haystack.includes(marker.toLowerCase()))
  if (!hit) {
    return { claimed: false, marker: null, instruction: null }
  }
  return {
    claimed: true,
    marker: hit.slice(0, 60),
    instruction:
      'EXECUTION REALITY CORRECTION (unverified claim — highest priority): you stated that you edited/updated/created files, ' +
      'but the runtime executed ZERO file tools in this turn (0 write attempts, 0 delivered files). Describing an edit is NOT an edit — ' +
      'the runtime verifies writes on disk and an unverified claim is reported as failure. ' +
      'Perform the changes NOW with the real tools: edit_file / apply_patch for existing files (path + exact old_string/new_string or patch), write_file for new files. ' +
      'Then verify (verify_edit / preview_run when applicable) and give a short summary of what ACTUALLY changed. ' +
      'If a tool call fails, report its real error text — never narrate success without a tool result.',
  }
}
