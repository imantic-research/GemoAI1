/**
 * Gemo Tools v2 — أدوات الخدمات المتصلة الموحدة.
 *
 * أفعال موحدة يحدد النموذج مصدرها بمعامل "source" بدل أدوات منفصلة لكل
 * مزود. المصادر المدعومة لكل فعل مبنية حصرًا على المحولات التي تملك
 * تنفيذًا فعليًا في serviceAdapters، وأداة لا يوجد أي مصدر متصل لها لا
 * تُعلن للنموذج إطلاقًا.
 */

import type { GemoToolDefinition, ServiceSource, ToolAvailability, ToolExecuteResult } from '../core/types.js'
import {
  runServiceVerb,
  sourcesForVerb,
  SERVICE_ADAPTERS,
  type ServiceVerb,
} from './serviceAdapters.js'

const SERVICE_BASE = {
  category: 'services' as const,
  risk: 'external-read' as const,
  timeoutMs: 20_000,
  parallelSafe: true,
  retryOnTransient: false,
  maxCallsPerTurn: 8,
}

const sourceParam = (verb: ServiceVerb, extra: string): Record<string, unknown> => ({
  type: 'string',
  enum: sourcesForVerb(verb),
  description: `Connected service to use. Supported: ${sourcesForVerb(verb).join(', ')}. ${extra}`,
})

const dispatch =
  (verb: ServiceVerb) =>
  async (input: Record<string, unknown>, context: Parameters<GemoToolDefinition['execute']>[1]): Promise<ToolExecuteResult> =>
    runServiceVerb(verb, input, context)

/** المصادر المتصلة فعليًا لهذا الفعل الآن */
export const connectedSourcesForVerb = (verb: ServiceVerb, availability: ToolAvailability): ServiceSource[] => {
  const connected = availability.connectedSources
  return sourcesForVerb(verb).filter((source) => connected.has(source))
}

const verbTool = (
  name: string,
  verb: ServiceVerb,
  description: string,
  parameters: Record<string, unknown>,
  overrides: Partial<GemoToolDefinition> = {}
): GemoToolDefinition => ({
  name,
  description,
  parameters,
  execute: dispatch(verb),
  ...SERVICE_BASE,
  settingsKey: name,
  isAvailable: (availability) => connectedSourcesForVerb(verb, availability).length > 0,
  ...overrides,
})

export const searchTool = verbTool(
  'search',
  'search',
  'Search a connected service (Gmail, Google Drive, GitHub, Notion, OneDrive, Slack) for messages, files, repositories, pages or chat messages. Pass "source" to pick the service. Results include ids for follow-up read calls.',
  {
    type: 'object',
    properties: {
      source: sourceParam('search', 'Pick the one the user means.'),
      query: { type: 'string', description: 'Search text', maxLength: 200 },
    },
    required: ['source', 'query'],
  },
  { timeoutMs: 25_000 }
)

export const readTool = verbTool(
  'read',
  'read',
  'Read a single item from a connected service by its id: a Gmail message, a Drive file (text), a GitHub file (pass id as "owner/repo/path"), a Notion page (blocks), or a OneDrive file. Use search/list first to get the id.',
  {
    type: 'object',
    properties: {
      source: sourceParam('read', ''),
      id: { type: 'string', description: 'Item id from search/list (GitHub: "owner/repo/path")' },
      repo: { type: 'string', description: 'GitHub only: "owner/name" (alternative to a combined id)' },
      path: { type: 'string', description: 'GitHub only: file path (alternative to a combined id)' },
    },
    required: ['source', 'id'],
  },
  { timeoutMs: 25_000 }
)

export const listTool = verbTool(
  'list',
  'list',
  'List the contents of a container in a connected service: a Google Drive folder, a GitHub repository directory (id "owner/name" + optional path), OneDrive folder, or the Slack channels of the workspace.',
  {
    type: 'object',
    properties: {
      source: sourceParam('list', ''),
      id: { type: 'string', description: 'Drive folder id (default root), or GitHub "owner/name"' },
      path: { type: 'string', description: 'Sub-path inside the container (GitHub/OneDrive)' },
    },
    required: ['source'],
  },
  { timeoutMs: 20_000 }
)

export const createTool = verbTool(
  'create',
  'create',
  'Create a new item in a connected service: a GitHub file (repo + path + content, real commit), or a Notion page (name + content, optionally under a parent page id). External action — runs after user confirmation.',
  {
    type: 'object',
    properties: {
      source: sourceParam('create', ''),
      repo: { type: 'string', description: 'GitHub only: "owner/name"' },
      path: { type: 'string', description: 'GitHub only: file path' },
      branch: { type: 'string', description: 'GitHub only: target branch (optional)' },
      id: { type: 'string', description: 'Notion only: parent page id (optional)' },
      name: { type: 'string', description: 'Notion page title', maxLength: 120 },
      content: { type: 'string', description: 'File / page content' },
      message: { type: 'string', description: 'GitHub only: commit message (optional)' },
    },
    required: ['source', 'content'],
  },
  { risk: 'external-write', parallelSafe: false, timeoutMs: 30_000 }
)

export const updateTool = verbTool(
  'update',
  'update',
  'Update an existing item in a connected service: a GitHub file (new content, real commit), or rename a Google Drive file (id + new name). External action — runs after user confirmation.',
  {
    type: 'object',
    properties: {
      source: sourceParam('update', ''),
      repo: { type: 'string', description: 'GitHub only: "owner/name"' },
      path: { type: 'string', description: 'GitHub only: file path' },
      branch: { type: 'string', description: 'GitHub only: target branch (optional)' },
      id: { type: 'string', description: 'Drive file id' },
      name: { type: 'string', description: 'Drive: new file name', maxLength: 120 },
      content: { type: 'string', description: 'GitHub: new file content' },
      message: { type: 'string', description: 'GitHub only: commit message (optional)' },
    },
    required: ['source'],
  },
  { risk: 'external-write', parallelSafe: false, timeoutMs: 30_000 }
)

export const deleteTool = verbTool(
  'delete',
  'delete',
  'Delete an item in a connected service: trash a Gmail message, trash a Google Drive file, or delete a GitHub file (real commit; irreversible). External destructive action — always requires user confirmation.',
  {
    type: 'object',
    properties: {
      source: sourceParam('delete', ''),
      id: { type: 'string', description: 'Gmail message id / Drive file id' },
      repo: { type: 'string', description: 'GitHub only: "owner/name"' },
      path: { type: 'string', description: 'GitHub only: file path' },
      message: { type: 'string', description: 'GitHub only: commit message (optional)' },
    },
    required: ['source'],
  },
  { risk: 'external-sensitive', parallelSafe: false, timeoutMs: 25_000 }
)

export const uploadTool = verbTool(
  'upload',
  'upload',
  'Upload a text file to a connected cloud drive (Google Drive or OneDrive). Pass name + content (and an optional Drive folder id / OneDrive path). External action — runs after user confirmation.',
  {
    type: 'object',
    properties: {
      source: sourceParam('upload', ''),
      name: { type: 'string', description: 'File name, e.g. report.md', maxLength: 120 },
      content: { type: 'string', description: 'Full text content of the file' },
      id: { type: 'string', description: 'Drive only: destination folder id (optional)' },
      path: { type: 'string', description: 'OneDrive only: destination folder path (optional)' },
    },
    required: ['source', 'name', 'content'],
  },
  { risk: 'external-write', parallelSafe: false, timeoutMs: 40_000 }
)

export const sendMessageTool = verbTool(
  'send_message',
  'send_message',
  'Send a message through a connected service: an email via Gmail (to + subject + body) or a Slack message (channel name or id + text). External action — runs after user confirmation.',
  {
    type: 'object',
    properties: {
      source: sourceParam('send_message', ''),
      to: { type: 'string', description: 'Gmail: recipient email address' },
      subject: { type: 'string', description: 'Gmail: email subject', maxLength: 200 },
      body: { type: 'string', description: 'Gmail: email body (or Slack: message text)' },
      channel: { type: 'string', description: 'Slack: channel name or id' },
      text: { type: 'string', description: 'Slack: message text' },
    },
    required: ['source'],
  },
  { risk: 'external-write', parallelSafe: false, timeoutMs: 25_000 }
)

export const toolFacts: readonly GemoToolDefinition[] = [
  searchTool,
  readTool,
  listTool,
  createTool,
  updateTool,
  deleteTool,
  uploadTool,
  sendMessageTool,
]

/**
 * توليد مواصفة إعلان مخصصة بالحالة اللحظية: معامل source يحمل فقط
 * المصادر المتصلة فعليًا الآن (النمط الموثق لدى MiniMax: قائمة الأدوات
 * تُبنى لكل طلب).
 */
export const serviceToolSpec = (tool: GemoToolDefinition, availability: ToolAvailability): GemoToolDefinition => {
  const verb = tool.name as ServiceVerb
  const connected = connectedSourcesForVerb(verb, availability)
  if (connected.length === 0 || !(verb in SERVICE_ADAPTERS)) {
    return tool
  }
  const properties = { ...(tool.parameters as { properties?: Record<string, unknown> }).properties }
  const source = properties.source as Record<string, unknown> | undefined
  if (source) {
    properties.source = { ...source, enum: connected }
  }
  return {
    ...tool,
    parameters: { ...tool.parameters, properties },
    description: `${tool.description} Currently connected: ${connected.join(', ')}.`,
  }
}

/** بيانات وصفية للأداة الموحدة — للعرض والتشخيص */
export const serviceToolFacts: Record<ServiceVerb, { sources: ServiceSource[] }> = {
  search: { sources: sourcesForVerb('search') },
  read: { sources: sourcesForVerb('read') },
  list: { sources: sourcesForVerb('list') },
  create: { sources: sourcesForVerb('create') },
  update: { sources: sourcesForVerb('update') },
  delete: { sources: sourcesForVerb('delete') },
  upload: { sources: sourcesForVerb('upload') },
  send_message: { sources: sourcesForVerb('send_message') },
}
