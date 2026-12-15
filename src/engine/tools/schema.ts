/**
 * Tool input validation. Model-generated arguments are untrusted input: they
 * are parsed, validated against the declared JSON Schema, and rejected when
 * they do not match. A rejected call is never executed.
 */

export type JsonSchema = {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null'
  properties?: Record<string, JsonSchema>
  required?: string[]
  enum?: unknown[]
  items?: JsonSchema
  maxLength?: number
  minLength?: number
  pattern?: string
  additionalProperties?: boolean
  description?: string
}

export type ParsedArguments =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; reason: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Parse the JSON string the model produced. Empty arguments mean `{}`. */
export const parseToolArguments = (raw: string | undefined | null): ParsedArguments => {
  if (raw === undefined || raw === null || raw.trim() === '') {
    return { ok: true, value: {} }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'arguments are not valid JSON' }
  }
  if (!isRecord(parsed)) {
    return { ok: false, reason: 'arguments must be a JSON object' }
  }
  return { ok: true, value: parsed }
}

const typeOf = (value: unknown): string => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

const matchesType = (value: unknown, type: JsonSchema['type']): boolean => {
  if (!type) return true
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  return typeOf(value) === type
}

const validateValue = (value: unknown, schema: JsonSchema, path: string, issues: string[]): void => {
  if (!matchesType(value, schema.type)) {
    issues.push(`${path}: expected ${schema.type}, got ${typeOf(value)}`)
    return
  }
  if (schema.enum && !schema.enum.some((option) => option === value)) {
    issues.push(`${path}: must be one of ${schema.enum.map(String).join(', ')}`)
    return
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      issues.push(`${path}: shorter than minLength ${schema.minLength}`)
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      issues.push(`${path}: longer than maxLength ${schema.maxLength}`)
    }
    if (schema.pattern) {
      try {
        if (!new RegExp(schema.pattern).test(value)) issues.push(`${path}: does not match pattern`)
      } catch {
        issues.push(`${path}: schema pattern is invalid`)
      }
    }
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => validateValue(item, schema.items as JsonSchema, `${path}[${index}]`, issues))
  }
  if (isRecord(value) && schema.properties) {
    for (const key of schema.required ?? []) {
      if (value[key] === undefined || value[key] === null) {
        issues.push(`${path ? `${path}.` : ''}${key}: required field is missing`)
      }
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      if (value[key] !== undefined) {
        validateValue(value[key], child, path ? `${path}.${key}` : key, issues)
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in schema.properties)) issues.push(`${path ? `${path}.` : ''}${key}: unknown field`)
      }
    }
  }
}

/** Validate a parsed object against a schema. Returns every issue found. */
export const validateAgainstSchema = (
  value: Record<string, unknown>,
  schema: Record<string, unknown>,
): string[] => {
  const issues: string[] = []
  validateValue(value, schema as JsonSchema, '', issues)
  return issues
}
