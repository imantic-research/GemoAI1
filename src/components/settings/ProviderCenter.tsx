import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { HeroIcon } from '../base/heroIcons.js'
import {
  IconCheckOutline16,
  IconCloseOutline16,
  IconEditOutline16,
  IconPlusOutline16,
  IconRefreshOutline16,
  IconRightUpOutline14,
  IconTrashOutline16,
} from '../base/icons.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { classifyApiError } from '../../services/api/errors.js'
import { ApiError } from '../../services/api/client.js'
import {
  setImageGenTarget,
  useSettings,
} from '../../services/settings.js'
import {
  GEMO_CLOUD_PROVIDER_ID,
  addProvider,
  getProviderContext,
  normalizeBaseUrl,
  refreshProviderModels,
  removeProvider,
  setActiveProvider,
  setProviderDefaultModel,
  updateProviderInput,
  useProviders,
  verifyProvider,
} from '../../services/providers/store.js'
import { isChatCapableModel } from '../../services/providers/modelModality.js'
import { isImageModel } from '../../services/api/imageGen.js'
import { resolveImageGen, testImageGeneration } from '../../services/providers/store.js'
import type { SelectOption } from '../base/Select.js'
import { PROVIDER_CATALOG, catalogModel, type ProviderCatalogEntry } from '../../services/providers/catalog.js'
import type { Provider } from '../../services/providers/types.js'
import { notifyTestResult } from '../../services/notifications/store.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import settingsStyles from './Settings.module.css'
import styles from './ProviderCenter.module.css'

/* v2.3 (أمر «حسن تصميم صفحه provider and personlyte بي دقه… بي تفاصيل ايقونات
 * Freehand مثل تصمييم كلاود صفحه») — لوحة المزودين بجودة صفحة Gemo Cloud:
 * بطاقة هوية لكل مزود بأيقونة Freehand Duotone حقيقية وقرص لوني ثابت، سطر
 * تفاصيل (المضيف + عدد النماذج)، حالة نشطة بشريط علامة تجارية، وأقسام
 * النماذج الافتراضية/توليد الصور بشارات أيقونات — كل التفاصيل الحية
 * (اختبار/تحرير/حذف/تفعيل) كما هي بلا مساس بالمنطق. */

/* الجولة 9 — لوحة ألوان هوية المزود: لون ثابت لكل اسم (hash بسيط ومستقر) */
const AVATAR_HUES = ['#3964fe', '#8b5cf6', '#10b981', '#f59e0b', '#ec4899', '#14b8a6', '#f97316', '#6366f1']
const avatarHue = (name: string) => {
  let sum = 0
  for (const ch of name) {
    sum += ch.charCodeAt(0)
  }
  return AVATAR_HUES[sum % AVATAR_HUES.length]
}

/* v2.4 — أيقونة Heroicons هوية لكل مزود: Gemo Cloud بغيومتها دائماً، وكل
 * مزود آخر بأيقونة رسمية ثابتة مشتقة من اسمه (نفس المزود = نفس الأيقونة). */
const IDENTITY_ICONS = ['globe-alt', 'bolt', 'square-3-stack-3d', 'signal', 'shield-check', 'circle-stack', 'adjustments-vertical', 'cube'] as const
const providerIdentityIcon = (provider: Provider): string => {
  if (provider.id === GEMO_CLOUD_PROVIDER_ID) {
    return 'cloud'
  }
  const lower = provider.name.toLowerCase()
  if (/(deepseek|dpsk)/.test(lower)) {
    return 'academic-cap'
  }
  if (/(openai|gpt|chatgpt)/.test(lower)) {
    return 'sparkles'
  }
  if (/(claude|anthropic)/.test(lower)) {
    return 'identification'
  }
  if (/(gemini|google)/.test(lower)) {
    return 'star'
  }
  if (/(grok|xai)/.test(lower)) {
    return 'bolt'
  }
  if (/(meta|llama|mistral)/.test(lower)) {
    return 'cpu-chip'
  }
  let sum = 0
  for (const ch of provider.name) {
    sum += ch.charCodeAt(0)
  }
  return IDENTITY_ICONS[sum % IDENTITY_ICONS.length]
}

type EditState = { mode: 'closed' } | { mode: 'add' } | { mode: 'edit'; provider: Provider }

type PresetId = 'catalog' | 'custom'

const friendlyTestError = (
  error: unknown
): { key: TranslationKey; params?: Record<string, string | number> } => {
  const condition = classifyApiError(error)
  switch (condition) {
    case 'unauthorized':
      return { key: 'replyInvalidApiKey' }
    case 'insufficientBalance':
      return { key: 'replyInsufficientBalance' }
    case 'rateLimited':
      return { key: 'replyRateLimited' }
    case 'serverBusy':
      return { key: 'completionServerBusyToast' }
    case 'network':
      if (error instanceof ApiError && /CORS|cross-origin/i.test(error.message)) {
        return { key: 'providerTestCorsBlocked' }
      }
      return { key: 'commonNetworkErrorToast' }
    case 'tooLarge':
      return { key: 'providerErrorTooLarge' }
    default:
      return {
        key: 'notificationProviderErrorBody',
        params: { message: error instanceof Error ? error.message : 'unknown error' },
      }
  }
}

const hostOf = (baseUrl: string): string => {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl)) {
    return baseUrl
  }
  try {
    return new URL(baseUrl).host || baseUrl
  } catch {
    return baseUrl
  }
}

const authStyleOf = (baseUrl: string): 'anthropic' | 'bearer' => {
  try {
    const host = new URL(baseUrl).hostname
    return /(^|\.)anthropic\.com$/i.test(host) ? 'anthropic' : 'bearer'
  } catch {
    return 'bearer'
  }
}

export const ProviderCenter = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const [edit, setEdit] = useState<EditState>({ mode: 'closed' })

  return (
    <>
      <div className={clsx(settingsStyles.cell, styles.header)}>
        {/* الجولة 9 — شارة رأس بتدرج هوية (لغة التصميم الكرياتيف الموحدة) */}
        <span className={styles.headerIcon} aria-hidden>
          <HeroIcon name="cloud" size={18} />
        </span>
        <div className={styles.titleWrap}>
          <div className={styles.title}>{t('pcTitle')}</div>
          <div className={styles.subtitle}>{t('pcSubtitle')}</div>
        </div>
        <Button
          variant="primary"
          size="m"
          className={settingsStyles.cellButton}
          onClick={() => setEdit({ mode: 'add' })}
        >
          <IconPlusOutline16 />
          {t('providerAdd')}
        </Button>
      </div>
      <div
        role="radiogroup"
        aria-label={t('pcTitle')}
        className={clsx(styles.list, providers.length > 4 && styles.listScroll)}
      >
        {providers.map((provider) => (
          <ProviderRow
            key={provider.id}
            provider={provider}
            active={provider.id === activeId}
            onActivate={() => setActiveProvider(provider.id)}
            onEdit={() => setEdit({ mode: 'edit', provider })}
          />
        ))}
      </div>
      <DefaultModelSection />
      <ImageModelSection />
      <div className={styles.securityNote}>
        <span className={styles.securityIcon} aria-hidden>
          <HeroIcon name="lock-closed" size={15} />
        </span>
        <span className={styles.securityText}>{t('pcSecurityNote')}</span>
      </div>
      {edit.mode !== 'closed' ? (
        <ProviderEditDialog edit={edit} onClose={() => setEdit({ mode: 'closed' })} />
      ) : null}
    </>
  )
}

const ProviderRow = ({
  provider,
  active,
  onActivate,
  onEdit,
}: {
  provider: Provider
  active: boolean
  onActivate: () => void
  onEdit: () => void
}) => {
  const t = useTranslate()
  const [testing, setTesting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const resultTimer = useRef<number>(0)

  useEffect(() => () => window.clearTimeout(resultTimer.current), [])

  const clearResult = () => {
    window.clearTimeout(resultTimer.current)
    setResult(null)
  }

  const showResult = (ok: boolean, text: string) => {
    window.clearTimeout(resultTimer.current)
    setResult({ ok, text })
    resultTimer.current = window.setTimeout(() => setResult(null), 8000)
  }

  const failureText = (error: unknown): string => {
    const failure = friendlyTestError(error)
    return t(failure.key, failure.params)
  }

  const test = async () => {
    if (testing) {
      return
    }
    setTesting(true)
    clearResult()
    try {
      const error = await verifyProvider(getProviderContext(provider))
      if (error) {
        showResult(false, failureText(error))
        notifyTestResult(
          'error',
          { key: 'notificationTestFailed', params: { name: provider.name } },
          friendlyTestError(error)
        )
        return
      }
      const refreshed = await refreshProviderModels(provider.id)
      showResult(!refreshed.error, refreshed.error ? failureText(refreshed.error) : t('pcTestOk'))
      notifyTestResult(
        refreshed.error ? 'error' : 'success',
        {
          key: refreshed.error ? 'notificationTestFailed' : 'notificationTestPassed',
          params: { name: provider.name },
        },
        refreshed.error
          ? friendlyTestError(refreshed.error)
          : refreshed.models.length > 0
            ? { key: 'notificationModelsDiscovered', params: { count: refreshed.models.length } }
            : null
      )
    } finally {
      setTesting(false)
    }
  }

  const remove = () => {
    setConfirming(false)
    if (removeProvider(provider.id)) {
      notifyTestResult(
        'success',
        { key: 'notificationProviderRemoved', params: { name: provider.name } },
        null
      )
    }
  }

  const chatModels = provider.models.filter((model) => isChatCapableModel(model))

  return (
    <div className={clsx(styles.item, active && styles.itemActive)}>
      <div className={styles.row}>
        <button
          type="button"
          role="radio"
          aria-checked={active}
          className={styles.activate}
          aria-label={t('providerActivate', { name: provider.name })}
          onClick={onActivate}
        >
          <span className={clsx(styles.radio, active && styles.radioActive)}>
            {active ? <IconCheckOutline16 /> : null}
          </span>
        </button>
        {/* v2.3 — قرص هوية المزود بأيقونة Freehand Duotone حقيقية بلون ثابت
            مشتق من الاسم (نفس المزود = نفس اللون والأيقونة دائماً) */}
        <span
          className={clsx(styles.identity, active && styles.identityActive)}
          style={{ '--avatar-c': avatarHue(provider.name) } as React.CSSProperties}
          aria-hidden
        >
          <HeroIcon name={providerIdentityIcon(provider)} size={17} />
        </span>
        <div className={styles.identityText}>
          <div className={styles.nameRow}>
            <span className={styles.name}>{provider.name}</span>
            {active ? (
              <span className={clsx(styles.pill, styles.pillActive)}>
                <HeroIcon name="check" size={10} />
                {t('providerActiveTag')}
              </span>
            ) : null}
          </div>
          <div className={styles.detailRow}>
            {provider.builtIn ? (
              <span className={styles.builtinNote}>{t('providerBuiltInManaged')}</span>
            ) : (
              <span className={styles.host} title={provider.baseUrl}>
                {hostOf(provider.baseUrl)}
              </span>
            )}
            <span className={styles.modelCount} aria-hidden>
              <HeroIcon name="cpu-chip" size={11} />
              {t('pcModelCount', { count: chatModels.length })}
            </span>
          </div>
        </div>
        {provider.builtIn ? null : confirming ? (
          <>
            <span className={styles.confirmText}>{t('pcDeleteAsk')}</span>
            <IconButton
              className={styles.danger}
              icon={<IconTrashOutline16 />}
              tooltip={t('delete')}
              onClick={remove}
            />
            <IconButton
              icon={<IconCloseOutline16 />}
              tooltip={t('cancel')}
              onClick={() => setConfirming(false)}
            />
          </>
        ) : (
          <div className={styles.actions}>
            <IconButton
              icon={testing ? <span className={styles.spinner} /> : <IconRefreshOutline16 />}
              tooltip={t('providerTest')}
              disabled={testing}
              onClick={() => void test()}
            />
            <IconButton
              icon={<IconEditOutline16 />}
              tooltip={t('providerEdit')}
              onClick={onEdit}
            />
            <IconButton
              icon={<IconTrashOutline16 />}
              tooltip={t('providerDelete')}
              onClick={() => setConfirming(true)}
            />
          </div>
        )}
      </div>
      {result ? (
        <div className={clsx(styles.result, result.ok ? styles.resultOk : styles.resultFail)}>
          {result.ok ? <IconCheckOutline16 /> : <IconCloseOutline16 />}
          <span className={styles.resultText} title={result.text}>
            {result.text}
          </span>
          <button
            type="button"
            className={styles.resultClose}
            aria-label={t('close')}
            onClick={clearResult}
          >
            <IconCloseOutline16 />
          </button>
        </div>
      ) : null}
    </div>
  )
}

const ImageModelSection = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const imageProviderId = useSettings((state) => state.imageProviderId)
  const imageModelId = useSettings((state) => state.imageModelId)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<'ok' | 'failed' | null>(null)

  const providerOptions: SelectOption<string>[] = [
    { value: '', label: t('imageModelProviderAuto') },
    ...providers.map((item) => ({ value: item.id, label: item.name })),
  ]
  const selectedProvider = imageProviderId
    ? (providers.find((item) => item.id === imageProviderId) ?? null)
    : null
  const imageModels = (selectedProvider?.models ?? []).filter((model) => isImageModel(model))
  const modelOptions: SelectOption<string>[] = [
    { value: '', label: t('imageModelAutoModel') },
    ...imageModels.map((model) => ({ value: model.id, label: model.name })),
  ]

  const resolution = resolveImageGen()
  const resolvedLabel =
    resolution.target && resolution.layer !== 'none'
      ? t('imageModelResolved', { model: resolution.target.modelId, provider: resolution.target.provider.name })
      : t('imageModelNone')

  const runTest = async () => {
    if (testing || resolution.target === null) {
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      const result = await testImageGeneration(resolution.target)
      setTestResult(result.ok ? 'ok' : 'failed')
    } catch {
      setTestResult('failed')
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className={clsx(settingsStyles.cell, styles.imageModelSection)}>
      <div className={settingsStyles.row}>
        <span className={styles.sectionBadge} aria-hidden>
          <HeroIcon name="photo" size={16} />
        </span>
        <div className={settingsStyles.text}>
          <div className={settingsStyles.label}>{t('imageModelTitle')}</div>
          <div className={settingsStyles.description}>{resolvedLabel}</div>
        </div>
        <div className={styles.modelActions}>
          {resolution.target && resolution.layer !== 'none' ? (
            <Button variant="outlined" size="s" disabled={testing} onClick={() => void runTest()}>
              {testing ? <span className={styles.spinner} /> : null}
              {testing ? t('imageModelTesting') : t('imageModelTest')}
            </Button>
          ) : null}
        </div>
      </div>
      <div className={styles.imageModelRows}>
        <label className={styles.imageModelField}>
          <span className={styles.imageModelLabel}>{t('imageModelProviderLabel')}</span>
          <Select
            ariaLabel={t('imageModelProviderLabel')}
            className={styles.modelSelect}
            value={imageProviderId ?? ''}
            options={providerOptions}
            onChange={(value) => {
              setTestResult(null)
              setImageGenTarget(value === '' ? null : value, null)
            }}
          />
        </label>
        {selectedProvider ? (
          <label className={styles.imageModelField}>
            <span className={styles.imageModelLabel}>{t('imageModelLabel')}</span>
            <Select
              ariaLabel={t('imageModelLabel')}
              className={styles.modelSelect}
              value={imageModelId ?? ''}
              placeholder={t('imageModelNone')}
              options={modelOptions}
              onChange={(value) => {
                setTestResult(null)
                setImageGenTarget(imageProviderId, value === '' ? null : value)
              }}
            />
          </label>
        ) : null}
        {testResult === 'ok' ? (
          <span className={clsx(styles.imageModelStatus, styles.imageModelStatusOk)}>{t('imageModelTestOk')}</span>
        ) : null}
        {testResult === 'failed' ? (
          <span className={clsx(styles.imageModelStatus, styles.imageModelStatusFail)}>{t('imageModelTestFailed')}</span>
        ) : null}
      </div>
    </div>
  )
}

const DefaultModelSection = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const provider = providers.find((item) => item.id === activeId) ?? providers[0]
  const [refreshing, setRefreshing] = useState(false)
  if (!provider) {
    return null
  }
  const modelOptions = provider.models
    .filter((model) => isChatCapableModel(model))
    .map((model) => ({
      value: model.id,
      label: model.name,
    }))
  const chatFallback = provider.models.find((model) => isChatCapableModel(model))?.id ?? ''
  const persistedChat =
    provider.defaultModel &&
    provider.models.some((m) => m.id === provider.defaultModel && isChatCapableModel(m))
  const current = (persistedChat ? provider.defaultModel : chatFallback) ?? ''

  const refresh = async () => {
    if (refreshing) {
      return
    }
    setRefreshing(true)
    try {
      const result = await refreshProviderModels(provider.id)
      notifyTestResult(
        result.error ? 'error' : 'success',
        {
          key: result.error ? 'notificationTestFailed' : 'notificationModelsDiscovered',
          params: result.error ? { name: provider.name } : { count: result.models.length },
        },
        result.error
          ? { key: 'notificationProviderErrorBody', params: { message: result.error.message } }
          : null
      )
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className={clsx(settingsStyles.cell, settingsStyles.row)}>
      <span className={styles.sectionBadge} aria-hidden>
        <HeroIcon name="cog-6-tooth" size={16} />
      </span>
      <div className={settingsStyles.text}>
        <div className={settingsStyles.label}>{t('providerDefaultModel')}</div>
      </div>
      <div className={styles.modelActions}>
        <Select
          ariaLabel={t('providerDefaultModel')}
          className={styles.modelSelect}
          value={current}
          placeholder={t('providerModelsNone')}
          options={modelOptions}
          disabled={modelOptions.length === 0}
          onChange={(value) => setProviderDefaultModel(provider.id, value)}
        />
        <IconButton
          icon={refreshing ? <span className={styles.spinner} /> : <IconRefreshOutline16 />}
          tooltip={t('providerRefreshModels')}
          disabled={refreshing}
          onClick={() => void refresh()}
        />
      </div>
    </div>
  )
}

const ProviderEditDialog = ({
  edit,
  onClose,
}: {
  edit: Exclude<EditState, { mode: 'closed' }>
  onClose: () => void
}) => {
  const t = useTranslate()
  const provider = edit.mode === 'edit' ? edit.provider : null
  const [preset, setPreset] = useState<PresetId | null>(null)
  const [name, setName] = useState(provider?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState(
    provider
      ? (provider.apiKey ?? '')
      : ''
  )
  const [manualModel, setManualModel] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [catalogQuery, setCatalogQuery] = useState('')
  const [catalogCategory, setCatalogCategory] = useState<'all' | 'labs' | 'aggregator' | 'cloud' | 'regional' | 'local'>('all')
  const [pickedEntry, setPickedEntry] = useState<ProviderCatalogEntry | null>(null)

  const applyPreset = (id: PresetId) => {
    setPreset(id)
    setError(null)
    if (id === 'custom') {
    }
  }

  const applyCatalogEntry = (entry: ProviderCatalogEntry) => {
    setError(null)
    setPickedEntry(entry)
    setName(entry.name)
    setBaseUrl(entry.baseUrl)
  }

  const save = () => {
    const normalized = normalizeBaseUrl(baseUrl)
    if (!name.trim()) {
      setError(t('providerErrorName'))
      return
    }
    const unchangedUrl = provider !== null && normalized === normalizeBaseUrl(provider.baseUrl)
    if (!unchangedUrl && !/^https?:\/\/.+\..+/.test(normalized)) {
      setError(t('providerErrorUrl'))
      return
    }
    const key = apiKey.trim() || null
    if (edit.mode === 'add') {
      const catalogEntry =
        pickedEntry ?? PROVIDER_CATALOG.find((item) => item.baseUrl === normalized) ?? null
      const manual = manualModel.trim()
      const created = addProvider({
        name,
        baseUrl: normalized,
        kind: 'openai',
        apiKey: key,
        ...(manual
          ? {
              models: [catalogModel({ id: manual, name: manual })],
              defaultModel: manual,
            }
          : catalogEntry
            ? { models: catalogEntry.models.map(catalogModel), defaultModel: catalogEntry.models[0]?.id ?? null }
            : {}),
      })
      setActiveProvider(created.id)
    } else if (provider) {
      try {
        updateProviderInput(provider.id, { name, baseUrl: normalized, apiKey: key })
      } catch (updateError) {
        setError(updateError instanceof Error ? updateError.message : String(updateError))
        return
      }
    }
    onClose()
  }

  const query = catalogQuery.trim().toLowerCase()
  const catalogItems = PROVIDER_CATALOG.filter((entry) => {
    if (catalogCategory !== 'all' && entry.category !== catalogCategory) return false
    if (!query) return true
    return (
      entry.name.toLowerCase().includes(query) ||
      entry.baseUrl.toLowerCase().includes(query)
    )
  })
  const catalogSorted = [...catalogItems].sort((a, b) =>
    Number(Boolean(a.placeholder)) - Number(Boolean(b.placeholder)) ||
    a.name.localeCompare(b.name)
  )

  const keyLink = pickedEntry?.keyUrl ? { href: pickedEntry.keyUrl } : null
  const authStyle = authStyleOf(baseUrl)
  const showFields = edit.mode === 'edit' || preset === 'custom' || (preset === 'catalog' && pickedEntry !== null)
  const showCatalog = edit.mode === 'add' && preset === 'catalog' && pickedEntry === null
  const showModelField =
    edit.mode === 'add' && preset === 'custom' && provider?.id !== GEMO_CLOUD_PROVIDER_ID

  const pathCards: Array<{
    id: PresetId
    label: string
    hint: string
    icon: React.ReactNode
  }> = [
    {
      id: 'custom',
      label: t('pcCustomPreset'),
      hint: t('pcCustomPresetHint'),
      icon: <IconPlusOutline16 />,
    },
    {
      id: 'catalog',
      label: t('pcCatalogPreset'),
      hint: t('pcCatalogPresetHint'),
      icon: <IconRightUpOutline14 />,
    },
  ]

  return (
    <Modal
      title={t(edit.mode === 'add' ? 'providerAddTitle' : 'providerEditTitle')}
      className={styles.editDialog}
      closable
      onClose={onClose}
      footer={
        <>
          <span className={styles.footerSpacer} />
          <Button variant="outlined" size="m" autoFocus onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" size="m" onClick={save} disabled={edit.mode === 'add' && preset === null}>
            {t('confirm')}
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        {edit.mode === 'add' ? (
          <div className={styles.pathSection}>
            <div className={styles.stepLabel}>{t('pcStepPaths')}</div>
            <div className={styles.pathGrid}>
              {pathCards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  className={clsx(
                    styles.pathCard,
                    preset === card.id && styles.pathCardSelected
                  )}
                  onClick={() => applyPreset(card.id)}
                >
                  <span className={styles.pathIcon}>{card.icon}</span>
                  <span className={styles.pathName}>{card.label}</span>
                  <span className={styles.pathHint}>{card.hint}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {showFields ? (
          <>
            {edit.mode === 'add' ? (
              <div className={styles.stepLabelRow}>
                <span className={styles.stepLabel}>{t('pcStepFields')}</span>
                <button
                  type="button"
                  className={styles.changePath}
                  onClick={() => {
                    setPreset(null)
                    setPickedEntry(null)
                  }}
                >
                  {t('pcPathsBack')}
                </button>
              </div>
            ) : null}
            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('providerFieldName')}</span>
              <input
                className={styles.input}
                value={name}
                placeholder={t('providerFieldNamePlaceholder')}
                onChange={(event) => {
                  setName(event.target.value)
                  setError(null)
                }}
              />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabelRow}>
                <span className={styles.fieldLabel}>{t('providerFieldUrl')}</span>
                <span
                  className={clsx(styles.authChip, authStyle === 'anthropic' && styles.authChipAnthropic)}
                  title={t('pcAuthChipHint')}
                >
                  {authStyle === 'anthropic' ? t('pcAuthChipAnthropic') : t('pcAuthChipBearer')}
                </span>
              </span>
              <input
                className={styles.input}
                value={baseUrl}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
                disabled={provider?.builtIn ?? false}
                onChange={(event) => {
                  setBaseUrl(event.target.value)
                  setError(null)
                }}
              />
              <span className={styles.fieldHint}>{t('pcUrlHint')}</span>
            </label>
            {provider?.id === GEMO_CLOUD_PROVIDER_ID ? null : (
              <>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>{t('providerFieldKey')}</span>
                  <input
                    className={styles.input}
                    type="password"
                    value={apiKey}
                    placeholder={t('apiKeyPlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                  {keyLink ? (
                    <a className={styles.keyLink} href={keyLink.href} target="_blank" rel="noreferrer">
                      {t('pcGetApiKey')}
                      <IconRightUpOutline14 />
                    </a>
                  ) : null}
                </label>
                {showModelField ? (
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>{t('pcModelFieldLabel')}</span>
                    <input
                      className={styles.input}
                      value={manualModel}
                      placeholder="gpt-4.1 / claude-sonnet-4 / deepseek-chat …"
                      spellCheck={false}
                      onChange={(event) => setManualModel(event.target.value)}
                    />
                    <span className={styles.fieldHint}>{t('pcModelFieldHint')}</span>
                  </label>
                ) : null}
              </>
            )}
          </>
        ) : null}
        {showCatalog ? (
          <CatalogBrowser
            items={catalogSorted}
            query={catalogQuery}
            onQueryChange={(value) => setCatalogQuery(value)}
            category={catalogCategory}
            onCategoryChange={(value) => setCatalogCategory(value)}
            onPick={applyCatalogEntry}
          />
        ) : null}
        {error ? <div className={settingsStyles.error}>{error}</div> : null}
      </div>
    </Modal>
  )
}

const CatalogBrowser = ({
  items,
  query,
  onQueryChange,
  category,
  onCategoryChange,
  onPick,
}: {
  items: ProviderCatalogEntry[]
  query: string
  onQueryChange: (value: string) => void
  category: 'all' | 'labs' | 'aggregator' | 'cloud' | 'regional' | 'local'
  onCategoryChange: (value: 'all' | 'labs' | 'aggregator' | 'cloud' | 'regional' | 'local') => void
  onPick: (entry: ProviderCatalogEntry) => void
}) => {
  const t = useTranslate()
  const categories: Array<{ id: typeof category; label: string }> = [
    { id: 'all', label: t('pcCatalogAll') },
    { id: 'labs', label: t('pcCatalogLabs') },
    { id: 'aggregator', label: t('pcCatalogAggregators') },
    { id: 'cloud', label: t('pcCatalogCloud') },
    { id: 'regional', label: t('pcCatalogRegional') },
    { id: 'local', label: t('pcCatalogLocal') },
  ]
  return (
    <div className={styles.catalog}>
      <div className={styles.catalogHeader}>
        <span className={styles.catalogTitle}>{t('pcCatalogTitle')}</span>
        <input
          className={styles.catalogSearch}
          value={query}
          placeholder={t('pcCatalogSearch')}
          spellCheck={false}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </div>
      <div className={styles.catalogChips}>
        {categories.map((item) => (
          <button
            key={item.id}
            type="button"
            className={clsx(styles.catalogChip, category === item.id && styles.catalogChipActive)}
            onClick={() => onCategoryChange(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className={styles.catalogList} role="listbox" aria-label={t('pcCatalogTitle')}>
        {items.length === 0 ? (
          <div className={styles.catalogEmpty}>{t('pcCatalogEmpty')}</div>
        ) : (
          items.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="option"
              aria-selected={false}
              className={styles.catalogItem}
              title={entry.placeholder ? t('pcCatalogPlaceholder') : entry.baseUrl}
              onClick={() => onPick(entry)}
            >
              <span className={styles.catalogItemName}>{entry.name}</span>
              <span className={styles.catalogItemHost}>{hostOf(entry.baseUrl)}</span>
              <span className={styles.catalogItemRegion}>{entry.region}</span>
            </button>
          ))
        )}
      </div>
    </div>
  )
}
