import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { getEngineSettings } from '../tools/engineSettings.js'
import { BUILTIN_SKILL_SEEDS, LEGACY_CLAUDE_SKILL_IDS } from './builtinSkillLibrary.js'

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


export type ToolKey =
  | 'web_search'
  | 'web_open'
  | 'web_download'
  | 'http_request'
  | 'deep_research'
  | 'image_generate'
  | 'image_edit'
  | 'image_analyze'
  | 'image_upscale'
  | 'image_variation'
  | 'image_export'
  | 'memory_save'
  | 'memory_search'
  | 'skill_save'
  | 'skill_list'
  | 'compact_context'

export type ToolEntry = {
  id: string
  key: ToolKey
  labelKey: string
  descriptionKey: string
  enabled: boolean
  builtIn: boolean
  createdAt: number
}

const STORAGE_KEY = 'chat-demo:integrations'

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

const TOOL_LABELS: Record<ToolKey, { label: string; description: string }> = {
  web_search: { label: 'Web search', description: 'Search the web for fresh results beyond training data.' },
  web_open: { label: 'Open link', description: 'Open a web page and extract its readable text content.' },
  web_download: { label: 'Web download', description: 'Download text-based assets from the web into the chat.' },
  http_request: { label: 'HTTP request', description: 'GET/POST a URL and return status + body (CORS applies, no auth headers).' },
  deep_research: { label: 'Deep Research', description: 'Multi-query research pipeline with cited sources and a full report.' },
  image_generate: { label: 'Image generate', description: 'Create images via the provider image model (runs directly on request).' },
  image_edit: { label: 'Edit image', description: 'Real canvas image edits: resize, crop, rotate, flip and CSS filters.' },
  image_analyze: { label: 'Analyze image', description: 'Pixel-true analysis: dimensions, aspect ratio, transparency, dominant colors.' },
  image_upscale: { label: 'Upscale image', description: 'High-quality multi-step resampling upscale.' },
  image_variation: { label: 'Image variation', description: 'Deterministic seeded variation of an image.' },
  image_export: { label: 'Export image', description: 'Export an image into the chat as a real png/jpeg/webp.' },
  memory_save: { label: 'Save memory', description: 'Store a durable note in the user memory bank (sensitive data rejected).' },
  memory_search: { label: 'Search memory', description: 'Search the user memory bank for relevant stored memories.' },
  skill_save: { label: 'Distill skill', description: 'Persist a reusable playbook into the local Skill Bank.' },
  skill_list: { label: 'Skill library', description: 'List the distilled skills with version and usage counts.' },
  compact_context: { label: 'Compact context', description: 'Summarize older tool results to free context budget.' },
}

const builtinTools = (): ToolEntry[] =>
  (Object.keys(TOOL_LABELS) as ToolKey[]).map((key) => ({
    id: `tool-${key.replace(/_/g, '-')}`,
    key,
    labelKey: `integrationTool:${key}`,
    descriptionKey: `integrationTool:${key}:description`,
    enabled: true,
    builtIn: true,
    createdAt: 0,
  }))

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
  plugins: Plugin[]
  skills: Skill[]
  tools: ToolEntry[]
}

type StoredIntegrations = Partial<IntegrationsState>

const LEGACY_CONNECTIONS_PURGE_KEY = 'chat-demo:app-connections-purged'

/** حذف بيانات طبقة الاتصالات القديمة مرة واحدة (الطبقة أُزيلت من الجذر) —
 * حتى لا تبقى توكنات اتصال قديمة معلّقة في متصفحات المستخدمين.
 * تجري قبل القراءة، وتكتب النسخة المنقّاة مرة واحدة فقط. */
const purgeLegacyConnections = (value: Record<string, unknown>): void => {
  try {
    if (localStorage.getItem(LEGACY_CONNECTIONS_PURGE_KEY) === '1') {
      return
    }
    localStorage.setItem(LEGACY_CONNECTIONS_PURGE_KEY, '1')
    if (!('appConnections' in value) && !('pluginAppsDisabled' in value)) {
      return
    }
    delete value.appConnections
    delete value.pluginAppsDisabled
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
  } catch {
    // storage unavailable — nothing to purge
  }
}

const readStored = (): StoredIntegrations => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw)
    if (typeof value !== 'object' || value === null) {
      return {}
    }
    purgeLegacyConnections(value as Record<string, unknown>)
    return value as StoredIntegrations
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
    for (const field of ['enabled', 'labelKey', 'descriptionKey', 'name', 'prompt', 'description'] as const) {
      if (local && field in (local as Record<string, unknown>)) {
        overrides[field] = (local as Record<string, unknown>)[field]
      }
    }
    return { ...preset, ...overrides, id: preset.id, builtIn: true }
  })
  return [...merged, ...savedById.values()]
}

const stored = readStored()

const skillsMigration = migrateLegacySkills(stored.skills)

export const useIntegrations = create<IntegrationsState>(() => ({
  plugins: mergeBuiltin(builtinPlugins(), stored.plugins),
  skills: mergeBuiltin(builtinSkills(), skillsMigration.list),
  tools: (() => {
    const merged = mergeBuiltin(builtinTools(), stored.tools)
    const known = new Set<string>(builtinTools().map((tool) => tool.key))
    return merged.filter((tool) => known.has(tool.key))
  })(),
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

if (skillsMigration.migrated) {
  persist()
}

export const isPluginEnabled = (pluginId: string): boolean =>
  getState().plugins.find((plugin) => plugin.id === pluginId)?.enabled ?? true

/** (v2) التفعيل فقط — لا أنماط صلاحيات لكل أداة؛ الأمان في نواة التنفيذ */
export const isToolEnabled = (key: string): boolean => {
  const tool = getState().tools.find((entry) => entry.key === (key as ToolKey))
  return tool?.enabled ?? true
}

/** Label + one-line description of a tool entry for the integrations UI — the
 *  only resolver of a ToolEntry's `labelKey` / `descriptionKey` outside the store. */
export const getToolMeta = (key: ToolKey): { label: string; description: string } => TOOL_LABELS[key]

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

export const setToolConfig = (key: ToolEntry['key'], config: { enabled?: boolean }) => {
  setState((state) => ({
    tools: state.tools.map((tool) => (tool.key === key ? { ...tool, ...config } : tool)),
  }))
  persist()
}
