/**
 * Path Verification（v1.17.0 · Anti-Hallucination）：
 * 回答里「声称已操作」的文件路径必须真实存在 —— 用户铁律：绝不发明路径。
 *
 * 判定口径（低误报优先）：
 * - 只核查「带操作动词句子」里的路径（created / edited / fixed / أنشأت / عدّلت …）
 *   —— 模型建议「可以新增 src/foo.ts」是合法的，不算幻觉，不拦；
 * - 存在于工作区清单、或本轮真实交付清单中的路径 = 通过；
 * - 命中的缺失路径如实返回（交由 Verification 阶段注入整改指令）。
 * 纯函数（无 IO、无模块级带 g 标志的正则 —— 全部函数内声明，杜绝 lastIndex 状态）。
 */

export type PathVerification = {
  /** 全部声称的路径都真实存在（或本轮真实交付） */
  ok: boolean
  /** 声称存在但工作区 / 交付清单里都找不到的路径（幻觉候选） */
  missing: string[]
  /** 本次核查的声称路径总数 */
  checked: number
}

/** 工作区路径集合快速判定：完整路径命中、或「目录 + 基名」命中（导入 ZIP 的根目录前缀差异） */
const pathExists = (candidate: string, known: ReadonlySet<string>): boolean => {
  const clean = candidate.replace(/^\.\//, '').replace(/^\/+/, '').replace(/[.,;:)\]]+$/, '').trim()
  if (known.has(clean)) {
    return true
  }
  // 末段匹配（模型常省略 ZIP 导入根目录前缀，如把 archive/src/app.tsx 说成 src/app.tsx）
  const base = clean.split('/').slice(-2).join('/')
  if (known.has(base)) {
    return true
  }
  for (const path of known) {
    if (path.endsWith(`/${clean}`) || clean.endsWith(`/${path}`)) {
      return true
    }
  }
  return false
}

/** 提取并核查「声称已操作」的路径；knownPaths = 工作区真实清单，delivered = 本轮真实交付。
 *  句级口径：句子含操作动词（EN/AR）→ 句内全部路径 token 都是声称
 *  （"updated src/app.tsx and src/components/Header.tsx" 一个动词两个路径全捕）。 */
export const verifyClaimedPaths = (
  text: string,
  knownPaths: string[],
  delivered: string[]
): PathVerification => {
  // 函数内声明（无 g 标志残留状态）；扩展名交替把长名放前（jsonc? 先于 jsx?，
  // 否则 "package.json" 会被截成 "package.js"）
  const claimVerb = /\b(?:created|wrote|updated|modified|edited|deleted|removed|fixed|delivered|saved|rewrote)\b/i
  const claimVerbAr = /(?:أنشأت|انشأت|كتبت|عدّلت|حدّثت|حذفت|أزلت|أصلحت|سلّمت)/
  const pathToken = /(?:\.?\/)?[\w][\w\-.]*\/(?:[\w\-.]+\/)*[\w\-.]+\.(?:tsx?|jsonc?|jsx?|mjs|cjs|py|html?|css|scss|less|md|svg|txt|vue|svelte|go|rs|java|kt|php|rb|toml|ya?ml|sql|sh|env)/g
  const known = new Set(knownPaths)
  const deliveredSet = new Set(delivered)
  const claimed = new Set<string>()
  for (const sentence of text.split(/(?<=[.!?؟\n])/)) {
    if (!claimVerb.test(sentence) && !claimVerbAr.test(sentence)) {
      continue
    }
    for (const match of sentence.matchAll(pathToken)) {
      claimed.add(match[0].trim())
    }
  }
  const missing: string[] = []
  for (const path of claimed) {
    if (!deliveredSet.has(path) && !deliveredSet.has(path.split('/').slice(-1)[0]) && !pathExists(path, known)) {
      missing.push(path)
    }
  }
  return { ok: missing.length === 0, missing, checked: claimed.size }
}
