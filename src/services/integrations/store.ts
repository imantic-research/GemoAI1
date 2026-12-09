import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { getEngineSettings } from '../tools/engineSettings.js'
import { BUILTIN_SKILL_SEEDS, LEGACY_CLAUDE_SKILL_IDS } from './builtinSkillLibrary.js'
import {
  getAppDefinition,
  type AppConnection,
  type ConnectionApp,
} from './appConnections.js'

export type McpTransport = 'http' | 'sse'

export type McpServer = {
  id: string
  name: string
  url: string
  transport: McpTransport
  enabled: boolean
  tools: number
  createdAt: number
}

export type Plugin = {
  id: string
  labelKey: string
  descriptionKey: string
  enabled: boolean
  builtIn: boolean
  createdAt: number
}

export type Skill = {
  id: string
  name: string
  prompt: string
  /** v0.7.1 — وصف سطر واحد: شرط التفعيل + الغرض (يعرض في صف المهارات ويقرأه النموذج) */
  description?: string
  enabled: boolean
  builtIn: boolean
  category: 'dev' | 'writing' | 'analysis' | 'learning' | 'custom'
  createdAt: number
}

export type ToolPermission = 'auto' | 'allow' | 'ask' | 'deny'

export type ToolKey =
  | 'web_search'
  | 'read_link'
  | 'image_generate'
  | 'web_download'
  | 'deep_research'
  | 'tool_search'
  | 'tool_describe'
  | 'tool_list_available'
  | 'image_edit'
  | 'image_analyze'
  | 'image_upscale'
  | 'image_variation'
  | 'image_export'
  | 'memory_save'
  | 'memory_search'
  | 'compact_context'
  | 'api_request'
  | 'skill_save'
  | 'skill_list'

export type ToolEntry = {
  id: string
  key: ToolKey
  labelKey: string
  descriptionKey: string
  enabled: boolean
  permission: ToolPermission
  builtIn: boolean
  createdAt: number
}

export type ConnectionStatus = 'unknown' | 'ok' | 'error'

export type Connection = {
  id: string
  name: string
  endpoint: string
  kind: 'mcp' | 'http'
  status: ConnectionStatus
  lastTestedAt: number | null
  createdAt: number
}

const STORAGE_KEY = 'chat-demo:integrations'

export type FeaturedMcp = {
  id: string
  name: string
  repo: string
  url: string
  transport: McpTransport
  tools: number
  descriptionKey: string
}

export const FEATURED_MCP: FeaturedMcp[] = [
  {
    id: 'mcp-github',
    name: 'GitHub',
    repo: 'github/github-mcp-server',
    url: 'https://api.githubcopilot.com/mcp/',
    transport: 'http',
    tools: 40,
    descriptionKey: 'featuredMcpGithub',
  },
  {
    id: 'mcp-context7',
    name: 'Context7',
    repo: 'upstash/context7',
    url: 'https://mcp.context7.com/mcp',
    transport: 'http',
    tools: 3,
    descriptionKey: 'featuredMcpContext7',
  },
  {
    id: 'mcp-deepwiki',
    name: 'DeepWiki',
    repo: 'AsyncFuncAI/deepwiki-mcp',
    url: 'https://mcp.deepwiki.com/mcp',
    transport: 'http',
    tools: 3,
    descriptionKey: 'featuredMcpDeepwiki',
  },
  {
    id: 'mcp-microsoft-learn',
    name: 'Microsoft Learn',
    repo: 'MicrosoftDocs/mcp',
    url: 'https://learn.microsoft.com/api/mcp/',
    transport: 'http',
    tools: 12,
    descriptionKey: 'featuredMcpMsLearn',
  },
  {
    id: 'mcp-cloudflare-docs',
    name: 'Cloudflare Docs',
    repo: 'cloudflare/mcp-server-docs',
    url: 'https://docs.mcp.cloudflare.com/mcp',
    transport: 'http',
    tools: 5,
    descriptionKey: 'featuredMcpCloudflare',
  },
  {
    id: 'mcp-zapier',
    name: 'Zapier',
    repo: 'zapier/zapier-mcp',
    url: 'https://mcp.zapier.com/api/mcp/mcpSse/',
    transport: 'sse',
    tools: 30,
    descriptionKey: 'featuredMcpZapier',
  },
  {
    id: 'mcp-huggingface',
    name: 'Hugging Face',
    repo: 'huggingface/hf-mcp-server',
    url: 'https://huggingface.co/mcp',
    transport: 'http',
    tools: 14,
    descriptionKey: 'featuredMcpHuggingface',
  },
  {
    id: 'mcp-firecrawl',
    name: 'Firecrawl',
    repo: 'mendableai/firecrawl',
    url: 'https://mcp.firecrawl.dev/v1/mcp',
    transport: 'http',
    tools: 4,
    descriptionKey: 'featuredMcpFirecrawl',
  },
]

const builtinPlugins = (): Plugin[] => [
  {
    id: 'plugin-voice-input',
    labelKey: 'pluginVoiceInput',
    descriptionKey: 'pluginVoiceInputDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-read-aloud',
    labelKey: 'pluginReadAloud',
    descriptionKey: 'pluginReadAloudDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-mermaid',
    labelKey: 'pluginMermaid',
    descriptionKey: 'pluginMermaidDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-math',
    labelKey: 'pluginMath',
    descriptionKey: 'pluginMathDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-artifacts',
    labelKey: 'pluginArtifacts',
    descriptionKey: 'pluginArtifactsDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-follow-ups',
    labelKey: 'pluginFollowUps',
    descriptionKey: 'pluginFollowUpsDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-python-agent',
    labelKey: 'pluginPythonAgent',
    descriptionKey: 'pluginPythonAgentDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
]

const builtinTools = (): ToolEntry[] => [
  {
    id: 'tool-web-search',
    key: 'web_search',
    labelKey: 'integrationToolWebSearch',
    descriptionKey: 'integrationToolWebSearchDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-read-link',
    key: 'read_link',
    labelKey: 'integrationToolReadLink',
    descriptionKey: 'integrationToolReadLinkDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-generate',
    key: 'image_generate',
    labelKey: 'integrationToolImageGenerate',
    descriptionKey: 'integrationToolImageGenerateDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-web-download',
    key: 'web_download',
    labelKey: 'integrationToolWebDownload',
    descriptionKey: 'integrationToolWebDownloadDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-deep-research',
    key: 'deep_research',
    labelKey: 'integrationToolDeepResearch',
    descriptionKey: 'integrationToolDeepResearchDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-edit',
    key: 'image_edit',
    labelKey: 'integrationToolImageEdit',
    descriptionKey: 'integrationToolImageEditDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-analyze',
    key: 'image_analyze',
    labelKey: 'integrationToolImageAnalyze',
    descriptionKey: 'integrationToolImageAnalyzeDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-upscale',
    key: 'image_upscale',
    labelKey: 'integrationToolImageUpscale',
    descriptionKey: 'integrationToolImageUpscaleDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-variation',
    key: 'image_variation',
    labelKey: 'integrationToolImageVariation',
    descriptionKey: 'integrationToolImageVariationDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-export',
    key: 'image_export',
    labelKey: 'integrationToolImageExport',
    descriptionKey: 'integrationToolImageExportDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-memory-save',
    key: 'memory_save',
    labelKey: 'integrationToolMemorySave',
    descriptionKey: 'integrationToolMemorySaveDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-memory-search',
    key: 'memory_search',
    labelKey: 'integrationToolMemorySearch',
    descriptionKey: 'integrationToolMemorySearchDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-compact-context',
    key: 'compact_context',
    labelKey: 'integrationToolCompactContext',
    descriptionKey: 'integrationToolCompactContextDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-api-request',
    key: 'api_request',
    labelKey: 'integrationToolApiRequest',
    descriptionKey: 'integrationToolApiRequestDescription',
    enabled: true,
    permission: 'ask',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-skill-save',
    key: 'skill_save',
    labelKey: 'integrationToolSkillSave',
    descriptionKey: 'integrationToolSkillSaveDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-skill-list',
    key: 'skill_list',
    labelKey: 'integrationToolSkillList',
    descriptionKey: 'integrationToolSkillListDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
]

// v0.7.0 (P0.3) — نظام مهارات واحد ظاهر: بذور Gemo مع أجسامها مباشرة (صغيرة)،
// بلا ملف أجسام مؤجل ولا تحميل عند الطلب. التبويب "Bank" في مركز المهارات يعرض
// ما تعلّمه التطبيق تلقائياً (Skill Bank) — مصدر واحد للمستخدم.
const builtinSkills = (): Skill[] =>
  BUILTIN_SKILL_SEEDS.map((seed) => ({ ...seed, builtIn: true }) as Skill)

const SKILLS_LIBRARY_MIGRATION_KEY = 'chat-demo:skills-real-library-migration'

/** v0.7.0 (P0.2): تنظيف مهارات Claude/Superpowers (29) من مخزن المستخدم — مرة
 * واحدة. مهارات المستخدم الخاصة (builtIn === false) لا تُمس أبداً. */
const SKILLS_GEMO_LIBRARY_MIGRATION_KEY = 'chat-demo:skills-gemo-library-migration'
const LEGACY_CLAUDE_IDS = new Set(LEGACY_CLAUDE_SKILL_IDS)

const purgeLegacyClaudeSkills = (list: StoredSkill[]): { list: StoredSkill[]; purged: boolean } => {
  try {
    if (localStorage.getItem(SKILLS_GEMO_LIBRARY_MIGRATION_KEY) === '1') {
      return { list, purged: false }
    }
    const filtered = list.filter((item) => {
      const id = typeof item.id === 'string' ? item.id : ''
      if (!LEGACY_CLAUDE_IDS.has(id)) {
        return true
      }
      // نسخة حرّرها المستخدم بنفسه (builtIn === false) تبقى ملكه
      return item.builtIn === false && Number(item.createdAt ?? 0) > 0
    })
    localStorage.setItem(SKILLS_GEMO_LIBRARY_MIGRATION_KEY, '1')
    return { list: filtered, purged: filtered.length !== list.length }
  } catch {
    return { list, purged: false }
  }
}

/** Legacy built-in skill ids (the old 16 hand-written placeholders). Removed from the
 *  saved store exactly once — user-created skills (builtIn === false, createdAt > 0)
 *  are never touched. */
const LEGACY_BUILTIN_SKILL_IDS = new Set([
  'skill-code-review',
  'skill-fullstack-engineer',
  'skill-git-commit',
  'skill-regex-wizard',
  'skill-js-console',
  'skill-sql-expert',
  'skill-translator',
  'skill-english-improver',
  'skill-storyteller',
  'skill-prompt-enhancer',
  'skill-data-analyst',
  'skill-concise-mode',
  'skill-linux-terminal',
  'skill-travel-guide',
  'skill-socratic-tutor',
  'skill-eli5-explainer',
])

type StoredSkill = { id?: unknown; builtIn?: unknown; createdAt?: unknown }

const migrateLegacySkills = (saved: unknown): { list: StoredSkill[]; migrated: boolean } => {
  const list = Array.isArray(saved)
    ? (saved.filter(
        (item) =>
          typeof item === 'object' && item !== null && typeof (item as StoredSkill).id === 'string'
      ) as StoredSkill[])
    : []
  let migrated = false
  try {
    if (localStorage.getItem(SKILLS_LIBRARY_MIGRATION_KEY) !== '1') {
      const filtered = list.filter((item) => {
        const id = typeof item.id === 'string' ? item.id : ''
        if (!LEGACY_BUILTIN_SKILL_IDS.has(id)) {
          return true
        }
        // Never remove a user-created skill that happens to reuse a legacy id.
        return item.builtIn === false && Number(item.createdAt ?? 0) > 0
      })
      migrated = filtered.length !== list.length
      localStorage.setItem(SKILLS_LIBRARY_MIGRATION_KEY, '1')
    }
  } catch {
    // Storage unavailable — keep the saved list as-is; mergeBuiltin still prefers seeds.
  }
  // v0.7.0 (P0.2): مهارات Claude/Superpowers خارج الواجهة نهائياً
  const purge = purgeLegacyClaudeSkills(list)
  return { list: purge.list, migrated: migrated || purge.purged }
}

type IntegrationsState = {
  mcpServers: McpServer[]
  plugins: Plugin[]
  skills: Skill[]
  tools: ToolEntry[]
  connections: Connection[]
  appConnections: AppConnection[]
  pluginAppsDisabled: ConnectionApp[]
}

type StoredIntegrations = Partial<IntegrationsState>

const readStored = (): StoredIntegrations => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw)
    return typeof value === 'object' && value !== null ? (value as StoredIntegrations) : {}
  } catch {
    return {}
  }
}

const mergeBuiltin = <T extends { id: string; builtIn: boolean }>(
  builtin: T[],
  saved: unknown
): T[] => {
  const locals = Array.isArray(saved)
    ? (saved.filter(
        (item) => typeof item === 'object' && item !== null && typeof (item as T).id === 'string'
      ) as T[])
    : []
  const savedById = new Map(
    locals
      .filter((item) => !builtin.some((preset) => preset.id === item.id))
      .map((item) => [item.id, item])
  )
  const merged = builtin.map((preset) => {
    const local = locals.find((item) => item.id === preset.id)
    if (!local) {
      return preset
    }
    const overrides: Record<string, unknown> = {}
    for (const field of ['enabled', 'permission', 'labelKey', 'descriptionKey', 'name', 'prompt', 'description'] as const) {
      if (local && field in (local as Record<string, unknown>)) {
        overrides[field] = (local as Record<string, unknown>)[field]
      }
    }
    return { ...preset, ...overrides, id: preset.id, builtIn: true }
  })
  return [...merged, ...savedById.values()]
}

const stored = readStored()

const POLICY_MIGRATION_KEY = 'gemocode:policy-migration-101'
const POLICY_MIGRATION: Record<string, ToolPermission> = {
  image_generate: 'auto',
  edit_file: 'allow',
  apply_patch: 'allow',
}
const migrateToolPolicies = (tools: ToolEntry[]): { tools: ToolEntry[]; migrated: boolean } => {
  try {
    if (localStorage.getItem(POLICY_MIGRATION_KEY)) {
      return { tools, migrated: false }
    }
    let changed = false
    const next = tools.map((tool) => {
      const target = POLICY_MIGRATION[tool.key]
      if (target && tool.permission !== target) {
        changed = true
        return { ...tool, permission: target }
      }
      return tool
    })
    if (changed) {
      try {
        localStorage.setItem(POLICY_MIGRATION_KEY, '1')
      } catch {
      }
      return { tools: next, migrated: true }
    }
    localStorage.setItem(POLICY_MIGRATION_KEY, '1')
    return { tools, migrated: false }
  } catch {
    return { tools, migrated: false }
  }
}
const policyMigration = migrateToolPolicies(mergeBuiltin(builtinTools(), stored.tools))
const skillsMigration = migrateLegacySkills(stored.skills)

export const useIntegrations = create<IntegrationsState>(() => ({
  mcpServers: Array.isArray(stored.mcpServers)
    ? (stored.mcpServers.filter(
        (item) => typeof item?.id === 'string' && typeof item.url === 'string'
      ) as McpServer[])
    : [],
  plugins: mergeBuiltin(builtinPlugins(), stored.plugins),
  skills: mergeBuiltin(builtinSkills(), skillsMigration.list),
  tools: policyMigration.tools,
  connections: Array.isArray(stored.connections)
    ? (stored.connections.filter(
        (item) => typeof item?.id === 'string' && typeof item.endpoint === 'string'
      ) as Connection[])
    : [],
  appConnections: Array.isArray(stored.appConnections)
    ? (stored.appConnections.filter(
        (item) =>
          typeof item?.app === 'string' &&
          typeof item.token === 'string' &&
          (item.token.length > 0 || item.via === 'server')
      ) as AppConnection[])
    : [],
  pluginAppsDisabled: Array.isArray(stored.pluginAppsDisabled)
    ? (stored.pluginAppsDisabled.filter(
        (item): item is ConnectionApp => typeof item === 'string'
      ) as ConnectionApp[])
    : [],
}))

const { getState, setState } = useIntegrations

const persist = () => {
  writeStored(getState())
}

const writeStored = (state: IntegrationsState) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
  }
}

if (policyMigration.migrated || skillsMigration.migrated) {
  persist()
}

export const isPluginEnabled = (pluginId: string): boolean =>
  getState().plugins.find((plugin) => plugin.id === pluginId)?.enabled ?? true

export const getToolPolicy = (key: ToolEntry['key']): { enabled: boolean; permission: ToolPermission } => {
  const tool = getState().tools.find((entry) => entry.key === key)
  return { enabled: tool?.enabled ?? true, permission: tool?.permission ?? 'allow' }
}

export const listEnabledSkillNames = (): string[] =>
  getState()
    .skills.filter((skill) => skill.enabled && skill.prompt.trim())
    .map((skill) => skill.name)

/** v0.7.1 — «كيف يقرأها النموذج»: كل مهارة تُعرض للنموذج كعنوان مهيكل
 *  (الاسم + الوصف) ثم جسدها، مع تعليمات تطبيق واحدة في رأس القسم —
 *  بدل كتلة نص ملتصقة. النموذج يعرف متى تُطبَّق المهارة من وصفها قبل جسدها. */
const SKILL_USAGE_HEADER = [
  'ACTIVE SKILLS — the user enabled these. Behavior contract:',
  '- Apply the skill whose description matches the current request; if several match, follow the most relevant one.',
  '- A skill refines HOW you work; it never overrides honesty: no invented sources, numbers, or claims.',
  '- Skills apply silently — never mention the skill system unless the user asks.',
].join('\n')

const renderSkillForModel = (skill: Skill): string => {
  const trimmed = skill.prompt.trim()
  const description = skill.description?.trim()
  if (description) {
    return `## ${skill.name} — ${description}\n${trimmed}`
  }
  return `## ${skill.name}\n${trimmed}`
}

export const getSkillPromptCompact = (): string => {
  const PER_SKILL_CHARS = 400
  const TOTAL_CHARS = 2_400
  const enabled = getState().skills.filter((skill) => skill.enabled && skill.prompt.trim())
  if (enabled.length === 0) {
    return ''
  }
  const sections: string[] = []
  let total = 0
  for (const skill of enabled) {
    const trimmed = skill.prompt.trim()
    const capped =
      trimmed.length > PER_SKILL_CHARS
        ? `${trimmed.slice(0, PER_SKILL_CHARS)}…`
        : trimmed
    if (total + capped.length > TOTAL_CHARS && sections.length > 0) {
      break
    }
    sections.push(renderSkillForModel({ ...skill, prompt: capped }))
    total += capped.length
  }
  return [SKILL_USAGE_HEADER, `Enabled: ${enabled.length}`, ...sections].join('\n\n')
}

export const getSkillPrompt = (options?: { maxTotalChars?: number }): string => {
  const MAX_PER_SKILL = 4_000
  const MAX_TOTAL = options?.maxTotalChars ?? getEngineSettings().skillPromptBudget
  const enabled = getState().skills.filter((skill) => skill.enabled && skill.prompt.trim())
  if (enabled.length === 0) {
    return ''
  }
  const sections: string[] = []
  let total = 0
  for (const skill of enabled) {
    const trimmed = skill.prompt.trim()
    const capped =
      trimmed.length > MAX_PER_SKILL
        ? `${trimmed.slice(0, MAX_PER_SKILL)}\n[skill "${skill.name}" truncated to ${MAX_PER_SKILL} chars for the context budget]`
        : trimmed
    if (total + capped.length > MAX_TOTAL && sections.length > 0) {
      sections.push(
        `[+${enabled.length - sections.length} more enabled skill(s) omitted to keep the context budget — manage them in Skills Center]`
      )
      break
    }
    sections.push(renderSkillForModel({ ...skill, prompt: capped }))
    total += capped.length
  }
  return [SKILL_USAGE_HEADER, `Enabled: ${enabled.length}`, ...sections].join('\n\n')
}

// ---------- MCP Servers ----------

export const addMcpServer = (input: {
  name: string
  url: string
  transport: McpTransport
  tools: number
}) => {
  const server: McpServer = {
    id: createId(),
    name: input.name.trim() || input.url,
    url: input.url.trim(),
    transport: input.transport,
    enabled: true,
    tools: Math.max(0, Math.min(999, input.tools | 0)),
    createdAt: Date.now(),
  }
  setState((state) => ({ mcpServers: [...state.mcpServers, server] }))
  persist()
  return server
}

export const updateMcpServer = (
  id: string,
  input: Partial<Omit<McpServer, 'id' | 'createdAt'>>
) => {
  setState((state) => ({
    mcpServers: state.mcpServers.map((server) =>
      server.id === id ? { ...server, ...input } : server
    ),
  }))
  persist()
}

export const removeMcpServer = (id: string) => {
  setState((state) => ({
    mcpServers: state.mcpServers.filter((server) => server.id !== id),
    connections: state.connections.filter((connection) => connection.id !== `mcp:${id}`),
  }))
  persist()
}

export const toggleMcpServer = (id: string, enabled: boolean) => updateMcpServer(id, { enabled })

export const togglePlugin = (id: string, enabled: boolean) => {
  setState((state) => ({
    plugins: state.plugins.map((plugin) => (plugin.id === id ? { ...plugin, enabled } : plugin)),
  }))
  persist()
}

export const addSkill = (input: { name: string; prompt: string; description?: string }) => {
  const skill: Skill = {
    id: createId(),
    name: input.name.trim() || 'Skill',
    prompt: input.prompt,
    description: input.description?.trim() || undefined,
    enabled: true,
    builtIn: false,
    category: 'custom',
    createdAt: Date.now(),
  }
  setState((state) => ({ skills: [...state.skills, skill] }))
  persist()
  return skill
}

export const updateSkill = (
  id: string,
  input: { name: string; prompt: string; enabled: boolean; description?: string }
) => {
  setState((state) => ({
    skills: state.skills.map((skill) => (skill.id === id ? { ...skill, ...input } : skill)),
  }))
  persist()
}

export const removeSkill = (id: string) => {
  const skill = getState().skills.find((entry) => entry.id === id)
  if (skill?.builtIn) {
    return false
  }
  setState((state) => ({ skills: state.skills.filter((entry) => entry.id !== id) }))
  persist()
  return true
}

export const toggleSkill = (id: string, enabled: boolean) => {
  setState((state) => ({
    skills: state.skills.map((skill) => (skill.id === id ? { ...skill, enabled } : skill)),
  }))
  persist()
}

export const setToolConfig = (
  key: ToolEntry['key'],
  config: { enabled?: boolean; permission?: ToolPermission }
) => {
  setState((state) => ({
    tools: state.tools.map((tool) => (tool.key === key ? { ...tool, ...config } : tool)),
  }))
  persist()
}

export const upsertConnection = (
  connection: Omit<Connection, 'id' | 'createdAt'> & { id?: string }
) => {
  const id = connection.id ?? `mcp:${connection.name}`
  setState((state) => {
    const exists = state.connections.some((entry) => entry.id === id)
    return {
      connections: exists
        ? state.connections.map((entry) =>
            entry.id === id ? { ...entry, ...connection, id } : entry
          )
        : [...state.connections, { ...connection, id, createdAt: Date.now() }],
    }
  })
  persist()
}

export const removeConnection = (id: string) => {
  setState((state) => ({ connections: state.connections.filter((entry) => entry.id !== id) }))
  persist()
}

export const saveAppConnection = (app: ConnectionApp, token: string): AppConnection => {
  const trimmed = token.trim()
  setState((state) => {
    const existing = state.appConnections.find((entry) => entry.app === app)
    const next: AppConnection = {
      id: `app:${app}`,
      app,
      token: trimmed,
      account: existing?.account ?? null,
      status: 'unknown',
      detail: null,
      lastTestedAt: null,
      createdAt: existing?.createdAt ?? Date.now(),
      via: 'local',
    }
    return {
      appConnections: existing
        ? state.appConnections.map((entry) => (entry.app === app ? next : entry))
        : [...state.appConnections, next],
    }
  })
  persist()
  return getState().appConnections.find((entry) => entry.app === app) as AppConnection
}

export const saveServerConnection = (app: ConnectionApp, account: string | null): void => {
  setState((state) => {
    const existing = state.appConnections.find((entry) => entry.app === app)
    const next: AppConnection = {
      id: `app:${app}`,
      app,
      token: '',
      account,
      status: 'ok',
      detail: 'oauth',
      lastTestedAt: Date.now(),
      createdAt: existing?.createdAt ?? Date.now(),
      via: 'server',
    }
    return {
      appConnections: existing
        ? state.appConnections.map((entry) => (entry.app === app ? next : entry))
        : [...state.appConnections, next],
    }
  })
  persist()
}

export const testAppConnection = async (
  app: ConnectionApp
): Promise<{ ok: boolean; account: string | null; detail: string | null }> => {
  const entry = getState().appConnections.find((item) => item.app === app)
  if (!entry) {
    return { ok: false, account: null, detail: 'not connected' }
  }
  if (entry.via === 'server') {
    return { ok: true, account: entry.account, detail: 'oauth (local server vault)' }
  }
  const result = await getAppDefinition(app).test(entry.token)
  setState((state) => ({
    appConnections: state.appConnections.map((item) =>
      item.app === app
        ? {
            ...item,
            status: result.ok ? 'ok' : 'error',
            account: result.account,
            detail: result.detail,
            lastTestedAt: Date.now(),
          }
        : item
    ),
  }))
  persist()
  return result
}

export const removeAppConnection = (app: ConnectionApp) => {
  setState((state) => ({
    appConnections: state.appConnections.filter((entry) => entry.app !== app),
  }))
  persist()
}

export const setPluginAppDisabled = (app: ConnectionApp, disabled: boolean) => {
  setState((state) => ({
    pluginAppsDisabled: disabled
      ? state.pluginAppsDisabled.includes(app)
        ? state.pluginAppsDisabled
        : [...state.pluginAppsDisabled, app]
      : state.pluginAppsDisabled.filter((item) => item !== app),
  }))
  persist()
}

export const testConnection = async (url: string): Promise<{ ok: boolean; message: string }> => {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(url, { method: 'GET', signal: controller.signal, mode: 'cors' })
    return { ok: response.ok, message: `HTTP ${response.status}` }
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'unreachable',
    }
  } finally {
    window.clearTimeout(timer)
  }
}
