import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { ArrowLeft, PlusIcon, PuzzleIcon, Search, Sparkles, TerminalSquareIcon, Trash2 } from '../base/lucideMood.js'
import { isTranslationKey, useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import {
  addSkill,
  getToolMeta,
  setToolConfig,
  togglePlugin,
  toggleSkill,
  useIntegrations,
  type Plugin,
  type ToolEntry,
} from '../../services/integrations/store.js'
import { listTools } from '../../services/tools/core/registry.js'
import { removeSkill as removeBankSkill, useSkillBank } from '../../services/tools/skills.js'
import { SkillIconTile } from './IconTile.js'
import { backToChat, openPage } from '../../services/nav.js'
import { Button } from '../base/Button.js'
import { Switch } from '../base/Switch.js'
import { showToast } from '../base/toastState.js'
import { MobileHeader } from '../session/MobileHeader.js'
import styles from './PluginCenter.module.css'

const SKILL_SUMMARY_MAX = 200

/** وصف سطر واحد = الوصف الرسمي للمهارة، وإلا أول سطر غير فارغ من نصها */
const skillPromptSummary = (description: string | undefined, prompt: string): string => {
  const source = (description ?? '').trim() || prompt
  const line = source
    .split('\n')
    .map((row) => row.trim())
    .find((row) => row.length > 0)
  if (!line) {
    return ''
  }
  return line.length > SKILL_SUMMARY_MAX ? `${line.slice(0, SKILL_SUMMARY_MAX).trimEnd()}…` : line
}

type Translator = ReturnType<typeof useTranslate>

/** A plugin's `labelKey` / `descriptionKey` is a translation key when one exists. */
const pluginText = (t: Translator, key: string): string => (isTranslationKey(key) ? t(key) : key)

const matchesQuery = (normalizedQuery: string, ...texts: string[]): boolean =>
  normalizedQuery.length === 0 || texts.some((text) => text.toLowerCase().includes(normalizedQuery))

/* -------------------------------------------------------------------------- */
/* Skill draft — shared by the "New skill" form here and Edit mode on the     */
/* skill detail page (SkillDetailPage.tsx imports the pieces below).          */
/* -------------------------------------------------------------------------- */

export type SkillDraft = { name: string; description: string; prompt: string }

export const EMPTY_SKILL_DRAFT: SkillDraft = { name: '', description: '', prompt: '' }

/** Mirrors the per-skill budget the store applies when it builds the model
 *  prompt (`MAX_PER_SKILL` in `getSkillPrompt`): a longer prompt is truncated
 *  there, so the forms refuse it instead of saving text the model never reads. */
export const SKILL_PROMPT_MAX = 4_000

/** The store trims nothing on update and falls back to "Skill" for an empty
 *  name on create, so the draft is validated before it reaches either action.
 *  Returns the translation key of the first problem, or null when it is valid. */
export const validateSkillDraft = (draft: SkillDraft): TranslationKey | null => {
  if (draft.name.trim().length === 0) {
    return 'skillsFormNameEmpty'
  }
  const prompt = draft.prompt.trim()
  if (prompt.length === 0) {
    return 'skillsFormPromptEmpty'
  }
  if (prompt.length > SKILL_PROMPT_MAX) {
    return 'skillsFormPromptTooLong'
  }
  return null
}

/** Name / description / instructions fields with labels, a live counter on the
 *  instructions and the validation message as an alert. */
export const SkillDraftFields = ({
  id,
  draft,
  error,
  autoFocus = false,
  onChange,
}: {
  /** Prefix of the input ids, so each label points at its own control. */
  id: string
  draft: SkillDraft
  error: TranslationKey | null
  /** Focus the name field as soon as the form mounts. */
  autoFocus?: boolean
  onChange: (next: SkillDraft) => void
}) => {
  const t = useTranslate()
  return (
    <div className={styles.formFields}>
      {error ? (
        <p className={styles.formError} role="alert">
          {t(error, { limit: SKILL_PROMPT_MAX })}
        </p>
      ) : null}
      <div className={styles.formField}>
        <label className={styles.formLabel} htmlFor={`${id}-name`}>
          {t('skillsFormNameLabel')}
        </label>
        <input
          id={`${id}-name`}
          className={styles.formInput}
          type="text"
          dir="auto"
          autoFocus={autoFocus}
          placeholder={t('skillsFormNamePlaceholder')}
          value={draft.name}
          aria-invalid={error === 'skillsFormNameEmpty' || undefined}
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
        />
      </div>
      <div className={styles.formField}>
        <label className={styles.formLabel} htmlFor={`${id}-description`}>
          {t('skillsFormDescriptionLabel')}
        </label>
        <input
          id={`${id}-description`}
          className={styles.formInput}
          type="text"
          dir="auto"
          placeholder={t('skillsFormDescriptionPlaceholder')}
          value={draft.description}
          onChange={(event) => onChange({ ...draft, description: event.target.value })}
        />
      </div>
      <div className={styles.formField}>
        <label className={styles.formLabel} htmlFor={`${id}-prompt`}>
          {t('skillsFormPromptLabel')}
        </label>
        <textarea
          id={`${id}-prompt`}
          className={styles.formTextarea}
          dir="auto"
          rows={8}
          placeholder={t('skillsFormPromptPlaceholder')}
          aria-describedby={`${id}-prompt-count`}
          aria-invalid={error === 'skillsFormPromptEmpty' || error === 'skillsFormPromptTooLong' || undefined}
          value={draft.prompt}
          onChange={(event) => onChange({ ...draft, prompt: event.target.value })}
        />
        <span className={styles.formHint} id={`${id}-prompt-count`}>
          {t('skillsFormPromptCount', { count: draft.prompt.trim().length, limit: SKILL_PROMPT_MAX })}
        </span>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* Plugins and Tools — v3.9: the store actions finally have switches.         */
/* -------------------------------------------------------------------------- */

/** Plugins whose `enabled` flag a feature really reads through `isPluginEnabled`.
 *  A switch for a plugin nothing reads would be decorative, so those plugins are
 *  left out of the list. tests/v3-9-integrations-wiring.test.mjs keeps this set
 *  equal to the real consumers. */
const SWITCHABLE_PLUGIN_IDS: ReadonlySet<string> = new Set([
  'plugin-voice-input',
  'plugin-mermaid',
  'plugin-math',
  'plugin-follow-ups',
])

/** Tool entries the tool registry really consults: `buildToolDeclarations` and
 *  `runtimeFacts` skip a tool whose `settingsKey` is disabled, so exactly the
 *  keys a registered tool declares get a switch here. Entries no tool reads
 *  (nothing would change when they are switched) are left out. */
const SWITCHABLE_TOOL_KEYS: ReadonlySet<string> = new Set(
  listTools().flatMap((tool) => (tool.settingsKey ? [tool.settingsKey] : []))
)

const PluginRow = ({ plugin }: { plugin: Plugin }) => {
  const t = useTranslate()
  const name = pluginText(t, plugin.labelKey)
  return (
    <div className={clsx(styles.row, !plugin.enabled && styles.rowOff)}>
      <span className={styles.rowIcon} aria-hidden>
        <PuzzleIcon size={20} />
      </span>
      <span className={styles.rowText}>
        <span className={styles.rowName}>{name}</span>
        <span className={styles.rowDesc}>{pluginText(t, plugin.descriptionKey)}</span>
      </span>
      <span className={styles.rowActions}>
        <Switch
          tone="green"
          checked={plugin.enabled}
          onChange={(value) => togglePlugin(plugin.id, value)}
          label={name}
        />
      </span>
    </div>
  )
}

const ToolRow = ({ tool }: { tool: ToolEntry }) => {
  const meta = getToolMeta(tool.key)
  return (
    <div className={clsx(styles.row, !tool.enabled && styles.rowOff)}>
      <span className={styles.rowIcon} aria-hidden>
        <TerminalSquareIcon size={20} />
      </span>
      <span className={styles.rowText}>
        <span className={styles.rowName}>{meta.label}</span>
        <span className={styles.rowDesc}>{meta.description}</span>
      </span>
      <span className={styles.rowActions}>
        <Switch
          tone="green"
          checked={tool.enabled}
          onChange={(value) => setToolConfig(tool.key, { enabled: value })}
          label={meta.label}
        />
      </span>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* New skill                                                                  */
/* -------------------------------------------------------------------------- */

const NewSkillForm = ({
  draft,
  onDraftChange,
  onCancel,
  onCreate,
}: {
  draft: SkillDraft
  onDraftChange: (next: SkillDraft) => void
  onCancel: () => void
  onCreate: () => void
}) => {
  const t = useTranslate()
  const [error, setError] = useState<TranslationKey | null>(null)
  return (
    <form
      className={styles.skillForm}
      aria-label={t('skillsNewTitle')}
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        const issue = validateSkillDraft(draft)
        if (issue) {
          setError(issue)
          return
        }
        setError(null)
        onCreate()
      }}
    >
      <h2 className={styles.formTitle}>{t('skillsNewTitle')}</h2>
      <SkillDraftFields
        id="new-skill"
        autoFocus
        draft={draft}
        error={error}
        onChange={(next) => {
          onDraftChange(next)
          if (error) {
            setError(null)
          }
        }}
      />
      <div className={styles.formActions}>
        <Button variant="outlined" size="m" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button variant="primary" size="m" type="submit">
          {t('skillsNewCreate')}
        </Button>
      </div>
    </form>
  )
}

type SkillTab = 'all' | 'personal' | 'bank' | 'builtin' | 'plugins' | 'tools'

const SkillRow = ({ id }: { id: string }) => {
  const t = useTranslate()
  const skill = useIntegrations((state) => state.skills.find((entry) => entry.id === id))
  if (!skill) {
    return null
  }
  return (
    <div className={clsx(styles.row, styles.rowInteractive)}>
      {/* v2.6 — الأيقونة داخل زر الفتح نفسه: الضغط على القارورة أو الاسم أو
          الوصف يفتح الصفحة (كانت الأيقونة ميتة على الهاتف). */}
      <button
        type="button"
        className={styles.rowOpen}
        onClick={() => openPage('skill-detail', skill.id)}
        aria-label={t('skillOpenAria', { name: skill.name })}
        title={skill.name}
      >
        <span className={styles.rowIcon}>
          <SkillIconTile size={36} />
        </span>
        <span className={styles.rowText}>
          <span className={styles.rowName}>{skill.name}</span>
          <span className={styles.rowDesc}>{skillPromptSummary(skill.description, skill.prompt)}</span>
        </span>
      </button>
      {/* 开关区：stopPropagation —— 点开关绝不触发进详情页；v0.7.1: مفتاح
          أخضر (طراز المرجع) بدل الأزرق */}
      <span className={styles.rowActions} onClick={(event) => event.stopPropagation()}>
        <Switch
          tone="green"
          checked={skill.enabled}
          onChange={(value) => toggleSkill(id, value)}
          label={skill.name}
        />
      </span>
    </div>
  )
}

/** v0.7.0 (P0.3) — Bank: المهارات المتعلَّمة تلقائياً من المحادثات، مرئية في نفس
 *  مركز المهارات (نظام واحد)، مع حذف فردي لكل خطة. */
const BankRow = ({ id }: { id: string }) => {
  const t = useTranslate()
  const skill = useSkillBank((state) => state.skills.find((entry) => entry.id === id))
  if (!skill) {
    return null
  }
  const uses = skill.uses > 0 ? ` · ${t('skillsBankUses', { count: skill.uses })}` : ''
  return (
    <div className={clsx(styles.row, styles.rowInteractive)}>
      <button
        type="button"
        className={styles.rowOpen}
        onClick={() => openPage('skill-detail', `bank:${skill.id}`)}
        aria-label={t('skillOpenAria', { name: skill.name })}
        title={skill.name}
      >
        <span className={styles.rowIcon}>
          <SkillIconTile size={36} />
        </span>
        <span className={styles.rowText}>
          <span className={styles.rowName}>
            {skill.name}
            <span className={styles.bankBadge}>
              <Sparkles size={11} aria-hidden />
              {t('skillsBankBadge')}
            </span>
          </span>
          <span className={styles.rowDesc}>
            {skill.description}
            {uses ? <span className={styles.bankMeta}>{uses}</span> : null}
          </span>
        </span>
      </button>
      <span className={styles.rowActions} onClick={(event) => event.stopPropagation()}>
        <button
          type="button"
          className={styles.bankDelete}
          aria-label={t('skillsBankDeleteAria', { name: skill.name })}
          title={t('skillsBankDeleteAria', { name: skill.name })}
          onClick={() => removeBankSkill(skill.id)}
        >
          <Trash2 size={15} aria-hidden />
        </button>
      </span>
    </div>
  )
}

export const PluginCenter = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [tab, setTab] = useState<SkillTab>('all')
  const skills = useIntegrations((state) => state.skills)
  const plugins = useIntegrations((state) => state.plugins)
  const tools = useIntegrations((state) => state.tools)
  const bankSkills = useSkillBank((state) => state.skills)
  /* The draft lives here, not in the form, so it survives a tab switch. */
  const [newSkillOpen, setNewSkillOpen] = useState(false)
  const [newSkillDraft, setNewSkillDraft] = useState<SkillDraft>(EMPTY_SKILL_DRAFT)

  const normalizedQuery = query.trim().toLowerCase()
  const visibleSkills = useMemo(
    () =>
      skills
        .filter(
          (skill) =>
            normalizedQuery.length === 0 ||
            skill.name.toLowerCase().includes(normalizedQuery) ||
            (skill.description ?? '').toLowerCase().includes(normalizedQuery) ||
            skill.prompt.toLowerCase().includes(normalizedQuery)
        )
        .filter((skill) => (tab === 'all' ? true : tab === 'personal' ? !skill.builtIn : skill.builtIn))
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((skill) => skill.id),
    [skills, normalizedQuery, tab]
  )

  const visiblePlugins = useMemo(
    () =>
      plugins.filter(
        (plugin) =>
          SWITCHABLE_PLUGIN_IDS.has(plugin.id) &&
          matchesQuery(normalizedQuery, pluginText(t, plugin.labelKey), pluginText(t, plugin.descriptionKey))
      ),
    [plugins, normalizedQuery, t]
  )

  const visibleTools = useMemo(
    () =>
      tools.filter((tool) => {
        if (!SWITCHABLE_TOOL_KEYS.has(tool.key)) {
          return false
        }
        const meta = getToolMeta(tool.key)
        return matchesQuery(normalizedQuery, meta.label, meta.description)
      }),
    [tools, normalizedQuery]
  )

  const visibleBank = useMemo(
    () =>
      tab === 'bank' || tab === 'all'
        ? bankSkills
            .filter(
              (skill) =>
                normalizedQuery.length === 0 ||
                skill.name.toLowerCase().includes(normalizedQuery) ||
                skill.description.toLowerCase().includes(normalizedQuery)
            )
            .map((skill) => skill.id)
        : [],
    [bankSkills, normalizedQuery, tab]
  )

  const tabs: { id: SkillTab; label: string }[] = [
    { id: 'all', label: t('skillsTabAll') },
    { id: 'personal', label: t('skillsTabPersonal') },
    { id: 'bank', label: t('skillsTabBank') },
    { id: 'builtin', label: t('skillsTabBuiltin') },
    { id: 'plugins', label: t('pluginsTabPlugins') },
    { id: 'tools', label: t('pluginsTabTools') },
  ]
  const tabId = (id: SkillTab) => `skills-tab-${id}`
  const panelId = (id: SkillTab) => `skills-panel-${id}`
  /* "New skill" belongs to the tabs that list the user's own skills. */
  const showNewSkill = tab === 'all' || tab === 'personal'

  const createSkill = () => {
    const created = addSkill({
      name: newSkillDraft.name,
      description: newSkillDraft.description,
      prompt: newSkillDraft.prompt,
    })
    setNewSkillOpen(false)
    setNewSkillDraft(EMPTY_SKILL_DRAFT)
    setQuery('')
    setTab('personal')
    showToast({ key: 'skillsNewCreated', params: { name: created.name } })
  }

  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      <div className={clsx(styles.page, styles.skillsPage, 'motion-page')}>
        <div className={styles.topBar}>
          {/* v0.7.1 (أمر «اعمل مثل صورة هذه 100%») — سهم رجوع حقيقي في أول
              الصفحة مثل المرجع: يعود لمساحة المحادثة */}
          <button
            type="button"
            className={styles.backButton}
            aria-label={t('skillsBackToChat')}
            onClick={backToChat}
          >
            <ArrowLeft size={18} aria-hidden />
          </button>
          <h1 className={styles.titleCentered}>{t('skillsCenterTitle')}</h1>
          <div className={styles.searchWrap}>
            {searchOpen ? (
              <div className={styles.search}>
                <Search size={14} aria-hidden />
                <input
                  type="text"
                  autoFocus
                  className={styles.searchInput}
                  placeholder={t('skillsSearchPlaceholder')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onBlur={() => {
                    if (!query.trim()) {
                      setSearchOpen(false)
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setQuery('')
                      setSearchOpen(false)
                    }
                  }}
                />
              </div>
            ) : (
              <button
                type="button"
                className={styles.searchCircle}
                aria-label={t('skillsSearchPlaceholder')}
                onClick={() => setSearchOpen(true)}
              >
                <Search size={16} aria-hidden />
              </button>
            )}
          </div>
        </div>

        <div className={styles.tabBar} role="tablist" aria-label={t('skillsTabSkills')}>
          {tabs.map((entry) => (
            <button
              key={entry.id}
              id={tabId(entry.id)}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              aria-controls={panelId(entry.id)}
              className={clsx(styles.tabChip, tab === entry.id && styles.tabChipActive)}
              onClick={() => setTab(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>

        {tab === 'plugins' ? (
          <div className={styles.panel} role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)}>
            <p className={styles.tabHint}>{t('pluginsTabPluginsHint')}</p>
            {visiblePlugins.length === 0 ? (
              <div className={styles.empty}>{t('pluginsEmptySearch')}</div>
            ) : (
              <div className={styles.list}>
                {visiblePlugins.map((plugin) => (
                  <PluginRow key={plugin.id} plugin={plugin} />
                ))}
              </div>
            )}
          </div>
        ) : tab === 'tools' ? (
          <div className={styles.panel} role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)}>
            <p className={styles.tabHint}>{t('pluginsTabToolsHint')}</p>
            {visibleTools.length === 0 ? (
              <div className={styles.empty}>{t('pluginsEmptySearch')}</div>
            ) : (
              <div className={styles.list}>
                {visibleTools.map((tool) => (
                  <ToolRow key={tool.id} tool={tool} />
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className={styles.panel} role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)}>
            {showNewSkill ? (
              newSkillOpen ? (
                <NewSkillForm
                  draft={newSkillDraft}
                  onDraftChange={setNewSkillDraft}
                  onCancel={() => setNewSkillOpen(false)}
                  onCreate={createSkill}
                />
              ) : (
                <button
                  type="button"
                  className={styles.newSkillButton}
                  onClick={() => setNewSkillOpen(true)}
                >
                  <PlusIcon size={16} aria-hidden />
                  {t('skillsNewTitle')}
                </button>
              )
            ) : null}
            {tab === 'bank' ? (
              visibleBank.length === 0 ? (
                <div className={styles.empty}>{t('skillsBankEmpty')}</div>
              ) : (
                <div className={styles.list}>
                  {visibleBank.map((id) => (
                    <BankRow key={id} id={id} />
                  ))}
                </div>
              )
            ) : visibleSkills.length === 0 && visibleBank.length === 0 ? (
              <div className={styles.empty}>
                {query.trim()
                  ? t('skillsEmptyTitle')
                  : tab === 'personal'
                    ? t('skillsEmptyTab')
                    : t('pluginsEmptySkills')}
              </div>
            ) : (
              <div className={styles.list}>
                {visibleSkills.map((id) => (
                  <SkillRow key={id} id={id} />
                ))}
                {tab === 'all' && visibleBank.length > 0 ? (
                  <>
                    <div className={styles.bankSectionLabel}>{t('skillsBankSection')}</div>
                    {visibleBank.map((id) => (
                      <BankRow key={id} id={id} />
                    ))}
                  </>
                ) : null}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
