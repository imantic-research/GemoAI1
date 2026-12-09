import type { OpenAIToolSpec } from '../api/openai.js'

export type DedupeResult = {
  specs: OpenAIToolSpec[]
  duplicates: string[]
}

export const dedupeToolSpecs = (specs: OpenAIToolSpec[]): DedupeResult => {
  const seen = new Set<string>()
  const kept: OpenAIToolSpec[] = []
  const duplicates: string[] = []
  for (const spec of specs) {
    const name = (spec as { function?: { name?: string } }).function?.name
    if (!name) {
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

export const DISCOVERY_TOOLS: ReadonlySet<string> = new Set([
  'tool_search',
  'tool_describe',
  'tool_list_available',
])

export const isDiscoveryTool = (name: string): boolean => DISCOVERY_TOOLS.has(name)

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
  discoveryCalls: number
  realCalls: number
  discoveryOnly: boolean
  trailingDiscoveryStreak: number
}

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

export const DISCOVERY_STREAK_LIMIT = 3

export type ArtifactIntentSignals = {
  verb: boolean
  noun: boolean
  fileExtension: boolean
  explicitDelivery: boolean
  negated: boolean
  interrogative: boolean
}

export type ArtifactIntentResult = {
  intent: boolean
  confidence: number
  signals: ArtifactIntentSignals
  matched?: string[]
}

const ARTIFACT_VERBS: readonly string[] = [
  'create', 'build', 'make', 'write', 'generate', 'design', 'produce',
  'implement', 'develop', 'save', 'export', 'prepare', 'draft',
  'code', 'ship', 'scaffold', 'set up', 'add',
  'edit', 'modify', 'change', 'update', 'fix', 'refactor', 'improve', 'extend',
  'complete', 'continue', 'patch', 'revise', 'rename', 'replace', 'remove',
  'delete', 'optimize', 'adjust', 'correct', 'enhance', 'amend', 'finish',
  'أنشئ', 'انشئ', 'اصنع', 'صمم', 'اكتب', 'اعمل', 'احفظ', 'بني', 'أنشِي', 'ابنِ', 'ابن', 'طلّع', 'طلع لي', 'جهّز', 'جهز',
  'عدّل', 'عدل ', 'عدّلي', 'غيّر', 'غير ', 'غيّري', 'بدّل', 'بدل ', 'حدّث', 'حدث ', 'أصلح', 'اصلح', 'صلح ',
  'صحّح', 'صحح ', 'كمّل', 'كمل ', 'أكمل', 'اكمل', 'استمر', 'تابع', 'حسّن', 'حسن ', 'وسّع', 'وسع ',
  'أضف', 'اضف', 'ضيف', 'احذف', 'شيل', 'أعد ', 'اعد ', 'خلّص', 'نمّي', 'ظبّط', 'ظبط',
  '创建', '建立', '生成', '制作', '製作', '编写', '編寫', '写一', '做一', '新建', '帮我做', '帮我写', '写个', '做个', '搭一个', '开发', '開發',
  '修改', '编辑', '更改', '更新', '修复', '修补', '继续', '接着做', '接着改', '完善', '优化', '重构', '删除', '移除', '添加', '改进', '补全', '调整', '改正',
]

const ARTIFACT_NOUNS: readonly string[] = [
  'html', 'web page', 'webpage', 'website', 'landing page', 'site', 'page',
  'app', 'application', 'dashboard', 'widget', 'game', 'component',
  'file', 'document', 'report', 'presentation', 'slides', 'slide deck', 'resume', 'cv',
  'spreadsheet', 'csv', 'json file', 'script', 'program', 'project', 'form',
  'tool', 'cli', 'api', 'library', 'package', 'template', 'workflow',
  'code', 'function', 'component', 'style', 'layout', 'theme', 'config',
  'title', 'heading', 'color', 'text', 'label', 'background', 'icon', 'logo',
  'button', 'section', 'navbar', 'footer', 'menu', 'banner', 'hero',
  'scene', '3d', 'animation', 'visualization',
  'مشهد', 'أنيميشن', '场景', '动画',
  'صفحة', 'موقع', 'تطبيق', 'ملف', 'تقرير', 'عرض تقديمي', 'سيرة', 'لعبة', 'نموذج', 'أداة', 'اداة', 'سكربت', 'برنامج', 'مشروع', 'واجهة', 'قالب',
  'كود', 'نسخه', 'نسخة', 'دالة', 'تنسيق', 'سمة', 'ثيم', 'تصميم',
  'عنوان', 'نص', 'لون', 'خلفية', 'زر', 'قسم', 'شعار', 'أيقونة', 'ايقونة', 'تذييل', 'قائمة',
  '网页', '页面', '网站', '应用', '文件', '报告', '简历', '幻灯片', '表格', '游戏', '表单', '工具', '脚本', '程序', '项目', '模板', '组件', '主页', '个人主页', '落地页', '控制台',
  '代码', '样式', '标题', '函数', '配置', '颜色', '文字', '按钮', '背景', '图标', '布局',
]

const FILE_EXTENSION_RE = /\.(?:html?|css|js|jsx|ts|tsx|py|java|go|rs|c|cpp|cs|rb|php|swift|kt|sh|sql|md|json|ya?ml|xml|csv|txt|ipynb|vue|svelte)\b/i

const EXPLICIT_DELIVERY: readonly string[] = [
  'save it as', 'save as', 'as a file', 'as an html', 'in a file', 'into a file', 'write it to', 'write to file',
  'deliver the file', 'create the file', 'in one file', 'single file', 'one html file',
  'في ملف', 'احفظه في', 'اكتبه في ملف', 'أنشئ ملف', 'سلمني ملف',
  '保存为文件', '写入文件', '输出为文件', '存成文件', '保存为', '输出成',
]

const NON_ARTIFACT_LEADS: readonly string[] = [
  'what is', 'what are', 'what does', 'how does', 'how do', 'how to', 'how can i',
  'explain', 'difference between', 'tell me about', 'why is', 'why does', 'who is',
  'when did', 'where is', 'can you explain', 'is there', 'are there',
  'ما هو', 'ما هي', 'ما معنى', 'شرح', 'لماذا', 'كيف يعمل', 'كيف أتعلم', 'اشرح', ' ما الفرق',
  '什么是', '是什么', '解释', '为什么', '怎么用', '如何使用', '介绍一下', '区别',
]

const NEGATION_MARKERS: readonly string[] = [
  "don't", 'do not', "doesn't", 'does not', 'no need', 'without', 'instead of', 'rather than',
  "isn't", 'is not', 'never', 'stop',
  'لا ', 'بدون', 'بدل', 'بدلاً من', 'ليس', 'لا داعي',
  '不要', '不用', '别', '无需', '而不是', '不必',
]

export const ARTIFACT_INTENT_THRESHOLD = 0.5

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
  const lead = haystack.slice(0, 40)
  signals.interrogative = NON_ARTIFACT_LEADS.some((leadSignal) => lead.includes(leadSignal))

  let confidence = 0
  if (signals.fileExtension) confidence += 0.45
  if (signals.explicitDelivery) confidence += 0.45
  if (signals.verb) confidence += 0.2
  if (signals.noun) confidence += 0.2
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

export const classifyArtifactIntent = (question: string): boolean =>
  classifyArtifactIntentDetailed(question).intent

export type CompletionVerdictInput = {
  artifactIntent: boolean
  filesDelivered: number
  fileWriteAttempts: number
  toolSteps: number
  discoveryCalls: number
  realToolCalls: number
  claimedDelivery?: boolean
}

export type CompletionVerdict = {
  outcome:
    | 'complete'
    | 'conversational-ok'
    | 'missing-artifact'
    | 'discovery-only-progress'
  instruction: string | null
}

export const artifactFixInstruction = (filesDelivered: number, attempts: number): string =>
  [
    'EXECUTION INTEGRITY (evidence-based completion): your reply claims/describes the deliverable, but the runtime evidence shows '
      + `${filesDelivered} file(s) delivered and ${attempts} file-write attempt(s) so far.`,
    filesDelivered === 0 && attempts === 0
      ? 'Tool discovery (tool_search / tool_list_available) is reconnaissance, NOT execution — it never satisfies a task that requires a file. Act now: use the real file tools (write_file for the new file; edit_file / apply_patch for existing files) to create the actual artifact this turn.'
      : 'A write was attempted but nothing was successfully delivered. Read the real error from the tool results above, fix the cause, and write the file again with the corrected call.',
    'Do not describe the file instead of creating it. Do not paste its full content as a code block — deliver it with the tool. After the write succeeds and is verified, give a short honest summary.',
  ].join(' ')

export const discoveryProgressInstruction = (): string =>
  [
    'PROGRESS NOTE (discovery is not execution): so far this run has only executed tool-discovery calls (tool_search / tool_describe / tool_list_available) and no real work tools.',
    'Discovery results are already in the conversation — the tools they named are ACTIVE now.',
    'Proceed immediately with the actual work using the real tools (e.g. write_file / edit_file / web_search / python_run as the task requires), or, if the task genuinely needs no further tools, deliver the final answer without re-listing tools.',
  ].join(' ')

export const completionVerdict = (input: CompletionVerdictInput): CompletionVerdict => {
  const { artifactIntent, filesDelivered, fileWriteAttempts, toolSteps, discoveryCalls, realToolCalls, claimedDelivery } = input
  if (!artifactIntent) {
    return { outcome: 'conversational-ok', instruction: null }
  }
  if (filesDelivered === 0 && realToolCalls === 0 && discoveryCalls > 0) {
    return { outcome: 'discovery-only-progress', instruction: discoveryProgressInstruction() }
  }
  if (filesDelivered === 0 && (toolSteps > 0 || claimedDelivery === true)) {
    return { outcome: 'missing-artifact', instruction: artifactFixInstruction(filesDelivered, fileWriteAttempts) }
  }
  return { outcome: 'complete', instruction: null }
}

export const discoveryBudgetRefusal = (tool: string): string =>
  [
    `Not executed: the discovery budget for this run is exhausted (${DISCOVERY_STREAK_LIMIT} discovery-only calls in a row).`,
    `"${tool}" is a reconnaissance tool — running it again cannot advance the task.`,
    'The catalog results above are already active. Use the real work tools now, or deliver the final answer if the work is done.',
  ].join(' ')

export const MAX_CORRECTIVE_ROUNDS = 3

export type CorrectiveRoundInput = {
  roundsUsed: number
  realToolCallsSinceLastRound: number
  filesDeliveredSinceLastRound: number
}

export type CorrectiveRoundDecision = {
  allow: boolean
  reason: 'budget-exhausted' | 'no-progress' | null
}

export const correctiveRoundDecision = (input: CorrectiveRoundInput): CorrectiveRoundDecision => {
  const { roundsUsed, realToolCallsSinceLastRound, filesDeliveredSinceLastRound } = input
  if (roundsUsed >= MAX_CORRECTIVE_ROUNDS) {
    return { allow: false, reason: 'budget-exhausted' }
  }
  if (roundsUsed > 0 && realToolCallsSinceLastRound === 0 && filesDeliveredSinceLastRound === 0) {
    return { allow: false, reason: 'no-progress' }
  }
  return { allow: true, reason: null }
}

export type ToolRefusalDiagnosis = {
  refused: boolean
  reason: 'capability-misunderstanding' | 'permission-stated' | null
  instruction: string | null
}

const REFUSAL_MARKERS: readonly string[] = [
  'i cannot create files', "i can't create files", 'i cannot write files', "i can't write files",
  'cannot create the file', "can't create the file", 'unable to create files', 'unable to write files',
  'no file system access', 'no filesystem access', 'cannot access the file system', 'cannot save files',
  'i am not able to create', 'i am unable to create', "i'm not able to write",
  'لا أستطيع إنشاء', 'لا يمكنني إنشاء', 'لا أقدر على إنشاء', 'لا أستطيع كتابة الملفات', 'لا يمكنني حفظ الملفات',
  '我无法创建文件', '我不能创建文件', '无法写入文件', '不能保存文件', '无法直接创建',
]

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

export type UnexecutedClaimDiagnosis = {
  claimed: boolean
  marker: string | null
  instruction: string | null
}

const CLAIM_MARKERS: readonly string[] = [
  'i have edited', 'i edited', 'i updated', 'i changed the', 'i modified', 'i fixed the',
  'i have updated', 'i have changed', 'i have fixed', 'i created the file', 'i created both',
  'edits applied', 'edit applied', 'changes applied', 'change applied', 'patch applied',
  'successfully edited', 'successfully updated', 'successfully changed', 'successfully fixed',
  'successfully created', 'has been updated', 'has been edited', 'has been changed',
  'has been fixed', 'has been created', 'file now contains', 'the file now', 'now shows',
  'title is now', 'done — i', 'done: i', 'applied the edit', 'applied the change', 'applied the patch',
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
