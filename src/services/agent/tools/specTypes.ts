/**
 * Shape of one declared built-in tool (moved out of tools.ts so the per-domain
 * spec modules can type themselves without importing tools.ts back).
 */
import type { BuiltinToolName } from '../types.js'
import type { OpenAIToolSpec } from '../../api/openai.js'

export type ToolSpec = {
  name: BuiltinToolName
  spec: OpenAIToolSpec
  /** Plugin toggle this tool depends on (v1.1.0: real — a disabled plugin no
   *  longer declares the tool, it used to declare it and then fail at runtime). */
  pluginGate?: string
}
