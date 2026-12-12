/**
 * Gemo Tools v2 — محولات الخدمات المتصلة (Service Adapters).
 *
 * النمط الموثق لدى MiniMax (وحلقات الأدوات الحديثة عمومًا): بدل أدوات
 * منفصلة لكل مزود (gmail_search، github_read_file...)، توجد أفعال موحدة
 * (search/read/list/create/update/delete/upload/send_message) يحدد النموذج
 * مصدرها بمعامل "source". كل محول هنا يحمل تنفيذًا فعليًا لواجهة الخدمة
 * عبر الحساب المتصل، ويرفض بأمان عند غياب الاتصال (authRequest).
 */

import type { ConnectionApp } from '../../integrations/appConnections.js'
import { useIntegrations } from '../../integrations/store.js'
import type { ServiceSource, ToolExecuteResult, ToolContext } from '../core/types.js'

// F3 — عنوان خادم الإضافات قابل للتهيئة وقت البناء (GEMO_PLUGIN_SERVER عبر
// DefinePlugin). عند غياب الحقن (حزمة الاختبارات) نستخدم قيمة بيئة التطوير.
const PLUGIN_SERVER =
  typeof __PLUGIN_SERVER__ !== 'undefined' ? __PLUGIN_SERVER__ : 'http://127.0.0.1:8765'

const localToken = (app: ConnectionApp): string | null => {
  const entry = useIntegrations.getState().appConnections.find((item) => item.app === app)
  return entry && entry.token.length > 0 ? entry.token : null
}

let proxyAvailableCache: { value: boolean; at: number } | null = null
const PROXY_PROBE_TTL_MS = 60_000

const serverProxyAvailable = async (): Promise<boolean> => {
  const cached = proxyAvailableCache
  if (cached && Date.now() - cached.at < PROXY_PROBE_TTL_MS) {
    return cached.value
  }
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 900)
    const response = await fetch(`${PLUGIN_SERVER}/health`, { signal: controller.signal })
    clearTimeout(timer)
    proxyAvailableCache = { value: response.ok, at: Date.now() }
    return response.ok
  } catch {
    proxyAvailableCache = { value: false, at: Date.now() }
    return false
  }
}

type JsonOutcome = { status: number; json: unknown | null } | null

const requestJson = async (
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  timeout = 12_000
): Promise<JsonOutcome> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  const onAbort = () => controller.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, mode: 'cors' })
    const raw = await response.text().catch(() => '')
    let json: unknown | null = null
    try {
      json = JSON.parse(raw)
    } catch {
      json = raw.length > 0 ? raw : null
    }
    return { status: response.status, json }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

const proxyJson = async (
  app: ConnectionApp,
  url: string,
  init: RequestInit,
  signal: AbortSignal
): Promise<JsonOutcome> => {
  try {
    const response = await fetch(`${PLUGIN_SERVER}/proxy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app, url, init }),
      signal,
    })
    const envelope = (await response.json().catch(() => null)) as
      | { status?: number; json?: unknown; text?: unknown }
      | null
    const inner =
      envelope?.json ??
      (typeof envelope?.text === 'string' && envelope.text.length > 0 ? envelope.text : null)
    return { status: typeof envelope?.status === 'number' ? envelope.status : response.status, json: inner ?? envelope }
  } catch {
    return null
  }
}

/** استدعاء موثّق بحساب متصل: التوكن محليًا إن وُجد، وإلا عبر الخادم الوسيط */
const callWithAuth = async (
  app: ConnectionApp,
  url: string,
  init: RequestInit,
  signal: AbortSignal
): Promise<JsonOutcome> => {
  const token = localToken(app)
  if (token) {
    return requestJson(
      url,
      { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } },
      signal
    )
  }
  if (await serverProxyAvailable()) {
    return proxyJson(app, url, init, signal)
  }
  return null
}

const asText = (value: unknown): string => (typeof value === 'string' ? value : '')

const fail = (summary: string, output: string, reason: ToolExecuteResult['reason'] = 'aborted'): ToolExecuteResult => ({
  ok: false,
  summary,
  output,
  reason,
})

const APP_LABEL: Record<ServiceSource, string> = {
  gmail: 'Gmail',
  gdrive: 'Google Drive',
  github: 'GitHub',
  notion: 'Notion',
  onedrive: 'OneDrive',
  slack: 'Slack',
}

const notConnected = (app: ServiceSource, tool: string): ToolExecuteResult => ({
  ok: false,
  summary: `${APP_LABEL[app]} not connected`,
  output: `The ${APP_LABEL[app]} account is NOT connected, so this action was not performed. Tell the user honestly that ${APP_LABEL[app]} needs to be connected first (Plugins page → Connect), and that a connect card is shown in the chat. Do not claim any result.`,
  reason: 'aborted',
  authRequest: { app, tool },
})

const httpError = (app: ServiceSource, status: number): ToolExecuteResult => ({
  ok: false,
  summary: `${APP_LABEL[app]} error (HTTP ${status})`,
  output:
    status === 401
      ? `${APP_LABEL[app]} rejected the credential (401): the token is invalid or expired. Ask the user to reconnect ${APP_LABEL[app]} in the Plugins page. No data was read.`
      : status === 403
        ? `${APP_LABEL[app]} denied access (403): the token lacks the required scope for this action. Ask the user to reconnect with the suggested scopes. No data was read.`
        : `${APP_LABEL[app]} request failed with HTTP ${status}. Report this honestly; no data was read.`,
  reason: status === 401 || status === 403 ? 'provider_error' : 'network_error',
})

const networkError = (app: ServiceSource): ToolExecuteResult => ({
  ok: false,
  summary: `${APP_LABEL[app]} unreachable`,
  output: `Could not reach ${APP_LABEL[app]} (network blocked or offline). No data was read. Say so honestly.`,
  reason: 'network_error',
})

/** هل المصدر متصل فعليًا الآن؟ — بوابة الإعلان والتنفيذ للأدوات الموحدة */
export const isSourceConnected = (source: ServiceSource): boolean => {
  const entry = useIntegrations.getState().appConnections.find((item) => item.app === source)
  // F2 — اتصالات 'via: server' تملك token فارغًا بالتصميم (السرّ في خزنة
  // الخادم) فتُعد متصلة بلا token محلي. اتصالات OAuth المحلية تبقى تتطلب
  // tokenًا غير فارغ.
  return Boolean(entry && (entry.via === 'server' || entry.token.length > 0))
}

export const connectedSourcesNow = (): Set<ServiceSource> => {
  const connected = new Set<ServiceSource>()
  for (const app of Object.keys(APP_LABEL) as ServiceSource[]) {
    if (isSourceConnected(app)) {
      connected.add(app)
    }
  }
  return connected
}

// ---------------------------------------------------------------------------
// Gmail
// ---------------------------------------------------------------------------

const gmail = {
  search: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const query = asText(input.query).trim().slice(0, 160)
    if (!query) {
      return fail('Empty query', 'Error: query is required.')
    }
    const list = await callWithAuth(
      'gmail',
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(query)}&maxResults=6`,
      {},
      context.signal
    )
    if (!list) {
      return notConnected('gmail', 'search')
    }
    if (list.status >= 400) {
      return httpError('gmail', list.status)
    }
    const messages = (list.json as { messages?: { id: string }[] } | null)?.messages ?? []
    if (messages.length === 0) {
      return { ok: true, summary: 'No messages', output: `No Gmail messages found for "${query}".` }
    }
    const lines: string[] = []
    for (const [index, message] of messages.slice(0, 5).entries()) {
      const detail = await callWithAuth(
        'gmail',
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${message.id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From`,
        {},
        context.signal
      )
      if (detail && detail.status < 400) {
        const json = detail.json as { snippet?: string; payload?: { headers?: { name: string; value: string }[] } } | null
        const headers = json?.payload?.headers ?? []
        const subject = headers.find((header) => header.name === 'Subject')?.value ?? '(no subject)'
        const from = headers.find((header) => header.name === 'From')?.value ?? ''
        lines.push(`[${index + 1}] ${subject}\nFrom: ${from}\nid: ${message.id}\n${String(json?.snippet ?? '').slice(0, 220)}`)
      }
    }
    return {
      ok: true,
      summary: `${messages.length} messages`,
      output: `Gmail messages for "${query}" (read one with the read tool and its id):\n\n${lines.join('\n\n')}`,
    }
  },

  read: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const messageId = asText(input.id).trim()
    if (!messageId) {
      return fail('Missing message id', 'Error: id (the Gmail message id) is required.')
    }
    const result = await callWithAuth(
      'gmail',
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}`,
      {},
      context.signal
    )
    if (!result) {
      return notConnected('gmail', 'read')
    }
    if (result.status >= 400) {
      return httpError('gmail', result.status)
    }
    const payload = (result.json as { snippet?: string } | null)?.snippet ?? ''
    return {
      ok: true,
      summary: 'Read message',
      output: `Gmail message ${messageId} (snippet):\n\n${String(payload).slice(0, 6000)}`,
    }
  },

  send: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const to = asText(input.to).trim()
    const subject = asText(input.subject).trim() || '(no subject)'
    const body = asText(input.body).trim()
    if (!to || !body) {
      return fail('Missing arguments', 'Error: gmail send_message requires "to" and "body".')
    }
    const mime = [
      `To: ${to}`,
      `Subject: ${subject}`,
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      body,
    ].join('\r\n')
    const bytes = new TextEncoder().encode(mime)
    let binary = ''
    for (const byte of bytes) {
      binary += String.fromCharCode(byte)
    }
    const result = await callWithAuth(
      'gmail',
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ raw: btoa(binary).replace(/\//g, '_').replace(/\+/g, '-') }),
      },
      context.signal
    )
    if (!result) {
      return notConnected('gmail', 'send_message')
    }
    if (result.status >= 400) {
      return httpError('gmail', result.status)
    }
    const json = result.json as { id?: string; threadId?: string } | null
    return {
      ok: true,
      summary: `Email sent to ${to}`,
      output: `Email sent to ${to} (subject: "${subject}") via Gmail${json?.id ? `, message id ${json.id}` : ''}. The send was confirmed by the Gmail API response.`,
    }
  },

  delete: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const messageId = asText(input.id).trim()
    if (!messageId) {
      return fail('Missing message id', 'Error: id (the Gmail message id) is required.')
    }
    const result = await callWithAuth(
      'gmail',
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/trash`,
      { method: 'POST' },
      context.signal
    )
    if (!result) {
      return notConnected('gmail', 'delete')
    }
    if (result.status >= 400) {
      return httpError('gmail', result.status)
    }
    return {
      ok: true,
      summary: 'Message moved to trash',
      output: `Gmail message ${messageId} was moved to Trash (recoverable from Trash for 30 days).`,
    }
  },
}

// ---------------------------------------------------------------------------
// Google Drive
// ---------------------------------------------------------------------------

const gdrive = {
  search: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const query = asText(input.query).trim().slice(0, 120)
    if (!query) {
      return fail('Empty query', 'Error: query is required.')
    }
    const escaped = query.replace(/['\\]/g, '\\$&')
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      `fullText contains '${escaped}' and trashed = false`
    )}&fields=files(id,name,mimeType,modifiedTime)&pageSize=10`
    const result = await callWithAuth('gdrive', url, {}, context.signal)
    if (!result) {
      return notConnected('gdrive', 'search')
    }
    if (result.status >= 400) {
      return httpError('gdrive', result.status)
    }
    const files = (result.json as { files?: Record<string, unknown>[] } | null)?.files ?? []
    if (files.length === 0) {
      return { ok: true, summary: 'No files', output: `No Google Drive files found for "${query}".` }
    }
    const output = files
      .map((file, index) => `[${index + 1}] ${String(file.name ?? '')} (${String(file.mimeType ?? '')}, id: ${String(file.id ?? '')})`)
      .join('\n')
    return {
      ok: true,
      summary: `${files.length} files`,
      output: `Google Drive files for "${query}" (read one with the read tool and its id):\n${output}`,
    }
  },

  read: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const fileId = asText(input.id).trim()
    if (!fileId) {
      return fail('Missing file id', 'Error: id (the Drive file id) is required.')
    }
    const direct = await callWithAuth(
      'gdrive',
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
      {},
      context.signal
    )
    if (!direct) {
      return notConnected('gdrive', 'read')
    }
    if (direct.status < 400 && typeof direct.json === 'string') {
      return {
        ok: true,
        summary: `Read ${fileId}`,
        output: `Content of Drive file ${fileId}:\n\n${(direct.json as string).slice(0, 12000)}`,
      }
    }
    const exported = await callWithAuth(
      'gdrive',
      `https://www.googleapis.com/drive/v3/files/${fileId}/export?mimeType=${encodeURIComponent('text/plain')}`,
      {},
      context.signal
    )
    if (!exported) {
      return notConnected('gdrive', 'read')
    }
    if (exported.status >= 400) {
      return httpError('gdrive', exported.status)
    }
    if (typeof exported.json !== 'string') {
      return {
        ok: false,
        summary: 'Binary file',
        output: `The Drive file ${fileId} is binary and cannot be read as text. Report this honestly.`,
        reason: 'aborted',
      }
    }
    return {
      ok: true,
      summary: `Read ${fileId}`,
      output: `Content of Drive file ${fileId}:\n\n${(exported.json as string).slice(0, 12000)}`,
    }
  },

  list: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const folderId = asText(input.id).trim() || 'root'
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      `'${folderId}' in parents and trashed = false`
    )}&fields=files(id,name,mimeType)&pageSize=50`
    const result = await callWithAuth('gdrive', url, {}, context.signal)
    if (!result) {
      return notConnected('gdrive', 'list')
    }
    if (result.status >= 400) {
      return httpError('gdrive', result.status)
    }
    const files = (result.json as { files?: Record<string, unknown>[] } | null)?.files ?? []
    if (files.length === 0) {
      return { ok: true, summary: 'Folder empty', output: 'The folder is empty (or contains no readable items).' }
    }
    const output = files
      .map((file, index) => `[${index + 1}] ${String(file.name ?? '')} (${String(file.mimeType ?? '')}, id: ${String(file.id ?? '')})`)
      .join('\n')
    return { ok: true, summary: `${files.length} items`, output: `Google Drive items in folder ${folderId}:\n${output}` }
  },

  upload: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const name = asText(input.name).trim().slice(0, 120)
    const content = asText(input.content)
    if (!name || !content) {
      return fail('Missing arguments', 'Error: gdrive upload requires "name" and "content".')
    }
    const boundary = `gemo${Date.now()}`
    const metadata = JSON.stringify({ name, ...(asText(input.id).trim() ? { parents: [asText(input.id).trim()] } : {}) })
    const multipart = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      metadata,
      `--${boundary}`,
      'Content-Type: text/plain',
      '',
      content,
      `--${boundary}--`,
    ].join('\r\n')
    const result = await callWithAuth(
      'gdrive',
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
      {
        method: 'POST',
        headers: { 'content-type': `multipart/related; boundary=${boundary}` },
        body: multipart,
      },
      context.signal
    )
    if (!result) {
      return notConnected('gdrive', 'upload')
    }
    if (result.status >= 400) {
      return httpError('gdrive', result.status)
    }
    const json = result.json as { id?: string; name?: string } | null
    return {
      ok: true,
      summary: `Uploaded ${name}`,
      output: `Uploaded "${json?.name ?? name}" to Google Drive${json?.id ? ` (file id: ${json.id})` : ''}. Confirmed by the Drive API response.`,
    }
  },

  update: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const fileId = asText(input.id).trim()
    const name = asText(input.name).trim().slice(0, 120)
    if (!fileId || !name) {
      return fail('Missing arguments', 'Error: gdrive update requires "id" (file id) and the new "name".')
    }
    const result = await callWithAuth(
      'gdrive',
      `https://www.googleapis.com/drive/v3/files/${fileId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      },
      context.signal
    )
    if (!result) {
      return notConnected('gdrive', 'update')
    }
    if (result.status >= 400) {
      return httpError('gdrive', result.status)
    }
    return {
      ok: true,
      summary: 'Renamed',
      output: `Drive file ${fileId} was renamed to "${name}". Confirmed by the Drive API response.`,
    }
  },

  delete: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const fileId = asText(input.id).trim()
    if (!fileId) {
      return fail('Missing file id', 'Error: id (the Drive file id) is required.')
    }
    const result = await callWithAuth(
      'gdrive',
      `https://www.googleapis.com/drive/v3/files/${fileId}`,
      { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trashed: true }) },
      context.signal
    )
    if (!result) {
      return notConnected('gdrive', 'delete')
    }
    if (result.status >= 400) {
      return httpError('gdrive', result.status)
    }
    return {
      ok: true,
      summary: 'Moved to trash',
      output: `Drive file ${fileId} was moved to Trash (recoverable from Drive Trash). Confirmed by the Drive API response.`,
    }
  },
}

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

const toBase64 = (text: string): string => {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

const github = {
  search: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const query = asText(input.query).trim().slice(0, 200)
    if (!query) {
      return fail('Empty query', 'Error: query is required.')
    }
    const result = await callWithAuth(
      'github',
      `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&per_page=8`,
      {},
      context.signal
    )
    if (!result) {
      return notConnected('github', 'search')
    }
    if (result.status >= 400) {
      return httpError('github', result.status)
    }
    const items = (result.json as { items?: Record<string, unknown>[] } | null)?.items ?? []
    if (items.length === 0) {
      return { ok: true, summary: 'No repositories', output: `No GitHub repositories found for "${query}".` }
    }
    const output = items
      .map((item, index) => {
        const stars = typeof item.stargazers_count === 'number' ? ` · ${item.stargazers_count}★` : ''
        return `[${index + 1}] ${String(item.full_name ?? '')}${stars}\n${String(item.description ?? '').slice(0, 160)}\nURL: ${String(item.html_url ?? '')}`
      })
      .join('\n\n')
    return {
      ok: true,
      summary: `${items.length} repositories`,
      output: `GitHub repositories for "${query}":\n\n${output}`,
    }
  },

  read: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    // id بصيغة "owner/repo/path" أو رابط ملف GitHub
    const raw = asText(input.id).trim()
    const repo = asText(input.repo).trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '') ||
      raw.replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '')
    const path = asText(input.path).trim().replace(/^\.?\//, '') ||
      raw.replace(/^https?:\/\/github\.com\//i, '').split('/').slice(2).join('/')
    if (!repo || !path) {
      return fail('Missing arguments', 'Error: github read requires id as "owner/repo/path" (or repo + path).')
    }
    const result = await callWithAuth(
      'github',
      `https://api.github.com/repos/${repo}/contents/${encodeURI(path)}`,
      {},
      context.signal
    )
    if (!result) {
      return notConnected('github', 'read')
    }
    if (result.status >= 400) {
      return httpError('github', result.status)
    }
    const json = result.json as { content?: string; encoding?: string } | null
    if (!json?.content || json.encoding !== 'base64') {
      return {
        ok: false,
        summary: 'Not a file',
        output: `"${path}" in ${repo} is not a readable text file (directory or binary).`,
        reason: 'aborted',
      }
    }
    let text = ''
    try {
      text = atob(json.content.replace(/\n/g, ''))
    } catch {
      return fail('Decode failed', 'Could not decode the file content.')
    }
    return {
      ok: true,
      summary: `${repo}/${path}`,
      output: `Content of ${repo}/${path}:\n\n${text.slice(0, 12000)}`,
    }
  },

  list: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const raw = asText(input.id).trim() || asText(input.repo).trim()
    const repo = raw.replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '')
    const path = asText(input.path).trim().replace(/^\.?\//, '')
    if (!repo) {
      return fail('Missing repo', 'Error: github list requires id/repo as "owner/name" (optionally path).')
    }
    const url = `https://api.github.com/repos/${repo}/contents/${encodeURI(path || '')}`
    const result = await callWithAuth('github', url, {}, context.signal)
    if (!result) {
      return notConnected('github', 'list')
    }
    if (result.status >= 400) {
      return httpError('github', result.status)
    }
    const entries = (result.json as unknown) as
      | { name?: string; type?: string; path?: string }[]
      | { type?: string; message?: string }
      | null
    if (!Array.isArray(entries)) {
      return fail('Not a directory', `"${path || '/'}" in ${repo} is not a directory.`)
    }
    if (entries.length === 0) {
      return { ok: true, summary: 'Directory empty', output: `The directory "${path || '/'}" is empty.` }
    }
    const output = entries
      .map((entry, index) => `[${index + 1}] ${entry.type === 'dir' ? 'dir ' : 'file'} ${String(entry.path ?? '')}`)
      .join('\n')
    return {
      ok: true,
      summary: `${entries.length} entries`,
      output: `GitHub contents of ${repo}/${path || '/'}:\n${output}`,
    }
  },

  write: async (input: Record<string, unknown>, context: ToolContext, mode: 'create' | 'update'): Promise<ToolExecuteResult> => {
    const repo = asText(input.repo).trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '')
    const path = asText(input.path).trim().replace(/^\.?\//, '')
    const content = asText(input.content)
    const message = (asText(input.message).trim() || `Update ${path}`).slice(0, 200)
    const branch = asText(input.branch).trim()
    if (!repo || !path || !content) {
      return fail('Missing arguments', `Error: github ${mode} requires repo ("owner/name"), path and content.`)
    }
    let sha: string | undefined
    const existing = await callWithAuth(
      'github',
      `https://api.github.com/repos/${repo}/contents/${encodeURI(path)}${branch ? `?ref=${encodeURIComponent(branch)}` : ''}`,
      {},
      context.signal
    )
    if (existing && existing.status < 400) {
      const json = existing.json as { sha?: unknown; type?: unknown } | null
      if (json && typeof json.sha === 'string' && json.type === 'file') {
        sha = json.sha
      }
    }
    const result = await callWithAuth(
      'github',
      `https://api.github.com/repos/${repo}/contents/${encodeURI(path)}`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message,
          content: toBase64(content),
          ...(sha ? { sha } : {}),
          ...(branch ? { branch } : {}),
        }),
      },
      context.signal
    )
    if (!result) {
      return notConnected('github', mode)
    }
    if (result.status >= 400) {
      return httpError('github', result.status)
    }
    const json = result.json as { content?: { html_url?: unknown }; commit?: { sha?: unknown } } | null
    const commitSha = typeof json?.commit?.sha === 'string' ? json.commit.sha.slice(0, 12) : ''
    const fileUrl = typeof json?.content?.html_url === 'string' ? json.content.html_url : ''
    return {
      ok: true,
      summary: `${sha ? 'Updated' : 'Created'} ${repo}/${path}`,
      output: [
        `${sha ? 'Updated' : 'Created'} ${repo}/${path} on GitHub${branch ? ` (branch: ${branch})` : ''}.`,
        commitSha ? `Commit: ${commitSha}` : '',
        fileUrl ? `File URL: ${fileUrl}` : '',
        'Remote delivery is verified by this response (real commit returned by the GitHub API).',
      ]
        .filter(Boolean)
        .join('\n'),
    }
  },

  delete: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const repo = asText(input.repo).trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '')
    const path = asText(input.path).trim().replace(/^\.?\//, '')
    const message = (asText(input.message).trim() || `Delete ${path}`).slice(0, 200)
    if (!repo || !path) {
      return fail('Missing arguments', 'Error: github delete requires repo ("owner/name") and path.')
    }
    const existing = await callWithAuth(
      'github',
      `https://api.github.com/repos/${repo}/contents/${encodeURI(path)}`,
      {},
      context.signal
    )
    if (!existing) {
      return notConnected('github', 'delete')
    }
    if (existing.status >= 400) {
      return httpError('github', existing.status)
    }
    const json = existing.json as { sha?: unknown; type?: unknown } | null
    if (!json || typeof json.sha !== 'string' || json.type !== 'file') {
      return fail('Not a file', `"${path}" in ${repo} is not a deletable file.`)
    }
    const result = await callWithAuth(
      'github',
      `https://api.github.com/repos/${repo}/contents/${encodeURI(path)}`,
      {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, sha: json.sha }),
      },
      context.signal
    )
    if (!result) {
      return notConnected('github', 'delete')
    }
    if (result.status >= 400) {
      return httpError('github', result.status)
    }
    return {
      ok: true,
      summary: `Deleted ${repo}/${path}`,
      output: `Deleted ${repo}/${path} from GitHub (real commit created by the API). This is irreversible on git history level.`,
    }
  },
}

// ---------------------------------------------------------------------------
// Notion
// ---------------------------------------------------------------------------

const notion = {
  search: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const query = asText(input.query).trim().slice(0, 200)
    if (!query) {
      return fail('Empty query', 'Error: query is required.')
    }
    const result = await callWithAuth(
      'notion',
      'https://api.notion.com/v1/search',
      {
        method: 'POST',
        headers: { 'notion-version': '2022-06-28', 'content-type': 'application/json' },
        body: JSON.stringify({ query, page_size: 8 }),
      },
      context.signal
    )
    if (!result) {
      return notConnected('notion', 'search')
    }
    if (result.status >= 400) {
      return httpError('notion', result.status)
    }
    const results = (result.json as { results?: Record<string, unknown>[] } | null)?.results ?? []
    if (results.length === 0) {
      return { ok: true, summary: 'No pages', output: `No Notion pages found for "${query}".` }
    }
    const output = results
      .map((page, index) => {
        const properties = page.properties as Record<string, unknown> | undefined
        const titleProp = Object.values(properties ?? {}).find(
          (value) => (value as { type?: string })?.type === 'title'
        ) as { title?: { plain_text?: string }[] } | undefined
        const title = titleProp?.title?.map((part) => part.plain_text).join('') ?? 'Untitled'
        return `[${index + 1}] ${title}\nid: ${String(page.id ?? '')}\nURL: ${String(page.url ?? '')}`
      })
      .join('\n\n')
    return { ok: true, summary: `${results.length} pages`, output: `Notion pages for "${query}":\n\n${output}` }
  },

  read: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const pageId = asText(input.id).trim()
    if (!pageId) {
      return fail('Missing page id', 'Error: id (the Notion page id) is required.')
    }
    const blocks = await callWithAuth(
      'notion',
      `https://api.notion.com/v1/blocks/${encodeURIComponent(pageId)}/children?page_size=60`,
      { headers: { 'notion-version': '2022-06-28' } },
      context.signal
    )
    if (!blocks) {
      return notConnected('notion', 'read')
    }
    if (blocks.status >= 400) {
      return httpError('notion', blocks.status)
    }
    const results = (blocks.json as { results?: Record<string, unknown>[] } | null)?.results ?? []
    const lines: string[] = []
    const collect = (block: Record<string, unknown>): void => {
      const type = String(block.type ?? '')
      const payload = (block[type] ?? {}) as { rich_text?: { plain_text?: string }[] }
      const text = (payload?.rich_text ?? []).map((part) => part.plain_text ?? '').join('')
      if (text) {
        lines.push(type.startsWith('heading') ? `## ${text}` : type === 'bulleted_list_item' ? `- ${text}` : text)
      }
    }
    results.forEach((block) => collect(block))
    if (lines.length === 0) {
      return { ok: true, summary: 'Page empty', output: `The page ${pageId} has no readable text blocks.` }
    }
    return {
      ok: true,
      summary: `Read ${pageId}`,
      output: `Notion page ${pageId} content:\n\n${lines.join('\n').slice(0, 12000)}`,
    }
  },

  create: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const title = asText(input.name).trim().slice(0, 120)
    const content = asText(input.content).trim()
    const parentId = asText(input.id).trim()
    if (!title || !content) {
      return fail('Missing arguments', 'Error: notion create requires "name" (title) and "content" (page text).')
    }
    const paragraphs = content
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 20)
      .map((line) => ({
        object: 'block',
        type: 'paragraph',
        paragraph: { rich_text: [{ type: 'text', text: { content: line.slice(0, 1800) } }] },
      }))
    const result = await callWithAuth(
      'notion',
      'https://api.notion.com/v1/pages',
      {
        method: 'POST',
        headers: { 'notion-version': '2022-06-28', 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(parentId ? { parent: { page_id: parentId } } : {}),
          properties: {
            title: { title: [{ text: { content: title } }] },
          },
          children: paragraphs,
        }),
      },
      context.signal
    )
    if (!result) {
      return notConnected('notion', 'create')
    }
    if (result.status >= 400) {
      return httpError('notion', result.status)
    }
    const json = result.json as { id?: string; url?: string } | null
    return {
      ok: true,
      summary: `Created page "${title}"`,
      output: `Notion page "${title}" was created${json?.url ? ` at ${json.url}` : ''}${parentId ? ` under ${parentId}` : ' (top level of the workspace)'}. Confirmed by the Notion API response.`,
    }
  },
}

// ---------------------------------------------------------------------------
// OneDrive
// ---------------------------------------------------------------------------

const onedrive = {
  search: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const query = asText(input.query).trim().slice(0, 120)
    if (!query) {
      return fail('Empty query', 'Error: query is required.')
    }
    const escaped = query.replace(/['\\]/g, '\\$&')
    const result = await callWithAuth(
      'onedrive',
      `https://graph.microsoft.com/v1.0/me/drive/root/search(q='${escaped}')`,
      {},
      context.signal
    )
    if (!result) {
      return notConnected('onedrive', 'search')
    }
    if (result.status >= 400) {
      return httpError('onedrive', result.status)
    }
    const values = (result.json as { value?: Record<string, unknown>[] } | null)?.value ?? []
    if (values.length === 0) {
      return { ok: true, summary: 'No files', output: `No OneDrive files found for "${query}".` }
    }
    const output = values
      .map((file, index) => `[${index + 1}] ${String(file.name ?? '')} (id: ${String(file.id ?? '')})`)
      .join('\n')
    return {
      ok: true,
      summary: `${values.length} files`,
      output: `OneDrive files for "${query}" (read one with the read tool and its id):\n${output}`,
    }
  },

  read: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const itemId = asText(input.id).trim()
    if (!itemId) {
      return fail('Missing item id', 'Error: id (the OneDrive item id or graph.microsoft.com item URL) is required.')
    }
    const itemPath = /^https:\/\/graph\.microsoft\.com\//i.test(itemId)
      ? itemId
      : `https://graph.microsoft.com/v1.0/me/drive/items/${itemId}`
    const token = localToken('onedrive')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12_000)
    const onAbort = () => controller.abort()
    context.signal.addEventListener('abort', onAbort, { once: true })
    try {
      let response: Response | null = null
      if (token) {
        response = await fetch(`${itemPath}/content`, {
          headers: { authorization: `Bearer ${token}` },
          signal: controller.signal,
        })
      } else if (await serverProxyAvailable()) {
        response = await fetch(`${PLUGIN_SERVER}/proxy`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            app: 'onedrive',
            url: `${itemPath}/content`,
            init: { headers: { accept: 'text/plain' } },
          }),
          signal: controller.signal,
        })
      } else {
        return notConnected('onedrive', 'read')
      }
      if (!response.ok) {
        return httpError('onedrive', response.status)
      }
      const text = await response.text()
      return {
        ok: true,
        summary: 'File read',
        output: `OneDrive file content:\n\n${text.slice(0, 12000)}`,
      }
    } catch {
      return networkError('onedrive')
    } finally {
      clearTimeout(timer)
      context.signal.removeEventListener('abort', onAbort)
    }
  },

  list: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const path = asText(input.path).trim().replace(/^\/+/, '')
    const url = path
      ? `https://graph.microsoft.com/v1.0/me/drive/root:/${encodeURI(path)}:/children`
      : 'https://graph.microsoft.com/v1.0/me/drive/root/children'
    const result = await callWithAuth('onedrive', url, {}, context.signal)
    if (!result) {
      return notConnected('onedrive', 'list')
    }
    if (result.status >= 400) {
      return httpError('onedrive', result.status)
    }
    const values = (result.json as { value?: Record<string, unknown>[] } | null)?.value ?? []
    if (values.length === 0) {
      return { ok: true, summary: 'Folder empty', output: 'The folder is empty.' }
    }
    const output = values
      .map((file, index) => `[${index + 1}] ${String(file.name ?? '')} (id: ${String(file.id ?? '')})`)
      .join('\n')
    return { ok: true, summary: `${values.length} items`, output: `OneDrive items:\n${output}` }
  },

  upload: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const name = asText(input.name).trim().slice(0, 120)
    const content = asText(input.content)
    const path = asText(input.path).trim().replace(/^\/+/, '')
    if (!name || !content) {
      return fail('Missing arguments', 'Error: onedrive upload requires "name" and "content".')
    }
    const url = path
      ? `https://graph.microsoft.com/v1.0/me/drive/root:/${encodeURI(path)}/${encodeURIComponent(name)}:/content`
      : `https://graph.microsoft.com/v1.0/me/drive/root:/${encodeURIComponent(name)}:/content`
    const result = await callWithAuth(
      'onedrive',
      url,
      {
        method: 'PUT',
        headers: { 'content-type': 'text/plain' },
        body: content,
      },
      context.signal
    )
    if (!result) {
      return notConnected('onedrive', 'upload')
    }
    if (result.status >= 400) {
      return httpError('onedrive', result.status)
    }
    const json = result.json as { id?: string; name?: string } | null
    return {
      ok: true,
      summary: `Uploaded ${json?.name ?? name}`,
      output: `Uploaded "${json?.name ?? name}" to OneDrive${json?.id ? ` (item id: ${json.id})` : ''}. Confirmed by the Graph API response.`,
    }
  },
}

// ---------------------------------------------------------------------------
// Slack
// ---------------------------------------------------------------------------

const slack = {
  search: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const query = asText(input.query).trim().slice(0, 160)
    if (!query) {
      return fail('Empty query', 'Error: query is required.')
    }
    const result = await callWithAuth(
      'slack',
      `https://slack.com/api/search.messages?query=${encodeURIComponent(query)}&count=8`,
      {},
      context.signal
    )
    if (!result) {
      return notConnected('slack', 'search')
    }
    if (result.status >= 400) {
      return httpError('slack', result.status)
    }
    const json = result.json as { ok?: boolean; messages?: { matches?: Record<string, unknown>[] } } | null
    if (!json?.ok) {
      return {
        ok: false,
        summary: 'Slack API error',
        output: 'Slack API returned an error (missing scope or token type). No data was read.',
        reason: 'provider_error',
      }
    }
    const matches = json.messages?.matches ?? []
    if (matches.length === 0) {
      return { ok: true, summary: 'No messages', output: `No Slack messages found for "${query}".` }
    }
    const output = matches
      .map((match, index) => {
        const channel = (match.channel as { name?: string } | undefined)?.name ?? ''
        return `[${index + 1}] #${channel}: ${String(match.text ?? '').slice(0, 240)}\n${String(match.permalink ?? '')}`
      })
      .join('\n\n')
    return { ok: true, summary: `${matches.length} messages`, output: `Slack messages for "${query}":\n\n${output}` }
  },

  list: async (_input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const result = await callWithAuth(
      'slack',
      'https://slack.com/api/conversations.list?types=public_channel&limit=50',
      {},
      context.signal
    )
    if (!result) {
      return notConnected('slack', 'list')
    }
    if (result.status >= 400) {
      return httpError('slack', result.status)
    }
    const json = result.json as { ok?: boolean; channels?: { id?: string; name?: string; is_member?: boolean }[] } | null
    if (!json?.ok) {
      return {
        ok: false,
        summary: 'Slack API error',
        output: 'Slack API returned an error (missing scope). No data was read.',
        reason: 'provider_error',
      }
    }
    const channels = json.channels ?? []
    if (channels.length === 0) {
      return { ok: true, summary: 'No channels', output: 'No Slack channels visible to this token.' }
    }
    const output = channels
      .map((channel, index) => `[${index + 1}] #${String(channel.name ?? '')} (id: ${String(channel.id ?? '')})`)
      .join('\n')
    return {
      ok: true,
      summary: `${channels.length} channels`,
      output: `Slack channels (use the channel name or id in send_message):\n${output}`,
    }
  },

  send: async (input: Record<string, unknown>, context: ToolContext): Promise<ToolExecuteResult> => {
    const channel = asText(input.channel).trim()
    const text = asText(input.text).trim() || asText(input.body).trim()
    if (!channel || !text) {
      return fail('Missing arguments', 'Error: slack send_message requires "channel" (name or id) and "text".')
    }
    const result = await callWithAuth(
      'slack',
      'https://slack.com/api/chat.postMessage',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel, text: text.slice(0, 3500) }),
      },
      context.signal
    )
    if (!result) {
      return notConnected('slack', 'send_message')
    }
    if (result.status >= 400) {
      return httpError('slack', result.status)
    }
    const json = result.json as { ok?: boolean; error?: string; ts?: string } | null
    if (!json?.ok) {
      return {
        ok: false,
        summary: 'Slack refused the message',
        output: `Slack API refused the message${json?.error ? ` (${json.error})` : ''} — often the bot is not in that channel. Nothing was sent.`,
        reason: 'provider_error',
      }
    }
    return {
      ok: true,
      summary: `Message sent to #${channel}`,
      output: `Slack message sent to #${channel} (ts: ${json.ts ?? ''}). Confirmed by the Slack API response.`,
    }
  },
}

// ---------------------------------------------------------------------------
// جدول المحولات: الفعل → المصادر الداعمة فعليًا
// ---------------------------------------------------------------------------

export type ServiceVerb = 'search' | 'read' | 'list' | 'create' | 'update' | 'delete' | 'upload' | 'send_message'

export type AdapterContext = ToolContext

export const SERVICE_ADAPTERS: Record<
  ServiceVerb,
  Partial<Record<ServiceSource, (input: Record<string, unknown>, context: AdapterContext) => Promise<ToolExecuteResult>>>
> = {
  search: {
    gmail: gmail.search,
    gdrive: gdrive.search,
    github: github.search,
    notion: notion.search,
    onedrive: onedrive.search,
    slack: slack.search,
  },
  read: {
    gmail: gmail.read,
    gdrive: gdrive.read,
    github: github.read,
    notion: notion.read,
    onedrive: onedrive.read,
  },
  list: {
    gdrive: gdrive.list,
    github: github.list,
    onedrive: onedrive.list,
    slack: slack.list,
  },
  create: {
    github: (input, context) => github.write(input, context, 'create'),
    notion: notion.create,
  },
  update: {
    github: (input, context) => github.write(input, context, 'update'),
    gdrive: gdrive.update,
  },
  delete: {
    gmail: gmail.delete,
    gdrive: gdrive.delete,
    github: github.delete,
  },
  upload: {
    gdrive: gdrive.upload,
    onedrive: onedrive.upload,
  },
  send_message: {
    gmail: gmail.send,
    slack: slack.send,
  },
}

export const sourcesForVerb = (verb: ServiceVerb): ServiceSource[] =>
  Object.keys(SERVICE_ADAPTERS[verb]) as ServiceSource[]

export const runServiceVerb = async (
  verb: ServiceVerb,
  input: Record<string, unknown>,
  context: AdapterContext
): Promise<ToolExecuteResult> => {
  const source = String(input.source ?? '').trim() as ServiceSource
  const adapter = SERVICE_ADAPTERS[verb][source]
  if (!adapter) {
    const supported = sourcesForVerb(verb).join(', ')
    return {
      ok: false,
      summary: 'Unsupported source',
      output: `Source "${String(input.source ?? '')}" is not supported for ${verb}. Supported sources: ${supported}.`,
      reason: 'aborted',
    }
  }
  if (!isSourceConnected(source)) {
    return notConnected(source, verb)
  }
  return adapter(input, context)
}
