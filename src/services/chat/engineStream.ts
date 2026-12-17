import { ApiError } from '../api/client.js'
import type { OpenAIChatMessage, OpenAIChatRequest, OpenAIToolSpec } from '../api/openai.js'
import type { MessageStreamEvent } from '../api/types.js'
import { currentToken } from '../auth/store.js'
import {
  createAnthropicAdapter,
  createOpenAICompatibleAdapter,
  createResponsesAdapter,
  runChat,
  ToolRegistry,
  type ChatMessage,
  type ProviderAdapter,
  type ToolDefinition,
  type ToolSpec,
} from '../../engine/index.js'
import { resolveProviderProtocol } from '../providers/core/protocol.js'
import { GEMO_CLOUD_BASE_URL } from '../providers/core/registry.js'
import type { ReasoningPlan } from '../reasoning/types.js'
import { buildToolDeclarations, getTool } from '../tools/core/registry.js'
import { fenceMsFor } from '../tools/core/executor.js'
import { mayRequestApproval } from '../tools/approval.js'
import { executeToolCall } from './store/stream/tools.js'
import type { TurnState } from './store/stream/context.js'
import { createEngineEventMapper, EngineStreamFailure } from './engineEventMap.js'

/**
 * The one bridge between the chat store and the new engine.
 *
 * It converts the prepared OpenAI request into engine messages, runs the
 * engine turn (model rounds + tool rounds), and maps `gemo.stream/1` events
 * back to the reply event model the UI already renders.
 *
 * Tool cards, file delivery and tool trail stay in the existing tool runtime:
 * the engine calls it through the registry, one call at a time.
 */

const toEngineMessage = (message: OpenAIChatMessage): ChatMessage => ({
  role: message.role,
  content: message.content,
  ...(message.tool_calls
    ? {
        toolCalls: message.tool_calls.map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        })),
      }
    : {}),
  ...(message.tool_call_id ? { toolCallId: message.tool_call_id } : {}),
})

const toEngineTool = (tool: OpenAIToolSpec): ToolSpec => ({
  name: tool.function.name,
  description: tool.function.description,
  parameters: tool.function.parameters,
})

const toApiError = (failure: EngineStreamFailure): ApiError => {
  const kind =
    failure.code === 'timeout'
      ? 'timeout'
      : failure.code === 'provider_unavailable'
        ? 'network'
        : failure.code === 'protocol'
          ? 'protocol'
          : failure.code === 'cancelled'
            ? 'interrupted'
            : failure.code === 'rate_limit'
              ? 'http'
              : failure.code === 'auth'
                ? 'http'
                : 'stream'
  const status =
    failure.code === 'auth'
      ? 401
      : failure.code === 'rate_limit'
        ? 429
        : failure.code === 'context_overflow'
          ? 413
          : failure.code === 'provider_unavailable'
            ? 502
            : undefined
  return new ApiError(kind, failure.message, status, undefined, failure.code)
}

/** How long a user may keep the approval dialog open before the turn times out. */
const APPROVAL_WAIT_BUDGET_MS = 5 * 60_000

/** Build the engine registry on top of the existing tool runtime. */
const buildRegistry = (ctx: TurnState): ToolRegistry => {
  const registry = new ToolRegistry()
  for (const spec of buildToolDeclarations(ctx.toolAvailability)) {
    const name = spec.function.name
    const catalogTool = getTool(name)
    const tool: ToolDefinition = {
      id: `gemo:${name}`,
      name,
      description: spec.function.description,
      inputSchema: spec.function.parameters,
      permissions: [],
      // Same fence as the unified tool cycle (catalog timeout × 1.5): the
      // engine timeout is only the outer safety net, never a second policy.
      // Waiting for the human approval dialog is NOT tool execution time, so
      // tools that can ask for approval get an extra human wait budget here;
      // the inner unified cycle still fences real execution after Allow.
      timeoutMs: catalogTool
        ? fenceMsFor(catalogTool) + (mayRequestApproval(catalogTool) ? APPROVAL_WAIT_BUDGET_MS : 0)
        : 60_000,
      // The engine runs a batch in parallel only when every tool in it is
      // parallel-safe. External writes stay sequential.
      parallelSafe: catalogTool?.parallelSafe === true,
      execute: async (input, context) => {
        await executeToolCall(
          ctx,
          {
            id: context.callId,
            name,
            arguments: JSON.stringify(input),
          },
          { prevalidated: true }
        )
        const paired = [...ctx.toolTrail]
          .reverse()
          .find((message) => message.role === 'tool' && message.tool_call_id === context.callId)
        if (!paired || typeof paired.content !== 'string') {
          return 'ERROR: the tool produced no result. Treat it as failed and continue.'
        }
        return paired.content
      },
    }
    registry.register(tool)
  }
  return registry
}

const extraBodyOf = (request: OpenAIChatRequest): Record<string, unknown> => {
  const body: Record<string, unknown> = { ...request }
  delete body.model
  delete body.messages
  delete body.tools
  delete body.tool_choice
  delete body.max_tokens
  delete body.max_completion_tokens
  delete body.max_output_tokens
  delete body.temperature
  return body
}

const OUTPUT_CAP_FIELDS = ['max_tokens', 'max_completion_tokens', 'max_output_tokens'] as const

const outputCapOf = (request: OpenAIChatRequest): { value: number; field: string } | undefined => {
  for (const field of OUTPUT_CAP_FIELDS) {
    const value = request[field]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return { value, field }
    }
  }
  return undefined
}

export type EngineStreamOptions = {
  model: string
  /** The Reasoning Controller plan for this exact provider+model. */
  reasoning?: ReasoningPlan
}

/**
 * v2.10 — the BYOK Responses relay path on the same origin. GPT-6 Codex
 * gateways (jarvisai.to) serve no CORS headers, so the browser cannot call
 * them directly; the Worker relay pipes the user's own key and the SSE
 * stream back verbatim (allowlisted hosts only).
 */
const RESPONSES_RELAY_PATH = '/v1/responses-relay'

export async function* engineStream(
  ctx: TurnState,
  request: OpenAIChatRequest,
  options: EngineStreamOptions,
): AsyncGenerator<MessageStreamEvent> {
  const mapper = createEngineEventMapper({ model: options.model })
  const plan = options.reasoning
  const providerProtocol = resolveProviderProtocol(ctx.providerContext)
  const useAnthropic =
    providerProtocol === 'anthropic-messages' ||
    (!plan && /api\.anthropic\.com/i.test(ctx.providerContext.baseUrl))
  const useResponses =
    providerProtocol === 'openai-responses' &&
    ctx.providerContext.baseUrl !== GEMO_CLOUD_BASE_URL
  const capabilities = {
    streaming: true,
    toolCalling: ctx.toolsEnabled,
    parallelToolCalls: false,
    reasoning: plan?.supported ?? true,
    usageReporting: true,
  }
  let adapter: ProviderAdapter
  if (useAnthropic) {
    adapter = createAnthropicAdapter({
      id: ctx.providerContext.id,
      baseUrl: ctx.providerContext.baseUrl,
      apiKey: ctx.providerContext.apiKey,
      capabilities,
    })
  } else if (useResponses) {
    // Responses-only gateway (jarvisai…): wire_api = "responses", and every
    // call goes through the same-origin relay because the gateway serves no
    // CORS headers (verified live: preflight 403).
    const relayToken = currentToken()
    adapter = createResponsesAdapter({
      id: ctx.providerContext.id,
      baseUrl: ctx.providerContext.baseUrl,
      apiKey: ctx.providerContext.apiKey,
      capabilities,
      relay: {
        url: RESPONSES_RELAY_PATH,
        ...(relayToken ? { headers: { Authorization: `Bearer ${relayToken}` } } : {}),
      },
    })
  } else {
    adapter = createOpenAICompatibleAdapter({
      id: ctx.providerContext.id,
      baseUrl: ctx.providerContext.baseUrl,
      apiKey: ctx.providerContext.apiKey,
      capabilities,
    })
  }
  const tools = ctx.toolsEnabled && request.tools ? request.tools.map(toEngineTool) : undefined
  const registry = ctx.toolsEnabled ? buildRegistry(ctx) : undefined
  const cap = outputCapOf(request)
  const wire = plan?.wire ?? {}
  const maxOutputTokens = cap?.value

  try {
    for await (const event of runChat({
      requestId: `turn_${ctx.sessionId}_${ctx.engineRound}`,
      adapter,
      model: options.model,
      messages: request.messages.map(toEngineMessage),
      tools,
      registry,
      granted: new Set(),
      signal: ctx.controller.signal,
      maxToolRounds: Math.max(1, ctx.TOOL_MAX_STEPS),
      temperature: request.temperature,
      ...(typeof maxOutputTokens === 'number' ? { maxOutputTokens } : {}),
      ...(cap ? { maxOutputField: cap.field } : {}),
      extraBody: { ...extraBodyOf(request), ...wire },
    })) {
      for (const mapped of mapper.map(event)) {
        yield mapped
      }
    }
  } catch (error) {
    if (error instanceof EngineStreamFailure) {
      throw toApiError(error)
    }
    throw error
  }
}
