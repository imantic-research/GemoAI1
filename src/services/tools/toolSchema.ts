import { TOOL_SPECS } from './tools.js'
import { getPluginToolSpec } from './pluginTools.js'
import { getToolDefinition } from './toolRegistry.js'
import { resolveToolName } from './toolAliases.js'
import { repairModelJson } from './jsonRepair.js'
import type { OpenAIToolSpec } from '../api/openai.js'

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

const specSchema = (tool: string): JsonSchema | null => {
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
  const dynamic = getToolDefinition(canonical)
  return dynamic ? (dynamic.inputSchema as JsonSchema) : null
}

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
