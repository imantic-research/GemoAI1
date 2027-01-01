#!/usr/bin/env node
// v3.9 contract tests — integrations wiring. The integrations store has carried
// complete actions without a caller (togglePlugin, setToolConfig, addSkill,
// updateSkill, removeSkill); these tests pin the wiring that now calls them,
// the rule that only entries the app really reads get a switch, the removal of
// the dead `botCharacter` setting, and the motion / theme contracts of the CSS
// that was added.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const strip = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const srcFiles = readdirSync(resolve(root, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((rel) => /\.(ts|tsx)$/.test(rel) && !rel.endsWith('.d.ts'))
  .map((rel) => `src/${rel.replace(/\\/g, '/')}`)
  .sort()

/* Copied from tests/v3-8-1-review-fixes.test.mjs: the entry and everything it
   imports (zustand, react, the engine settings) are bundled into one data:
   module, so nothing has to resolve from node_modules at import time. */
const loadModule = async (entry, externals = []) => {
  const result = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    external: externals,
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}

/* The store reads localStorage while it is evaluated, so the shim comes first. */
const storage = new Map()
globalThis.localStorage ??= {
  store: storage,
  getItem(key) {
    return storage.get(key) ?? null
  },
  setItem(key, value) {
    storage.set(key, String(value))
  },
  removeItem(key) {
    storage.delete(key)
  },
}

const store = await loadModule('src/services/integrations/store.ts')

const center = strip(read('src/components/plugins/PluginCenter.tsx'))
const detail = strip(read('src/components/plugins/SkillDetailPage.tsx'))
const storeSrc = strip(read('src/services/integrations/store.ts'))
const i18n = read('src/i18n/en.ts')
const i18nKeys = new Set([...i18n.matchAll(/^\s{2}([A-Za-z0-9_]+):/gm)].map((match) => match[1]))

/* -------------------------------------------------------------------------- */
/* Source contracts — Plugin Center                                           */
/* -------------------------------------------------------------------------- */

test('Plugin Center: the plugin and tool switches call togglePlugin / setToolConfig and show the store state', () => {
  assert.ok(center.includes('togglePlugin(plugin.id, value)'), 'the plugin switch is wired to togglePlugin')
  assert.ok(center.includes('setToolConfig(tool.key, { enabled: value })'), 'the tool switch is wired to setToolConfig')
  assert.ok(center.includes('checked={plugin.enabled}') && center.includes('checked={tool.enabled}'), 'each switch reflects the store value')
  assert.ok(center.includes('checked={skill.enabled}') && center.includes('toggleSkill(id, value)'), 'the existing skill switch is kept')
  assert.ok(center.includes("label={name}") && center.includes('label={meta.label}'), 'every switch has an accessible name')
})

test('Plugin Center: a plugin gets a switch only when a feature really reads its flag (no decorative switches)', () => {
  const setBody = /SWITCHABLE_PLUGIN_IDS: ReadonlySet<string> = new Set\(\[([\s\S]*?)\]\)/.exec(center)
  assert.ok(setBody, 'the switchable plugin set is declared')
  const switchable = [...setBody[1].matchAll(/'([^']+)'/g)].map((match) => match[1])
  assert.ok(switchable.length > 0)

  const consumers = new Set()
  for (const rel of srcFiles) {
    if (rel.endsWith('services/integrations/store.ts') || rel.endsWith('plugins/PluginCenter.tsx')) {
      continue
    }
    for (const match of strip(read(rel)).matchAll(/isPluginEnabled\('([^']+)'\)/g)) {
      consumers.add(match[1])
    }
  }
  assert.ok(consumers.size > 0, 'some feature reads isPluginEnabled')
  assert.deepEqual([...switchable].sort(), [...consumers].sort(), 'the set equals the real consumers — add an id here when a new consumer appears')

  const known = [...storeSrc.matchAll(/id: '(plugin-[a-z-]+)'/g)].map((match) => match[1])
  for (const id of switchable) {
    assert.ok(known.includes(id), `${id} is a plugin the store defines`)
  }
  assert.ok(known.length > switchable.length, 'at least one store plugin has no consumer and is therefore not listed')
})

test('Plugin Center: tool switches cover exactly the keys the tool registry consults', () => {
  assert.ok(center.includes('listTools().flatMap(') && center.includes('tool.settingsKey'), 'the live keys are read from the registry, not copied')
  assert.ok(center.includes('SWITCHABLE_TOOL_KEYS.has(tool.key)'), 'an entry no registered tool declares gets no switch')
  const registry = strip(read('src/services/tools/core/registry.ts'))
  assert.ok(registry.includes('!isToolEnabled(base.settingsKey)'), 'the registry skips a tool whose settingsKey is disabled — the switch changes what the model receives')
  assert.ok(center.includes('getToolMeta(tool.key)'), 'labels come from the store resolver of labelKey')
  assert.ok(storeSrc.includes('export const getToolMeta = (key: ToolKey)'), 'the store exposes the one small getter the UI needed')
})

test('Plugin Center: the New skill form validates the draft before addSkill and reports problems as an alert', () => {
  assert.ok(center.includes('addSkill({'), 'the form creates through the store')
  const form = center.slice(center.indexOf('const NewSkillForm ='))
  assert.ok(form.includes('validateSkillDraft(draft)') && form.indexOf('validateSkillDraft(draft)') < form.indexOf('onCreate()'), 'validation runs before the create action')
  const validate = center.slice(center.indexOf('export const validateSkillDraft'), center.indexOf('export const SkillDraftFields'))
  assert.ok(validate.includes("draft.name.trim().length === 0") && validate.includes("return 'skillsFormNameEmpty'"), 'an empty name is refused')
  assert.ok(validate.includes("prompt.length === 0") && validate.includes("return 'skillsFormPromptEmpty'"), 'an empty prompt is refused')
  assert.ok(validate.includes("prompt.length > SKILL_PROMPT_MAX") && validate.includes("return 'skillsFormPromptTooLong'"), 'a prompt over the store budget is refused')
  // The budget is the one the store applies when it builds the model prompt.
  const storeLimit = /MAX_PER_SKILL = ([\d_]+)/.exec(storeSrc)?.[1]
  const uiLimit = /SKILL_PROMPT_MAX = ([\d_]+)/.exec(center)?.[1]
  assert.ok(storeLimit && uiLimit, 'both limits are declared')
  assert.equal(uiLimit, storeLimit, 'the form limit mirrors the store budget')
  assert.ok(center.includes('role="alert"'), 'the validation message is an alert')
  assert.ok(center.includes('htmlFor={`${id}-name`}') && center.includes('id={`${id}-name`}'), 'the name field has a real label')
})

/* -------------------------------------------------------------------------- */
/* Source contracts — skill detail page                                      */
/* -------------------------------------------------------------------------- */

test('skill detail: Edit saves through updateSkill and keeps the enabled switch untouched', () => {
  assert.ok(detail.includes('updateSkill(skill.id, {'), 'edit mode saves through the store')
  const save = detail.slice(detail.indexOf('const saveEdit ='))
  assert.ok(save.includes('validateSkillDraft(draft)') && save.indexOf('validateSkillDraft(draft)') < save.indexOf('updateSkill(skill.id, {'), 'the draft is validated before it reaches the store')
  assert.ok(save.includes('enabled: skill.enabled'), 'editing never flips the switch')
  assert.ok(save.includes('prompt: draft.prompt.trim()') && save.includes('name,'), 'the store receives trimmed text (it trims nothing on update)')
  assert.ok(detail.includes("t('skillsEditAction')") && detail.includes("t('skillsEditSave')") && detail.includes("t('cancel')"), 'Edit, Save and Cancel are real buttons')
  assert.ok(detail.includes('noValidate') && detail.includes('<form'), 'the edit surface is a form (Enter in a field submits)')
})

test('skill detail: Delete is a two-click confirm, calls removeSkill, and returns to the skills list like the back button', () => {
  assert.ok(detail.includes('removeSkill(skill.id)'), 'the delete action calls the store')
  const click = detail.slice(detail.indexOf('const clickDelete ='))
  const arm = click.indexOf('setArmedDeleteId(skillId)')
  const remove = click.indexOf('removeSkill(skill.id)')
  assert.ok(click.includes('if (!deleteArmed) {') && arm !== -1 && remove !== -1, 'the handler exists')
  assert.ok(arm < remove, 'the first click only arms the confirm; the delete happens on a later click')
  assert.ok(detail.includes('aria-pressed={deleteArmed}'), 'the armed state is announced')
  assert.ok(detail.includes("t('skillsDeleteConfirm')") && detail.includes("t('skillsDeleteWarning')"), 'the confirm step is labelled and explained')
  assert.ok(detail.includes("t('skillsDeleteRejected')") && detail.includes('setDeleteRejected(true)'), 'a refused delete is reported, not silently ignored')
  assert.ok(detail.includes('role="alert"'), 'the rejection is an alert')
  assert.ok(/removeSkill\(skill\.id\)[\s\S]*?openPage\('plugins'\)/.test(click), 'a successful delete navigates to the skills list')
  assert.ok(detail.includes("onClick={() => openPage('plugins')}"), '…the same way the page\'s back button does')
})

test('skill detail: editability follows the store rules exactly (built-in skills are never deleted, learned skills have no editor)', () => {
  assert.ok(/export const removeSkill = [\s\S]*?if \(skill\?\.builtIn\) \{\s*return false/.test(storeSrc), 'the store refuses to remove a built-in skill')
  assert.ok(detail.includes('skill !== undefined && !skill.builtIn'), 'Delete is offered only where the store does not refuse')
  const update = storeSrc.slice(storeSrc.indexOf('export const updateSkill'), storeSrc.indexOf('export const removeSkill'))
  assert.equal(update.includes('builtIn'), false, 'updateSkill has no built-in guard, so Edit is offered on every skill of the store')
  assert.ok(detail.includes('editing && skill ?') && detail.includes("t('skillsEditAction')"), 'Edit exists for store skills')
  // Learned (Bank) skills live in another store: it removes them but offers no update action.
  const bank = strip(read('src/services/tools/skills.ts'))
  assert.equal(/export const updateSkill/.test(bank), false, 'the Bank store has nothing to save an edit through')
  assert.ok(detail.includes('removeBankSkill(plainId)'), 'a learned skill can still be deleted')
})

/* -------------------------------------------------------------------------- */
/* Dead setting                                                               */
/* -------------------------------------------------------------------------- */

test('settings: botCharacter is gone from the roots and nothing migrates its stored key', () => {
  const settings = read('src/services/settings.ts')
  for (const needle of ['botCharacter', 'bot-character', 'BotCharacter']) {
    assert.equal(settings.includes(needle), false, `${needle} is removed from settings.ts`)
  }
  const workerFiles = readdirSync(resolve(root, 'worker/src'), { recursive: true, encoding: 'utf8' })
    .filter((rel) => rel.endsWith('.ts'))
    .map((rel) => `worker/src/${rel.replace(/\\/g, '/')}`)
  for (const rel of [...srcFiles, 'server.ts', ...workerFiles]) {
    assert.equal(read(rel).includes('chat-demo:bot-character'), false, `${rel} does not touch the stored key`)
  }
  // The rest of the settings API around the removed lines is intact.
  for (const name of ['setThinking', 'setSiderCollapsed', 'setReplyStyle', 'setReduceMotion', 'setToolsEnabled']) {
    assert.ok(settings.includes(`export const ${name} =`), `${name} still exists`)
  }
})

/* -------------------------------------------------------------------------- */
/* CSS and copy contracts                                                     */
/* -------------------------------------------------------------------------- */

test('CSS: the plugin center and skill detail styles keep the motion and theme contracts', () => {
  for (const rel of ['src/components/plugins/PluginCenter.module.css', 'src/components/plugins/SkillDetailPage.module.css']) {
    const raw = read(rel)
    const css = raw.replace(/\/\*[\s\S]*?\*\//g, '')
    assert.equal(/@media[^{]*prefers-reduced-motion/.test(css), false, `${rel}: no OS reduce-motion gate`)
    // `filter: blur` on the element itself; `backdrop-filter` is a different property.
    assert.equal(/(^|[^-])filter:\s*blur\(/m.test(css), false, `${rel}: no blur filter`)
    // The v3.9 block starts at its banner comment; only the rules after it are new.
    const start = raw.indexOf('v3.9 —')
    assert.ok(start !== -1, `${rel}: the v3.9 block exists`)
    const added = raw.slice(start).replace(/\/\*[\s\S]*?\*\//g, '')
    assert.equal(/#[0-9a-f]{3,8}\b/i.test(added), false, `${rel}: no hard-coded colours in the added rules`)
    assert.equal(/rgba?\(/.test(added), false, `${rel}: no hard-coded rgb() in the added rules`)
    assert.equal(/\b(margin|padding)-(left|right)\b|\b(left|right):/.test(added), false, `${rel}: logical properties only`)
    assert.equal(/text-align:\s*(left|right)\b/.test(added), false, `${rel}: no physical text alignment`)
    assert.ok(added.includes('var(--dsw-'), `${rel}: the added rules use theme tokens`)
  }
})

test('i18n: every key the two pages use exists, prefixed plugins / skills', () => {
  const addedKeys = [
    'pluginsTabPlugins', 'pluginsTabTools', 'pluginsTabPluginsHint', 'pluginsTabToolsHint', 'pluginsEmptySearch',
    'skillsFormNameLabel', 'skillsFormNamePlaceholder', 'skillsFormDescriptionLabel', 'skillsFormDescriptionPlaceholder',
    'skillsFormPromptLabel', 'skillsFormPromptPlaceholder', 'skillsFormPromptCount', 'skillsFormNameEmpty',
    'skillsFormPromptEmpty', 'skillsFormPromptTooLong',
    'skillsNewTitle', 'skillsNewCreate', 'skillsNewCreated',
    'skillsEditAction', 'skillsEditTitle', 'skillsEditSave', 'skillsEditSaved',
    'skillsDeleteAction', 'skillsDeleteConfirm', 'skillsDeleteWarning', 'skillsDeleteRejected',
  ]
  for (const key of addedKeys) {
    assert.ok(i18nKeys.has(key), `${key} exists in en.ts`)
    assert.ok(/^(plugins|skills)/.test(key), `${key} is prefixed plugins / skills`)
  }
  for (const [rel, source] of [['PluginCenter.tsx', center], ['SkillDetailPage.tsx', detail]]) {
    const used = new Set([
      ...[...source.matchAll(/\bt\('([A-Za-z0-9_]+)'/g)].map((match) => match[1]),
      ...[...source.matchAll(/key: '([A-Za-z0-9_]+)'/g)].map((match) => match[1]),
    ])
    for (const key of used) {
      assert.ok(i18nKeys.has(key), `${rel}: "${key}" is a translation key`)
    }
    assert.ok(used.size > 10, `${rel}: the pages are translated through en.ts`)
  }
})

/* -------------------------------------------------------------------------- */
/* The real store                                                             */
/* -------------------------------------------------------------------------- */

test('store: togglePlugin and setToolConfig flip `enabled`, the readers follow, and the state is persisted', () => {
  const state = () => store.useIntegrations.getState()
  assert.equal(store.isPluginEnabled('plugin-mermaid'), true)
  store.togglePlugin('plugin-mermaid', false)
  assert.equal(store.isPluginEnabled('plugin-mermaid'), false, 'isPluginEnabled is what the features read')
  assert.equal(state().plugins.find((plugin) => plugin.id === 'plugin-mermaid').enabled, false)
  assert.equal(state().plugins.filter((plugin) => !plugin.enabled).length, 1, 'the other plugins are untouched')
  store.togglePlugin('plugin-mermaid', true)
  assert.equal(store.isPluginEnabled('plugin-mermaid'), true)
  // The UI lists only these plugins; each one has a reader in the app (asserted above).
  for (const id of ['plugin-voice-input', 'plugin-mermaid', 'plugin-math', 'plugin-follow-ups']) {
    assert.ok(state().plugins.some((plugin) => plugin.id === id), `${id} is a store plugin`)
  }

  store.setToolConfig('web_search', { enabled: false })
  assert.equal(store.isToolEnabled('web_search'), false, 'isToolEnabled is what the tool registry reads')
  assert.equal(store.isToolEnabled('web_open'), true)
  assert.equal(state().tools.find((tool) => tool.key === 'web_search').enabled, false)
  assert.equal(state().tools.length, 16, 'no tool entry is added or removed')
  const saved = JSON.parse(globalThis.localStorage.getItem('chat-demo:integrations'))
  assert.equal(saved.tools.find((tool) => tool.key === 'web_search').enabled, false, 'the switch survives a reload')
  store.setToolConfig('web_search', { enabled: true })
  assert.equal(store.isToolEnabled('web_search'), true)

  assert.equal(store.getToolMeta('web_search').label, 'Web search', 'the getter resolves the entry label')
  assert.ok(store.getToolMeta('web_search').description.length > 0)
})

test('store: addSkill → updateSkill → removeSkill round-trip; built-in skills are refused', () => {
  const state = () => store.useIntegrations.getState()
  const before = state().skills.length
  const created = store.addSkill({ name: '  Release notes  ', description: '  Use for release notes.  ', prompt: 'Write the release notes.' })
  assert.equal(created.builtIn, false)
  assert.equal(created.category, 'custom')
  assert.equal(created.enabled, true)
  assert.equal(created.name, 'Release notes', 'the store trims the name')
  assert.equal(created.description, 'Use for release notes.', 'the store trims the description')
  assert.equal(state().skills.length, before + 1)
  assert.ok(store.listEnabledSkillNames().includes('Release notes'))
  assert.ok(store.getSkillPrompt().includes('Write the release notes.'), 'a new enabled skill reaches the model prompt')

  store.updateSkill(created.id, { name: 'Release Notes Pro', prompt: 'Write sharper release notes.', enabled: false, description: undefined })
  const updated = state().skills.find((skill) => skill.id === created.id)
  assert.equal(updated.name, 'Release Notes Pro')
  assert.equal(updated.enabled, false)
  assert.equal(updated.description, undefined, 'an emptied description is cleared')
  assert.equal(store.listEnabledSkillNames().includes('Release Notes Pro'), false, 'a disabled skill stops contributing')
  assert.equal(store.getSkillPrompt().includes('Write sharper release notes.'), false)

  store.updateSkill(created.id, { name: 'Release Notes Pro', prompt: 'Write sharper release notes.', enabled: true })
  assert.ok(store.getSkillPrompt().includes('Write sharper release notes.'), 're-enabling restores it')

  assert.equal(store.removeSkill(created.id), true)
  assert.equal(state().skills.some((skill) => skill.id === created.id), false)
  assert.equal(state().skills.length, before)

  const seed = state().skills.find((skill) => skill.builtIn)
  assert.ok(seed, 'the store carries built-in seeds')
  assert.equal(store.removeSkill(seed.id), false, 'a built-in skill is refused')
  assert.ok(state().skills.some((skill) => skill.id === seed.id), '…and is kept')
  // The store's edit rule: no built-in guard on update (the UI follows it).
  store.updateSkill(seed.id, { name: seed.name, prompt: seed.prompt, enabled: seed.enabled })
  assert.equal(state().skills.find((skill) => skill.id === seed.id).builtIn, true)
})
