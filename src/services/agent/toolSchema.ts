import { TOOL_SPECS } from './tools.js'
import { getPluginToolSpec } from './pluginTools.js'
import { getToolDefinition } from './toolRegistry.js'
import { resolveToolName } from './toolAliases.js'
import { repairModelJson } from './jsonRepair.js'
import type { OpenAIToolSpec } from '../api/openai.js'

/**
 * Tool Schema Validation（v9.6 工具入参校验）：
 * 模型给的 arguments 在执行前按工具的 JSON Schema 做真实校验 ——
 * 缺必填字段 / 类型不符 / 未知字段，直接以结构化错误回传模型自我纠正，
 * 绝不带病执行（防「空参调用」与「字段名幻觉」）。
 *
 * 校验器为 JSON Schema 的实用子集（type/required/enum/maxLength/pattern/
 * items/properties），与 TOOL_SPECS 声明保持同源，零额外依赖。
 */

type JsonSchema = {
  type?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  enum?: unknown[]
  items?: JsonSchema
  maxLength?: number
  pattern?: string
  description?: string
}

const typeOf = (value: unknown): string => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

const TYPE_NAMES: Record<string, string> = {
  string: 'string',
  number: 'number',
  integer: 'number',
  boolean: 'boolean',
  object: 'object',
  array: 'array',
}

const matchesType = (value: unknown, schemaType?: string): boolean => {
  if (!schemaType) return true
  const actual = typeOf(value)
  if (schemaType === 'integer') {
    return actual === 'number' && Number.isInteger(value)
  }
  return TYPE_NAMES[schemaType] === actual
}

/** 校验单个值（递归）；问题以「路径: 原因」返回 */
const validateValue = (value: unknown, schema: JsonSchema, path: string, issues: string[]): void => {
  if (schema.type && !matchesType(value, schema.type)) {
    issues.push(`${path}: expected ${schema.type}, got ${typeOf(value)}`)
    return
  }
  if (schema.enum && !schema.enum.some((option) => option === value)) {
    issues.push(`${path}: value must be one of ${schema.enum.map(String).join(', ')}`)
    return
  }
  if (typeof value === 'string') {
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      issues.push(`${path}: longer than maxLength ${schema.maxLength}`)
    }
    if (schema.pattern) {
      try {
        if (!new RegExp(schema.pattern).test(value)) {
          issues.push(`${path}: does not match required pattern`)
        }
      } catch {
        /* 无效 pattern 跳过（工具声明的责任，不是调用方的错） */
      }
    }
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => validateValue(item, schema.items as JsonSchema, `${path}[${index}]`, issues))
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    validateObject(value as Record<string, unknown>, schema, path, issues)
  }
}

const validateObject = (
  input: Record<string, unknown>,
  schema: JsonSchema,
  path: string,
  issues: string[]
): void => {
  for (const key of schema.required ?? []) {
    // v1.1.0 根因修复：空字符串不再是「缺失」—— edit_file / apply_patch 的
    // 契约明确允许 new_text: ""（删除片段），旧校验把合法删除调用一律拒绝
    // （"required field is missing"），文档承诺的删除能力从未可用过。
    // 缺失只认 undefined / null。
    if (input[key] === undefined || input[key] === null) {
      issues.push(`${path ? `${path}.` : ''}${key}: required field is missing`)
    }
  }
  for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
    const value = input[key]
    if (value === undefined) {
      continue
    }
    validateValue(value, childSchema, path ? `${path}.${key}` : key, issues)
  }
}

export type SchemaValidation = {
  ok: boolean
  issues: string[]
  /** 归一化后的输入（未知字段不剔除 —— 模型可能带额外上下文，执行器自行忽略） */
  input: Record<string, unknown>
}

/** 解析模型 arguments（JSON 解析失败也算校验问题，绝不抛异常） */
export const parseToolArguments = (raw: string | undefined): Record<string, unknown> => {
  if (!raw || !raw.trim()) {
    return {}
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { _value: parsed }
  } catch {
    // v1.24.3（json repair root fix）：لقطة الإنتاج — write_file بـHTML يحتوي
    // اقتباسات داخلية غير مرقأة (lang="en") ففشل التحليل وتحول إلى حلقة رفض/صدى
    // كاملة بلا أي عمل. الإصلاح المتسامح ينفّذ الاستدعاء المقصود من المحاولة
    // الأولى بدل تغذية النموذج برسالة خطأ يعيد صداه معطوبًا.
    const repaired = repairModelJson(raw)
    if (repaired !== undefined && typeof repaired === 'object' && !Array.isArray(repaired)) {
      return repaired as Record<string, unknown>
    }
    return { _invalidJson: raw.slice(0, 200) }
  }
}

const specSchema = (tool: string): JsonSchema | null => {
  // v1.24.3（tool unification）：حل المرادف الكنوني قبل البحث — الاسم المخترع
  // الشائع (list_directory…) يجد مخطط الأداة الحقيقية بدل رفض «unknown tool»
  const canonical = resolveToolName(tool)
  let spec: OpenAIToolSpec | undefined
  if (canonical in TOOL_SPECS) {
    spec = TOOL_SPECS[canonical as keyof typeof TOOL_SPECS].spec
  } else {
    spec = getPluginToolSpec(canonical)
  }
  const parameters = (spec as { function?: { parameters?: JsonSchema } } | undefined)?.function?.parameters
  if (parameters) {
    return parameters
  }
  // v1.18.2（Phase 3）：动态（MCP）工具 —— 入参校验与其注册 schema 同源
  //（注册表声明即 schema；未知动态工具已在引擎层被 isKnownTool 拦截，这里只补漏）
  const dynamic = getToolDefinition(canonical)
  return dynamic ? (dynamic.inputSchema as JsonSchema) : null
}

/** 按工具声明校验入参；未知工具返回「unknown tool」问题 */
export const validateToolInput = (
  tool: string,
  rawArgs: string | undefined
): SchemaValidation => {
  const input = parseToolArguments(rawArgs)
  const issues: string[] = []
  if ('_invalidJson' in input) {
    issues.push('arguments: not valid JSON — resend as a proper JSON object')
    return { ok: false, issues, input: {} }
  }
  const schema = specSchema(tool)
  if (!schema) {
    issues.push(`unknown tool "${tool}" — use only the declared tools`)
    return { ok: false, issues, input: {} }
  }
  validateObject(input, schema, '', issues)
  return { ok: issues.length === 0, issues, input }
}
