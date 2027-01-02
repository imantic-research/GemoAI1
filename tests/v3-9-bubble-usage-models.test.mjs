import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const root = process.cwd()
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

test('user bubble: fixed LTR soft pill with shared right edge and inner unicode-bidi plaintext', () => {
  const tsx = read('src/components/messages/UserMessage.tsx')
  const css = read('src/components/messages/UserMessage.module.css')

  assert.ok(tsx.includes('styles.bubbleWrap'), 'bubble wrapper exists')
  assert.equal(tsx.includes('styles.bubbleTail'), false, 'protruding shark-fin SVG tail removed')
  assert.ok(tsx.includes('<span className={styles.bubbleText} dir="auto">'), 'inner text keeps auto bidi')
  assert.ok(!tsx.includes('<div className={styles.bubble} dir="auto">'), 'outer bubble div no longer flips direction')

  assert.ok(css.includes('direction: ltr;'), 'bubble container locked to LTR')
  assert.ok(css.includes('unicode-bidi: plaintext;'), 'inner text supports Arabic naturally without flipping UI')
  assert.ok(css.includes('border-radius: 20px;'), 'pill bubble radius applied')
  assert.ok(css.includes('border-end-end-radius: 6px;'), 'soft shared right-edge corner applied')
  assert.ok(css.includes('var(--dsw-specific-bubble)'), 'native theme bubble surface restored')
})

test('chat event separators: wavy/dashed/zigzag DecorativeSeparator dividers wired without CheckpointSeparator', () => {
  const tsx = read('src/components/messages/ChatEventSeparator.tsx')
  const listTsx = read('src/components/messages/MessageList.tsx')
  const decoTsx = read('src/components/base/DecorativeSeparator.tsx')

  assert.ok(tsx.includes('export const ModelSwitchSeparator'), 'ModelSwitchSeparator exported')
  assert.ok(tsx.includes('variant="zigzag"'), 'ModelSwitchSeparator uses zigzag style')
  assert.ok(tsx.includes('tone="accent"'), 'ModelSwitchSeparator uses accent neutral gray tone')
  assert.ok(tsx.includes('variant="wavy"'), 'SessionCompactedSeparator uses wavy style')
  assert.ok(tsx.includes('variant="dashed"'), 'MemorySavedSeparator uses dashed style')
  assert.ok(tsx.includes('data-event-separator="model-switch"'), 'model switch marker present')
  assert.equal(tsx.includes('export const CheckpointSeparator'), false, 'CheckpointSeparator removed')
  assert.ok(decoTsx.includes('role="separator"'), 'DecorativeSeparator keeps accessible role')

  assert.ok(listTsx.includes('<ModelSwitchSeparator'), 'ModelSwitchSeparator rendered in MessageList')
  assert.equal(listTsx.includes('<CheckpointSeparator'), false, 'CheckpointSeparator removed from MessageList')
})

test('usage redesign: segmented bar, alert threshold tick, 2-col legend & 30-day even-pace chart', () => {
  const tsx = read('src/components/settings/UsageIntelligence.tsx')
  const css = read('src/components/settings/UsageIntelligence.module.css')

  assert.ok(tsx.includes('segmentTrack'), 'multi-segment progress track present')
  assert.ok(tsx.includes('thresholdTick'), 'alert threshold tick marker present')
  assert.ok(tsx.includes('legendGrid'), '2-column model legend present')
  assert.ok(tsx.includes('Daily usage'), 'daily usage chart header present')
  assert.ok(tsx.includes('Even pace,'), 'even pace reference legend present')
  assert.ok(tsx.includes('paceLine'), 'dashed even pace reference line present')
  assert.ok(tsx.includes("daily.plan !== 'free' ? ("), 'upgrade guard preserved')
  assert.ok(tsx.includes('sessionRows') && tsx.includes('useChatStore'), 'session breakdown preserved')
  assert.ok(css.includes('grid-template-columns: repeat(30,'), '30-bar daily grid defined')
})

test('providers page: simplified to Base URL, API Key, and Model inputs', () => {
  const tsx = read('src/components/settings/ProviderCenter.tsx')

  assert.ok(tsx.includes("t('pcUrlLabel')"), 'Base URL input present')
  assert.ok(tsx.includes("t('pcApiKeyLabel')"), 'API Key input present')
  assert.ok(tsx.includes("t('pcModelLabel')"), 'Model input present')
  assert.equal(tsx.includes('CatalogBrowser'), false, 'cluttered catalog browser removed')
  assert.equal(tsx.includes("t('pcProtocolLabel')"), false, 'extra protocol dropdown removed')
  assert.equal(tsx.includes('runProviderDiagnostics'), false, 'diagnostics dump removed from simple form')
})

test('models settings page: wired in Settings, nav, i18n, preferences store & composer picker', () => {
  const modelsTsx = read('src/components/settings/ModelsSettings.tsx')
  const settingsTsx = read('src/components/settings/SettingsDialog.tsx')
  const stateTs = read('src/components/settings/settingsDialogState.ts')
  const navTs = read('src/services/nav.ts')
  const prefsTs = read('src/services/providers/providerPreferences.ts')
  const storeTs = read('src/services/providers/store.ts')
  const pickerTsx = read('src/components/chatInput/ModelPicker.tsx')
  const enTs = read('src/i18n/en.ts')

  assert.equal(modelsTsx.includes('Default model'), false, 'Defaults card Default model removed')
  assert.equal(modelsTsx.includes('Default effort'), false, 'Defaults card Default effort slider removed')
  assert.equal(modelsTsx.includes('>Defaults<'), false, 'Defaults heading removed')
  assert.ok(modelsTsx.includes('Search models'), 'Search models input present')
  assert.equal(modelsTsx.includes('Add model'), false, 'Add model button removed')
  assert.ok(modelsTsx.includes('role="switch"'), 'model visibility toggle switch present')

  assert.ok(settingsTsx.includes("value: 'models'"), 'Models tab listed in SettingsDialog')
  assert.ok(settingsTsx.includes('<ModelsSettings />'), 'ModelsSettings mounted in SettingsDialog')
  assert.ok(stateTs.includes("'models'"), 'models included in SettingsSection')
  assert.ok(navTs.includes("models: 'models'"), '/settings/models route registered')
  assert.ok(enTs.includes("settingsSectionModels: 'Models'"), 'Models label key present')

  assert.ok(prefsTs.includes('useDisabledModels'), 'disabled models store added')
  assert.ok(prefsTs.includes('toggleModelEnabled'), 'toggleModelEnabled exported')
  assert.ok(prefsTs.includes('setModelsEnabledBatch'), 'batch enable/disable exported')
  assert.ok(storeTs.includes('addCustomModel') && storeTs.includes('removeCustomModel'), 'custom model store helpers exported')
  assert.ok(pickerTsx.includes('useDisabledModels'), 'composer ModelPicker respects disabled model toggles')
})

test('memory saving reliability: IDB hydration syncs mirror, conflict-replaced counted, updateMemory exported', () => {
  const storeTs = read('src/services/memory/store.ts')
  const extractTs = read('src/services/memory/extract.ts')

  assert.ok(storeTs.includes('write(merged)'), 'IDB hydration writes merged entries back to localStorage mirror')
  assert.ok(storeTs.includes('export const updateMemory'), 'updateMemory helper exported for inline editing')
  assert.ok(extractTs.includes("result === 'conflict-replaced'"), 'conflict-replaced updates count as saved during extraction')
})
