import 'dotenv/config'
import express, { type Request, type Response } from 'express'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { createServer as createViteServer } from 'vite'
import { GoogleGenAI } from '@google/genai'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 3000)
/* v3.8.1 — كان الختم ثابتاً («2.25.0-studio») فأظهر التطوير دائماً لافتة
   «A new version is ready» لأن /version لم يطابق meta application-version.
   القراءة من package.json تجعل الختم مطابقاً للإصدار الحقيقي كما في الوركر. */
const APP_VERSION: string =
  (JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')) as { version?: string })
    .version ?? '0.0.0-dev'

let cachedClientKey = ''
let cachedGeminiClient: GoogleGenAI | null = null

const getGeminiClient = (): GoogleGenAI | null => {
  const apiKey = process.env.GEMINI_API_KEY?.trim()
  if (!apiKey) return null
  if (cachedGeminiClient && cachedClientKey === apiKey) {
    return cachedGeminiClient
  }
  cachedClientKey = apiKey
  cachedGeminiClient = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  })
  return cachedGeminiClient
}

type OpenAIMessage = {
  role?: 'system' | 'user' | 'assistant' | 'tool'
  content?: unknown
  tool_calls?: {
    id?: string
    type?: string
    function?: { name?: string; arguments?: string }
  }[]
  tool_call_id?: string
  name?: string
}

type OpenAITool = {
  type?: string
  function?: {
    name?: string
    description?: string
    parameters?: Record<string, unknown>
  }
}

const isPrivateHost = (hostname: string): boolean => {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!h) return true
  if (h === 'localhost' || h === '0.0.0.0' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
    return true
  }
  const m172 = h.match(/^172\.(\d+)\./)
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) {
    return true
  }
  if (/^(fc|fd|fe80):/i.test(h)) {
    return true
  }
  return false
}

const validatePublicUrl = (rawUrl: string): URL | null => {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (isPrivateHost(parsed.hostname)) return null
    return parsed
  } catch {
    return null
  }
}

const stripHtmlText = (html: string): { title: string; text: string } => {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const title = (titleMatch?.[1] ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(br|p|div|li|h[1-6]|tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
  return { title, text: cleaned }
}

const parseDataUrl = (url: string): { mimeType: string; data: string } | null => {
  const match = url.match(/^data:([^;]+);base64,(.+)$/)
  if (!match) return null
  return { mimeType: match[1]!, data: match[2]! }
}

type InteractionContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mime_type: string; data: string }

const toContentBlocks = (content: unknown): InteractionContentBlock[] => {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : []
  }
  if (!Array.isArray(content)) return []
  const blocks: InteractionContentBlock[] = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    const rec = part as Record<string, unknown>
    if (rec.type === 'text' && typeof rec.text === 'string' && rec.text) {
      blocks.push({ type: 'text', text: rec.text })
    } else if (rec.type === 'image_url' && rec.image_url && typeof rec.image_url === 'object') {
      const url = (rec.image_url as Record<string, unknown>).url
      if (typeof url === 'string') {
        const parsed = parseDataUrl(url)
        if (parsed) {
          blocks.push({ type: 'image', mime_type: parsed.mimeType, data: parsed.data })
        }
      }
    }
  }
  return blocks
}

const safeParseJson = (raw: string): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

const resolveGeminiConfig = (body: Record<string, unknown>): {
  model: string
  thinkingLevel: 'minimal' | 'low' | 'medium' | 'high' | undefined
} => {
  const rawModel = typeof body.model === 'string' ? body.model.trim() : ''
  const reasoningObj =
    body.reasoning && typeof body.reasoning === 'object' ? (body.reasoning as Record<string, unknown>) : null
  const thinkingObj =
    body.thinking && typeof body.thinking === 'object' ? (body.thinking as Record<string, unknown>) : null

  const effortRaw =
    (typeof body.reasoning_effort === 'string' ? body.reasoning_effort : '') ||
    (typeof reasoningObj?.effort === 'string' ? reasoningObj.effort : '') ||
    (typeof reasoningObj?.reasoning_effort === 'string' ? reasoningObj.reasoning_effort : '')

  const effort = effortRaw.trim().toLowerCase()
  const explicitlyOff =
    effort === 'none' ||
    effort === 'minimal' ||
    body.thinking === false ||
    thinkingObj?.type === 'disabled' ||
    body.enable_thinking === false ||
    reasoningObj?.enabled === false

  const explicitlyOn =
    effort === 'low' ||
    effort === 'medium' ||
    effort === 'high' ||
    effort === 'xhigh' ||
    effort === 'max' ||
    body.thinking === true ||
    thinkingObj?.type === 'enabled' ||
    body.enable_thinking === true

  let mappedLevel: 'minimal' | 'low' | 'medium' | 'high' = 'minimal'
  if (explicitlyOn) {
    if (effort === 'low') mappedLevel = 'low'
    else if (effort === 'high' || effort === 'xhigh' || effort === 'max') mappedLevel = 'high'
    else mappedLevel = 'medium'
  }

  if (rawModel.startsWith('gemini-')) {
    // gemini-4-hydrogen rejects "minimal", while gemini-helium accepts all levels
    const safeLevel =
      rawModel.includes('hydrogen') && mappedLevel === 'minimal' ? 'low' : mappedLevel
    return {
      model: rawModel,
      thinkingLevel: explicitlyOff && rawModel.includes('hydrogen') ? undefined : safeLevel,
    }
  }

  if (explicitlyOn && !explicitlyOff) {
    return {
      model: 'gemini-4-hydrogen',
      thinkingLevel: mappedLevel,
    }
  }

  return {
    model: 'gemini-helium',
    thinkingLevel: 'minimal',
  }
}

const buildInteractionsPayload = (body: Record<string, unknown>) => {
  const rawMessages = Array.isArray(body.messages) ? (body.messages as OpenAIMessage[]) : []
  const systemParts: string[] = []
  const historyMessages: OpenAIMessage[] = []

  for (const msg of rawMessages) {
    if (msg.role === 'system') {
      const text = toContentBlocks(msg.content)
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim()
      if (text) systemParts.push(text)
    } else {
      historyMessages.push(msg)
    }
  }

  const systemInstruction = systemParts.join('\n\n')
  const toolNameByCallId = new Map<string, string>()

  for (const msg of historyMessages) {
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) {
        if (tc.id && tc.function?.name) {
          toolNameByCallId.set(tc.id, tc.function.name)
        }
      }
    }
  }

  let input: unknown
  if (historyMessages.length === 0) {
    input = ''
  } else if (
    historyMessages.length === 1 &&
    historyMessages[0]?.role === 'user'
  ) {
    const blocks = toContentBlocks(historyMessages[0].content)
    if (blocks.length === 1 && blocks[0]?.type === 'text') {
      input = blocks[0].text
    } else if (blocks.length > 0) {
      input = blocks
    } else {
      input = ''
    }
  } else {
    const steps: Record<string, unknown>[] = []
    for (const msg of historyMessages) {
      if (msg.role === 'user') {
        const blocks = toContentBlocks(msg.content)
        steps.push({
          type: 'user_input',
          content: blocks.length > 0 ? blocks : [{ type: 'text', text: '' }],
        })
      } else if (msg.role === 'assistant') {
        const blocks = toContentBlocks(msg.content)
        if (blocks.length > 0) {
          steps.push({ type: 'model_output', content: blocks })
        }
        if (Array.isArray(msg.tool_calls)) {
          for (const tc of msg.tool_calls) {
            if (!tc.function?.name) continue
            steps.push({
              type: 'function_call',
              id: tc.id || `call_${Math.random().toString(36).slice(2, 10)}`,
              name: tc.function.name,
              arguments: safeParseJson(tc.function.arguments || '{}'),
            })
          }
        }
      } else if (msg.role === 'tool') {
        const callId = msg.tool_call_id || ''
        const name = msg.name || toolNameByCallId.get(callId) || 'tool'
        const resultText =
          typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? '')
        steps.push({
          type: 'function_result',
          call_id: callId,
          name,
          result: resultText,
        })
      }
    }
    input = steps
  }

  const tools = Array.isArray(body.tools)
    ? (body.tools as OpenAITool[])
        .filter((t) => t?.type === 'function' && t.function?.name)
        .map((t) => ({
          type: 'function' as const,
          name: t.function!.name!,
          description: t.function!.description || '',
          parameters: t.function!.parameters || { type: 'object', properties: {} },
        }))
    : undefined

  const { model, thinkingLevel } = resolveGeminiConfig(body)
  const generationConfig: Record<string, unknown> = {}
  if (thinkingLevel) {
    generationConfig.thinking_level = thinkingLevel
    if (thinkingLevel !== 'minimal') {
      generationConfig.thinking_summaries = 'auto'
    }
  }
  const maxTokensRaw =
    typeof body.max_output_tokens === 'number'
      ? body.max_output_tokens
      : typeof body.max_completion_tokens === 'number'
        ? body.max_completion_tokens
        : typeof body.max_tokens === 'number'
          ? body.max_tokens
          : undefined
  if (typeof maxTokensRaw === 'number' && Number.isFinite(maxTokensRaw) && maxTokensRaw > 0) {
    generationConfig.max_output_tokens = Math.floor(maxTokensRaw)
  }

  return {
    model,
    input,
    ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
    ...(tools && tools.length > 0 ? { tools } : {}),
    ...(Object.keys(generationConfig).length > 0 ? { generation_config: generationConfig } : {}),
  }
}

const extractThoughtText = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.map((item) => extractThoughtText(item)).join('')
  }
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>
    if (typeof rec.text === 'string') return rec.text
    if (rec.content !== undefined) return extractThoughtText(rec.content)
    if (rec.summary !== undefined) return extractThoughtText(rec.summary)
    if (rec.delta !== undefined) return extractThoughtText(rec.delta)
  }
  return ''
}

const secondsUntilUtcMidnight = (): number => {
  const now = new Date()
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  return Math.max(60, Math.floor((next - now.getTime()) / 1000))
}

async function startServer() {
  const app = express()
  app.use(express.json({ limit: '25mb' }))

  app.get('/version', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ version: APP_VERSION })
  })

  app.get('/sw.js', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.send(
      "self.addEventListener('install', () => self.skipWaiting());\nself.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));\n"
    )
  })

  const DEFAULT_FIREBASE_CLIENT_KEY = 'AIzaSyBUVoIyWk4LeDrGy-qsSQgnA2aEpoaW2jk'

  app.get('/v1/firebase-config', (_req, res) => {
    const apiKey = process.env.FIREBASE_API_KEY?.trim() || DEFAULT_FIREBASE_CLIENT_KEY
    res.setHeader('Cache-Control', 'no-store')
    res.json({
      apiKey,
      projectId: process.env.FIREBASE_PROJECT_ID?.trim() || 'gemo-e647e',
      localGuestMode: !apiKey,
    })
  })

  app.get('/v1/models', (_req, res) => {
    res.json({
      object: 'list',
      data: [
        {
          id: 'gemo-2.7',
          name: 'Gemo-2.7',
          owned_by: 'gemo',
          context_length: 1048576,
          input_modalities: ['text', 'image'],
          output_modalities: ['text'],
        },
      ],
    })
  })

  app.get('/v1/me', (_req, res) => {
    res.json({
      uid: 'local-guest',
      localGuestMode: !process.env.FIREBASE_API_KEY?.trim(),
    })
  })

  app.get('/v1/quota', (_req, res) => {
    res.json({
      window: {
        usedSeconds: 0,
        limitSeconds: 18000,
        remainingSeconds: 18000,
      },
      resetsInSeconds: secondsUntilUtcMidnight(),
    })
  })

  app.get('/v1/flags', (_req, res) => {
    res.json({})
  })

  app.get('/v1/web-search', async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 180) : ''
    const lang = typeof req.query.lang === 'string' && req.query.lang === 'ar' ? 'ar' : 'en'
    if (!q) {
      res.json({ hits: [] })
      return
    }
    const hits: { title: string; url: string; snippet: string; siteName: string }[] = []
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8000)
      try {
        const ddgRes = await fetch(
          `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}&kl=${lang === 'ar' ? 'xa-ar' : 'wt-wt'}`,
          {
            signal: controller.signal,
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; GemoAI/2.25; +https://imantic.ai)',
              Accept: 'text/html',
            },
          }
        )
        if (ddgRes.ok) {
          const html = await ddgRes.text()
          const resultRegex = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi
          let match: RegExpExecArray | null
          while ((match = resultRegex.exec(html)) !== null && hits.length < 8) {
            let rawHref = match[1] || ''
            if (rawHref.includes('uddg=')) {
              const decoded = new URLSearchParams(rawHref.split('?')[1] || '').get('uddg')
              if (decoded) rawHref = decoded
            }
            if (!/^https?:\/\//i.test(rawHref)) continue
            const title = stripHtmlText(match[2] || '').text.slice(0, 160)
            const snippet = stripHtmlText(match[3] || '').text.slice(0, 320)
            try {
              const siteName = new URL(rawHref).hostname.replace(/^www\./, '')
              if (title) hits.push({ title, url: rawHref, snippet: snippet || title, siteName })
            } catch {
            }
          }
        }
      } finally {
        clearTimeout(timer)
      }
    } catch {
    }
    res.json({ hits })
  })

  app.get('/v1/web-open', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : ''
    const parsed = validatePublicUrl(rawUrl)
    if (!parsed) {
      res.status(400).json({ error: { message: 'Invalid or restricted URL', type: 'url_not_allowed' } })
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      const upstream = await fetch(parsed.toString(), {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GemoAI/2.25)' },
      })
      if (!upstream.ok) {
        res.status(502).json({ error: { message: `Upstream HTTP ${upstream.status}` } })
        return
      }
      const contentType = upstream.headers.get('content-type') || ''
      const raw = await upstream.text()
      if (contentType.includes('text/html')) {
        const { title, text } = stripHtmlText(raw)
        res.json({ url: parsed.toString(), title: title || parsed.hostname, text: text.slice(0, 12000) })
      } else {
        res.json({ url: parsed.toString(), title: parsed.hostname, text: raw.slice(0, 12000) })
      }
    } catch (error) {
      res.status(502).json({ error: { message: error instanceof Error ? error.message : 'Fetch failed' } })
    } finally {
      clearTimeout(timer)
    }
  })

  app.post('/v1/http-request', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : ''
    const method = typeof body.method === 'string' ? body.method.toUpperCase() : 'GET'
    const parsed = validatePublicUrl(rawUrl)
    if (!parsed) {
      res.status(400).json({ error: { message: 'URL not allowed', type: 'url_not_allowed' } })
      return
    }
    if (method !== 'GET' && method !== 'POST') {
      res.status(400).json({ error: { message: 'Method not allowed' } })
      return
    }
    const timeoutMs =
      typeof body.timeout_ms === 'number' && Number.isFinite(body.timeout_ms)
        ? Math.max(1000, Math.min(20000, body.timeout_ms))
        : 10000
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const reqBody = typeof body.body === 'string' ? body.body : undefined
      const upstream = await fetch(parsed.toString(), {
        method,
        headers: {
          Accept: 'application/json, text/*;q=0.8',
          ...(method === 'POST' && reqBody ? { 'Content-Type': 'application/json' } : {}),
        },
        body: method === 'POST' && reqBody ? reqBody : undefined,
        signal: controller.signal,
      })
      const raw = await upstream.text()
      const cap = 8000
      res.json({
        ok: true,
        status: upstream.status,
        statusText: upstream.statusText,
        contentType: upstream.headers.get('content-type') || '',
        body: raw.slice(0, cap),
        truncated: raw.length > cap,
        url: upstream.url || parsed.toString(),
      })
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'AbortError'
      res.status(timedOut ? 504 : 502).json({
        error: { message: error instanceof Error ? error.message : 'Request failed' },
      })
    } finally {
      clearTimeout(timer)
    }
  })

  app.post('/v1/provider-test', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const baseUrl = typeof body.base_url === 'string' ? body.base_url.trim().replace(/\/+$/, '') : ''
    const apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : ''
    const kind = typeof body.kind === 'string' ? body.kind : 'openai'
    const mode = body.mode === 'models' ? 'models' : 'verify'

    if (!baseUrl || baseUrl === '/v1') {
      res.json({
        ok: true,
        status: 200,
        ...(mode === 'models'
          ? {
              models: [
                {
                  id: 'gemo-2.7',
                  name: 'Gemo-2.7',
                  owned_by: 'gemo',
                  context_length: 1048576,
                  input_modalities: ['text', 'image'],
                  output_modalities: ['text'],
                },
              ],
            }
          : {}),
      })
      return
    }

    const parsed = validatePublicUrl(baseUrl)
    if (!parsed) {
      res.json({ ok: false, status: 400, message: 'Invalid provider URL' })
      return
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      let targetUrl = `${parsed.toString().replace(/\/+$/, '')}/models`
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (kind === 'anthropic' || kind === 'anthropic-messages') {
        if (apiKey) headers['x-api-key'] = apiKey
        headers['anthropic-version'] = '2023-06-01'
      } else if (kind === 'gemini' || kind === 'gemini-native') {
        if (apiKey) headers['x-goog-api-key'] = apiKey
      } else {
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`
      }
      const upstream = await fetch(targetUrl, { headers, signal: controller.signal })
      const text = await upstream.text()
      let json: Record<string, unknown> | null = null
      try {
        json = JSON.parse(text) as Record<string, unknown>
      } catch {
      }
      const models = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json?.models)
          ? json.models
          : undefined
      res.json({
        ok: upstream.ok,
        status: upstream.status,
        ...(upstream.ok ? {} : { message: text.slice(0, 280) }),
        ...(mode === 'models' && models ? { models } : {}),
      })
    } catch (error) {
      res.json({
        ok: false,
        status: 0,
        message: error instanceof Error ? error.message : 'Provider unreachable',
      })
    } finally {
      clearTimeout(timer)
    }
  })

  app.post('/v1/chat/completions', async (req: Request, res: Response) => {
    const ai = getGeminiClient()
    if (!ai) {
      res.status(503).json({
        error: {
          message: 'GEMINI_API_KEY is not configured in server secrets.',
          type: 'server_configuration',
        },
      })
      return
    }

    const body = (req.body ?? {}) as Record<string, unknown>
    const wantStream = body.stream === true
    const responseId = `chatcmpl_${Date.now().toString(36)}`
    const created = Math.floor(Date.now() / 1000)
    const displayModel = typeof body.model === 'string' && body.model ? body.model : 'gemo-2.7'
    const payload = buildInteractionsPayload(body)

    if (!wantStream) {
      try {
        const interaction = await ai.interactions.create({
          ...(payload as Parameters<typeof ai.interactions.create>[0]),
          stream: false,
          store: false,
        })
        const steps = Array.isArray((interaction as unknown as { steps?: unknown[] }).steps)
          ? ((interaction as unknown as { steps: Record<string, unknown>[] }).steps)
          : []
        const reasoningText = steps
          .filter((s) => s.type === 'thought')
          .map((s) => extractThoughtText(s.summary ?? s.content))
          .filter(Boolean)
          .join('\n')
        const toolCalls = steps
          .filter((s) => s.type === 'function_call')
          .map((s, idx) => ({
            id: typeof s.id === 'string' && s.id ? s.id : `call_${idx}_${Date.now().toString(36)}`,
            type: 'function',
            function: {
              name: typeof s.name === 'string' ? s.name : '',
              arguments: JSON.stringify(s.arguments ?? {}),
            },
          }))
        const outputText = (interaction as unknown as { output_text?: string }).output_text ?? ''
        const usageRaw = (interaction as unknown as { usage?: Record<string, unknown> }).usage
        const finishReason = toolCalls.length > 0 ? 'tool_calls' : 'stop'
        res.json({
          id: responseId,
          object: 'chat.completion',
          created,
          model: displayModel,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: outputText,
                ...(reasoningText ? { reasoning_content: reasoningText } : {}),
                ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
              },
              finish_reason: finishReason,
            },
          ],
          ...(usageRaw
            ? {
                usage: {
                  prompt_tokens: Number(usageRaw.total_input_tokens ?? 0),
                  completion_tokens: Number(usageRaw.total_output_tokens ?? 0),
                },
              }
            : {}),
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Gemini request failed'
        const status =
          typeof (error as { status?: unknown })?.status === 'number'
            ? (error as { status: number }).status
            : 500
        res.status(status >= 400 && status < 600 ? status : 500).json({
          error: { message, type: 'upstream_error' },
        })
      }
      return
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.socket?.setNoDelay?.(true)
    res.flushHeaders?.()

    const flushSse = () => {
      const flushable = res as Response & { flush?: () => void }
      if (typeof flushable.flush === 'function') {
        flushable.flush()
      }
    }

    let clientClosed = false
    res.on('close', () => {
      if (!res.writableFinished && !res.writableEnded) {
        clientClosed = true
      }
    })

    const writeChunk = (data: unknown) => {
      if (!clientClosed && !res.writableEnded) {
        res.write(`data: ${JSON.stringify(data)}\n\n`)
        flushSse()
      }
    }

    if (!clientClosed && !res.writableEnded) {
      res.write(': connected\n\n')
      flushSse()
    }

    try {
      let stream: AsyncIterable<unknown>
      try {
        stream = (await ai.interactions.create({
          ...(payload as Parameters<typeof ai.interactions.create>[0]),
          stream: true,
          store: false,
        })) as AsyncIterable<unknown>
      } catch (primaryErr) {
        const status = (primaryErr as { status?: unknown })?.status
        const message = primaryErr instanceof Error ? primaryErr.message : String(primaryErr)
        const isTransientHydrogen =
          payload.model === 'gemini-4-hydrogen' &&
          (status === 503 || /\b503\b|high demand|overloaded|unavailable/i.test(message))
        if (!isTransientHydrogen) throw primaryErr
        stream = (await ai.interactions.create({
          ...({ ...payload, model: 'gemini-helium' } as Parameters<typeof ai.interactions.create>[0]),
          stream: true,
          store: false,
        })) as AsyncIterable<unknown>
      }

      let toolIndex = 0
      const emittedToolCallIds = new Set<string>()
      const emittedThoughtSteps = new Set<number>()
      let finalUsage: Record<string, number> | undefined

      const emitThought = (stepIdx: number, raw: unknown) => {
        const thought = extractThoughtText(raw)
        if (!thought) return
        emittedThoughtSteps.add(stepIdx)
        writeChunk({
          id: responseId,
          object: 'chat.completion.chunk',
          created,
          model: displayModel,
          choices: [{ index: 0, delta: { reasoning_content: thought }, finish_reason: null }],
        })
      }

      for await (const rawEvent of stream as AsyncIterable<unknown>) {
        if (clientClosed) break
        const event = rawEvent as Record<string, unknown>
        const eventType = typeof event.event_type === 'string' ? event.event_type : ''
        const stepIdx = typeof event.index === 'number' ? event.index : -1

        if (eventType === 'step.start') {
          const step = (event.step ?? {}) as Record<string, unknown>
          if (step.type === 'thought') {
            emitThought(stepIdx, step.summary ?? step.content ?? step.text)
          }
        } else if (eventType === 'step.delta') {
          const delta = (event.delta ?? {}) as Record<string, unknown>
          const deltaType = typeof delta.type === 'string' ? delta.type : ''
          if (deltaType === 'text' && typeof delta.text === 'string' && delta.text) {
            writeChunk({
              id: responseId,
              object: 'chat.completion.chunk',
              created,
              model: displayModel,
              choices: [{ index: 0, delta: { content: delta.text }, finish_reason: null }],
            })
          } else if (deltaType === 'thought_summary' || deltaType === 'thought') {
            emitThought(stepIdx, delta.content ?? delta.text ?? delta.summary ?? delta.delta)
          } else if (deltaType === 'function_call') {
            const id =
              typeof delta.id === 'string' && delta.id
                ? delta.id
                : `call_${toolIndex}_${Date.now().toString(36)}`
            const name = typeof delta.name === 'string' ? delta.name : ''
            const args =
              typeof delta.arguments === 'string'
                ? delta.arguments
                : delta.arguments !== undefined
                  ? JSON.stringify(delta.arguments)
                  : ''
            if (name || args) {
              emittedToolCallIds.add(id)
              writeChunk({
                id: responseId,
                object: 'chat.completion.chunk',
                created,
                model: displayModel,
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: toolIndex,
                          id,
                          type: 'function',
                          function: { ...(name ? { name } : {}), ...(args ? { arguments: args } : {}) },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              })
            }
          }
        } else if (eventType === 'step.stop') {
          const step = (event.step ?? {}) as Record<string, unknown>
          if (step.type === 'thought' && !emittedThoughtSteps.has(stepIdx)) {
            emitThought(stepIdx, step.summary ?? step.content ?? step.text)
          }
          if (step.type === 'function_call') {
            const id =
              typeof step.id === 'string' && step.id
                ? step.id
                : `call_${toolIndex}_${Date.now().toString(36)}`
            if (!emittedToolCallIds.has(id)) {
              emittedToolCallIds.add(id)
              writeChunk({
                id: responseId,
                object: 'chat.completion.chunk',
                created,
                model: displayModel,
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: toolIndex,
                          id,
                          type: 'function',
                          function: {
                            name: typeof step.name === 'string' ? step.name : '',
                            arguments: JSON.stringify(step.arguments ?? {}),
                          },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              })
              toolIndex += 1
            } else {
              toolIndex += 1
            }
          }
        } else if (eventType === 'interaction.completed') {
          const interaction = (event.interaction ?? {}) as Record<string, unknown>
          const usage = interaction.usage as Record<string, unknown> | undefined
          if (usage) {
            finalUsage = {
              prompt_tokens: Number(usage.total_input_tokens ?? 0),
              completion_tokens: Number(usage.total_output_tokens ?? 0),
            }
          }
        } else if (eventType === 'error') {
          const errObj = (event.error ?? {}) as Record<string, unknown>
          writeChunk({
            error: {
              message: typeof errObj.message === 'string' ? errObj.message : 'Stream error',
            },
          })
        }
      }

      if (!clientClosed && !res.writableEnded) {
        writeChunk({
          id: responseId,
          object: 'chat.completion.chunk',
          created,
          model: displayModel,
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: emittedToolCallIds.size > 0 ? 'tool_calls' : 'stop',
            },
          ],
          ...(finalUsage ? { usage: finalUsage } : {}),
        })
        res.write('data: [DONE]\n\n')
        res.end()
      }
    } catch (error) {
      if (!clientClosed && !res.writableEnded) {
        const message = error instanceof Error ? error.message : 'Gemini streaming error'
        writeChunk({ error: { message } })
        res.write('data: [DONE]\n\n')
        res.end()
      }
    }
  })

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    })
    app.use(vite.middlewares)
  } else {
    const distDir = path.resolve(__dirname, 'dist')
    app.use(express.static(distDir))
    app.use((_req, res) => {
      const indexHtml = path.join(distDir, 'index.html')
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml)
      } else {
        res.status(404).send('Not built')
      }
    })
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Gemo AI server listening on http://0.0.0.0:${PORT}`)
  })
}

startServer().catch((err) => {
  console.error('Failed to start server:', err)
  process.exit(1)
})
