import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import type { DeliveryFile } from '../chat/fileDelivery.js'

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
  method: CheckMethod
}

export type SelfCheckResult = {
  ok: boolean
  checks: FileCheck[]
  at: number
  allRigorous: boolean
}

const extOf = (name: string) => name.split('.').pop()?.toLowerCase() ?? ''

const checkMarkup = (code: string, label: string): { ok: boolean; note?: string } => {
  const doc = new DOMParser().parseFromString(code, label === 'svg' ? 'image/svg+xml' : 'text/html')
  const errors = doc.getElementsByTagName('parsererror')
  if (errors.length > 0) {
    return { ok: false, note: 'parse error' }
  }
  if (label === 'html') {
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
      return { ok: true, note: 'fragment' }
    }
    return { ok: true }
  }
  return { ok: true }
}

const jsxParser = Parser.extend(jsx())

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

export const runSelfCheck = (files: DeliveryFile[]): SelfCheckResult => {
  const checks = files.map(checkFile)
  return {
    ok: checks.every((check) => check.ok),
    checks,
    at: Date.now(),
    allRigorous: checks.every((check) => check.ok && RIGOROUS_METHODS.has(check.method)),
  }
}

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
        return null
      }
    })()
  }
  return esbuildLoading
}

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
