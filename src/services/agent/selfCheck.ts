import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import type { DeliveryFile } from '../chat/fileDelivery.js'

/**
 * Agent Self-Check（v9.6 升级：真实验证 + 诚实标注）：
 * 每个交付文件按类型用「合适的真工具」校验，并标注实际使用的检查方法 ——
 * - HTML / SVG：DOMParser 解析（无 parsererror）
 * - JSON：JSON.parse
 * - JS / MJS / CJS：acorn 完整 AST 语法解析（含 import/export —— v9.5 对模块
 *   文件直接放行的漏洞已修复）
 * - JSX：acorn-jsx（真实 JSX 语法树）
 * - TS / TSX：结构配平（同步快检）+ 异步 esbuild-wasm 真编译（可用时自动升级，
 *   见 deepCheckTs；离线时保持结构级并如实标注 —— 绝不冒充编译器验证）
 * - CSS：括号配平 + 未闭合字符串
 * - Markdown / 其他：非空
 * 徽章文案由 UI 按 method 汇总：全部真校验 = Verified；含结构级 = 如实降级。
 */

export type CheckMethod =
  | 'dom parse'
  | 'json parse'
  | 'ast (acorn)'
  | 'ast (jsx)'
  | 'esbuild compile'
  | 'structure check'
  | 'non-empty'

export type FileCheck = {
  name: string
  ok: boolean
  note?: string
  /** 实际使用的检查方法（诚实呈现 —— Verified 徽章据此汇总） */
  method: CheckMethod
}

export type SelfCheckResult = {
  ok: boolean
  checks: FileCheck[]
  /** 校验完成的时间戳 */
  at: number
  /** 是否所有文件都通过了「真校验」（AST/解析/编译 —— 结构配平不算） */
  allRigorous: boolean
}

const extOf = (name: string) => name.split('.').pop()?.toLowerCase() ?? ''

/** HTML / SVG：DOMParser 解析并统计 parsererror
 *  v1.1.0 诚实性修复：text/html 模式下的 DOMParser 从不产生 parsererror（容错解析），
 *  旧实现对任意损坏的 HTML 都返回 ok —— 却被计入 RIGOROUS_METHODS 驱动「Verified」徽章。
 *  现在对 html 加一条真实检查（标签配平），不达标就判 structure 级不通过；
 *  svg（XML 模式）本就有 parsererror 真信号，维持原判。 */
const checkMarkup = (code: string, label: string): { ok: boolean; note?: string } => {
  const doc = new DOMParser().parseFromString(code, label === 'svg' ? 'image/svg+xml' : 'text/html')
  const errors = doc.getElementsByTagName('parsererror')
  if (errors.length > 0) {
    return { ok: false, note: 'parse error' }
  }
  if (label === 'html') {
    // 标签配平（void 元素与自闭合不算）：粗粒度但真实 —— 常见的「忘闭合 div」能拦住
    const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
    const stack: string[] = []
    const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g
    let broken = false
    let match: RegExpExecArray | null
    while ((match = tagRe.exec(code)) !== null) {
      const isClose = match[0][1] === '/'
      const tag = match[1]!.toLowerCase()
      const selfClose = match[0].endsWith('/')
      if (voidTags.has(tag) || selfClose) {
        continue
      }
      if (isClose) {
        const openIndex = stack.lastIndexOf(tag)
        if (openIndex === -1) {
          broken = true
          break
        }
        stack.splice(openIndex)
      } else {
        stack.push(tag)
      }
    }
    if (broken || stack.length > 0) {
      return { ok: false, note: 'unbalanced tags' }
    }
    if (!/<html[\s>]|<!doctype/i.test(code)) {
      // 片段也放行（预览器会自动包裹），只标记 note
      return { ok: true, note: 'fragment' }
    }
    return { ok: true }
  }
  return { ok: true }
}

const jsxParser = Parser.extend(jsx())

/** JS / JSX：真实 AST 解析（模块语法原生支持 —— 不再对 import/export 放行） */
const checkJsAst = (code: string, isJsx: boolean): { ok: boolean; note?: string } => {
  try {
    if (isJsx) {
      jsxParser.parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
    } else {
      Parser.parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
    }
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, note: message.slice(0, 120) }
  }
}

/** CSS / TS 兜底：括号配平 + 未闭合字符串粗检 */
const checkStructure = (code: string): { ok: boolean; note?: string } => {
  let depth = 0
  let quote = ''
  for (const char of code) {
    if (quote) {
      if (char === quote) {
        quote = ''
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth < 0) {
        return { ok: false, note: 'unbalanced braces' }
      }
    }
  }
  return depth === 0 && quote === '' ? { ok: true } : { ok: false, note: 'unbalanced structure' }
}

const RIGOROUS_METHODS: ReadonlySet<CheckMethod> = new Set([
  'dom parse',
  'json parse',
  'ast (acorn)',
  'ast (jsx)',
  'esbuild compile',
])

/** 同步快检：本地零依赖的真实校验（TS/TSX 先结构级，deepCheckTs 异步升级） */
export const checkFile = (file: DeliveryFile): FileCheck => {
  const ext = extOf(file.name)
  switch (ext) {
    case 'html':
    case 'htm': {
      const result = checkMarkup(file.code, 'html')
      return { ...result, name: file.name, method: 'dom parse' }
    }
    case 'svg': {
      const result = checkMarkup(file.code, 'svg')
      return { ...result, name: file.name, method: 'dom parse' }
    }
    case 'json': {
      try {
        JSON.parse(file.code)
        return { name: file.name, ok: true, method: 'json parse' }
      } catch (error) {
        return {
          name: file.name,
          ok: false,
          note: (error instanceof Error ? error.message : 'invalid JSON').slice(0, 120),
          method: 'json parse',
        }
      }
    }
    case 'js':
    case 'mjs':
    case 'cjs': {
      const result = checkJsAst(file.code, false)
      return { ...result, name: file.name, method: 'ast (acorn)' }
    }
    case 'jsx': {
      const result = checkJsAst(file.code, true)
      return { ...result, name: file.name, method: 'ast (jsx)' }
    }
    case 'ts':
    case 'tsx': {
      // 同步：结构级快检（诚实标注）；esbuild 深检见 deepCheckTs
      const result = checkStructure(file.code)
      return { ...result, name: file.name, method: 'structure check', note: result.ok ? 'structure ok · compiler check pending' : result.note }
    }
    case 'css':
    case 'scss':
    case 'less': {
      const result = checkStructure(file.code)
      return { ...result, name: file.name, method: 'structure check' }
    }
    case 'md':
      return { name: file.name, ok: file.code.trim().length > 0, method: 'non-empty' }
    default:
      return { name: file.name, ok: file.code.trim().length > 0, method: 'non-empty' }
  }
}

/** 批量自检：全部通过才 ok === true；allRigorous 标明是否全是真校验 */
export const runSelfCheck = (files: DeliveryFile[]): SelfCheckResult => {
  const checks = files.map(checkFile)
  return {
    ok: checks.every((check) => check.ok),
    checks,
    at: Date.now(),
    allRigorous: checks.every((check) => check.ok && RIGOROUS_METHODS.has(check.method)),
  }
}

// ---------- TS / TSX 深检：esbuild-wasm 真编译（懒加载，离线自动降级） ----------

const ESBUILD_VERSION = '0.25.0'
const ESBUILD_ESM = `https://cdn.jsdelivr.net/npm/esbuild-wasm@${ESBUILD_VERSION}/esm/browser.min.js`
const ESBUILD_WASM = `https://cdn.jsdelivr.net/npm/esbuild-wasm@${ESBUILD_VERSION}/esbuild.wasm`

type EsbuildModule = {
  initialize: (options: { wasmURL: string }) => Promise<void>
  transform: (code: string, options: { loader: string }) => Promise<{ code: string }>
}

let esbuildLoading: Promise<EsbuildModule | null> | null = null

const loadEsbuild = (): Promise<EsbuildModule | null> => {
  if (!esbuildLoading) {
    esbuildLoading = (async () => {
      try {
        const module = (await import(/* @vite-ignore */ ESBUILD_ESM)) as unknown as EsbuildModule
        await module.initialize({ wasmURL: ESBUILD_WASM })
        return module
      } catch {
        return null // 离线 / CDN 不可达：结构级结果保持有效（已如实标注）
      }
    })()
  }
  return esbuildLoading
}

/**
 * TS / TSX 深检：esbuild transform（loader: ts / tsx）—— 真编译器语法验证。
 * 返回升级后的检查列表（仅替换 TS/TSX 条目；失败与离线保持原结构级结果）。
 */
export const deepCheckTs = async (files: DeliveryFile[], previous: FileCheck[]): Promise<FileCheck[]> => {
  const tsFiles = files.filter((file) => {
    const ext = extOf(file.name)
    return ext === 'ts' || ext === 'tsx'
  })
  if (tsFiles.length === 0) {
    return previous
  }
  const esbuild = await loadEsbuild()
  if (!esbuild) {
    return previous
  }
  const upgraded = [...previous]
  for (const file of tsFiles) {
    const index = upgraded.findIndex((check) => check.name === file.name)
    if (index < 0) {
      continue
    }
    try {
      await esbuild.transform(file.code, { loader: extOf(file.name) === 'tsx' ? 'tsx' : 'ts' })
      upgraded[index] = { name: file.name, ok: true, method: 'esbuild compile' }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      upgraded[index] = {
        name: file.name,
        ok: false,
        note: message.split('\n').find((line) => line.includes('error'))?.slice(0, 140) ?? message.slice(0, 140),
        method: 'esbuild compile',
      }
    }
  }
  return upgraded
}
