/**
 * Gemo Tools v2 — التحقق من مخططات المعاملات.
 *
 * نفس عتبة الصلابة الموثقة في وثائق MiniMax: معاملات الأداة تصل كنص JSON
 * (function.arguments) ويجب تحليلها والتحقق منها قبل التنفيذ — لا تُنفَّذ
 * أداة بمعاملات لا تطابق المخطط المُعلن.
 */

import { repairModelJson } from '../jsonRepair.js'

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
        /* نمط غير صالح — يُتجاهل */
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
  input: Record<string, unknown>
}

/**
 * تحليل معاملات الأداة القادمة من النموذج (نص JSON) مع إصلاح خفيف
 * للأخطاء الشائعة في اقتباس الأسطر (سلوك مستوحى من دليل MiniMax
 * لتحليل arguments: يجب أن تكون JSON صالحًا).
 */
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
    const repaired = repairModelJson(raw)
    if (repaired !== undefined && typeof repaired === 'object' && !Array.isArray(repaired)) {
      return repaired as Record<string, unknown>
    }
    return { _invalidJson: raw.slice(0, 200) }
  }
}

export const validateAgainstSchema = (
  input: Record<string, unknown>,
  schema: Record<string, unknown>
): string[] => {
  const issues: string[] = []
  if ('_invalidJson' in input) {
    return ['arguments: not valid JSON — resend as a proper JSON object']
  }
  validateObject(input, schema as JsonSchema, '', issues)
  return issues
}
