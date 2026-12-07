/**
 * Plugin Runtime —— 插件工具运行时（v9.0 Plugin Center 的会话侧）。
 *
 * 每个已连接服务（ConnectionApp）暴露为真实工具，注入与内置工具同一条
 * Agent 工具管线：Chat 与 Agent 两个引擎都能调用同一批插件工具。
 *
 * 七件套架构（每个插件）：
 * 1. Connector Adapter —— 本文件里的 API 调用实现（真实 HTTP，CORS 友好的官方 API）；
 * 2. Authentication Handler —— 凭据来自 Integrations store（本机令牌）或本地 plugin server（OAuth 令牌）；
 * 3. Tool Definitions —— PLUGIN_TOOLS 里的 OpenAI function specs；
 * 4. Permission Scopes —— 服务真实 scope（连接前在 Plugin Center 展示，见 appConnections.ts）；
 * 5. Error Handling —— 401/403/网络阻断如实回报，不伪造成功；
 * 6. Token Refresh —— PAT 不刷新；OAuth 令牌由 backend/plugin_server.py 自动刷新（前端不接触令牌）；
 * 7. Disconnect Handling —— 断开时移除凭据并停用工具（Plugin Center 负责）。
 *
 * 安全要点：访问令牌只存在本机（或本地服务器），绝不渲染到界面；
 * 未连接时返回授权请求（authRequest），由消息流渲染「连接 {App}」卡片。
 */

import type { ToolExecuteResult } from './tools.js'
import type { OpenAIToolSpec } from '../api/openai.js'
import type { ConnectionApp } from '../integrations/appConnections.js'
import type { PluginToolName } from './types.js'
import { useIntegrations } from '../integrations/store.js'

export type PluginToolContext = {
  signal: AbortSignal
}

type PluginToolDef = {
  name: string
  app: ConnectionApp
  spec: OpenAIToolSpec
  run: (input: Record<string, unknown>, context: PluginToolContext) => Promise<ToolExecuteResult>
}

// ---------- 凭据（Authentication Handler） ----------

/** 本机保存的连接令牌（PAT）；无连接返回 null */
const localToken = (app: ConnectionApp): string | null => {
  const entry = useIntegrations.getState().appConnections.find((item) => item.app === app)
  return entry && entry.token.length > 0 ? entry.token : null
}

/** 本地插件服务器（backend/plugin_server.py）的 OAuth 令牌代理：优先本机 PAT，其次服务器 */
const PLUGIN_SERVER = 'http://127.0.0.1:8765'

// v1.6.0（L5）：健康探测缓存 —— 旧实现每个未认证插件调用都发一次 900ms 超时的
// /health 探测（同一轮多个插件工具 = 重复等待）。60s TTL：失败快速可重试，
// 成功则在窗口内零延迟。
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

/** 经本地服务器代理调用（OAuth 令牌只留在服务器端，前端不接触） */
const proxyJson = async (
  app: ConnectionApp,
  url: string,
  init: RequestInit,
  signal: AbortSignal
): Promise<{ status: number; json: unknown | null }> => {
  const response = await fetch(`${PLUGIN_SERVER}/proxy`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ app, url, init }),
    signal,
  })
  const envelope = (await response.json().catch(() => null)) as
    | { status?: number; json?: unknown; text?: unknown }
    | null
  // v1.6.0（根修 M3 收尾）：代理对非 JSON 目标（text/plain 等）在后端 envelope.text
  // 里回传原文 —— 旧实现只取 .json（null），Drive 文本文件经代理路径同样误报「二进制」。
  const inner =
    envelope?.json ??
    (typeof envelope?.text === 'string' && envelope.text.length > 0 ? envelope.text : null)
  return { status: response.status, json: inner ?? envelope }
}

const requestJson = async (
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  timeout = 12_000
): Promise<{ status: number; json: unknown | null }> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  const onAbort = () => controller.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, mode: 'cors' })
    // v1.6.0（根修 M3）：text/plain 回落 —— Drive ?alt=media 对普通文本文件返回
    // text/plain，旧实现 response.json() 解析失败落 null → 上层误报「二进制文件」。
    // 现在先读文本再尝试 JSON 解析（失败时保留原文）。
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

// ---------- 错误与授权请求（Error Handling） ----------

const APP_LABEL: Record<ConnectionApp, string> = {
  gmail: 'Gmail',
  gdrive: 'Google Drive',
  gcal: 'Google Calendar',
  github: 'GitHub',
  slack: 'Slack',
  discord: 'Discord',
  notion: 'Notion',
  linear: 'Linear',
  dropbox: 'Dropbox',
  jira: 'Jira',
  claude: 'Claude',
  gitlab: 'GitLab',
  figma: 'Figma',
  huggingface: 'Hugging Face',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  onedrive: 'OneDrive',
}

/** 未连接：如实返回 + 授权请求卡片（绝不假装成功） */
const notConnected = (app: ConnectionApp, tool: string): ToolExecuteResult => ({
  ok: false,
  summary: `${APP_LABEL[app]} not connected`,
  output: `The ${APP_LABEL[app]} account is NOT connected, so this action was not performed. Tell the user honestly that ${APP_LABEL[app]} needs to be connected first (Plugins page → Connect), and that a connect card is shown in the chat. Do not claim any result.`,
  reason: 'aborted',
  authRequest: { app, tool },
})

/** HTTP 状态 → 如实错误说明 */
const httpError = (app: ConnectionApp, status: number): ToolExecuteResult => ({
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

const networkError = (app: ConnectionApp): ToolExecuteResult => ({
  ok: false,
  summary: `${APP_LABEL[app]} unreachable`,
  output: `Could not reach ${APP_LABEL[app]} (network blocked or offline). No data was read. Say so honestly.`,
  reason: 'network_error',
})

const asText = (value: unknown): string => (typeof value === 'string' ? value : '')

// ---------- Connector Adapters（真实 API 调用） ----------

/** 带凭据的 JSON 请求：本机 PAT 直连；无 PAT 但本地服务器在线时走代理 */
const callWithAuth = async (
  app: ConnectionApp,
  url: string,
  init: RequestInit,
  signal: AbortSignal
): Promise<{ status: number; json: unknown | null } | null> => {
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

const githubSearch = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const query = asText(input.query).trim().slice(0, 200)
  if (!query) {
    return { ok: false, summary: 'Empty query', output: 'Error: empty query', reason: 'aborted' }
  }
  const result = await callWithAuth(
    'github',
    `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&per_page=8`,
    {},
    context.signal
  )
  if (!result) {
    return notConnected('github', 'github_search')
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
}

const githubReadFile = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const repo = asText(input.repo).replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '')
  const path = asText(input.path).replace(/^\.?\//, '')
  if (!repo || !path) {
    return {
      ok: false,
      summary: 'Missing repo or path',
      output: 'Error: both repo ("owner/name") and path are required.',
      reason: 'aborted',
    }
  }
  const result = await callWithAuth(
    'github',
    `https://api.github.com/repos/${repo}/contents/${path}`,
    {},
    context.signal
  )
  if (!result) {
    return notConnected('github', 'github_read_file')
  }
  if (result.status >= 400) {
    return httpError('github', result.status)
  }
  const json = result.json as { content?: string; encoding?: string; size?: number } | null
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
    return { ok: false, summary: 'Decode failed', output: 'Could not decode the file content.', reason: 'aborted' }
  }
  return {
    ok: true,
    summary: `${repo}/${path}`,
    output: `Content of ${repo}/${path}:\n\n${text.slice(0, 12000)}`,
  }
}

// ---------- v1.18.4.1 (GitHub root-cause repair): الكتابة المُوثّقة ----------
// الجذر المُثبت من الاختبار اليدوي: الموديل حاول إنشاء git tree عبر
// api_request (لا يدعم أي ترويسة Authorization) → GitHub ردّ 401، ثم سقط
// التعافي إلى أوامر Terminal اليدوية. المسار الصحيح: نفس اتصال GitHub
// الموثّق (callWithAuth) — بلا نظام اعتماد ثانٍ وبلا مفاتيح في الكود.
const githubWriteFile = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const repo = asText(input.repo).replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '')
  const path = asText(input.path).replace(/^\.?\//, '')
  const content = asText(input.content)
  const message = (asText(input.message).trim() || `Update ${path}`).slice(0, 200)
  const branch = asText(input.branch).trim()
  if (!repo || !path || !content) {
    return {
      ok: false,
      summary: 'Missing arguments',
      output: 'Error: github_write_file requires repo ("owner/name"), path and content.',
      reason: 'aborted',
    }
  }
  // sha الملف الحقيقي مطلوب للتحديث (GitHub Contents API)؛ الإنشاء الجديد بلا sha.
  // جلب sha بطلب قراءة عبر نفس المسار الموثّق — لا مسار اعتماد موازٍ.
  let sha: string | undefined
  const existing = await callWithAuth('github', `https://api.github.com/repos/${repo}/contents/${encodeURI(path)}${branch ? `?ref=${encodeURIComponent(branch)}` : ''}`, {}, context.signal)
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
        // UTF-8 → base64 صحيح (بدون unescape المهجور): TextEncoder ثم ثنائي نصّي
        content: (() => {
          const bytes = new TextEncoder().encode(content)
          let binary = ''
          for (const byte of bytes) {
            binary += String.fromCharCode(byte)
          }
          return btoa(binary)
        })(),
        ...(sha ? { sha } : {}),
        ...(branch ? { branch } : {}),
      }),
    },
    context.signal
  )
  if (!result) {
    return notConnected('github', 'github_write_file')
  }
  if (result.status >= 400) {
    return httpError('github', result.status)
  }
  const json = result.json as { content?: { html_url?: unknown; sha?: unknown }; commit?: { sha?: unknown } } | null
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
    ].filter(Boolean).join('\n'),
  }
}

const gdriveSearch = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const query = asText(input.query).trim().slice(0, 120)
  if (!query) {
    return { ok: false, summary: 'Empty query', output: 'Error: empty query', reason: 'aborted' }
  }
  const escaped = query.replace(/['\\]/g, '\\$&')
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
    `fullText contains '${escaped}' and trashed = false`
  )}&fields=files(id,name,mimeType,modifiedTime)&pageSize=10`
  const result = await callWithAuth('gdrive', url, {}, context.signal)
  if (!result) {
    return notConnected('gdrive', 'gdrive_search')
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
    output: `Google Drive files for "${query}" (use gdrive_read_file with the id):\n${output}`,
  }
}

const gdriveReadFile = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const fileId = asText(input.file_id).trim()
  if (!fileId) {
    return { ok: false, summary: 'Missing file id', output: 'Error: file_id is required.', reason: 'aborted' }
  }
  // 纯文本直接取内容；Google Docs 导出为纯文本
  const direct = await callWithAuth(
    'gdrive',
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    {},
    context.signal
  )
  if (!direct) {
    return notConnected('gdrive', 'gdrive_read_file')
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
    return notConnected('gdrive', 'gdrive_read_file')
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
}

const gmailSearch = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const query = asText(input.query).trim().slice(0, 160)
  if (!query) {
    return { ok: false, summary: 'Empty query', output: 'Error: empty query', reason: 'aborted' }
  }
  const list = await callWithAuth(
    'gmail',
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(query)}&maxResults=6`,
    {},
    context.signal
  )
  if (!list) {
    return notConnected('gmail', 'gmail_search')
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
      lines.push(`[${index + 1}] ${subject}\nFrom: ${from}\n${String(json?.snippet ?? '').slice(0, 220)}`)
    }
  }
  return {
    ok: true,
    summary: `${messages.length} messages`,
    output: `Gmail messages for "${query}":\n\n${lines.join('\n\n')}`,
  }
}

const gmailRead = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const messageId = asText(input.message_id).trim()
  if (!messageId) {
    return { ok: false, summary: 'Missing message id', output: 'Error: message_id is required.', reason: 'aborted' }
  }
  const result = await callWithAuth(
    'gmail',
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}`,
    {},
    context.signal
  )
  if (!result) {
    return notConnected('gmail', 'gmail_read')
  }
  if (result.status >= 400) {
    return httpError('gmail', result.status)
  }
  const payload = (result.json as { snippet?: string } | null)?.snippet ?? ''
  return {
    ok: true,
    summary: `Read message`,
    output: `Gmail message ${messageId} (snippet):\n\n${String(payload).slice(0, 6000)}`,
  }
}

const notionSearch = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const query = asText(input.query).trim().slice(0, 200)
  if (!query) {
    return { ok: false, summary: 'Empty query', output: 'Error: empty query', reason: 'aborted' }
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
    return notConnected('notion', 'notion_search')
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
      return `[${index + 1}] ${title}\nURL: ${String(page.url ?? '')}`
    })
    .join('\n\n')
  return { ok: true, summary: `${results.length} pages`, output: `Notion pages for "${query}":\n\n${output}` }
}

const onedriveSearch = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const query = asText(input.query).trim().slice(0, 120)
  if (!query) {
    return { ok: false, summary: 'Empty query', output: 'Error: empty query', reason: 'aborted' }
  }
  const escaped = query.replace(/['\\]/g, '\\$&')
  const result = await callWithAuth(
    'onedrive',
    `https://graph.microsoft.com/v1.0/me/drive/root/search(q='${escaped}')`,
    {},
    context.signal
  )
  if (!result) {
    return notConnected('onedrive', 'onedrive_search')
  }
  if (result.status >= 400) {
    return httpError('onedrive', result.status)
  }
  const values = (result.json as { value?: Record<string, unknown>[] } | null)?.value ?? []
  if (values.length === 0) {
    return { ok: true, summary: 'No files', output: `No OneDrive files found for "${query}".` }
  }
  const output = values
    .map((file, index) => `[${index + 1}] ${String(file.name ?? '')} (${String(file.webUrl ?? '')})`)
    .join('\n')
  return {
    ok: true,
    summary: `${values.length} files`,
    output: `OneDrive files for "${query}" (use onedrive_read with the download URL):\n${output}`,
  }
}

const onedriveRead = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const url = asText(input.url).trim()
  if (!/^https:\/\/graph\.microsoft\.com\//i.test(url)) {
    return {
      ok: false,
      summary: 'Invalid URL',
      output: 'Error: url must be a graph.microsoft.com drive-item URL.',
      reason: 'aborted',
    }
  }
  const token = localToken('onedrive')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12_000)
  const onAbort = () => controller.abort()
  context.signal.addEventListener('abort', onAbort, { once: true })
  try {
    let response: Response | null = null
    if (token) {
      response = await fetch(`${url}/content`, {
        headers: { authorization: `Bearer ${token}` },
        signal: controller.signal,
      })
    } else if (await serverProxyAvailable()) {
      response = await fetch(`${PLUGIN_SERVER}/proxy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          app: 'onedrive',
          url: `${url}/content`,
          init: { headers: { accept: 'text/plain' } },
        }),
        signal: controller.signal,
      })
    } else {
      return notConnected('onedrive', 'onedrive_read')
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
}

const slackSearch = async (
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const query = asText(input.query).trim().slice(0, 160)
  if (!query) {
    return { ok: false, summary: 'Empty query', output: 'Error: empty query', reason: 'aborted' }
  }
  const result = await callWithAuth(
    'slack',
    `https://slack.com/api/search.messages?query=${encodeURIComponent(query)}&count=8`,
    {},
    context.signal
  )
  if (!result) {
    return notConnected('slack', 'slack_search')
  }
  if (result.status >= 400) {
    return httpError('slack', result.status)
  }
  const json = result.json as { ok?: boolean; messages?: { matches?: Record<string, unknown>[] } } | null
  if (!json?.ok) {
    return {
      ok: false,
      summary: 'Slack API error',
      output: `Slack API returned an error (missing scope or token type). No data was read.`,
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
}

// ---------- Tool Definitions ----------

export const PLUGIN_TOOLS: PluginToolDef[] = [
  {
    name: 'github_search',
    app: 'github',
    spec: {
      type: 'function',
      function: {
        name: 'github_search',
        description:
          'Search GitHub repositories by keyword (stars-sorted). Requires the GitHub plugin to be connected.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'Search keywords' } },
          required: ['query'],
        },
      },
    },
    run: githubSearch,
  },
  {
    name: 'github_read_file',
    app: 'github',
    spec: {
      type: 'function',
      function: {
        name: 'github_read_file',
        description:
          'Read a text file from a public or accessible GitHub repository. Requires the GitHub plugin.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'Repository as "owner/name"' },
            path: { type: 'string', description: 'File path inside the repository' },
          },
          required: ['repo', 'path'],
        },
      },
    },
    run: githubReadFile,
  },
  {
    name: 'github_write_file',
    app: 'github',
    spec: {
      type: 'function',
      function: {
        name: 'github_write_file',
        description:
          'Create or update a single file in the connected GitHub account\'s repository (real commit via the GitHub Contents API, authenticated with the connected token). Updating an existing file fetches its current sha first. Use this for GitHub delivery instead of raw api_request — api_request cannot authenticate.',
        parameters: {
          type: 'object',
          properties: {
            repo: { type: 'string', description: 'Repository as "owner/name" (must be accessible by the connected account)' },
            path: { type: 'string', description: 'File path inside the repository, e.g. "src/index.html"' },
            content: { type: 'string', description: 'Full file content (UTF-8 text)' },
            message: { type: 'string', description: 'Commit message' },
            branch: { type: 'string', description: 'Target branch (default: the repository default branch)' },
          },
          required: ['repo', 'path', 'content'],
        },
      },
    },
    run: githubWriteFile,
  },
  {
    name: 'gdrive_search',
    app: 'gdrive',
    spec: {
      type: 'function',
      function: {
        name: 'gdrive_search',
        description:
          'Search the connected Google Drive for files by content or name. Requires the Google Drive plugin.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'Search terms' } },
          required: ['query'],
        },
      },
    },
    run: gdriveSearch,
  },
  {
    name: 'gdrive_read_file',
    app: 'gdrive',
    spec: {
      type: 'function',
      function: {
        name: 'gdrive_read_file',
        description:
          'Read the text content of a Google Drive file by its id (Google Docs are exported as plain text). Requires the Google Drive plugin.',
        parameters: {
          type: 'object',
          properties: { file_id: { type: 'string', description: 'Drive file id from gdrive_search' } },
          required: ['file_id'],
        },
      },
    },
    run: gdriveReadFile,
  },
  {
    name: 'gmail_search',
    app: 'gmail',
    spec: {
      type: 'function',
      function: {
        name: 'gmail_search',
        description:
          'Search the connected Gmail mailbox (same syntax as Gmail search, e.g. "from:alice invoice"). Requires the Gmail plugin.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'Gmail search query' } },
          required: ['query'],
        },
      },
    },
    run: gmailSearch,
  },
  {
    name: 'gmail_read',
    app: 'gmail',
    spec: {
      type: 'function',
      function: {
        name: 'gmail_read',
        description: 'Read a Gmail message snippet by message id. Requires the Gmail plugin.',
        parameters: {
          type: 'object',
          properties: { message_id: { type: 'string', description: 'Message id from gmail_search' } },
          required: ['message_id'],
        },
      },
    },
    run: gmailRead,
  },
  {
    name: 'notion_search',
    app: 'notion',
    spec: {
      type: 'function',
      function: {
        name: 'notion_search',
        description:
          'Search pages and databases in the connected Notion workspace. Requires the Notion plugin.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'Search terms' } },
          required: ['query'],
        },
      },
    },
    run: notionSearch,
  },
  {
    name: 'onedrive_search',
    app: 'onedrive',
    spec: {
      type: 'function',
      function: {
        name: 'onedrive_search',
        description:
          'Search the connected OneDrive for files by name or content. Requires the OneDrive plugin.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'Search terms' } },
          required: ['query'],
        },
      },
    },
    run: onedriveSearch,
  },
  {
    name: 'onedrive_read',
    app: 'onedrive',
    spec: {
      type: 'function',
      function: {
        name: 'onedrive_read',
        description:
          'Read the text content of a OneDrive file by its graph.microsoft.com item URL. Requires the OneDrive plugin.',
        parameters: {
          type: 'object',
          properties: { url: { type: 'string', description: 'Drive item URL from onedrive_search' } },
          required: ['url'],
        },
      },
    },
    run: onedriveRead,
  },
  {
    name: 'slack_search',
    app: 'slack',
    spec: {
      type: 'function',
      function: {
        name: 'slack_search',
        description:
          'Search messages in the connected Slack workspace. Requires the Slack plugin with search:read.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'Search terms' } },
          required: ['query'],
        },
      },
    },
    run: slackSearch,
  },
]

const PLUGIN_TOOL_MAP = new Map(PLUGIN_TOOLS.map((tool) => [tool.name, tool]))

// ---------- v1.24.0（PHASE 4 · 逐动作能力分级 —— 取代「插件一律 allow」的旧根因） ----------
// 旧根因：stream.ts 曾对每个插件工具硬编码 { enabled:true, permission:'allow' }，
// 导致 github_write_file（真实外仓提交）在 Standard 模式下静默执行，与内置工具
// 的逐工具策略不对称。现在按动作后果显式分级（可测试的单一真源）：
// - read            ：纯读（搜索 / 读取）—— Standard 下直接执行（与旧行为一致）；
// - external_write  ：对外可见的写操作（提交到外部仓库）—— Standard 下必须审批；
// - messaging_send  ：发送消息（外发可见）—— 审批；
// - destructive     ：删除 / 不可逆 —— 审批；
// - admin           ：账号级管理操作 —— 审批。
// 统一权限阶梯仍在上层裁决：Read Only 阻断全部插件工具（不在 READONLY_TOOLS），
// Full Access 自动放行 ask（deny 永远仍被拒绝）。断开 / 停用的连接 → enabled=false
// （权限层如实阻断，而不是注定失败的 HTTP 调用）。
export type PluginToolCapability = 'read' | 'external_write' | 'messaging_send' | 'destructive' | 'admin'

export const PLUGIN_TOOL_CAPABILITY: Record<PluginToolName, PluginToolCapability> = {
  github_search: 'read',
  github_read_file: 'read',
  github_write_file: 'external_write',
  gdrive_search: 'read',
  gdrive_read_file: 'read',
  gmail_search: 'read',
  gmail_read: 'read',
  notion_search: 'read',
  onedrive_search: 'read',
  onedrive_read: 'read',
  slack_search: 'read',
}

/** 需要审批的能力集合（非 read 一律 ask —— 后果性动作不静默） */
const CAPABILITIES_REQUIRING_APPROVAL: ReadonlySet<PluginToolCapability> = new Set([
  'external_write',
  'messaging_send',
  'destructive',
  'admin',
])

/**
 * 插件工具的权威逐工具策略（统一权限决策点的输入，替代旧硬编码 allow）：
 * - 已连接且未停用：read → allow；其余能力 → ask；
 * - 未连接 / 已停用 / 未知工具名：{ enabled:false, permission:'deny' }（fail-closed）。
 * v1.25.0: القدرات الحساسة تُوسم hardAsk — أرضية صلبة تبقى موافقةً حتى في
 * Full Access (كتابة خارجية/مراسلة/مدمّرة/إدارية = أثر خارجي لا يخطّه أي وضع).
 */
export const getPluginToolPolicy = (name: string): { enabled: boolean; permission: string; hardAsk?: boolean } => {
  const capability = isPluginToolName(name) ? PLUGIN_TOOL_CAPABILITY[name] : undefined
  if (!capability) {
    return { enabled: false, permission: 'deny' }
  }
  if (!isPluginToolAppActive(PLUGIN_TOOL_MAP.get(name as PluginToolName)!.app)) {
    return { enabled: false, permission: 'deny' }
  }
  const needsApproval = CAPABILITIES_REQUIRING_APPROVAL.has(capability)
  return {
    enabled: true,
    permission: needsApproval ? 'ask' : 'allow',
    hardAsk: needsApproval,
  }
}

/** 是否为插件工具名（类型守卫：true 时可安全走插件执行管线） */
export const isPluginToolName = (name: string): name is PluginToolName =>
  PLUGIN_TOOL_MAP.has(name)

/** 某应用的插件是否可用（本机令牌或 OAuth 服务器连接，且未被停用） */
export const isPluginToolAppActive = (app: ConnectionApp): boolean => {
  const state = useIntegrations.getState()
  const entry = state.appConnections.find((item) => item.app === app)
  const connected = entry !== undefined && (entry.token.length > 0 || entry.via === 'server')
  return connected && !state.pluginAppsDisabled.includes(app)
}

/** 当前可声明的插件工具 specs（只暴露已连接且启用的应用） */
export const getPluginToolSpecs = (): OpenAIToolSpec[] =>
  PLUGIN_TOOLS.filter((tool) => isPluginToolAppActive(tool.app)).map((tool) => tool.spec)

/** 按名称取插件工具声明（含未连接的 —— 入参校验用，声明与否不影响） */
export const getPluginToolSpec = (name: string): OpenAIToolSpec | undefined =>
  PLUGIN_TOOL_MAP.get(name as PluginToolName)?.spec

/** 执行一次插件工具调用 */
export const executePluginTool = async (
  name: string,
  input: Record<string, unknown>,
  context: PluginToolContext
): Promise<ToolExecuteResult> => {
  const tool = PLUGIN_TOOL_MAP.get(name)
  if (!tool) {
    return { ok: false, summary: 'Unknown plugin tool', output: `Unknown plugin tool "${name}".`, reason: 'aborted' }
  }
  try {
    return await tool.run(input, context)
  } catch (error) {
    return {
      ok: false,
      summary: `${APP_LABEL[tool.app]} call failed`,
      output: `The ${APP_LABEL[tool.app]} call threw: ${error instanceof Error ? error.message : String(error)}. No data was read.`,
      reason: 'network_error',
    }
  }
}
