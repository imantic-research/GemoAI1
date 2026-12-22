/**
 * Provider Core — protocol-aware probe request builders.
 *
 * Used by the reachability probe and the vision probe so both speak the same
 * wire protocol as the real request (OpenAI-compatible chat or native
 * Anthropic Messages) and use the matching auth headers.
 */

import {
  providerAuthHeaders,
  providerEndpoint,
  resolveProviderProtocol,
} from './protocol.js'

export type ProbeTarget = {
  baseUrl: string
  apiKey?: string | null
  kind?: string | null
}

export type ProbeRequest = {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

export const buildReachabilityProbe = (
  target: ProbeTarget,
  options: { model?: string | null; offWire?: Record<string, unknown> } = {}
): ProbeRequest => {
  const protocol = resolveProviderProtocol({ kind: target.kind, baseUrl: target.baseUrl })
  const url = providerEndpoint(target.baseUrl, protocol, 'chat', {
    model: options.model ?? undefined,
    stream: false,
  })
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...providerAuthHeaders(protocol, target.apiKey, target.baseUrl),
  }
  const offWire = options.offWire ?? {}
  if (protocol === 'anthropic-messages') {
    return {
      url,
      headers,
      body: {
        model: options.model ?? 'claude-3-5-haiku-latest',
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
        ...offWire,
      },
    }
  }
  if (protocol === 'gemini-native') {
    return {
      url,
      headers,
      body: {
        contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
        generationConfig: { maxOutputTokens: 1, ...offWire },
      },
    }
  }
  if (protocol === 'openai-responses') {
    return {
      url,
      headers,
      body: {
        ...(options.model ? { model: options.model } : {}),
        input: [{ role: 'user', content: 'ping' }],
        max_output_tokens: 1,
        stream: false,
        ...offWire,
      },
    }
  }
  return {
    url,
    headers,
    body: {
      ...(options.model ? { model: options.model } : {}),
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 1,
      stream: false,
      ...offWire,
    },
  }
}

export const buildVisionProbe = (
  target: ProbeTarget,
  options: {
    modelId: string
    imageBase64: string
    text: string
    offWire?: Record<string, unknown>
  }
): ProbeRequest => {
  const protocol = resolveProviderProtocol({ kind: target.kind, baseUrl: target.baseUrl })
  const url = providerEndpoint(target.baseUrl, protocol, 'chat', {
    model: options.modelId,
    stream: false,
  })
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...providerAuthHeaders(protocol, target.apiKey, target.baseUrl),
  }
  const offWire = options.offWire ?? {}
  if (protocol === 'anthropic-messages') {
    return {
      url,
      headers,
      body: {
        model: options.modelId,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/png', data: options.imageBase64 },
              },
              { type: 'text', text: options.text },
            ],
          },
        ],
        max_tokens: 24,
        stream: false,
        ...offWire,
      },
    }
  }
  if (protocol === 'gemini-native') {
    return {
      url,
      headers,
      body: {
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: 'image/png', data: options.imageBase64 } },
              { text: options.text },
            ],
          },
        ],
        generationConfig: { maxOutputTokens: 24, ...offWire },
      },
    }
  }
  if (protocol === 'openai-responses') {
    return {
      url,
      headers,
      body: {
        model: options.modelId,
        input: [
          {
            role: 'user',
            content: [
              { type: 'input_text', text: options.text },
              { type: 'input_image', image_url: `data:image/png;base64,${options.imageBase64}` },
            ],
          },
        ],
        max_output_tokens: 24,
        stream: false,
        ...offWire,
      },
    }
  }
  return {
    url,
    headers,
    body: {
      model: options.modelId,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: options.text },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${options.imageBase64}` } },
          ],
        },
      ],
      max_tokens: 24,
      stream: false,
      ...offWire,
    },
  }
}
