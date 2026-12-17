/**
 * Provider Core — protocol-aware probe request builders.
 *
 * Used by the reachability probe and the vision probe so both speak the same
 * wire protocol as the real request (OpenAI-compatible chat, native
 * Anthropic Messages, or the OpenAI Responses API) and use the matching
 * auth headers.
 *
 * v2.10 — Responses-only gateways (jarvisai.to) serve no CORS headers, so a
 * browser cannot reach them directly; their probes go through the same
 * same-origin Worker relay the real requests use (/v1/responses-relay).
 */

import {
  providerAuthHeaders,
  providerEndpoint,
  resolveProviderProtocol,
} from './protocol.js'

export const RESPONSES_RELAY_PATH = '/v1/responses-relay'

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
  if (protocol === 'openai-responses') {
    // Same-origin relay: the browser cannot call the gateway directly (no
    // CORS). Any HTTP answer proves the relay path — and the provider — work.
    return {
      url: RESPONSES_RELAY_PATH,
      headers: { 'Content-Type': 'application/json' },
      body: {
        base_url: target.baseUrl.replace(/\/+$/, ''),
        api_key: target.apiKey ?? '',
        request: {
          ...(options.model ? { model: options.model } : {}),
          input: 'ping',
          stream: true,
        },
      },
    }
  }
  const url = providerEndpoint(target.baseUrl, protocol, 'chat')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...providerAuthHeaders(protocol, target.apiKey),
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
  const url = providerEndpoint(target.baseUrl, protocol, 'chat')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...providerAuthHeaders(protocol, target.apiKey),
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
