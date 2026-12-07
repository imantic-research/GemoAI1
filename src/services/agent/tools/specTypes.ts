import type { BuiltinToolName } from '../types.js'
import type { OpenAIToolSpec } from '../../api/openai.js'

export type ToolSpec = {
  name: BuiltinToolName
  spec: OpenAIToolSpec
  pluginGate?: string
}
