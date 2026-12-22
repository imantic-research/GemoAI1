export {
  STREAM_PROTOCOL_VERSION,
  TERMINAL_EVENTS,
  validateStream,
  validateStreamEvent,
} from './protocol.js'
export type {
  ErrorCode,
  StopReason,
  StreamEvent,
  StreamEventType,
  Usage,
  ValidationResult,
} from './protocol.js'

export { SseDecoder } from './sse.js'
export type { SseFrame } from './sse.js'

export {
  MAX_SEAM_OVERLAP_CHARS,
  MIN_SEAM_OVERLAP_CHARS,
  stripContinuationOverlap,
  createContinuationSeam,
  continuationSeamDisplay,
  isPendingOverlap,
  CONTINUATION_USER_INSTRUCTION,
} from './continuationSeam.js'
export type { SeamStrip, ContinuationSeam } from './continuationSeam.js'

export { EngineError, errorFromStatus, isRetryableCode, normalizeError } from './errors.js'

export { createThinkTagSplitter } from './thinkTagSplitter.js'
export type { SplitChunk, ThinkTagSplitter } from './thinkTagSplitter.js'

export { createOpenAICompatibleAdapter, mapFinishReason, reasoningTextFromDelta } from './provider/openai.js'
export type { OpenAIAdapterOptions } from './provider/openai.js'
export { createResponsesAdapter } from './provider/responses.js'
export type { ResponsesAdapterOptions } from './provider/responses.js'
export { createAnthropicAdapter } from './provider/anthropic.js'
export type { AnthropicAdapterOptions } from './provider/anthropic.js'
export { createGeminiAdapter } from './provider/gemini.js'
export type { GeminiAdapterOptions } from './provider/gemini.js'
export type {
  ChatMessage,
  ChatRole,
  ContentPart,
  FinishReason,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderEvent,
  ProviderRequest,
  ToolSpec,
} from './provider/types.js'

export { parseToolArguments, validateAgainstSchema } from './tools/schema.js'
export type { JsonSchema, ParsedArguments } from './tools/schema.js'
export { ToolRegistry } from './tools/registry.js'
export { executeToolCalls } from './tools/executor.js'
export type { ExecuteOptions } from './tools/executor.js'
export type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolExecution,
  ToolPermission,
  ToolResult,
} from './tools/types.js'
export { toToolSpec } from './tools/types.js'

export {
  estimateTextTokens,
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateToolSpecsTokens,
} from './context/tokenEstimate.js'
export { prepareContext } from './context/budget.js'
export type {
  ContextLimits,
  ContextReport,
  PreparedContext,
  PrepareContextInput,
  TokenEstimator,
} from './context/budget.js'

export { isCompleted, runChat, textOf } from './chatEngine.js'
export type { ChatEngineOptions } from './chatEngine.js'
