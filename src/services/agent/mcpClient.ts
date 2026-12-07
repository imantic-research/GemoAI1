/**
 * MCP Client（v1.18.0 · عميل Model Context Protocol الحقيقي）:
 * JSON-RPC 2.0 فوق HTTP/SSE يستخدم سجل mcpServers القائم في integrations/store.ts:
 * initialize → notifications/initialized → tools/list (تسجيل كل أداة بsource:'mcp')
 * → tools/call عبر المسار الموحد (policyKeeper) — فجوة 6 تسد هنا.
 *
 * v1.18.2（Phase 4 根修 · بروتوكول صادق）— أربع عيوب بنيوية أُصلحت من الجذر:
 * 1. SSE متعدد الإطارات: القارئ القديم كان يأخذ «آخر سطر data:» فقط — أي إطار
 *    لاحق (إشعار/heartbeat) يحجب الرد الحقيقي أو يفشل بمطابقة المعرف. الآن:
 *    تُفكك كل الإطارات ويُختار الرد المطابق للمعرف؛ الإشعارات تُتجاهل بأمان.
 * 2. جلسة Streamable HTTP: خادم 2025-06-18 يعيد رأس Mcp-Session-Id في المصافحة
 *    ويتوقعه في كل طلب لاحق — القارئ القديم أسقطه فورًا. الآن يُحفظ ويُعاد إرساله.
 * 3. تفاوض إصدار البروتوكول: نسخة الخادم من رد initialize تُقيَّم وتُعتمد
 *    (الرفض الصريح عند إصدار غير مفهوم — لا استمرار كاذب على نسختنا فقط).
 * 4. الإلغاء: tools/call يقبل AbortSignal — يُجهض الطلب الجاري ويرسل
 *    notifications/cancelled بأقصى جهد، ولا يُبلع الخطأ أبدًا.
 *
 * عقد الأمان الصارم: النقل محقون (injectable transport) للاختبارات بلا شبكة؛ كل
 * أداة MCP تولد بسياسة ask افتراضية (الموافقة صريحة) ومصدر مصرح به من السجل؛
 * المهل تُدار بالسور القائم runWithTimeoutFence عبر الحزام قبل التفعيل.
 */

import { runWithTimeoutFence } from '../chat/store/toolFence.js'

export const MCP_PROTOCOL_VERSION = '2025-06-18'

export type McpServerRef = {
  serverId: string
  endpoint: string
  /** رأس تفويض اختياري من الخزينة القائمة (لا أسرار في المتصفح عند التوصيل) */
  authToken?: string
}

export type McpToolDescriptor = {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export type JsonRpcRequest = { jsonrpc: '2.0'; id?: number; method: string; params?: Record<string, unknown> }
export type JsonRpcResponse = {
  jsonrpc: '2.0'
  /** الإشعارات وردود الخطأ المبكرة قد تأتي بلا معرف — اختياري وفق بروتوكول JSON-RPC */
  id?: number
  result?: Record<string, unknown>
  error?: { code: number; message: string; data?: unknown }
  /**
   * v1.18.2: قناة خارج النطاق لمعرف الجلسة (رأس Mcp-Session-Id من الاستجابة).
   * لا يقلق JSON-RPC — النقل يملؤه والعميل يستهلكه.
   */
  _sessionId?: string
}

/** خيارات النقل لكل طلب (v1.18.2: إشارة الإلغاء + معرف الجلسة + الإصدار المعتمد) */
export type McpTransportOptions = {
  signal?: AbortSignal
  /** معرف الجلسة المعتمد من المصافحة (يُرسل كرأس Mcp-Session-Id) */
  sessionId?: string
  /** v1.18.2: الإصدار المعتمد بالتفاوض (يُرسل كرأس Mcp-Protocol-Version في كل طلب لاحق) */
  protocolVersion?: string
}

/** نقل محقون: طلب → رد (fetch حقيقي عند التوصيل، محاكاة في الاختبارات) */
export type McpTransport = (
  request: JsonRpcRequest,
  server: McpServerRef,
  options?: McpTransportOptions
) => Promise<JsonRpcResponse>

let nextId = 1

/** بناء طلب JSON-RPC 2.0 حتمي المعرفات */
export const buildRequest = (method: string, params?: Record<string, unknown>): JsonRpcRequest => {
  const req: JsonRpcRequest = { jsonrpc: '2.0', id: nextId, method }
  if (params) {
    req.params = params
  }
  nextId += 1
  return req
}

/**
 * إشعار JSON-RPC (بروتوكوليًا بلا معرف id — الإشعارات لا تُجاب):
 * notifications/initialized كان يُرسل سابقًا بمعرف فاعتبره الخادم طلبًا مجهولًا
 * ولن يكتمل التهيئة أبدًا — هذا هو التصحيح البروتوكولي الصحيح.
 */
export const buildNotification = (method: string, params?: Record<string, unknown>): JsonRpcRequest => {
  const note: JsonRpcRequest = { jsonrpc: '2.0', method }
  if (params) {
    note.params = params
  }
  return note
}

/**
 * v1.18.2: تفكيك استجابة HTTP إلى رسائل JSON-RPC.
 * - الجسم قد يكون JSON خالصًا (Streamable HTTP العادي) أو إطارات SSE متعددة؛
 * - كل سطر `data:` إطار مستقل — نحللها كلها ونختار الرسالة التي معرفها يطابق
 *   الطلب (الإشعارات بلا معرف تُتجاهل، ولا تُحجب الرد الحقيقي مهما جاء بعدها)؛
 * - إطار واحد بلا بادئة data: يُحلل كجسم JSON خالص (توافق خوادم JSON البسيطة).
 */
export const parseRpcMessages = (text: string): JsonRpcResponse[] => {
  const messages: JsonRpcResponse[] = []
  const dataLines = text.split('\n').filter((line) => line.startsWith('data:'))
  if (dataLines.length > 0) {
    for (const line of dataLines) {
      const jsonText = line.slice(5).trim()
      if (!jsonText) {
        continue
      }
      try {
        const parsed = JSON.parse(jsonText) as JsonRpcResponse
        if (parsed && typeof parsed === 'object') {
          messages.push(parsed)
        }
      } catch {
        /* إطار غير قابل للتحليل يُتجاهل — لا يفشل بقية الإطارات */
      }
    }
    return messages
  }
  try {
    const parsed = JSON.parse(text) as JsonRpcResponse
    if (parsed && typeof parsed === 'object') {
      messages.push(parsed)
    }
  } catch {
    /* لا JSON إطلاقًا */
  }
  return messages
}

/** اختيار الرد المطابق للطلب (المعرف أولًا؛ الإشعارات تُتجاهل) */
export const pickResponseFor = (messages: JsonRpcResponse[], request: JsonRpcRequest): JsonRpcResponse | null => {
  for (const message of messages) {
    if (message.id === request.id) {
      return message
    }
  }
  return null
}

/** نقل HTTP القياسي (fetch عند التوصيل — مهلة السور تُدار من الأعلى) */
export const httpTransport: McpTransport = async (request, server, options) => {
  const res = await fetch(server.endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(server.authToken ? { authorization: `Bearer ${server.authToken}` } : {}),
      // v1.18.2: المصافحة تعلن إصدارنا المطلوب؛ الطلبات اللاحقة تحمل الإصدار المُتفاوض عليه
      ...(request.method === 'initialize' || !options?.protocolVersion
        ? { 'mcp-protocol-version': MCP_PROTOCOL_VERSION }
        : { 'mcp-protocol-version': options.protocolVersion }),
      // v1.18.2: جلسة Streamable HTTP — كل طلب بعد المصافحة يحمل معرف الجلسة
      ...(options?.sessionId ? { 'mcp-session-id': options.sessionId } : {}),
    },
    body: JSON.stringify(request),
    signal: options?.signal,
  })
  if (!res.ok) {
    return { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: `HTTP ${res.status}` } }
  }
  // v1.18.2: التقاط معرف الجلسة من رأس الاستجابة (إن وُجد)
  const sessionId = res.headers.get('mcp-session-id') ?? undefined
  const text = await res.text()
  const response = pickResponseFor(parseRpcMessages(text), request)
  if (!response) {
    // إطارات وصلت لكن لا ردًا بمعرفنا (إشعارات فقط) — إخفاق موثق لا صمت كاذب
    return {
      jsonrpc: '2.0',
      id: request.id,
      error: { code: -32001, message: 'no response with matching id (only notifications received)' },
      ...(sessionId ? { _sessionId: sessionId } : {}),
    }
  }
  return { ...response, ...(sessionId ? { _sessionId: sessionId } : {}) }
}

export type McpCallResult = {
  ok: boolean
  text: string
  /** v1.18.2: محتوى صور من الخادم (base64) — يُعرض في محادثة الأداة كصور حقيقية */
  images?: { mimeType: string; data: string }[]
}

export type McpSession = {
  serverId: string
  protocolOk: boolean
  /** v1.18.2: الإصدار المعتمد بالتفاوض + معرف جلسة Streamable HTTP */
  negotiatedVersion: string
  sessionId?: string
  listTools: () => Promise<McpToolDescriptor[]>
  call: (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<McpCallResult>
  /** v1.18.2: إشعار الإلغاء البروتوكولي (notifications/cancelled) — أقصى جهد */
  cancel: (requestId: number) => Promise<void>
}

/**
 * تقييم إصدار البروتوكول المُتفاوض عليه: نقبل إصدارنا المطلوب كما هو، أو أي سلسلة
 * إصدار صالحة يعيدها الخادم (نشتغل عليها بأحدث ما يدعمه الطرفان — البروتوكول
 * متوافق خلفيًا). الإصدار المفقود/الفاسد = رفض صريح لا استمرار كاذب.
 */
export const negotiateProtocolVersion = (serverVersion: unknown): { ok: true; version: string } | { ok: false; error: string } => {
  if (typeof serverVersion !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(serverVersion)) {
    return { ok: false, error: `server returned an invalid protocol version (${JSON.stringify(serverVersion)})` }
  }
  return { ok: true, version: serverVersion }
}

/**
 * v1.18.2: تسوية محتوى رد tools/call (المحتوى النصي/الصور/الروابط/الموارد/
 * structuredContent) — لا يُرمى أي نوع بصمت، والفشل (isError) لا يُبلع أبدًا.
 */
export const normalizeMcpCallResult = (
  result: Record<string, unknown> | undefined
): { ok: boolean; text: string; images?: { mimeType: string; data: string }[] } => {
  const content = Array.isArray(result?.content) ? (result?.content as Record<string, unknown>[]) : []
  const textParts: string[] = []
  const images: { mimeType: string; data: string }[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const type = String(item.type ?? '')
    if (type === 'text' || (!type && typeof item.text === 'string')) {
      if (typeof item.text === 'string' && item.text) {
        textParts.push(item.text)
      }
      continue
    }
    if (type === 'image') {
      const mimeType = typeof item.mimeType === 'string' ? item.mimeType : 'image/png'
      const data = typeof item.data === 'string' ? item.data : ''
      if (data) {
        images.push({ mimeType, data })
        textParts.push(`[image received: ${mimeType}, ${Math.round((data.length * 3) / 4 / 1024)}KB — shown inline]`)
      } else {
        textParts.push('[image content present but empty]')
      }
      continue
    }
    if (type === 'resource_link') {
      textParts.push(`[resource: ${String(item.uri ?? item.name ?? 'linked resource')}]`)
      continue
    }
    if (type === 'resource') {
      const inner = (item.resource ?? {}) as { uri?: unknown; text?: unknown; mimeType?: unknown }
      if (typeof inner.text === 'string' && inner.text) {
        textParts.push(`[resource ${String(inner.uri ?? '')}]\n${inner.text}`)
      } else {
        textParts.push(`[resource: ${String(inner.uri ?? 'embedded resource')} (${String(inner.mimeType ?? 'unknown type')})]`)
      }
      continue
    }
    if (type === 'audio') {
      textParts.push('[audio content received — cannot be played inline]')
      continue
    }
    // أنواع مستقبلية غير معروفة: تُذكر بصدق لا تُبلع
    textParts.push(`[unhandled content type: ${type || 'unknown'}]`)
  }
  // structuredContent (spec 2025-06-18): يُلحق كـ JSON صادق
  if (result?.structuredContent && typeof result.structuredContent === 'object') {
    try {
      textParts.push(`[structured content]\n${JSON.stringify(result.structuredContent, null, 2).slice(0, 4000)}`)
    } catch {
      textParts.push('[structured content could not be serialized]')
    }
  }
  const isError = result?.isError === true
  const text = textParts.join('\n')
  return { ok: !isError, text, ...(images.length > 0 ? { images } : {}) }
}

/** مصافحة initialize + قائمة الأدوات (حد أقصى 128 أداة لكل خادم — صحة عرض) */
export const connectMcp = async (
  server: McpServerRef,
  transport: McpTransport = httpTransport,
  opts: { timeoutMs?: number } = {}
): Promise<{ ok: true; session: McpSession } | { ok: false; error: string }> => {
  const timeoutMs = opts.timeoutMs ?? 10_000
  const initRequest = buildRequest('initialize', {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'gemo', version: '1.18.2' },
  })
  const raw = await runWithTimeoutFence(`mcp:${server.serverId}`, timeoutMs, async () => {
    const init = await transport(initRequest, server)
    if (init.error) {
      return { ok: false, summary: 'mcp initialize failed', output: init.error.message }
    }
    // v1.18.2: تفاوض الإصدار — رفض صريح عند إصدار غير مفهوم (لا استمرار كاذب)
    const negotiated = negotiateProtocolVersion((init.result as { protocolVersion?: unknown } | undefined)?.protocolVersion)
    if (!negotiated.ok) {
      return { ok: false, summary: 'mcp protocol negotiation failed', output: negotiated.error }
    }
    const sessionId = init._sessionId
    // إشعار التهيئة (بلا معرف — إشعار JSON-RPC لا يُجاب) ثم tools/list
    // v1.18.2: يمرر معرف الجلسة + الإصدار المعتمد إن وُجدا (خوادم 2025-06-18 تشترطهما)
    const afterInit = { ...(sessionId ? { sessionId } : {}), protocolVersion: negotiated.version }
    await transport(buildNotification('notifications/initialized'), server, afterInit)
    const listRequest = buildRequest('tools/list')
    const list = await transport(listRequest, server, afterInit)
    if (list.error) {
      return { ok: false, summary: 'mcp tools/list failed', output: list.error.message }
    }
    return {
      ok: true,
      summary: 'mcp handshake ok',
      output: JSON.stringify(list.result ?? {}),
      // v1.18.2 (نقل عبر النطاق): الإصدار المعتمد + الجلسة — يقرأهما المُنشئ أدناه
      ...(sessionId ? { sessionId } : {}),
      negotiatedVersion: negotiated.version,
    } as { ok: boolean; summary: string; output: string; sessionId?: string; negotiatedVersion?: string }
  })
  if (!raw.ok) {
    return { ok: false, error: raw.reason === 'timed_out' ? 'mcp handshake timed out' : raw.output }
  }
  let descriptorMap = new Map<string, McpToolDescriptor>()
  try {
    const parsed = JSON.parse(raw.output) as { tools?: McpToolDescriptor[] }
    for (const t of (parsed.tools ?? []).slice(0, 128)) {
      if (typeof t?.name === 'string' && t.name.length > 0) {
        descriptorMap.set(t.name, t)
      }
    }
  } catch {
    return { ok: false, error: 'tools/list payload is not JSON' }
  }
  const negotiatedVersion = (raw as { negotiatedVersion?: string }).negotiatedVersion ?? MCP_PROTOCOL_VERSION
  const httpSessionId = (raw as { sessionId?: string }).sessionId
  const session: McpSession = {
    serverId: server.serverId,
    protocolOk: true,
    negotiatedVersion,
    ...(httpSessionId ? { sessionId: httpSessionId } : {}),
    listTools: async () => [...descriptorMap.values()],
    cancel: async (requestId: number) => {
      // أقصى جهد: فشل الإشعار لا يفشل الإلغاء نفسه
      try {
        await transport(
          buildNotification('notifications/cancelled', { requestId }),
          server,
          httpSessionId
            ? { sessionId: httpSessionId, protocolVersion: negotiatedVersion }
            : { protocolVersion: negotiatedVersion }
        )
      } catch {
        /* الخادم قد أغلق الطلب بالفعل */
      }
    },
    call: async (tool, args, signal) => {
      const callRequest = buildRequest('tools/call', { name: tool, arguments: args })
      const res = await runWithTimeoutFence(`mcp:${server.serverId}:${tool}`, timeoutMs, async () => {
        let r: JsonRpcResponse
        try {
          r = await transport(
            callRequest,
            server,
            {
              ...(signal ? { signal } : {}),
              ...(httpSessionId ? { sessionId: httpSessionId } : {}),
              protocolVersion: negotiatedVersion,
            }
          )
        } catch (error) {
          // v1.18.2: الإلغاء لا يُبلع — سبب صادق يعود للمحرك
          if (signal?.aborted) {
            void session.cancel(callRequest.id ?? 0)
            return { ok: false, summary: 'mcp call cancelled', output: 'The call was cancelled before the server responded.' }
          }
          return { ok: false, summary: 'mcp transport error', output: `transport error: ${error instanceof Error ? error.message : String(error)}` }
        }
        if (r.error) {
          return { ok: false, summary: 'mcp tools/call failed', output: r.error.message }
        }
        const normalized = normalizeMcpCallResult(r.result)
        const text = normalized.text
        return {
          ok: normalized.ok,
          summary: text.slice(0, 120) || 'mcp tool result',
          output: text,
          ...(normalized.images ? { images: normalized.images } : {}),
        }
      })
      return {
        ok: res.ok,
        text: res.output,
        ...((res as { images?: { mimeType: string; data: string }[] }).images
          ? { images: (res as { images?: { mimeType: string; data: string }[] }).images }
          : {}),
      }
    },
  }
  return { ok: true, session }
}

/**
 * تحويل أداة MCP إلى تعريف ToolDefinition v2 (موسع في toolRegistry): مصدر مصرح
 * به، سياسة ask افتراضية (الموافقة صريحة على كل أداة خارجية — المحمي الثالث).
 */
export type ToolDefinitionV2Input = {
  name: string
  description: string
  category: 'research' | 'filesystem' | 'code' | 'execution' | 'image' | 'gif' | 'memory' | 'context' | 'network' | 'delegation'
  inputSchema: Record<string, unknown>
  source: 'builtin' | 'mcp' | 'built'
  runtimeRegistered: true
  defaultPolicy: 'deny' | 'ask' | 'allow' | 'auto'
  risk: 'readonly' | 'write' | 'generate' | 'destructive' | 'external'
}

export const mcpToolToDefinition = (
  descriptor: McpToolDescriptor,
  serverId: string
): ToolDefinitionV2Input => ({
  name: `mcp_${serverId}_${descriptor.name}`.slice(0, 64),
  description: `${descriptor.description ?? descriptor.name} (via MCP server ${serverId})`,
  category: 'network',
  inputSchema: descriptor.inputSchema ?? { type: 'object', properties: {} },
  source: 'mcp',
  runtimeRegistered: true,
  defaultPolicy: 'ask',
  risk: 'external',
})
