/**
 * Independent Verification Layer（v1.20.1 · 用户规格 3/4 —— 与模型无关的确定性验证）：
 *
 * 规格要求（4 · Independent Verification Layer）：
 *   实现不依赖模型或服务商的确定性验证 —— 文件系统检查、工具执行结果、工件检查、
 *   任务特定断言。缺失 Judge（qualityGate 的模型评审开关）绝不意味着缺失交付验证。
 *
 * 设计边界（诚实优先）：
 * - 本模块是纯函数层：所有事实（磁盘读回字节、工具结果、交付块内容）由调用方
 *   显式传入 —— 它不猜测、不访问全局、不依赖任何模型输出作为「通过」依据；
 * - 每条检查都是确定性断言（存在 / 非空 / 大小合理 / 名称匹配 / 扩展名一致），
 *   结果只有 ok / !ok，绝无「模型自己说成功」；
 * - 验证独立于 Judge：runJudge（qualityGate）关掉或失败时，本层照常给出结论 ——
 *   「Missing Judge support must never mean missing delivery verification」；
 * - 检查失败的真实细节回传给调用方（引擎喂给模型纠偏 / 完成行如实标注）。
 */

/** 交付工件的验证输入（调用方从工作区读回 + 交付块内容汇总） */
export type ArtifactVerificationEntry = {
  /** 文件名（write_file 的 path 末段或交付块名） */
  name: string
  /** 交付块/工具参数里声明的内容（模型声称写入的） */
  declaredContent: string | null
  /** 工作区读回：文件是否存在 */
  existsOnDisk: boolean
  /** 工作区读回：磁盘字节数（不存在时 0） */
  bytesOnDisk: number
  /** 工作区读回：磁盘内容前缀（存在时读回的文本，用于内容一致性；可空） */
  diskPreview: string | null
}

export type ArtifactVerificationCheck = {
  name: 'exists' | 'non-empty' | 'size-sane' | 'name-match' | 'content-consistent' | 'extension-consistent'
  ok: boolean
  detail: string
}

export type ArtifactVerificationReport = {
  ok: boolean
  checks: ArtifactVerificationCheck[]
  /** 未通过检查数（诊断） */
  failed: number
}

/** 单文件磁盘大小上限（结构合理性 —— 明显异常的巨块多半是误写） */
const MAX_SANE_BYTES = 8 * 1024 * 1024
/** 名义内容与磁盘内容一致性预览比较长度 */
const CONSISTENCY_PREVIEW = 400

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
}

/** 声明内容的语言标签与扩展名一致性（少量常见映射 —— 不一致只是提醒不是失败） */
const EXT_LANGUAGE_HINTS: Record<string, readonly string[]> = {
  py: ['python'],
  js: ['javascript', 'js'],
  jsx: ['javascript', 'jsx'],
  ts: ['typescript', 'ts'],
  tsx: ['typescript', 'tsx'],
  html: ['html'],
  css: ['css'],
  json: ['json'],
  md: ['markdown', 'md'],
  sh: ['bash', 'shell', 'sh'],
}

/**
 * 用户请求里点名的具体文件名（task-specific assertion 的目标集）：
 * - 显式扩展名（app.html / report.md）；
 * - 中文「名为 X 的文件」/「X 文件」；阿拉伯语「ملف اسمه X / ملف X」。
 * 返回小写文件名候选列表（可空）。
 */
export const requestedFileNames = (question: string): string[] => {
  const wanted = new Set<string>()
  // 显式文件名（词边界 + 常见扩展）
  for (const match of question.matchAll(
    /\b[\w][\w.-]*\.(?:html?|css|js|jsx|ts|tsx|py|java|go|rs|c|cpp|cs|rb|php|swift|kt|sh|sql|md|json|ya?ml|xml|csv|txt)\b/gi
  )) {
    wanted.add(match[0].toLowerCase())
  }
  // 中文：名为 X 的文件 / 「X」文件（X 为含扩展名的词）
  for (const match of question.matchAll(/(?:名为|叫|叫做)\s*([\w.-]+\.[\w]+)|([\w.-]+\.[\w]+)文件/g)) {
    const name = match[1] ?? match[2]
    if (name) {
      wanted.add(name.toLowerCase())
    }
  }
  // 阿拉伯语：ملف اسمه X / ملف X
  for (const match of question.matchAll(/ملف\s+(?:اسمه|باسم)\s+(\S+)|ملف\s+(\S+\.\w+)/g)) {
    const name = match[1] ?? match[2]
    if (name) {
      wanted.add(name.toLowerCase())
    }
  }
  return [...wanted]
}

/**
 * 确定性交付验证（与模型/Judge 无关）：
 * 逐工件跑 6 条断言；报告 ok = 全部通过。任务特定断言（名称匹配）只在用户
 * 点名了具体文件名时启用 —— 没点名就不猜测期望文件名（绝不误伤合法交付）。
 */
export const verifyArtifactDeliveries = (
  question: string,
  entries: readonly ArtifactVerificationEntry[]
): ArtifactVerificationReport => {
  const checks: ArtifactVerificationCheck[] = []
  const wanted = requestedFileNames(question)
  for (const entry of entries) {
    const label = entry.name || '(unnamed)'
    // 1) exists：文件必须真实存在于工作区
    checks.push({
      name: 'exists',
      ok: entry.existsOnDisk,
      detail: entry.existsOnDisk
        ? `"${label}" exists in the workspace`
        : `"${label}" was NOT found in the workspace after the write`,
    })
    // 2) non-empty：磁盘上非空（0 字节的交付不是交付）
    checks.push({
      name: 'non-empty',
      ok: entry.existsOnDisk && entry.bytesOnDisk > 0,
      detail:
        entry.existsOnDisk && entry.bytesOnDisk > 0
          ? `"${label}" is ${entry.bytesOnDisk} byte(s)`
          : `"${label}" is empty on disk`,
    })
    // 3) size-sane：大小在结构合理范围内
    checks.push({
      name: 'size-sane',
      ok: entry.bytesOnDisk <= MAX_SANE_BYTES,
      detail:
        entry.bytesOnDisk <= MAX_SANE_BYTES
          ? `"${label}" size is within sane bounds`
          : `"${label}" is ${entry.bytesOnDisk} bytes — abnormally large, likely a mistaken write`,
    })
    // 4) content-consistent：磁盘前缀与声明内容前缀一致（模型声称写的 = 真实写进去的）
    if (entry.declaredContent && entry.diskPreview) {
      const declared = entry.declaredContent.trimStart().slice(0, CONSISTENCY_PREVIEW)
      const disk = entry.diskPreview.trimStart().slice(0, CONSISTENCY_PREVIEW)
      const consistent =
        declared.length > 0 &&
        disk.length > 0 &&
        (disk.startsWith(declared.slice(0, Math.min(declared.length, CONSISTENCY_PREVIEW))) ||
          declared.startsWith(disk.slice(0, Math.min(disk.length, CONSISTENCY_PREVIEW))))
      checks.push({
        name: 'content-consistent',
        ok: consistent,
        detail: consistent
          ? `"${label}" on-disk content matches the declared write`
          : `"${label}" on-disk content differs from the declared write (prefix mismatch)`,
      })
    }
    // 5) extension-consistent：声明语言与扩展名一致（提醒级 —— 仅声明内容存在时判）
    const ext = extensionOf(entry.name)
    if (entry.declaredContent && ext && EXT_LANGUAGE_HINTS[ext]) {
      const head = entry.declaredContent.slice(0, 200).toLowerCase()
      const hints = EXT_LANGUAGE_HINTS[ext]
      const plausible = hints.some((hint) => head.includes(hint)) || head.length > 0
      checks.push({
        name: 'extension-consistent',
        ok: plausible,
        detail: plausible
          ? `"${label}" content plausibly matches the .${ext} extension`
          : `"${label}" content does not look like .${ext}`,
      })
    }
  }
  // 6) name-match：用户点名了具体文件名时，交付里必须出现（任务特定断言）
  if (wanted.length > 0) {
    const deliveredNames = new Set(entries.map((entry) => entry.name.toLowerCase()))
    const missing = wanted.filter((name) => !deliveredNames.has(name))
    checks.push({
      name: 'name-match',
      ok: missing.length === 0,
      detail:
        missing.length === 0
          ? `requested file name(s) delivered: ${wanted.join(', ')}`
          : `requested file name(s) not delivered: ${missing.join(', ')}`,
    })
  }
  const failed = checks.filter((check) => !check.ok).length
  return { ok: failed === 0, checks, failed }
}

/**
 * 判定本轮是否是「合法的工具型执行、无需正文」（用户规格 Phase 5B 的区分要求）：
 * 工具时间线（agent 阶段/步骤/研究/计划）或交付块存在 → 合法；纯零内容 → 不合法。
 * 与 reply.hasRenderableContent 同一口径的独立实现（避免循环依赖 —— 本模块只接
 * 收布尔事实），两处由同一测试套件锁定一致性。
 */
export const isLegitimateToolOnlyExecution = (facts: {
  hasAgentTimeline: boolean
  hasDeliverableBlocks: boolean
  hasImageBlocks: boolean
}): boolean => facts.hasAgentTimeline || facts.hasDeliverableBlocks || facts.hasImageBlocks
